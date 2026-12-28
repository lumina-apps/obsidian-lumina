/**
 * Freemium(무료 티어) Daily Note AI 잠금 및 무료 Happy Path E2E 검증 모듈입니다.
 */

import {
	DAILY_E2E_FOLDER,
	DAILY_E2E_ROLLUP_DIR,
	cleanupDailyArtifacts,
	ensureMainWindowContext,
	withDailyMockEnvironment,
} from './daily-env.mjs';

/**
 * Freemium(무료 티어) Daily Note AI 설정 잠금, 브리핑 생성/Undo, 주간 회고 저장 검증.
 */
export async function runDailyFreemiumSuite(client, _input, reporter, mockServer) {
	await cleanupDailyArtifacts(client);
	await ensureMainWindowContext(client);

	await withDailyMockEnvironment(client, mockServer, async () => {
		// 1. DailyNoteSettingsSection (Free): 감지 경로 미리보기, PRO 배지 3개, 잠긴 입력창, 스타터 숨김
		const tSettings = Date.now();
		try {
			const res = await client.evaluate(`(async () => {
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
						await new Promise((r) => setTimeout(r, 200));
					}
					const adv = card.querySelector('details[data-accordion-id="workflow-daily-note-advanced"]');
					if (adv && !adv.hasAttribute('open')) {
						adv.querySelector('summary')?.click();
						await new Promise((r) => setTimeout(r, 150));
					}

					const detectedPath = card.querySelector('.lumina-daily-detected-path');
					const detectedText = detectedPath?.textContent?.trim() || '';
					const detectedOk =
						Boolean(detectedPath && !detectedPath.classList.contains('is-hidden')) &&
						detectedText.includes(${JSON.stringify(DAILY_E2E_FOLDER)});
					const proBadges = card.querySelectorAll('.lumina-pro-badge-inline').length;
					const lockedInputs = card.querySelectorAll('input.is-locked').length;
					const guideBoxes = card.querySelectorAll('.lumina-daily-tpl-guide').length;
					const starterBtns = card.querySelectorAll('[data-daily-starter-kind]').length;

					return {
						success: detectedOk && proBadges === 3 && lockedInputs === 3 && guideBoxes === 0 && starterBtns === 3,
						detectedOk,
						detectedText,
						proBadges,
						lockedInputs,
						guideBoxes,
						starterBtns,
					};
				} finally {
					app.setting.close();
				}
			})()`);

			reporter.record(
				'Freemium Daily Note Settings: Detected Path & Template Pro Locks',
				Boolean(res?.success),
				JSON.stringify(res),
				Date.now() - tSettings,
			);
		} catch (err) {
			reporter.record(
				'Freemium Daily Note Settings: Detected Path & Template Pro Locks',
				false,
				err.message,
				Date.now() - tSettings,
			);
		}

		// 2. Daily Hub 브리핑 탭: 모닝 브리핑 생성 → 미리보기 렌더 → 파일 삽입 확인 → Undo 원복(파일 비삭제)
		const tBriefing = Date.now();
		try {
			const res = await client.evaluate(`(async () => {
				const folder = ${JSON.stringify(DAILY_E2E_FOLDER)};
				const now = new Date();
				const today = now.getFullYear() + '-' + String(now.getMonth() + 1).padStart(2, '0') + '-' + String(now.getDate()).padStart(2, '0');
				const expectedPath = folder + '/' + today + '.md';

				app.commands.executeCommandById('lumina:open-daily-hub');
				const dead = Date.now() + 4000;
				while (Date.now() < dead) {
					if (document.querySelector('.lumina-daily-hub')) break;
					await new Promise((r) => setTimeout(r, 80));
				}
				const hub = document.querySelector('.lumina-daily-hub');
				if (!hub) return { success: false, reason: 'DailyHubPanel did not mount' };

				await new Promise((r) => setTimeout(r, 200));
				const targetText = hub.querySelector('.lumina-daily-target-bar__path')?.textContent?.trim() || '';
				const morningBtn = hub.querySelectorAll('button.lumina-daily-card__btn')[0];
				morningBtn?.click();

				const rDead = Date.now() + 10000;
				while (Date.now() < rDead) {
					if (hub.querySelector('.lumina-daily-briefing-preview')) break;
					await new Promise((r) => setTimeout(r, 100));
				}

				const todayFile = app.vault.getAbstractFileByPath(expectedPath);
				const afterInsert = todayFile ? await app.vault.read(todayFile) : '';
				const hasCallout =
					afterInsert.includes('> [!tip]- Morning Briefing') &&
					afterInsert.includes('E2E morning briefing');

				// Undo 버튼 클릭 (파일은 삭제되지 않고 블록만 제거)
				const actionBtns = Array.from(hub.querySelectorAll('.lumina-daily-result-bar__actions button'));
				const undoBtn = actionBtns[1];
				undoBtn?.click();
				let fileStillExists = false;
				let blockRemoved = false;
				const uDead = Date.now() + 4000;
				while (Date.now() < uDead) {
					const f = app.vault.getAbstractFileByPath(expectedPath);
					fileStillExists = Boolean(f);
					const afterUndo = f ? await app.vault.read(f) : '';
					blockRemoved = fileStillExists && !afterUndo.includes('> [!tip]- Morning Briefing');
					if (blockRemoved) break;
					await new Promise((r) => setTimeout(r, 100));
				}

				return {
					success: targetText === expectedPath && hasCallout && fileStillExists && blockRemoved,
					targetText,
					expectedPath,
					hasCallout,
					fileStillExists,
					blockRemoved,
				};
			})()`);

			reporter.record(
				'Freemium Daily Note Briefing: Generate, Preview, Insert & Non-Destructive Undo',
				Boolean(res?.success),
				JSON.stringify(res),
				Date.now() - tBriefing,
			);
		} catch (err) {
			reporter.record(
				'Freemium Daily Note Briefing: Generate, Preview, Insert & Non-Destructive Undo',
				false,
				err.message,
				Date.now() - tBriefing,
			);
		}

		// 3. Daily Hub 회고 탭: Monthly/Custom 잠금 확인 → 주간 회고 생성 → 미리보기/편집 토글 → 볼트 저장
		const tRollup = Date.now();
		try {
			const res = await client.evaluate(`(async () => {
				const rollupDir = ${JSON.stringify(DAILY_E2E_ROLLUP_DIR)};
				const hub = document.querySelector('.lumina-daily-hub');
				if (!hub) return { success: false, reason: 'DailyHubPanel missing' };

				const tabs = Array.from(hub.querySelectorAll('button.lumina-daily-hub__tab'));
				tabs[1]?.click();
				await new Promise((r) => setTimeout(r, 250));

				const presets = Array.from(hub.querySelectorAll('button.lumina-daily-preset'));
				document.querySelectorAll('.lumina-pro-upgrade-modal__close-btn').forEach((b) => b.click());
				document.querySelectorAll('.notice').forEach((n) => n.remove());

				presets[1]?.click(); // Monthly (Free 잠금)
				await new Promise((r) => setTimeout(r, 150));
				const monthlyLockedOk =
					presets[0]?.classList.contains('is-active') &&
					Boolean(
						document.querySelector('.lumina-pro-upgrade-modal') ||
						document.querySelector('.notice .lumina-pro-notice-link'),
					);
				document.querySelectorAll('.lumina-pro-upgrade-modal__close-btn').forEach((b) => b.click());
				document.querySelectorAll('.notice').forEach((n) => n.remove());

				presets[2]?.click(); // Custom (Free 잠금)
				await new Promise((r) => setTimeout(r, 150));
				const customLockedOk =
					presets[0]?.classList.contains('is-active') &&
					Boolean(
						document.querySelector('.lumina-pro-upgrade-modal') ||
						document.querySelector('.notice .lumina-pro-notice-link'),
					);
				document.querySelectorAll('.lumina-pro-upgrade-modal__close-btn').forEach((b) => b.click());
				document.querySelectorAll('.notice').forEach((n) => n.remove());

				// 주간 회고 생성
				const genBtn = hub.querySelector('button.lumina-daily-generate-btn');
				genBtn?.click();
				const gDead = Date.now() + 10000;
				while (Date.now() < gDead) {
					if (hub.querySelector('.lumina-daily-preview')) break;
					await new Promise((r) => setTimeout(r, 120));
				}

				// 미리보기 ↔ 편집 토글
				const toggleBtns = Array.from(hub.querySelectorAll('.lumina-daily-view-toggle__btn'));
				toggleBtns[1]?.click();
				await new Promise((r) => setTimeout(r, 80));
				const editShown = Boolean(hub.querySelector('.lumina-daily-textarea'));
				toggleBtns[0]?.click();
				await new Promise((r) => setTimeout(r, 80));

				// 저장
				const saveBtn = hub.querySelector('.lumina-daily-preview button.mod-cta');
				saveBtn?.click();
				const sDead = Date.now() + 5000;
				let savedFiles = [];
				while (Date.now() < sDead) {
					savedFiles = app.vault.getMarkdownFiles().filter((f) => f.path.startsWith(rollupDir + '/'));
					if (savedFiles.length > 0) break;
					await new Promise((r) => setTimeout(r, 100));
				}
				const savedBody = savedFiles[0] ? await app.vault.read(savedFiles[0]) : '';
				const savedContentOk = savedBody.includes('E2E periodic rollup');

				return {
					success: monthlyLockedOk && customLockedOk && editShown && savedFiles.length > 0 && savedContentOk,
					monthlyLockedOk,
					customLockedOk,
					editShown,
					savedCount: savedFiles.length,
					savedContentOk,
				};
			})()`);

			reporter.record(
				'Freemium Daily Note Rollup: Monthly Pro Lock, Weekly Generate, Edit Toggle & Save',
				Boolean(res?.success),
				JSON.stringify(res),
				Date.now() - tRollup,
			);
		} catch (err) {
			reporter.record(
				'Freemium Daily Note Rollup: Monthly Pro Lock, Weekly Generate, Edit Toggle & Save',
				false,
				err.message,
				Date.now() - tRollup,
			);
		}

		// 4. lumina:daily-periodic-rollup 커맨드 직행 확인
		const tRollupCmd = Date.now();
		try {
			const res = await client.evaluate(`(async () => {
				app.workspace.getLeavesOfType('lumina-daily-hub').forEach((l) => l.detach());
				await new Promise((r) => setTimeout(r, 100));
				app.commands.executeCommandById('lumina:daily-periodic-rollup');
				const dead = Date.now() + 4000;
				while (Date.now() < dead) {
					const hub = document.querySelector('.lumina-daily-hub');
					const tabs = hub ? Array.from(hub.querySelectorAll('button.lumina-daily-hub__tab')) : [];
					if (tabs[1]?.classList.contains('is-active')) {
						return { success: true, activeTab: 1 };
					}
					await new Promise((r) => setTimeout(r, 80));
				}
				return { success: false, reason: 'Rollup tab did not become active' };
			})()`);

			reporter.record(
				'Freemium Daily Note Command: lumina:daily-periodic-rollup Opens Rollup Tab',
				Boolean(res?.success),
				JSON.stringify(res),
				Date.now() - tRollupCmd,
			);
		} catch (err) {
			reporter.record(
				'Freemium Daily Note Command: lumina:daily-periodic-rollup Opens Rollup Tab',
				false,
				err.message,
				Date.now() - tRollupCmd,
			);
		}

		// 5. Freemium MCP 격리 검증: 로컬 서버 정상 기동 + edit 모드에서 목록 미노출/직접 callTool 차단 + LLM 호출 0건
		const tFreeMcp = Date.now();
		try {
			mockServer.clearRequests();
			const res = await client.evaluate(`(async () => {
				const lumina = app.plugins.plugins['lumina'];
				const origExecMode = lumina.settings.chat.agentExecutionMode;
				try {
					lumina.settings.chat.agentExecutionMode = 'edit';
					const tools = lumina?.mcpManager?.getAllTools?.() ?? [];
					const names = new Set(tools.map((t) => t.name));
					const localServerHealthy = names.size > 0 && names.has('read_note');
					const briefingHidden = !names.has('run_daily_briefing');
					const rollupHidden = !names.has('run_periodic_rollup');
					const blockedBriefing = localServerHealthy
						? await lumina.mcpManager.callTool('__lumina_local__', 'run_daily_briefing', {
							mode: 'morning',
						})
						: null;
					const blockedRollup = localServerHealthy
						? await lumina.mcpManager.callTool('__lumina_local__', 'run_periodic_rollup', {
							startDate: '2026-01-01',
							endDate: '2026-01-07',
						})
						: null;
					const briefingBlocked = blockedBriefing?.isError === true;
					const rollupBlocked = blockedRollup?.isError === true;
					return {
						success: localServerHealthy && briefingHidden && rollupHidden && briefingBlocked && rollupBlocked,
						localServerHealthy,
						toolCount: names.size,
						briefingHidden,
						rollupHidden,
						briefingBlocked,
						rollupBlocked,
					};
				} finally {
					lumina.settings.chat.agentExecutionMode = origExecMode;
				}
			})()`);
			const llmCalls = mockServer.getChatRequests().length;

			reporter.record(
				'Freemium Daily Note MCP Isolation: Pro Daily Tools Hidden & Blocked',
				Boolean(res?.success) && llmCalls === 0,
				`${JSON.stringify(res)} | llmCalls=${llmCalls}`,
				Date.now() - tFreeMcp,
			);
		} catch (err) {
			reporter.record(
				'Freemium Daily Note MCP Isolation: Pro Daily Tools Hidden & Blocked',
				false,
				err.message,
				Date.now() - tFreeMcp,
			);
		}
	});
}
