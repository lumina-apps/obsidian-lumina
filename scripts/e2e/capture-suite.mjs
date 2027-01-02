/**
 * Source-to-Note (source-capture) 도메인 전용 E2E 테스트 스위트 (CDP).
 * - Freemium 잠금(CaptureSettingsSection, SSRF 차단, 2p 무료 Happy Path, 21p PDF/DOCX/다중소스/Pro 템플릿 잠금)
 * - Pro 워크플로(Studio 탭 진입, 컨텍스트 메뉴, 다중 소스 합성·검수·재정리·프론트매터·저장·Undo,
 *   개별 배치 생성 및 MOC 역링크 승인 반영)
 * - 모바일(Freemium/Pro) 3탭 전환 및 가로 오버플로 0 검증
 */

import {
	buildMinimalDocxBytes,
	buildMinimalEpubBytes,
	buildMinimalPdfBytes,
	buildMinimalPptxBytes,
} from './fixture-helpers.mjs';
import { dismissObsidianNotices, physicalClick } from './click-helpers.mjs';

const CAPTURE_DIR = '__lumina_e2e_capture__';
const CAPTURE_OUT_DIR = '__lumina_e2e_capture_out__';
const CAPTURE_ROUTED_DIR = '__lumina_e2e_capture_routed__';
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
			${JSON.stringify(CAPTURE_ROUTED_DIR)},
			${JSON.stringify(CAPTURE_MOC_NOTE)},
		];
		for (const p of paths) {
			const f = app.vault.getAbstractFileByPath(p);
			if (f) {
				try { await app.vault.delete(f, true); } catch {}
			}
		}

		// E2E 모크/픽스처로 생성된 캡처 노트가 있다면 선별 정리
		for (const f of app.vault.getMarkdownFiles()) {
			if (
				f.path.startsWith(${JSON.stringify(CAPTURE_OUT_DIR + '/')}) ||
				f.path.startsWith(${JSON.stringify(CAPTURE_ROUTED_DIR + '/')})
			) {
				try { await app.vault.delete(f, true); } catch {}
			}
		}
	})()`);
}

/**
 * 팝아웃 설정 창 등이 활성 창으로 남아 모달이 다른 document에 렌더링되는 것을 막기 위해 메인 창 컨텍스트로 복원합니다.
 */
async function ensureMainWindowContext(client) {
	return client.evaluate(`(async () => {
		try { app.setting?.close?.(); } catch (e) {}
		try { window.focus(); } catch (e) {}
		await new Promise((r) => setTimeout(r, 250));
		return typeof activeDocument === 'undefined' || activeDocument === document;
	})()`).catch(() => false);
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
			id: 'e2e-mock-prov',
			type: 'custom',
			name: 'E2E Capture Mock',
			baseUrl: ${JSON.stringify(mockServer.url)},
			credential: 'e2e-mock-key',
			availableModels: ${JSON.stringify(mockServer.availableModels)},
			isVerified: true,
			useNativeTools: false,
		};
		const filtered = (lumina.settings.connections.providers || []).filter((p) => p.id !== 'e2e-mock-prov');
		lumina.settings.connections.providers = [mockProv, ...filtered];
		lumina.settings.connections.taskProviderId = 'e2e-mock-prov';
		lumina.settings.connections.taskModelId = 'mock-model-a';
		lumina.settings.sourceCapture = {
			...(lumina.settings.sourceCapture || {}),
			defaultFolder: ${JSON.stringify(CAPTURE_OUT_DIR)},
			defaultTemplate: 'summary',
			autoWikiLink: true,
			llmProviderId: 'e2e-mock-prov',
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
	await ensureMainWindowContext(client);

	await withCaptureMockEnvironment(client, mockServer, async () => {
		// 1. CaptureSettingsSection: 리본 토글 & Pro 템플릿 잠금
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
					// 1) Misc 탭(마지막 탭) 리본 칩에서 capture 리본 토글 확인
					navBtns[navBtns.length - 1]?.click();
					await new Promise((r) => setTimeout(r, 250));

					let ribbonToggleOk = false;
					const captureChip = container?.querySelector('button.lumina-ribbon-chip[data-ribbon-chip="capture"]');
					if (captureChip) {
						const wasVisible = Boolean(lumina.captureRibbonEl);
						captureChip.click();
						await new Promise((r) => setTimeout(r, 150));
						const afterToggle = Boolean(lumina.captureRibbonEl);
						captureChip.click();
						await new Promise((r) => setTimeout(r, 150));
						ribbonToggleOk = afterToggle === !wasVisible && Boolean(lumina.captureRibbonEl) === wasVisible;
					}

					// 2) Workflows 탭(index 4) Source Capture 아코디언 내 Pro 배지 및 템플릿 잠금 확인
					navBtns[4]?.click();
					await new Promise((r) => setTimeout(r, 250));

					const captureCard = Array.from(container?.querySelectorAll('details.lumina-accordion-card') || [])
						.find((el) => {
							const txt = el.querySelector('summary')?.textContent || '';
							return txt.toLowerCase().includes('source') || txt.includes('소스');
						});

					if (captureCard) {
						if (!captureCard.hasAttribute('open')) {
							captureCard.querySelector('summary')?.click();
							await new Promise((r) => setTimeout(r, 150));
						}

						const proBadges = captureCard.querySelectorAll('.lumina-pro-badge-inline')?.length || 0;
						const templateSelect = Array.from(captureCard.querySelectorAll('select'))
							.find((sel) => Array.from(sel.options).some((o) => o.value === 'paper')) || null;

						doc.querySelectorAll('.notice').forEach((n) => n.remove());
						let templateLockedOk = false;
						if (templateSelect) {
							const beforeTplValue = templateSelect.value;
							templateSelect.value = 'paper';
							templateSelect.dispatchEvent(new Event('change', { bubbles: true }));
							await new Promise((r) => setTimeout(r, 200));
							const rolledBack = templateSelect.value === beforeTplValue && beforeTplValue !== 'paper';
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
						return { success: ribbonToggleOk && templateLockedOk && proBadges >= 2, ribbonToggleOk, templateLockedOk, proBadges };
					}

					return { success: false, reason: 'CaptureSettingsSection accordion not found', ribbonToggleOk };
				} finally {
					app.setting.close();
				}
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

				// Studio 탭 열기
				app.commands.executeCommandById('lumina:open-source-capture');
				const mDead = Date.now() + 4000;
				while (Date.now() < mDead) {
					if (document.querySelector('.lumina-capture-panel.is-studio')) break;
					await new Promise((r) => setTimeout(r, 80));
				}
				const modalPanel = document.querySelector('.lumina-capture-panel.is-studio');
				if (!modalPanel) return { success: false, reason: 'SourceCaptureView did not mount' };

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
				const ssrfNoticeTexts = Array.from(document.querySelectorAll('.notice')).map((n) => (n.textContent || '').trim());
				const ssrfNotice = ssrfNoticeTexts.some((txt) => /127\\.0\\.0\\.1|private|local|localhost|ssrf|block|사설|로컬|차단|허용되지/i.test(txt));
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
				await new Promise((r) => setTimeout(r, 80));
				modalPanel.querySelector('.lumina-capture-overwrite-confirm__ok')?.click();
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
				const savedFileBody = outFilesAfterSave[0] ? await app.vault.read(outFilesAfterSave[0]) : '';
				const savedExists = outFilesAfterSave.length === 1 && savedFileBody.includes('Lumina Free Capture Page 1');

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
				const modalPanel = document.querySelector('.lumina-capture-panel.is-studio');
				const tplSel = modalPanel?.querySelector('#capture-template-select');
				if (!modalPanel || !tplSel) return { success: false, reason: 'Studio panel closed unexpectedly' };
				tplSel.value = 'summary';
				tplSel.dispatchEvent(new Event('change', { bubbles: true }));
				await new Promise((r) => setTimeout(r, 80));

				modalPanel.querySelector('.lumina-capture-generate-btn')?.click();
				await new Promise((r) => setTimeout(r, 80));
				modalPanel.querySelector('.lumina-capture-overwrite-confirm__ok')?.click();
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
				const panel = document.querySelector('.lumina-capture-panel.is-studio');
				if (!panel) return { success: false, reason: 'Studio panel missing' };

				const d21 = Date.now() + 6000;
				while (Date.now() < d21) {
					const card = panel.querySelector('.lumina-capture-source-card');
					const spinner = card?.querySelector('.lumina-capture-spinner');
					if (card && !spinner) break;
					await new Promise((r) => setTimeout(r, 100));
				}
				const pdf21Locked = Boolean(panel.querySelector('.lumina-capture-source-card.is-locked .lumina-capture-lock-badge'));

				// 2) DOCX 추가 -> 문서 타입 잠금 + 3번째 소스(free_2p.pdf) 추가 -> 다중 소스 개수 잠금(FREE_MAX_CAPTURE_SOURCES=2) + batch 모드 토글 차단
				await ctrl.addVaultFile(docxFile);
				await ctrl.addVaultFile(pdf2File);
				await new Promise((r) => setTimeout(r, 300));
				const totalCardsCount = panel.querySelectorAll('.lumina-capture-source-card').length;
				const lockedCardsCount = panel.querySelectorAll('.lumina-capture-source-card.is-locked').length;
				const multiSourceLocked = totalCardsCount === 3 && lockedCardsCount === 3;

				document.querySelectorAll('.notice').forEach((n) => n.remove());
				const batchToggleBtns = panel.querySelectorAll('.lumina-capture-batch-toggle .lumina-capture-tab-btn');
				batchToggleBtns[1]?.click();
				await new Promise((r) => setTimeout(r, 200));
				const batchLockedModal =
					!!document.querySelector('.lumina-pro-upgrade-modal') ||
					!!document.querySelector('.notice .lumina-pro-notice-link');
				document.querySelectorAll('.lumina-pro-upgrade-modal__close-btn').forEach((b) => b.click());
				document.querySelectorAll('.notice').forEach((n) => n.remove());

				// 3) 잠기지 않은 무료 소스(2p PDF)만 단독으로 둔 상태에서 Pro 템플릿 잠금 가드를 분리 검증
				ctrl.resetSession();
				await ctrl.addVaultFile(pdf2File);
				const dFree = Date.now() + 5000;
				while (Date.now() < dFree) {
					const cards = panel.querySelectorAll('.lumina-capture-source-card');
					const spinner = panel.querySelector('.lumina-capture-source-card .lumina-capture-spinner');
					if (cards.length === 1 && !spinner) break;
					await new Promise((r) => setTimeout(r, 100));
				}
				const freeSourceUnlocked =
					panel.querySelectorAll('.lumina-capture-source-card').length === 1 &&
					panel.querySelectorAll('.lumina-capture-source-card.is-locked').length === 0;

				const tplSel = panel.querySelector('#capture-template-select');
				const beforeTpl = tplSel.value;
				tplSel.value = 'paper';
				tplSel.dispatchEvent(new Event('change', { bubbles: true }));
				await new Promise((r) => setTimeout(r, 200));
				const previewShown = tplSel.value === 'paper';
				document.querySelectorAll('.notice').forEach((n) => n.remove());
				panel.querySelector('.lumina-capture-generate-btn')?.click();
				await new Promise((r) => setTimeout(r, 250));
				const upgradePrompted =
					!!document.querySelector('.lumina-pro-upgrade-modal') ||
					!!document.querySelector('.notice .lumina-pro-notice-link');
				const noGenerationStarted =
					!panel.querySelector('.lumina-capture-run-bar .lumina-capture-progress-row') &&
					!panel.querySelector('.lumina-capture-review__editor');
				document.querySelectorAll('.lumina-pro-upgrade-modal__close-btn').forEach((b) => b.click());
				document.querySelectorAll('.notice').forEach((n) => n.remove());
				// 미리보기 해제(원래 템플릿으로 복귀)
				tplSel.value = beforeTpl;
				tplSel.dispatchEvent(new Event('change', { bubbles: true }));
				await new Promise((r) => setTimeout(r, 150));
				const restored = tplSel.value === beforeTpl;
				const tplLocked = freeSourceUnlocked && beforeTpl !== 'paper' && previewShown && upgradePrompted && noGenerationStarted && restored;

				// 4) 1번 소스가 정상(2p PDF), 2번 소스가 잠긴 상태에서 runFirstOnlyBtn 노출 확인
				ctrl.resetSession();
				await ctrl.addVaultFile(pdf2File);
				await ctrl.addVaultFile(pdf21File);
				const dWait = Date.now() + 5000;
				while (Date.now() < dWait) {
					const cards = panel.querySelectorAll('.lumina-capture-source-card');
					const spinner = panel.querySelector('.lumina-capture-source-card .lumina-capture-spinner');
					if (cards.length === 2 && !spinner) break;
					await new Promise((r) => setTimeout(r, 100));
				}
				const runActionsBtns = panel.querySelectorAll('.lumina-capture-run-actions button');
				const hasFirstOnlyBtn = runActionsBtns.length >= 2;

				// Studio 탭 정리
				app.workspace.getLeavesOfType('lumina-source-capture').forEach((l) => l.detach());

				return {
					success: pdf21Locked && multiSourceLocked && batchLockedModal && tplLocked && hasFirstOnlyBtn,
					pdf21Locked,
					totalCardsCount,
					lockedCardsCount,
					multiSourceLocked,
					freeSourceUnlocked,
					batchLockedModal,
					tplLocked,
					previewShown,
					upgradePrompted,
					noGenerationStarted,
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

		// 4. Freemium MCP 도구(extract_source_content / capture_sources_to_note) 미노출 격리 검증
		const tFreeMcp = Date.now();
		try {
			const freeMcpRes = await client.evaluate(`(async () => {
				const lumina = app.plugins.plugins['lumina'];
				const tools = lumina?.mcpManager?.getAllTools?.() ?? [];
				const names = tools.map((t) => t.name);
				const localServerHealthy = names.length > 0 && names.includes('read_note');
				const hasExtractTool = names.includes('extract_source_content');
				const hasCaptureTool = names.includes('capture_sources_to_note');
				const directExtractBlocked = localServerHealthy
					? Boolean((await lumina.mcpManager.callTool('__lumina_local__', 'extract_source_content', { source: 'dummy.pdf' }))?.isError)
					: false;
				const directCaptureBlocked = localServerHealthy
					? Boolean((await lumina.mcpManager.callTool('__lumina_local__', 'capture_sources_to_note', { sources: ['dummy.pdf'] }))?.isError)
					: false;
				return {
					success: localServerHealthy && !hasExtractTool && !hasCaptureTool && directExtractBlocked && directCaptureBlocked,
					localServerHealthy,
					toolCount: names.length,
					hasExtractTool,
					hasCaptureTool,
					directExtractBlocked,
					directCaptureBlocked,
				};
			})()`);

			reporter.record(
				'Freemium Source-to-Note MCP Isolation: Pro Capture Tools Hidden',
				Boolean(freeMcpRes?.success),
				JSON.stringify(freeMcpRes),
				Date.now() - tFreeMcp,
			);
		} catch (err) {
			reporter.record('Freemium Source-to-Note MCP Isolation: Pro Capture Tools Hidden', false, err.message, Date.now() - tFreeMcp);
		}
	});

	void tSuite;
}

/**
 * Pro 티어 Source-to-Note 전체 파이프라인 E2E 검증.
 */
export async function runCaptureProSuite(client, input, reporter, mockServer) {
	reporter.startSuite('Source-to-Note / Capture Studio (Pro)');
	await cleanupCaptureArtifacts(client);
	await ensureMainWindowContext(client);

	await withCaptureMockEnvironment(client, mockServer, async () => {
		// 1. Studio 탭 진입 & file-menu / editor-menu 진입점 검증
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
				const hasFileMenu = fileMenuItems.some((t) => /capture|source|노트화|캡처|소스/i.test(t));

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

				// Studio 탭 직접 오픈 -> PDF 추가 후 큐 유지 확인
				app.workspace.getLeavesOfType('lumina-source-capture').forEach((l) => l.detach());
				const cmdExecOk = app.commands.executeCommandById('lumina:open-source-capture');
				const sDead = Date.now() + 4000;
				while (Date.now() < sDead) {
					if (document.querySelector('.lumina-capture-panel.is-studio')) break;
					await new Promise((r) => setTimeout(r, 80));
				}
				const ctrl = lumina.sourceCaptureManager.getController();
				ctrl.resetSession();
				await ctrl.addVaultFile(pdfFile);
				await new Promise((r) => setTimeout(r, 250));

				const studioPanel = document.querySelector('.lumina-capture-panel.is-studio');
				const keptQueueCount = studioPanel?.querySelectorAll('.lumina-capture-source-card')?.length || 0;
				const success = hasFileMenu && hasEditorUrlMenu && Boolean(studioPanel) && keptQueueCount === 1;
				const diag = success ? undefined : {
					cmdExecOk,
					studioLeaves: app.workspace.getLeavesOfType('lumina-source-capture').length,
				};

				return {
					success,
					hasFileMenu,
					hasEditorUrlMenu,
					hasStudio: Boolean(studioPanel),
					keptQueueCount,
					...(diag ? { diag } : {}),
				};
			})()`);

			reporter.record(
				'Source-to-Note Entry Points: Context Menus & Studio Tab Open',
				Boolean(entryRes?.success),
				JSON.stringify(entryRes),
				Date.now() - tEntry,
			);
		} catch (err) {
			reporter.record('Source-to-Note Entry Points: Context Menus & Studio Tab Open', false, err.message, Date.now() - tEntry);
		}

		// 1-B. PDF 뷰어 헤더 액션 버튼(.lumina-capture-pdf-action) 주입·중복 방지·클릭 연동 검증
		const tPdfAction = Date.now();
		try {
			const pdfSetup = await client.evaluate(`(async () => {
				const lumina = app.plugins.plugins['lumina'];
				const folder = ${JSON.stringify(CAPTURE_DIR)};
				const pdfFile = app.vault.getAbstractFileByPath(folder + '/pro_2p.pdf');
				if (!pdfFile) return { success: false, reason: 'pro_2p.pdf missing' };

				const pdfLeaf = app.workspace.getLeaf(true);
				window.__luminaE2ECapturePdfLeaf = pdfLeaf;
				await pdfLeaf.openFile(pdfFile);
				const vDead = Date.now() + 4000;
				while (Date.now() < vDead) {
					if (pdfLeaf.view?.getViewType?.() === 'pdf' && pdfLeaf.view?.containerEl?.querySelector('.lumina-capture-pdf-action')) {
						break;
					}
					await new Promise((r) => setTimeout(r, 100));
				}

				const countBefore = pdfLeaf.view?.containerEl?.querySelectorAll('.lumina-capture-pdf-action')?.length || 0;
				lumina.eventManager?.syncPdfViewActions?.();
				app.workspace.trigger('layout-change');
				await new Promise((r) => setTimeout(r, 150));
				const countAfter = pdfLeaf.view?.containerEl?.querySelectorAll('.lumina-capture-pdf-action')?.length || 0;

				app.workspace.getLeavesOfType('lumina-source-capture').forEach((l) => l.detach());
				await new Promise((r) => setTimeout(r, 120));
				const ctrl = lumina.sourceCaptureManager?.getController?.();
				ctrl?.resetSession?.();
				return {
					ready: Boolean(pdfLeaf.view?.containerEl?.querySelector('.lumina-capture-pdf-action')),
					countBefore,
					countAfter,
				};
			})()`);

			let pdfActionRes = { success: false, reason: pdfSetup?.reason || 'PDF action button missing' };
			try {
				if (pdfSetup?.ready) {
					await physicalClick(client, input, '.lumina-capture-pdf-action');
					pdfActionRes = await client.evaluate(`(async () => {
						const sDead = Date.now() + 4000;
						let studioMounted = false;
						let queuedCards = 0;
						while (Date.now() < sDead) {
							const panel = document.querySelector('.lumina-capture-panel.is-studio');
							if (panel) {
								studioMounted = true;
								queuedCards = panel.querySelectorAll('.lumina-capture-source-card').length;
								if (queuedCards >= 1) break;
							}
							await new Promise((r) => setTimeout(r, 100));
						}
						const countBefore = ${JSON.stringify(pdfSetup.countBefore)};
						const countAfter = ${JSON.stringify(pdfSetup.countAfter)};
						return {
							success: countBefore === 1 && countAfter === 1 && studioMounted && queuedCards >= 1,
							countBefore,
							countAfter,
							studioMounted,
							queuedCards,
						};
					})()`);
				}
			} finally {
				await client.evaluate(`(() => {
					try { window.__luminaE2ECapturePdfLeaf?.detach?.(); } catch {}
					delete window.__luminaE2ECapturePdfLeaf;
				})()`).catch(() => {});
			}

			reporter.record(
				'Source-to-Note PDF Header Action: Inject, Deduplicate & Open Studio',
				Boolean(pdfActionRes?.success),
				JSON.stringify(pdfActionRes),
				Date.now() - tPdfAction,
			);
		} catch (err) {
			reporter.record('Source-to-Note PDF Header Action: Inject, Deduplicate & Open Studio', false, err.message, Date.now() - tPdfAction);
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

				// Pro 전용 템플릿('paper') 선택 후 합성 생성
				const tplSel = studioPanel.querySelector('#capture-template-select');
				tplSel.value = 'paper';
				tplSel.dispatchEvent(new Event('change', { bubbles: true }));
				await new Promise((r) => setTimeout(r, 80));

				studioPanel.querySelector('.lumina-capture-generate-btn')?.click();
				await new Promise((r) => setTimeout(r, 80));
				studioPanel.querySelector('.lumina-capture-overwrite-confirm__ok')?.click();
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
				studioPanel.querySelector('.lumina-capture-refine-toggle')?.click();
				await new Promise((r) => setTimeout(r, 100));
				const refineInput = studioPanel.querySelector('.lumina-capture-refine-input');
				const refineApplyBtn = studioPanel.querySelector('.lumina-capture-refine-apply');
				if (refineInput) {
					refineInput.value = 'E2E_CAPTURE_REFINE_TAG';
					refineInput.dispatchEvent(new Event('input', { bubbles: true }));
					await new Promise((r) => setTimeout(r, 60));
				}
				refineApplyBtn?.click();

				const rDead = Date.now() + 10000;
				while (Date.now() < rDead) {
					const val = studioPanel.querySelector('.lumina-capture-review__editor')?.value || '';
					if (val.includes('E2E_CAPTURE_REFINE_TAG')) break;
					await new Promise((r) => setTimeout(r, 100));
				}
				const refinedOk = (studioPanel.querySelector('.lumina-capture-review__editor')?.value || '').includes('E2E_CAPTURE_REFINE_TAG');

				const restoreBtn = studioPanel.querySelector('.lumina-capture-refine-toggle-bar button.lumina-capture-btn-sm');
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

		// 3. Pro 개별 배치(batch) 생성 + CaptureLinkReviewPane UI 검수 + 일괄 저장/MOC 역링크 UI 버튼 클릭 반영
		const tBatchMoc = Date.now();
		try {
			const batchMocRes = await client.evaluate(`(async () => {
				const lumina = app.plugins.plugins['lumina'];
				const folder = ${JSON.stringify(CAPTURE_DIR)};
				const outDir = ${JSON.stringify(CAPTURE_OUT_DIR)};
				const studioPanel = document.querySelector('.lumina-capture-panel.is-studio');
				if (!studioPanel) return { success: false, reason: 'Studio panel missing' };

				// 시맨틱 추천(META) 매칭용 참조 노트 + MOC 대상 노트 2개 생성
				const refNotePath = folder + '/Knowledge Summary Takeaways.md';
				if (!app.vault.getAbstractFileByPath(refNotePath)) {
					await app.vault.create(refNotePath, '# Knowledge Summary Takeaways\\n\\nCross-linked knowledge summary.');
				}
				const mocFile = await app.vault.create(${JSON.stringify(CAPTURE_MOC_NOTE)}, '# Capture E2E MOC\\n\\n## Related Captures\\n');
				const extraMocFile = await app.vault.create(folder + '/extra_moc.md', '# Extra MOC\\n');

				// Batch 모드 전환
				const batchToggleBtns = studioPanel.querySelectorAll('.lumina-capture-batch-toggle .lumina-capture-tab-btn');
				batchToggleBtns[1]?.click();
				await new Promise((r) => setTimeout(r, 100));

				studioPanel.querySelector('.lumina-capture-generate-btn')?.click();
				await new Promise((r) => setTimeout(r, 80));
				studioPanel.querySelector('.lumina-capture-overwrite-confirm__ok')?.click();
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

				// CaptureLinkReviewPane 탭 전환: 추천 링크 체크박스 토글 + MOC 행 UI 입력/삭제
				const reviewTabs = studioPanel.querySelectorAll('.lumina-capture-review__tabs .lumina-capture-tab-btn');
				reviewTabs[2]?.click();
				await new Promise((r) => setTimeout(r, 150));
				const linkPane = studioPanel.querySelector('.lumina-capture-link-review');
				const linkCards = Array.from(linkPane?.querySelectorAll('.lumina-capture-link-card') || []);
				const targetCard =
					linkCards.find((c) => (c.textContent || '').includes('Knowledge Summary Takeaways')) ||
					linkCards[0] ||
					null;
				const toggledLinkToken = targetCard?.querySelector('.lumina-capture-link-card__title')?.textContent?.trim() || '[[Knowledge Summary Takeaways]]';
				let linkToggleOk = false;
				if (targetCard) {
					const cb = targetCard.querySelector('input[type="checkbox"]');
					if (cb) {
						const wasChecked = cb.checked;
						cb.click();
						await new Promise((r) => setTimeout(r, 80));
						const toggled = cb.checked === !wasChecked;
						if (!cb.checked) {
							cb.click();
							await new Promise((r) => setTimeout(r, 80));
						}
						linkToggleOk = toggled && cb.checked;
					}
				}

				// MOC 대상 2건 등록 -> 섹션 헤딩 UI 입력 + 2번째 행 UI 삭제 버튼 클릭
				const ctrl = lumina.sourceCaptureManager.getController();
				ctrl.addMocTarget(mocFile);
				ctrl.addMocTarget(extraMocFile);
				await new Promise((r) => setTimeout(r, 150));

				const mocRowsBefore = Array.from(linkPane?.querySelectorAll('.lumina-capture-moc-row') || []);
				const secInput = mocRowsBefore[0]?.querySelector('.lumina-capture-moc-row__section');
				if (secInput) {
					secInput.value = 'Related Captures';
					secInput.dispatchEvent(new Event('input', { bubbles: true }));
					await new Promise((r) => setTimeout(r, 80));
				}
				const extraRemoveBtn = mocRowsBefore[1]?.querySelector('.lumina-capture-moc-row__remove');
				extraRemoveBtn?.click();
				await new Promise((r) => setTimeout(r, 100));
				const mocRowsAfterRemove = linkPane?.querySelectorAll('.lumina-capture-moc-row')?.length || 0;
				const mocUiOk = mocRowsBefore.length === 2 && mocRowsAfterRemove === 1;

				// 본문 탭 복귀 후 UI Save All 버튼 직접 클릭
				reviewTabs[0]?.click();
				await new Promise((r) => setTimeout(r, 120));
				const saveAllBtn = Array.from(studioPanel.querySelectorAll('.lumina-capture-save-actions button'))
					.find((b) => !b.classList.contains('lumina-capture-save-btn'));
				saveAllBtn?.click();
				const sAllDead = Date.now() + 6000;
				while (Date.now() < sAllDead) {
					const files = app.vault.getMarkdownFiles().filter((f) => f.path.startsWith(outDir + '/'));
					if (files.length === 2 && studioPanel.querySelector('.lumina-capture-saved-banner')) break;
					await new Promise((r) => setTimeout(r, 100));
				}
				const savedBatchFiles = app.vault.getMarkdownFiles().filter((f) => f.path.startsWith(outDir + '/'));
				const savedBodies = await Promise.all(savedBatchFiles.map((f) => app.vault.read(f)));
				const hasSemanticLinkInSaved = savedBodies.some((body) => body.includes(toggledLinkToken));

				// ChatView 열고 UI의 Apply MOC Backlinks 버튼 직접 클릭 + 인라인 승인
				app.commands.executeCommandById('lumina:open-chat');
				await new Promise((r) => setTimeout(r, 250));
				const applyMocBtn = studioPanel.querySelector('.lumina-capture-saved-banner__actions button.mod-cta');
				applyMocBtn?.click();

				const appDead = Date.now() + 6000;
				let approvedCount = 0;
				while (Date.now() < appDead) {
					const card = document.querySelector('.lumina-inline-approval-card');
					const acceptBtn = card?.querySelector('button.mod-cta');
					if (acceptBtn) {
						acceptBtn.click();
						approvedCount += 1;
						await new Promise((r) => setTimeout(r, 200));
					} else {
						const mocCur = await app.vault.read(mocFile);
						if (approvedCount >= 1 && savedBatchFiles[0] && mocCur.includes('[[' + savedBatchFiles[0].basename + ']]')) {
							break;
						}
						await new Promise((r) => setTimeout(r, 100));
					}
				}

				const mocAfter = await app.vault.read(mocFile);
				const hasFirstLink = savedBatchFiles[0] ? mocAfter.includes('[[' + savedBatchFiles[0].basename + ']]') : false;

				return {
					success:
						batchTabCount === 2 &&
						linkToggleOk &&
						mocUiOk &&
						Boolean(saveAllBtn) &&
						savedBatchFiles.length === 2 &&
						hasSemanticLinkInSaved &&
						Boolean(applyMocBtn) &&
						approvedCount >= 1 &&
						hasFirstLink,
					batchTabCount,
					linkToggleOk,
					mocUiOk,
					savedCount: savedBatchFiles.length,
					hasSemanticLinkInSaved,
					approvedCount,
					hasFirstLink,
				};
			})()`);

			reporter.record(
				'Source-to-Note Pro Batch, LinkReview UI & MOC Backlinks: Save All & HITL Approval',
				Boolean(batchMocRes?.success),
				JSON.stringify(batchMocRes),
				Date.now() - tBatchMoc,
			);
		} catch (err) {
			reporter.record('Source-to-Note Pro Batch, LinkReview UI & MOC Backlinks: Save All & HITL Approval', false, err.message, Date.now() - tBatchMoc);
		}

		// 4. 커스텀 템플릿(custom): 존재하지 않는 경로 Fail-Fast + 프리뷰 패널 + lumina_folder 폴더 라우팅
		const tCustomTpl = Date.now();
		try {
			const customRes = await client.evaluate(`(async () => {
				const lumina = app.plugins.plugins['lumina'];
				const folder = ${JSON.stringify(CAPTURE_DIR)};
				const routedDir = ${JSON.stringify(CAPTURE_ROUTED_DIR)};
				const outDir = ${JSON.stringify(CAPTURE_OUT_DIR)};
				if (!app.vault.getAbstractFileByPath(routedDir)) await app.vault.createFolder(routedDir);

				const tplPath = folder + '/custom_tpl.md';
				const tplContent = [
					'---',
					'lumina_folder: ' + routedDir,
					'category: e2e-custom',
					'---',
					'# {{title}}',
					'',
					'## Custom Brief',
					'{{summary}}',
				].join('\\n');
				if (!app.vault.getAbstractFileByPath(tplPath)) {
					await app.vault.create(tplPath, tplContent);
				}

				const pdfFile = app.vault.getAbstractFileByPath(folder + '/pro_2p.pdf');
				const ctrl = lumina.sourceCaptureManager.getController();
				ctrl.resetSession();
				await lumina.sourceCaptureManager.openStudioView();
				await ctrl.addVaultFile(pdfFile);

				const studioPanel = document.querySelector('.lumina-capture-panel.is-studio');
				if (!studioPanel) return { success: false, reason: 'Studio panel missing' };

				const pWait = Date.now() + 5000;
				while (Date.now() < pWait) {
					if (!studioPanel.querySelector('.lumina-capture-source-card .lumina-capture-spinner')) break;
					await new Promise((r) => setTimeout(r, 100));
				}

				const tplSel = studioPanel.querySelector('#capture-template-select');
				tplSel.value = 'custom';
				tplSel.dispatchEvent(new Event('change', { bubbles: true }));
				await new Promise((r) => setTimeout(r, 150));

				// A) 존재하지 않는 템플릿 경로 -> Fail-Fast 경고 배너 & 생성 버튼 비활성
				const customInput = studioPanel.querySelector('#capture-custom-tpl-input');
				customInput.value = folder + '/missing_tpl.md';
				customInput.dispatchEvent(new Event('input', { bubbles: true }));
				await new Promise((r) => setTimeout(r, 150));
				const missingWarnShown = Boolean(studioPanel.querySelector('.lumina-capture-custom-tpl-warn'));
				const genBtnDisabledOnMissing = Boolean(studioPanel.querySelector('.lumina-capture-generate-btn')?.disabled);

				// B) 유효 커스텀 템플릿 지정 -> 프리뷰 렌더링 + 생성 + lumina_folder 라우팅 저장
				customInput.value = tplPath;
				customInput.dispatchEvent(new Event('input', { bubbles: true }));
				await new Promise((r) => setTimeout(r, 250));
				const previewEl = studioPanel.querySelector('.lumina-capture-tpl-preview');
				const previewHasCustomPath = Boolean(previewEl?.textContent?.includes('custom_tpl.md'));
				const warnCleared = !studioPanel.querySelector('.lumina-capture-custom-tpl-warn');

				studioPanel.querySelector('.lumina-capture-generate-btn')?.click();
				await new Promise((r) => setTimeout(r, 80));
				studioPanel.querySelector('.lumina-capture-overwrite-confirm__ok')?.click();
				const gDead = Date.now() + 10000;
				while (Date.now() < gDead) {
					if (studioPanel.querySelector('.lumina-capture-review__editor')) break;
					await new Promise((r) => setTimeout(r, 120));
				}

				const beforeOutCount = app.vault.getMarkdownFiles().filter((f) => f.path.startsWith(outDir + '/')).length;
				studioPanel.querySelector('.lumina-capture-save-btn')?.click();
				const svDead = Date.now() + 5000;
				while (Date.now() < svDead) {
					const routedFiles = app.vault.getMarkdownFiles().filter((f) => f.path.startsWith(routedDir + '/'));
					if (routedFiles.length >= 1) break;
					await new Promise((r) => setTimeout(r, 100));
				}

				const routedFiles = app.vault.getMarkdownFiles().filter((f) => f.path.startsWith(routedDir + '/'));
				const afterOutCount = app.vault.getMarkdownFiles().filter((f) => f.path.startsWith(outDir + '/')).length;
				const routedContent = routedFiles[0] ? await app.vault.read(routedFiles[0]) : '';
				const hasMergedCategory = routedContent.includes('category: e2e-custom');

				return {
					success:
						missingWarnShown &&
						genBtnDisabledOnMissing &&
						previewHasCustomPath &&
						warnCleared &&
						routedFiles.length === 1 &&
						afterOutCount === beforeOutCount &&
						hasMergedCategory,
					missingWarnShown,
					genBtnDisabledOnMissing,
					previewHasCustomPath,
					warnCleared,
					routedCount: routedFiles.length,
					hasMergedCategory,
				};
			})()`);

			reporter.record(
				'Source-to-Note Custom Template: Fail-Fast, Preview Pane & lumina_folder Routing',
				Boolean(customRes?.success),
				JSON.stringify(customRes),
				Date.now() - tCustomTpl,
			);
		} catch (err) {
			reporter.record('Source-to-Note Custom Template: Fail-Fast, Preview Pane & lumina_folder Routing', false, err.message, Date.now() - tCustomTpl);
		}

		// 5. 중복 소스 감지(duplicateSourceChecker) + 실행 중 취소(Abort) + 오프라인 실패 수동 복구(needs-manual-input)
		const tDupAbortManual = Date.now();
		try {
			const damRes = await client.evaluate(`(async () => {
				const lumina = app.plugins.plugins['lumina'];
				const folder = ${JSON.stringify(CAPTURE_DIR)};
				const routedDir = ${JSON.stringify(CAPTURE_ROUTED_DIR)};
				const pdfFile = app.vault.getAbstractFileByPath(folder + '/pro_2p.pdf');
				const studioPanel = document.querySelector('.lumina-capture-panel.is-studio');
				if (!studioPanel || !pdfFile) return { success: false, reason: 'Studio or pdfFile missing' };

				// A) 방금 저장된 노트의 metadataCache.frontmatter.source 인덱싱 대기 후 동일 PDF 재추가 -> 중복 배지 확인
				const routedFiles = app.vault.getMarkdownFiles().filter((f) => f.path.startsWith(routedDir + '/'));
				const savedFile = routedFiles[0];
				const mDead = Date.now() + 4000;
				while (savedFile && Date.now() < mDead) {
					const fmSource = app.metadataCache.getFileCache(savedFile)?.frontmatter?.source;
					if (fmSource) break;
					await new Promise((r) => setTimeout(r, 100));
				}

				const ctrl = lumina.sourceCaptureManager.getController();
				ctrl.resetSession();
				await ctrl.addVaultFile(pdfFile);
				const dWait = Date.now() + 5000;
				while (Date.now() < dWait) {
					if (studioPanel.querySelector('.lumina-capture-dup-row')) break;
					await new Promise((r) => setTimeout(r, 100));
				}
				const dupDetected = Boolean(
					studioPanel.querySelector('.lumina-capture-dup-row') &&
					studioPanel.querySelector('.lumina-capture-dup-open'),
				);

				// B) mock-slow 모델로 실행 중 취소(Abort) 검증 (헤더 모델 칩은 읽기 전용이므로 설정으로 전환)
				const tplSel = studioPanel.querySelector('#capture-template-select');
				tplSel.value = 'summary';
				tplSel.dispatchEvent(new Event('change', { bubbles: true }));
				await new Promise((r) => setTimeout(r, 80));

				const origSourceCapture = lumina.settings.sourceCapture
					? { ...lumina.settings.sourceCapture }
					: null;
				const origProviderId = origSourceCapture?.llmProviderId ?? '';
				const origModelId = origSourceCapture?.llmModelId ?? '';

				lumina.settings.sourceCapture = {
					...(origSourceCapture || {}),
					llmProviderId: 'e2e-mock-prov',
					llmModelId: 'mock-slow',
				};
				await lumina.saveSettings();
				const msWait = Date.now() + 2000;
				while (Date.now() < msWait) {
					const chipText = studioPanel.querySelector('.lumina-capture-model-chip__text')?.textContent?.trim();
					if (chipText === 'mock-slow') break;
					await new Promise((r) => setTimeout(r, 50));
				}

				studioPanel.querySelector('.lumina-capture-generate-btn')?.click();
				await new Promise((r) => setTimeout(r, 80));
				studioPanel.querySelector('.lumina-capture-overwrite-confirm__ok')?.click();
				const cDead = Date.now() + 5000;
				let cancelBtn = null;
				while (Date.now() < cDead) {
					cancelBtn = studioPanel.querySelector('.lumina-capture-progress-row button');
					if (cancelBtn) break;
					await new Promise((r) => setTimeout(r, 80));
				}
				const progressShown = Boolean(cancelBtn);
				cancelBtn?.click();

				const aDead = Date.now() + 4000;
				while (Date.now() < aDead) {
					if (!studioPanel.querySelector('.lumina-capture-progress-row')) break;
					await new Promise((r) => setTimeout(r, 80));
				}
				const abortedCleanly =
					!studioPanel.querySelector('.lumina-capture-progress-row') &&
					!studioPanel.querySelector('.lumina-capture-review__editor');

				lumina.settings.sourceCapture = {
					...(lumina.settings.sourceCapture || {}),
					llmProviderId: origProviderId || 'e2e-mock-prov',
					llmModelId: origModelId || 'mock-model-a',
				};
				await lumina.saveSettings();
				const mrWait = Date.now() + 2000;
				while (Date.now() < mrWait) {
					const chipText = studioPanel.querySelector('.lumina-capture-model-chip__text')?.textContent?.trim();
					if (chipText !== 'mock-slow') break;
					await new Promise((r) => setTimeout(r, 50));
				}

				// C) 오프라인 실패 URL(example.invalid) 추가 -> needs-manual-input 복구 패널 -> 수동 본문 입력 -> clipping 생성
				ctrl.resetSession();
				const urlInput = studioPanel.querySelector('.lumina-capture-url-input');
				const addBtn = studioPanel.querySelector('.lumina-capture-add-btn');
				urlInput.value = 'https://nonexistent.invalid/e2e-manual-fallback';
				urlInput.dispatchEvent(new Event('input', { bubbles: true }));
				await new Promise((r) => setTimeout(r, 50));
				addBtn.click();

				const fDead = Date.now() + 6000;
				while (Date.now() < fDead) {
					if (studioPanel.querySelector('.lumina-capture-manual-fallback')) break;
					await new Promise((r) => setTimeout(r, 100));
				}
				const recoveryChips = Array.from(studioPanel.querySelectorAll('.lumina-capture-recovery-chip'));
				recoveryChips[recoveryChips.length - 1]?.click();
				await new Promise((r) => setTimeout(r, 100));

				const manualTextarea = studioPanel.querySelector('.lumina-capture-manual-fallback__textarea');
				let manualRecovered = false;
				if (manualTextarea) {
					manualTextarea.value = 'E2E_MANUAL_FALLBACK_CONTENT recovered safely.';
					manualTextarea.dispatchEvent(new Event('input', { bubbles: true }));
					await new Promise((r) => setTimeout(r, 100));
					studioPanel.querySelector('.lumina-capture-recovery-footer button')?.click();
					await new Promise((r) => setTimeout(r, 100));
					manualRecovered = Boolean(studioPanel.querySelector('.lumina-capture-recovery-resolved'));
				}

				tplSel.value = 'clipping';
				tplSel.dispatchEvent(new Event('change', { bubbles: true }));
				await new Promise((r) => setTimeout(r, 80));
				studioPanel.querySelector('.lumina-capture-generate-btn')?.click();
				await new Promise((r) => setTimeout(r, 80));
				studioPanel.querySelector('.lumina-capture-overwrite-confirm__ok')?.click();
				const clDead = Date.now() + 5000;
				while (Date.now() < clDead) {
					if (studioPanel.querySelector('.lumina-capture-review__editor')) break;
					await new Promise((r) => setTimeout(r, 100));
				}
				const manualInDraft = (studioPanel.querySelector('.lumina-capture-review__editor')?.value || '')
					.includes('E2E_MANUAL_FALLBACK_CONTENT');

				return {
					success: dupDetected && progressShown && abortedCleanly && manualRecovered && manualInDraft,
					dupDetected,
					progressShown,
					abortedCleanly,
					manualRecovered,
					manualInDraft,
				};
			})()`);

			reporter.record(
				'Source-to-Note Duplicate Detection, Abort & Manual Recovery Fallback',
				Boolean(damRes?.success),
				JSON.stringify(damRes),
				Date.now() - tDupAbortManual,
			);
		} catch (err) {
			reporter.record('Source-to-Note Duplicate Detection, Abort & Manual Recovery Fallback', false, err.message, Date.now() - tDupAbortManual);
		}

		// 6. PDF 페이지 범위 지정 + EPUB/PPTX 확장 문서 추출 + Studio 출력 모드(save-only/daily-note) 검증
		const tExtCursor = Date.now();
		try {
			const pdf5Bytes = Array.from(buildMinimalPdfBytes([
				'Range Page 1 Excluded',
				'Range Page 2 Included',
				'Range Page 3 Included',
				'Range Page 4 Excluded',
				'Range Page 5 Excluded',
			]));
			const epubBytes = Array.from(buildMinimalEpubBytes('E2E EPUB Book', ['EPUB Unique Marker Alpha']));
			const pptxBytes = Array.from(buildMinimalPptxBytes(['PPTX Unique Marker Beta']));

			await ensureMainWindowContext(client);

			const extRes = await client.evaluate(`(async () => {
				const lumina = app.plugins.plugins['lumina'];
				const folder = ${JSON.stringify(CAPTURE_DIR)};
				const pdf5File = await app.vault.createBinary(folder + '/range_5p.pdf', new Uint8Array(${JSON.stringify(pdf5Bytes)}).buffer);
				const epubFile = await app.vault.createBinary(folder + '/sample.epub', new Uint8Array(${JSON.stringify(epubBytes)}).buffer);
				const pptxFile = await app.vault.createBinary(folder + '/sample.pptx', new Uint8Array(${JSON.stringify(pptxBytes)}).buffer);

				// A) Studio에서 5p PDF(2~3p 지정) + EPUB + PPTX 추출 검증
				const ctrl = lumina.sourceCaptureManager.getController();
				ctrl.resetSession();
				await ctrl.addVaultFile(pdf5File);
				await ctrl.addVaultFile(epubFile);
				await ctrl.addVaultFile(pptxFile);

				let studioPanel = document.querySelector('.lumina-capture-panel.is-studio');
				if (!studioPanel) return { success: false, reason: 'Studio panel missing' };

				const wDead = Date.now() + 6000;
				while (Date.now() < wDead) {
					const cards = studioPanel.querySelectorAll('.lumina-capture-source-card');
					const spin = studioPanel.querySelector('.lumina-capture-source-card .lumina-capture-spinner');
					const pInputs = studioPanel.querySelectorAll('.lumina-capture-page-input');
					if (cards.length === 3 && !spin && pInputs.length >= 2) break;
					await new Promise((r) => setTimeout(r, 100));
				}

				const pageInputs = studioPanel.querySelectorAll('.lumina-capture-page-input');
				if (pageInputs.length >= 2) {
					pageInputs[0].value = '2';
					pageInputs[0].dispatchEvent(new Event('change', { bubbles: true }));
					await new Promise((r) => setTimeout(r, 80));
					pageInputs[1].value = '3';
					pageInputs[1].dispatchEvent(new Event('change', { bubbles: true }));
					await new Promise((r) => setTimeout(r, 100));
				}

				const tplSel = studioPanel.querySelector('#capture-template-select');
				tplSel.value = 'clipping';
				tplSel.dispatchEvent(new Event('change', { bubbles: true }));
				await new Promise((r) => setTimeout(r, 80));

				studioPanel.querySelector('.lumina-capture-generate-btn')?.click();
				await new Promise((r) => setTimeout(r, 80));
				studioPanel.querySelector('.lumina-capture-overwrite-confirm__ok')?.click();
				const gDead = Date.now() + 8000;
				while (Date.now() < gDead) {
					if (studioPanel.querySelector('.lumina-capture-review__editor')) break;
					await new Promise((r) => setTimeout(r, 100));
				}
				const clipped = studioPanel.querySelector('.lumina-capture-review__editor')?.value || '';
				const pageRangeOk =
					clipped.includes('Range Page 2 Included') &&
					clipped.includes('Range Page 3 Included') &&
					!clipped.includes('Range Page 1 Excluded') &&
					!clipped.includes('Range Page 5 Excluded');
				const epubOk = clipped.includes('EPUB Unique Marker Alpha');
				const pptxOk = clipped.includes('PPTX Unique Marker Beta');

				// B) Studio 출력 모드 검증 (daily-note 삽입 및 저장)
				app.workspace.getLeavesOfType('lumina-source-capture').forEach((l) => l.detach());
				ctrl.resetSession();

				const pdf2File = app.vault.getAbstractFileByPath(folder + '/pro_2p.pdf');
				await lumina.sourceCaptureManager.openStudioView({
					vaultFile: pdf2File,
				});
				const sDead = Date.now() + 4000;
				while (Date.now() < sDead) {
					if (document.querySelector('.lumina-capture-panel.is-studio')) break;
					await new Promise((r) => setTimeout(r, 80));
				}
				studioPanel = document.querySelector('.lumina-capture-panel.is-studio');
				const pDead = Date.now() + 5000;
				while (Date.now() < pDead) {
					const cards = studioPanel?.querySelectorAll('.lumina-capture-source-card') || [];
					const spinner = studioPanel?.querySelector('.lumina-capture-source-card .lumina-capture-spinner');
					if (cards.length >= 1 && !spinner) break;
					await new Promise((r) => setTimeout(r, 100));
				}

				const outModeSel = studioPanel?.querySelector('#capture-output-mode');
				const outputValues = outModeSel ? Array.from(outModeSel.options).map((o) => o.value) : [];
				const hasValidStudioModes =
					outputValues.length === 2 &&
					outputValues.includes('save-only') &&
					outputValues.includes('daily-note') &&
					!outputValues.includes('cursor-insert');
				if (outModeSel) {
					outModeSel.value = 'daily-note';
					outModeSel.dispatchEvent(new Event('change', { bubbles: true }));
				}
				const mTplSel = studioPanel?.querySelector('#capture-template-select');
				if (mTplSel) {
					mTplSel.value = 'clipping';
					mTplSel.dispatchEvent(new Event('change', { bubbles: true }));
				}
				await new Promise((r) => setTimeout(r, 80));

				// 저장 전 볼트 마크다운 스냅샷(기존 데일리 노트 수정/신규 생성 여부를 디스크에서 직접 검증하기 위함)
				const beforeSnapshot = new Map();
				for (const f of app.vault.getMarkdownFiles()) {
					beforeSnapshot.set(f.path, await app.vault.read(f));
				}

				let dailyNoteWrittenOnDisk = false;
				let dailyNoteUndoneOnDisk = false;
				let dailyNotePath = '';
				let savedBannerVisible = false;
				try {
					studioPanel?.querySelector('.lumina-capture-generate-btn')?.click();
					const mgDead = Date.now() + 6000;
					while (Date.now() < mgDead) {
						if (studioPanel?.querySelector('.lumina-capture-review__editor')) break;
						await new Promise((r) => setTimeout(r, 100));
					}
					studioPanel?.querySelector('.lumina-capture-save-btn')?.click();
					const msDead = Date.now() + 4000;
					while (Date.now() < msDead) {
						if (studioPanel?.querySelector('.lumina-capture-saved-banner')) break;
						await new Promise((r) => setTimeout(r, 100));
					}

					savedBannerVisible = Boolean(studioPanel?.querySelector('.lumina-capture-saved-banner'));
					// 저장 직후 실제 변경/생성된 데일리 노트 파일을 찾아 원문 포함 여부 확인
					for (const f of app.vault.getMarkdownFiles()) {
						const cur = await app.vault.read(f);
						const prev = beforeSnapshot.get(f.path);
						if (prev !== cur && cur.includes('Pro Entry Page 1')) {
							dailyNotePath = f.path;
							dailyNoteWrittenOnDisk = true;
							break;
						}
					}

					// 테스트 실행 후 오늘 데일리노트에 잔여 클리핑 블록이 남지 않도록 Undo로 롤백하고 디스크까지 검증
					if (savedBannerVisible) {
						const undoBtns = studioPanel?.querySelectorAll('.lumina-capture-saved-banner__actions button') || [];
						undoBtns[undoBtns.length - 1]?.click();
						const uDead = Date.now() + 4000;
						while (Date.now() < uDead) {
							if (!studioPanel?.querySelector('.lumina-capture-saved-banner')) {
								break;
							}
							await new Promise((r) => setTimeout(r, 100));
						}
					}
					if (dailyNotePath) {
						// 데일리노트 추가 모드는 비파괴 Undo(createdNewFile: false)이므로 파일은 유지되고 삽입 블록만 제거됨
						const afterFile = app.vault.getAbstractFileByPath(dailyNotePath);
						if (afterFile) {
							const afterContent = await app.vault.read(afterFile);
							dailyNoteUndoneOnDisk = !afterContent.includes('Pro Entry Page 1');
						}
					}
				} finally {
					// 실패 시에도 테스트로 수정/생성된 데일리 노트를 원복
					if (dailyNotePath) {
						const prev = beforeSnapshot.get(dailyNotePath);
						const f = app.vault.getAbstractFileByPath(dailyNotePath);
						if (prev === undefined && f) {
							try { await app.vault.delete(f, true); } catch {}
						} else if (prev !== undefined && f) {
							const cur = await app.vault.read(f);
							if (cur !== prev) {
								try { await app.vault.modify(f, prev); } catch {}
							}
						}
					}
					app.workspace.getLeavesOfType('lumina-source-capture').forEach((l) => l.detach());
				}

				return {
					success: pageRangeOk && epubOk && pptxOk && hasValidStudioModes && savedBannerVisible && dailyNoteWrittenOnDisk && dailyNoteUndoneOnDisk,
					pageRangeOk,
					epubOk,
					pptxOk,
					hasValidStudioModes,
					outputValues,
					savedBannerVisible,
					dailyNoteWrittenOnDisk,
					dailyNoteUndoneOnDisk,
					dailyNotePath,
				};
			})()`);

			reporter.record(
				'Source-to-Note PDF Range, EPUB/PPTX & Studio Output Modes',
				Boolean(extRes?.success),
				JSON.stringify(extRes),
				Date.now() - tExtCursor,
			);
		} catch (err) {
			reporter.record('Source-to-Note PDF Range, EPUB/PPTX & Studio Output Modes', false, err.message, Date.now() - tExtCursor);
		}

		// 7. Pro MCP 도구 2종(extract_source_content, capture_sources_to_note) E2E 검증
		const tProMcp = Date.now();
		try {
			const mcpRes = await client.evaluate(`(async () => {
				const lumina = app.plugins.plugins['lumina'];
				const folder = ${JSON.stringify(CAPTURE_DIR)};
				const outDir = ${JSON.stringify(CAPTURE_OUT_DIR)};
				const tools = lumina?.mcpManager?.getAllTools?.() ?? [];
				const extractTool = tools.find((t) => t.name === 'extract_source_content');
				const captureTool = tools.find((t) => t.name === 'capture_sources_to_note');
				if (!extractTool || !captureTool) {
					return {
						success: false,
						reason: 'Pro capture MCP tools not registered',
						hasExtract: Boolean(extractTool),
						hasCapture: Boolean(captureTool),
					};
				}

				const extractRes = await lumina.mcpManager.callTool(extractTool._serverId, 'extract_source_content', {
					source: folder + '/pro_2p.pdf',
				});
				const extractText = extractRes?.content?.[0]?.text || '';
				const extractOk = !extractRes?.isError && extractText.includes('Pro Entry Page 1');

				const origExecMode = lumina.settings.chat.agentExecutionMode;
				let readBlockedOk = false;
				let captureOut = null;
				let captureErr = null;
				let beforeCount = 0;
				try {
					// capture_sources_to_note는 헤드리스 변경성 도구이므로 read 모드 차단 후 edit 모드에서 직접 실행 검증
					lumina.settings.chat.agentExecutionMode = 'read';
					const readBlocked = await lumina.mcpManager.callTool(captureTool._serverId, 'capture_sources_to_note', {
						sources: [folder + '/pro_2p.pdf'],
						templateId: 'clipping',
						targetFolder: outDir,
						autoWikiLink: false,
						dryRun: false,
					});
					readBlockedOk = readBlocked?.isError === true;

					lumina.settings.chat.agentExecutionMode = 'edit';
					beforeCount = app.vault.getMarkdownFiles().filter((f) => f.path.startsWith(outDir + '/')).length;

					try {
						captureOut = await lumina.mcpManager.callTool(captureTool._serverId, 'capture_sources_to_note', {
							sources: [folder + '/pro_2p.pdf'],
							templateId: 'clipping',
							targetFolder: outDir,
							autoWikiLink: false,
							dryRun: false,
						});
					} catch (e) {
						captureErr = String(e);
					}
				} finally {
					lumina.settings.chat.agentExecutionMode = origExecMode;
				}

				const afterFiles = app.vault.getMarkdownFiles().filter((f) => f.path.startsWith(outDir + '/'));
				const captureJson = captureOut?.content?.[0]?.text ? JSON.parse(captureOut.content[0].text) : null;
				const createdPath = captureJson?.createdPath || '';
				const createdFile = createdPath ? app.vault.getAbstractFileByPath(createdPath) : null;
				const createdContent = createdFile ? await app.vault.read(createdFile) : '';
				const contentMatches = createdContent.includes('Pro Entry Page 1');
				const captureOk = !captureErr && !captureOut?.isError && Boolean(createdPath) && afterFiles.length > beforeCount && contentMatches;

				return {
					success: extractOk && readBlockedOk && captureOk,
					extractOk,
					readBlockedOk,
					captureOk,
					contentMatches,
					createdPath,
					captureErr,
				};
			})()`);

			reporter.record(
				'Source-to-Note Pro MCP Tools: extract_source_content & capture_sources_to_note',
				Boolean(mcpRes?.success),
				JSON.stringify(mcpRes),
				Date.now() - tProMcp,
			);
		} catch (err) {
			reporter.record('Source-to-Note Pro MCP Tools: extract_source_content & capture_sources_to_note', false, err.message, Date.now() - tProMcp);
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
			app.commands.executeCommandById('lumina:open-source-capture');

			const dead = Date.now() + 4000;
			while (Date.now() < dead) {
				if (document.querySelector('.lumina-capture-panel.is-studio.is-mobile')) break;
				await new Promise((r) => setTimeout(r, 100));
			}
			const panel = document.querySelector('.lumina-capture-panel.is-studio.is-mobile');
			if (!panel) return { success: false, reason: 'Mobile studio panel did not mount' };

			const pWait = Date.now() + 5000;
			while (Date.now() < pWait) {
				const cards = panel.querySelectorAll('.lumina-capture-source-card');
				const spinner = panel.querySelector('.lumina-capture-source-card .lumina-capture-spinner');
				if (cards.length === 1 && !spinner) break;
				await new Promise((r) => setTimeout(r, 100));
			}
			const cardMounted = panel.querySelectorAll('.lumina-capture-source-card').length === 1;

			const tabBtns = panel.querySelectorAll('.lumina-capture-mobile-tabs .lumina-capture-tab-btn');
			const overflowChecks = [];
			for (let i = 0; i < tabBtns.length; i++) {
				tabBtns[i].click();
				await new Promise((r) => setTimeout(r, 150));
				overflowChecks.push(panel.clientWidth > 0 && panel.scrollWidth <= panel.clientWidth + 4);
			}
			tabBtns[0]?.click();
			await new Promise((r) => setTimeout(r, 100));

			const isFreemium = ${JSON.stringify(mode === 'freemium')};
			const hasLockBadge = Boolean(panel.querySelector('.lumina-capture-source-card.is-locked .lumina-capture-lock-badge'));
			const tierCheckOk = cardMounted && (isFreemium ? hasLockBadge : !hasLockBadge);

			app.workspace.getLeavesOfType('lumina-source-capture').forEach((l) => l.detach());
			ctrl?.resetSession?.();
			const dir = app.vault.getAbstractFileByPath(folder);
			if (dir) await app.vault.delete(dir, true);

			return {
				success: tabBtns.length === 3 && overflowChecks.every(Boolean) && cardMounted && tierCheckOk,
				tabCount: tabBtns.length,
				overflowChecks,
				cardMounted,
				isFreemium,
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
