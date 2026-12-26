/**
 * Freemium(무료 티어) Deep Research 잠금 및 무료 Happy Path E2E 검증 모듈입니다.
 */

import { dismissObsidianNotices } from '../click-helpers.mjs';
import {
	RESEARCH_OUT_DIR,
	cleanupResearchArtifacts,
	ensureMainWindowContext,
	withResearchMockEnvironment,
} from './research-env.mjs';

/**
 * Freemium(무료 티어) Deep Research 잠금 및 무료 Happy Path E2E 검증.
 */
export async function runResearchFreemiumSuite(client, _input, reporter, mockServer) {
	await cleanupResearchArtifacts(client);
	await ensureMainWindowContext(client);

	await withResearchMockEnvironment(client, mockServer, async () => {
		// 1. ResearchSettingsSection: 리본 토글 및 깊이/템플릿 잠금 롤백
		const tSettings = Date.now();
		try {
			const settingsRes = await client.evaluate(`(async () => {
				const lumina = app.plugins.plugins['lumina'];
				try {
					app.setting.open();
					app.setting.openTabById('lumina');
					const deadline = Date.now() + 3000;
					while (Date.now() < deadline) {
						if (document.querySelector('.lumina-settings__nav-btn')) break;
						await new Promise((r) => setTimeout(r, 100));
					}
					const container = app.setting.activeTab?.containerEl;
					const doc = container?.ownerDocument || document;
					const navBtns = Array.from(container?.querySelectorAll('.lumina-settings__nav-btn') || []);
					// 1) Misc 탭(마지막 탭) 리본 칩에서 Deep Research 리본 토글 검증
					navBtns[navBtns.length - 1]?.click();
					await new Promise((r) => setTimeout(r, 250));

					const researchChip = container?.querySelector('button.lumina-ribbon-chip[data-ribbon-chip="research"]');
					let ribbonToggleOk = false;
					if (researchChip) {
						const before = Boolean(lumina.deepResearchRibbonEl);
						researchChip.click();
						await new Promise((r) => setTimeout(r, 150));
						const after = Boolean(lumina.deepResearchRibbonEl);
						researchChip.click();
						await new Promise((r) => setTimeout(r, 150));
						ribbonToggleOk = after === !before && Boolean(lumina.deepResearchRibbonEl) === before;
					}

					// 2) Workflows 탭(index 4) Deep Research 아코디언에서 깊이/템플릿 잠금 롤백 검증
					navBtns[4]?.click();
					await new Promise((r) => setTimeout(r, 250));

					const card = container?.querySelector('details.lumina-research-accordion');
					if (!card) {
						return { success: false, reason: 'ResearchSettingsSection accordion not found', ribbonToggleOk };
					}
					if (!card.hasAttribute('open')) {
						card.querySelector('summary')?.click();
						await new Promise((r) => setTimeout(r, 150));
					}

					// Pro 깊이(standard/deep) 잠금 롤백 검증
					const selects = Array.from(card.querySelectorAll('select'));
					const depthSel = selects.find((s) => Array.from(s.options).some((o) => o.value === 'deep')) || null;
					const tplSel = selects.find((s) => Array.from(s.options).some((o) => o.value === 'comparison')) || null;

					doc.querySelectorAll('.notice').forEach((n) => n.remove());
					let depthLockedOk = false;
					if (depthSel) {
						depthSel.value = 'deep';
						depthSel.dispatchEvent(new Event('change', { bubbles: true }));
						await new Promise((r) => setTimeout(r, 180));
						depthLockedOk =
							depthSel.value === 'quick' &&
							Boolean(
								doc.querySelector('.notice .lumina-pro-notice-link') ||
								doc.querySelector('.lumina-pro-upgrade-modal') ||
								document.querySelector('.notice .lumina-pro-notice-link') ||
								document.querySelector('.lumina-pro-upgrade-modal'),
							);
					}

					doc.querySelectorAll('.lumina-pro-upgrade-modal__close-btn').forEach((b) => b.click());
					document.querySelectorAll('.lumina-pro-upgrade-modal__close-btn').forEach((b) => b.click());
					doc.querySelectorAll('.notice').forEach((n) => n.remove());
					document.querySelectorAll('.notice').forEach((n) => n.remove());

					let tplLockedOk = false;
					if (tplSel) {
						tplSel.value = 'comparison';
						tplSel.dispatchEvent(new Event('change', { bubbles: true }));
						await new Promise((r) => setTimeout(r, 180));
						tplLockedOk =
							tplSel.value === 'briefing' &&
							Boolean(
								doc.querySelector('.notice .lumina-pro-notice-link') ||
								doc.querySelector('.lumina-pro-upgrade-modal') ||
								document.querySelector('.notice .lumina-pro-notice-link') ||
								document.querySelector('.lumina-pro-upgrade-modal'),
							);
					}

					doc.querySelectorAll('.lumina-pro-upgrade-modal__close-btn').forEach((b) => b.click());
					document.querySelectorAll('.lumina-pro-upgrade-modal__close-btn').forEach((b) => b.click());
					doc.querySelectorAll('.notice').forEach((n) => n.remove());
					document.querySelectorAll('.notice').forEach((n) => n.remove());

					return {
						success: ribbonToggleOk && depthLockedOk && tplLockedOk,
						ribbonToggleOk,
						depthLockedOk,
						tplLockedOk,
					};
				} finally {
					app.setting.close();
				}
			})()`);

			reporter.record(
				'Freemium Deep Research Settings: Ribbon Toggle & Depth/Template Lock Rollback',
				Boolean(settingsRes?.success),
				JSON.stringify(settingsRes),
				Date.now() - tSettings,
			);
		} catch (err) {
			reporter.record(
				'Freemium Deep Research Settings: Ribbon Toggle & Depth/Template Lock Rollback',
				false,
				err.message,
				Date.now() - tSettings,
			);
		}

		// 2. 웹 미설정 가드 + 채팅 도구 메뉴/openStudio 프리필 + 무료 Happy Path(플랜→질문 초과 차단→수집→보고서→저장→MOC 차단→Undo)
		const tHappy = Date.now();
		try {
			await dismissObsidianNotices(client);
			mockServer.clearRequests();

			const happyRes = await client.evaluate(`(async () => {
				const lumina = app.plugins.plugins['lumina'];
				const outDir = ${JSON.stringify(RESEARCH_OUT_DIR)};
				if (!app.vault.getAbstractFileByPath(outDir)) await app.vault.createFolder(outDir);

				// A) 웹 검색 미설정 가드 검증
				const origWeb = JSON.parse(JSON.stringify(lumina.settings.webSearch));
				lumina.settings.webSearch = { ...origWeb, enabled: false };
				await lumina.saveSettings();

				const mgr = await lumina.ensureDeepResearchManager();
				mgr.getController().resetSession();
				await mgr.openStudio('E2E_RESEARCH_FREE');

				const mDead = Date.now() + 4000;
				while (Date.now() < mDead) {
					if (document.querySelector('.lumina-research-panel .lumina-research-topic-input')) break;
					await new Promise((r) => setTimeout(r, 80));
				}
				const panel = document.querySelector('.lumina-research-panel');
				if (!panel) return { success: false, reason: 'DeepResearchPanel did not mount' };

				const prefillOk = (panel.querySelector('.lumina-research-topic-input')?.value || '') === 'E2E_RESEARCH_FREE';
				const scopeBtns = Array.from(panel.querySelectorAll('.lumina-option-group')[0]?.querySelectorAll('button') || []);
				scopeBtns[2]?.click(); // web
				await new Promise((r) => setTimeout(r, 120));
				const webBlockedShown = Boolean(panel.querySelector('.lumina-web-status-bar.is-blocked'));
				const ctaDisabledOnBlocked = Boolean(panel.querySelector('.lumina-start-cta')?.disabled);

				// "볼트로 전환" 버튼 동작 확인
				panel.querySelector('.lumina-web-status-actions button.lumina-pill-btn')?.click();
				await new Promise((r) => setTimeout(r, 100));
				const switchedBackToVault = Boolean(scopeBtns[0]?.classList.contains('is-active'));

				// 웹 검색 재활성화 & web 범위 선택
				lumina.settings.webSearch = origWeb;
				await lumina.saveSettings();
				scopeBtns[2]?.click();
				await new Promise((r) => setTimeout(r, 120));

				// B) 무료 Happy Path: 플랜 생성 → 하위 질문 3개 확인 → 4번째 추가 잠금 차단
				panel.querySelector('.lumina-start-cta')?.click();
				const pDead = Date.now() + 8000;
				while (Date.now() < pDead) {
					if (panel.querySelector('.lumina-plan-pane')) break;
					await new Promise((r) => setTimeout(r, 100));
				}
				const planCards = panel.querySelectorAll('.lumina-plan-card').length;
				document.querySelectorAll('.lumina-pro-upgrade-modal__close-btn').forEach((b) => b.click());
				document.querySelectorAll('.notice').forEach((n) => n.remove());
				panel.querySelector('.lumina-plan-footer button.lumina-pill-btn')?.click();
				await new Promise((r) => setTimeout(r, 180));
				const planCardsAfterBlockedAdd = panel.querySelectorAll('.lumina-plan-card').length;
				const subQLocked =
					planCardsAfterBlockedAdd === 3 &&
					Boolean(
						document.querySelector('.lumina-pro-upgrade-modal') ||
						document.querySelector('.notice .lumina-pro-notice-link'),
					);
				document.querySelectorAll('.lumina-pro-upgrade-modal__close-btn').forEach((b) => b.click());
				document.querySelectorAll('.notice').forEach((n) => n.remove());

				// C) 실행 → 리뷰 도달
				panel.querySelector('.lumina-plan-cta-group button.mod-cta')?.click();
				const rDead = Date.now() + 12000;
				while (Date.now() < rDead) {
					if (panel.querySelector('.lumina-report-pane') && panel.querySelector('.lumina-save-bar')) break;
					await new Promise((r) => setTimeout(r, 120));
				}
				const reportMounted = Boolean(panel.querySelector('.lumina-report-preview'));
				const reportText = panel.querySelector('.lumina-report-preview')?.textContent || '';
				const hasWebCitation = reportText.includes('[1]');

				// D) 저장 및 YAML frontmatter 확인 (defaultFolder와 다른 하위 폴더 입력으로 실제 반영 검증)
				const targetSubDir = outDir + '/free-sub';
				const folderInput =
					panel.querySelector('#lumina-research-save-folder') ||
					panel.querySelector('.lumina-save-folder input');
				if (folderInput) {
					folderInput.value = targetSubDir;
					folderInput.dispatchEvent(new Event('input', { bubbles: true }));
				}
				await new Promise((r) => setTimeout(r, 80));
				panel.querySelector('.lumina-save-fields button.mod-cta')?.click();

				const sDead = Date.now() + 6000;
				while (Date.now() < sDead) {
					if (panel.querySelector('.lumina-saved-row')) break;
					await new Promise((r) => setTimeout(r, 100));
				}
				const savedFiles = app.vault.getMarkdownFiles().filter((f) => f.path.startsWith(targetSubDir + '/'));
				const savedBody = savedFiles[0] ? await app.vault.read(savedFiles[0]) : '';
				const hasReferencesHeading = [
					'## References',
					'## 참고 자료',
					'## 参考文献',
					'## 参考资料',
					'## 參考資料',
					'## Referencias',
					'## Referências',
					'## Quellen',
					'## Références',
					'## Источники',
					'## Riferimenti',
				].some((h) => savedBody.includes(h));
				const savedOk =
					savedFiles.length === 1 &&
					savedBody.includes('research_depth: quick') &&
					savedBody.includes('- deep-research') &&
					hasReferencesHeading;

				// E) MOC 역링크 Free 잠금 확인
				document.querySelectorAll('.lumina-pro-upgrade-modal__close-btn').forEach((b) => b.click());
				document.querySelectorAll('.notice').forEach((n) => n.remove());
				panel.querySelector('.lumina-save-fields button.lumina-pill-btn')?.click();
				await new Promise((r) => setTimeout(r, 180));
				const mocLocked = Boolean(
					document.querySelector('.lumina-pro-upgrade-modal') ||
					document.querySelector('.notice .lumina-pro-notice-link'),
				);
				document.querySelectorAll('.lumina-pro-upgrade-modal__close-btn').forEach((b) => b.click());
				document.querySelectorAll('.notice').forEach((n) => n.remove());

				// F) Undo 삭제 확인 (2단계 확인: 1차 클릭 is-confirming → 2차 클릭 삭제 실행)
				const undoBtn = panel.querySelector('.lumina-saved-actions .lumina-save-undo-btn');
				undoBtn?.click();
				await new Promise((r) => setTimeout(r, 80));
				const undoConfirmingOk = Boolean(undoBtn?.classList.contains('is-confirming'));
				const stillPresentAfterFirstClick =
					app.vault.getMarkdownFiles().filter((f) => f.path.startsWith(targetSubDir + '/')).length === 1;
				undoBtn?.click();
				const uDead = Date.now() + 4000;
				while (Date.now() < uDead) {
					if (!panel.querySelector('.lumina-saved-row')) break;
					await new Promise((r) => setTimeout(r, 100));
				}
				const remainingFiles = app.vault.getMarkdownFiles().filter((f) => f.path.startsWith(targetSubDir + '/'));
				const undoOk = undoConfirmingOk && stillPresentAfterFirstClick && remainingFiles.length === 0;

				return {
					success:
						prefillOk &&
						webBlockedShown &&
						ctaDisabledOnBlocked &&
						switchedBackToVault &&
						planCards === 3 &&
						subQLocked &&
						reportMounted &&
						hasWebCitation &&
						savedOk &&
						mocLocked &&
						undoOk,
					prefillOk,
					webBlockedShown,
					ctaDisabledOnBlocked,
					switchedBackToVault,
					planCards,
					subQLocked,
					reportMounted,
					hasWebCitation,
					savedOk,
					mocLocked,
					undoOk,
				};
			})()`);

			reporter.record(
				'Freemium Deep Research Happy Path: Web Guard, Plan Limit, Quick Run, Save, MOC Lock & Undo',
				Boolean(happyRes?.success),
				JSON.stringify(happyRes),
				Date.now() - tHappy,
			);
		} catch (err) {
			reporter.record(
				'Freemium Deep Research Happy Path: Web Guard, Plan Limit, Quick Run, Save, MOC Lock & Undo',
				false,
				err.message,
				Date.now() - tHappy,
			);
		}

		// 3. Freemium MCP 도구(Deep Research Pro 6종) 미노출 및 직접 호출 차단 격리 검증
		const tFreeMcp = Date.now();
		try {
			const freeMcpRes = await client.evaluate(`(async () => {
				const lumina = app.plugins.plugins['lumina'];
				const origExecMode = lumina.settings.chat.agentExecutionMode;
				try {
					lumina.settings.chat.agentExecutionMode = 'edit';
					const tools = lumina?.mcpManager?.getAllTools?.() ?? [];
					const names = new Set(tools.map((t) => t.name));
					const localServerHealthy = names.size > 0 && names.has('read_note');
					const researchTools = [
						'collect_research_evidence',
						'finalize_research_report',
						'run_deep_research',
						'list_research_sessions',
						'get_research_session',
						'plan_deep_research',
					];
					const exposed = researchTools.filter((name) => names.has(name));
					const directRunBlocked = localServerHealthy
						? Boolean((await lumina.mcpManager.callTool('__lumina_local__', 'run_deep_research', { topic: 'Blocked' }))?.isError)
						: false;
					return {
						success: localServerHealthy && exposed.length === 0 && directRunBlocked,
						localServerHealthy,
						toolCount: names.size,
						exposed,
						directRunBlocked,
					};
				} finally {
					lumina.settings.chat.agentExecutionMode = origExecMode;
				}
			})()`);

			reporter.record(
				'Freemium Deep Research MCP Isolation: Pro Research Tools Hidden',
				Boolean(freeMcpRes?.success),
				JSON.stringify(freeMcpRes),
				Date.now() - tFreeMcp,
			);
		} catch (err) {
			reporter.record(
				'Freemium Deep Research MCP Isolation: Pro Research Tools Hidden',
				false,
				err.message,
				Date.now() - tFreeMcp,
			);
		}
	});
}
