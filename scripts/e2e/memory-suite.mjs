/**
 * 크로스세션 장기메모리(Long-Term Memory) 전용 CDP E2E 테스트 스위트.
 * - 자동 저장(Auto) + 볼트 파일 생성 + 헤더 뱃지 + 말풍선 단일 칩 + 크로스세션 프롬프트 주입 + Undo
 * - 수정/삭제 도구(lumina_update_memory, lumina_delete_memory) 및 중복 저장 방지
 * - 전역/프로젝트 2단 분리 + QuickSettings 빠른 토글(Disable/Enable)
 * - 승인 후 저장(Approval) 모드의 거부(Reject) 및 허용(Accept)
 * - 숨김 폴더(.lumina_e2e_memory_hidden) + 모달 편집 폴백 + RAG 제외 경로 동기화
 */

import { dismissObsidianNotices, physicalClick } from './pro-suites.mjs';

const TEST_VISIBLE_ROOT = '__lumina_e2e_memory__';
const TEST_HIDDEN_ROOT = '.lumina_e2e_memory_hidden';
const TEST_PROJECT_ID = '__e2e_mem_proj__';
const TEST_PROJECT_NAME = 'E2E Memory Project';
const TEST_PROVIDER_ID = 'e2e-memory-mock-provider';
const NEW_CHAT_BTN_SELECTOR = '.lumina-chat__actions .lumina-chat__icon-btn:has(svg.lumina-message-plus)';
const QUICK_SETTINGS_BTN_SELECTOR = '.lumina-chat__actions .lumina-chat__icon-btn:has(svg.lucide-settings)';
const QS_MEMORY_SWITCH_SELECTOR = '.lumina-qs__toggles .lumina-qs__toggle-row:first-child .lumina-qs__switch';

async function sleep(ms) {
	return new Promise((resolve) => setTimeout(resolve, ms));
}

/** 조건이 true를 반환할 때까지 폴링 대기하며, 타임아웃 시 명시적으로 예외를 발생시킵니다. */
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
		throw new Error(`${description} 대기 중 오류 발생: ${lastErr.message}`);
	}
	throw new Error(`${description} 대기 시간 초과 (${timeoutMs}ms)`);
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

/** 채팅 입력창에 텍스트를 입력하고 전송 버튼을 클릭한 뒤 전송 접수를 확인합니다. */
async function sendChatPrompt(client, input, text) {
	const beforeUserCount = await client.evaluate(
		`document.querySelectorAll('.lumina-message--user').length`,
	);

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

	// Svelte 반응성으로 전송 버튼이 활성화(!disabled)될 때까지 대기
	await waitForOrThrow(
		() =>
			client.evaluate(`(() => {
				const btn = document.querySelector('.lumina-chat__send-btn:not(.lumina-chat__send-btn--cancel)');
				return Boolean(btn && !btn.disabled);
			})()`),
		'채팅 전송 버튼 활성화',
		5000,
		50,
	);

	// 간헐적 포커스 전환/레이아웃 시프트로 물리 클릭이 유실되는 경우를 대비해 전송 접수 확인 후 최대 3회 재시도
	const maxAttempts = 3;
	for (let attempt = 1; attempt <= maxAttempts; attempt++) {
		await dismissObsidianNotices(client);
		await physicalClick(client, input, '.lumina-chat__send-btn:not(.lumina-chat__send-btn--cancel)');

		const deadline = Date.now() + 1000;
		let submitted = false;
		while (Date.now() < deadline) {
			submitted = await client.evaluate(`(() => {
				const userCount = document.querySelectorAll('.lumina-message--user').length;
				const hasCancelBtn = Boolean(document.querySelector('.lumina-chat__send-btn--cancel'));
				const taVal = (document.querySelector('.lumina-chat__input-area textarea')?.value || '').trim();
				return userCount > ${beforeUserCount} || hasCancelBtn || taVal.length === 0;
			})()`);
			if (submitted) return;
			await sleep(50);
		}

		if (attempt < maxAttempts) {
			await sleep(100);
		}
	}

	const diag = await client.evaluate(`(() => {
		const ta = document.querySelector('.lumina-chat__input-area textarea');
		const btn = document.querySelector('.lumina-chat__send-btn:not(.lumina-chat__send-btn--cancel)');
		return {
			userCount: document.querySelectorAll('.lumina-message--user').length,
			assistantCount: document.querySelectorAll('.lumina-message--assistant').length,
			taLen: (ta?.value || '').length,
			sendBtnDisabled: btn ? Boolean(btn.disabled) : null,
			hasCancelBtn: Boolean(document.querySelector('.lumina-chat__send-btn--cancel')),
		};
	})()`);
	throw new Error(`채팅 전송 버튼 클릭 후 전송이 접수되지 않았습니다 (${JSON.stringify(diag)})`);
}

