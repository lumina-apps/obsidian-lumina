/**
 * 크로스세션 장기메모리(Long-Term Memory) 전용 CDP E2E 테스트 스위트.
 * - 자동 저장(Auto) + 볼트 파일 생성 + 헤더 뱃지 + 말풍선 단일 칩 + 크로스세션 프롬프트 주입 + Undo
 * - 전역/프로젝트 2단 분리 + 세션 일시 중지/재개(Pause/Resume)
 * - 승인 후 저장(Approval) 모드의 거부(Reject) 및 허용(Accept)
 * - 숨김 폴더(.lumina_e2e_memory_hidden) + 모달 편집 폴백 + RAG 제외 경로 동기화
 */

import { physicalClick } from './pro-suites.mjs';

const TEST_VISIBLE_ROOT = '__lumina_e2e_memory__';
const TEST_HIDDEN_ROOT = '.lumina_e2e_memory_hidden';
const TEST_PROJECT_ID = '__e2e_mem_proj__';
const TEST_PROJECT_NAME = 'E2E Memory Project';
const TEST_PROVIDER_ID = '__e2e_memory_mock_provider__';

async function sleep(ms) {
	return new Promise((resolve) => setTimeout(resolve, ms));
}

/** 조건이 true를 반환할 때까지 폴링 대기 */
async function waitFor(fn, timeoutMs = 15000, intervalMs = 150) {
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
	if (lastErr) throw lastErr;
	return null;
}

/**
 * 테스트 중 생성된 메모리 폴더(보이는 폴더 + 숨김 폴더)를 완전히 정리합니다.
 */
export async function cleanupMemoryArtifacts(client) {
	await client.evaluate(`(async () => {
		const visible = app.vault.getAbstractFileByPath(${JSON.stringify(TEST_VISIBLE_ROOT)});
		if (visible) {
			try { await app.vault.delete(visible, true); } catch {}
		}
		try {
			if (await app.vault.adapter.exists(${JSON.stringify(TEST_VISIBLE_ROOT)})) {
				await app.vault.adapter.rmdir(${JSON.stringify(TEST_VISIBLE_ROOT)}, true);
			}
		} catch {}
		try {
			if (await app.vault.adapter.exists(${JSON.stringify(TEST_HIDDEN_ROOT)})) {
				await app.vault.adapter.rmdir(${JSON.stringify(TEST_HIDDEN_ROOT)}, true);
			}
		} catch {}
	})()`);
}

/** 채팅 입력창에 텍스트를 입력하고 전송 버튼을 클릭합니다. */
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

/** 어시스턴트 응답 스트리밍이 완료되고 기대 개수의 어시스턴트 메시지가 렌더될 때까지 대기 */
async function waitForAssistantComplete(client, minAssistantCount, timeoutMs = 15000) {
	return waitFor(async () => {
		const state = await client.evaluate(`(() => {
			const msgs = Array.from(document.querySelectorAll('.lumina-message--assistant'));
			const streaming = msgs.some((m) => m.classList.contains('is-streaming'));
			const hasCancelBtn = Boolean(document.querySelector('.lumina-chat__send-btn--cancel'));
			if (msgs.length < ${minAssistantCount} || streaming || hasCancelBtn) return null;
			const last = msgs[msgs.length - 1];
			return {
				count: msgs.length,
				lastText: (last.querySelector('.lumina-message__content')?.textContent || '').trim(),
			};
		})()`);
		return state;
	}, timeoutMs, 150);
}

/** 마지막 Mock 요청의 system 프롬프트 텍스트를 반환 */
function getLastSystemPrompt(mockServer) {
	const reqs = mockServer.getChatRequests();
	if (reqs.length === 0) return '';
	const last = reqs[reqs.length - 1];
	return (last.messages || [])
		.filter((m) => m.role === 'system')
		.map((m) => (typeof m.content === 'string' ? m.content : JSON.stringify(m.content)))
		.join('\n');
}

