/**
 * Deep Research (deep-research) 도메인 전용 E2E 테스트 스위트 (CDP).
 * - Freemium 잠금(ResearchSettingsSection 리본/깊이/템플릿 롤백, 웹 검색 미설정 가드,
 *   quick + 무료 템플릿 Happy Path, 하위 질문 3개 초과 및 MOC 역링크 잠금, 저장 & Undo)
 * - Pro 워크플로(standard 멀티 라운드 갭 분석·추가 수집, 근거 필터·재합성·인용 검증·환각 제거 배지,
 *   인사이트 콜아웃·MOC 역링크 HITL 승인·채팅 이어가기, 커스텀 템플릿, Abort 및 최근 세션 복원)
 * - 모바일(390x844) 3탭 전환, 가로 오버플로 0 및 티어별 잠금/경고 검증
 */

import { dismissObsidianNotices } from './click-helpers.mjs';

const RESEARCH_OUT_DIR = '__lumina_e2e_research_out__';
const RESEARCH_FIXTURE_DIR = '__lumina_e2e_research_fixtures__';
const RESEARCH_MOC_NOTE = '__lumina_e2e_research_moc__.md';
const RESEARCH_SESSIONS_FILE = 'research-sessions.json';

async function sleep(ms) {
	return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Deep Research E2E 실행 중 생성된 임시 폴더·노트·열린 뷰·모달·세션을 정리합니다.
 */
export async function cleanupResearchArtifacts(client) {
	await client.evaluate(`(async () => {
		const lumina = app.plugins.plugins['lumina'];
		try { lumina?.deepResearchManager?.getController?.()?.cancelActiveRun?.(); } catch {}
		try { lumina?.deepResearchManager?.getController?.()?.resetSession?.(); } catch {}

		document.querySelectorAll('.lumina-pro-upgrade-modal__close-btn, .modal-close-button').forEach((b) => b.click());
		activeDocument?.querySelectorAll?.('.lumina-pro-upgrade-modal__close-btn, .modal-close-button')?.forEach((b) => b.click());
		document.querySelectorAll('.notice').forEach((n) => n.remove());

		app.workspace.getLeavesOfType('lumina-deep-research').forEach((l) => l.detach());
		app.workspace.getLeavesOfType('lumina-chat').forEach((l) => l.detach());

		const paths = [
			${JSON.stringify(RESEARCH_OUT_DIR)},
			${JSON.stringify(RESEARCH_FIXTURE_DIR)},
			${JSON.stringify(RESEARCH_MOC_NOTE)},
		];
		for (const p of paths) {
			const f = app.vault.getAbstractFileByPath(p);
			if (f) {
				try { await app.vault.delete(f, true); } catch {}
			}
		}

		for (const f of app.vault.getMarkdownFiles()) {
			if (f.path.startsWith(${JSON.stringify(RESEARCH_OUT_DIR + '/')})) {
				try { await app.vault.delete(f, true); } catch {}
			}
		}
	})()`);
}

/**
 * 팝아웃 설정 창 등이 활성 창으로 남아 모달이 다른 document에 렌더링되는 것을 방지합니다.
 */
async function ensureMainWindowContext(client) {
	return client.evaluate(`(async () => {
		try { app.setting?.close?.(); } catch {}
		try { window.focus(); } catch {}
		await new Promise((r) => setTimeout(r, 250));
		return typeof activeDocument === 'undefined' || activeDocument === document;
	})()`).catch(() => false);
}

/**
 * Deep Research E2E용 Mock OpenAI/SearXNG 설정과 research-sessions.json 백업/복원을 격리합니다.
 */
async function withResearchMockEnvironment(client, mockServer, fn) {
	const backupJson = await client.evaluate(`(async () => {
		const lumina = app.plugins.plugins['lumina'];
		if (!lumina) throw new Error('Lumina plugin not loaded');
		const pluginDir = (lumina.manifest?.dir || '.obsidian/plugins/lumina').replace(/\\/+$/, '');
		const sessionsPath = pluginDir + '/' + ${JSON.stringify(RESEARCH_SESSIONS_FILE)};
		let sessionsExisted = false;
		let sessionsRaw = null;
		try {
			sessionsExisted = await app.vault.adapter.exists(sessionsPath);
			if (sessionsExisted) sessionsRaw = await app.vault.adapter.read(sessionsPath);
		} catch {}
		return JSON.stringify({
			providers: lumina.settings.connections.providers || [],
			taskProviderId: lumina.settings.connections.taskProviderId ?? '',
			taskModelId: lumina.settings.connections.taskModelId ?? '',
			deepResearch: lumina.settings.deepResearch ?? null,
			webSearch: lumina.settings.webSearch ?? null,
			agentExecutionMode: lumina.settings.chat?.agentExecutionMode ?? 'read',
			sessionsPath,
			sessionsExisted,
			sessionsRaw,
		});
	})()`);

	await client.evaluate(`(async () => {
		const lumina = app.plugins.plugins['lumina'];
		const mockProv = {
			id: '__e2e_mock_prov__',
			type: 'custom',
			name: 'E2E Research Mock',
			baseUrl: ${JSON.stringify(mockServer.url)},
			credential: 'e2e-mock-key',
			availableModels: ${JSON.stringify(mockServer.availableModels)},
			isVerified: true,
			useNativeTools: false,
		};
		const filtered = (lumina.settings.connections.providers || []).filter((p) => p.id !== '__e2e_mock_prov__');
		lumina.settings.connections.providers = [mockProv, ...filtered];
		lumina.settings.connections.taskProviderId = '__e2e_mock_prov__';
		lumina.settings.connections.taskModelId = 'mock-model-a';
		lumina.settings.deepResearch = {
			...(lumina.settings.deepResearch || {}),
			defaultFolder: ${JSON.stringify(RESEARCH_OUT_DIR)},
			defaultScope: 'web',
			defaultDepth: 'quick',
			defaultTemplate: 'briefing',
			llmProviderId: '__e2e_mock_prov__',
			llmModelId: 'mock-model-a',
		};
		lumina.settings.webSearch = {
			enabled: true,
			activeProviderId: 'searxng',
			providers: [{ type: 'searxng', baseUrl: ${JSON.stringify(mockServer.baseUrl)} }],
			maxResults: 5,
			maxContentLength: 2000,
		};
		await lumina.saveSettings();
		lumina.updateRibbonIcon?.();
	})()`);

	mockServer.clearRequests();
	mockServer.setSearchMode('research');
	try {
		return await fn();
	} finally {
		mockServer.setSearchMode('ok');
		mockServer.setBatchDelayMs(0);
		await cleanupResearchArtifacts(client).catch(() => {});
		if (backupJson) {
			await client.evaluate(`(async () => {
				const lumina = app.plugins.plugins['lumina'];
				if (!lumina) return;
				const b = ${backupJson};
				lumina.settings.connections.providers = b.providers;
				lumina.settings.connections.taskProviderId = b.taskProviderId;
				lumina.settings.connections.taskModelId = b.taskModelId;
				lumina.settings.chat.agentExecutionMode = b.agentExecutionMode;
				if (b.deepResearch === null) delete lumina.settings.deepResearch;
				else lumina.settings.deepResearch = b.deepResearch;
				if (b.webSearch === null) delete lumina.settings.webSearch;
				else lumina.settings.webSearch = b.webSearch;
				await lumina.saveSettings();
				try {
					if (b.sessionsExisted && typeof b.sessionsRaw === 'string') {
						await app.vault.adapter.write(b.sessionsPath, b.sessionsRaw);
					} else if (await app.vault.adapter.exists(b.sessionsPath)) {
						await app.vault.adapter.remove(b.sessionsPath);
					}
				} catch {}
				lumina.updateRibbonIcon?.();
			})()`).catch(() => {});
		}
	}
}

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
				navBtns[4]?.click();
				await new Promise((r) => setTimeout(r, 250));

				const card = container?.querySelector('details.lumina-research-accordion');
				if (!card) {
					app.setting.close();
					return { success: false, reason: 'ResearchSettingsSection accordion not found' };
				}
				if (!card.hasAttribute('open')) {
					card.querySelector('summary')?.click();
					await new Promise((r) => setTimeout(r, 150));
				}

				// 리본 토글 검증
				const toggleEl = card.querySelector('.checkbox-container');
				let ribbonToggleOk = false;
				if (toggleEl) {
					const before = Boolean(lumina.deepResearchRibbonEl);
					toggleEl.click();
					await new Promise((r) => setTimeout(r, 150));
					const after = Boolean(lumina.deepResearchRibbonEl);
					toggleEl.click();
					await new Promise((r) => setTimeout(r, 150));
					ribbonToggleOk = after === !before && Boolean(lumina.deepResearchRibbonEl) === before;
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
				app.setting.close();

				return {
					success: ribbonToggleOk && depthLockedOk && tplLockedOk,
					ribbonToggleOk,
					depthLockedOk,
					tplLockedOk,
				};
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

				// D) 저장 및 YAML frontmatter 확인
				const folderInput = panel.querySelector('.lumina-save-folder');
				if (folderInput) {
					folderInput.value = outDir;
					folderInput.dispatchEvent(new Event('input', { bubbles: true }));
				}
				await new Promise((r) => setTimeout(r, 80));
				panel.querySelector('.lumina-save-fields button.mod-cta')?.click();

				const sDead = Date.now() + 6000;
				while (Date.now() < sDead) {
					if (panel.querySelector('.lumina-saved-row')) break;
					await new Promise((r) => setTimeout(r, 100));
				}
				const savedFiles = app.vault.getMarkdownFiles().filter((f) => f.path.startsWith(outDir + '/'));
				const savedBody = savedFiles[0] ? await app.vault.read(savedFiles[0]) : '';
				const savedOk =
					savedFiles.length === 1 &&
					savedBody.includes('research_depth: quick') &&
					savedBody.includes('- deep-research') &&
					savedBody.includes('## References');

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

				// F) Undo 삭제 확인
				const savedBtns = Array.from(panel.querySelectorAll('.lumina-saved-actions button'));
				savedBtns[savedBtns.length - 1]?.click(); // Undo button
				const uDead = Date.now() + 4000;
				while (Date.now() < uDead) {
					if (!panel.querySelector('.lumina-saved-row')) break;
					await new Promise((r) => setTimeout(r, 100));
				}
				const remainingFiles = app.vault.getMarkdownFiles().filter((f) => f.path.startsWith(outDir + '/'));
				const undoOk = remainingFiles.length === 0;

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
	});
}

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
				const hasCallouts =
					savedBody.includes('> [!warning] Potential Conflicts') &&
					savedBody.includes('> [!info] Knowledge Gaps & Unverified Items') &&
					savedBody.includes('## References');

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
	});
}

