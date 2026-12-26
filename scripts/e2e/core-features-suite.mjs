/**
 * 핵심 데스크탑 기능 E2E 커버리지 보강 스위트 (CDP).
 * - Single Chat 스트리밍, 취소(Cancel), 메시지 수정 재전송, 재생성(Regenerate)
 * - Editor Auto-Link + Inline Diff (Reject / Accept)
 * - Editor Quick Action (`lumina:qa-summarize`) + Desktop Inline PromptBar
 * - Canvas 시각화 생성 (`lumina:visualize-canvas-current-note`)
 * - Backup & Restore (`lumina:restore-note-backup`) + Debug Panel 필터/검색
 */

import { dismissObsidianNotices, physicalClick, physicalClickByFinder } from './click-helpers.mjs';
import { evaluateElementsContrast } from './theme-contrast-helpers.mjs';

const TEST_FILES = [
	'__lumina_e2e_autolink_target__.md',
	'__lumina_e2e_autolink_host__.md',
	'__lumina_e2e_qa_promptbar__.md',
	'__lumina_e2e_ime_promptbar__.md',
	'__lumina_e2e_autocomplete__.md',
	'__lumina_e2e_canvas_a__.md',
	'__lumina_e2e_canvas_b__.md',
	'__lumina_e2e_backup_test__.md',
];

const TEST_CANVAS_OUTPUT = '__lumina_e2e_canvas_out__';

async function sleep(ms) {
	return new Promise((resolve) => setTimeout(resolve, ms));
}

/** 조건이 참이 될 때까지 폴링하며, 타임아웃 시 명시적으로 예외를 발생시킵니다. */
async function waitForOrThrow(fn, description, timeoutMs = 15000, intervalMs = 150) {
	const deadline = Date.now() + timeoutMs;
	let lastErr = null;
	while (Date.now() < deadline) {
		try {
			const res = await fn();
			if (res) return res;
		} catch (err) {
			lastErr = err;
		}
		await sleep(intervalMs);
	}
	if (lastErr) {
		throw new Error(`${description} 대기 중 오류: ${lastErr.message}`);
	}
	throw new Error(`${description} 대기 시간 초과 (${timeoutMs}ms)`);
}

/**
 * 셀렉터에 해당하는 요소가 DOM에 존재하고 뷰포트 내부에 배치되었는지 확인합니다.
 * CodeMirror 6 tooltip은 최초 마운트 직후 `top: -10000px`로 놓였다가 다음 measure 프레임에
 * 실제 좌표로 이동하므로, 물리 클릭 전 뷰포트 안착을 함께 검증합니다.
 */
async function isElementInViewport(client, selector) {
	return client.evaluate(`(() => {
		const el = document.querySelector(${JSON.stringify(selector)});
		if (!el) return false;
		const r = el.getBoundingClientRect();
		const x = r.left + r.width / 2;
		const y = r.top + r.height / 2;
		return r.width > 0 && r.height > 0 && x >= 0 && y >= 0 && x <= window.innerWidth && y <= window.innerHeight;
	})()`);
}

/**
 * 핵심 기능 E2E 스위트가 생성한 임시 노트·백업·캔버스·열린 탭을 모두 정리합니다.
 */
export async function cleanupCoreFeatureArtifacts(client) {
	await client.evaluate(`(async () => {
		document.querySelectorAll('.modal-close-button').forEach((btn) => btn.click());
		activeDocument?.querySelectorAll?.('.modal-close-button')?.forEach((btn) => btn.click());

		const testSet = new Set(${JSON.stringify(TEST_FILES)});
		app.workspace.getLeavesOfType('markdown').forEach((l) => {
			if (testSet.has(l.view?.file?.path || '')) l.detach();
		});
		app.workspace.getLeavesOfType('canvas').forEach((l) => {
			const p = l.view?.file?.path || '';
			if (p.includes('__lumina_e2e_canvas_')) l.detach();
		});
		app.workspace.getLeavesOfType('lumina-chat').forEach((l) => l.detach());
		app.workspace.getLeavesOfType('lumina-debug-panel').forEach((l) => l.detach());

		for (const p of ${JSON.stringify(TEST_FILES)}) {
			const f = app.vault.getAbstractFileByPath(p);
			if (f) {
				try { await app.vault.delete(f, true); } catch {}
			}
		}

		const canvasDir = app.vault.getAbstractFileByPath(${JSON.stringify(TEST_CANVAS_OUTPUT)});
		if (canvasDir) {
			try { await app.vault.delete(canvasDir, true); } catch {}
		}

		// 테스트 백업 파일(__lumina_e2e_backup_test__.md 포함 .bak)만 선별 정리
		const backupFolder = app.vault.getAbstractFileByPath('backups');
		if (backupFolder && Array.isArray(backupFolder.children)) {
			for (const child of [...backupFolder.children]) {
				if (child?.name && child.name.includes('__lumina_e2e_backup_test__.md')) {
					try { await app.vault.delete(child, true); } catch {}
				}
			}
		}
	})()`);
}

/**
 * Mock OpenAI 프로바이더와 테스트 안전 설정을 격리 주입하고, 종료 시 원본 설정 100% 복원합니다.
 */
async function withCoreMockEnvironment(client, mockServer, fn) {
	const backupJson = await client.evaluate(`(() => {
		const lumina = app.plugins.plugins['lumina'];
		if (!lumina) throw new Error('Lumina plugin not loaded');
		return JSON.stringify(lumina.settings);
	})()`);

	await client.evaluate(`(async () => {
		const lumina = app.plugins.plugins['lumina'];
		const mockProv = {
			id: 'e2e-mock-prov',
			type: 'custom',
			name: 'E2E Core Mock',
			baseUrl: ${JSON.stringify(mockServer.url)},
			credential: 'e2e-mock-key',
			availableModels: ${JSON.stringify(mockServer.availableModels)},
			isVerified: true,
			useNativeTools: false,
		};
		lumina.settings.connections.providers = [mockProv];
		lumina.settings.connections.taskProviderId = 'e2e-mock-prov';
		lumina.settings.connections.taskModelId = 'mock-model-a';
		lumina.settings.connections.quickActionProviderId = 'e2e-mock-prov';
		lumina.settings.connections.quickActionModelId = 'mock-model-a';
		lumina.settings.chat.streaming = true;
		lumina.settings.chat.autoSaveHistory = false;
		lumina.settings.chat.agentEnabled = false;
		lumina.settings.canvas = {
			...(lumina.settings.canvas || {}),
			outputPath: ${JSON.stringify(TEST_CANVAS_OUTPUT)},
		};
		if (Array.isArray(lumina.settings.projects?.list)) {
			for (const proj of lumina.settings.projects.list) {
				proj.defaultProviderId = 'e2e-mock-prov';
				proj.defaultModelId = 'mock-model-a';
			}
		}
		await lumina.saveSettings();
	})()`);

	mockServer.clearRequests();
	try {
		return await fn();
	} finally {
		await cleanupCoreFeatureArtifacts(client).catch(() => {});
		if (backupJson) {
			await client.evaluate(`(async () => {
				const lumina = app.plugins.plugins['lumina'];
				if (!lumina) return;
				lumina.settings = JSON.parse(${JSON.stringify(backupJson)});
				await lumina.saveSettings();
			})()`).catch(() => {});
		}
	}
}

/** 채팅 입력창에 텍스트를 입력하고 전송합니다. */
async function sendChatPrompt(client, input, text) {
	const filled = await client.evaluate(`(() => {
		const ta = document.querySelector('.lumina-chat__input-area textarea');
		if (!ta) return false;
		ta.focus();
		const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set;
		if (setter) setter.call(ta, ${JSON.stringify(text)});
		else ta.value = ${JSON.stringify(text)};
		ta.dispatchEvent(new Event('input', { bubbles: true }));
		return true;
	})()`);
	if (!filled) {
		throw new Error('채팅 입력창 textarea를 찾을 수 없습니다.');
	}
	await sleep(120);
	await physicalClick(client, input, '.lumina-chat__send-btn:not(.lumina-chat__send-btn--cancel)');
}

/** 어시스턴트 응답 스트리밍 완료 대기 */
async function waitForAssistantComplete(client, minCount, expectedSubstr = '', timeoutMs = 12000) {
	return waitForOrThrow(
		() =>
			client.evaluate(`(() => {
				const msgs = Array.from(document.querySelectorAll('.lumina-message--assistant'));
				const streaming = msgs.some((m) => m.classList.contains('is-streaming'));
				const hasCancelBtn = Boolean(document.querySelector('.lumina-chat__send-btn--cancel'));
				if (msgs.length < ${minCount} || streaming || hasCancelBtn) return null;
				const last = msgs[msgs.length - 1];
				const text = (last?.querySelector('.lumina-message__content')?.textContent || '').trim();
				const needle = ${JSON.stringify(expectedSubstr)};
				if (needle && !text.includes(needle)) return null;
				return { count: msgs.length, text };
			})()`),
		`Single Chat 응답 완료 (${expectedSubstr || minCount})`,
		timeoutMs,
		150,
	);
}

