/**
 * Source-to-Note (source-capture) 도메인 전용 E2E 테스트 스위트 (CDP).
 * - Freemium 잠금(CaptureSettingsSection, SSRF 차단, 2p 무료 Happy Path, 21p PDF/DOCX/다중소스/Pro 템플릿 잠금)
 * - Pro 워크플로(Quick Modal -> Studio 확장, 컨텍스트 메뉴, 다중 소스 합성·검수·재정리·프론트매터·저장·Undo,
 *   개별 배치 생성 및 MOC 역링크 승인 반영)
 * - 모바일(Freemium/Pro) 3탭 전환 및 가로 오버플로 0 검증
 */

import {
	buildMinimalDocxBytes,
	buildMinimalPdfBytes,
} from './fixture-helpers.mjs';
import { dismissObsidianNotices } from './click-helpers.mjs';

const CAPTURE_DIR = '__lumina_e2e_capture__';
const CAPTURE_OUT_DIR = '__lumina_e2e_capture_out__';
const CAPTURE_MOC_NOTE = '__lumina_e2e_capture_moc__.md';

async function sleep(ms) {
	return new Promise((resolve) => setTimeout(resolve, ms));
}

/** 조건이 참이 될 때까지 폴링합니다. */
async function waitForOrThrow(fn, description, timeoutMs = 12000, intervalMs = 150) {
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
		throw new Error(`${description} 대기 중 오류: ${lastErr.message}`);
	}
	throw new Error(`${description} 대기 시간 초과 (${timeoutMs}ms)`);
}

/**
 * Source-to-Note E2E 테스트 중 생성된 임시 폴더·노트·열린 모달/뷰·세션을 모두 정리합니다.
 */
export async function cleanupCaptureArtifacts(client) {
	await client.evaluate(`(async () => {
		const lumina = app.plugins.plugins['lumina'];
		try { lumina?.sourceCaptureManager?.getController?.()?.cancelActiveRun?.(); } catch {}
		try { lumina?.sourceCaptureManager?.getController?.()?.resetSession?.(); } catch {}

		document.querySelectorAll('.lumina-pro-upgrade-modal__close-btn, .modal-close-button').forEach((b) => b.click());
		activeDocument?.querySelectorAll?.('.lumina-pro-upgrade-modal__close-btn, .modal-close-button')?.forEach((b) => b.click());
		document.querySelectorAll('.notice').forEach((n) => n.remove());

		app.workspace.getLeavesOfType('lumina-source-capture').forEach((l) => l.detach());
		app.workspace.getLeavesOfType('lumina-chat').forEach((l) => l.detach());

		const paths = [
			${JSON.stringify(CAPTURE_DIR)},
			${JSON.stringify(CAPTURE_OUT_DIR)},
			${JSON.stringify(CAPTURE_MOC_NOTE)},
		];
		for (const p of paths) {
			const f = app.vault.getAbstractFileByPath(p);
			if (f) {
				try { await app.vault.delete(f, true); } catch {}
			}
		}

		// E2E 모크/픽스처로 생성된 루트 캡처 노트가 있다면 선별 정리
		for (const f of app.vault.getMarkdownFiles()) {
			if (f.path.startsWith(${JSON.stringify(CAPTURE_OUT_DIR + '/')})) {
				try { await app.vault.delete(f, true); } catch {}
			}
		}
	})()`);
}

/**
 * Source-to-Note E2E용 Mock 프로바이더 및 설정을 격리 주입하고 종료 시 원복합니다.
 */
async function withCaptureMockEnvironment(client, mockServer, fn) {
	const backupJson = await client.evaluate(`(() => {
		const lumina = app.plugins.plugins['lumina'];
		if (!lumina) throw new Error('Lumina plugin not loaded');
		return JSON.stringify({
			providers: lumina.settings.connections.providers || [],
			taskProviderId: lumina.settings.connections.taskProviderId ?? '',
			taskModelId: lumina.settings.connections.taskModelId ?? '',
			sourceCapture: lumina.settings.sourceCapture ?? null,
			agentExecutionMode: lumina.settings.chat?.agentExecutionMode ?? 'read',
			projects: lumina.settings.projects ?? null,
		});
	})()`);

	await client.evaluate(`(async () => {
		const lumina = app.plugins.plugins['lumina'];
		const mockProv = {
			id: '__e2e_mock_prov__',
			type: 'custom',
			name: 'E2E Capture Mock',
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
		lumina.settings.sourceCapture = {
			...(lumina.settings.sourceCapture || {}),
			defaultFolder: ${JSON.stringify(CAPTURE_OUT_DIR)},
			defaultTemplate: 'summary',
			autoWikiLink: true,
			llmProviderId: '__e2e_mock_prov__',
			llmModelId: 'mock-model-a',
		};
		await lumina.saveSettings();
		lumina.updateRibbonIcon?.();
	})()`);

	mockServer.clearRequests();
	try {
		return await fn();
	} finally {
		await cleanupCaptureArtifacts(client).catch(() => {});
		if (backupJson) {
			await client.evaluate(`(async () => {
				const lumina = app.plugins.plugins['lumina'];
				if (!lumina) return;
				const b = ${backupJson};
				lumina.settings.connections.providers = b.providers;
				lumina.settings.connections.taskProviderId = b.taskProviderId;
				lumina.settings.connections.taskModelId = b.taskModelId;
				lumina.settings.chat.agentExecutionMode = b.agentExecutionMode;
				if (b.sourceCapture === null) delete lumina.settings.sourceCapture;
				else lumina.settings.sourceCapture = b.sourceCapture;
				if (b.projects) lumina.settings.projects = b.projects;
				await lumina.saveSettings();
				lumina.updateRibbonIcon?.();
			})()`).catch(() => {});
		}
	}
}