/**
 * 모바일(390x844) 환경에서 DeepResearchView 마운트, 가로 오버플로 0 및 티어별 잠금/경고 검증.
 */
export async function runMobileResearchChecks(client, _input, reporter, _mockServer, mode) {
	const tMob = Date.now();
	try {
		const mobRes = await client.evaluate(`(async () => {
			const lumina = app.plugins.plugins['lumina'];
			app.workspace.getLeavesOfType('lumina-deep-research').forEach((l) => l.detach());
			app.commands.executeCommandById('lumina:open-deep-research');

			const dead = Date.now() + 4000;
			while (Date.now() < dead) {
				if (document.querySelector('.lumina-research-panel.is-mobile')) break;
				await new Promise((r) => setTimeout(r, 100));
			}
			const panel = document.querySelector('.lumina-research-panel.is-mobile');
			if (!panel) return { success: false, reason: 'Mobile DeepResearchPanel did not mount' };

			await new Promise((r) => setTimeout(r, 150));
			const startOverflowOk = panel.scrollWidth <= panel.clientWidth + 4;

			const depthBtns = Array.from(panel.querySelectorAll('.lumina-option-group')[1]?.querySelectorAll('button') || []);
			const deepBtn = depthBtns[2];
			const isFreemium = ${JSON.stringify(mode === 'freemium')};
			let tierCheckOk = false;

			document.querySelectorAll('.lumina-pro-upgrade-modal__close-btn').forEach((b) => b.click());
			document.querySelectorAll('.notice').forEach((n) => n.remove());

			if (isFreemium) {
				const hasLockLabel = Boolean(deepBtn?.textContent?.includes('🔒'));
				deepBtn?.click();
				await new Promise((r) => setTimeout(r, 150));
				const stayedQuick = Boolean(depthBtns[0]?.classList.contains('is-active'));
				const lockShown = Boolean(
					document.querySelector('.lumina-pro-upgrade-modal') ||
					document.querySelector('.notice .lumina-pro-notice-link'),
				);
				tierCheckOk = hasLockLabel && stayedQuick && lockShown;
			} else {
				deepBtn?.click();
				await new Promise((r) => setTimeout(r, 150));
				const warnShown = Boolean(panel.querySelector('.lumina-research-warn'));
				tierCheckOk = warnShown;
				depthBtns[0]?.click();
			}

			document.querySelectorAll('.lumina-pro-upgrade-modal__close-btn').forEach((b) => b.click());
			document.querySelectorAll('.notice').forEach((n) => n.remove());

			const ctrl = lumina.deepResearchManager?.getController?.();
			ctrl?.resetSession?.();
			app.workspace.getLeavesOfType('lumina-deep-research').forEach((l) => l.detach());

			return {
				success: startOverflowOk && tierCheckOk,
				startOverflowOk,
				tierCheckOk,
				isFreemium,
			};
		})()`);

		reporter.record(
			`Mobile Deep Research (${mode}): Mount, Zero Overflow & Tier Gate`,
			Boolean(mobRes?.success),
			JSON.stringify(mobRes),
			Date.now() - tMob,
		);
	} catch (err) {
		reporter.record(
			`Mobile Deep Research (${mode}): Mount, Zero Overflow & Tier Gate`,
			false,
			err.message,
			Date.now() - tMob,
		);
	} finally {
		await cleanupResearchArtifacts(client).catch(() => {});
	}
}