/** 어시스턴트 응답 스트리밍이 완료되고 기대 개수의 어시스턴트 메시지가 렌더될 때까지 대기 */
async function waitForAssistantComplete(client, minAssistantCount, timeoutMs = 15000) {
	let lastSnapshot = null;
	try {
		return await waitForOrThrow(
			async () => {
				const state = await client.evaluate(`(() => {
					const msgs = Array.from(document.querySelectorAll('.lumina-message--assistant'));
					const userCount = document.querySelectorAll('.lumina-message--user').length;
					const streaming = msgs.some((m) => m.classList.contains('is-streaming'));
					const hasCancelBtn = Boolean(document.querySelector('.lumina-chat__send-btn--cancel'));
					const taLen = (document.querySelector('.lumina-chat__input-area textarea')?.value || '').length;
					const last = msgs[msgs.length - 1];
					const lastText = last ? (last.querySelector('.lumina-message__content')?.textContent || '').trim() : '';
					const snapshot = {
						count: msgs.length,
						userCount,
						streaming,
						hasCancelBtn,
						taLen,
						lastText: lastText.slice(0, 120),
					};
					if (msgs.length < ${minAssistantCount} || streaming || hasCancelBtn || lastText.length === 0) {
						return { done: false, snapshot };
					}
					return { done: true, count: msgs.length, lastText };
				})()`);
				if (state?.done) {
					return { count: state.count, lastText: state.lastText };
				}
				if (state?.snapshot) {
					lastSnapshot = state.snapshot;
				}
				return null;
			},
			`어시스턴트 응답 완료 (최소 ${minAssistantCount}개)`,
			timeoutMs,
			150,
		);
	} catch (err) {
		if (lastSnapshot) {
			throw new Error(`${err.message} | state=${JSON.stringify(lastSnapshot)}`);
		}
		throw err;
	}
}