/**
 * Freemium(무료 티어) Source-to-Note 잠금 및 무료 Happy Path E2E 검증.
 */
export async function runCaptureFreemiumSuite(client, _input, reporter, mockServer) {
	const tSuite = Date.now();
	await cleanupCaptureArtifacts(client);

	await withCaptureMockEnvironment(client, mockServer, async () => {
		// 1. CaptureSettingsSection: 리본 토글 & Pro 템플릿 잠금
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
				const navBtns = Array.from(container?.querySelectorAll('.lumina-settings__nav-btn:not(.lumina-settings__nav-btn--advanced)') || []);
				// Misc 탭은 마지막 기본 탭
				navBtns[navBtns.length - 1]?.click();
				await new Promise((r) => setTimeout(r, 250));

				const proBadges = container?.querySelectorAll('.lumina-pro-badge-inline')?.length || 0;

				// CaptureSettingsSection 첫 번째 토글(리본 아이콘 표시) ON/원복 확인
				const toggles = Array.from(container?.querySelectorAll('.checkbox-container') || []);
				const captureHeading = Array.from(container?.querySelectorAll('h2, h3, .setting-item-heading') || [])
					.find((el) => (el.textContent || '').toLowerCase().includes('source') || (el.textContent || '').includes('소스'));

				let ribbonToggleOk = false;
				if (captureHeading) {
					// CaptureSettingsSection 내 첫 번째 setting-item 토글 찾기
					let sib = captureHeading.nextElementSibling;
					let firstToggle = null;
					let templateSelect = null;
					for (let i = 0; i < 8 && sib; i++) {
						if (!firstToggle) firstToggle = sib.querySelector('.checkbox-container');
						if (!templateSelect) {
							const sel = sib.querySelector('select');
							if (sel && Array.from(sel.options).some((o) => o.value === 'study')) {
								templateSelect = sel;
							}
						}
						sib = sib.nextElementSibling;
					}

					if (firstToggle) {
						const wasEnabled = firstToggle.classList.contains('is-enabled');
						firstToggle.click();
						await new Promise((r) => setTimeout(r, 150));
						const afterToggle = Boolean(lumina.captureRibbonEl);
						firstToggle.click();
						await new Promise((r) => setTimeout(r, 150));
						ribbonToggleOk = afterToggle === !wasEnabled;
					}

					doc.querySelectorAll('.notice').forEach((n) => n.remove());
					let templateLockedOk = false;
					if (templateSelect) {
						templateSelect.value = 'study';
						templateSelect.dispatchEvent(new Event('change', { bubbles: true }));
						await new Promise((r) => setTimeout(r, 200));
						const rolledBack = templateSelect.value === 'summary';
						const hasLockNotice =
							!!doc.querySelector('.notice .lumina-pro-notice-link') ||
							!!doc.querySelector('.lumina-pro-upgrade-modal') ||
							!!document.querySelector('.notice .lumina-pro-notice-link') ||
							!!document.querySelector('.lumina-pro-upgrade-modal');
						templateLockedOk = rolledBack && hasLockNotice;
					}

					doc.querySelectorAll('.lumina-pro-upgrade-modal__close-btn').forEach((b) => b.click());
					document.querySelectorAll('.lumina-pro-upgrade-modal__close-btn').forEach((b) => b.click());
					doc.querySelectorAll('.notice').forEach((n) => n.remove());
					document.querySelectorAll('.notice').forEach((n) => n.remove());
					app.setting.close();
					return { success: ribbonToggleOk && templateLockedOk && proBadges >= 2, ribbonToggleOk, templateLockedOk, proBadges };
				}

				app.setting.close();
				return { success: false, reason: 'CaptureSettingsSection heading not found' };
			})()`);

			reporter.record(
				'Freemium Source-to-Note Settings: Ribbon Toggle & Pro Template Lock',
				Boolean(settingsRes?.success),
				JSON.stringify(settingsRes),
				Date.now() - tSettings,
			);
		} catch (err) {
			reporter.record('Freemium Source-to-Note Settings: Ribbon Toggle & Pro Template Lock', false, err.message, Date.now() - tSettings);
		}

		// 2. SSRF 사설 호스트 차단 + 무료 Happy Path(clipping LLM 0회 / summary Mock LLM / 저장 & Undo)
		const tHappy = Date.now();
		try {
			await dismissObsidianNotices(client);
			const pdf2Bytes = Array.from(buildMinimalPdfBytes(['Lumina Free Capture Page 1', 'Lumina Free Capture Page 2']));
			mockServer.clearRequests();

			const happyRes = await client.evaluate(`(async () => {
				const lumina = app.plugins.plugins['lumina'];
				const folder = ${JSON.stringify(CAPTURE_DIR)};
				const outDir = ${JSON.stringify(CAPTURE_OUT_DIR)};
				if (!app.vault.getAbstractFileByPath(folder)) await app.vault.createFolder(folder);
				if (!app.vault.getAbstractFileByPath(outDir)) await app.vault.createFolder(outDir);

				const pdfPath = folder + '/free_2p.pdf';
				const exPdf = app.vault.getAbstractFileByPath(pdfPath);
				if (exPdf) await app.vault.delete(exPdf, true);
				const pdfFile = await app.vault.createBinary(pdfPath, new Uint8Array(${JSON.stringify(pdf2Bytes)}).buffer);

				// 모달 열기
				app.commands.executeCommandById('lumina:open-source-capture');
				const mDead = Date.now() + 4000;
				while (Date.now() < mDead) {
					if (document.querySelector('.lumina-source-capture-modal .lumina-capture-panel')) break;
					await new Promise((r) => setTimeout(r, 80));
				}
				const modalPanel = document.querySelector('.lumina-source-capture-modal .lumina-capture-panel');
				if (!modalPanel) return { success: false, reason: 'SourceCaptureModal did not mount' };

				// A) SSRF 사설 호스트 차단 검증
				const urlInput = modalPanel.querySelector('.lumina-capture-url-input');
				const addBtn = modalPanel.querySelector('.lumina-capture-add-btn');
				if (!urlInput || !addBtn) return { success: false, reason: 'URL input or add button missing' };

				document.querySelectorAll('.notice').forEach((n) => n.remove());
				urlInput.value = 'http://127.0.0.1:9999/ssrf-blocked';
				urlInput.dispatchEvent(new Event('input', { bubbles: true }));
				await new Promise((r) => setTimeout(r, 50));
				addBtn.click();
				await new Promise((r) => setTimeout(r, 200));
				const ssrfQueued = modalPanel.querySelectorAll('.lumina-capture-source-card').length;
				const ssrfNotice = document.querySelectorAll('.notice').length > 0;
				document.querySelectorAll('.notice').forEach((n) => n.remove());

				// B) 2페이지 PDF 추가 및 프리페치 완료 대기
				const ctrl = lumina.sourceCaptureManager.getController();
				await ctrl.addVaultFile(pdfFile);
				const pDead = Date.now() + 6000;
				while (Date.now() < pDead) {
					const cards = modalPanel.querySelectorAll('.lumina-capture-source-card');
					const spinner = modalPanel.querySelector('.lumina-capture-source-card .lumina-capture-spinner');
					if (cards.length === 1 && !spinner) break;
					await new Promise((r) => setTimeout(r, 100));
				}

				// C) 원문 클리핑(clipping) 생성 -> LLM 호출 0회 검증
				const tplSel = modalPanel.querySelector('#capture-template-select');
				tplSel.value = 'clipping';
				tplSel.dispatchEvent(new Event('change', { bubbles: true }));
				await new Promise((r) => setTimeout(r, 80));

				modalPanel.querySelector('.lumina-capture-generate-btn')?.click();
				const cDead = Date.now() + 8000;
				while (Date.now() < cDead) {
					if (modalPanel.querySelector('.lumina-capture-review__editor')) break;
					await new Promise((r) => setTimeout(r, 100));
				}
				const clippingText = modalPanel.querySelector('.lumina-capture-review__editor')?.value || '';
				const clippingHasPdf = clippingText.includes('Lumina Free Capture Page 1');

				// 저장 & Undo
				modalPanel.querySelector('.lumina-capture-save-btn')?.click();
				const sDead = Date.now() + 5000;
				let savedPath = '';
				while (Date.now() < sDead) {
					if (modalPanel.querySelector('.lumina-capture-saved-banner')) {
						break;
					}
					await new Promise((r) => setTimeout(r, 100));
				}
				const outFilesAfterSave = app.vault.getMarkdownFiles().filter((f) => f.path.startsWith(outDir + '/'));
				savedPath = outFilesAfterSave[0]?.path || '';
				const savedExists = outFilesAfterSave.length === 1;

				// Undo 버튼 (배너 액션의 마지막 버튼)
				const undoBtns = modalPanel.querySelectorAll('.lumina-capture-saved-banner__actions button');
				undoBtns[undoBtns.length - 1]?.click();
				const uDead = Date.now() + 4000;
				while (Date.now() < uDead) {
					if (!modalPanel.querySelector('.lumina-capture-saved-banner')) break;
					await new Promise((r) => setTimeout(r, 100));
				}
				const outFilesAfterUndo = app.vault.getMarkdownFiles().filter((f) => f.path.startsWith(outDir + '/'));
				const undoRemoved = outFilesAfterUndo.length === 0;

				return {
					success: ssrfQueued === 0 && ssrfNotice && clippingHasPdf && savedExists && undoRemoved,
					ssrfQueued,
					ssrfNotice,
					clippingHasPdf,
					savedExists,
					undoRemoved,
					savedPath,
				};
			})()`);

			const llmCallsForClipping = mockServer.getChatRequests().length;

			// D) Summary 템플릿은 Mock LLM 호출 발생 확인
			const summaryRes = await client.evaluate(`(async () => {
				const modalPanel = document.querySelector('.lumina-source-capture-modal .lumina-capture-panel');
				const tplSel = modalPanel?.querySelector('#capture-template-select');
				if (!modalPanel || !tplSel) return { success: false, reason: 'Modal closed unexpectedly' };
				tplSel.value = 'summary';
				tplSel.dispatchEvent(new Event('change', { bubbles: true }));
				await new Promise((r) => setTimeout(r, 80));

				modalPanel.querySelector('.lumina-capture-generate-btn')?.click();
				const gDead = Date.now() + 10000;
				while (Date.now() < gDead) {
					const ed = modalPanel.querySelector('.lumina-capture-review__editor');
					if (ed && ed.value.includes('E2E Captured Note')) {
						return { success: true, len: ed.value.length };
					}
					await new Promise((r) => setTimeout(r, 100));
				}
				return { success: false, reason: 'Summary draft did not finish' };
			})()`);
			const llmCallsAfterSummary = mockServer.getChatRequests().length;

			reporter.record(
				'Freemium Source-to-Note Happy Path: SSRF Block, Clipping (0 LLM), Summary & Undo',
				Boolean(happyRes?.success) && llmCallsForClipping === 0 && Boolean(summaryRes?.success) && llmCallsAfterSummary >= 1,
				`SSRF=${happyRes?.ssrfQueued}/${happyRes?.ssrfNotice}, ClipLLM=${llmCallsForClipping}, Save/Undo=${happyRes?.savedExists}/${happyRes?.undoRemoved}, SummaryLLM=${llmCallsAfterSummary}`,
				Date.now() - tHappy,
			);
		} catch (err) {
			reporter.record('Freemium Source-to-Note Happy Path: SSRF Block, Clipping (0 LLM), Summary & Undo', false, err.message, Date.now() - tHappy);
		}

		// 3. 무료 티어 한도 잠금 4종 (21p PDF, DOCX 문서, Batch/다중소스, Pro 템플릿)
		const tLocks = Date.now();
		try {
			const pages21 = Array.from({ length: 21 }, (_, idx) => `Free Tier Limit Page ${idx + 1}`);
			const pdf21Bytes = Array.from(buildMinimalPdfBytes(pages21));
			const docxBytes = Array.from(buildMinimalDocxBytes(['Locked DOCX content']));

			const lockRes = await client.evaluate(`(async () => {
				const lumina = app.plugins.plugins['lumina'];
				const folder = ${JSON.stringify(CAPTURE_DIR)};
				const ctrl = lumina.sourceCaptureManager.getController();
				ctrl.resetSession();

				const pdf21File = await app.vault.createBinary(folder + '/free_21p.pdf', new Uint8Array(${JSON.stringify(pdf21Bytes)}).buffer);
				const docxFile = await app.vault.createBinary(folder + '/free_doc.docx', new Uint8Array(${JSON.stringify(docxBytes)}).buffer);
				const pdf2File = app.vault.getAbstractFileByPath(folder + '/free_2p.pdf');

				// 1) 21p PDF -> 잠금 배지 표시
				await ctrl.addVaultFile(pdf21File);
				const panel = document.querySelector('.lumina-source-capture-modal .lumina-capture-panel');
				if (!panel) return { success: false, reason: 'Modal panel missing' };

				const d21 = Date.now() + 6000;
				while (Date.now() < d21) {
					const card = panel.querySelector('.lumina-capture-source-card');
					const spinner = card?.querySelector('.lumina-capture-spinner');
					if (card && !spinner) break;
					await new Promise((r) => setTimeout(r, 100));
				}
				const pdf21Locked = Boolean(panel.querySelector('.lumina-capture-source-card.is-locked .lumina-capture-lock-badge'));

				// 2) DOCX 추가 -> 문서 타입 잠금 + 다중 소스 잠금 + batch 모드 토글 차단
				await ctrl.addVaultFile(docxFile);
				await new Promise((r) => setTimeout(r, 250));
				const lockedCardsCount = panel.querySelectorAll('.lumina-capture-source-card.is-locked').length;

				document.querySelectorAll('.notice').forEach((n) => n.remove());
				const batchToggleBtns = panel.querySelectorAll('.lumina-capture-batch-toggle .lumina-capture-tab-btn');
				batchToggleBtns[1]?.click();
				await new Promise((r) => setTimeout(r, 200));
				const batchLockedModal =
					!!document.querySelector('.lumina-pro-upgrade-modal') ||
					!!document.querySelector('.notice .lumina-pro-notice-link');
				document.querySelectorAll('.lumina-pro-upgrade-modal__close-btn').forEach((b) => b.click());
				document.querySelectorAll('.notice').forEach((n) => n.remove());

				// 3) Pro 템플릿 선택 시 차단 및 기존 템플릿 유지
				const tplSel = panel.querySelector('#capture-template-select');
				const beforeTpl = tplSel.value;
				tplSel.value = 'study';
				tplSel.dispatchEvent(new Event('change', { bubbles: true }));
				await new Promise((r) => setTimeout(r, 200));
				const tplLocked =
					tplSel.value === beforeTpl &&
					(!!document.querySelector('.lumina-pro-upgrade-modal') || !!document.querySelector('.notice .lumina-pro-notice-link'));
				document.querySelectorAll('.lumina-pro-upgrade-modal__close-btn').forEach((b) => b.click());
				document.querySelectorAll('.notice').forEach((n) => n.remove());

				// 4) 1번 소스가 정상(2p PDF), 2번 소스가 잠긴 상태에서 runFirstOnlyBtn 노출 확인
				ctrl.resetSession();
				await ctrl.addVaultFile(pdf2File);
				await ctrl.addVaultFile(pdf21File);
				const dWait = Date.now() + 5000;
				while (Date.now() < dWait) {
					if (!panel.querySelector('.lumina-capture-source-card .lumina-capture-spinner')) break;
					await new Promise((r) => setTimeout(r, 100));
				}
				const runActionsBtns = panel.querySelectorAll('.lumina-capture-run-actions button');
				const hasFirstOnlyBtn = runActionsBtns.length >= 2;

				// 모달 닫기
				document.querySelectorAll('.lumina-source-capture-modal .modal-close-button, .modal-close-button').forEach((b) => b.click());

				return {
					success: pdf21Locked && lockedCardsCount === 2 && batchLockedModal && tplLocked && hasFirstOnlyBtn,
					pdf21Locked,
					lockedCardsCount,
					batchLockedModal,
					tplLocked,
					hasFirstOnlyBtn,
				};
			})()`);

			reporter.record(
				'Freemium Source-to-Note Gates: 21p PDF, DOCX, Multi-Source/Batch & Pro Template Locks',
				Boolean(lockRes?.success),
				JSON.stringify(lockRes),
				Date.now() - tLocks,
			);
		} catch (err) {
			reporter.record('Freemium Source-to-Note Gates: 21p PDF, DOCX, Multi-Source/Batch & Pro Template Locks', false, err.message, Date.now() - tLocks);
		}
	});

	void tSuite;
}

/**
 * Pro 티어 Source-to-Note 전체 파이프라인 E2E 검증.
 */
export async function runCaptureProSuite(client, _input, reporter, mockServer) {
	reporter.startSuite('Source-to-Note / Capture Studio (Pro)');
	await cleanupCaptureArtifacts(client);

	await withCaptureMockEnvironment(client, mockServer, async () => {
		// 1. Modal -> Studio 확장 & file-menu / editor-menu 진입점 검증
		const tEntry = Date.now();
		try {
			const pdf2Bytes = Array.from(buildMinimalPdfBytes(['Pro Entry Page 1', 'Pro Entry Page 2']));
			const entryRes = await client.evaluate(`(async () => {
				const lumina = app.plugins.plugins['lumina'];
				const folder = ${JSON.stringify(CAPTURE_DIR)};
				if (!app.vault.getAbstractFileByPath(folder)) await app.vault.createFolder(folder);
				const pdfFile = await app.vault.createBinary(folder + '/pro_2p.pdf', new Uint8Array(${JSON.stringify(pdf2Bytes)}).buffer);

				// file-menu에 PDF 파일 전달 시 Source-to-Note 메뉴 항목 등록 확인
				const fileMenuItems = [];
				const fakeMenu = {
					addItem: (fn) => {
						const item = {
							title: '',
							setTitle: (t) => { item.title = t; return item; },
							setIcon: () => item,
							setSection: () => item,
							onClick: () => item,
						};
						fn(item);
						fileMenuItems.push(item.title);
					},
				};
				app.workspace.trigger('file-menu', fakeMenu, pdfFile);
				const hasFileMenu = fileMenuItems.some((t) => t.includes('Lumina'));

				// editor-menu에 URL이 있을 때 캡처 메뉴 등록 확인
				const editorMenuTitles = [];
				const fakeSubMenu = {
					addItem: (fn) => {
						const sub = {
							title: '',
							setTitle: (t) => { sub.title = t; return sub; },
							setIcon: () => sub,
							onClick: () => sub,
						};
						fn(sub);
						editorMenuTitles.push(sub.title);
					},
					addSeparator: () => {},
				};
				const fakeEditorMenu = {
					addItem: (fn) => {
						const item = {
							setTitle: () => item,
							setIcon: () => item,
							setSubmenu: () => fakeSubMenu,
						};
						fn(item);
					},
				};
				const fakeEditor = {
					getSelection: () => '',
					getCursor: () => ({ line: 0, ch: 5 }),
					getLine: () => 'See https://example.com/e2e-article for details',
				};
				app.workspace.trigger('editor-menu', fakeEditorMenu, fakeEditor, { file: null });
				const hasEditorUrlMenu = editorMenuTitles.some((t) => /URL|Capture|노트화|캡처/i.test(t));

				// Quick Capture Modal 오픈 -> PDF 추가 -> Studio 확장 클릭
				const cmdExecOk = app.commands.executeCommandById('lumina:open-source-capture');
				let modalOpened = false;
				const mDead = Date.now() + 4000;
				while (Date.now() < mDead) {
					if (document.querySelector('.lumina-source-capture-modal .lumina-capture-panel')) {
						modalOpened = true;
						break;
					}
					await new Promise((r) => setTimeout(r, 80));
				}
				const ctrl = lumina.sourceCaptureManager.getController();
				await ctrl.addVaultFile(pdfFile);
				await new Promise((r) => setTimeout(r, 250));

				const headerBtns = Array.from(document.querySelectorAll('.lumina-source-capture-modal .lumina-capture-header__actions button'));
				const expandBtn = headerBtns.find((b) => (b.textContent || '').includes('↗'));
				const expandFound = Boolean(expandBtn);
				expandBtn?.click();

				const sDead = Date.now() + 4000;
				while (Date.now() < sDead) {
					if (document.querySelector('.lumina-capture-panel.is-studio')) break;
					await new Promise((r) => setTimeout(r, 80));
				}
				const studioPanel = document.querySelector('.lumina-capture-panel.is-studio');
				const modalGone = !document.querySelector('.lumina-source-capture-modal');
				const keptQueueCount = studioPanel?.querySelectorAll('.lumina-capture-source-card')?.length || 0;
				const success = hasFileMenu && hasEditorUrlMenu && Boolean(studioPanel) && modalGone && keptQueueCount === 1;
				const diag = success ? undefined : {
					cmdExecOk,
					modalOpened,
					expandFound,
					studioLeaves: app.workspace.getLeavesOfType('lumina-source-capture').length,
					modals: document.querySelectorAll('.modal').length,
					modalClasses: Array.from(document.querySelectorAll('.modal')).map((m) => m.className),
					hasActiveModal: lumina.sourceCaptureManager?.hasActiveModal?.(),
				};

				return {
					success,
					hasFileMenu,
					hasEditorUrlMenu,
					hasStudio: Boolean(studioPanel),
					modalGone,
					keptQueueCount,
					...(diag ? { diag } : {}),
				};
			})()`);

			reporter.record(
				'Source-to-Note Entry Points: Context Menus & Modal-to-Studio Queue Handoff',
				Boolean(entryRes?.success),
				JSON.stringify(entryRes),
				Date.now() - tEntry,
			);
		} catch (err) {
			reporter.record('Source-to-Note Entry Points: Context Menus & Modal-to-Studio Queue Handoff', false, err.message, Date.now() - tEntry);
		}

		// 2. Pro 다중 소스 통합 합성 + 검수/렌더미리보기/YAML에러/재정리/복원/저장/수정재저장/Undo
		const tSynth = Date.now();
		try {
			const pages21 = Array.from({ length: 21 }, (_, idx) => `Pro 21p Content Page ${idx + 1}`);
			const pdf21Bytes = Array.from(buildMinimalPdfBytes(pages21));
			const docxBytes = Array.from(buildMinimalDocxBytes(['Pro DOCX Insight Alpha', 'Pro DOCX Insight Beta']));

			const synthRes = await client.evaluate(`(async () => {
				const lumina = app.plugins.plugins['lumina'];
				const folder = ${JSON.stringify(CAPTURE_DIR)};
				const outDir = ${JSON.stringify(CAPTURE_OUT_DIR)};
				if (!app.vault.getAbstractFileByPath(outDir)) await app.vault.createFolder(outDir);

				const pdf21File = await app.vault.createBinary(folder + '/pro_21p.pdf', new Uint8Array(${JSON.stringify(pdf21Bytes)}).buffer);
				const docxFile = await app.vault.createBinary(folder + '/pro_doc.docx', new Uint8Array(${JSON.stringify(docxBytes)}).buffer);

				const ctrl = lumina.sourceCaptureManager.getController();
				ctrl.resetSession();
				await ctrl.addVaultFile(pdf21File);
				await ctrl.addVaultFile(docxFile);

				const studioPanel = document.querySelector('.lumina-capture-panel.is-studio');
				if (!studioPanel) return { success: false, reason: 'Studio panel missing' };

				const waitDead = Date.now() + 8000;
				while (Date.now() < waitDead) {
					const cards = studioPanel.querySelectorAll('.lumina-capture-source-card');
					const spin = studioPanel.querySelector('.lumina-capture-source-card .lumina-capture-spinner');
					if (cards.length === 2 && !spin) break;
					await new Promise((r) => setTimeout(r, 100));
				}

				const unlockedInPro = studioPanel.querySelectorAll('.lumina-capture-source-card.is-locked').length === 0;

				// Pro 전용 템플릿('study') 선택 후 합성 생성
				const tplSel = studioPanel.querySelector('#capture-template-select');
				tplSel.value = 'study';
				tplSel.dispatchEvent(new Event('change', { bubbles: true }));
				await new Promise((r) => setTimeout(r, 80));

				studioPanel.querySelector('.lumina-capture-generate-btn')?.click();
				const gDead = Date.now() + 12000;
				while (Date.now() < gDead) {
					if (studioPanel.querySelector('.lumina-capture-review__editor')) break;
					await new Promise((r) => setTimeout(r, 120));
				}
				const editor = studioPanel.querySelector('.lumina-capture-review__editor');
				const generatedOk = Boolean(editor && editor.value.includes('E2E Captured Note'));

				// Rendered 미리보기 탭 전환 확인
				const viewToggleBtns = studioPanel.querySelectorAll('.lumina-capture-view-toggle button');
				viewToggleBtns[1]?.click();
				await new Promise((r) => setTimeout(r, 300));
				const renderedOk = Boolean(studioPanel.querySelector('.lumina-capture-rendered-preview')?.textContent?.trim());
				viewToggleBtns[0]?.click();
				await new Promise((r) => setTimeout(r, 150));

				// Frontmatter 탭 YAML 오류 감지 & 복구 확인
				const reviewTabs = studioPanel.querySelectorAll('.lumina-capture-review__tabs .lumina-capture-tab-btn');
				reviewTabs[1]?.click();
				await new Promise((r) => setTimeout(r, 150));
				const fmEditor = studioPanel.querySelector('.lumina-capture-frontmatter-editor');
				const origFm = fmEditor?.value || '';
				let fmInvalidDetected = false;
				let fmRecovered = false;
				if (fmEditor) {
					fmEditor.value = 'tags: [broken_yaml_unclosed';
					fmEditor.dispatchEvent(new Event('input', { bubbles: true }));
					await new Promise((r) => setTimeout(r, 100));
					fmInvalidDetected = Boolean(studioPanel.querySelector('.lumina-capture-error-banner'));

					fmEditor.value = origFm;
					fmEditor.dispatchEvent(new Event('input', { bubbles: true }));
					await new Promise((r) => setTimeout(r, 100));
					fmRecovered = !studioPanel.querySelector('.lumina-capture-error-banner');
				}
				reviewTabs[0]?.click();
				await new Promise((r) => setTimeout(r, 150));

				// 커스텀 Refine + 이전 초안 복원(restorePreviousDraft)
				const refineInput = studioPanel.querySelector('.lumina-capture-refine-input');
				const refineApplyBtn = studioPanel.querySelector('.lumina-capture-refine-row button.mod-cta');
				refineInput.value = 'E2E_CAPTURE_REFINE_TAG';
				refineInput.dispatchEvent(new Event('input', { bubbles: true }));
				await new Promise((r) => setTimeout(r, 60));
				refineApplyBtn?.click();

				const rDead = Date.now() + 10000;
				while (Date.now() < rDead) {
					const val = studioPanel.querySelector('.lumina-capture-review__editor')?.value || '';
					if (val.includes('E2E_CAPTURE_REFINE_TAG')) break;
					await new Promise((r) => setTimeout(r, 100));
				}
				const refinedOk = (studioPanel.querySelector('.lumina-capture-review__editor')?.value || '').includes('E2E_CAPTURE_REFINE_TAG');

				const restoreBtn = studioPanel.querySelector('.lumina-capture-refine-meta button');
				restoreBtn?.click();
				await new Promise((r) => setTimeout(r, 150));
				const restoredOk = (studioPanel.querySelector('.lumina-capture-review__editor')?.value || '').includes('E2E Captured Note');

				// 저장 -> 저장 후 본문 수정 -> unsaved badge 확인 -> 업데이트 저장 -> Undo
				studioPanel.querySelector('.lumina-capture-save-btn')?.click();
				const svDead = Date.now() + 5000;
				while (Date.now() < svDead) {
					if (studioPanel.querySelector('.lumina-capture-saved-banner')) break;
					await new Promise((r) => setTimeout(r, 100));
				}

				const editAfterSave = studioPanel.querySelector('.lumina-capture-review__editor');
				editAfterSave.value = editAfterSave.value + '\\n\\nE2E_POST_SAVE_UPDATE';
				editAfterSave.dispatchEvent(new Event('input', { bubbles: true }));
				await new Promise((r) => setTimeout(r, 150));
				const hasUnsavedBadge = Boolean(studioPanel.querySelector('.lumina-capture-unsaved-badge'));

				studioPanel.querySelector('.lumina-capture-save-btn')?.click();
				await new Promise((r) => setTimeout(r, 400));
				const outFiles = app.vault.getMarkdownFiles().filter((f) => f.path.startsWith(outDir + '/'));
				const updatedDiskContent = outFiles[0] ? await app.vault.read(outFiles[0]) : '';
				const updatedSavedOk = updatedDiskContent.includes('E2E_POST_SAVE_UPDATE');

				const bannerBtns = studioPanel.querySelectorAll('.lumina-capture-saved-banner__actions button');
				bannerBtns[bannerBtns.length - 1]?.click();
				const unDead = Date.now() + 4000;
				while (Date.now() < unDead) {
					if (!studioPanel.querySelector('.lumina-capture-saved-banner')) break;
					await new Promise((r) => setTimeout(r, 100));
				}
				const cleanedByUndo = app.vault.getMarkdownFiles().filter((f) => f.path.startsWith(outDir + '/')).length === 0;

				return {
					success:
						unlockedInPro &&
						generatedOk &&
						renderedOk &&
						fmInvalidDetected &&
						fmRecovered &&
						refinedOk &&
						restoredOk &&
						hasUnsavedBadge &&
						updatedSavedOk &&
						cleanedByUndo,
					unlockedInPro,
					generatedOk,
					renderedOk,
					fmInvalidDetected,
					fmRecovered,
					refinedOk,
					restoredOk,
					hasUnsavedBadge,
					updatedSavedOk,
					cleanedByUndo,
				};
			})()`);

			reporter.record(
				'Source-to-Note Pro Synthesize: 21p+DOCX, Preview, YAML Guard, Refine/Restore, Update & Undo',
				Boolean(synthRes?.success),
				JSON.stringify(synthRes),
				Date.now() - tSynth,
			);
		} catch (err) {
			reporter.record('Source-to-Note Pro Synthesize: 21p+DOCX, Preview, YAML Guard, Refine/Restore, Update & Undo', false, err.message, Date.now() - tSynth);
		}

		// 3. Pro 개별 배치(batch) 생성 + 일괄 저장 + MOC 역링크 승인 반영
		const tBatchMoc = Date.now();
		try {
			const batchMocRes = await client.evaluate(`(async () => {
				const lumina = app.plugins.plugins['lumina'];
				const outDir = ${JSON.stringify(CAPTURE_OUT_DIR)};
				const studioPanel = document.querySelector('.lumina-capture-panel.is-studio');
				if (!studioPanel) return { success: false, reason: 'Studio panel missing' };

				// MOC 대상 노트 생성 및 타겟 등록
				const mocFile = await app.vault.create(${JSON.stringify(CAPTURE_MOC_NOTE)}, '# Capture E2E MOC\\n\\n## Related Captures\\n');

				// Batch 모드 전환
				const batchToggleBtns = studioPanel.querySelectorAll('.lumina-capture-batch-toggle .lumina-capture-tab-btn');
				batchToggleBtns[1]?.click();
				await new Promise((r) => setTimeout(r, 100));

				studioPanel.querySelector('.lumina-capture-generate-btn')?.click();
				const gDead = Date.now() + 14000;
				while (Date.now() < gDead) {
					const tabs = studioPanel.querySelectorAll('.lumina-capture-batch-tabs .lumina-capture-tab-btn');
					if (tabs.length === 2 && studioPanel.querySelector('.lumina-capture-review__editor')) break;
					await new Promise((r) => setTimeout(r, 120));
				}

				const batchTabs = studioPanel.querySelectorAll('.lumina-capture-batch-tabs .lumina-capture-tab-btn');
				const batchTabCount = batchTabs.length;
				batchTabs[1]?.click();
				await new Promise((r) => setTimeout(r, 150));

				// Save All 실행
				const ctrl = lumina.sourceCaptureManager.getController();
				await ctrl.saveAllBatchDrafts();
				const savedBatchFiles = app.vault.getMarkdownFiles().filter((f) => f.path.startsWith(outDir + '/'));

				// MOC 타겟 추가 후 역링크 적용 + ChatView 인라인 승인 클릭
				ctrl.addMocTarget(mocFile, 'Related Captures');
				await new Promise((r) => setTimeout(r, 150));

				app.commands.executeCommandById('lumina:open-chat');
				await new Promise((r) => setTimeout(r, 250));

				let mocFinished = false;
				const mocPromise = ctrl.applySelectedMocBacklinks().then(() => {
					mocFinished = true;
				});

				const appDead = Date.now() + 6000;
				let approvedCount = 0;
				while (!mocFinished && Date.now() < appDead) {
					const card = document.querySelector('.lumina-inline-approval-card');
					const acceptBtn = card?.querySelector('button.mod-cta');
					if (acceptBtn) {
						acceptBtn.click();
						approvedCount += 1;
						await new Promise((r) => setTimeout(r, 200));
					} else {
						await new Promise((r) => setTimeout(r, 100));
					}
				}
				await mocPromise;

				const mocAfter = await app.vault.read(mocFile);
				const hasFirstLink = savedBatchFiles[0] ? mocAfter.includes('[[' + savedBatchFiles[0].basename + ']]') : false;

				return {
					success: batchTabCount === 2 && savedBatchFiles.length === 2 && approvedCount >= 1 && hasFirstLink,
					batchTabCount,
					savedCount: savedBatchFiles.length,
					approvedCount,
					hasFirstLink,
				};
			})()`);

			reporter.record(
				'Source-to-Note Pro Batch & MOC Backlinks: 2 Draft Tabs, Save All & HITL Approval',
				Boolean(batchMocRes?.success),
				JSON.stringify(batchMocRes),
				Date.now() - tBatchMoc,
			);
		} catch (err) {
			reporter.record('Source-to-Note Pro Batch & MOC Backlinks: 2 Draft Tabs, Save All & HITL Approval', false, err.message, Date.now() - tBatchMoc);
		}
	});
}

/**
 * 모바일 환경에서 Source-to-Note Studio 3탭 UI, 가로 오버플로 0 및 Freemium 잠금 검증.
 */
export async function runMobileCaptureChecks(client, _input, reporter, _mockServer, mode) {
	const tMob = Date.now();
	try {
		const pages21 = Array.from({ length: 21 }, (_, idx) => `Mobile 21p Page ${idx + 1}`);
		const pdf21Bytes = Array.from(buildMinimalPdfBytes(pages21));

		const mobRes = await client.evaluate(`(async () => {
			const lumina = app.plugins.plugins['lumina'];
			const folder = ${JSON.stringify(CAPTURE_DIR)};
			if (!app.vault.getAbstractFileByPath(folder)) await app.vault.createFolder(folder);
			const pdf21File = await app.vault.createBinary(folder + '/mobile_21p.pdf', new Uint8Array(${JSON.stringify(pdf21Bytes)}).buffer);

			const ctrl = await lumina.ensureSourceCaptureManager().then((m) => m?.getController?.());
			ctrl?.resetSession?.();
			if (ctrl) await ctrl.addVaultFile(pdf21File);

			app.workspace.getLeavesOfType('lumina-source-capture').forEach((l) => l.detach());
			app.commands.executeCommandById('lumina:open-source-capture-studio');

			const dead = Date.now() + 4000;
			while (Date.now() < dead) {
				if (document.querySelector('.lumina-capture-panel.is-studio.is-mobile')) break;
				await new Promise((r) => setTimeout(r, 100));
			}
			const panel = document.querySelector('.lumina-capture-panel.is-studio.is-mobile');
			if (!panel) return { success: false, reason: 'Mobile studio panel did not mount' };

			const pWait = Date.now() + 5000;
			while (Date.now() < pWait) {
				if (!panel.querySelector('.lumina-capture-source-card .lumina-capture-spinner')) break;
				await new Promise((r) => setTimeout(r, 100));
			}

			const tabBtns = panel.querySelectorAll('.lumina-capture-mobile-tabs .lumina-capture-tab-btn');
			const overflowChecks = [];
			for (let i = 0; i < tabBtns.length; i++) {
				tabBtns[i].click();
				await new Promise((r) => setTimeout(r, 150));
				overflowChecks.push(panel.scrollWidth <= panel.clientWidth + 4);
			}
			tabBtns[0]?.click();
			await new Promise((r) => setTimeout(r, 100));

			const isFreemium = ${JSON.stringify(mode === 'freemium')};
			const hasProChip = Boolean(panel.querySelector('.lumina-capture-pro-chip'));
			const hasLockBadge = Boolean(panel.querySelector('.lumina-capture-source-card.is-locked .lumina-capture-lock-badge'));
			const tierCheckOk = isFreemium ? (hasProChip && hasLockBadge) : !hasProChip;

			app.workspace.getLeavesOfType('lumina-source-capture').forEach((l) => l.detach());
			ctrl?.resetSession?.();
			const dir = app.vault.getAbstractFileByPath(folder);
			if (dir) await app.vault.delete(dir, true);

			return {
				success: tabBtns.length === 3 && overflowChecks.every(Boolean) && tierCheckOk,
				tabCount: tabBtns.length,
				overflowChecks,
				isFreemium,
				hasProChip,
				hasLockBadge,
			};
		})()`);

		reporter.record(
			`Mobile Source-to-Note (${mode}): 3-Tab Switch, Zero Overflow & Tier Gate`,
			Boolean(mobRes?.success),
			JSON.stringify(mobRes),
			Date.now() - tMob,
		);
	} catch (err) {
		reporter.record(`Mobile Source-to-Note (${mode}): 3-Tab Switch, Zero Overflow & Tier Gate`, false, err.message, Date.now() - tMob);
	} finally {
		await cleanupCaptureArtifacts(client).catch(() => {});
	}
}
