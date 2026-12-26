/**
 * Agent Skills (SKILL.md) 전용 E2E 테스트 스위트 (CDP).
 * - 설정 UI(활성화/경로 관리/모달 생성/개별 토글), 볼트 변경 캐시 무효화, RAG 제외 연동,
 *   McpQuickPopup 토글, `/` 슬래시 명령어 및 충돌 회피(`skill:<slug>`),
 *   명시적 `<active_skills>` 주입, 온디맨드 2단계 도구 루프(`lumina_load_skill` → `lumina_read_skill_resource`),
 *   경로 탈출 보안 차단을 외부 API 키 없이 결정론적으로 검증합니다.
 */

import { dismissObsidianNotices, physicalClick } from './pro-suites.mjs';

const E2E_SKILLS_ROOT = '__lumina_e2e_skills__';
const E2E_SKILLS_HIDDEN_ROOT = '.lumina-e2e-skills-hidden';
const E2E_SKILL_ALPHA = 'e2e-alpha-skill';
const E2E_SKILL_COLLISION = 'clear';
const E2E_SKILL_HIDDEN = 'e2e-hidden-skill';
const E2E_GUIDE_TOKEN = 'E2E_ALPHA_GUIDE_TOKEN_9921';

async function sleep(ms) {
	return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * 조건이 참이 될 때까지 폴링하며, 타임아웃 시 명시적으로 예외를 발생시킵니다.
 */
async function waitForCondition(fn, description = '조건 충족', timeoutMs = 15000, intervalMs = 150) {
	const deadline = Date.now() + timeoutMs;
	let lastVal = null;
	while (Date.now() < deadline) {
		lastVal = await fn();
		if (lastVal) return lastVal;
		await sleep(intervalMs);
	}
	throw new Error(`${description} 대기 시간 초과 (${timeoutMs}ms)`);
}

/**
 * Agent Skills E2E 테스트에서 생성한 임시 폴더와 열린 탭을 모두 정리합니다.
 */
export async function cleanupSkillArtifacts(client) {
	await client.evaluate(`(async () => {
		try {
			document.querySelectorAll('.modal-container .modal-close-button').forEach((b) => b.click());
			app.setting?.close?.();
		} catch {}

		// 열린 테스트 스킬 파일 탭 닫기
		try {
			app.workspace.iterateAllLeaves((leaf) => {
				const filePath = leaf?.view?.file?.path || '';
				if (
					filePath.startsWith(${JSON.stringify(E2E_SKILLS_ROOT + '/')}) ||
					filePath.startsWith(${JSON.stringify(E2E_SKILLS_HIDDEN_ROOT + '/')})
				) {
					leaf.detach();
				}
			});
		} catch {}

		// 일반 임시 스킬 폴더 삭제 (Vault API)
		try {
			const normalFolder = app.vault.getAbstractFileByPath(${JSON.stringify(E2E_SKILLS_ROOT)});
			if (normalFolder) {
				await app.vault.delete(normalFolder, true);
			}
		} catch {}

		// 숨김 임시 스킬 폴더 및 잔여 일반 폴더 삭제 (Adapter API)
		for (const root of [${JSON.stringify(E2E_SKILLS_ROOT)}, ${JSON.stringify(E2E_SKILLS_HIDDEN_ROOT)}]) {
			try {
				if (await app.vault.adapter.exists(root)) {
					await app.vault.adapter.rmdir(root, true);
				}
			} catch {}
		}
	})()`);
}

/**
 * Mock OpenAI 프로바이더와 Agent Skills 설정을 안전하게 격리 주입하고,
 * 종료 시(오류 포함) 원본 설정 전체와 볼트 아티팩트를 100% 원복합니다.
 */
async function withSkillsEnvironment(client, mockServer, fn) {
	const backupJson = await client.evaluate(`(() => {
		const lumina = app.plugins.plugins['lumina'];
		if (!lumina) return null;
		return JSON.stringify(lumina.settings);
	})()`);

	// 셋업 중 예외가 발생해도 볼트 설정이 반드시 원복되도록 즉시 try/finally로 보호
	try {
		await client.evaluate(`(async () => {
			const lumina = app.plugins.plugins['lumina'];
			if (!lumina) throw new Error('Lumina plugin not loaded');

			const mockProv = {
				id: 'e2e-mock-prov',
				type: 'custom',
				name: 'E2E Mock OpenAI',
				baseUrl: ${JSON.stringify(mockServer.url)},
				credential: 'e2e-mock-key',
				availableModels: ${JSON.stringify(mockServer.availableModels)},
				isVerified: true,
				// 127.0.0.1 로컬 엔드포인트에서도 네이티브 OpenAI tools 스키마를 전송하도록 명시
				useNativeTools: true,
			};

			// 외부 API 호출 가능성을 원천 차단하기 위해 테스트 동안 Mock 프로바이더만 활성화
			lumina.settings.connections.providers = [mockProv];
			lumina.settings.connections.taskProviderId = 'e2e-mock-prov';
			lumina.settings.connections.taskModelId = 'mock-model-a';
			lumina.settings.connections.ragEnabled = false;
			lumina.settings.chat.agentEnabled = true;
			lumina.settings.chat.agentExecutionMode = 'read';
			lumina.settings.chat.streaming = true;
			lumina.settings.chat.autoSaveHistory = false;
			lumina.settings.chat.memoryMethod = 'sliding_window';
			lumina.settings.skills = {
				enabled: false,
				paths: [${JSON.stringify(E2E_SKILLS_ROOT)}],
				disabledSkills: [],
			};
			lumina.settings.memory = {
				...(lumina.settings.memory || {}),
				enabled: false,
			};

			lumina.skillManager?.destroy?.();
			lumina.skillManager = null;
			await lumina.saveSettings();
			lumina.syncSkillExcludedPathsToRag?.();
		})()`);

		mockServer.clearRequests();
		return await fn();
	} finally {
		await cleanupSkillArtifacts(client).catch(() => {});
		if (backupJson) {
			await client.evaluate(`(async () => {
				const lumina = app.plugins.plugins['lumina'];
				if (!lumina) return;
				app.workspace.getLeavesOfType('lumina-chat').forEach((l) => l.detach());
				lumina.settings = JSON.parse(${JSON.stringify(backupJson)});
				await lumina.saveSettings();

				if (lumina.settings.skills?.enabled) {
					const mgr = await lumina.ensureSkillManager?.();
					await mgr?.refresh?.();
				} else {
					lumina.skillManager?.destroy?.();
					lumina.skillManager = null;
				}
				lumina.syncSkillExcludedPathsToRag?.();
			})()`);
		}
	}
}

/**
 * Lumina 설정의 MCP 탭을 열고 Agent Skills 카드가 렌더링될 때까지 대기합니다.
 */
async function openLuminaMcpSettings(client) {
	await client.evaluate(`(async () => {
		app.setting.open();
		app.setting.openTabById('lumina');
		await new Promise((r) => setTimeout(r, 250));
		const lumina = app.plugins.plugins['lumina'];
		const realTab = lumina?.settingTab?.realTab;
		if (realTab) {
			realTab.activeTab = 'mcp';
			realTab.display();
		}
	})()`);
	await waitForCondition(
		() =>
			client.evaluate(`(() => {
				const container = app.setting.activeTab?.containerEl;
				return Boolean(container && container.querySelectorAll('.lumina-feature-card').length >= 2);
			})()`),
		'MCP 설정 탭 Agent Skills 카드 렌더링',
		5000,
		100,
	);
	await sleep(200);
}

/**
 * 새 채팅 뷰를 열고 입력창이 준비될 때까지 대기합니다.
 */
async function openFreshChatView(client, input) {
	await client.evaluate(`(async () => {
		app.workspace.getLeavesOfType('lumina-chat').forEach((l) => l.detach());
		const leaf = app.workspace.getRightLeaf(false) || app.workspace.getLeaf(true);
		await leaf.setViewState({ type: 'lumina-chat', active: true });
		app.workspace.revealLeaf(leaf);
	})()`);
	await waitForCondition(
		() => client.evaluate(`Boolean(document.querySelector('.lumina-chat-view textarea'))`),
		'채팅 뷰 입력창(.lumina-chat-view textarea) 마운트',
		8000,
		100,
	);
	const hasStaleMessages = await client.evaluate(`document.querySelectorAll('.lumina-message').length > 0`);
	if (hasStaleMessages) {
		await dismissObsidianNotices(client);
		await physicalClick(client, input, '.lumina-chat__actions .lumina-chat__icon-btn:has(svg.lumina-message-plus)');
		await waitForCondition(
			() => client.evaluate(`document.querySelectorAll('.lumina-message').length === 0`),
			'기존 채팅 메시지 초기화',
			5000,
			100,
		);
	}
	await sleep(300);
}

/**
 * 어시스턴트 응답 스트리밍이 완료되고 기대 개수의 메시지가 렌더될 때까지 대기합니다.
 */
async function waitForAssistantComplete(client, minAssistantCount, expectedSubstr, timeoutMs = 15000) {
	return waitForCondition(
		() =>
			client.evaluate(`(() => {
				const msgs = Array.from(document.querySelectorAll('.lumina-message--assistant'));
				const streaming = msgs.some((m) => m.classList.contains('is-streaming'));
				const hasCancelBtn = Boolean(document.querySelector('.lumina-chat__send-btn--cancel'));
				if (msgs.length < ${minAssistantCount} || streaming || hasCancelBtn) return null;
				const last = msgs[msgs.length - 1];
				const text = (last?.textContent || '').trim();
				const needle = ${JSON.stringify(expectedSubstr || '')};
				if (needle && !text.includes(needle)) return null;
				return text;
			})()`),
		`어시스턴트 응답 완료 (최소 ${minAssistantCount}개)`,
		timeoutMs,
		150,
	);
}

/**
 * SUITE: Agent Skills 전체 E2E 스위트
 */
export async function runAgentSkillsSuite(client, input, reporter, mockServer) {
	reporter.startSuite('Agent Skills (SKILL.md)');

	await cleanupSkillArtifacts(client);

	await withSkillsEnvironment(client, mockServer, async () => {
		// 1. 설정 UI: MCP 탭 Agent Skills 활성화/비활성화 라이프사이클 토글
		{
			const t0 = Date.now();
			try {
				await openLuminaMcpSettings(client);

				const toggleResult = await client.evaluate(`(async () => {
					const lumina = app.plugins.plugins['lumina'];
					const container = app.setting.activeTab?.containerEl;
					if (!container) return { ok: false, reason: 'No settings container' };

					// McpTab 렌더링 순서: [0]=AgentSection, [1]=AgentSkillsSection, [2]=LocalServerSection
					const findSkillsCard = () => {
						const byPaths = container.querySelector('.lumina-skills-paths')?.closest('.lumina-feature-card');
						if (byPaths) return byPaths;
						const cards = Array.from(container.querySelectorAll('.lumina-feature-card'));
						return cards[1] || null;
					};
					const findSkillsEnableToggle = () => findSkillsCard()?.querySelector('.checkbox-container') || null;

					const toggleOnEl = findSkillsEnableToggle();
					if (!toggleOnEl) return { ok: false, reason: 'Agent Skills toggle not found' };

					// ON 클릭
					toggleOnEl.click();
					await new Promise((r) => setTimeout(r, 450));
					const enabledAfterOn = Boolean(lumina.settings.skills?.enabled);
					const managerAfterOn = Boolean(lumina.skillManager);
					const pathsRenderedAfterOn = container.querySelectorAll('.lumina-skills-paths__row').length;

					// OFF 클릭
					const toggleOffEl = findSkillsEnableToggle();
					toggleOffEl?.click();
					await new Promise((r) => setTimeout(r, 350));
					const enabledAfterOff = Boolean(lumina.settings.skills?.enabled);
					const managerAfterOff = Boolean(lumina.skillManager);

					// 이후 테스트를 위해 다시 ON
					const toggleReOnEl = findSkillsEnableToggle();
					toggleReOnEl?.click();
					await new Promise((r) => setTimeout(r, 450));
					const enabledFinal = Boolean(lumina.settings.skills?.enabled);

					return {
						ok: enabledAfterOn && managerAfterOn && pathsRenderedAfterOn >= 1 && !enabledAfterOff && !managerAfterOff && enabledFinal,
						enabledAfterOn,
						managerAfterOn,
						pathsRenderedAfterOn,
						enabledAfterOff,
						managerAfterOff,
						enabledFinal,
					};
				})()`);

				reporter.record(
					'Settings UI: Agent Skills Enable/Disable Lifecycle Toggle',
					Boolean(toggleResult?.ok),
					JSON.stringify(toggleResult),
					Date.now() - t0,
				);
			} catch (err) {
				reporter.record('Settings UI: Agent Skills Enable/Disable Lifecycle Toggle', false, err.message, Date.now() - t0);
			}
		}

		// 2. 설정 UI: 스킬 경로 추가(숨김 경로 포함) 및 잘못된 경로(../) 차단
		{
			const t0 = Date.now();
			try {
				const pathResult = await client.evaluate(`(async () => {
					const lumina = app.plugins.plugins['lumina'];
					const container = app.setting.activeTab?.containerEl;
					if (!container) return { ok: false, reason: 'No settings container' };

					const getAddControls = () => {
						const card =
							container.querySelector('.lumina-skills-paths')?.closest('.lumina-feature-card') ||
							Array.from(container.querySelectorAll('.lumina-feature-card'))[1];
						const settings = card ? Array.from(card.querySelectorAll('.setting-item')) : [];
						// 2번째 setting-item이 경로 추가 입력 + 버튼
						const pathSetting = settings[1];
						const inputEl = pathSetting?.querySelector('input[type="text"]') || null;
						const btnEl = pathSetting?.querySelector('button') || null;
						return { inputEl, btnEl };
					};

					// 2-1. 잘못된 상위 경로(../outside) 추가 시도 → 거부되어야 함
					const first = getAddControls();
					if (!first.inputEl || !first.btnEl) {
						return { ok: false, reason: 'Path add input/button not found' };
					}
					first.inputEl.value = '../outside';
					first.inputEl.dispatchEvent(new Event('input', { bubbles: true }));
					first.btnEl.click();
					await new Promise((r) => setTimeout(r, 250));
					const blockedInvalid = !(lumina.settings.skills?.paths || []).some((p) => p.includes('outside'));

					// 2-2. 숨김 경로(.lumina-e2e-skills-hidden) 추가 → 허용되어야 함
					const second = getAddControls();
					second.inputEl.value = ${JSON.stringify(E2E_SKILLS_HIDDEN_ROOT)};
					second.inputEl.dispatchEvent(new Event('input', { bubbles: true }));
					second.btnEl.click();
					await new Promise((r) => setTimeout(r, 350));

					const paths = lumina.settings.skills?.paths || [];
					const hasNormal = paths.includes(${JSON.stringify(E2E_SKILLS_ROOT)});
					const hasHidden = paths.includes(${JSON.stringify(E2E_SKILLS_HIDDEN_ROOT)});
					const renderedRows = container.querySelectorAll('.lumina-skills-paths__row').length;

					return {
						ok: blockedInvalid && hasNormal && hasHidden && renderedRows >= 2,
						blockedInvalid,
						paths,
						renderedRows,
					};
				})()`);

				reporter.record(
					'Settings UI: Custom Paths (Hidden Support & Invalid Path Guard)',
					Boolean(pathResult?.ok),
					JSON.stringify(pathResult),
					Date.now() - t0,
				);
			} catch (err) {
				reporter.record('Settings UI: Custom Paths (Hidden Support & Invalid Path Guard)', false, err.message, Date.now() - t0);
			}
		}

		// 3. 설정 UI: CreateSkillModal로 새 스킬 생성 + 에디터 자동 오픈 + 테스트 픽스처 준비
		{
			const t0 = Date.now();
			try {
				const openedModal = await client.evaluate(`(async () => {
					const container = app.setting.activeTab?.containerEl;
					const card =
						container?.querySelector('.lumina-skills-paths')?.closest('.lumina-feature-card') ||
						Array.from(container?.querySelectorAll('.lumina-feature-card') || [])[1];
					const createBtn = card?.querySelector('button.mod-cta');
					if (!createBtn) return false;
					createBtn.click();
					await new Promise((r) => setTimeout(r, 250));
					const findModal = () =>
						app.setting.activeTab?.containerEl?.ownerDocument?.querySelector('.lumina-skill-create-modal') ||
						activeDocument?.querySelector('.lumina-skill-create-modal') ||
						document.querySelector('.lumina-skill-create-modal');
					return Boolean(findModal());
				})()`);

				if (!openedModal) {
					throw new Error('CreateSkillModal did not open');
				}

				const createResult = await client.evaluate(`(async () => {
					const findModal = () =>
						app.setting.activeTab?.containerEl?.ownerDocument?.querySelector('.lumina-skill-create-modal') ||
						activeDocument?.querySelector('.lumina-skill-create-modal') ||
						document.querySelector('.lumina-skill-create-modal');
					const modal = findModal();
					const nameInput = modal?.querySelector('.lumina-skill-create-modal__name-setting input');
					const descInput = modal?.querySelector('.lumina-skill-create-modal__desc-setting textarea');
					const previewEl = modal?.querySelector('.lumina-skill-create-modal__preview');
					const submitBtn = modal?.querySelector('.lumina-skill-create-modal__actions button.mod-cta');
					if (!nameInput || !descInput || !previewEl || !submitBtn) {
						return { ok: false, reason: 'Modal controls missing' };
					}

					const Evt = modal.ownerDocument?.defaultView?.Event || Event;
					nameInput.value = 'E2E Alpha Skill';
					nameInput.dispatchEvent(new Evt('input', { bubbles: true }));
					const previewText = previewEl.textContent || '';

					descInput.value = 'Alpha summary workflow for E2E verification';
					descInput.dispatchEvent(new Evt('input', { bubbles: true }));

					submitBtn.click();

					const expectedPath = ${JSON.stringify(`${E2E_SKILLS_ROOT}/${E2E_SKILL_ALPHA}/SKILL.md`)};
					const deadline = Date.now() + 3000;
					let fileExists = false;
					let activeFilePath = '';
					let settingModalClosed = false;
					while (Date.now() < deadline) {
						fileExists = await app.vault.adapter.exists(expectedPath);
						activeFilePath = app.workspace.getActiveFile()?.path || '';
						settingModalClosed = !app.setting?.isOpen && !document.querySelector('.modal-container .vertical-tab-content');
						if (fileExists && activeFilePath === expectedPath && settingModalClosed) {
							break;
						}
						await new Promise((r) => setTimeout(r, 150));
					}

					const skillBody = fileExists ? await app.vault.adapter.read(expectedPath) : '';
					const hasFrontmatter =
						skillBody.includes('name: ' + ${JSON.stringify(E2E_SKILL_ALPHA)}) &&
						skillBody.includes('description:');

					return {
						ok: previewText.includes(expectedPath) && fileExists && hasFrontmatter && activeFilePath === expectedPath && settingModalClosed,
						previewText,
						fileExists,
						hasFrontmatter,
						activeFilePath,
						settingModalClosed,
					};
				})()`);

				reporter.record(
					'Settings UI: CreateSkillModal Creation & Editor Auto-Open',
					Boolean(createResult?.ok),
					JSON.stringify(createResult),
					Date.now() - t0,
				);
			} catch (err) {
				reporter.record('Settings UI: CreateSkillModal Creation & Editor Auto-Open', false, err.message, Date.now() - t0);
			}

			// Test 3 실패가 Test 4~10에 연쇄 파급되지 않도록 공용 픽스처는 별도 블록에서 보장 생성
			await client.evaluate(`(async () => {
				const alphaPath = ${JSON.stringify(`${E2E_SKILLS_ROOT}/${E2E_SKILL_ALPHA}/SKILL.md`)};
				if (!(await app.vault.adapter.exists(${JSON.stringify(`${E2E_SKILLS_ROOT}/${E2E_SKILL_ALPHA}`)}))) {
					await app.vault.createFolder(${JSON.stringify(`${E2E_SKILLS_ROOT}/${E2E_SKILL_ALPHA}`)});
				}
				if (!(await app.vault.adapter.exists(alphaPath))) {
					await app.vault.create(
						alphaPath,
						'---\\nname: ${E2E_SKILL_ALPHA}\\ndescription: "Alpha E2E skill"\\n---\\n\\n# Alpha Skill\\nE2E_ALPHA_BODY_MARKER\\n',
					);
				}

				const refDir = ${JSON.stringify(`${E2E_SKILLS_ROOT}/${E2E_SKILL_ALPHA}/references`)};
				if (!(await app.vault.adapter.exists(refDir))) {
					await app.vault.createFolder(refDir);
				}
				const guidePath = refDir + '/guide.md';
				if (!(await app.vault.adapter.exists(guidePath))) {
					await app.vault.create(
						guidePath,
						'# Alpha Reference Guide\\n\\nAlways include token: ${E2E_GUIDE_TOKEN}\\n',
					);
				}

				// 내장 슬래시 명령어(/clear)와 이름이 충돌하는 스킬 생성 → /skill:clear로 회피되어야 함
				const collisionDir = ${JSON.stringify(`${E2E_SKILLS_ROOT}/${E2E_SKILL_COLLISION}`)};
				if (!(await app.vault.adapter.exists(collisionDir))) {
					await app.vault.createFolder(collisionDir);
				}
				const collisionSkill = collisionDir + '/SKILL.md';
				if (!(await app.vault.adapter.exists(collisionSkill))) {
					await app.vault.create(
						collisionSkill,
						'---\\nname: ${E2E_SKILL_COLLISION}\\ndescription: "Custom clear skill for slash collision test"\\n---\\n\\n# Clear Skill\\nFollow custom clear steps.\\n',
					);
				}

				// 숨김 폴더 스킬 생성 (adapter API 사용)
				const hiddenDir = ${JSON.stringify(`${E2E_SKILLS_HIDDEN_ROOT}/${E2E_SKILL_HIDDEN}`)};
				if (!(await app.vault.adapter.exists(${JSON.stringify(E2E_SKILLS_HIDDEN_ROOT)}))) {
					await app.vault.adapter.mkdir(${JSON.stringify(E2E_SKILLS_HIDDEN_ROOT)});
				}
				if (!(await app.vault.adapter.exists(hiddenDir))) {
					await app.vault.adapter.mkdir(hiddenDir);
				}
				await app.vault.adapter.write(
					hiddenDir + '/SKILL.md',
					'---\\nname: ${E2E_SKILL_HIDDEN}\\ndescription: "Hidden folder skill for E2E"\\n---\\n\\n# Hidden Skill\\nHidden instructions.\\n',
				);
			})()`);
		}

		// 4. 스캔, 볼트 이벤트 캐시 무효화, 숨김 폴더 새로고침 & RAG 제외 경로 연동
		{
			const t0 = Date.now();
			try {
				const scanAndRagResult = await client.evaluate(`(async () => {
					const lumina = app.plugins.plugins['lumina'];
					const manager = await lumina.ensureSkillManager();
					if (!manager) return { ok: false, reason: 'SkillManager unavailable' };

					// 1) 전체 강제 재스캔 (일반 + 숨김 폴더 모두 감지)
					const scan = await manager.refresh();
					const names = scan.skills.map((s) => s.name);
					const hasAllThree =
						names.includes(${JSON.stringify(E2E_SKILL_ALPHA)}) &&
						names.includes(${JSON.stringify(E2E_SKILL_COLLISION)}) &&
						names.includes(${JSON.stringify(E2E_SKILL_HIDDEN)});

					// 2) 일반 스킬 파일 수정 시 볼트 이벤트로 캐시 자동 무효화되는지 검증 (forceRefresh=false)
					const alphaPath = ${JSON.stringify(`${E2E_SKILLS_ROOT}/${E2E_SKILL_ALPHA}/SKILL.md`)};
					const alphaFile = app.vault.getAbstractFileByPath(alphaPath);
					const updatedDesc = 'Updated alpha workflow E2E_CACHE_CHECK';
					await app.vault.modify(
						alphaFile,
						'---\\nname: ${E2E_SKILL_ALPHA}\\ndescription: "' + updatedDesc + '"\\n---\\n\\n# ${E2E_SKILL_ALPHA}\\nAlways follow E2E_ALPHA_BODY_MARKER and consult references/guide.md.\\n',
					);
					await new Promise((r) => setTimeout(r, 250));

					const activeAfterModify = await manager.getActiveSkills(false);
					const updatedMeta = activeAfterModify.find((s) => s.name === ${JSON.stringify(E2E_SKILL_ALPHA)});
					const cacheInvalidated = updatedMeta?.description === updatedDesc;

					// 3) RAG 인덱서 제외 경로 동기화 확인 (lumina.indexer)
					lumina.syncSkillExcludedPathsToRag?.();
					const ragIndexer = lumina.indexer;
					const ragIndexerPresent = Boolean(ragIndexer);
					const ragExcludedOk = ragIndexerPresent
						? Array.isArray(ragIndexer.skillExcludedPaths) &&
							ragIndexer.skillExcludedPaths.includes(${JSON.stringify(E2E_SKILLS_ROOT)}) &&
							ragIndexer.skillExcludedPaths.includes(${JSON.stringify(E2E_SKILLS_HIDDEN_ROOT)})
						: false;

					return {
						scanOk: hasAllThree && cacheInvalidated,
						names,
						cacheInvalidated,
						ragIndexerPresent,
						ragExcludedOk,
					};
				})()`);

				reporter.record(
					'SkillManager: Multi-Root Scan & Vault Event Cache Invalidation',
					Boolean(scanAndRagResult?.scanOk),
					JSON.stringify({
						names: scanAndRagResult?.names,
						cacheInvalidated: scanAndRagResult?.cacheInvalidated,
					}),
					Date.now() - t0,
				);

				if (!scanAndRagResult?.ragIndexerPresent) {
					reporter.recordSkip(
						'SkillManager: RAG Exclusion Path Sync',
						'Skipped: lumina.indexer is not active in vault settings',
						0,
					);
				} else {
					reporter.record(
						'SkillManager: RAG Exclusion Path Sync',
						Boolean(scanAndRagResult?.ragExcludedOk),
						`ragExcludedOk=${scanAndRagResult?.ragExcludedOk}`,
						Date.now() - t0,
					);
				}
			} catch (err) {
				reporter.record('SkillManager: Multi-Root Scan & Vault Event Cache Invalidation', false, err.message, Date.now() - t0);
				reporter.record('SkillManager: RAG Exclusion Path Sync', false, err.message, Date.now() - t0);
			}
		}

		// 5. 설정 UI: 감지된 스킬 목록 렌더링 및 개별 스킬 비활성화 토글
		{
			const t0 = Date.now();
			try {
				await openLuminaMcpSettings(client);
				await waitForCondition(
					() => client.evaluate(`(() => {
						const root = app.setting.activeTab?.containerEl || document;
						return root.querySelectorAll('.lumina-skills-list__item').length >= 3;
					})()`),
					'감지된 스킬 목록(최소 3개) 렌더링',
					5000,
					100,
				);

				const disableResult = await client.evaluate(`(async () => {
					const lumina = app.plugins.plugins['lumina'];
					const root = app.setting.activeTab?.containerEl || document;
					const items = Array.from(root.querySelectorAll('.lumina-skills-list__item'));
					const renderedNames = items.map(
						(el) => el.querySelector('.lumina-skills-list__name')?.textContent?.trim() || '',
					);
					const hiddenRow = items.find(
						(el) => el.querySelector('.lumina-skills-list__name')?.textContent?.trim() === ${JSON.stringify(E2E_SKILL_HIDDEN)},
					);
					if (!hiddenRow) return { ok: false, reason: 'Hidden skill row not rendered', renderedNames };

					const toggleEl = hiddenRow.querySelector('.lumina-skills-list__toggle .checkbox-container');
					if (!toggleEl) return { ok: false, reason: 'Per-skill toggle not found' };

					toggleEl.click();
					await new Promise((r) => setTimeout(r, 400));

					const disabledList = lumina.settings.skills?.disabledSkills || [];
					const activeNames = (await lumina.skillManager.getActiveSkills()).map((s) => s.name);

					return {
						ok:
							renderedNames.length >= 3 &&
							disabledList.includes(${JSON.stringify(E2E_SKILL_HIDDEN)}) &&
							!activeNames.includes(${JSON.stringify(E2E_SKILL_HIDDEN)}) &&
							activeNames.includes(${JSON.stringify(E2E_SKILL_ALPHA)}),
						renderedNames,
						disabledList,
						activeNames,
					};
				})()`);

				reporter.record(
					'Settings UI: Detected Skills List & Per-Skill Disable Toggle',
					Boolean(disableResult?.ok),
					JSON.stringify(disableResult),
					Date.now() - t0,
				);
			} catch (err) {
				reporter.record('Settings UI: Detected Skills List & Per-Skill Disable Toggle', false, err.message, Date.now() - t0);
			} finally {
				await client.evaluate(`app.setting?.close?.()`).catch(() => {});
			}
		}

		// 6. 채팅 UI: McpQuickPopup 내 Agent Skills 빠른 토글 연동
		{
			const t0 = Date.now();
			try {
				await openFreshChatView(client, input);

				const popupBtnSelector = '.lumina-chat__toolbar-btn:has(svg.lucide-bot)';
				await physicalClick(client, input, popupBtnSelector);
				await waitForCondition(
					() => client.evaluate(`Boolean(document.querySelector('.lumina-mcp-popup'))`),
					'McpQuickPopup 열림',
					3000,
					100,
				);

				const quickToggleResult = await client.evaluate(`(async () => {
					const lumina = app.plugins.plugins['lumina'];
					const popup = document.querySelector('.lumina-mcp-popup');
					if (!popup) return { ok: false, reason: 'McpQuickPopup not found' };

					const agentItems = Array.from(popup.querySelectorAll('.lumina-mcp-popup__item-agent'));
					// 2번째 항목이 ⚡ Agent Skills
					const skillItem = agentItems.find((el) => (el.textContent || '').includes('⚡')) || agentItems[1];
					const checkbox = skillItem?.querySelector('input[type="checkbox"]');
					if (!checkbox) return { ok: false, reason: 'Agent Skills checkbox not found in popup' };

					const initialChecked = checkbox.checked;
					// OFF 토글
					checkbox.click();
					await new Promise((r) => setTimeout(r, 350));
					const afterOff = Boolean(lumina.settings.skills?.enabled);

					// ON 복구
					checkbox.click();
					await new Promise((r) => setTimeout(r, 350));
					const afterOn = Boolean(lumina.settings.skills?.enabled);

					return {
						ok: initialChecked === true && afterOff === false && afterOn === true,
						initialChecked,
						afterOff,
						afterOn,
					};
				})()`);

				// 팝업 닫기
				await physicalClick(client, input, '.lumina-chat-view textarea');
				await sleep(250);

				reporter.record(
					'Chat UI: McpQuickPopup Agent Skills Quick Toggle',
					Boolean(quickToggleResult?.ok),
					JSON.stringify(quickToggleResult),
					Date.now() - t0,
				);
			} catch (err) {
				reporter.record('Chat UI: McpQuickPopup Agent Skills Quick Toggle', false, err.message, Date.now() - t0);
			}
		}

		// 7. 채팅 UI: `/` 슬래시 명령어 노출, 비활성 제외, 내장 충돌 회피(`skill:clear`), 스킬 칩 첨부/삭제
		{
			const t0 = Date.now();
			try {
				await input.type('.lumina-chat-view textarea', '/');
				await waitForCondition(
					() => client.evaluate(`document.querySelectorAll('.lumina-popup-selector__item').length > 0`),
					'슬래시 명령어 팝업 목록 렌더링',
					4000,
					100,
				);

				const slashCheck = await client.evaluate(`(() => {
					const items = Array.from(document.querySelectorAll('.lumina-popup-selector__item'));
					const mapped = items.map((el) => ({
						name: el.querySelector('.lumina-popup-selector__item-name')?.textContent?.trim() || '',
						badge: el.querySelector('.lumina-slash-selector__item-badge')?.textContent?.trim() || '',
					}));
					const alphaItem = mapped.find((m) => m.name === ${JSON.stringify(E2E_SKILL_ALPHA)});
					const collisionItem = mapped.find((m) => m.name === ${JSON.stringify(E2E_SKILL_COLLISION)} && m.badge.startsWith('/skill:'));
					const hiddenItem = mapped.find((m) => m.name === ${JSON.stringify(E2E_SKILL_HIDDEN)});

					return {
						hasAlpha: alphaItem?.badge === ${JSON.stringify(`/${E2E_SKILL_ALPHA}`)},
						hasCollisionAvoided: collisionItem?.badge === ${JSON.stringify(`/skill:${E2E_SKILL_COLLISION}`)},
						excludesDisabledHidden: !hiddenItem,
						skillBadges: mapped.filter((m) => m.name.includes('e2e') || m.badge.includes('skill:')),
					};
				})()`);

				// e2e-alpha-skill 선택 → 칩 생성 확인 → 제거 버튼 테스트
				const chipCheck = await client.evaluate(`(async () => {
					const items = Array.from(document.querySelectorAll('.lumina-popup-selector__item'));
					const target = items.find(
						(el) => el.querySelector('.lumina-popup-selector__item-name')?.textContent?.trim() === ${JSON.stringify(E2E_SKILL_ALPHA)},
					);
					if (!target) return { clicked: false, chipName: '', removedOk: false };
					target.click();
					await new Promise((r) => setTimeout(r, 250));
					const chipEl = document.querySelector('.lumina-chat__attachment-chip--skill');
					const chipName = chipEl?.querySelector('.lumina-chat__attachment-name')?.textContent?.trim() || '';

					// 제거 버튼 클릭
					const removeBtn = chipEl?.querySelector('.lumina-chat__attachment-remove');
					removeBtn?.click();
					await new Promise((r) => setTimeout(r, 200));
					const removedOk = !document.querySelector('.lumina-chat__attachment-chip--skill');

					return { clicked: true, chipName, removedOk };
				})()`);

				const passed =
					slashCheck.hasAlpha &&
					slashCheck.hasCollisionAvoided &&
					slashCheck.excludesDisabledHidden &&
					chipCheck.clicked &&
					chipCheck.chipName === E2E_SKILL_ALPHA &&
					chipCheck.removedOk;

				reporter.record(
					'Chat UI: Slash Command Filtering, Collision Avoidance & Skill Chip',
					passed,
					JSON.stringify({ slashCheck, chipCheck }),
					Date.now() - t0,
				);
			} catch (err) {
				reporter.record('Chat UI: Slash Command Filtering, Collision Avoidance & Skill Chip', false, err.message, Date.now() - t0);
			}
		}

		// 8. 채팅 E2E (명시적 활성화): `/e2e-alpha-skill` 칩 첨부 전송 → `<active_skills>` 주입 & 클릭 가능한 배지
		{
			const t0 = Date.now();
			const ctxNotePath = '__lumina_e2e_skill_ctx__.md';
			try {
				mockServer.clearRequests();

				// <active_skills>가 <context>보다 앞에 배치되는지 실제로 검증하기 위해 활성 노트를 첨부
				await client.evaluate(`(async () => {
					const p = ${JSON.stringify(ctxNotePath)};
					let f = app.vault.getAbstractFileByPath(p);
					if (!f) f = await app.vault.create(p, '# Skill Context Note\\nE2E_SKILL_CONTEXT_BODY');
					const leaf = app.workspace.getLeaf(true);
					await leaf.openFile(f);
					app.commands.executeCommandById('lumina:open-chat');
					await new Promise((r) => setTimeout(r, 250));
					const badges = Array.from(document.querySelectorAll('.lumina-chat__context-badge'));
					const noteBadge = badges[badges.length - 1];
					if (noteBadge && !noteBadge.classList.contains('is-active')) {
						noteBadge.click();
						await new Promise((r) => setTimeout(r, 150));
					}
				})()`);

				// 슬래시로 스킬 다시 첨부
				await input.type('.lumina-chat-view textarea', '/e2e-alpha');
				await waitForCondition(
					() => client.evaluate(`document.querySelectorAll('.lumina-popup-selector__item').length > 0`),
					'/e2e-alpha 슬래시 자동완성 팝업',
					3000,
					100,
				);
				await client.evaluate(`(() => {
					const items = Array.from(document.querySelectorAll('.lumina-popup-selector__item'));
					const target = items.find(
						(el) => el.querySelector('.lumina-popup-selector__item-name')?.textContent?.trim() === ${JSON.stringify(E2E_SKILL_ALPHA)},
					);
					if (!target) throw new Error('Slash popup missing target skill: ' + ${JSON.stringify(E2E_SKILL_ALPHA)});
					target.click();
				})()`);
				await sleep(250);

				await input.type('.lumina-chat-view textarea', 'E2E_EXPLICIT_SKILL_PROMPT');
				await sleep(150);
				await physicalClick(client, input, '.lumina-chat__send-btn:not(.lumina-chat__send-btn--cancel)');

				const replyDone = await waitForAssistantComplete(client, 1, '[RESP:mock-model-a]', 12000);

				const reqs = mockServer.getChatRequests();
				const chatReq = reqs.find((r) =>
					(r.messages || []).some(
						(m) => m.role === 'system' && !String(m.content || '').includes('title generator'),
					) &&
					(r.messages || []).some((m) => m.role === 'user' && String(m.content || '').includes('E2E_EXPLICIT_SKILL_PROMPT')),
				);
				const systemText = (chatReq?.messages || [])
					.filter((m) => m.role === 'system')
					.map((m) => (typeof m.content === 'string' ? m.content : ''))
					.join('\n');
				const lastUserMsg = [...(chatReq?.messages || [])]
					.reverse()
					.find((m) => m.role === 'user');
				const userText = typeof lastUserMsg?.content === 'string' ? lastUserMsg.content : '';

				// 일회성 /skill(<active_skills>)은 프롬프트 캐시 보호를 위해 system이 아닌 현재 user 메시지에 주입됨
				// (system 지침 문구에는 안내 텍스트 'not already loaded in <active_skills>'가 포함되므로 본문 마커와 블록 태그로 판별)
				const hasActiveSkillsTag = userText.includes('<active_skills>') && userText.includes('E2E_ALPHA_BODY_MARKER');
				const systemClean = !systemText.includes('E2E_ALPHA_BODY_MARKER') && !systemText.includes('<active_skills>\n');
				const contextIdx = userText.indexOf('<context>\n');
				const hasContextTag = contextIdx !== -1;
				const activeSkillsIdx = userText.indexOf('<active_skills>');
				const placedBeforeContext = hasContextTag && activeSkillsIdx >= 0 && activeSkillsIdx < contextIdx;

				// 명시적 지정 스킬 배지는 사용자 말풍선(.lumina-message--user)에 표시됨
				const badgeResult = await client.evaluate(`(async () => {
					const userMsgs = Array.from(document.querySelectorAll('.lumina-message--user'));
					const lastUser = userMsgs[userMsgs.length - 1];
					const badge = lastUser?.querySelector('.lumina-message__skill-badge.is-clickable');
					if (!badge) return { ok: false, reason: 'Clickable skill badge not rendered on user message' };
					const badgeText = badge.textContent?.trim() || '';
					badge.click();
					await new Promise((r) => setTimeout(r, 350));
					const openedPath = app.workspace.getActiveFile()?.path || '';
					return {
						ok: badgeText.includes(${JSON.stringify(E2E_SKILL_ALPHA)}) && openedPath === ${JSON.stringify(`${E2E_SKILLS_ROOT}/${E2E_SKILL_ALPHA}/SKILL.md`)},
						badgeText,
						openedPath,
					};
				})()`);

				reporter.record(
					'Chat E2E (Explicit Skill): <active_skills> Injection & Clickable Badge',
					Boolean(replyDone && hasActiveSkillsTag && systemClean && placedBeforeContext && badgeResult?.ok),
					JSON.stringify({
						hasReply: Boolean(replyDone),
						hasActiveSkillsTag,
						systemClean,
						hasContextTag,
						placedBeforeContext,
						badgeResult,
					}),
					Date.now() - t0,
				);
			} catch (err) {
				reporter.record('Chat E2E (Explicit Skill): <active_skills> Injection & Clickable Badge', false, err.message, Date.now() - t0);
			} finally {
				await client.evaluate(`(async () => {
					app.workspace.getLeavesOfType('markdown').forEach((l) => {
						if (l.view?.file?.path === ${JSON.stringify(ctxNotePath)}) l.detach();
					});
					const f = app.vault.getAbstractFileByPath(${JSON.stringify(ctxNotePath)});
					if (f) await app.vault.delete(f, true);
				})()`).catch(() => {});
			}
		}

		// 9. 채팅 E2E (온디맨드 자동 로드): lumina_load_skill → lumina_read_skill_resource 2단계 루프 (HITL 없이 Read 모드 통과)
		{
			const t0 = Date.now();
			try {
				await openFreshChatView(client, input);
				mockServer.clearRequests();

				const autoPrompt = `E2E_SKILL_AUTO_LOAD:${E2E_SKILL_ALPHA}|RESOURCE:references/guide.md`;
				await input.type('.lumina-chat-view textarea', autoPrompt);
				await sleep(150);
				await physicalClick(client, input, '.lumina-chat__send-btn:not(.lumina-chat__send-btn--cancel)');

				const finalReply = await waitForAssistantComplete(client, 1, 'Tool completed:', 15000);

				const reqs = mockServer.getChatRequests().filter((r) =>
					(r.messages || []).some(
						(m) => m.role === 'system' && !String(m.content || '').includes('title generator'),
					) &&
					(r.messages || []).some((m) => m.role === 'user' && String(m.content || '').includes('E2E_SKILL_AUTO_LOAD:')),
				);

				const round1 = reqs[0];
				const round2 = reqs[1];
				const round3 = reqs[2];

				const round1System = (round1?.messages || [])
					.filter((m) => m.role === 'system')
					.map((m) => (typeof m.content === 'string' ? m.content : ''))
					.join('\n');
				const round1ToolNames = (round1?.tools || []).map((t) => t?.function?.name || t?.name);

				const hasAvailableCatalog =
					round1System.includes('<available_skills>') &&
					round1System.includes(E2E_SKILL_ALPHA) &&
					!round1System.includes(E2E_SKILL_HIDDEN);
				const hasSkillTools =
					round1ToolNames.includes('lumina_load_skill') &&
					round1ToolNames.includes('lumina_read_skill_resource');

				const round2ToolContent = (round2?.messages || [])
					.filter((m) => m.role === 'tool')
					.map((m) => String(m.content || ''))
					.join('\n');
				const round3ToolContent = (round3?.messages || [])
					.filter((m) => m.role === 'tool')
					.map((m) => String(m.content || ''))
					.join('\n');

				const loadedSkillInRound2 =
					round2ToolContent.includes(`[Skill Loaded: ${E2E_SKILL_ALPHA}]`) &&
					round2ToolContent.includes('references/guide.md');
				const readResourceInRound3 = round3ToolContent.includes(E2E_GUIDE_TOKEN);

				const uiCheck = await client.evaluate(`(() => {
					const hitlModal = Boolean(document.querySelector('.lumina-inline-approval-card'));
					const msgs = Array.from(document.querySelectorAll('.lumina-message--assistant'));
					const last = msgs[msgs.length - 1];
					const badgeText = last?.querySelector('.lumina-message__skill-badge:not(.lumina-message__memory-badge)')?.textContent?.trim() || '';
					return { hitlModal, badgeText };
				})()`);

				const passed =
					Boolean(finalReply) &&
					reqs.length >= 3 &&
					hasAvailableCatalog &&
					hasSkillTools &&
					loadedSkillInRound2 &&
					readResourceInRound3 &&
					!uiCheck.hitlModal &&
					uiCheck.badgeText.includes(E2E_SKILL_ALPHA);

				reporter.record(
					'Chat E2E (On-Demand Loop): lumina_load_skill -> lumina_read_skill_resource (No HITL)',
					passed,
					JSON.stringify({
						rounds: reqs.length,
						hasAvailableCatalog,
						hasSkillTools,
						loadedSkillInRound2,
						readResourceInRound3,
						hitlModal: uiCheck.hitlModal,
						badgeText: uiCheck.badgeText,
					}),
					Date.now() - t0,
				);
			} catch (err) {
				reporter.record(
					'Chat E2E (On-Demand Loop): lumina_load_skill -> lumina_read_skill_resource (No HITL)',
					false,
					err.message,
					Date.now() - t0,
				);
			}
		}

		// 10. 보안 경계: 번들 리소스 경로 탈출(../) 차단 검증 (직접 호출 + 에이전트 도구 루프)
		{
			const t0 = Date.now();
			try {
				// (A) SkillManager 직접 호출 시 정확한 경로 검증 오류 메시지 확인
				const secResult = await client.evaluate(`(async () => {
					const lumina = app.plugins.plugins['lumina'];
					if (!lumina?.skillManager) {
						return { blocked: false, reason: 'skillManager is null' };
					}
					try {
						await lumina.skillManager.readSkillResource(${JSON.stringify(E2E_SKILL_ALPHA)}, '../../manifest.json');
						return { blocked: false, error: null };
					} catch (e) {
						const msg = e?.message || String(e);
						return {
							blocked: msg.includes('Invalid skill resource path'),
							error: msg,
						};
					}
				})()`);

				// (B) 에이전트 도구 루프(lumina_load_skill -> lumina_read_skill_resource) 경유 차단 확인
				await openFreshChatView(client, input);
				mockServer.clearRequests();
				const traversalPrompt = `E2E_SKILL_AUTO_LOAD:${E2E_SKILL_ALPHA}|RESOURCE:../../manifest.json`;
				await input.type('.lumina-chat-view textarea', traversalPrompt);
				await sleep(150);
				await physicalClick(client, input, '.lumina-chat__send-btn:not(.lumina-chat__send-btn--cancel)');

				const traversalReply = await waitForAssistantComplete(client, 1, 'Tool completed:', 15000);
				const traversalReqs = mockServer.getChatRequests().filter((r) =>
					(r.messages || []).some(
						(m) => m.role === 'system' && !String(m.content || '').includes('title generator'),
					) &&
					(r.messages || []).some((m) => m.role === 'user' && String(m.content || '').includes('E2E_SKILL_AUTO_LOAD:')),
				);
				const round3ToolMsgs = (traversalReqs[2]?.messages || [])
					.filter((m) => m.role === 'tool')
					.map((m) => String(m.content || ''))
					.join('\n');
				const toolBlocked =
					round3ToolMsgs.includes('Invalid skill resource path') &&
					!round3ToolMsgs.includes('"id": "lumina"') &&
					!round3ToolMsgs.includes('"id":"lumina"');

				reporter.record(
					'Security: Skill Resource Path Traversal Blocked (Direct & Agent Tool Loop)',
					Boolean(secResult?.blocked && traversalReply && traversalReqs.length >= 3 && toolBlocked),
					JSON.stringify({ direct: secResult, toolBlocked, rounds: traversalReqs.length }),
					Date.now() - t0,
				);
			} catch (err) {
				reporter.record('Security: Skill Resource Path Traversal Blocked (Direct & Agent Tool Loop)', false, err.message, Date.now() - t0);
			}
		}
	});
}
