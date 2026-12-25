/**
 * Pro 티어 Daily Note AI 전체 워크플로 E2E 검증 모듈입니다.
 */

import {
	DAILY_E2E_FOLDER,
	cleanupDailyArtifacts,
	ensureMainWindowContext,
	withDailyMockEnvironment,
} from './daily-env.mjs';

/**
 * Pro 티어 Daily Note AI 설정 스타터 템플릿, 이브닝 랩업, 회고+AI Memory 저장, MCP 툴 검증.
 */
export async function runDailyProSuite(client, _input, reporter, mockServer) {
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
						app.setting.close();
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
					const starterBtns = Array.from(card.querySelectorAll('.lumina-daily-tpl-starter-btn'));
					let starterCreated = false;
					let createdPath = '';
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
						if (createdPath) {
							const f = app.vault.getAbstractFileByPath(createdPath);
							if (f) {
								try { await app.vault.delete(f, true); } catch {}
							}
							lumina.settings.dailyNote.customBriefingTemplatePath = '';
							await lumina.saveSettings();
						}
					}
					app.setting.close();
					return {
						success: proBadges === 0 && starterBtns.length === 3 && starterCreated,
						proBadges,
						starterCount: starterBtns.length,
						starterCreated,
					};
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
				const res = await client.evaluate(`(async () => {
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
					const hub = document.querySelector('.lumina-daily-hub');
					if (!hub) return { success: false, reason: 'DailyHubPanel did not mount' };

					const eveningBtn = hub.querySelectorAll('button.lumina-daily-card__btn')[1];
					eveningBtn?.click();
					const rDead = Date.now() + 10000;
					while (Date.now() < rDead) {
						if (hub.querySelector('.lumina-daily-briefing-preview')) break;
						await new Promise((r) => setTimeout(r, 100));
					}

					const content = await app.vault.read(app.vault.getAbstractFileByPath(todayPath));
					const hasWrapup = content.includes('> [!summary]- Evening Wrap-up');
					const actionBtns = Array.from(hub.querySelectorAll('.lumina-daily-result-bar__actions button'));
					actionBtns[1]?.click();
					await new Promise((r) => setTimeout(r, 250));
					const afterUndo = await app.vault.read(app.vault.getAbstractFileByPath(todayPath));
					const undoneOk = !afterUndo.includes('> [!summary]- Evening Wrap-up');

					return { success: hasWrapup && undoneOk, hasWrapup, undoneOk };
				})()`);

				reporter.record(
					'Pro Daily Note Evening Wrap-up: Generate, Insert & Undo',
					Boolean(res?.success),
					JSON.stringify(res),
					Date.now() - tWrapup,
				);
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
				const res = await client.evaluate(`(async () => {
					const hub = document.querySelector('.lumina-daily-hub');
					if (!hub) return { success: false, reason: 'DailyHubPanel missing' };
					const tabs = Array.from(hub.querySelectorAll('button.lumina-daily-hub__tab'));
					tabs[1]?.click();
					await new Promise((r) => setTimeout(r, 200));

					const presets = Array.from(hub.querySelectorAll('button.lumina-daily-preset'));
					presets[2]?.click(); // Custom
					await new Promise((r) => setTimeout(r, 100));
					const customDatesVisible = hub.querySelectorAll('.lumina-daily-dates input[type="date"]').length === 2;
					presets[0]?.click(); // Weekly
					await new Promise((r) => setTimeout(r, 200));

					const genBtn = hub.querySelector('button.lumina-daily-generate-btn');
					genBtn?.click();
					const gDead = Date.now() + 12000;
					while (Date.now() < gDead) {
						if (hub.querySelector('.lumina-daily-preview')) break;
						await new Promise((r) => setTimeout(r, 120));
					}

					const saveBtn = hub.querySelector('.lumina-daily-preview button.mod-cta');
					saveBtn?.click();
					const mDead = Date.now() + 5000;
					while (Date.now() < mDead) {
						if (hub.querySelector('.lumina-daily-memory')) break;
						await new Promise((r) => setTimeout(r, 120));
					}

					const memBox = hub.querySelector('.lumina-daily-memory');
					let memorySavedOk = false;
					if (memBox) {
						const cb = memBox.querySelector('input[type="checkbox"]');
						cb?.click();
						await new Promise((r) => setTimeout(r, 80));
						const memSaveBtn = memBox.querySelector('button.mod-cta');
						memSaveBtn?.click();
						const clearDead = Date.now() + 4000;
						while (Date.now() < clearDead) {
							if (!hub.querySelector('.lumina-daily-memory')) {
								memorySavedOk = true;
								break;
							}
							await new Promise((r) => setTimeout(r, 100));
						}
					}

					return {
						success: customDatesVisible && Boolean(memBox) && memorySavedOk,
						customDatesVisible,
						hadMemoryBox: Boolean(memBox),
						memorySavedOk,
					};
				})()`);

				reporter.record(
					'Pro Daily Note Rollup: Custom Dates Unlocked & AI Memory Candidates Save',
					Boolean(res?.success),
					JSON.stringify(res),
					Date.now() - tRollupMem,
				);
			} catch (err) {
				reporter.record(
					'Pro Daily Note Rollup: Custom Dates Unlocked & AI Memory Candidates Save',
					false,
					err.message,
					Date.now() - tRollupMem,
				);
			}

			// 4. Pro MCP 툴 등록 확인 (`run_daily_briefing`, `run_periodic_rollup`)
			const tMcp = Date.now();
			try {
				const res = await client.evaluate(`(async () => {
					const lumina = app.plugins.plugins['lumina'];
					const tools = lumina?.mcpManager?.getAllTools?.() ?? [];
					const names = new Set(tools.map((t) => t.name));
					const registeredBriefing = names.has('run_daily_briefing');
					const registeredRollup = names.has('run_periodic_rollup');
					return {
						success: registeredBriefing && registeredRollup,
						registeredBriefing,
						registeredRollup,
					};
				})()`);

				reporter.record(
					'Pro Daily Note MCP: Pro Tool Handlers Registered',
					Boolean(res?.success),
					JSON.stringify(res),
					Date.now() - tMcp,
				);
			} catch (err) {
				reporter.record(
					'Pro Daily Note MCP: Pro Tool Handlers Registered',
					false,
					err.message,
					Date.now() - tMcp,
				);
			}
		},
		{ enableMemory: true },
	);
}