/**
 * 핵심 데스크탑 기능 E2E 스위트를 실행합니다.
 */
export async function runCoreFeaturesSuite(client, input, reporter, mockServer) {
	reporter.startSuite('Core Features E2E (Single Chat, Editor Diff/QA/PromptBar, Canvas, Backup, Debug)');
	await cleanupCoreFeatureArtifacts(client);

	await withCoreMockEnvironment(client, mockServer, async () => {
		await dismissObsidianNotices(client);
		// ── 1. Single Chat 스트리밍, 취소(Cancel), 메시지 수정 및 재생성 ────────
		const tChat = Date.now();
		try {
			await client.evaluate(`(async () => {
				app.workspace.getLeavesOfType('lumina-chat').forEach((l) => l.detach());
				const leaf = app.workspace.getRightLeaf(false) || app.workspace.getLeaf(true);
				await leaf.setViewState({ type: 'lumina-chat', active: true });
				app.workspace.revealLeaf(leaf);
			})()`);
			await waitForOrThrow(
				() => client.evaluate(`Boolean(document.querySelector('.lumina-chat__input-area textarea'))`),
				'Single Chat 입력창 마운트',
				8000,
			);
			await dismissObsidianNotices(client);
			if (await client.evaluate(`document.querySelectorAll('.lumina-message').length > 0`)) {
				await physicalClick(client, input, '.lumina-chat__actions .lumina-chat__icon-btn:has(svg.lumina-message-plus)');
				await waitForOrThrow(
					() => client.evaluate(`document.querySelectorAll('.lumina-message').length === 0`),
					'Single Chat 초기화',
					5000,
				);
			}

			// 1-A. mock-model-a 일반 스트리밍 완료
			await sendChatPrompt(client, input, 'E2E_SINGLE_CHAT_HELLO');
			const firstReply = await waitForAssistantComplete(client, 1, 'E2E_SINGLE_CHAT_HELLO');

			// 1-B. 모델 선택기에서 mock-slow 선택 후 스트리밍 취소(Cancel) 검증
			await physicalClick(client, input, '.lumina-chat-view .lumina-model-selector__trigger');
			await waitForOrThrow(
				() => client.evaluate(`Boolean(document.querySelector('.lumina-model-selector__dropdown .lumina-popup-selector__item'))`),
				'모델 선택기 드롭다운 오픈',
				4000,
			);
			await physicalClickByFinder(
				client,
				input,
				`Array.from(document.querySelectorAll('.lumina-model-selector__dropdown .lumina-popup-selector__item')).find((el) => (el.querySelector('.lumina-popup-selector__item-name')?.textContent || '').trim() === 'mock-slow') || null`,
				'mock-slow 모델 선택 항목',
			);
			await sleep(150);

			await sendChatPrompt(client, input, 'E2E_SINGLE_CHAT_CANCEL_SLOW');
			await waitForOrThrow(
				() =>
					client.evaluate(`(() => {
						const cancelBtn = document.querySelector('.lumina-chat__send-btn--cancel');
						const msgs = document.querySelectorAll('.lumina-message--assistant');
						const lastText = msgs[msgs.length - 1]?.querySelector('.lumina-message__content')?.textContent || '';
						return Boolean(cancelBtn && lastText.includes('slow-'));
					})()`),
				'mock-slow 스트리밍 시작 및 취소 버튼 노출',
				5000,
				80,
			);
			await physicalClick(client, input, '.lumina-chat__send-btn--cancel');
			await waitForOrThrow(
				() => client.evaluate(`!document.querySelector('.lumina-chat__send-btn--cancel')`),
				'스트리밍 취소 완료',
				5000,
			);
			const cancelledText = await client.evaluate(`(() => {
				const msgs = document.querySelectorAll('.lumina-message--assistant');
				return (msgs[msgs.length - 1]?.querySelector('.lumina-message__content')?.textContent || '');
			})()`);
			if (cancelledText.includes('slow-30')) {
				throw new Error(`mock-slow 스트리밍이 취소되지 않고 마지막 청크(slow-30)까지 완료되었습니다: ${cancelledText}`);
			}

			// 1-C. 새 대화에서 mock-model-a로 전환 후 사용자 메시지 수정 재전송 & 어시스턴트 재생성
			await physicalClick(client, input, '.lumina-chat__actions .lumina-chat__icon-btn:has(svg.lumina-message-plus)');
			await waitForOrThrow(
				() => client.evaluate(`document.querySelectorAll('.lumina-message').length === 0`),
				'수정/재생성 테스트용 New Chat 초기화',
				5000,
			);
			await physicalClick(client, input, '.lumina-chat-view .lumina-model-selector__trigger');
			await waitForOrThrow(
				() => client.evaluate(`Boolean(document.querySelector('.lumina-model-selector__dropdown .lumina-popup-selector__item'))`),
				'mock-model-a 복원용 드롭다운 오픈',
				4000,
			);
			await physicalClickByFinder(
				client,
				input,
				`Array.from(document.querySelectorAll('.lumina-model-selector__dropdown .lumina-popup-selector__item')).find((el) => (el.querySelector('.lumina-popup-selector__item-name')?.textContent || '').trim() === 'mock-model-a') || null`,
				'mock-model-a 모델 선택 항목',
			);
			await sleep(150);

			await sendChatPrompt(client, input, 'E2E_SINGLE_CHAT_ORIGINAL');
			await waitForAssistantComplete(client, 1, 'E2E_SINGLE_CHAT_ORIGINAL');

			// 사용자 메시지 Edit 버튼 클릭 -> 수정 -> ConfirmModal 확인 -> 수정된 응답 검증
			await physicalClickByFinder(
				client,
				input,
				`document.querySelector('.lumina-message--user .lumina-message__action-btn:has(svg.lucide-pencil, svg.pencil)') || Array.from(document.querySelectorAll('.lumina-message--user .lumina-message__action-btn')).at(-1) || null`,
				'사용자 메시지 수정 버튼',
			);
			await waitForOrThrow(
				() => client.evaluate(`Boolean(document.querySelector('.lumina-message__edit-textarea'))`),
				'메시지 수정 textarea 오픈',
				2500,
			);
			await client.evaluate(`(() => {
				const ta = document.querySelector('.lumina-message__edit-textarea');
				if (!ta) throw new Error('메시지 수정 textarea가 열리지 않았습니다.');
				const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set;
				setter.call(ta, 'E2E_SINGLE_CHAT_EDITED');
				ta.dispatchEvent(new Event('input', { bubbles: true }));
			})()`);
			await physicalClick(client, input, '.lumina-message__edit-btn--primary');

			await waitForOrThrow(
				() => client.evaluate(`Boolean(document.querySelector('.modal-container button.mod-cta, .modal-container button.mod-warning'))`),
				'메시지 수정 ConfirmModal 노출',
				4000,
			);
			await physicalClick(client, input, '.modal-container button.mod-cta, .modal-container button.mod-warning');
			const editedReply = await waitForAssistantComplete(client, 1, 'E2E_SINGLE_CHAT_EDITED');

			// 어시스턴트 Regenerate 버튼 클릭 -> ConfirmModal 확인 -> Mock 요청 증가 & 재생성 완료 검증
			const reqCountBeforeRegen = mockServer.getChatRequests().length;
			await physicalClickByFinder(
				client,
				input,
				`document.querySelector('.lumina-message--assistant .lumina-message__action-btn:has(svg.lucide-refresh-cw, svg.refresh-cw)') || Array.from(document.querySelectorAll('.lumina-message--assistant .lumina-message__action-btn')).at(-1) || null`,
				'어시스턴트 재생성 버튼',
			);
			await waitForOrThrow(
				() => client.evaluate(`Boolean(document.querySelector('.modal-container button.mod-cta, .modal-container button.mod-warning'))`),
				'어시스턴트 재생성 ConfirmModal 노출',
				4000,
			);
			await physicalClick(client, input, '.modal-container button.mod-cta, .modal-container button.mod-warning');
			const reqCountAfterRegen = await waitForOrThrow(
				() => (mockServer.getChatRequests().length > reqCountBeforeRegen ? mockServer.getChatRequests().length : null),
				'재생성 LLM 요청 발생',
				5000,
			);
			// 기존 DOM 메시지와 레이스되지 않도록 스트리밍 시작 또는 짧은 안정화 후 완료 확인
			await sleep(200);
			const regenReply = await waitForAssistantComplete(client, 1, 'E2E_SINGLE_CHAT_EDITED');

			reporter.record(
				'Single Chat: Streaming, Cancel (mock-slow), Message Edit & Regenerate',
				Boolean(firstReply && editedReply && regenReply && reqCountAfterRegen > reqCountBeforeRegen),
				`Streamed=true, CancelledSlow=true, Edited=true, Regenerated=${reqCountBeforeRegen}->${reqCountAfterRegen}`,
				Date.now() - tChat,
			);
		} catch (err) {
			reporter.record('Single Chat: Streaming, Cancel (mock-slow), Message Edit & Regenerate', false, err.message, Date.now() - tChat);
		} finally {
			mockServer.resetInjections?.();
			await client.evaluate(`app.workspace.getLeavesOfType('lumina-chat').forEach((l) => l.detach())`).catch(() => {});
		}

		// ── 2. Editor Auto-Link + Inline Diff (Reject & Accept) ──────────────
		const tAutoLink = Date.now();
		try {
			await client.evaluate(`(async () => {
				await app.vault.create('__lumina_e2e_autolink_target__.md', '# Target Note');
				const host = await app.vault.create(
					'__lumina_e2e_autolink_host__.md',
					'# Host Note\\n\\nThis paragraph mentions __lumina_e2e_autolink_target__ in plain text.',
				);
				const leaf = app.workspace.getLeaf(true);
				await leaf.openFile(host, { state: { mode: 'source' } });
				app.workspace.setActiveLeaf(leaf, { focus: true });
			})()`);
			await waitForOrThrow(
				() => client.evaluate(`Boolean(app.workspace.activeEditor?.editor && app.workspace.getActiveFile()?.path === '__lumina_e2e_autolink_host__.md')`),
				'Auto-Link 호스트 에디터 오픈',
				5000,
			);

			// 2-A. Reject 경로
			await client.evaluate(`app.commands.executeCommandById('lumina:auto-link-current-note')`);
			await waitForOrThrow(
				() => client.evaluate(`Boolean(document.querySelector('.lumina-diff-banner'))`),
				'Auto-Link Inline Diff 배너 노출 (Reject 검증용)',
				6000,
			);
			await physicalClick(client, input, '.lumina-diff-banner-btn.reject');
			await waitForOrThrow(
				() => client.evaluate(`!document.querySelector('.lumina-diff-banner')`),
				'Diff Reject 후 배너 제거',
				4000,
			);
			const afterReject = await client.evaluate(`app.workspace.activeEditor?.editor?.getValue() || ''`);
			if (afterReject.includes('[[')) {
				throw new Error('Diff Reject 후에도 위키링크가 적용되었습니다.');
			}

			// 2-B. Accept 경로
			await client.evaluate(`app.commands.executeCommandById('lumina:auto-link-current-note')`);
			await waitForOrThrow(
				() => client.evaluate(`Boolean(document.querySelector('.lumina-diff-banner'))`),
				'Auto-Link Inline Diff 배너 노출 (Accept 검증용)',
				6000,
			);
			await physicalClick(client, input, '.lumina-diff-banner-btn.accept');
			await waitForOrThrow(
				() =>
					client.evaluate(`(() => {
						const val = app.workspace.activeEditor?.editor?.getValue() || '';
						return !document.querySelector('.lumina-diff-banner') && val.includes('[[__lumina_e2e_autolink_target__]]');
					})()`),
				'Diff Accept 후 위키링크 반영',
				5000,
			);

			reporter.record(
				'Editor Auto-Link & Inline Diff (Reject & Accept)',
				true,
				'RejectPreservedOriginal=true, AcceptAppliedWikilink=true',
				Date.now() - tAutoLink,
			);
		} catch (err) {
			reporter.record('Editor Auto-Link & Inline Diff (Reject & Accept)', false, err.message, Date.now() - tAutoLink);
		} finally {
			await client.evaluate(`(async () => {
				for (const p of ['__lumina_e2e_autolink_host__.md', '__lumina_e2e_autolink_target__.md']) {
					app.workspace.getLeavesOfType('markdown').forEach((l) => {
						if (l.view?.file?.path === p) l.detach();
					});
					const f = app.vault.getAbstractFileByPath(p);
					if (f) await app.vault.delete(f, true);
				}
			})()`).catch(() => {});
		}

		// ── 3. Editor Quick Action (qa-summarize) & Desktop Inline PromptBar ─
		const tEditorLlm = Date.now();
		try {
			await client.evaluate(`(async () => {
				const f = await app.vault.create(
					'__lumina_e2e_qa_promptbar__.md',
					'First paragraph for quick action summary verification.\\nSecond paragraph for desktop prompt bar rewrite.',
				);
				const leaf = app.workspace.getLeaf(true);
				await leaf.openFile(f, { state: { mode: 'source' } });
				app.workspace.setActiveLeaf(leaf, { focus: true });
			})()`);
			await waitForOrThrow(
				() => client.evaluate(`Boolean(app.workspace.activeEditor?.editor && app.workspace.getActiveFile()?.path === '__lumina_e2e_qa_promptbar__.md')`),
				'Quick Action 테스트 노트 에디터 오픈',
				5000,
			);

			// 3-A. Quick Action (qa-summarize: append 모드 -> Diff Accept)
			await client.evaluate(`(() => {
				const ed = app.workspace.activeEditor?.editor;
				ed.focus();
				ed.setSelection({ line: 0, ch: 0 }, { line: 0, ch: 51 });
				app.commands.executeCommandById('lumina:qa-summarize');
			})()`);
			await waitForOrThrow(
				() => client.evaluate(`Boolean(document.querySelector('.lumina-diff-banner'))`),
				'Quick Action Diff 배너 노출',
				8000,
			);
			await physicalClick(client, input, '.lumina-diff-banner-btn.accept');
			const afterQa = await waitForOrThrow(
				() =>
					client.evaluate(`(() => {
						const val = app.workspace.activeEditor?.editor?.getValue() || '';
						if (!document.querySelector('.lumina-diff-banner') && val.includes('[RESP:mock-model-a]')) return val;
						return null;
					})()`),
				'Quick Action Diff Accept 반영',
				5000,
			);

			// 3-B. Desktop Inline PromptBar -> Review -> Accept
			await client.evaluate(`(() => {
				const ed = app.workspace.activeEditor?.editor;
				const lastLine = ed.lineCount() - 1;
				const lineText = ed.getLine(lastLine) || '';
				ed.focus();
				ed.setSelection({ line: lastLine, ch: 0 }, { line: lastLine, ch: lineText.length });
				app.commands.executeCommandById('lumina:open-inline-prompt-bar');
			})()`);
			await waitForOrThrow(
				() => isElementInViewport(client, 'div.lumina-promptbar[data-phase="input"] textarea.lumina-promptbar-input'),
				'Desktop PromptBar input 단계 오픈',
				5000,
			);
			await client.evaluate(`(() => {
				const ta = document.querySelector('textarea.lumina-promptbar-input');
				const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set;
				setter.call(ta, 'E2E_PROMPTBAR_REWRITE');
				ta.dispatchEvent(new Event('input', { bubbles: true }));
			})()`);
			await physicalClick(client, input, 'button.lumina-promptbar-submit-btn');
			await waitForOrThrow(
				() => isElementInViewport(client, 'div.lumina-promptbar[data-phase="review"] button.lumina-promptbar-btn.accept'),
				'Desktop PromptBar review 단계 전환',
				8000,
			);
			await physicalClick(client, input, 'button.lumina-promptbar-btn.accept');
			await waitForOrThrow(
				() =>
					client.evaluate(`(() => {
						const val = app.workspace.activeEditor?.editor?.getValue() || '';
						return !document.querySelector('div.lumina-promptbar') && val.includes('E2E_PROMPTBAR_REWRITE');
					})()`),
				'Desktop PromptBar Accept 에디터 반영',
				5000,
			);

			reporter.record(
				'Editor Quick Action (qa-summarize) & Desktop Inline PromptBar',
				Boolean(afterQa),
				'QuickActionDiffAccepted=true, PromptBarReviewAccepted=true',
				Date.now() - tEditorLlm,
			);
		} catch (err) {
			reporter.record('Editor Quick Action (qa-summarize) & Desktop Inline PromptBar', false, err.message, Date.now() - tEditorLlm);
		} finally {
			await client.evaluate(`(async () => {
				const p = '__lumina_e2e_qa_promptbar__.md';
				app.workspace.getLeavesOfType('markdown').forEach((l) => {
					if (l.view?.file?.path === p) l.detach();
				});
				const f = app.vault.getAbstractFileByPath(p);
				if (f) await app.vault.delete(f, true);
			})()`).catch(() => {});
		}

		// ── 4. Canvas 시각화 생성 (lumina:visualize-canvas-current-note) ────
		const tCanvas = Date.now();
		try {
			await client.evaluate(`(async () => {
				await app.vault.create('__lumina_e2e_canvas_b__.md', '# Canvas Target B\\nLinked note.');
				const fileA = await app.vault.create('__lumina_e2e_canvas_a__.md', '# Canvas Source A\\nLinks to [[__lumina_e2e_canvas_b__]].');
				const leaf = app.workspace.getLeaf(true);
				await leaf.openFile(fileA);
				app.workspace.setActiveLeaf(leaf, { focus: true });
			})()`);

			await waitForOrThrow(
				() =>
					client.evaluate(`(() => {
						const f = app.vault.getAbstractFileByPath('__lumina_e2e_canvas_a__.md');
						const cache = f ? app.metadataCache.getFileCache(f) : null;
						return Boolean(app.workspace.getActiveFile()?.path === '__lumina_e2e_canvas_a__.md' && cache?.links?.length > 0);
					})()`),
				'Canvas 소스 노트 메타데이터 링크 캐싱',
				6000,
			);

			const beforeCanvas = await client.evaluate(`app.vault.getFiles().filter((f) => f.extension === 'canvas').map((f) => f.path)`);
			await client.evaluate(`app.commands.executeCommandById('lumina:visualize-canvas-current-note')`);

			const canvasStats = await waitForOrThrow(async () => {
				return client.evaluate(`(async () => {
					const beforeSet = new Set(${JSON.stringify(beforeCanvas)});
					const created = app.vault.getFiles().find((f) => f.extension === 'canvas' && !beforeSet.has(f.path));
					if (!created) return null;
					const raw = await app.vault.read(created);
					const data = JSON.parse(raw);
					return {
						path: created.path,
						nodes: Array.isArray(data.nodes) ? data.nodes.length : 0,
						edges: Array.isArray(data.edges) ? data.edges.length : 0,
					};
				})()`);
			}, 'Canvas JSON 파일 생성', 6000);

			if (canvasStats.nodes < 2 || canvasStats.edges < 1) {
				throw new Error(`생성된 Canvas 그래프 구성 부족: ${JSON.stringify(canvasStats)}`);
			}

			reporter.record(
				'Canvas Visualization Generation (visualize-canvas-current-note)',
				true,
				`Path=${canvasStats.path}, Nodes=${canvasStats.nodes}, Edges=${canvasStats.edges}`,
				Date.now() - tCanvas,
			);
		} catch (err) {
			reporter.record('Canvas Visualization Generation (visualize-canvas-current-note)', false, err.message, Date.now() - tCanvas);
		} finally {
			await client.evaluate(`(async () => {
				for (const p of ['__lumina_e2e_canvas_a__.md', '__lumina_e2e_canvas_b__.md']) {
					app.workspace.getLeavesOfType('markdown').forEach((l) => {
						if (l.view?.file?.path === p) l.detach();
					});
					const f = app.vault.getAbstractFileByPath(p);
					if (f) await app.vault.delete(f, true);
				}
				app.workspace.getLeavesOfType('canvas').forEach((l) => {
					if ((l.view?.file?.path || '').startsWith(${JSON.stringify(TEST_CANVAS_OUTPUT + '/')})) l.detach();
				});
				const dir = app.vault.getAbstractFileByPath(${JSON.stringify(TEST_CANVAS_OUTPUT)});
				if (dir) await app.vault.delete(dir, true);
			})()`).catch(() => {});
		}

		// ── 5. Backup & Restore (restore-note-backup) + Debug Panel 필터/검색 ─
		const tBackupDebug = Date.now();
		const origDebugMode = await client.evaluate(`Boolean(app.plugins.plugins['lumina']?.settings?.misc?.debugMode)`);
		try {
			// 5-A. Backup & Restore
			await client.evaluate(`(async () => {
				if (!app.vault.getAbstractFileByPath('backups')) {
					await app.vault.createFolder('backups');
				}
				await app.vault.create('backups/20261203_120000___lumina_e2e_backup_test__.md.bak', 'RESTORED_E2E_ORIGINAL');
				const f = await app.vault.create('__lumina_e2e_backup_test__.md', 'MODIFIED_E2E_BODY');
				const leaf = app.workspace.getLeaf(true);
				await leaf.openFile(f);
				app.workspace.setActiveLeaf(leaf, { focus: true });
			})()`);
			await waitForOrThrow(
				() => client.evaluate(`app.workspace.getActiveFile()?.path === '__lumina_e2e_backup_test__.md'`),
				'백업 복원 대상 노트 활성화',
				4000,
			);

			await client.evaluate(`app.commands.executeCommandById('lumina:restore-note-backup')`);
			await waitForOrThrow(
				() => client.evaluate(`Boolean(document.querySelector('.modal-container .prompt .suggestion-item'))`),
				'RestoreBackupModal 목록 렌더링',
				5000,
			);
			const clickedBackup = await client.evaluate(`(() => {
				const items = Array.from(document.querySelectorAll('.modal-container .prompt .suggestion-item'));
				const target = items.find((el) => (el.textContent || '').includes('__lumina_e2e_backup_test__.md'));
				target?.click();
				return Boolean(target);
			})()`);
			if (!clickedBackup) {
				throw new Error('RestoreBackupModal에서 테스트 백업 항목을 찾지 못했습니다.');
			}

			await waitForOrThrow(async () => {
				return client.evaluate(`(async () => {
					const f = app.vault.getAbstractFileByPath('__lumina_e2e_backup_test__.md');
					if (!f) return false;
					const content = await app.vault.read(f);
					return content.includes('RESTORED_E2E_ORIGINAL');
				})()`);
			}, '백업 내용 복원 완료', 5000);

			// 5-B. Debug Panel 필터 & 검색 인터랙션
			await dismissObsidianNotices(client);
			await client.evaluate(`(async () => {
				const lumina = app.plugins.plugins['lumina'];
				lumina.settings.misc.debugMode = true;
				await lumina.saveSettings();
				app.workspace.getLeavesOfType('lumina-debug-panel').forEach((l) => l.detach());
				app.commands.executeCommandById('lumina:open-chat');
				app.commands.executeCommandById('lumina:open-devlog');
				await new Promise((r) => setTimeout(r, 150));
				const debugLeaf = app.workspace.getLeavesOfType('lumina-debug-panel')[0];
				if (debugLeaf) {
					app.workspace.revealLeaf(debugLeaf);
				}
			})()`);
			await waitForOrThrow(
				() => client.evaluate(`document.querySelectorAll('.lumina-debug__entry').length > 0`),
				'Debug Panel 로그 엔트리 렌더링',
				5000,
			);

			await physicalClickByFinder(
				client,
				input,
				`Array.from(document.querySelectorAll('.lumina-debug__filter-btn')).find((b) => b.textContent?.trim() === 'System') || null`,
				'Debug Panel System 필터 버튼',
			);
			await sleep(120);
			const systemCount = await client.evaluate(`document.querySelectorAll('.lumina-debug__entry').length`);

			await physicalClickByFinder(
				client,
				input,
				`Array.from(document.querySelectorAll('.lumina-debug__filter-btn')).find((b) => b.textContent?.trim() === 'Error') || null`,
				'Debug Panel Error 필터 버튼',
			);
			await sleep(120);
			const errorCount = await client.evaluate(`document.querySelectorAll('.lumina-debug__entry').length`);

			await physicalClickByFinder(
				client,
				input,
				`Array.from(document.querySelectorAll('.lumina-debug__filter-btn')).find((b) => b.textContent?.trim() === 'All') || null`,
				'Debug Panel All 필터 버튼',
			);
			await sleep(120);

			const debugUi = await client.evaluate(`(async () => {
				const systemCount = ${systemCount};
				const errorCount = ${errorCount};

				const searchIn = document.querySelector('input.lumina-debug__search-input');
				if (searchIn) {
					const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
					setter.call(searchIn, 'open-chat');
					searchIn.dispatchEvent(new Event('input', { bubbles: true }));
				}
				await new Promise((r) => setTimeout(r, 250));
				const matchBadge = document.querySelector('.lumina-debug__match-count')?.textContent?.trim() || '';
				const badgeMatch = matchBadge.match(/^(\\d+)\\s*\\/\\s*(\\d+)/);
				const filteredCount = badgeMatch ? Number(badgeMatch[1]) : 0;
				const renderedOpenChat = Array.from(document.querySelectorAll('.lumina-debug__entry'))
					.some((el) => (el.textContent || '').includes('open-chat'));
				return {
					systemCount,
					errorCount,
					matchBadge,
					filteredCount,
					renderedOpenChat,
					filterWorked: systemCount > 0 && errorCount < systemCount,
					searchWorked: filteredCount > 0 && renderedOpenChat,
				};
			})()`);

			if (!debugUi.filterWorked || !debugUi.searchWorked) {
				throw new Error(`Debug Panel 필터/검색 실패: ${JSON.stringify(debugUi)}`);
			}

			reporter.record(
				'Backup Restore Modal & Debug Panel Filter/Search Interaction',
				true,
				`BackupRestored=true, DebugSystem=${debugUi.systemCount}, Error=${debugUi.errorCount}, Match=${debugUi.matchBadge}`,
				Date.now() - tBackupDebug,
			);
		} catch (err) {
			reporter.record('Backup Restore Modal & Debug Panel Filter/Search Interaction', false, err.message, Date.now() - tBackupDebug);
		} finally {
			// 테스트 중 변경한 debugMode, 열린 모달/리프, 백업 임시 파일 정리
			await client.evaluate(`(async () => {
				document.querySelectorAll('.modal-container .modal-close-button').forEach((b) => b.click());
				app.workspace.getLeavesOfType('lumina-debug-panel').forEach((l) => l.detach());
				app.workspace.getLeavesOfType('lumina-chat').forEach((l) => l.detach());
				app.workspace.getLeavesOfType('markdown').forEach((l) => {
					if (l.view?.file?.path === '__lumina_e2e_backup_test__.md') l.detach();
				});
				for (const p of ['__lumina_e2e_backup_test__.md', 'backups/20261203_120000___lumina_e2e_backup_test__.md.bak']) {
					const f = app.vault.getAbstractFileByPath(p);
					if (f) { try { await app.vault.delete(f, true); } catch {} }
				}
				const lumina = app.plugins.plugins['lumina'];
				if (lumina) {
					lumina.settings.misc.debugMode = ${JSON.stringify(origDebugMode)};
					await lumina.saveSettings();
				}
			})()`).catch(() => {});
		}

		// ── 6. 한글 IME 조합 가드 (Chat Input & Desktop Inline PromptBar) ─────
		const tIme = Date.now();
		try {
			await dismissObsidianNotices(client);
			// 6-A. Single Chat 입력창 IME 조합 중 Enter 무시 & 확정 후 단일 전송 + 끝글자 보존
			await client.evaluate(`(async () => {
				app.workspace.getLeavesOfType('lumina-chat').forEach((l) => l.detach());
				const leaf = app.workspace.getRightLeaf(false) || app.workspace.getLeaf(true);
				await leaf.setViewState({ type: 'lumina-chat', active: true });
				app.workspace.revealLeaf(leaf);
			})()`);
			await waitForOrThrow(
				() => client.evaluate(`Boolean(document.querySelector('.lumina-chat__input-area textarea'))`),
				'IME 테스트용 Single Chat 입력창 마운트',
				8000,
			);
			if (await client.evaluate(`document.querySelectorAll('.lumina-message').length > 0`)) {
				await physicalClick(client, input, '.lumina-chat__actions .lumina-chat__icon-btn:has(svg.lumina-message-plus)');
				await waitForOrThrow(
					() => client.evaluate(`document.querySelectorAll('.lumina-message').length === 0`),
					'IME 테스트용 채팅 초기화',
					5000,
				);
			}

			await physicalClick(client, input, '.lumina-chat__input-area textarea');
			await sleep(80);
			await client.send('Input.imeSetComposition', {
				text: '안녕하세',
				selectionStart: 4,
				selectionEnd: 4,
			});
			// 조합 중 Enter (isComposing / Process 방어 확인)
			await client.evaluate(`(() => {
				const ta = document.querySelector('.lumina-chat__input-area textarea');
				if (!ta) throw new Error('채팅 textarea를 찾을 수 없습니다.');
				ta.dispatchEvent(new KeyboardEvent('keydown', {
					key: 'Enter',
					code: 'Enter',
					bubbles: true,
					cancelable: true,
					isComposing: true,
				}));
			})()`);
			await sleep(250);

			const userCountDuringIme = await client.evaluate(`document.querySelectorAll('.lumina-message--user').length`);
			if (userCountDuringIme !== 0) {
				throw new Error(`한글 IME 조합 중 Enter로 조기 전송되었습니다 (count=${userCountDuringIme})`);
			}

			await client.send('Input.insertText', { text: '안녕하세요' });
			await sleep(80);
			const chatTextareaValue = await client.evaluate(`document.querySelector('.lumina-chat__input-area textarea')?.value || ''`);
			if (!chatTextareaValue.includes('안녕하세요')) {
				throw new Error(`IME 확정 후 입력값이 올바르지 않습니다: "${chatTextareaValue}"`);
			}

			await input.pressEnter();
			await waitForAssistantComplete(client, 1, '안녕하세요');
			const chatResult = await client.evaluate(`(() => {
				const userMsgs = Array.from(document.querySelectorAll('.lumina-message--user'));
				const text = (userMsgs[0]?.querySelector('.lumina-message__content')?.textContent || '').trim();
				return { count: userMsgs.length, text };
			})()`);
			if (chatResult.count !== 1 || chatResult.text !== '안녕하세요') {
				throw new Error(`채팅 IME 확정 전송 검증 실패: ${JSON.stringify(chatResult)}`);
			}

			// 6-B. Desktop Inline PromptBar IME 조합 중 Enter 무시 & 확정 후 제출
			await client.evaluate(`(async () => {
				const f = await app.vault.create('__lumina_e2e_ime_promptbar__.md', 'Korean IME prompt bar target paragraph.');
				const leaf = app.workspace.getLeaf(true);
				await leaf.openFile(f);
				app.workspace.setActiveLeaf(leaf, { focus: true });
			})()`);
			await waitForOrThrow(
				() => client.evaluate(`Boolean(app.workspace.activeEditor?.editor && app.workspace.getActiveFile()?.path === '__lumina_e2e_ime_promptbar__.md')`),
				'IME PromptBar 테스트 노트 활성화',
				5000,
			);
			await client.evaluate(`(() => {
				const ed = app.workspace.activeEditor?.editor;
				ed.focus();
				ed.setSelection({ line: 0, ch: 0 }, { line: 0, ch: ed.getLine(0).length });
				app.commands.executeCommandById('lumina:open-inline-prompt-bar');
			})()`);
			await waitForOrThrow(
				() => isElementInViewport(client, 'div.lumina-promptbar[data-phase="input"] textarea.lumina-promptbar-input'),
				'IME PromptBar input 단계 오픈',
				5000,
			);

			await physicalClick(client, input, 'textarea.lumina-promptbar-input');
			await sleep(80);
			await client.evaluate(`(() => {
				const ta = document.querySelector('textarea.lumina-promptbar-input');
				if (!ta) throw new Error('PromptBar textarea를 찾을 수 없습니다.');
				ta.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true, data: '한국' }));
				ta.value = '한국';
				ta.dispatchEvent(new Event('input', { bubbles: true }));
				ta.dispatchEvent(new KeyboardEvent('keydown', {
					key: 'Enter',
					code: 'Enter',
					bubbles: true,
					cancelable: true,
					isComposing: true,
				}));
			})()`);
			await sleep(150);
			// 비동기 상태 전이까지 감지하기 위해 sleep(150) 이후에 data-phase를 읽습니다.
			const promptBarPhaseDuringIme = await client.evaluate(`document.querySelector('div.lumina-promptbar')?.getAttribute('data-phase') || ''`);
			if (promptBarPhaseDuringIme !== 'input') {
				throw new Error(`PromptBar가 IME 조합 중 Enter에 제출되었습니다 (phase=${promptBarPhaseDuringIme})`);
			}

			await client.evaluate(`(() => {
				const ta = document.querySelector('textarea.lumina-promptbar-input');
				ta.value = '한국어 요약';
				ta.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: '한국어 요약' }));
				ta.dispatchEvent(new Event('input', { bubbles: true }));
			})()`);
			await input.pressEnter();
			await waitForOrThrow(
				() => isElementInViewport(client, 'div.lumina-promptbar[data-phase="review"] button.lumina-promptbar-btn.accept'),
				'IME 확정 후 PromptBar review 단계 전환',
				8000,
			);
			await input.pressEscape();

			reporter.record(
				'Korean IME Composition Guard (Chat Input & Inline PromptBar)',
				true,
				`ChatCount=${chatResult.count}, ChatText="${chatResult.text}", PromptBarGuardedDuringIme=true`,
				Date.now() - tIme,
			);
		} catch (err) {
			reporter.record('Korean IME Composition Guard (Chat Input & Inline PromptBar)', false, err.message, Date.now() - tIme);
		} finally {
			await client.evaluate(`(async () => {
				const p = '__lumina_e2e_ime_promptbar__.md';
				app.workspace.getLeavesOfType('lumina-chat').forEach((l) => l.detach());
				app.workspace.getLeavesOfType('markdown').forEach((l) => {
					if (l.view?.file?.path === p) l.detach();
				});
				const f = app.vault.getAbstractFileByPath(p);
				if (f) await app.vault.delete(f, true);
			})()`).catch(() => {});
		}

		// ── 7. Web Search E2E (SearXNG Mock: 정상 검색 & 검색 실패 복구) ──────
		const tWebSearch = Date.now();
		try {
			await dismissObsidianNotices(client);
			const wsBackup = await client.evaluate(`(async () => {
				const lumina = app.plugins.plugins['lumina'];
				const backup = {
					useNativeTools: lumina.settings.connections.providers[0]?.useNativeTools,
					webSearch: JSON.parse(JSON.stringify(lumina.settings.webSearch || {})),
				};
				lumina.settings.connections.providers[0].useNativeTools = true;
				lumina.settings.webSearch = {
					enabled: true,
					activeProviderId: 'searxng',
					maxResults: 3,
					maxContentLength: 2000,
					providers: [
						{ type: 'searxng', enabled: true, baseUrl: ${JSON.stringify(mockServer.baseUrl)} },
					],
				};
				await lumina.saveSettings();
				app.workspace.getLeavesOfType('lumina-chat').forEach((l) => l.detach());
				const leaf = app.workspace.getRightLeaf(false) || app.workspace.getLeaf(true);
				await leaf.setViewState({ type: 'lumina-chat', active: true });
				app.workspace.revealLeaf(leaf);
				return backup;
			})()`);

			try {
				await waitForOrThrow(
					() => client.evaluate(`Boolean(document.querySelector('.lumina-chat__input-area textarea'))`),
					'Web Search 테스트용 채팅창 마운트',
					8000,
				);
				if (await client.evaluate(`document.querySelectorAll('.lumina-message').length > 0`)) {
					await physicalClick(client, input, '.lumina-chat__actions .lumina-chat__icon-btn:has(svg.lumina-message-plus)');
					await waitForOrThrow(
						() => client.evaluate(`document.querySelectorAll('.lumina-message').length === 0`),
						'Web Search 테스트용 채팅 초기화',
						5000,
					);
				}

				mockServer.setSearchMode('ok');
				await sendChatPrompt(client, input, 'E2E_WEB_SEARCH:Obsidian Lumina');
				const wsOkReply = await waitForAssistantComplete(client, 1, 'Tool completed:', 12000);
				const searchReqs = mockServer.getSearchRequests();
				if (!searchReqs.some((r) => r.query.includes('Obsidian Lumina'))) {
					throw new Error(`SearXNG mock 서버에 검색 요청이 도달하지 않았습니다: ${JSON.stringify(searchReqs)}`);
				}

				// 검색 실패 시 로딩 스피너 고정/입력창 잠금 없이 복구되는지 검증
				mockServer.setSearchMode('error');
				await sendChatPrompt(client, input, 'E2E_WEB_SEARCH:Failing Query');
				await waitForAssistantComplete(client, 2, '', 12000);
				const failSearchReqs = mockServer.getSearchRequests();
				if (!failSearchReqs.some((r) => r.query.includes('Failing Query'))) {
					throw new Error(`실패 시나리오 검색 요청('Failing Query')이 mock 서버에 도달하지 않았습니다: ${JSON.stringify(failSearchReqs)}`);
				}

				const uiAfterSearchErr = await client.evaluate(`(() => {
					const ta = document.querySelector('.lumina-chat__input-area textarea');
					const hasCancel = Boolean(document.querySelector('.lumina-chat__send-btn--cancel'));
					return { hasTextarea: Boolean(ta), disabled: Boolean(ta?.disabled), hasCancel };
				})()`);
				if (!uiAfterSearchErr.hasTextarea || uiAfterSearchErr.disabled || uiAfterSearchErr.hasCancel) {
					throw new Error(`웹 검색 실패 후 입력창/로딩 상태가 잠겼습니다: ${JSON.stringify(uiAfterSearchErr)}`);
				}

				mockServer.setSearchMode('ok');
				await sendChatPrompt(client, input, 'E2E_AFTER_SEARCH_ERR');
				const wsRecoveryReply = await waitForAssistantComplete(client, 3, 'E2E_AFTER_SEARCH_ERR', 12000);

				reporter.record(
					'Web Search E2E (SearXNG Success, Failure & Input Recovery)',
					Boolean(wsOkReply && wsRecoveryReply),
					`SearchHits=${searchReqs.length}, RecoveredAfterError=true`,
					Date.now() - tWebSearch,
				);
			} finally {
				mockServer.setSearchMode('ok');
				await client.evaluate(`(async () => {
					const lumina = app.plugins.plugins['lumina'];
					if (!lumina) return;
					if (lumina.settings.connections.providers[0]) {
						lumina.settings.connections.providers[0].useNativeTools = ${JSON.stringify(wsBackup.useNativeTools)};
					}
					lumina.settings.webSearch = ${JSON.stringify(wsBackup.webSearch)};
					await lumina.saveSettings();
					app.workspace.getLeavesOfType('lumina-chat').forEach((l) => l.detach());
				})()`).catch(() => {});
			}
		} catch (err) {
			reporter.record('Web Search E2E (SearXNG Success, Failure & Input Recovery)', false, err.message, Date.now() - tWebSearch);
		}

		// ── 8. Network Error & Mid-Stream Drop Recovery E2E ──────────────────
		const tNetwork = Date.now();
		try {
			await dismissObsidianNotices(client);
			await client.evaluate(`(async () => {
				app.workspace.getLeavesOfType('lumina-chat').forEach((l) => l.detach());
				const leaf = app.workspace.getRightLeaf(false) || app.workspace.getLeaf(true);
				await leaf.setViewState({ type: 'lumina-chat', active: true });
				app.workspace.revealLeaf(leaf);
			})()`);
			await waitForOrThrow(
				() => client.evaluate(`Boolean(document.querySelector('.lumina-chat__input-area textarea'))`),
				'네트워크 단절 테스트용 채팅창 마운트',
				8000,
			);
			await dismissObsidianNotices(client);
			if (await client.evaluate(`document.querySelectorAll('.lumina-message').length > 0`)) {
				await physicalClick(client, input, '.lumina-chat__actions .lumina-chat__icon-btn:has(svg.lumina-message-plus)');
				await waitForOrThrow(
					() => client.evaluate(`document.querySelectorAll('.lumina-message').length === 0`),
					'네트워크 단절 테스트용 채팅 초기화',
					5000,
				);
			}

			// 8-A. Mid-Stream TCP 강제 절단 후 로딩/입력창 해제 및 부분 텍스트 또는 에러 표시 검증
			mockServer.setDropMidStreamOnce('mock-model-a');
			await sendChatPrompt(client, input, 'E2E_MIDSTREAM_DROP');
			const midDropUi = await waitForOrThrow(
				() =>
					client.evaluate(`(() => {
						const ta = document.querySelector('.lumina-chat__input-area textarea');
						const msgs = Array.from(document.querySelectorAll('.lumina-message--assistant'));
						const streaming = msgs.some((m) => m.classList.contains('is-streaming'));
						const hasCancel = Boolean(document.querySelector('.lumina-chat__send-btn--cancel'));
						if (msgs.length < 1 || streaming || hasCancel) return null;
						const last = msgs[msgs.length - 1];
						const text = (last?.querySelector('.lumina-message__content')?.textContent || last?.textContent || '').trim();
						return { disabled: Boolean(ta?.disabled), count: msgs.length, text };
					})()`),
				'스트림 중간 절단 후 로딩 종료 및 입력창 복구',
				10000,
			);
			if (midDropUi.disabled) {
				throw new Error('스트림 중간 절단 후 입력창 textarea가 비활성화 상태로 고정되었습니다.');
			}
			if (!midDropUi.text || (!midDropUi.text.includes('partial-before-drop') && !midDropUi.text.includes('⚠️'))) {
				throw new Error(`스트림 중간 절단 후 부분 텍스트 보존 또는 에러 표시가 누락되었습니다: ${JSON.stringify(midDropUi)}`);
			}

			// 8-B. 연결 거부(unreachable 로컬 포트) 기반 오프라인/네트워크 단절 후 에러 UI 및 복구 재전송 검증
			const countBeforeOffline = await client.evaluate(`document.querySelectorAll('.lumina-message--assistant').length`);
			const origBaseUrl = await client.evaluate(`(async () => {
				const lumina = app.plugins.plugins['lumina'];
				const prev = lumina.settings.connections.providers[0].baseUrl;
				lumina.settings.connections.providers[0].baseUrl = 'http://127.0.0.1:1/v1';
				await lumina.saveSettings();
				return prev;
			})()`);

			let offlineUi = null;
			try {
				await sendChatPrompt(client, input, 'E2E_OFFLINE_ERR');
				offlineUi = await waitForOrThrow(
					() =>
						client.evaluate(`(() => {
							const ta = document.querySelector('.lumina-chat__input-area textarea');
							const msgs = Array.from(document.querySelectorAll('.lumina-message--assistant'));
							const streaming = msgs.some((m) => m.classList.contains('is-streaming'));
							const hasCancel = Boolean(document.querySelector('.lumina-chat__send-btn--cancel'));
							if (msgs.length <= ${countBeforeOffline} || streaming || hasCancel) return null;
							const last = msgs[msgs.length - 1];
							const text = (last?.querySelector('.lumina-message__content')?.textContent || last?.textContent || '').trim();
							return {
								disabled: Boolean(ta?.disabled),
								count: msgs.length,
								text,
							};
						})()`),
					'연결 거부 에러 후 로딩 종료 및 입력창 복구',
					10000,
				);
				if (offlineUi.disabled) {
					throw new Error('네트워크 단절 에러 후 입력창 textarea가 비활성화 상태로 고정되었습니다.');
				}
				if (!offlineUi.text.includes('⚠️') || offlineUi.text.length <= 5) {
					throw new Error(`연결 거부 상태에서 에러 메시지 UI(⚠️)가 렌더링되지 않았습니다: ${JSON.stringify(offlineUi)}`);
				}
				if (offlineUi.text.includes('[RESP:mock-model-a]')) {
					throw new Error(`연결 거부 상태에서 예기치 않은 정상 응답이 수신되었습니다: ${offlineUi.text}`);
				}
			} finally {
				await client.evaluate(`(async () => {
					const lumina = app.plugins.plugins['lumina'];
					if (lumina?.settings?.connections?.providers?.[0]) {
						lumina.settings.connections.providers[0].baseUrl = ${JSON.stringify(origBaseUrl || mockServer.url)};
						await lumina.saveSettings();
					}
				})()`).catch(() => {});
			}

			await sendChatPrompt(client, input, 'E2E_ONLINE_RECOVERED');
			const recoveredReply = await waitForAssistantComplete(client, countBeforeOffline + 2, 'E2E_ONLINE_RECOVERED', 10000);

			reporter.record(
				'Network Error & Mid-Stream Drop Recovery',
				Boolean(recoveredReply),
				`MidStreamDropUi=${JSON.stringify(midDropUi.text.slice(0, 40))}, OfflineErrorRendered=${offlineUi.text.includes('⚠️')}, ConnectionRefusedRecovered=true`,
				Date.now() - tNetwork,
			);
		} catch (err) {
			reporter.record('Network Error & Mid-Stream Drop Recovery', false, err.message, Date.now() - tNetwork);
		} finally {
			mockServer.resetInjections?.();
			await client.evaluate(`app.workspace.getLeavesOfType('lumina-chat').forEach((l) => l.detach())`).catch(() => {});
		}

		// ── 9. Editor Live Preview Ghost Text Autocomplete & Inline Suggest ───
		const tAutocomplete = Date.now();
		try {
			const acBackup = await client.evaluate(`(async () => {
				const lumina = app.plugins.plugins['lumina'];
				const backup = {
					enableAutocomplete: lumina.settings.chat.enableAutocomplete,
					autocompleteWaitTimeMs: lumina.settings.chat.autocompleteWaitTimeMs,
				};
				lumina.settings.chat.enableAutocomplete = true;
				lumina.settings.chat.autocompleteWaitTimeMs = 150;
				await lumina.saveSettings();

				const f = await app.vault.create('__lumina_e2e_autocomplete__.md', 'Initial line ');
				const leaf = app.workspace.getLeaf(true);
				await leaf.openFile(f, { state: { mode: 'source', source: false } });
				app.workspace.setActiveLeaf(leaf, { focus: true });
				return backup;
			})()`);

			try {
				await waitForOrThrow(
					() => client.evaluate(`Boolean(app.workspace.activeEditor?.editor && app.workspace.getActiveFile()?.path === '__lumina_e2e_autocomplete__.md')`),
					'자동완성 Live Preview 노트 오픈',
					5000,
				);

				// 커서를 첫 줄 끝으로 이동 후 물리 텍스트 삽입으로 CM6 docChanged 트리거
				await client.evaluate(`(() => {
					const ed = app.workspace.activeEditor?.editor;
					ed.focus();
					ed.setCursor({ line: 0, ch: ed.getLine(0).length });
				})()`);
				await sleep(60);
				await client.send('Input.insertText', { text: 'E2E_AUTOCOMPLETE_PREFIX' });

				const ghostText = await waitForOrThrow(
					() => client.evaluate(`document.querySelector('.lumina-autocomplete-ghost')?.textContent || null`),
					'Ghost Text (.lumina-autocomplete-ghost) 렌더링',
					8000,
					100,
				);
				if (!ghostText.includes('completed ghost sentence.')) {
					throw new Error(`예상치 못한 Ghost Text: "${ghostText}"`);
				}

				// ArrowRight로 첫 단어(' completed')만 부분 수락
				await input.pressKey('ArrowRight', 'ArrowRight', 39);
				const afterArrow = await waitForOrThrow(
					() =>
						client.evaluate(`(() => {
							const doc = app.workspace.activeEditor?.editor?.getValue() || '';
							const rem = document.querySelector('.lumina-autocomplete-ghost')?.textContent || '';
							if (!doc.includes('E2E_AUTOCOMPLETE_PREFIX completed') || !rem.includes('ghost')) return null;
							return { doc, rem };
						})()`),
					'ArrowRight 단어별 부분 수락',
					4000,
				);

				// Tab으로 나머지 전체 수락 및 고스트 소멸 확인
				await input.pressKey('Tab', 'Tab', 9);
				await waitForOrThrow(
					() =>
						client.evaluate(`(() => {
							const doc = app.workspace.activeEditor?.editor?.getValue() || '';
							const ghost = document.querySelector('.lumina-autocomplete-ghost');
							return !ghost && doc.includes('E2E_AUTOCOMPLETE_PREFIX completed ghost sentence.');
						})()`),
					'Tab 잔여 제안 전체 수락 및 Ghost Text 제거',
					4000,
				);

				// 새 줄에서 Escape 취소 검증
				await client.send('Input.insertText', { text: '\nE2E_AUTOCOMPLETE_PREFIX' });
				await waitForOrThrow(
					() => client.evaluate(`document.querySelector('.lumina-autocomplete-ghost')?.textContent || null`),
					'Escape 취소 테스트용 Ghost Text 렌더링',
					8000,
					100,
				);
				const docBeforeEsc = await client.evaluate(`app.workspace.activeEditor?.editor?.getValue() || ''`);
				await input.pressEscape();
				await waitForOrThrow(
					() => client.evaluate(`!document.querySelector('.lumina-autocomplete-ghost')`),
					'Escape로 Ghost Text 제거',
					3000,
				);
				const docAfterEsc = await client.evaluate(`app.workspace.activeEditor?.editor?.getValue() || ''`);
				if (docBeforeEsc !== docAfterEsc) {
					throw new Error('Escape 취소 시 문서 내용이 변경되었습니다.');
				}

				// /ai InlineAISuggest 팝업 노출 검증
				await client.send('Input.insertText', { text: '\n/ai' });
				const suggestLabel = await waitForOrThrow(
					() => client.evaluate(`document.querySelector('.suggestion-container .lumina-inline-suggest-name')?.textContent || null`),
					'/ai InlineAISuggest 팝업 노출',
					5000,
					100,
				);
				await input.pressEscape();

				reporter.record(
					'Editor Live Preview Ghost Text & InlineAISuggest (/ai)',
					Boolean(afterArrow && suggestLabel),
					`Ghost="${ghostText.trim()}", PartialRemaining="${afterArrow.rem.trim()}", InlineSuggest="${suggestLabel}"`,
					Date.now() - tAutocomplete,
				);
			} finally {
				await client.evaluate(`(async () => {
					const lumina = app.plugins.plugins['lumina'];
					if (lumina) {
						lumina.settings.chat.enableAutocomplete = ${JSON.stringify(acBackup.enableAutocomplete)};
						lumina.settings.chat.autocompleteWaitTimeMs = ${JSON.stringify(acBackup.autocompleteWaitTimeMs)};
						await lumina.saveSettings();
					}
					const p = '__lumina_e2e_autocomplete__.md';
					app.workspace.getLeavesOfType('markdown').forEach((l) => {
						if (l.view?.file?.path === p) l.detach();
					});
					const f = app.vault.getAbstractFileByPath(p);
					if (f) await app.vault.delete(f, true);
				})()`).catch(() => {});
			}
		} catch (err) {
			reporter.record('Editor Live Preview Ghost Text & InlineAISuggest (/ai)', false, err.message, Date.now() - tAutocomplete);
		}

		// ── 10. Light/Dark Theme Switch & WCAG Contrast Audit ────────────────
		const tTheme = Date.now();
		try {
			const themeBackup = await client.evaluate(`(async () => {
				const lumina = app.plugins.plugins['lumina'];
				const origTheme = app.vault.getConfig?.('theme') || 'system';
				const wasLight = document.body.classList.contains('theme-light');
				const origDebugMode = lumina.settings.misc.debugMode;
				lumina.settings.misc.debugMode = true;
				await lumina.saveSettings();

				app.workspace.getLeavesOfType('lumina-chat').forEach((l) => l.detach());
				app.workspace.getLeavesOfType('lumina-debug-panel').forEach((l) => l.detach());

				const chatLeaf = app.workspace.getRightLeaf(false) || app.workspace.getLeaf(true);
				await chatLeaf.setViewState({ type: 'lumina-chat', active: true });
				app.workspace.revealLeaf(chatLeaf);
				return { origTheme, wasLight, origDebugMode };
			})()`);

			try {
				await waitForOrThrow(
					() => client.evaluate(`Boolean(document.querySelector('.lumina-chat__input-area textarea'))`),
					'테마 대비 점검용 Chat View 마운트',
					8000,
				);
				await dismissObsidianNotices(client);
				if (await client.evaluate(`document.querySelectorAll('.lumina-message').length > 0`)) {
					await physicalClick(client, input, '.lumina-chat__actions .lumina-chat__icon-btn:has(svg.lumina-message-plus)');
					await waitForOrThrow(
						() => client.evaluate(`document.querySelectorAll('.lumina-message').length === 0`),
						'테마 대비 점검용 채팅 초기화',
						5000,
					);
				}

				// 정상 응답 + 실패(error) 로그를 1건씩 생성해 Chat 및 Debug 배지가 모두 렌더링되도록 보장
				await sendChatPrompt(client, input, 'E2E_THEME_CONTRAST_CHECK');
				await waitForAssistantComplete(client, 1, 'E2E_THEME_CONTRAST_CHECK', 10000);

				await client.evaluate(`(async () => {
					const lumina = app.plugins.plugins['lumina'];
					const prevUrl = lumina.settings.connections.providers[0].baseUrl;
					lumina.settings.connections.providers[0].baseUrl = 'http://127.0.0.1:1/v1';
					await lumina.saveSettings();
					window.__e2eThemePrevUrl = prevUrl;
				})()`);
				try {
					await sendChatPrompt(client, input, 'E2E_THEME_ERR_LOG');
					await waitForOrThrow(
						() =>
							client.evaluate(`(() => {
								const msgs = Array.from(document.querySelectorAll('.lumina-message--assistant'));
								const streaming = msgs.some((m) => m.classList.contains('is-streaming'));
								const hasCancel = Boolean(document.querySelector('.lumina-chat__send-btn--cancel'));
								return msgs.length >= 2 && !streaming && !hasCancel;
							})()`),
						'테마 점검용 에러 로그 생성',
						8000,
					);
				} finally {
					await client.evaluate(`(async () => {
						const lumina = app.plugins.plugins['lumina'];
						if (window.__e2eThemePrevUrl && lumina?.settings?.connections?.providers?.[0]) {
							lumina.settings.connections.providers[0].baseUrl = window.__e2eThemePrevUrl;
							await lumina.saveSettings();
						}
						delete window.__e2eThemePrevUrl;
					})()`).catch(() => {});
				}

				await client.evaluate(`app.commands.executeCommandById('lumina:open-devlog')`);
				await waitForOrThrow(
					() => client.evaluate(`document.querySelectorAll('.lumina-debug__entry').length > 0`),
					'테마 대비 점검용 Debug Panel 로그 렌더링',
					5000,
				);

				const chatSelectors = [
					'.lumina-message--user .lumina-message__content',
					'.lumina-message--assistant .lumina-message__content',
					'.lumina-chat__input-area textarea',
				];
				const requiredDebugSelectors = [
					'.lumina-debug__entry-type--llm-request',
					'.lumina-debug__entry-type--llm-response',
					'.lumina-debug__entry-type--error',
					'.lumina-debug__entry-type--system',
					'.lumina-debug__entry-summary--error',
				];
				const optionalDebugSelectors = [
					'.lumina-debug__entry-type--rag',
				];

				const auditTheme = async (obsidianTheme, expectedBodyClass) => {
					await client.evaluate(`app.changeTheme(${JSON.stringify(obsidianTheme)})`);
					await waitForOrThrow(
						() => client.evaluate(`document.body.classList.contains(${JSON.stringify(expectedBodyClass)})`),
						`${expectedBodyClass} 테마 전환 완료`,
						5000,
					);
					await sleep(150);

					// 1) Chat View 탭 활성화 후 대비 검증 (전체 3/3 셀렉터 필수)
					await client.evaluate(`(() => {
						const leaf = app.workspace.getLeavesOfType('lumina-chat')[0];
						if (leaf) app.workspace.revealLeaf(leaf);
					})()`);
					await sleep(120);
					const chatRes = await evaluateElementsContrast(client, chatSelectors, 4.5);
					if (
						chatRes.checked.length !== chatSelectors.length ||
						chatRes.failures.length > 0 ||
						(chatRes.unparsed?.length ?? 0) > 0
					) {
						throw new Error(`${expectedBodyClass} Chat 대비 검증 실패: ${JSON.stringify(chatRes)}`);
					}

					// 2) Debug Panel 탭 활성화 후 배지/에러 요약 대비 검증 (필수 5/5 셀렉터 + 존재 시 RAG 배지 검증)
					await client.evaluate(`(() => {
						const leaf = app.workspace.getLeavesOfType('lumina-debug-panel')[0];
						if (leaf) app.workspace.revealLeaf(leaf);
					})()`);
					await sleep(120);
					const debugRes = await evaluateElementsContrast(client, requiredDebugSelectors, 4.5);
					if (
						debugRes.checked.length !== requiredDebugSelectors.length ||
						debugRes.failures.length > 0 ||
						(debugRes.unparsed?.length ?? 0) > 0
					) {
						throw new Error(`${expectedBodyClass} Debug 대비 검증 실패: ${JSON.stringify(debugRes)}`);
					}

					const hasRagEntry = await client.evaluate(`Boolean(document.querySelector('.lumina-debug__entry-type--rag'))`);
					let ragCheckedCount = 0;
					if (hasRagEntry) {
						const ragDebugRes = await evaluateElementsContrast(client, optionalDebugSelectors, 4.5);
						if (
							ragDebugRes.checked.length !== optionalDebugSelectors.length ||
							ragDebugRes.failures.length > 0 ||
							(ragDebugRes.unparsed?.length ?? 0) > 0
						) {
							throw new Error(`${expectedBodyClass} Debug RAG 배지 대비 검증 실패: ${JSON.stringify(ragDebugRes)}`);
						}
						ragCheckedCount = ragDebugRes.checked.length;
					}

					return {
						chatChecked: chatRes.checked.length,
						debugChecked: debugRes.checked.length + ragCheckedCount,
					};
				};

				const lightSummary = await auditTheme('moonstone', 'theme-light');
				const darkSummary = await auditTheme('obsidian', 'theme-dark');

				reporter.record(
					'Light/Dark Theme Switch & WCAG Contrast Audit',
					true,
					`Light(chat=${lightSummary.chatChecked}, debug=${lightSummary.debugChecked}), Dark(chat=${darkSummary.chatChecked}, debug=${darkSummary.debugChecked}) >= 4.5:1`,
					Date.now() - tTheme,
				);
			} finally {
				await client.evaluate(`(async () => {
					const lumina = app.plugins.plugins['lumina'];
					if (lumina) {
						lumina.settings.misc.debugMode = ${JSON.stringify(themeBackup.origDebugMode)};
						await lumina.saveSettings();
					}
					const restoreTheme = ${JSON.stringify(themeBackup.origTheme || (themeBackup.wasLight ? 'moonstone' : 'obsidian'))};
					try { app.changeTheme(restoreTheme); } catch {}
					app.workspace.getLeavesOfType('lumina-chat').forEach((l) => l.detach());
					app.workspace.getLeavesOfType('lumina-debug-panel').forEach((l) => l.detach());
				})()`).catch(() => {});
			}
		} catch (err) {
			reporter.record('Light/Dark Theme Switch & WCAG Contrast Audit', false, err.message, Date.now() - tTheme);
		}
	});
}
