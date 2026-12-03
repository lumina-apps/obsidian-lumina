/**
 * 핵심 데스크탑 기능 E2E 커버리지 보강 스위트 (CDP).
 * - Single Chat 스트리밍, 취소(Cancel), 메시지 수정 재전송, 재생성(Regenerate)
 * - Editor Auto-Link + Inline Diff (Reject / Accept)
 * - Editor Quick Action (`lumina:qa-summarize`) + Desktop Inline PromptBar
 * - Canvas 시각화 생성 (`lumina:visualize-canvas-current-note`)
 * - Backup & Restore (`lumina:restore-note-backup`) + Debug Panel 필터/검색
 */

import { physicalClick } from './pro-suites.mjs';

const TEST_FILES = [
	'__lumina_e2e_autolink_target__.md',
	'__lumina_e2e_autolink_host__.md',
	'__lumina_e2e_qa_promptbar__.md',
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
			id: '__e2e_mock_prov__',
			type: 'custom',
			name: 'E2E Core Mock',
			baseUrl: ${JSON.stringify(mockServer.url)},
			credential: 'e2e-mock-key',
			availableModels: ${JSON.stringify(mockServer.availableModels)},
			isVerified: true,
			useNativeTools: false,
		};
		lumina.settings.connections.providers = [mockProv];
		lumina.settings.connections.taskProviderId = '__e2e_mock_prov__';
		lumina.settings.connections.taskModelId = 'mock-model-a';
		lumina.settings.connections.quickActionProviderId = '__e2e_mock_prov__';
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
				proj.defaultProviderId = '__e2e_mock_prov__';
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
			const pickedSlow = await client.evaluate(`(() => {
				const items = Array.from(document.querySelectorAll('.lumina-model-selector__dropdown .lumina-popup-selector__item'));
				const slow = items.find((el) => (el.querySelector('.lumina-popup-selector__item-name')?.textContent || '').trim() === 'mock-slow');
				slow?.click();
				return Boolean(slow);
			})()`);
			if (!pickedSlow) throw new Error('mock-slow 모델을 선택할 수 없습니다.');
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
			await client.evaluate(`(() => {
				const items = Array.from(document.querySelectorAll('.lumina-model-selector__dropdown .lumina-popup-selector__item'));
				const itemA = items.find((el) => (el.querySelector('.lumina-popup-selector__item-name')?.textContent || '').trim() === 'mock-model-a');
				itemA?.click();
			})()`);
			await sleep(150);

			await sendChatPrompt(client, input, 'E2E_SINGLE_CHAT_ORIGINAL');
			await waitForAssistantComplete(client, 1, 'E2E_SINGLE_CHAT_ORIGINAL');

			// 사용자 메시지 Edit 버튼 클릭 -> 수정 -> ConfirmModal 확인 -> 수정된 응답 검증
			await client.evaluate(`(async () => {
				const editBtn =
					document.querySelector('.lumina-message--user .lumina-message__action-btn:has(svg.lucide-pencil, svg.pencil)') ||
					Array.from(document.querySelectorAll('.lumina-message--user .lumina-message__action-btn')).at(-1);
				if (!editBtn) throw new Error('사용자 메시지 수정 버튼을 찾을 수 없습니다.');
				editBtn.click();
				const dead = Date.now() + 2000;
				while (Date.now() < dead) {
					if (document.querySelector('.lumina-message__edit-textarea')) break;
					await new Promise((r) => setTimeout(r, 60));
				}
				const ta = document.querySelector('.lumina-message__edit-textarea');
				if (!ta) throw new Error('메시지 수정 textarea가 열리지 않았습니다.');
				const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set;
				setter.call(ta, 'E2E_SINGLE_CHAT_EDITED');
				ta.dispatchEvent(new Event('input', { bubbles: true }));
				document.querySelector('.lumina-message__edit-btn--primary')?.click();
			})()`);

			await waitForOrThrow(
				() => client.evaluate(`Boolean(document.querySelector('.modal-container button.mod-cta, .modal-container button.mod-warning'))`),
				'메시지 수정 ConfirmModal 노출',
				4000,
			);
			await client.evaluate(`document.querySelector('.modal-container button.mod-cta, .modal-container button.mod-warning')?.click()`);
			const editedReply = await waitForAssistantComplete(client, 1, 'E2E_SINGLE_CHAT_EDITED');

			// 어시스턴트 Regenerate 버튼 클릭 -> ConfirmModal 확인 -> Mock 요청 증가 & 재생성 완료 검증
			const reqCountBeforeRegen = mockServer.getChatRequests().length;
			await client.evaluate(`(() => {
				const regenBtn =
					document.querySelector('.lumina-message--assistant .lumina-message__action-btn:has(svg.lucide-refresh-cw, svg.refresh-cw)') ||
					Array.from(document.querySelectorAll('.lumina-message--assistant .lumina-message__action-btn')).at(-1);
				if (!regenBtn) throw new Error('어시스턴트 재생성 버튼을 찾을 수 없습니다.');
				regenBtn.click();
			})()`);
			await waitForOrThrow(
				() => client.evaluate(`Boolean(document.querySelector('.modal-container button.mod-cta, .modal-container button.mod-warning'))`),
				'어시스턴트 재생성 ConfirmModal 노출',
				4000,
			);
			await client.evaluate(`document.querySelector('.modal-container button.mod-cta, .modal-container button.mod-warning')?.click()`);
			const reqCountAfterRegen = await waitForOrThrow(
				() => (mockServer.getChatRequests().length > reqCountBeforeRegen ? mockServer.getChatRequests().length : null),
				'재생성 LLM 요청 발생',
				5000,
			);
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
				() => client.evaluate(`Boolean(document.querySelector('div.lumina-promptbar[data-phase="input"] textarea.lumina-promptbar-input'))`),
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
				() => client.evaluate(`Boolean(document.querySelector('div.lumina-promptbar[data-phase="review"] button.lumina-promptbar-btn.accept'))`),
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
			await client.evaluate(`(async () => {
				const lumina = app.plugins.plugins['lumina'];
				lumina.settings.misc.debugMode = true;
				await lumina.saveSettings();
				app.workspace.getLeavesOfType('lumina-debug-panel').forEach((l) => l.detach());
				app.commands.executeCommandById('lumina:open-devlog');
				app.commands.executeCommandById('lumina:open-chat');
			})()`);
			await waitForOrThrow(
				() => client.evaluate(`document.querySelectorAll('.lumina-debug__entry').length > 0`),
				'Debug Panel 로그 엔트리 렌더링',
				5000,
			);

			const debugUi = await client.evaluate(`(async () => {
				const filterBtns = Array.from(document.querySelectorAll('.lumina-debug__filter-btn'));
				const allBtn = filterBtns.find((b) => b.textContent?.trim() === 'All');
				const systemBtn = filterBtns.find((b) => b.textContent?.trim() === 'System');
				const errorBtn = filterBtns.find((b) => b.textContent?.trim() === 'Error');

				systemBtn?.click();
				await new Promise((r) => setTimeout(r, 120));
				const systemCount = document.querySelectorAll('.lumina-debug__entry').length;

				errorBtn?.click();
				await new Promise((r) => setTimeout(r, 120));
				const errorCount = document.querySelectorAll('.lumina-debug__entry').length;

				allBtn?.click();
				await new Promise((r) => setTimeout(r, 120));

				const searchIn = document.querySelector('input.lumina-debug__search-input');
				if (searchIn) {
					const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
					setter.call(searchIn, 'open-chat');
					searchIn.dispatchEvent(new Event('input', { bubbles: true }));
				}
				await new Promise((r) => setTimeout(r, 250));
				const matchBadge = document.querySelector('.lumina-debug__match-count')?.textContent?.trim() || '';
				return {
					systemCount,
					errorCount,
					matchBadge,
					filterWorked: systemCount > 0 && errorCount < systemCount,
					searchWorked: matchBadge.length > 0,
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
		}
	});
}