/** 특정 user 마커가 포함된 실제 채팅 요청(제목 생성 요청 제외)의 system 프롬프트 텍스트를 반환 */
function getSystemPromptForUserMarker(mockServer, userMarker) {
	const reqs = mockServer.getChatRequests();
	for (let i = reqs.length - 1; i >= 0; i--) {
		const req = reqs[i];
		const msgs = req.messages || [];
		const sysText = msgs
			.filter((m) => m.role === 'system')
			.map((m) => (typeof m.content === 'string' ? m.content : JSON.stringify(m.content)))
			.join('\n');
		if (sysText.includes('title generator')) continue;
		const hasMarker = msgs.some(
			(m) => m.role === 'user' && String(typeof m.content === 'string' ? m.content : JSON.stringify(m.content)).includes(userMarker),
		);
		if (hasMarker) {
			return sysText;
		}
	}
	throw new Error(`mockServer 요청에서 user 마커(${userMarker})가 포함된 채팅 요청을 찾지 못했습니다 (total=${reqs.length}).`);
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

		await waitForOrThrow(
			() => client.evaluate(`Boolean(document.querySelector('.lumina-chat__input-area textarea'))`),
			'채팅 입력창 마운트',
			10000,
		);
		if (await client.evaluate(`document.querySelectorAll('.lumina-message').length > 0`)) {
			await dismissObsidianNotices(client);
			await physicalClick(client, input, NEW_CHAT_BTN_SELECTOR);
			await waitForOrThrow(
				() => client.evaluate(`document.querySelectorAll('.lumina-message').length === 0`),
				'기존 채팅 메시지 초기화',
				5000,
			);
		}
		await sleep(300);

		// ── 1. Auto-Save + 헤더 뱃지 + 말풍선 단일 칩 + 크로스세션 참조 + Undo ──
		const t1 = Date.now();
		try {
			await sendChatPrompt(client, input, 'E2E_MEMORY_SAVE_GLOBAL: Always write Korean JSDoc');
			await waitForAssistantComplete(client, 1);

			// 볼트 파일 생성 및 헤더 뱃지/말풍선 칩 확인
			await waitForOrThrow(async () => {
				return client.evaluate(`(async () => {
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
			}, '자동 저장 후 파일/뱃지/칩 생성', 8000);

			// 새 대화(New Chat) 시작 후 크로스세션 프롬프트 주입 검증
			await dismissObsidianNotices(client);
			await physicalClick(client, input, NEW_CHAT_BTN_SELECTOR);
			await waitForOrThrow(
				() => client.evaluate(`document.querySelectorAll('.lumina-message--assistant').length === 0`),
				'New Chat 메시지 초기화',
				5000,
			);
			mockServer.clearRequests();

			await sendChatPrompt(client, input, 'E2E_MEMORY_CHECK_CROSS_SESSION');
			await waitForAssistantComplete(client, 1);

			const crossSys = getSystemPromptForUserMarker(mockServer, 'E2E_MEMORY_CHECK_CROSS_SESSION');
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
			await waitForAssistantComplete(client, 2);

			await waitForOrThrow(
				() =>
					client.evaluate(
						`document.querySelector('.lumina-memory-badge__count')?.textContent?.trim() === '2'`,
					),
				'헤더 뱃지 카운트 2 반영',
				5000,
			);

			// 말풍선 칩 클릭 → Undo 클릭
			await physicalClick(client, input, '.lumina-message--assistant .lumina-message__memory-badge');
			await waitForOrThrow(
				() => client.evaluate(`Boolean(document.querySelector('.lumina-message__memory-popover'))`),
				'말풍선 메모리 팝오버 오픈',
				4000,
			);
			await physicalClick(client, input, '.lumina-message__memory-popover .lumina-message__memory-action-btn');

			const afterUndo = await waitForOrThrow(async () => {
				return client.evaluate(`(async () => {
					const content = await app.vault.adapter.read(${JSON.stringify(`${TEST_VISIBLE_ROOT}/global.md`)});
					const badgeCount = document.querySelector('.lumina-memory-badge__count')?.textContent?.trim() || '';
					if (content.includes('Temp undo item') || badgeCount !== '1') return null;
					return { badgeCount, stillHasFirst: content.includes('Always write Korean JSDoc') };
				})()`);
			}, 'Undo 후 파일 및 헤더 뱃지 복구', 6000);
			if (!afterUndo.stillHasFirst) {
				throw new Error('Undo 후 기존 첫 번째 메모리 항목이 유실되었습니다.');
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

		// ── 1-B. Update, Deduplication & Delete Tools ─────────────────────────
		const tCrud = Date.now();
		try {
			const countBeforeCrud = await client.evaluate(`document.querySelectorAll('.lumina-message--assistant').length`);
			await sendChatPrompt(client, input, 'E2E_MEMORY_SAVE_GLOBAL: Update target memory fact');
			await waitForAssistantComplete(client, countBeforeCrud + 1);

			// 저장된 항목의 ID 조회
			const targetId = await waitForOrThrow(async () => {
				return client.evaluate(`(async () => {
					const lumina = app.plugins.plugins['lumina'];
					const { entries } = await lumina.memoryManager.getScopeEntries('global', undefined, true);
					const hit = entries.find((e) => e.content.includes('Update target memory fact'));
					return hit ? hit.id : null;
				})()`);
			}, '수정 대상 메모리 ID 조회', 5000);

			// lumina_update_memory 도구 호출
			const countBeforeUpdate = await client.evaluate(`document.querySelectorAll('.lumina-message--assistant').length`);
			await sendChatPrompt(client, input, `E2E_MEMORY_UPDATE_GLOBAL: ${targetId} | Updated memory fact v2`);
			await waitForAssistantComplete(client, countBeforeUpdate + 1);

			const updatedEntriesCount = await waitForOrThrow(async () => {
				return client.evaluate(`(async () => {
					const lumina = app.plugins.plugins['lumina'];
					const { entries } = await lumina.memoryManager.getScopeEntries('global', undefined, true);
					const updated = entries.find((e) => e.id === ${JSON.stringify(targetId)});
					if (!updated || !updated.content.includes('Updated memory fact v2')) return null;
					const content = await app.vault.adapter.read(${JSON.stringify(`${TEST_VISIBLE_ROOT}/global.md`)});
					if (content.includes('Update target memory fact')) return null;
					return entries.length;
				})()`);
			}, 'lumina_update_memory 파일 반영', 6000);

			// 중복 저장 방지 확인 (실제 lumina_save_memory 도구 호출 후 엔트리 수 불변)
			mockServer.clearRequests();
			const countBeforeDedup = await client.evaluate(`document.querySelectorAll('.lumina-message--assistant').length`);
			await sendChatPrompt(client, input, 'E2E_MEMORY_SAVE_GLOBAL: Updated memory fact v2');
			await waitForAssistantComplete(client, countBeforeDedup + 1);

			const dedupToolExecuted = mockServer.getChatRequests().some((req) =>
				(req.messages || []).some((m) => m.role === 'tool'),
			);
			if (!dedupToolExecuted) {
				throw new Error('중복 저장 방지 테스트에서 lumina_save_memory 도구 호출이 실행되지 않았습니다.');
			}

			const entriesAfterDedup = await client.evaluate(`(async () => {
				const lumina = app.plugins.plugins['lumina'];
				const { entries } = await lumina.memoryManager.getScopeEntries('global', undefined, true);
				return entries.length;
			})()`);
			if (entriesAfterDedup !== updatedEntriesCount) {
				throw new Error(`중복 저장 방지 실패: before=${updatedEntriesCount}, after=${entriesAfterDedup}`);
			}

			// lumina_delete_memory 도구 호출
			const countBeforeDelete = await client.evaluate(`document.querySelectorAll('.lumina-message--assistant').length`);
			await sendChatPrompt(client, input, `E2E_MEMORY_DELETE_GLOBAL: ${targetId}`);
			await waitForAssistantComplete(client, countBeforeDelete + 1);

			await waitForOrThrow(async () => {
				return client.evaluate(`(async () => {
					const lumina = app.plugins.plugins['lumina'];
					const { entries } = await lumina.memoryManager.getScopeEntries('global', undefined, true);
					return !entries.some((e) => e.id === ${JSON.stringify(targetId)});
				})()`);
			}, 'lumina_delete_memory 삭제 반영', 6000);

			reporter.record(
				'Memory Update, Duplicate Prevention & Delete Tools',
				true,
				`TargetId=${targetId}, Updated=true, DedupCount=${entriesAfterDedup}, Deleted=true`,
				Date.now() - tCrud,
			);
		} catch (err) {
			reporter.record('Memory Update, Duplicate Prevention & Delete Tools', false, err.message, Date.now() - tCrud);
		}

		// ── 2. 전역/프로젝트 2단 분리 + 세션 일시 중지(Pause/Resume) ─────────
		const t2 = Date.now();
		try {
			// Test 1 실패 여부와 무관하게 기준 전역 기억이 있도록 보장 (테스트 간 결합 방지)
			await client.evaluate(`(async () => {
				const lumina = app.plugins.plugins['lumina'];
				const { entries } = await lumina.memoryManager.getScopeEntries('global', undefined, true);
				if (!entries.some((e) => e.content.includes('Always write Korean JSDoc'))) {
					await lumina.memoryManager.saveMemory('global', 'Always write Korean JSDoc');
				}
			})()`);

			// default 프로젝트 전용 기억 저장
			const countBefore = await client.evaluate(`document.querySelectorAll('.lumina-message--assistant').length`);
			await sendChatPrompt(client, input, 'E2E_MEMORY_SAVE_PROJECT: Default project secret');
			await waitForAssistantComplete(client, countBefore + 1);

			await waitForOrThrow(async () => {
				return client.evaluate(`(async () => {
					const p = ${JSON.stringify(`${TEST_VISIBLE_ROOT}/projects/default.md`)};
					if (!(await app.vault.adapter.exists(p))) return false;
					const text = await app.vault.adapter.read(p);
					return text.includes('Default project secret');
				})()`);
			}, 'default 프로젝트 메모리 파일 생성', 6000);

			// 테스트 프로젝트로 전환
			await client.evaluate(`(async () => {
				const lumina = app.plugins.plugins['lumina'];
				lumina.settings.projects.activeProjectId = ${JSON.stringify(TEST_PROJECT_ID)};
				await lumina.saveSettings();
			})()`);

			await waitForOrThrow(
				() =>
					client.evaluate(
						`document.querySelector('.lumina-memory-badge__count')?.textContent?.trim() === '1'`,
					),
				'프로젝트 전환 후 헤더 뱃지 카운트 1 동기화',
				5000,
			);

			mockServer.clearRequests();
			const beforeSwitchCount = await client.evaluate(`document.querySelectorAll('.lumina-message--assistant').length`);
			await sendChatPrompt(client, input, 'E2E_MEMORY_PROJECT_ISOLATION_CHECK');
			await waitForAssistantComplete(client, beforeSwitchCount + 1);

			const projSys = getSystemPromptForUserMarker(mockServer, 'E2E_MEMORY_PROJECT_ISOLATION_CHECK');
			const isolatedOk =
				projSys.includes('Always write Korean JSDoc') &&
				!projSys.includes('Default project secret');
			if (!isolatedOk) {
				throw new Error('프로젝트 전환 후 메모리 분리 검증 실패');
			}

			// QuickSettings 팝오버 → 장기메모리 토글 스위치로 비활성화
			await dismissObsidianNotices(client);
			await physicalClick(client, input, QUICK_SETTINGS_BTN_SELECTOR);
			await waitForOrThrow(
				() => client.evaluate(`Boolean(document.querySelector('.lumina-qs'))`),
				'비활성화용 QuickSettings 팝오버 오픈',
				4000,
			);
			await physicalClick(client, input, QS_MEMORY_SWITCH_SELECTOR);
			await waitForOrThrow(
				() =>
					client.evaluate(
						`!app.plugins.plugins['lumina']?.settings?.memory?.enabled && !document.querySelector('.lumina-memory-badge')`,
					),
				'장기메모리 비활성화 및 헤더 뱃지 숨김',
				4000,
			);
			// 팝오버 닫기
			await physicalClick(client, input, QUICK_SETTINGS_BTN_SELECTOR);
			await waitForOrThrow(
				() => client.evaluate(`!document.querySelector('.lumina-qs')`),
				'QuickSettings 팝오버 닫힘',
				4000,
			);

			mockServer.clearRequests();
			const beforePausedCount = await client.evaluate(`document.querySelectorAll('.lumina-message--assistant').length`);
			await sendChatPrompt(client, input, 'E2E_MEMORY_PAUSED_CHECK');
			await waitForAssistantComplete(client, beforePausedCount + 1);

			const pausedSys = getSystemPromptForUserMarker(mockServer, 'E2E_MEMORY_PAUSED_CHECK');
			if (pausedSys.includes('<long_term_memory>')) {
				throw new Error('장기메모리 비활성화 상태에서 프롬프트에 메모리가 주입되었습니다.');
			}

			// QuickSettings 팝오버 → 장기메모리 다시 활성화
			await dismissObsidianNotices(client);
			await physicalClick(client, input, QUICK_SETTINGS_BTN_SELECTOR);
			await waitForOrThrow(
				() => client.evaluate(`Boolean(document.querySelector('.lumina-qs'))`),
				'재활성화용 QuickSettings 팝오버 오픈',
				4000,
			);
			await physicalClick(client, input, QS_MEMORY_SWITCH_SELECTOR);
			await waitForOrThrow(
				() =>
					client.evaluate(
						`Boolean(app.plugins.plugins['lumina']?.settings?.memory?.enabled) && document.querySelector('.lumina-memory-badge__count')?.textContent?.trim() === '1'`,
					),
				'장기메모리 재활성화 및 헤더 뱃지 복구',
				4000,
			);
			await physicalClick(client, input, QUICK_SETTINGS_BTN_SELECTOR);
			await waitForOrThrow(
				() => client.evaluate(`!document.querySelector('.lumina-qs')`),
				'QuickSettings 팝오버 닫힘(재활성화 후)',
				4000,
			);

			reporter.record(
				'Global/Project Scope Isolation & QuickSettings Toggle',
				true,
				'ProjectIsolation=true, DisabledSkippedInjection=true, ReEnabled=true',
				Date.now() - t2,
			);
		} catch (err) {
			reporter.record('Global/Project Scope Isolation & QuickSettings Toggle', false, err.message, Date.now() - t2);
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
			await waitForOrThrow(
				() => client.evaluate(`Boolean(document.querySelector('.lumina-inline-approval-card'))`),
				'승인 모드 Reject용 인라인 승인 카드 노출',
				8000,
			);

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
			await waitForOrThrow(
				() => client.evaluate(`Boolean(document.querySelector('.lumina-inline-approval-card'))`),
				'승인 모드 Accept용 인라인 승인 카드 노출',
				8000,
			);

			await physicalClick(client, input, '.lumina-inline-approval-footer .mod-cta');
			await waitForAssistantComplete(client, beforeAcceptCount + 1);

			await waitForOrThrow(async () => {
				const text = await client.evaluate(
					`app.vault.adapter.read(${JSON.stringify(`${TEST_VISIBLE_ROOT}/global.md`)})`,
				);
				return text.includes('Approved memory fact');
			}, '승인한 메모리 항목 파일 기록', 6000);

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
				const ragIndexerPresent = Boolean(lumina.indexer);
				const ragExcludedOk = ragIndexerPresent
					? (lumina.indexer.memoryExcludedPaths || []).includes(${JSON.stringify(TEST_HIDDEN_ROOT)})
					: false;
				return { exists, ragIndexerPresent, ragExcludedOk };
			})()`);
			if (!hiddenCheck.exists) {
				throw new Error(`숨김 폴더 저장 실패: ${JSON.stringify(hiddenCheck)}`);
			}

			// 헤더 팝오버 → 전역 메모리 열기 → 숨김 폴더이므로 MemoryFileModal 오픈 확인
			await dismissObsidianNotices(client);
			await physicalClick(client, input, '.lumina-memory-badge');
			await waitForOrThrow(
				() => client.evaluate(`Boolean(document.querySelector('.lumina-memory-popover'))`),
				'숨김 폴더 모달 확인용 메모리 팝오버 오픈',
				4000,
			);
			await physicalClick(client, input, '.lumina-memory-popover__actions .lumina-memory-popover__btn:nth-child(1)');

			await waitForOrThrow(
				() =>
					client.evaluate(`(() => {
						const ta = document.querySelector('.lumina-memory-file-modal__textarea');
						return Boolean(ta && ta.value.includes('Hidden folder initial fact'));
					})()`),
				'숨김 폴더 메모리 편집 모달 오픈',
				5000,
			);

			// 모달에서 내용 추가 후 저장
			await client.evaluate(`(() => {
				const ta = document.querySelector('.lumina-memory-file-modal__textarea');
				ta.value = ta.value + '\\n- [m2] Edited inside modal\\n';
				ta.dispatchEvent(new Event('input', { bubbles: true }));
			})()`);
			await physicalClick(client, input, '.lumina-memory-file-modal__actions .mod-cta');

			await waitForOrThrow(async () => {
				const content = await client.evaluate(
					`app.vault.adapter.read(${JSON.stringify(`${TEST_HIDDEN_ROOT}/global.md`)})`,
				);
				return content.includes('Edited inside modal');
			}, '모달 편집 내용 숨김 폴더 파일 저장', 5000);

			// 수동 캐시 무효화나 forceReload 없이 모달 저장 자체만으로 MemoryManager에 반영되는지 확인
			const parsedInManager = await client.evaluate(`(async () => {
				const lumina = app.plugins.plugins['lumina'];
				const { entries } = await lumina.memoryManager.getScopeEntries('global');
				return entries.some((e) => e.content.includes('Edited inside modal'));
			})()`);
			if (!parsedInManager) {
				throw new Error('모달로 저장한 항목이 MemoryManager에서 파싱되지 않았습니다.');
			}

			reporter.record(
				'Hidden Folder Support & Modal Fallback Editor',
				true,
				'HiddenWrite=true, ModalEditSaved=true, ParsedInManager=true',
				Date.now() - t4,
			);

			if (!hiddenCheck.ragIndexerPresent) {
				reporter.recordSkip(
					'Long-Term Memory: RAG Exclusion Path Sync',
					'Skipped: lumina.indexer is not active in vault settings',
					0,
				);
			} else {
				reporter.record(
					'Long-Term Memory: RAG Exclusion Path Sync',
					Boolean(hiddenCheck.ragExcludedOk),
					`ragExcludedOk=${hiddenCheck.ragExcludedOk}`,
					Date.now() - t4,
				);
			}
		} catch (err) {
			reporter.record('Hidden Folder Support & Modal Fallback Editor', false, err.message, Date.now() - t4);
			reporter.record('Long-Term Memory: RAG Exclusion Path Sync', false, err.message, Date.now() - t4);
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
				if (lumina.settings.memory?.enabled) {
					await lumina.ensureMemoryManager();
				}
				lumina.syncMemoryExcludedPathsToRag();
			}
		})()`).catch(() => {});
		await cleanupMemoryArtifacts(client).catch(() => {});
	}
}
