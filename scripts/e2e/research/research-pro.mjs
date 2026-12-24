/**
 * Pro 티어 Deep Research 전체 워크플로 E2E 검증 모듈입니다.
 */

import { dismissObsidianNotices } from '../click-helpers.mjs';
import {
	RESEARCH_MOC_NOTE,
	RESEARCH_OUT_DIR,
	cleanupResearchArtifacts,
	ensureMainWindowContext,
	withResearchMockEnvironment,
} from './research-env.mjs';

/**
 * Pro 티어 Deep Research 전체 워크플로 E2E 검증.
 */
export async function runResearchProSuite(client, _input, reporter, mockServer) {
	await cleanupResearchArtifacts(client);
	await ensureMainWindowContext(client);

	await withResearchMockEnvironment(client, mockServer, async () => {
		// 1. Standard 멀티 라운드(갭 분석 + 추가 수집), 근거 패널/필터/인용 하이라이트, 환각 제거 배지, 재합성, 인사이트 콜아웃, MOC HITL 승인
		const tProFlow = Date.now();
		try {
			await dismissObsidianNotices(client);
			mockServer.clearRequests();

			const proRes = await client.evaluate(`(async () => {
				const lumina = app.plugins.plugins['lumina'];
				const outDir = ${JSON.stringify(RESEARCH_OUT_DIR)};
				const mocPath = ${JSON.stringify(RESEARCH_MOC_NOTE)};
				if (!app.vault.getAbstractFileByPath(outDir)) await app.vault.createFolder(outDir);
				const mocFile = await app.vault.create(mocPath, '# Research MOC\\n');

				const mgr = await lumina.ensureDeepResearchManager();
				const ctrl = mgr.getController();
				ctrl.resetSession();
				await mgr.openStudio('E2E_RESEARCH_PRO');

				const mDead = Date.now() + 4000;
				while (Date.now() < mDead) {
					if (document.querySelector('.lumina-research-panel .lumina-research-topic-input')) break;
					await new Promise((r) => setTimeout(r, 80));
				}
				const panel = document.querySelector('.lumina-research-panel');
				if (!panel) return { success: false, reason: 'DeepResearchPanel did not mount' };

				// web 범위 + standard 깊이 + comparison 템플릿(Pro 전용)
				const optionGroups = panel.querySelectorAll('.lumina-option-group');
				optionGroups[0]?.querySelectorAll('button')[2]?.click(); // web
				optionGroups[1]?.querySelectorAll('button')[1]?.click(); // standard
				const tplSel = panel.querySelectorAll('select.lumina-compact-select')[0];
				if (tplSel) {
					tplSel.value = 'comparison';
					tplSel.dispatchEvent(new Event('change', { bubbles: true }));
				}
				await new Promise((r) => setTimeout(r, 120));

				// 플랜 생성 (Pro standard: 4~5개 하위 질문 허용)
				panel.querySelector('.lumina-start-cta')?.click();
				const pDead = Date.now() + 8000;
				while (Date.now() < pDead) {
					if (panel.querySelector('.lumina-plan-pane')) break;
					await new Promise((r) => setTimeout(r, 100));
				}
				const initialPlanCards = panel.querySelectorAll('.lumina-plan-card').length;

				// 실행 → 멀티 라운드 갭 분석 → 리뷰 화면 도달
				panel.querySelector('.lumina-plan-cta-group button.mod-cta')?.click();
				const rDead = Date.now() + 18000;
				while (Date.now() < rDead) {
					if (panel.querySelector('.lumina-report-pane') && panel.querySelector('.lumina-evidence-pane')) break;
					await new Promise((r) => setTimeout(r, 120));
				}

				const evidenceCards = panel.querySelectorAll('.lumina-evidence-card').length;
				const hasWarnPill = Boolean(panel.querySelector('.lumina-warn-pill'));
				const hasInsightsBox = Boolean(panel.querySelector('.lumina-insights-box'));

				// 근거 탭 전환(web/vault/all)
				const evTabs = Array.from(panel.querySelectorAll('.lumina-evidence-tabs button'));
				evTabs[1]?.click(); // vault (0건)
				await new Promise((r) => setTimeout(r, 80));
				const vaultTabEmpty = Boolean(panel.querySelector('.lumina-evidence-empty'));
				evTabs[2]?.click(); // web
				await new Promise((r) => setTimeout(r, 80));
				const webTabCards = panel.querySelectorAll('.lumina-evidence-card').length;
				evTabs[0]?.click(); // all
				await new Promise((r) => setTimeout(r, 80));

				// 인용 [1] 클릭 → 근거 카드 하이라이트 검증
				const previewEl = panel.querySelector('.lumina-report-preview');
				const probe = document.createElement('span');
				probe.textContent = '[1]';
				previewEl?.appendChild(probe);
				probe.click();
				await new Promise((r) => setTimeout(r, 120));
				const highlightedCard = Boolean(panel.querySelector('.lumina-evidence-card.is-highlighted'));
				probe.remove();

				// Preview ↔ Edit 전환 및 수동 편집
				const modeTabs = panel.querySelectorAll('.lumina-report-mode-tabs button');
				modeTabs[1]?.click();
				await new Promise((r) => setTimeout(r, 80));
				const editor = panel.querySelector('.lumina-report-editor');
				const editOk = Boolean(editor);
				if (editor) {
					editor.value = editor.value + '\\n\\n<!-- E2E_EDITED -->';
					editor.dispatchEvent(new Event('input', { bubbles: true }));
				}
				modeTabs[0]?.click();
				await new Promise((r) => setTimeout(r, 80));

				// 근거 1건 체크 해제 후 재합성 버튼 활성화 검증
				const firstCheckbox = panel.querySelector('.lumina-evidence-card input[type="checkbox"]');
				if (firstCheckbox) firstCheckbox.click();
				await new Promise((r) => setTimeout(r, 80));
				const resynthBtn = panel.querySelector('.lumina-evidence-footer button');
				const resynthHighlighted = Boolean(resynthBtn?.classList.contains('mod-cta'));

				// 재합성 실행
				const searchCountBeforeResynth = ${JSON.stringify(mockServer.getSearchRequests().length)};
				resynthBtn?.click();
				const rsDead = Date.now() + 12000;
				while (Date.now() < rsDead) {
					if (
						panel.querySelector('.lumina-report-pane') &&
						!panel.querySelector('.lumina-evidence-footer button.mod-cta')
					) break;
					await new Promise((r) => setTimeout(r, 120));
				}

				// 저장 + MOC 역링크 타겟 지정 + HITL 승인
				const folderInput = panel.querySelector('.lumina-save-folder');
				if (folderInput) {
					folderInput.value = outDir;
					folderInput.dispatchEvent(new Event('input', { bubbles: true }));
				}
				ctrl.addMocTarget({ path: mocPath, basename: mocFile.basename, sectionHeading: '' });
				await new Promise((r) => setTimeout(r, 80));
				panel.querySelector('.lumina-save-fields button.mod-cta')?.click();

				const sDead = Date.now() + 6000;
				while (Date.now() < sDead) {
					if (panel.querySelector('.lumina-saved-row')) break;
					await new Promise((r) => setTimeout(r, 100));
				}
				const savedFiles = app.vault.getMarkdownFiles().filter((f) => f.path.startsWith(outDir + '/'));
				const savedBody = savedFiles[0] ? await app.vault.read(savedFiles[0]) : '';
				const hasConflictCallout = savedBody.includes('> [!warning] ');
				const hasGapCallout = savedBody.includes('> [!info] ');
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
				const hasCallouts = hasConflictCallout && hasGapCallout && hasReferencesHeading;

				// ChatView 열고 Apply MOC Backlinks → HITL 승인 수락
				app.commands.executeCommandById('lumina:open-chat');
				await new Promise((r) => setTimeout(r, 250));
				const applyBtn = Array.from(panel.querySelectorAll('.lumina-saved-actions button'))
					.find((b) => (b.textContent || '').includes('MOC') || (b.textContent || '').includes('역링크'));
				applyBtn?.click();

				const appDead = Date.now() + 6000;
				let approved = false;
				while (Date.now() < appDead) {
					const acceptBtn = document.querySelector('.lumina-inline-approval-card button.mod-cta');
					if (acceptBtn) {
						acceptBtn.click();
						approved = true;
					}
					const mocText = await app.vault.read(mocFile);
					if (savedFiles[0] && mocText.includes('[[' + savedFiles[0].basename + ']]')) break;
					await new Promise((r) => setTimeout(r, 120));
				}
				const mocAfter = await app.vault.read(mocFile);
				const mocLinked = savedFiles[0] ? mocAfter.includes('[[' + savedFiles[0].basename + ']]') : false;

				// Ask in Chat 후 채팅 리프 존재 확인
				panel.querySelector('.lumina-saved-actions button.mod-cta')?.click();
				await new Promise((r) => setTimeout(r, 250));
				const chatOpened = app.workspace.getLeavesOfType('lumina-chat').length > 0;

				return {
					success:
						initialPlanCards >= 4 &&
						evidenceCards >= 2 &&
						hasWarnPill &&
						hasInsightsBox &&
						vaultTabEmpty &&
						webTabCards === evidenceCards &&
						highlightedCard &&
						editOk &&
						resynthHighlighted &&
						hasCallouts &&
						approved &&
						mocLinked &&
						chatOpened,
					initialPlanCards,
					evidenceCards,
					hasWarnPill,
					hasInsightsBox,
					vaultTabEmpty,
					webTabCards,
					highlightedCard,
					editOk,
					resynthHighlighted,
					hasCallouts,
					approved,
					mocLinked,
					chatOpened,
					searchCountBeforeResynth,
				};
			})()`);

			const searchReqs = mockServer.getSearchRequests();
			const hasGapFollowUp = searchReqs.some((r) => (r.query || '').includes('E2E_GAP_FOLLOWUP'));

			reporter.record(
				'Pro Deep Research: Multi-Round Gap Analysis, Evidence Highlight, Resynth, Insights & MOC HITL',
				Boolean(proRes?.success) && hasGapFollowUp,
				`${JSON.stringify(proRes)} | searchCalls=${searchReqs.length}, hasGapFollowUp=${hasGapFollowUp}`,
				Date.now() - tProFlow,
			);
		} catch (err) {
			reporter.record(
				'Pro Deep Research: Multi-Round Gap Analysis, Evidence Highlight, Resynth, Insights & MOC HITL',
				false,
				err.message,
				Date.now() - tProFlow,
			);
		}

		// 2. Abort(실행 중 취소) + 최근 세션 복원(researchSessionPersistence) 검증
		const tAbortRestore = Date.now();
		try {
			const abortRestoreRes = await client.evaluate(`(async () => {
				const lumina = app.plugins.plugins['lumina'];
				const mgr = await lumina.ensureDeepResearchManager();
				const ctrl = mgr.getController();

				// A) 최근 세션 칩 복원 검증 (앞 단계에서 영속화된 E2E_RESEARCH_PRO 세션)
				ctrl.resetSession();
				await ctrl.refreshRecentSessions();
				await mgr.openStudio();
				await new Promise((r) => setTimeout(r, 200));
				const panel = document.querySelector('.lumina-research-panel');
				if (!panel) return { success: false, reason: 'Panel missing' };

				const chipBtn = panel.querySelector('.lumina-recent-chip-btn');
				const hasRecentChip = Boolean(chipBtn);
				chipBtn?.click();
				const rdDead = Date.now() + 3000;
				while (Date.now() < rdDead) {
					if (panel.querySelector('.lumina-report-pane')) break;
					await new Promise((r) => setTimeout(r, 100));
				}
				const sessionRestored = Boolean(panel.querySelector('.lumina-report-pane'));

				// B) mock-slow 모델로 실행 시작 후 취소(Abort) 검증
				const origModel = lumina.settings.deepResearch?.llmModelId;
				lumina.settings.deepResearch = { ...(lumina.settings.deepResearch || {}), llmModelId: 'mock-slow' };
				await lumina.saveSettings();

				ctrl.resetSession();
				await mgr.openStudio('E2E_RESEARCH_ABORT');
				await new Promise((r) => setTimeout(r, 150));
				panel.querySelector('.lumina-option-group')?.querySelectorAll('button')[2]?.click(); // web
				await new Promise((r) => setTimeout(r, 80));
				panel.querySelector('.lumina-start-cta')?.click();

				const pDead = Date.now() + 8000;
				while (Date.now() < pDead) {
					if (panel.querySelector('.lumina-plan-pane')) break;
					await new Promise((r) => setTimeout(r, 100));
				}
				panel.querySelector('.lumina-plan-cta-group button.mod-cta')?.click();

				const prDead = Date.now() + 5000;
				while (Date.now() < prDead) {
					if (panel.querySelector('.lumina-progress-pane')) break;
					await new Promise((r) => setTimeout(r, 60));
				}
				const progressShown = Boolean(panel.querySelector('.lumina-progress-pane'));
				const actionBtns = Array.from(panel.querySelectorAll('.lumina-progress-actions button'));
				actionBtns[actionBtns.length - 1]?.click(); // Cancel

				const abDead = Date.now() + 4000;
				while (Date.now() < abDead) {
					if (panel.querySelector('.lumina-plan-pane')) break;
					await new Promise((r) => setTimeout(r, 80));
				}
				const abortedBackToPlan = Boolean(panel.querySelector('.lumina-plan-pane'));

				lumina.settings.deepResearch = { ...(lumina.settings.deepResearch || {}), llmModelId: origModel || 'mock-model-a' };
				await lumina.saveSettings();

				return {
					success: hasRecentChip && sessionRestored && progressShown && abortedBackToPlan,
					hasRecentChip,
					sessionRestored,
					progressShown,
					abortedBackToPlan,
				};
			})()`);

			reporter.record(
				'Pro Deep Research: Recent Session Restore & Active Run Abort',
				Boolean(abortRestoreRes?.success),
				JSON.stringify(abortRestoreRes),
				Date.now() - tAbortRestore,
			);
		} catch (err) {
			reporter.record(
				'Pro Deep Research: Recent Session Restore & Active Run Abort',
				false,
				err.message,
				Date.now() - tAbortRestore,
			);
		}

		// 3. Pro Deep Research MCP 도구 6종 E2E 검증 (읽기/쓰기 모드 가드, 0-LLM 수집, 결정론적 검증·저장, 세션 병합 조회, 헤드리스 전체 실행)
		const tProMcp = Date.now();
		try {
			const mcpRes = await client.evaluate(`(async () => {
				const lumina = app.plugins.plugins['lumina'];
				const outDir = ${JSON.stringify(RESEARCH_OUT_DIR)};
				const expectedTools = [
					'collect_research_evidence',
					'finalize_research_report',
					'run_deep_research',
					'list_research_sessions',
					'get_research_session',
					'plan_deep_research',
				];
				const allTools = lumina?.mcpManager?.getAllTools?.() ?? [];
				const toolMap = new Map(allTools.map((t) => [t.name, t]));
				const missingTools = expectedTools.filter((name) => !toolMap.has(name));
				if (missingTools.length > 0) {
					return { success: false, reason: 'Missing Pro Deep Research MCP tools', missingTools };
				}

				const parseToolJson = (res) => {
					const text = res?.content?.[0]?.text || '';
					try { return JSON.parse(text); } catch { return null; }
				};
				const callLocal = (name, args) => {
					const def = toolMap.get(name);
					return lumina.mcpManager.callTool(def._serverId, name, args);
				};

				// A) Read 모드에서 쓰기 툴 2종 차단, 읽기 툴 4종 허용 확인
				lumina.settings.chat.agentExecutionMode = 'read';
				const readBlockedRun = await callLocal('run_deep_research', { topic: 'Blocked' });
				const readBlockedFinalize = await callLocal('finalize_research_report', { sessionId: 'x', draftMarkdown: 'x' });
				const readModeBlockedOk = Boolean(readBlockedRun?.isError) && Boolean(readBlockedFinalize?.isError);

				// B) plan_deep_research (openView: false → 헤드리스 플랜 생성)
				const planRaw = await callLocal('plan_deep_research', {
					topic: 'E2E_MCP_PLAN_TOPIC',
					scope: 'web',
					depth: 'quick',
					openView: false,
				});
				const planJson = parseToolJson(planRaw);
				const planOk = !planRaw?.isError && Boolean(planJson?.plan?.subQuestions?.length >= 1) && planJson?.openedView === false;

				// C) collect_research_evidence (수동 subQuestions → 0-LLM 웹 근거 수집 및 MCP 세션 발급)
				const collectRaw = await callLocal('collect_research_evidence', {
					topic: 'E2E_MCP_COLLECT_TOPIC',
					scope: 'web',
					subQuestions: ['E2E MCP Evidence Query'],
					rounds: 1,
					gapAnalysis: false,
					includeContent: 'snippet',
				});
				const collectJson = parseToolJson(collectRaw);
				const sessionId = collectJson?.sessionId || '';
				const collectOk =
					!collectRaw?.isError &&
					Boolean(sessionId) &&
					collectJson?.usedPlannerLlm === false &&
					(collectJson?.evidenceCount ?? 0) >= 1 &&
					Array.isArray(collectJson?.evidence) &&
					collectJson.evidence.some((e) => e.sourceType === 'web' && e.untrusted === true);

				// D) list_research_sessions & get_research_session (UI + MCP 병합 조회)
				const listRaw = await callLocal('list_research_sessions', { origin: 'all', limit: 20 });
				const listJson = parseToolJson(listRaw);
				const listSessions = Array.isArray(listJson?.sessions) ? listJson.sessions : [];
				const listOk =
					!listRaw?.isError &&
					listSessions.some((s) => s.id === sessionId && s.origin === 'mcp') &&
					listSessions.some((s) => s.origin === 'ui');

				const getRaw = await callLocal('get_research_session', {
					sessionId,
					includeContent: 'snippet',
				});
				const getJson = parseToolJson(getRaw);
				const getOk =
					!getRaw?.isError &&
					getJson?.id === sessionId &&
					getJson?.origin === 'mcp' &&
					Array.isArray(getJson?.evidence) &&
					getJson.evidence.length >= 1;

				// E) Edit 모드 전환 후 finalize_research_report & run_deep_research 검증
				lumina.settings.chat.agentExecutionMode = 'edit';
				const finalizeRaw = await callLocal('finalize_research_report', {
					sessionId,
					draftMarkdown: '# E2E MCP Final Report\\n\\nVerified claim [E1] and hallucinated [E99].',
					targetFolder: outDir,
					dryRun: false,
				});
				const finalizeJson = parseToolJson(finalizeRaw);
				const createdFile = finalizeJson?.createdPath
					? app.vault.getAbstractFileByPath(finalizeJson.createdPath)
					: null;
				const finalizeOk =
					!finalizeRaw?.isError &&
					Boolean(createdFile) &&
					Array.isArray(finalizeJson?.usedEvidenceIds) &&
					finalizeJson.usedEvidenceIds.includes('E1') &&
					Array.isArray(finalizeJson?.strippedHallucinatedIds) &&
					finalizeJson.strippedHallucinatedIds.includes('E99');

				const runRaw = await callLocal('run_deep_research', {
					topic: 'E2E_MCP_RUN_TOPIC',
					scope: 'web',
					depth: 'quick',
					targetFolder: outDir,
					dryRun: true,
				});
				const runJson = parseToolJson(runRaw);
				const runOk =
					!runRaw?.isError &&
					runJson?.dryRun === true &&
					Boolean(runJson?.sessionId) &&
					typeof runJson?.content === 'string' &&
					runJson.content.length > 0;

				return {
					success: readModeBlockedOk && planOk && collectOk && listOk && getOk && finalizeOk && runOk,
					readModeBlockedOk,
					planOk,
					collectOk,
					listOk,
					getOk,
					finalizeOk,
					runOk,
					sessionId,
					createdPath: finalizeJson?.createdPath || '',
				};
			})()`);

			reporter.record(
				'Pro Deep Research MCP Tools: All 6 Tools (Read Guard, Plan, Collect, Sessions, Finalize & Run)',
				Boolean(mcpRes?.success),
				JSON.stringify(mcpRes),
				Date.now() - tProMcp,
			);
		} catch (err) {
			reporter.record(
				'Pro Deep Research MCP Tools: All 6 Tools (Read Guard, Plan, Collect, Sessions, Finalize & Run)',
				false,
				err.message,
				Date.now() - tProMcp,
			);
		}
	});
}
