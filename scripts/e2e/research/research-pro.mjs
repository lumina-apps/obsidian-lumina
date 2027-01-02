/**
 * Pro 티어 Deep Research 전체 워크플로 E2E 검증 모듈입니다.
 */

import { dismissObsidianNotices, physicalClick } from '../click-helpers.mjs';
import {
	RESEARCH_CUSTOM_TPL_DIR,
	RESEARCH_FIXTURE_DIR,
	RESEARCH_MCP_SESSIONS_FILE,
	RESEARCH_MOC_NOTE,
	RESEARCH_OUT_DIR,
	RESEARCH_SESSIONS_FILE,
	cleanupResearchArtifacts,
	ensureMainWindowContext,
	withResearchMockEnvironment,
} from './research-env.mjs';

/**
 * Pro 티어 Deep Research 전체 워크플로 E2E 검증.
 */
export async function runResearchProSuite(client, input, reporter, mockServer) {
	reporter.startSuite('Deep Research (Pro)');
	await cleanupResearchArtifacts(client);
	await ensureMainWindowContext(client);

	await withResearchMockEnvironment(client, mockServer, async () => {
		// 1. Standard 멀티 라운드(갭 분석 + 추가 수집), 근거 패널/필터/인용 하이라이트, 환각 제거 배지, 재합성, 인사이트 콜아웃, MOC HITL 승인
		const tProFlow = Date.now();
		try {
			await dismissObsidianNotices(client);
			mockServer.clearRequests();

			const proSetup = await client.evaluate(`(async () => {
				const lumina = app.plugins.plugins['lumina'];
				const outDir = ${JSON.stringify(RESEARCH_OUT_DIR)};
				const mocPath = ${JSON.stringify(RESEARCH_MOC_NOTE)};
				if (!app.vault.getAbstractFileByPath(outDir)) await app.vault.createFolder(outDir);
				await app.vault.create(mocPath, '# Research MOC\\n');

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
				if (!panel) return { ok: false, reason: 'DeepResearchPanel did not mount' };

				// web 범위 + standard 깊이 + comparison 템플릿(Pro 전용)
				const optionGroups = panel.querySelectorAll('.lumina-option-group');
				optionGroups[0]?.querySelectorAll('button')[2]?.click(); // web
				optionGroups[1]?.querySelectorAll('button')[1]?.click(); // standard
				await new Promise((r) => setTimeout(r, 80));
				const tplSel = panel.querySelector('select.lumina-template-select');
				if (tplSel) {
					tplSel.value = 'comparison';
					tplSel.dispatchEvent(new Event('change', { bubbles: true }));
				}
				await new Promise((r) => setTimeout(r, 120));
				return { ok: true };
			})()`);

			let proPart1 = proSetup;
			if (proSetup?.ok) {
				// 플랜 생성 CTA 물리 클릭
				await physicalClick(client, input, '.lumina-research-panel .lumina-start-cta');
				const initialPlanCards = await client.evaluate(`(async () => {
					const panel = document.querySelector('.lumina-research-panel');
					const pDead = Date.now() + 8000;
					while (Date.now() < pDead) {
						if (panel?.querySelector('.lumina-plan-pane')) break;
						await new Promise((r) => setTimeout(r, 100));
					}
					return panel?.querySelectorAll('.lumina-plan-card').length || 0;
				})()`);

				// Plan 실행 CTA 물리 클릭 → 멀티 라운드 갭 분석 → 리뷰 화면 도달
				await physicalClick(client, input, '.lumina-research-panel .lumina-plan-cta-group button.mod-cta');
				const afterPlanRun = await client.evaluate(`(async () => {
					const panel = document.querySelector('.lumina-research-panel');
					const rDead = Date.now() + 18000;
					while (Date.now() < rDead) {
						if (panel?.querySelector('.lumina-report-pane') && panel?.querySelector('.lumina-evidence-pane')) break;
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

					// 실제 MarkdownRenderer가 렌더 후 변환한 [1] 웹 인용 버튼 클릭 → 근거 카드 하이라이트 검증
					const citeDead = Date.now() + 2000;
					let citeBtn = null;
					while (Date.now() < citeDead) {
						citeBtn = panel.querySelector('.lumina-report-preview .lumina-web-citation-ref[data-web-citation-num="1"]');
						if (citeBtn) break;
						await new Promise((r) => setTimeout(r, 60));
					}
					citeBtn?.click();
					await new Promise((r) => setTimeout(r, 120));
					const highlightedCard = Boolean(citeBtn) && Boolean(panel.querySelector('.lumina-evidence-card.is-highlighted'));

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

					return {
						evidenceCards,
						hasWarnPill,
						hasInsightsBox,
						vaultTabEmpty,
						webTabCards,
						highlightedCard,
						editOk,
						resynthHighlighted,
					};
				})()`);
				proPart1 = { ok: true, initialPlanCards, ...afterPlanRun };
			}

			if (!proPart1?.ok) {
				reporter.record(
					'Pro Deep Research: Multi-Round Gap Analysis, Evidence Highlight, Resynth, Insights & MOC HITL',
					false,
					JSON.stringify(proPart1),
					Date.now() - tProFlow,
				);
			} else {
			// 재합성 직전 검색·LLM 호출 수를 Node 측에서 정확히 기록
			const searchCountBeforeResynth = mockServer.getSearchRequests().length;
			const chatCountBeforeResynth = mockServer.getChatRequests().length;
			const searchReqsBefore = mockServer.getSearchRequests();
			const hasGapFollowUp = searchReqsBefore.some((r) => (r.query || '').includes('E2E_GAP_FOLLOWUP'));

			const proPart2Pre = await client.evaluate(`(async () => {
				const lumina = app.plugins.plugins['lumina'];
				const outDir = ${JSON.stringify(RESEARCH_OUT_DIR)};
				const targetSubDir = outDir + '/pro-sub';
				const mocPath = ${JSON.stringify(RESEARCH_MOC_NOTE)};
				const mocFile = app.vault.getAbstractFileByPath(mocPath);
				const panel = document.querySelector('.lumina-research-panel');
				if (!panel || !mocFile) return { success: false, reason: 'Panel or MOC file missing before resynth' };
				const ctrl = lumina.deepResearchManager.getController();

				// 재합성 실행 (수동 편집 직후 2단계 덮어쓰기 확인을 거쳐 기존 근거로만 재합성)
				const prevReportPane = panel.querySelector('.lumina-report-pane');
				const resynthBtn = panel.querySelector('.lumina-evidence-footer button');
				resynthBtn?.click();
				const confirmDead = Date.now() + 1000;
				while (Date.now() < confirmDead) {
					if (resynthBtn?.classList.contains('is-confirming')) break;
					await new Promise((r) => setTimeout(r, 30));
				}
				let resynthClicked = false;
				if (resynthBtn?.classList.contains('is-confirming')) {
					resynthBtn.click();
					resynthClicked = true;
				}
				let resynthCompleted = false;
				const rsDead = Date.now() + 12000;
				while (Date.now() < rsDead) {
					const currReportPane = panel.querySelector('.lumina-report-pane');
					const currResynthBtn = panel.querySelector('.lumina-evidence-footer button');
					const saveCta = panel.querySelector('.lumina-save-fields button.mod-cta');
					if (
						currReportPane &&
						currReportPane !== prevReportPane &&
						saveCta &&
						currResynthBtn &&
						!currResynthBtn.classList.contains('mod-cta') &&
						!currResynthBtn.classList.contains('is-confirming')
					) {
						resynthCompleted = true;
						break;
					}
					await new Promise((r) => setTimeout(r, 120));
				}

				// 저장 + 하위 폴더 실제 입력 반영 + MOC 역링크 타겟 지정 + HITL 승인
				const folderInput =
					panel.querySelector('#lumina-research-save-folder') ||
					panel.querySelector('.lumina-save-folder input');
				if (folderInput) {
					folderInput.value = targetSubDir;
					folderInput.dispatchEvent(new Event('input', { bubbles: true }));
				}
				ctrl.addMocTarget({ path: mocPath, basename: mocFile.basename, sectionHeading: '' });
				await new Promise((r) => setTimeout(r, 80));
				return { readyToSave: true, resynthClicked, resynthCompleted };
			})()`);
			if (proPart2Pre?.readyToSave) {
				await physicalClick(client, input, '.lumina-research-panel .lumina-save-fields button.mod-cta');
			}
			const proPart2 = await client.evaluate(`(async () => {
				const outDir = ${JSON.stringify(RESEARCH_OUT_DIR)};
				const targetSubDir = outDir + '/pro-sub';
				const mocPath = ${JSON.stringify(RESEARCH_MOC_NOTE)};
				const mocFile = app.vault.getAbstractFileByPath(mocPath);
				const panel = document.querySelector('.lumina-research-panel');
				if (!panel || !mocFile) return { success: false, reason: 'Panel or MOC file missing after save' };
				const resynthClicked = ${JSON.stringify(Boolean(proPart2Pre?.resynthClicked))};
				const resynthCompleted = ${JSON.stringify(Boolean(proPart2Pre?.resynthCompleted))};

				const sDead = Date.now() + 6000;
				while (Date.now() < sDead) {
					if (panel.querySelector('.lumina-saved-row')) break;
					await new Promise((r) => setTimeout(r, 100));
				}
				const savedFiles = app.vault.getMarkdownFiles().filter((f) => f.path.startsWith(targetSubDir + '/'));
				const savedBody = savedFiles[0] ? await app.vault.read(savedFiles[0]) : '';
				const hallucinationStripped = savedFiles.length === 1 && !savedBody.includes('[E999]');
				const editOverwritten = savedFiles.length === 1 && !savedBody.includes('<!-- E2E_EDITED -->');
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

				// 기존 채팅 리프를 닫은 뒤 Ask in Chat 클릭으로 새 채팅 리프 오픈 검증
				app.workspace.getLeavesOfType('lumina-chat').forEach((l) => l.detach());
				await new Promise((r) => setTimeout(r, 120));
				panel.querySelector('.lumina-saved-actions button.mod-cta')?.click();
				const cDead = Date.now() + 2500;
				while (Date.now() < cDead) {
					if (app.workspace.getLeavesOfType('lumina-chat').length > 0) break;
					await new Promise((r) => setTimeout(r, 80));
				}
				const chatOpened = app.workspace.getLeavesOfType('lumina-chat').length > 0;

				return {
					resynthClicked,
					resynthCompleted,
					savedOk: savedFiles.length === 1,
					hallucinationStripped,
					editOverwritten,
					hasCallouts,
					approved,
					mocLinked,
					chatOpened,
				};
			})()`);

			const searchCountAfterResynth = mockServer.getSearchRequests().length;
			const chatCountAfterResynth = mockServer.getChatRequests().length;
			const resynthLlmRan = chatCountAfterResynth > chatCountBeforeResynth;
			const resynthNoSearchOk =
				searchCountBeforeResynth > 0 && searchCountAfterResynth === searchCountBeforeResynth;

			const proRes = {
				...proPart1,
				...proPart2,
				searchCountBeforeResynth,
				searchCountAfterResynth,
				chatCountBeforeResynth,
				chatCountAfterResynth,
				resynthLlmRan,
				resynthNoSearchOk,
				success:
					proPart1.initialPlanCards >= 4 &&
					proPart1.evidenceCards >= 2 &&
					proPart1.hasWarnPill &&
					proPart1.hasInsightsBox &&
					proPart1.vaultTabEmpty &&
					proPart1.webTabCards === proPart1.evidenceCards &&
					proPart1.highlightedCard &&
					proPart1.editOk &&
					proPart1.resynthHighlighted &&
					proPart2?.resynthClicked &&
					proPart2?.resynthCompleted &&
					resynthLlmRan &&
					resynthNoSearchOk &&
					proPart2?.savedOk &&
					proPart2?.hallucinationStripped &&
					proPart2?.editOverwritten &&
					proPart2?.hasCallouts &&
					proPart2?.approved &&
					proPart2?.mocLinked &&
					proPart2?.chatOpened,
			};

			reporter.record(
				'Pro Deep Research: Multi-Round Gap Analysis, Evidence Highlight, Resynth, Insights & MOC HITL',
				Boolean(proRes?.success) && hasGapFollowUp,
				`${JSON.stringify(proRes)} | searchCalls=${searchCountAfterResynth}, hasGapFollowUp=${hasGapFollowUp}`,
				Date.now() - tProFlow,
			);
			}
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
				try {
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

					return {
						success: hasRecentChip && sessionRestored && progressShown && abortedBackToPlan,
						hasRecentChip,
						sessionRestored,
						progressShown,
						abortedBackToPlan,
					};
				} finally {
					lumina.settings.deepResearch = { ...(lumina.settings.deepResearch || {}), llmModelId: origModel || 'mock-model-a' };
					await lumina.saveSettings();
				}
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
			mockServer.clearRequests();
			const mcpRes = await client.evaluate(`(async () => {
				const lumina = app.plugins.plugins['lumina'];
				const outDir = ${JSON.stringify(RESEARCH_OUT_DIR)};
				const pluginDir = (lumina.manifest?.dir || '.obsidian/plugins/lumina').replace(/\\/+$/, '');
				const uiSessionsPath = pluginDir + '/' + ${JSON.stringify(RESEARCH_SESSIONS_FILE)};
				const mcpSessionsPath = pluginDir + '/' + ${JSON.stringify(RESEARCH_MCP_SESSIONS_FILE)};
				const origExecMode = lumina.settings.chat.agentExecutionMode;

				const uiSessionsBefore = (await app.vault.adapter.exists(uiSessionsPath))
					? await app.vault.adapter.read(uiSessionsPath)
					: null;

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

				try {
					// B) plan_deep_research (openView: false → 헤드리스 플랜 생성)
					lumina.settings.chat.agentExecutionMode = 'read';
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

					// A) Read 모드에서 쓰기 툴 2종 차단 확인 (유효 sessionId로 finalize_research_report 호출해 read 가드 메시지까지 검증)
					const readBlockedRun = await callLocal('run_deep_research', { topic: 'Blocked' });
					const readBlockedFinalize = await callLocal('finalize_research_report', {
						sessionId,
						draftMarkdown: 'Blocked in read mode',
					});
					const readRunMsg = readBlockedRun?.content?.[0]?.text || '';
					const readFinMsg = readBlockedFinalize?.content?.[0]?.text || '';
					const readModePattern = /수정 모드|Edit Mode|Read Mode|읽기 모드|編輯模式|編集モード/i;
					const readModeBlockedOk =
						Boolean(readBlockedRun?.isError) &&
						readModePattern.test(readRunMsg) &&
						Boolean(readBlockedFinalize?.isError) &&
						readModePattern.test(readFinMsg);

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
					const createdContent = createdFile ? await app.vault.read(createdFile) : '';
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
					].some((h) => createdContent.includes(h));
					const finalizeOk =
						!finalizeRaw?.isError &&
						Boolean(createdFile) &&
						!createdContent.includes('[E99]') &&
						hasReferencesHeading &&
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

					// F) 핵심 격리 불변식: MCP 호출이 UI research-sessions.json을 변경하지 않고 research-mcp-sessions.json에 저장했는지 확인
					const uiSessionsAfter = (await app.vault.adapter.exists(uiSessionsPath))
						? await app.vault.adapter.read(uiSessionsPath)
						: null;
					const mcpSessionsExists = await app.vault.adapter.exists(mcpSessionsPath);
					const uiSessionFileUnchanged = uiSessionsBefore === uiSessionsAfter;

					return {
						success:
							readModeBlockedOk &&
							planOk &&
							collectOk &&
							listOk &&
							getOk &&
							finalizeOk &&
							runOk &&
							uiSessionFileUnchanged &&
							mcpSessionsExists,
						readModeBlockedOk,
						planOk,
						collectOk,
						listOk,
						getOk,
						finalizeOk,
						runOk,
						uiSessionFileUnchanged,
						mcpSessionsExists,
						sessionId,
						createdPath: finalizeJson?.createdPath || '',
					};
				} finally {
					lumina.settings.chat.agentExecutionMode = origExecMode;
					await lumina.saveSettings();
				}
			})()`);

			// collect_research_evidence 외에 plan/run_deep_research만 LLM을 호출해야 함 (plan=1, run=plan+synth)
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

		// 4. 볼트(vault) & 하이브리드(vault-web) 스코프 + 폴더 필터 + 위키링크([[Note]]) 인용 클릭 검증
		const tVaultHybrid = Date.now();
		try {
			await dismissObsidianNotices(client);
			mockServer.clearRequests();

			const vaultSetupOk = await client.evaluate(`(async () => {
				const lumina = app.plugins.plugins['lumina'];
				const fixDir = ${JSON.stringify(RESEARCH_FIXTURE_DIR)};
				const inDir = fixDir + '/in-scope';
				const outDir = fixDir + '/other';
				const existing = app.vault.getAbstractFileByPath(fixDir);
				if (existing) await app.vault.delete(existing, true);
				await app.vault.createFolder(fixDir);
				await app.vault.createFolder(inDir);
				await app.vault.createFolder(outDir);

				const inPath = inDir + '/VaultAlphaNote.md';
				const outPath = outDir + '/VaultOutsideNote.md';
				await app.vault.create(inPath, '# VaultAlphaNote\\n\\nE2E vault alpha evidence about synthesis architecture.');
				await app.vault.create(outPath, '# VaultOutsideNote\\n\\nE2E excluded outside evidence.');

				window.__luminaResearchE2EIndexerBackup = lumina.indexer ?? null;
				const chunks = [
					{
						id: 'p_alpha',
						path: inPath,
						text: 'E2E vault alpha evidence about synthesis architecture.',
						contextPrefix: 'VaultAlphaNote',
						mtime: Date.now(),
					},
					{
						id: 'p_outside',
						path: outPath,
						text: 'E2E excluded outside evidence.',
						contextPrefix: 'VaultOutsideNote',
						mtime: Date.now(),
					},
				];
				const matchesFilter = (itemPath, allowed) => {
					if (allowed === undefined || allowed === null) return true;
					if (typeof allowed === 'string') return itemPath === allowed;
					if (Array.isArray(allowed)) return allowed.includes(itemPath);
					return true;
				};
				lumina.indexer = {
					indexedParentChunks: chunks,
					embed: async () => [[1, 0, 0, 0]],
					getCorpusTokenDf: () => new Map(),
					oramaDb: {
						search: async (_vec, _limit, allowed) =>
							chunks
								.filter((c) => matchesFilter(c.path, allowed))
								.map((c, idx) => ({
									id: 'c_' + idx,
									score: 0.92 - idx * 0.05,
									activeDocument: { id: 'c_' + idx, parentId: c.id, path: c.path, text: c.text },
								})),
						searchFulltext: async (_q, _limit, allowed) =>
							chunks
								.filter((c) => matchesFilter(c.path, allowed))
								.map((c, idx) => ({ id: 'c_' + idx, parentId: c.id })),
					},
				};
				return true;
			})()`);

			try {
				const searchBeforeVault = mockServer.getSearchRequests().length;
				const vaultRes = await client.evaluate(`(async () => {
					const lumina = app.plugins.plugins['lumina'];
					const inDir = ${JSON.stringify(RESEARCH_FIXTURE_DIR + '/in-scope')};
					const mgr = await lumina.ensureDeepResearchManager();
					const ctrl = mgr.getController();
					ctrl.resetSession();
					await mgr.openStudio('E2E_VAULT_ONLY');
					const mDead = Date.now() + 4000;
					while (Date.now() < mDead) {
						if (document.querySelector('.lumina-research-panel .lumina-research-topic-input')) break;
						await new Promise((r) => setTimeout(r, 80));
					}
					const panel = document.querySelector('.lumina-research-panel');
					if (!panel) return { success: false, reason: 'Panel missing' };

					ctrl.setScope('vault');
					ctrl.setDepth('quick');
					ctrl.setVaultFilter('folder', inDir);
					await new Promise((r) => setTimeout(r, 100));

					panel.querySelector('.lumina-start-cta')?.click();
					const pDead = Date.now() + 8000;
					while (Date.now() < pDead) {
						if (panel.querySelector('.lumina-plan-pane')) break;
						await new Promise((r) => setTimeout(r, 100));
					}
					panel.querySelector('.lumina-plan-cta-group button.mod-cta')?.click();
					const rDead = Date.now() + 14000;
					while (Date.now() < rDead) {
						if (panel.querySelector('.lumina-report-pane') && panel.querySelector('.lumina-evidence-pane')) break;
						await new Promise((r) => setTimeout(r, 120));
					}

					const evText = panel.querySelector('.lumina-evidence-list')?.textContent || '';
					const hasAlpha = evText.includes('VaultAlphaNote');
					const excludedOutside = !evText.includes('VaultOutsideNote');

					const linkDead = Date.now() + 2000;
					let wikiLink = null;
					while (Date.now() < linkDead) {
						wikiLink = Array.from(panel.querySelectorAll('.lumina-report-preview a.internal-link'))
							.find((a) => (a.textContent || '').includes('VaultAlphaNote')) || null;
						if (wikiLink) break;
						await new Promise((r) => setTimeout(r, 60));
					}
					wikiLink?.click();
					await new Promise((r) => setTimeout(r, 120));
					const wikiHighlightOk = Boolean(wikiLink) && Boolean(panel.querySelector('.lumina-evidence-card.is-highlighted'));

					return {
						hasAlpha,
						excludedOutside,
						wikiHighlightOk,
					};
				})()`);
				const searchAfterVault = mockServer.getSearchRequests().length;
				const vaultNoWebOk = searchAfterVault === searchBeforeVault;

				const hybridRes = await client.evaluate(`(async () => {
					const lumina = app.plugins.plugins['lumina'];
					const inDir = ${JSON.stringify(RESEARCH_FIXTURE_DIR + '/in-scope')};
					const mgr = await lumina.ensureDeepResearchManager();
					const ctrl = mgr.getController();
					ctrl.resetSession();
					await mgr.openStudio('E2E_VAULT_WEB_HYBRID');
					await new Promise((r) => setTimeout(r, 120));
					const panel = document.querySelector('.lumina-research-panel');
					if (!panel) return { success: false, reason: 'Panel missing for hybrid' };

					ctrl.setScope('vault-web');
					ctrl.setDepth('quick');
					ctrl.setVaultFilter('folder', inDir);
					await new Promise((r) => setTimeout(r, 100));

					panel.querySelector('.lumina-start-cta')?.click();
					const pDead = Date.now() + 8000;
					while (Date.now() < pDead) {
						if (panel.querySelector('.lumina-plan-pane')) break;
						await new Promise((r) => setTimeout(r, 100));
					}
					panel.querySelector('.lumina-plan-cta-group button.mod-cta')?.click();
					const rDead = Date.now() + 16000;
					while (Date.now() < rDead) {
						if (panel.querySelector('.lumina-report-pane') && panel.querySelector('.lumina-evidence-pane')) break;
						await new Promise((r) => setTimeout(r, 120));
					}

					const evTabs = Array.from(panel.querySelectorAll('.lumina-evidence-tabs button'));
					evTabs[1]?.click(); // vault
					await new Promise((r) => setTimeout(r, 80));
					const vaultCount = panel.querySelectorAll('.lumina-evidence-card').length;
					evTabs[2]?.click(); // web
					await new Promise((r) => setTimeout(r, 80));
					const webCount = panel.querySelectorAll('.lumina-evidence-card').length;
					evTabs[0]?.click(); // all
					await new Promise((r) => setTimeout(r, 80));

					// 비동기 MarkdownRenderer 완료까지 폴링하여 wikiLink/webBtn 둘 다 실제 존재 및 서로 다른 카드 하이라이트 검증
					const citePollDead = Date.now() + 2500;
					let wikiLink = null;
					let webBtn = null;
					while (Date.now() < citePollDead) {
						wikiLink = panel.querySelector('.lumina-report-preview a.internal-link');
						webBtn = panel.querySelector('.lumina-report-preview button.lumina-web-citation-ref');
						if (wikiLink && webBtn) break;
						await new Promise((r) => setTimeout(r, 60));
					}
					const getHighlightedText = () =>
						(panel.querySelector('.lumina-evidence-card.is-highlighted')?.textContent || '').trim();
					let hybridWikiOk = false;
					let wikiHighlightText = '';
					if (wikiLink) {
						wikiLink.click();
						await new Promise((r) => setTimeout(r, 120));
						wikiHighlightText = getHighlightedText();
						hybridWikiOk = wikiHighlightText.length > 0;
					}
					let hybridWebOk = false;
					let webHighlightText = '';
					if (webBtn) {
						webBtn.click();
						await new Promise((r) => setTimeout(r, 120));
						webHighlightText = getHighlightedText();
						hybridWebOk = webHighlightText.length > 0 && webHighlightText !== wikiHighlightText;
					}
					return {
						vaultCount,
						webCount,
						hasWikiLink: Boolean(wikiLink),
						hasWebBtn: Boolean(webBtn),
						hybridWikiOk,
						hybridWebOk,
					};
				})()`);

				const ok =
					Boolean(vaultSetupOk) &&
					vaultNoWebOk &&
					Boolean(vaultRes?.hasAlpha) &&
					Boolean(vaultRes?.excludedOutside) &&
					Boolean(vaultRes?.wikiHighlightOk) &&
					(hybridRes?.vaultCount ?? 0) >= 1 &&
					(hybridRes?.webCount ?? 0) >= 1 &&
					Boolean(hybridRes?.hasWikiLink) &&
					Boolean(hybridRes?.hasWebBtn) &&
					Boolean(hybridRes?.hybridWikiOk) &&
					Boolean(hybridRes?.hybridWebOk);

				reporter.record(
					'Pro Deep Research: Vault & Hybrid (vault-web) Scope, Folder Filter & Wikilink Citation',
					ok,
					JSON.stringify({ vaultNoWebOk, vaultRes, hybridRes }),
					Date.now() - tVaultHybrid,
				);
			} finally {
				await client.evaluate(`(() => {
					const lumina = app.plugins.plugins['lumina'];
					if (lumina && Object.prototype.hasOwnProperty.call(window, '__luminaResearchE2EIndexerBackup')) {
						lumina.indexer = window.__luminaResearchE2EIndexerBackup;
						delete window.__luminaResearchE2EIndexerBackup;
					}
				})()`).catch(() => {});
			}
		} catch (err) {
			reporter.record(
				'Pro Deep Research: Vault & Hybrid (vault-web) Scope, Folder Filter & Wikilink Citation',
				false,
				err.message,
				Date.now() - tVaultHybrid,
			);
		}

		// 5. 커스텀 템플릿 흐름 (설정 스타터 생성 → 선택/미리보기 → 잘못된 경로 오류 → 커스텀 섹션 합성)
		const tCustomTpl = Date.now();
		try {
			await dismissObsidianNotices(client);
			const tplRes = await client.evaluate(`(async () => {
				const lumina = app.plugins.plugins['lumina'];
				const tplDir = ${JSON.stringify(RESEARCH_CUSTOM_TPL_DIR)};
				lumina.settings.deepResearch = {
					...(lumina.settings.deepResearch || {}),
					customTemplateFolder: tplDir,
					customTemplatePath: '',
				};
				await lumina.saveSettings();

				// 설정 탭에서 스타터 템플릿 생성
				app.setting.open();
				app.setting.openTabById('lumina');
				const sDead = Date.now() + 3000;
				while (Date.now() < sDead) {
					if (document.querySelector('.lumina-settings__nav-btn')) break;
					await new Promise((r) => setTimeout(r, 100));
				}
				const container = app.setting.activeTab?.containerEl;
				const navBtns = Array.from(container?.querySelectorAll('.lumina-settings__nav-btn') || []);
				navBtns[4]?.click();
				await new Promise((r) => setTimeout(r, 250));
				const card = container?.querySelector('details.lumina-research-accordion');
				if (card && !card.hasAttribute('open')) {
					card.querySelector('summary')?.click();
					await new Promise((r) => setTimeout(r, 150));
				}
				const adv = card?.querySelector('details[data-accordion-id="workflow-deep-research-advanced"]');
				if (adv && !adv.hasAttribute('open')) {
					adv.querySelector('summary')?.click();
					await new Promise((r) => setTimeout(r, 150));
				}
				const starterBtn = card?.querySelector('[data-template-action="create-starter"]');
				starterBtn?.click();
				const cDead = Date.now() + 4000;
				while (Date.now() < cDead) {
					if (lumina.settings.deepResearch?.customTemplatePath?.startsWith(tplDir + '/')) break;
					await new Promise((r) => setTimeout(r, 100));
				}
				const starterPath = lumina.settings.deepResearch?.customTemplatePath || '';
				const starterCreated = Boolean(starterPath && app.vault.getAbstractFileByPath(starterPath));
				app.setting.close();
				await new Promise((r) => setTimeout(r, 150));

				// Studio에서 custom 선택 → 바/미리보기 노출 → 원문 토글 → 잘못된 경로 오류 확인
				const mgr = await lumina.ensureDeepResearchManager();
				const ctrl = mgr.getController();
				ctrl.resetSession();
				await mgr.openStudio('E2E_CUSTOM_TPL_RUN');
				await new Promise((r) => setTimeout(r, 180));
				const panel = document.querySelector('.lumina-research-panel');
				if (!panel) return { success: false, reason: 'Panel missing' };

				const tplSel = panel.querySelector('select.lumina-template-select');
				if (tplSel) {
					tplSel.value = 'custom';
					tplSel.dispatchEvent(new Event('change', { bubbles: true }));
				}
				await new Promise((r) => setTimeout(r, 200));
				const barShown = Boolean(panel.querySelector('.lumina-custom-tpl-bar'));
				const previewShown = Boolean(panel.querySelector('.lumina-research-tpl-preview'));

				const modeBtns = panel.querySelectorAll('.lumina-research-tpl-preview__mode-btn');
				modeBtns[0]?.click();
				await new Promise((r) => setTimeout(r, 120));
				const sourceViewShown = Boolean(panel.querySelector('textarea.lumina-research-tpl-preview__editor, pre.lumina-research-tpl-preview__source'));

				// 잘못된 경로 입력 → 경고 + CTA 비활성화
				const pathInput = panel.querySelector('.lumina-custom-tpl-input');
				if (pathInput) {
					pathInput.value = '__nonexistent__/missing.md';
					pathInput.dispatchEvent(new Event('input', { bubbles: true }));
				}
				await new Promise((r) => setTimeout(r, 150));
				const invalidWarnShown = Boolean(panel.querySelector('.lumina-custom-tpl-warn'));
				const ctaDisabledOnInvalid = Boolean(panel.querySelector('.lumina-start-cta')?.disabled);

				// 유효 경로 복원 후 Quick 실행 → Custom E2E Section 포함 확인
				if (pathInput && starterPath) {
					pathInput.value = starterPath;
					pathInput.dispatchEvent(new Event('input', { bubbles: true }));
				}
				await new Promise((r) => setTimeout(r, 150));
				ctrl.setScope('web');
				ctrl.setDepth('quick');
				panel.querySelector('.lumina-start-cta')?.click();
				const pDead = Date.now() + 8000;
				while (Date.now() < pDead) {
					if (panel.querySelector('.lumina-plan-pane')) break;
					await new Promise((r) => setTimeout(r, 100));
				}
				panel.querySelector('.lumina-plan-cta-group button.mod-cta')?.click();
				const rDead = Date.now() + 14000;
				while (Date.now() < rDead) {
					if (panel.querySelector('.lumina-report-pane')) break;
					await new Promise((r) => setTimeout(r, 120));
				}
				const hasCustomSection = (panel.querySelector('.lumina-report-preview')?.textContent || '')
					.includes('Custom E2E Section');

				return {
					success:
						starterCreated &&
						barShown &&
						previewShown &&
						sourceViewShown &&
						invalidWarnShown &&
						ctaDisabledOnInvalid &&
						hasCustomSection,
					starterCreated,
					barShown,
					previewShown,
					sourceViewShown,
					invalidWarnShown,
					ctaDisabledOnInvalid,
					hasCustomSection,
				};
			})()`);

			reporter.record(
				'Pro Deep Research: Custom Template Starter, Preview, Invalid Path Guard & Synthesis',
				Boolean(tplRes?.success),
				JSON.stringify(tplRes),
				Date.now() - tCustomTpl,
			);
		} catch (err) {
			reporter.record(
				'Pro Deep Research: Custom Template Starter, Preview, Invalid Path Guard & Synthesis',
				false,
				err.message,
				Date.now() - tCustomTpl,
			);
		}

		// 6. 조기 합성(stopAndSynthesizeNow) & 검색 API 실패 오류 배너 검증
		const tControlErr = Date.now();
		try {
			await dismissObsidianNotices(client);
			mockServer.setBatchDelayMs(1200);
			mockServer.setSearchMode('research');

			mockServer.clearRequests();
			const earlyRes = await client.evaluate(`(async () => {
				const lumina = app.plugins.plugins['lumina'];
				const origModel = lumina.settings.deepResearch?.llmModelId;
				lumina.settings.deepResearch = { ...(lumina.settings.deepResearch || {}), llmModelId: 'mock-slow' };
				await lumina.saveSettings();
				try {
					const mgr = await lumina.ensureDeepResearchManager();
					const ctrl = mgr.getController();
					ctrl.resetSession();
					await mgr.openStudio('E2E_EARLY_SYNTH');
					await new Promise((r) => setTimeout(r, 150));
					const panel = document.querySelector('.lumina-research-panel');
					if (!panel) return { earlySynthOk: false, reason: 'Panel missing' };

					ctrl.setScope('web');
					ctrl.setDepth('standard');
					panel.querySelector('.lumina-start-cta')?.click();
					const pDead = Date.now() + 8000;
					while (Date.now() < pDead) {
						if (panel.querySelector('.lumina-plan-pane')) break;
						await new Promise((r) => setTimeout(r, 100));
					}
					panel.querySelector('.lumina-plan-cta-group button.mod-cta')?.click();

					// Stop & Synthesize Now(button.mod-cta)가 근거 수집 후 나타날 때까지 대기한 뒤 정확히 클릭
					let clickedEarlySynthBtn = false;
					const prDead = Date.now() + 10000;
					while (Date.now() < prDead) {
						const stopAndSynthBtn = panel.querySelector('.lumina-progress-actions button.mod-cta');
						if (stopAndSynthBtn) {
							stopAndSynthBtn.click();
							clickedEarlySynthBtn = true;
							break;
						}
						if (panel.querySelector('.lumina-report-pane')) break;
						await new Promise((r) => setTimeout(r, 60));
					}

					const rDead = Date.now() + 18000;
					while (Date.now() < rDead) {
						if (panel.querySelector('.lumina-report-pane')) break;
						await new Promise((r) => setTimeout(r, 120));
					}
					return {
						clickedEarlySynthBtn,
						reportReached: Boolean(panel.querySelector('.lumina-report-pane')),
					};
				} finally {
					lumina.settings.deepResearch = { ...(lumina.settings.deepResearch || {}), llmModelId: origModel || 'mock-model-a' };
					await lumina.saveSettings();
				}
			})()`);
			const earlyHasGapFollowUp = mockServer
				.getSearchRequests()
				.some((r) => (r.query || '').includes('E2E_GAP_FOLLOWUP'));
			const earlySynthOk = Boolean(earlyRes?.clickedEarlySynthBtn) && Boolean(earlyRes?.reportReached) && !earlyHasGapFollowUp;

			mockServer.setBatchDelayMs(0);
			mockServer.setSearchMode('error');

			const apiErrRes = await client.evaluate(`(async () => {
				const lumina = app.plugins.plugins['lumina'];
				const mgr = await lumina.ensureDeepResearchManager();
				const ctrl = mgr.getController();
				ctrl.resetSession();
				await mgr.openStudio('E2E_WEB_API_ERR');
				await new Promise((r) => setTimeout(r, 150));
				const panel = document.querySelector('.lumina-research-panel');
				if (!panel) return { apiErrHandled: false };

				ctrl.setScope('web');
				ctrl.setDepth('quick');
				panel.querySelector('.lumina-start-cta')?.click();
				const pDead = Date.now() + 8000;
				while (Date.now() < pDead) {
					if (panel.querySelector('.lumina-plan-pane')) break;
					await new Promise((r) => setTimeout(r, 100));
				}
				panel.querySelector('.lumina-plan-cta-group button.mod-cta')?.click();
				const eDead = Date.now() + 10000;
				while (Date.now() < eDead) {
					if (
						panel.querySelector('.lumina-error-recovery-card') ||
						panel.querySelector('.lumina-research-error')
					) break;
					await new Promise((r) => setTimeout(r, 120));
				}
				const errCard = panel.querySelector('.lumina-error-recovery-card');
				const errBanner = panel.querySelector('.lumina-research-error');
				const hasBanner = Boolean(errBanner);
				const hasErrCard = Boolean(errCard && (errCard.textContent || '').trim().length > 0);
				if (errBanner) {
					errBanner.querySelector('button')?.click();
					await new Promise((r) => setTimeout(r, 80));
				}
				const bannerDismissed = hasBanner ? !panel.querySelector('.lumina-research-error') : true;
				return {
					apiErrHandled: hasErrCard || hasBanner,
					hasErrCard,
					hasBanner,
					bannerDismissed,
				};
			})()`);

			mockServer.setSearchMode('research');

			const ok = earlySynthOk && Boolean(apiErrRes?.apiErrHandled) && Boolean(apiErrRes?.bannerDismissed);
			reporter.record(
				'Pro Deep Research: Early Synthesize & Search API Error Handling',
				ok,
				JSON.stringify({ earlyRes, earlyHasGapFollowUp, earlySynthOk, apiErrRes }),
				Date.now() - tControlErr,
			);
		} catch (err) {
			mockServer.setBatchDelayMs(0);
			mockServer.setSearchMode('research');
			reporter.record(
				'Pro Deep Research: Early Synthesize & Search API Error Handling',
				false,
				err.message,
				Date.now() - tControlErr,
			);
		}
	});
}