/**
 * 크로스세션 장기메모리 전체 E2E 스위트를 실행합니다.
 */
export async function runLongTermMemorySuite(client, input, reporter, mockServer) {
	reporter.startSuite('Cross-Session Long-Term Memory E2E');

	// 초기 상태 백업
	const backupJson = await client.evaluate(`(() => {
		const lumina = app.plugins.plugins['lumina'];
		if (!lumina) throw new Error('Lumina plugin not loaded');
		return JSON.stringify(lumina.settings);
	})()`);

	try {
		await cleanupMemoryArtifacts(client);
		mockServer.clearRequests();

		// Mock 프로바이더 + 장기메모리(auto) + 에이전트 활성화 + 채팅 뷰 열기
		await client.evaluate(`(async () => {
			const lumina = app.plugins.plugins['lumina'];
			const mockProvider = {
				id: ${JSON.stringify(TEST_PROVIDER_ID)},
				name: 'E2E Memory Mock',
				type: 'custom',
				baseUrl: ${JSON.stringify(mockServer.url)},
				credential: 'e2e-mock-key',
				isVerified: true,
				availableModels: ['mock-model-a'],
				useNativeTools: true,
			};
			// 기존 프로바이더/CLI 바인딩으로 요청이 새지 않도록 테스트 동안 Mock 프로바이더만 활성화
			lumina.settings.connections.providers = [mockProvider];
			lumina.settings.connections.taskProviderId = ${JSON.stringify(TEST_PROVIDER_ID)};
			lumina.settings.connections.taskModelId = 'mock-model-a';
			lumina.settings.chat.agentEnabled = true;
			lumina.settings.chat.streaming = true;
			lumina.settings.chat.autoSaveHistory = false;
			lumina.settings.memory = {
				enabled: true,
				rootPath: ${JSON.stringify(TEST_VISIBLE_ROOT)},
				writeMode: 'auto',
				maxTotalTokens: 1500,
			};

			// 테스트용 보조 프로젝트 등록 (전역/프로젝트 분리 검증용)
			const projects = lumina.settings.projects?.list || [];
			if (!projects.some((p) => p.id === ${JSON.stringify(TEST_PROJECT_ID)})) {
				projects.push({
					id: ${JSON.stringify(TEST_PROJECT_ID)},
					name: ${JSON.stringify(TEST_PROJECT_NAME)},
					systemPromptId: '',
					ragIncludedPaths: [],
					ragExcludedPaths: [],
				});
			}
			lumina.settings.projects.activeProjectId = 'default';
			await lumina.saveSettings();
			await lumina.ensureMemoryManager();
			lumina.syncMemoryExcludedPathsToRag();

			// 채팅 뷰 새로 열기
			app.workspace.getLeavesOfType('lumina-chat').forEach((l) => l.detach());
			const leaf = app.workspace.getRightLeaf(false) || app.workspace.getLeaf(true);
			await leaf.setViewState({ type: 'lumina-chat', active: true });
			app.workspace.revealLeaf(leaf);
		})()`);

		await waitFor(
			() => client.evaluate(`Boolean(document.querySelector('.lumina-chat__input-area textarea'))`),
			10000,
		);
		if (await client.evaluate(`document.querySelectorAll('.lumina-message').length > 0`)) {
			await physicalClick(client, input, '.lumina-chat__actions .lumina-chat__icon-btn:nth-last-child(3)');
			await waitFor(
				() => client.evaluate(`document.querySelectorAll('.lumina-message').length === 0`),
				5000,
			);
		}
		await sleep(300);

		// ── 1. Auto-Save + 헤더 뱃지 + 말풍선 단일 칩 + 크로스세션 참조 + Undo ──
		const t1 = Date.now();
		try {
			await sendChatPrompt(client, input, 'E2E_MEMORY_SAVE_GLOBAL: Always write Korean JSDoc');
			const reply1 = await waitForAssistantComplete(client, 1);
			if (!reply1) throw new Error('어시스턴트 응답 대기 시간 초과');

			// 볼트 파일 생성 및 헤더 뱃지/말풍선 칩 확인
			const afterSave = await waitFor(async () => {
				const res = await client.evaluate(`(async () => {
					const path = ${JSON.stringify(`${TEST_VISIBLE_ROOT}/global.md`)};
					const exists = await app.vault.adapter.exists(path);
					const content = exists ? await app.vault.adapter.read(path) : '';
					const badgeCount = document.querySelector('.lumina-memory-badge__count')?.textContent?.trim() || '';
					const chipCount = document.querySelectorAll('.lumina-message--assistant .lumina-message__memory-badge').length;
					if (!exists || !content.includes('Always write Korean JSDoc') || badgeCount !== '1' || chipCount !== 1) {
						return null;
					}
					return { exists, badgeCount, chipCount };
				})()`);
				return res;
			}, 8000);
			if (!afterSave) throw new Error('자동 저장 후 파일/뱃지/칩 검증 실패');

			// 새 대화(New Chat) 시작 후 크로스세션 프롬프트 주입 검증
			await physicalClick(client, input, '.lumina-chat__actions .lumina-chat__icon-btn:nth-last-child(3)');
			await waitFor(
				() => client.evaluate(`document.querySelectorAll('.lumina-message--assistant').length === 0`),
				5000,
			);
			mockServer.clearRequests();

			await sendChatPrompt(client, input, 'E2E_MEMORY_CHECK_CROSS_SESSION');
			const reply2 = await waitForAssistantComplete(client, 1);
			if (!reply2) throw new Error('크로스세션 응답 대기 시간 초과');

			const crossSys = getLastSystemPrompt(mockServer);
			const hasCrossSessionMemory =
				crossSys.includes('<long_term_memory>') &&
				crossSys.includes('Always write Korean JSDoc');
			// 일반 대화 턴에는 말풍선 메모리 칩이 추가되지 않아야 함 (난잡화 방지 검증)
			const normalTurnChipCount = await client.evaluate(
				`document.querySelectorAll('.lumina-message--assistant .lumina-message__memory-badge').length`,
			);
			if (!hasCrossSessionMemory || normalTurnChipCount !== 0) {
				throw new Error(
					`크로스세션 검증 실패: injected=${hasCrossSessionMemory}, normalTurnChipCount=${normalTurnChipCount}`,
				);
			}

			// 추가 기억 저장 후 말풍선 칩 팝오버에서 Undo 실행 검증
			await sendChatPrompt(client, input, 'E2E_MEMORY_SAVE_GLOBAL: Temp undo item');
			const reply3 = await waitForAssistantComplete(client, 2);
			if (!reply3) throw new Error('Undo 테스트용 저장 응답 대기 시간 초과');

			await waitFor(
				() =>
					client.evaluate(
						`document.querySelector('.lumina-memory-badge__count')?.textContent?.trim() === '2'`,
					),
				5000,
			);

			// 말풍선 칩 클릭 → Undo 클릭
			await physicalClick(client, input, '.lumina-message--assistant .lumina-message__memory-badge');
			await waitFor(
				() => client.evaluate(`Boolean(document.querySelector('.lumina-message__memory-popover'))`),
				4000,
			);
			await physicalClick(client, input, '.lumina-message__memory-popover .lumina-message__memory-action-btn');

			const afterUndo = await waitFor(async () => {
				return client.evaluate(`(async () => {
					const content = await app.vault.adapter.read(${JSON.stringify(`${TEST_VISIBLE_ROOT}/global.md`)});
					const badgeCount = document.querySelector('.lumina-memory-badge__count')?.textContent?.trim() || '';
					if (content.includes('Temp undo item') || badgeCount !== '1') return null;
					return { badgeCount, stillHasFirst: content.includes('Always write Korean JSDoc') };
				})()`);
			}, 6000);
			if (!afterUndo?.stillHasFirst) {
				throw new Error('Undo 후 파일 또는 헤더 뱃지 복구 검증 실패');
			}

			reporter.record(
				'Auto-Save, Cross-Session Injection, Decluttered Bubble & Undo',
				true,
				`Badge=1, CrossSessionInjected=true, NormalTurnChips=0, UndoRestored=true`,
				Date.now() - t1,
			);
		} catch (err) {
			reporter.record('Auto-Save, Cross-Session Injection, Decluttered Bubble & Undo', false, err.message, Date.now() - t1);
		}

		// ── 2. 전역/프로젝트 2단 분리 + 세션 일시 중지(Pause/Resume) ─────────
		const t2 = Date.now();
		try {
			// default 프로젝트 전용 기억 저장
			const countBefore = await client.evaluate(`document.querySelectorAll('.lumina-message--assistant').length`);
			await sendChatPrompt(client, input, 'E2E_MEMORY_SAVE_PROJECT: Default project secret');
			await waitForAssistantComplete(client, countBefore + 1);

			const defaultProjFileOk = await waitFor(async () => {
				return client.evaluate(`(async () => {
					const p = ${JSON.stringify(`${TEST_VISIBLE_ROOT}/projects/default.md`)};
					if (!(await app.vault.adapter.exists(p))) return false;
					const text = await app.vault.adapter.read(p);
					return text.includes('Default project secret');
				})()`);
			}, 6000);
			if (!defaultProjFileOk) throw new Error('default 프로젝트 메모리 파일 생성 실패');

			// 테스트 프로젝트로 전환
			await client.evaluate(`(async () => {
				const lumina = app.plugins.plugins['lumina'];
				lumina.settings.projects.activeProjectId = ${JSON.stringify(TEST_PROJECT_ID)};
				await lumina.saveSettings();
			})()`);

			await waitFor(
				() =>
					client.evaluate(
						`document.querySelector('.lumina-memory-badge__count')?.textContent?.trim() === '1'`,
					),
				5000,
			);

			mockServer.clearRequests();
			const beforeSwitchCount = await client.evaluate(`document.querySelectorAll('.lumina-message--assistant').length`);
			await sendChatPrompt(client, input, 'E2E_MEMORY_PROJECT_ISOLATION_CHECK');
			await waitForAssistantComplete(client, beforeSwitchCount + 1);

			const projSys = getLastSystemPrompt(mockServer);
			const isolatedOk =
				projSys.includes('Always write Korean JSDoc') &&
				!projSys.includes('Default project secret');
			if (!isolatedOk) {
				throw new Error('프로젝트 전환 후 메모리 분리 검증 실패');
			}

			// 헤더 뱃지 팝오버 → 이번 세션 일시 중지 클릭
			await physicalClick(client, input, '.lumina-memory-badge');
			await waitFor(
				() => client.evaluate(`Boolean(document.querySelector('.lumina-memory-popover'))`),
				4000,
			);
			await physicalClick(client, input, '.lumina-memory-popover__actions .lumina-memory-popover__btn');
			await waitFor(
				() => client.evaluate(`Boolean(document.querySelector('.lumina-memory-badge.is-paused'))`),
				4000,
			);
			// 팝오버 닫기
			await physicalClick(client, input, '.lumina-memory-badge');

			mockServer.clearRequests();
			const beforePausedCount = await client.evaluate(`document.querySelectorAll('.lumina-message--assistant').length`);
			await sendChatPrompt(client, input, 'E2E_MEMORY_PAUSED_CHECK');
			await waitForAssistantComplete(client, beforePausedCount + 1);

			const pausedSys = getLastSystemPrompt(mockServer);
			if (pausedSys.includes('<long_term_memory>')) {
				throw new Error('세션 일시 중지 상태에서 장기메모리가 프롬프트에 주입되었습니다.');
			}

			// 세션 재개
			await physicalClick(client, input, '.lumina-memory-badge');
			await waitFor(
				() => client.evaluate(`Boolean(document.querySelector('.lumina-memory-popover'))`),
				4000,
			);
			await physicalClick(client, input, '.lumina-memory-popover__actions .lumina-memory-popover__btn');
			await waitFor(
				() => client.evaluate(`!document.querySelector('.lumina-memory-badge.is-paused')`),
				4000,
			);
			await physicalClick(client, input, '.lumina-memory-badge');

			reporter.record(
				'Global/Project Scope Isolation & Session Pause/Resume',
				true,
				'ProjectIsolation=true, PausedSkippedInjection=true, Resumed=true',
				Date.now() - t2,
			);
		} catch (err) {
			reporter.record('Global/Project Scope Isolation & Session Pause/Resume', false, err.message, Date.now() - t2);
		}

		// ── 3. 승인 후 저장(approval) 모드: Reject & Accept ───────────────────
		const t3 = Date.now();
		try {
			await client.evaluate(`(async () => {
				const lumina = app.plugins.plugins['lumina'];
				lumina.settings.memory.writeMode = 'approval';
				await lumina.saveSettings();
			})()`);

			// 3a. Reject 테스트
			const beforeRejectCount = await client.evaluate(`document.querySelectorAll('.lumina-message--assistant').length`);
			await sendChatPrompt(client, input, 'E2E_MEMORY_SAVE_GLOBAL: Rejected approval fact');
			const rejectCardVisible = await waitFor(
				() => client.evaluate(`Boolean(document.querySelector('.lumina-inline-approval-card'))`),
				8000,
			);
			if (!rejectCardVisible) throw new Error('승인 모드 Reject용 인라인 승인 카드가 표시되지 않았습니다.');

			await physicalClick(client, input, '.lumina-inline-approval-btn-reject');
			await waitForAssistantComplete(client, beforeRejectCount + 1);

			const rejectedContent = await client.evaluate(
				`app.vault.adapter.read(${JSON.stringify(`${TEST_VISIBLE_ROOT}/global.md`)})`,
			);
			if (rejectedContent.includes('Rejected approval fact')) {
				throw new Error('거부한 메모리 항목이 파일에 기록되었습니다.');
			}

			// 3b. Accept 테스트
			const beforeAcceptCount = await client.evaluate(`document.querySelectorAll('.lumina-message--assistant').length`);
			await sendChatPrompt(client, input, 'E2E_MEMORY_SAVE_GLOBAL: Approved memory fact');
			const acceptCardVisible = await waitFor(
				() => client.evaluate(`Boolean(document.querySelector('.lumina-inline-approval-card'))`),
				8000,
			);
			if (!acceptCardVisible) throw new Error('승인 모드 Accept용 인라인 승인 카드가 표시되지 않았습니다.');

			await physicalClick(client, input, '.lumina-inline-approval-footer .mod-cta');
			await waitForAssistantComplete(client, beforeAcceptCount + 1);

			const acceptedOk = await waitFor(async () => {
				const text = await client.evaluate(
					`app.vault.adapter.read(${JSON.stringify(`${TEST_VISIBLE_ROOT}/global.md`)})`,
				);
				return text.includes('Approved memory fact');
			}, 6000);
			if (!acceptedOk) throw new Error('승인한 메모리 항목이 파일에 기록되지 않았습니다.');

			reporter.record(
				'Approval Mode (Reject & Accept via InlineApprovalQueue)',
				true,
				'RejectedNotSaved=true, ApprovedSaved=true',
				Date.now() - t3,
			);
		} catch (err) {
			reporter.record('Approval Mode (Reject & Accept via InlineApprovalQueue)', false, err.message, Date.now() - t3);
		}

		// ── 4. 숨김 폴더(.lumina_e2e_memory_hidden) + 모달 편집 + RAG 제외 ────
		const t4 = Date.now();
		try {
			const hiddenCheck = await client.evaluate(`(async () => {
				const lumina = app.plugins.plugins['lumina'];
				lumina.settings.memory.rootPath = ${JSON.stringify(TEST_HIDDEN_ROOT)};
				lumina.settings.memory.writeMode = 'auto';
				await lumina.saveSettings();
				lumina.memoryManager?.invalidateCache();
				lumina.syncMemoryExcludedPathsToRag();

				const mgr = await lumina.ensureMemoryManager();
				await mgr.saveMemory('global', 'Hidden folder initial fact');
				const path = ${JSON.stringify(`${TEST_HIDDEN_ROOT}/global.md`)};
				const exists = await app.vault.adapter.exists(path);
				const ragExcludedOk = lumina.indexer
					? (lumina.indexer.memoryExcludedPaths || []).includes(${JSON.stringify(TEST_HIDDEN_ROOT)})
					: true;
				return { exists, ragExcludedOk };
			})()`);
			if (!hiddenCheck.exists || !hiddenCheck.ragExcludedOk) {
				throw new Error(`숨김 폴더 저장/RAG 제외 실패: ${JSON.stringify(hiddenCheck)}`);
			}

			// 헤더 팝오버 → 전역 메모리 열기 → 숨김 폴더이므로 MemoryFileModal 오픈 확인
			await physicalClick(client, input, '.lumina-memory-badge');
			await waitFor(
				() => client.evaluate(`Boolean(document.querySelector('.lumina-memory-popover'))`),
				4000,
			);
			await physicalClick(client, input, '.lumina-memory-popover__actions .lumina-memory-popover__btn:nth-child(2)');

			const modalOpened = await waitFor(
				() =>
					client.evaluate(`(() => {
						const ta = document.querySelector('.lumina-memory-file-modal__textarea');
						return Boolean(ta && ta.value.includes('Hidden folder initial fact'));
					})()`),
				5000,
			);
			if (!modalOpened) throw new Error('숨김 폴더 메모리 편집 모달이 열리지 않았습니다.');

			// 모달에서 내용 추가 후 저장
			await client.evaluate(`(() => {
				const ta = document.querySelector('.lumina-memory-file-modal__textarea');
				ta.value = ta.value + '\\n- [m2] Edited inside modal\\n';
				ta.dispatchEvent(new Event('input', { bubbles: true }));
			})()`);
			await physicalClick(client, input, '.lumina-memory-file-modal__actions .mod-cta');

			const modalSaved = await waitFor(async () => {
				const content = await client.evaluate(
					`app.vault.adapter.read(${JSON.stringify(`${TEST_HIDDEN_ROOT}/global.md`)})`,
				);
				return content.includes('Edited inside modal');
			}, 5000);
			if (!modalSaved) throw new Error('모달 편집 내용이 숨김 폴더 파일에 저장되지 않았습니다.');

			reporter.record(
				'Hidden Folder Support, Modal Fallback Editor & RAG Exclusion',
				true,
				'HiddenWrite=true, ModalEditSaved=true, RagExcluded=true',
				Date.now() - t4,
			);
		} catch (err) {
			reporter.record('Hidden Folder Support, Modal Fallback Editor & RAG Exclusion', false, err.message, Date.now() - t4);
		}
	} finally {
		// 열린 모달/채팅 탭 및 임시 아티팩트 정리 + 설정 원상복구
		await client.evaluate(`(async () => {
			document.querySelectorAll('.modal-close-button').forEach((btn) => btn.click());
			activeDocument?.querySelectorAll?.('.modal-close-button')?.forEach((btn) => btn.click());
			app.workspace.getLeavesOfType('lumina-chat').forEach((l) => l.detach());
			const lumina = app.plugins.plugins['lumina'];
			if (lumina) {
				lumina.memoryManager?.destroy();
				lumina.memoryManager = null;
				lumina.settings = JSON.parse(${JSON.stringify(backupJson)});
				await lumina.saveSettings();
				lumina.syncMemoryExcludedPathsToRag();
			}
		})()`).catch(() => {});
		await cleanupMemoryArtifacts(client).catch(() => {});
	}
}
