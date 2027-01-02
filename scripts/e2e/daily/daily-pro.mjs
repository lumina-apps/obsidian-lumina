/**
 * Pro 티어 Daily Note AI 전체 워크플로 E2E 검증 모듈입니다.
 */

import { physicalClick, physicalClickByFinder } from '../click-helpers.mjs';
import {
	DAILY_E2E_FOLDER,
	DAILY_E2E_MEMORY_DIR,
	DAILY_E2E_ROLLUP_DIR,
	DAILY_E2E_TPL_DIR,
	cleanupDailyArtifacts,
	ensureMainWindowContext,
	withDailyMockEnvironment,
} from './daily-env.mjs';

/**
 * Pro 티어 Daily Note AI 설정 스타터 템플릿, 이브닝 랩업, 회고+AI Memory 저장, MCP 툴 검증.
 */
export async function runDailyProSuite(client, input, reporter, mockServer) {
	reporter.startSuite('Daily Note AI (Pro)');
	await cleanupDailyArtifacts(client);
	await ensureMainWindowContext(client);

	await withDailyMockEnvironment(
		client,
		mockServer,
		async () => {
			// 1. Pro 설정 탭: PRO 배지 0개, 스타터 템플릿 3종 버튼 및 생성·정리
			const tSettings = Date.now();
			try {
				const res = await client.evaluate(`(async () => {
					const lumina = app.plugins.plugins['lumina'];
					let createdPath = '';
					try {
						app.setting.open();
						app.setting.openTabById('lumina');
						const dead = Date.now() + 3000;
						while (Date.now() < dead) {
							if (document.querySelector('.lumina-settings__nav-btn')) break;
							await new Promise((r) => setTimeout(r, 100));
						}
						const container = app.setting.activeTab?.containerEl;
						const navBtns = Array.from(container?.querySelectorAll('.lumina-settings__nav-btn') || []);
						navBtns[4]?.click();
						await new Promise((r) => setTimeout(r, 250));

						const card = container?.querySelector('details.lumina-daily-accordion');
						if (!card) {
							return { success: false, reason: 'DailyNoteSettingsSection accordion not found' };
						}
						if (!card.hasAttribute('open')) {
							card.querySelector('summary')?.click();
							await new Promise((r) => setTimeout(r, 150));
						}
						const adv = card.querySelector('details[data-accordion-id="workflow-daily-note-advanced"]');
						if (adv && !adv.hasAttribute('open')) {
							adv.querySelector('summary')?.click();
							await new Promise((r) => setTimeout(r, 150));
						}

						const proBadges = card.querySelectorAll('.lumina-pro-badge-inline').length;
						const starterBtns = Array.from(card.querySelectorAll('[data-daily-starter-kind]'));
						let starterCreated = false;
						if (starterBtns.length === 3) {
							starterBtns[0].click();
							const sDead = Date.now() + 3000;
							while (Date.now() < sDead) {
								createdPath = lumina.settings.dailyNote?.customBriefingTemplatePath || '';
								if (createdPath && app.vault.getAbstractFileByPath(createdPath)) {
									starterCreated = true;
									break;
								}
								await new Promise((r) => setTimeout(r, 100));
							}
						}
						return {
							success: proBadges === 0 && starterBtns.length === 3 && starterCreated,
							proBadges,
							starterCount: starterBtns.length,
							starterCreated,
						};
					} finally {
						if (createdPath) {
							const f = app.vault.getAbstractFileByPath(createdPath);
							if (f) {
								try { await app.vault.delete(f, true); } catch {}
							}
							if (lumina?.settings?.dailyNote) {
								lumina.settings.dailyNote.customBriefingTemplatePath = '';
								await lumina.saveSettings();
							}
						}
						app.setting.close();
					}
				})()`);

				reporter.record(
					'Pro Daily Note Settings: Unlocked Templates & Starter File Creation',
					Boolean(res?.success),
					JSON.stringify(res),
					Date.now() - tSettings,
				);
			} catch (err) {
				reporter.record(
					'Pro Daily Note Settings: Unlocked Templates & Starter File Creation',
					false,
					err.message,
					Date.now() - tSettings,
				);
			}

			// 2. 이브닝 랩업 생성 → 삽입 → Undo
			const tWrapup = Date.now();
			try {
				const todayPath = await client.evaluate(`(async () => {
					const folder = ${JSON.stringify(DAILY_E2E_FOLDER)};
					const now = new Date();
					const today = now.getFullYear() + '-' + String(now.getMonth() + 1).padStart(2, '0') + '-' + String(now.getDate()).padStart(2, '0');
					const todayPath = folder + '/' + today + '.md';
					if (!app.vault.getAbstractFileByPath(todayPath)) {
						await app.vault.create(todayPath, '# Today\\n- [x] Shipped E2E feature\\n');
					}
					app.commands.executeCommandById('lumina:open-daily-hub');
					const dead = Date.now() + 4000;
					while (Date.now() < dead) {
						if (document.querySelector('.lumina-daily-hub')) break;
						await new Promise((r) => setTimeout(r, 80));
					}
					return document.querySelector('.lumina-daily-hub') ? todayPath : null;
				})()`);
				if (!todayPath) {
					reporter.record(
						'Pro Daily Note Evening Wrap-up: Generate, Insert & Undo',
						false,
						JSON.stringify({ success: false, reason: 'DailyHubPanel did not mount' }),
						Date.now() - tWrapup,
					);
				} else {
					await physicalClickByFinder(
						client,
						input,
						`document.querySelector('.lumina-daily-hub')?.querySelectorAll('button.lumina-daily-card__btn')?.[1] || null`,
						'Daily Hub Evening Wrap-up button',
					);
					const hasWrapup = await client.evaluate(`(async () => {
						const hub = document.querySelector('.lumina-daily-hub');
						const rDead = Date.now() + 10000;
						while (Date.now() < rDead) {
							if (hub?.querySelector('.lumina-daily-briefing-preview')) break;
							await new Promise((r) => setTimeout(r, 100));
						}
						const content = await app.vault.read(app.vault.getAbstractFileByPath(${JSON.stringify(todayPath)}));
						return (
							content.includes('> [!summary]- Evening Wrap-up') &&
							content.includes('# Today') &&
							content.includes('- [x] Shipped E2E feature')
						);
					})()`);
					await physicalClickByFinder(
						client,
						input,
						`document.querySelector('.lumina-daily-hub')?.querySelectorAll('.lumina-daily-result-bar__actions button')?.[1] || null`,
						'Daily Hub Evening Wrap-up Undo button',
					);
					const undoneOk = await client.evaluate(`(async () => {
						const uDead = Date.now() + 4000;
						while (Date.now() < uDead) {
							const afterUndo = await app.vault.read(app.vault.getAbstractFileByPath(${JSON.stringify(todayPath)}));
							if (
								!afterUndo.includes('> [!summary]- Evening Wrap-up') &&
								afterUndo.includes('# Today') &&
								afterUndo.includes('- [x] Shipped E2E feature')
							) {
								return true;
							}
							await new Promise((r) => setTimeout(r, 100));
						}
						return false;
					})()`);
					const res = { success: hasWrapup && undoneOk, hasWrapup, undoneOk };
					reporter.record(
						'Pro Daily Note Evening Wrap-up: Generate, Insert & Undo',
						Boolean(res?.success),
						JSON.stringify(res),
						Date.now() - tWrapup,
					);
				}
			} catch (err) {
				reporter.record(
					'Pro Daily Note Evening Wrap-up: Generate, Insert & Undo',
					false,
					err.message,
					Date.now() - tWrapup,
				);
			}

			// 3. Monthly/Custom 잠금 해제 + 회고 생성/저장 + AI Memory 후보 선택 저장
			const tRollupMem = Date.now();
			try {
				const hasHub = await client.evaluate(`Boolean(document.querySelector('.lumina-daily-hub'))`);
				if (!hasHub) {
					reporter.record(
						'Pro Daily Note Rollup: Custom Unlocked, Save & Memory Candidate Commit',
						false,
						JSON.stringify({ success: false, reason: 'DailyHubPanel missing' }),
						Date.now() - tRollupMem,
					);
				} else {
					await physicalClickByFinder(
						client,
						input,
						`document.querySelector('.lumina-daily-hub')?.querySelectorAll('button.lumina-daily-hub__tab')?.[1] || null`,
						'Daily Hub Rollup tab',
					);
					const customDatesVisible = await client.evaluate(`(async () => {
						const hub = document.querySelector('.lumina-daily-hub');
						await new Promise((r) => setTimeout(r, 200));
						const presets = Array.from(hub.querySelectorAll('button.lumina-daily-preset'));
						presets[2]?.click(); // Custom
						await new Promise((r) => setTimeout(r, 100));
						const visible = hub.querySelectorAll('.lumina-daily-dates input[type="date"]').length === 2;
						presets[0]?.click(); // Weekly
						await new Promise((r) => setTimeout(r, 200));
						return visible;
					})()`);

					await physicalClick(client, input, '.lumina-daily-hub button.lumina-daily-generate-btn');
					const saveReady = await client.evaluate(`(async () => {
						const hub = document.querySelector('.lumina-daily-hub');
						const gDead = Date.now() + 15000;
						while (Date.now() < gDead) {
							const candidate = hub?.querySelector('.lumina-daily-preview button.mod-cta');
							if (candidate && !candidate.disabled) return true;
							await new Promise((r) => setTimeout(r, 120));
						}
						return false;
					})()`);
					if (saveReady) {
						await physicalClick(client, input, '.lumina-daily-hub .lumina-daily-preview button.mod-cta');
					}

					const rollupState = await client.evaluate(`(async () => {
						const hub = document.querySelector('.lumina-daily-hub');
						const rollupDir = ${JSON.stringify(DAILY_E2E_ROLLUP_DIR)};
						let rollupFiles = [];
						const sDead = Date.now() + 5000;
						while (Date.now() < sDead) {
							rollupFiles = app.vault.getMarkdownFiles().filter((f) => f.path.startsWith(rollupDir + '/'));
							if (rollupFiles.length > 0) break;
							await new Promise((r) => setTimeout(r, 100));
						}
						const rollupBody = rollupFiles[0] ? await app.vault.read(rollupFiles[0]) : '';
						const rollupContentOk = rollupBody.includes('E2E periodic rollup');
						const hasMemBox = Boolean(hub?.querySelector('.lumina-daily-memory'));
						if (hasMemBox) {
							const cb = hub.querySelector('.lumina-daily-memory input[type="checkbox"]');
							cb?.click();
							await new Promise((r) => setTimeout(r, 80));
						}
						return { rollupContentOk, hasMemBox };
					})()`);

					let memorySavedOk = false;
					let memoryFilePersisted = false;
					if (rollupState.hasMemBox) {
						await client.evaluate(`(async () => {
							const dailyLeaf = app.workspace.getLeavesOfType('lumina-daily-hub')[0];
							if (dailyLeaf) {
								app.workspace.revealLeaf(dailyLeaf);
								app.workspace.setActiveLeaf(dailyLeaf, { focus: true });
							}
							await new Promise((r) => setTimeout(r, 120));
						})()`);
						await physicalClick(client, input, '.lumina-daily-hub .lumina-daily-memory button.mod-cta');
						const memRes = await client.evaluate(`(async () => {
							const hub = document.querySelector('.lumina-daily-hub');
							const memDir = ${JSON.stringify(DAILY_E2E_MEMORY_DIR)};
							let savedOk = false;
							const clearDead = Date.now() + 4000;
							while (Date.now() < clearDead) {
								if (!hub?.querySelector('.lumina-daily-memory')) {
									savedOk = true;
									break;
								}
								await new Promise((r) => setTimeout(r, 100));
							}
							const memFilePath = memDir + '/global.md';
							let persisted = false;
							if (await app.vault.adapter.exists(memFilePath)) {
								const memContent = await app.vault.adapter.read(memFilePath);
								persisted = memContent.includes('E2E durable daily planning habit');
							}
							return { savedOk, persisted };
						})()`);
						memorySavedOk = Boolean(memRes.savedOk);
						memoryFilePersisted = Boolean(memRes.persisted);
					}

					const res = {
						success: customDatesVisible && rollupState.rollupContentOk && rollupState.hasMemBox && memorySavedOk && memoryFilePersisted,
						customDatesVisible,
						rollupContentOk: rollupState.rollupContentOk,
						hadMemoryBox: rollupState.hasMemBox,
						memorySavedOk,
						memoryFilePersisted,
					};

					reporter.record(
						'Pro Daily Note Rollup: Custom Dates Unlocked & AI Memory Candidates Save',
						Boolean(res?.success),
						JSON.stringify(res),
						Date.now() - tRollupMem,
					);
				}
			} catch (err) {
				reporter.record(
					'Pro Daily Note Rollup: Custom Dates Unlocked & AI Memory Candidates Save',
					false,
					err.message,
					Date.now() - tRollupMem,
				);
			}

			// 4. 커맨드 3종 실실행 (lumina:daily-morning-briefing, lumina:daily-evening-wrapup, lumina:daily-periodic-rollup)
			const tCommands = Date.now();
			try {
				const res = await client.evaluate(`(async () => {
					const folder = ${JSON.stringify(DAILY_E2E_FOLDER)};
					const now = new Date();
					const today = now.getFullYear() + '-' + String(now.getMonth() + 1).padStart(2, '0') + '-' + String(now.getDate()).padStart(2, '0');
					const todayPath = folder + '/' + today + '.md';

					app.workspace.getLeavesOfType('lumina-daily-hub').forEach((l) => l.detach());
					const existingToday = app.vault.getAbstractFileByPath(todayPath);
					if (existingToday) await app.vault.delete(existingToday, true);
					await app.vault.create(todayPath, '# Today Commands\\n- [x] Finished E2E check\\n');

					// 4-A. 허브 미오픈 상태에서 모닝 브리핑 커맨드 백그라운드 삽입 확인
					app.commands.executeCommandById('lumina:daily-morning-briefing');
					let morningInserted = false;
					const mDead = Date.now() + 10000;
					while (Date.now() < mDead) {
						const lumina = app.plugins.plugins['lumina'];
						const txt = await app.vault.read(app.vault.getAbstractFileByPath(todayPath));
						if (txt.includes('> [!tip]- Morning Briefing') && !lumina?.dailyNoteManager?.briefingAbort) {
							morningInserted = true;
							break;
						}
						await new Promise((r) => setTimeout(r, 120));
					}
					const hubStillClosedAfterMorning = app.workspace.getLeavesOfType('lumina-daily-hub').length === 0;

					// 4-B. 이브닝 랩업 커맨드 백그라운드 삽입 확인
					app.commands.executeCommandById('lumina:daily-evening-wrapup');
					let eveningInserted = false;
					const eDead = Date.now() + 10000;
					while (Date.now() < eDead) {
						const txt = await app.vault.read(app.vault.getAbstractFileByPath(todayPath));
						if (txt.includes('> [!summary]- Evening Wrap-up')) {
							eveningInserted = true;
							break;
						}
						await new Promise((r) => setTimeout(r, 120));
					}
					const hubStillClosedAfterEvening = app.workspace.getLeavesOfType('lumina-daily-hub').length === 0;

					// 4-C. 회고 커맨드 실행 시 Daily Hub 회고 탭 직행 확인
					app.commands.executeCommandById('lumina:daily-periodic-rollup');
					let rollupTabActive = false;
					const rDead = Date.now() + 4000;
					while (Date.now() < rDead) {
						const hub = document.querySelector('.lumina-daily-hub');
						const tabs = hub ? Array.from(hub.querySelectorAll('button.lumina-daily-hub__tab')) : [];
						if (tabs[1]?.classList.contains('is-active')) {
							rollupTabActive = true;
							break;
						}
						await new Promise((r) => setTimeout(r, 80));
					}

					return {
						success: morningInserted && eveningInserted && hubStillClosedAfterMorning && hubStillClosedAfterEvening && rollupTabActive,
						morningInserted,
						eveningInserted,
						hubStillClosedAfterMorning,
						hubStillClosedAfterEvening,
						rollupTabActive,
					};
				})()`);

				reporter.record(
					'Pro Daily Note Commands: Morning Briefing, Evening Wrap-up & Periodic Rollup',
					Boolean(res?.success),
					JSON.stringify(res),
					Date.now() - tCommands,
				);
			} catch (err) {
				reporter.record(
					'Pro Daily Note Commands: Morning Briefing, Evening Wrap-up & Periodic Rollup',
					false,
					err.message,
					Date.now() - tCommands,
				);
			}

			// 5. Pro MCP 툴 등록 및 callTool 실실행 검증 (`run_daily_briefing`, `run_periodic_rollup`)
			const tMcp = Date.now();
			try {
				const res = await client.evaluate(`(async () => {
					const lumina = app.plugins.plugins['lumina'];
					const folder = ${JSON.stringify(DAILY_E2E_FOLDER)};
					const rollupDir = ${JSON.stringify(DAILY_E2E_ROLLUP_DIR)};
					const origExecMode = lumina.settings.chat.agentExecutionMode;
					const fmt = (d) => d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
					const today = new Date();
					const start = new Date();
					start.setDate(today.getDate() - 6);
					const todayStr = fmt(today);
					const startStr = fmt(start);
					const todayPath = folder + '/' + todayStr + '.md';

					try {
						const tools = lumina?.mcpManager?.getAllTools?.() ?? [];
						const toolMap = new Map(tools.map((t) => [t.name, t]));
						const briefingTool = toolMap.get('run_daily_briefing');
						const rollupTool = toolMap.get('run_periodic_rollup');
						if (!briefingTool || !rollupTool) {
							return {
								success: false,
								reason: 'Missing Pro daily MCP tools',
								registeredBriefing: Boolean(briefingTool),
								registeredRollup: Boolean(rollupTool),
							};
						}

						// 기존 롤업 폴더 정리 후 진행
						const existingRollupDir = app.vault.getAbstractFileByPath(rollupDir);
						if (existingRollupDir) {
							try { await app.vault.delete(existingRollupDir, true); } catch {}
						}
						const existingToday = app.vault.getAbstractFileByPath(todayPath);
						if (existingToday) await app.vault.delete(existingToday, true);
						await app.vault.create(todayPath, '# MCP Daily Target\\n');

						const callWithAutoApprove = async (toolDef, args) => {
							let done = false;
							let out = null;
							let callErr = null;
							let approvalTriggered = false;
							const p = lumina.mcpManager.callTool(toolDef._serverId, toolDef.name, args).then((r) => {
								done = true;
								out = r;
							}).catch((e) => {
								done = true;
								callErr = String(e);
							});
							const dead = Date.now() + 12000;
							while (!done && Date.now() < dead) {
								const btn = document.querySelector('.lumina-inline-approval-card button.mod-cta');
								if (btn && !approvalTriggered) {
									approvalTriggered = true;
									btn.click();
									break;
								}
								await new Promise((r) => setTimeout(r, 80));
							}
							if (approvalTriggered || done) {
								await p;
							} else {
								document.querySelector('.lumina-inline-approval-card .lumina-inline-approval-btn-reject')?.click();
								return { isError: true, approvalTriggered: false, content: [{ type: 'text', text: 'approval timeout' }] };
							}
							if (callErr) return { isError: true, approvalTriggered, content: [{ type: 'text', text: callErr }] };
							return { ...out, approvalTriggered };
						};

						// 5-A. read 모드에서는 위험(변경성) 툴 2종 모두 차단 확인 후, edit 모드로 전환해 브리핑 드라이런 확인
						lumina.settings.chat.agentExecutionMode = 'read';
						const briefingReadBlocked = await lumina.mcpManager.callTool(briefingTool._serverId, 'run_daily_briefing', {
							mode: 'morning',
							date: todayStr,
							applyToNote: false,
						});
						const rollupReadBlocked = await lumina.mcpManager.callTool(rollupTool._serverId, 'run_periodic_rollup', {
							startDate: startStr,
							endDate: todayStr,
							saveToVault: false,
						});
						const briefingReadBlockedOk = briefingReadBlocked?.isError === true && rollupReadBlocked?.isError === true;

						lumina.settings.chat.agentExecutionMode = 'edit';
						app.commands.executeCommandById('lumina:open-chat');
						await new Promise((r) => setTimeout(r, 300));

						const briefingDry = await lumina.mcpManager.callTool(briefingTool._serverId, 'run_daily_briefing', {
							mode: 'morning',
							date: todayStr,
							applyToNote: false,
						});
						const briefingDryText = briefingDry?.content?.[0]?.text || '';
						const briefingDryOk = briefingReadBlockedOk && !briefingDry?.isError && briefingDryText.includes('E2E morning briefing');

						// 5-B. 브리핑 반영 (applyToNote: true + HITL 승인)
						const briefingApply = await callWithAutoApprove(briefingTool, {
							mode: 'morning',
							date: todayStr,
							applyToNote: true,
						});
						const afterBriefingContent = await app.vault.read(app.vault.getAbstractFileByPath(todayPath));
						const briefingApplyOk =
							briefingApply?.approvalTriggered === true &&
							!briefingApply?.isError &&
							afterBriefingContent.includes('> [!tip]- Morning Briefing');

						// 5-C. 회고 드라이런 (saveToVault: false)
						const rollupDry = await lumina.mcpManager.callTool(rollupTool._serverId, 'run_periodic_rollup', {
							startDate: startStr,
							endDate: todayStr,
							saveToVault: false,
						});
						const rollupDryJson = rollupDry?.content?.[0]?.text ? JSON.parse(rollupDry.content[0].text) : null;
						const rollupDryOk =
							!rollupDry?.isError &&
							Boolean(rollupDryJson) &&
							rollupDryJson.notesCount >= 1 &&
							Boolean(rollupDryJson.suggestedTitle) &&
							String(rollupDryJson.markdown || '').length > 0;

						// 5-D. 회고 볼트 저장 (saveToVault: true + HITL 승인)
						const rollupSave = await callWithAutoApprove(rollupTool, {
							startDate: startStr,
							endDate: todayStr,
							saveToVault: true,
						});
						const savedFiles = app.vault.getMarkdownFiles().filter((f) => f.path.startsWith(rollupDir + '/'));
						const savedRollupBody = savedFiles[0] ? await app.vault.read(savedFiles[0]) : '';
						const rollupSaveOk =
							rollupSave?.approvalTriggered === true &&
							!rollupSave?.isError &&
							savedFiles.length > 0 &&
							savedRollupBody.includes('E2E periodic rollup');

						return {
							success: briefingDryOk && briefingApplyOk && rollupDryOk && rollupSaveOk,
							briefingDryOk,
							briefingApplyOk,
							rollupDryOk,
							rollupSaveOk,
							savedCount: savedFiles.length,
						};
					} finally {
						lumina.settings.chat.agentExecutionMode = origExecMode;
						app.workspace.getLeavesOfType('lumina-chat').forEach((l) => l.detach());
					}
				})()`);

				reporter.record(
					'Pro Daily Note MCP: Registered & CallTool Execution (Briefing + Rollup)',
					Boolean(res?.success),
					JSON.stringify(res),
					Date.now() - tMcp,
				);
			} catch (err) {
				reporter.record(
					'Pro Daily Note MCP: Registered & CallTool Execution (Briefing + Rollup)',
					false,
					err.message,
					Date.now() - tMcp,
				);
			}

			// 6. 커스텀 템플릿 3종 실렌더링(프롬프트 주입 + 프론트매터 제거) 및 잘못된/미존재 경로 폴백 가드
			const tTplRender = Date.now();
			try {
				const tplDir = DAILY_E2E_TPL_DIR;
				const morningMarker = 'E2E_CUSTOM_BRIEFING_MARKER';
				const eveningMarker = 'E2E_CUSTOM_WRAPUP_MARKER';
				const rollupMarker = 'E2E_CUSTOM_ROLLUP_MARKER';

				await client.evaluate(`(async () => {
					const lumina = app.plugins.plugins['lumina'];
					const dir = ${JSON.stringify(tplDir)};
					const old = app.vault.getAbstractFileByPath(dir);
					if (old) await app.vault.delete(old, true);
					await app.vault.createFolder(dir);
					await app.vault.create(
						dir + '/morning.md',
						'---\\nfoo: bar\\n---\\n## ' + ${JSON.stringify(morningMarker)} + '\\n- Morning custom bullet\\n',
					);
					await app.vault.create(
						dir + '/evening.md',
						'## ' + ${JSON.stringify(eveningMarker)} + '\\n- Evening custom bullet\\n',
					);
					await app.vault.create(
						dir + '/rollup.md',
						'## ' + ${JSON.stringify(rollupMarker)} + '\\n- Rollup custom bullet\\n',
					);
					lumina.settings.dailyNote.customBriefingTemplatePath = dir + '/morning.md';
					lumina.settings.dailyNote.customWrapupTemplatePath = dir + '/evening.md';
					lumina.settings.dailyNote.customRollupTemplatePath = dir + '/rollup.md';
					lumina.settings.chat.agentExecutionMode = 'edit';
					await lumina.saveSettings();
				})()`);

				const serializeLastPrompt = () =>
					mockServer
						.getChatRequests()
						.map((req) => JSON.stringify(req.messages || []))
						.join('\n');

				// 6-A. 모닝 브리핑 커스텀 템플릿 주입 + YAML 프론트매터 제거 확인
				mockServer.clearRequests();
				await client.evaluate(`(async () => {
					const lumina = app.plugins.plugins['lumina'];
					const tools = lumina.mcpManager.getAllTools();
					const def = tools.find((t) => t.name === 'run_daily_briefing');
					await lumina.mcpManager.callTool(def._serverId, 'run_daily_briefing', {
						mode: 'morning',
						applyToNote: false,
					});
				})()`);
				const morningPrompt = serializeLastPrompt();
				// morning.md 자체가 Recently Modified Vault Notes에 포함될 수 있으므로 커스텀 템플릿 지침 구간만 검증
				const tplSectionMatch = morningPrompt.match(/Follow this custom user template structure faithfully:([\s\S]*?)## Open Tasks/);
				const tplSection = tplSectionMatch ? tplSectionMatch[1] : '';
				const morningTplOk = tplSection.includes(morningMarker) && !tplSection.includes('foo: bar');

				// 6-B. 이브닝 랩업 커스텀 템플릿 주입 확인 (modifiedTodayNotes 위양성 방지를 위해 템플릿 지침 구간만 검증)
				mockServer.clearRequests();
				await client.evaluate(`(async () => {
					const lumina = app.plugins.plugins['lumina'];
					const tools = lumina.mcpManager.getAllTools();
					const def = tools.find((t) => t.name === 'run_daily_briefing');
					await lumina.mcpManager.callTool(def._serverId, 'run_daily_briefing', {
						mode: 'evening',
						applyToNote: false,
					});
				})()`);
				const eveningPrompt = serializeLastPrompt();
				const eveningTplMatch = eveningPrompt.match(/Follow this custom user template structure faithfully:([\s\S]*?)## Today/);
				const eveningTplOk = Boolean(eveningTplMatch && eveningTplMatch[1].includes(eveningMarker));

				// 6-C. 회고 커스텀 템플릿 주입 확인 (템플릿 지침 구간만 검증)
				mockServer.clearRequests();
				await client.evaluate(`(async () => {
					const lumina = app.plugins.plugins['lumina'];
					const tools = lumina.mcpManager.getAllTools();
					const def = tools.find((t) => t.name === 'run_periodic_rollup');
					const fmt = (d) => d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
					const end = new Date();
					const start = new Date();
					start.setDate(end.getDate() - 6);
					await lumina.mcpManager.callTool(def._serverId, 'run_periodic_rollup', {
						startDate: fmt(start),
						endDate: fmt(end),
						saveToVault: false,
					});
				})()`);
				const rollupPrompt = serializeLastPrompt();
				const rollupTplMatch = rollupPrompt.match(/Follow this custom user template structure faithfully:([\s\S]*?)## Daily Task Stats/);
				const rollupTplOk = Boolean(rollupTplMatch && rollupTplMatch[1].includes(rollupMarker));

				// 6-D. 잘못된 경로('../secret_escape.md') 폴백 가드 + 경로가 포함된 실제 폴백 Notice 확인
				mockServer.clearRequests();
				const traversalRes = await client.evaluate(`(async () => {
					const lumina = app.plugins.plugins['lumina'];
					lumina.settings.dailyNote.customBriefingTemplatePath = '../secret_escape.md';
					await lumina.saveSettings();
					document.querySelectorAll('.notice').forEach((n) => n.remove());
					await app.commands.executeCommandById('lumina:daily-morning-briefing');
					let fallbackNoticeFound = false;
					let seenNotices = [];
					const d = Date.now() + 10000;
					while (Date.now() < d) {
						seenNotices = Array.from(document.querySelectorAll('.notice')).map((n) => (n.textContent || '').trim());
						if (seenNotices.some((t) => t.includes('secret_escape.md'))) {
							fallbackNoticeFound = true;
							break;
						}
						await new Promise((r) => setTimeout(r, 100));
					}
					const wDead = Date.now() + 8000;
					while (Date.now() < wDead && lumina?.dailyNoteManager?.briefingAbort) {
						await new Promise((r) => setTimeout(r, 100));
					}
					return { fallbackNoticeFound, seenNotices };
				})()`);
				const traversalPrompt = serializeLastPrompt();
				const traversalFallbackOk =
					Boolean(traversalRes?.fallbackNoticeFound) &&
					mockServer.getChatRequests().length >= 1 &&
					traversalPrompt.length > 0 &&
					!traversalPrompt.includes('Follow this custom user template structure faithfully:');

				// 6-E. 미존재 경로 폴백 가드 + 경로가 포함된 실제 폴백 Notice 확인
				mockServer.clearRequests();
				const missingRes = await client.evaluate(`(async () => {
					const lumina = app.plugins.plugins['lumina'];
					lumina.settings.dailyNote.customBriefingTemplatePath = ${JSON.stringify(tplDir + '/missing_tpl.md')};
					await lumina.saveSettings();
					document.querySelectorAll('.notice').forEach((n) => n.remove());
					await app.commands.executeCommandById('lumina:daily-morning-briefing');
					let fallbackNoticeFound = false;
					let seenNotices = [];
					const d = Date.now() + 10000;
					while (Date.now() < d) {
						seenNotices = Array.from(document.querySelectorAll('.notice')).map((n) => (n.textContent || '').trim());
						if (seenNotices.some((t) => t.includes('missing_tpl.md'))) {
							fallbackNoticeFound = true;
							break;
						}
						await new Promise((r) => setTimeout(r, 100));
					}
					const wDead = Date.now() + 8000;
					while (Date.now() < wDead && lumina?.dailyNoteManager?.briefingAbort) {
						await new Promise((r) => setTimeout(r, 100));
					}
					return { fallbackNoticeFound, seenNotices };
				})()`);
				const missingPrompt = serializeLastPrompt();
				const missingFallbackOk =
					Boolean(missingRes?.fallbackNoticeFound) &&
					mockServer.getChatRequests().length >= 1 &&
					missingPrompt.length > 0 &&
					!missingPrompt.includes('Follow this custom user template structure faithfully:');

				const tplSuccess = morningTplOk && eveningTplOk && rollupTplOk && traversalFallbackOk && missingFallbackOk;
				reporter.record(
					'Pro Daily Note Custom Templates: Prompt Injection & Invalid Path Fallback Guard',
					tplSuccess,
					JSON.stringify({
						morningTplOk,
						eveningTplOk,
						rollupTplOk,
						traversalFallbackOk,
						missingFallbackOk,
						traversalNoticeFound: traversalRes?.fallbackNoticeFound,
						missingNoticeFound: missingRes?.fallbackNoticeFound,
					}),
					Date.now() - tTplRender,
				);
			} catch (err) {
				reporter.record(
					'Pro Daily Note Custom Templates: Prompt Injection & Invalid Path Fallback Guard',
					false,
					err.message,
					Date.now() - tTplRender,
				);
			} finally {
				await client.evaluate(`(async () => {
					const lumina = app.plugins.plugins['lumina'];
					if (lumina?.settings?.dailyNote) {
						lumina.settings.dailyNote.customBriefingTemplatePath = '';
						lumina.settings.dailyNote.customWrapupTemplatePath = '';
						lumina.settings.dailyNote.customRollupTemplatePath = '';
						await lumina.saveSettings();
					}
					const f = app.vault.getAbstractFileByPath(${JSON.stringify(DAILY_E2E_TPL_DIR)});
					if (f) {
						try { await app.vault.delete(f, true); } catch {}
					}
					document.querySelectorAll('.notice').forEach((n) => n.remove());
				})()`).catch(() => {});
			}
		},
		{ enableMemory: true },
	);
}
