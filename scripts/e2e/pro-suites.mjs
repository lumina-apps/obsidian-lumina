/**
 * Pro 기능 전용 E2E 테스트 스위트 모듈.
 * - 권한 게이트(Freemium / Pro Active 2-모드) 정밀 검증
 * - Freemium 잠금 UX 및 ProUpgradeModal 검증
 * - Split Chat(Model Compare) 병렬 스트리밍, Blind Arena, Winner Context, 중단/재시도/수정, 히스토리/내보내기/승격
 * - Batch Studio 5종 레시피(LLM 포함), Pause/Resume/Cancel, 롤백, Auto-Watch 실전 이벤트 감시, Orphan Notes Pro 기능
 * - Voice-to-Note 전체 STT+LLM 파이프라인, 검토 바(재정리/원본/되돌리기), 실제 마크다운 타임스탬프 싱크, 복구/권한 오류/대기 스캐너
 * - 모바일 Pro 3종(Split Chat / Voice-to-Note 지연캡처+클라우드STT / Batch Studio)
 */

async function sleep(ms) {
	return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * DOM 요소가 실제로 화면에 표시되고 클릭 가능한 좌표·가림(`elementFromPoint`) 상태인지 검증한 뒤
 * CDP 물리 마우스 클릭을 수행합니다.
 */
import { dismissObsidianNotices, physicalClick, physicalClickByFinder } from './click-helpers.mjs';
import {
	cleanupCaptureArtifacts,
	runCaptureFreemiumSuite,
	runMobileCaptureChecks,
} from './capture-suite.mjs';
import {
	cleanupResearchArtifacts,
	runResearchFreemiumSuite,
	runMobileResearchChecks,
} from './research-suite.mjs';
import {
	cleanupDailyArtifacts,
	runDailyFreemiumSuite,
	runMobileDailyChecks,
} from './daily-suite.mjs';
import {
	cleanupProMcpArtifacts,
	runBatchProMcpTests,
	runGraphProMcpTests,
	runHealthProMcpTests,
	runProMcpFreemiumIsolationSuite,
	runVoiceProMcpTests,
} from './pro-mcp-suite.mjs';
export { dismissObsidianNotices, physicalClick, physicalClickByFinder };

/**
 * 테스트 중 생성된 모든 임시 볼트 파일·폴더·Split 히스토리·Export·IndexedDB 상태를 정리합니다.
 */
export async function cleanupProArtifacts(client) {
	await client.evaluate(`(async () => {
		const lumina = app.plugins.plugins['lumina'];
		try { lumina?.voiceNoteManager?.cancelRecording?.(); } catch {}

		const cleanupPaths = [
			'__lumina_e2e_test__.md',
			'__lumina_e2e_mcp_test__.md',
			'__lumina_e2e_voice_test__.md',
			'__lumina_e2e_voice_softcap__.md',
			'__lumina_e2e_voice_deferred__.md',
			'__lumina_e2e_voice_reading__.md',
			'__lumina_e2e_voice_custom_tpl__.md',
			'__lumina_e2e_voice_studio_note__.md',
			'__lumina_e2e_voice_daily__',
			'VoiceTargetLink.md',
			'__lumina_e2e_batch_test__',
			'__lumina_e2e_move_src__',
			'__lumina_e2e_move_dest__',
			'__lumina_e2e_move_work__',
			'__lumina_e2e_move_fallback__',
			'__lumina_e2e_watch_src__',
			'__lumina_e2e_watch_dest__',
			'__lumina_e2e_orphan_test__',
			'__lumina_e2e_orphan_archive__',
			'__lumina_e2e_voice_audio__',
			'__lumina_e2e_freemium_batch__',
			'__lumina_e2e_freemium_orphan__',
			'__lumina_e2e_mobile_voice__.md',
			'__lumina_mobile_batch_e2e__',
			'__lumina_e2e_health__',
			'__lumina_e2e_health_inbox__',
			'__lumina_e2e_health_archive__',
			'__lumina_e2e_health_reports__',
			'__lumina_e2e_freemium_health__',
		];
		for (const p of cleanupPaths) {
			const f = app.vault.getAbstractFileByPath(p);
			if (f) {
				try { await app.vault.delete(f, true); } catch {}
			}
		}

		// Split 내보내기·히스토리·새 음성노트·정원사 리포트 E2E 잔여물 정리
		const mdFiles = app.vault.getMarkdownFiles();
		for (const f of mdFiles) {
			if (
				(f.path.startsWith('Lumina Exports/') && f.name.includes('[Arena]')) ||
				f.name.startsWith('Voice Note ') ||
				f.name.startsWith('Gardener Report ')
			) {
				const content = await app.vault.cachedRead(f).catch(() => '');
				if (
					content.includes('[RESP:mock-model-') ||
					content.includes('E2E Comparison') ||
					content.includes('VoiceTargetLink') ||
					content.includes('Hello from E2E voice recording') ||
					content.includes('__lumina_e2e_voice_audio__') ||
					content.includes('<!-- lumina-voice:pending') ||
					content.includes('Renamed E2E Arena') ||
					content.includes('Review stale E2E tasks') ||
					content.includes('__lumina_e2e_health__')
				) {
					try { await app.vault.delete(f, true); } catch {}
				}
			}
		}

		// E2E 픽스처로 오염된 건강검진 디스크 캐시만 선별 정리
		try {
			const storageDir = app.vault.configDir + '/plugins/lumina/storage';
			if (await app.vault.adapter.exists(storageDir)) {
				const listed = await app.vault.adapter.list(storageDir);
				for (const filePath of listed?.files || []) {
					const baseName = filePath.split('/').pop() || '';
					if (baseName.startsWith('health_report') && baseName.endsWith('.json')) {
						const raw = await app.vault.adapter.read(filePath).catch(() => '');
						if (raw.includes('__lumina_e2e_health__') || raw.includes('__lumina_e2e_freemium_health__')) {
							await app.vault.adapter.remove(filePath).catch(() => {});
						}
					}
				}
			}
		} catch {}

		const historyBase = (lumina?.settings?.chat?.historyPath || 'chatHistory').replace(/\\/+$/, '');
		const splitPrefix = historyBase + '/split/';
		for (const f of mdFiles) {
			if (f.path.startsWith(splitPrefix)) {
				const txt = await app.vault.cachedRead(f).catch(() => '');
				if (
					txt.includes('[RESP:mock-model-') ||
					txt.includes('Renamed E2E Arena') ||
					txt.includes('E2E Comparison') ||
					txt.includes('E2E_SPLIT_') ||
					txt.includes('E2E_ARENA_') ||
					txt.includes('E2E_ABORT_SLOW_TURN') ||
					txt.includes('MOBILE_SPLIT_E2E')
				) {
					try { await app.vault.delete(f, true); } catch {}
				}
			}
		}

		app.workspace.getLeavesOfType('lumina-chat').forEach((l) => l.detach());
		app.workspace.getLeavesOfType('lumina-split-chat').forEach((l) => l.detach());
		app.workspace.getLeavesOfType('lumina-batch-studio').forEach((l) => l.detach());
		app.workspace.getLeavesOfType('lumina-vault-health').forEach((l) => l.detach());
		app.workspace.getLeavesOfType('lumina-source-capture').forEach((l) => l.detach());
		app.workspace.getLeavesOfType('lumina-deep-research').forEach((l) => l.detach());
		app.workspace.getLeavesOfType('lumina-daily-hub').forEach((l) => l.detach());
		app.workspace.getLeavesOfType('lumina-voice-studio').forEach((l) => l.detach());

		// IndexedDB 음성 복구 백업 정리
		if (typeof indexedDB !== 'undefined') {
			await new Promise((resolve) => {
				try {
					const req = indexedDB.open('lumina-voice-recovery-v1', 1);
					req.onupgradeneeded = () => {
						const db = req.result;
						if (!db.objectStoreNames.contains('sessions')) {
							db.createObjectStore('sessions', { keyPath: 'id' });
						}
					};
					req.onsuccess = () => {
						try {
							const db = req.result;
							const tx = db.transaction('sessions', 'readwrite');
							tx.objectStore('sessions').delete('active');
							tx.oncomplete = () => { db.close(); resolve(); };
							tx.onerror = () => { db.close(); resolve(); };
						} catch { resolve(); }
					};
					req.onerror = () => resolve();
				} catch { resolve(); }
			});
		}
	})()`);
	await cleanupCaptureArtifacts(client).catch(() => {});
	await cleanupResearchArtifacts(client).catch(() => {});
	await cleanupDailyArtifacts(client).catch(() => {});
	await cleanupProMcpArtifacts(client).catch(() => {});
}

/**
 * Mock custom 프로바이더를 임시 주입하고 테스트 종료 후 원본 설정을 100% 복원하는 래퍼입니다.
 */
async function withMockProvider(client, mockServer, fn, extraPatch = {}) {
	const backupJson = await client.evaluate(`(() => {
		const lumina = app.plugins.plugins['lumina'];
		if (!lumina) return null;
		return JSON.stringify({
			providers: lumina.settings.connections.providers || [],
			taskProviderId: lumina.settings.connections.taskProviderId ?? '',
			taskModelId: lumina.settings.connections.taskModelId ?? '',
			splitChat: lumina.settings.chat?.splitChat ?? null,
			voiceNote: lumina.settings.voiceNote ?? null,
			batchWatch: lumina.settings.batchWatch ?? null,
			orphanNotes: lumina.settings.orphanNotes ?? null,
			vaultHealth: lumina.settings.vaultHealth ?? null,
			autoSaveHistory: lumina.settings.chat?.autoSaveHistory ?? true,
		});
	})()`);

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
		};
		const filtered = (lumina.settings.connections.providers || []).filter((p) => p.id !== 'e2e-mock-prov');
		lumina.settings.connections.providers = [mockProv, ...filtered];
		lumina.settings.connections.taskProviderId = 'e2e-mock-prov';
		lumina.settings.connections.taskModelId = 'mock-model-a';
		lumina.settings.chat.splitChat = {
			...(lumina.settings.chat?.splitChat || {}),
			lastSlots: [
				{ providerId: 'e2e-mock-prov', modelId: 'mock-model-a' },
				{ providerId: 'e2e-mock-prov', modelId: 'mock-model-b' },
			],
		};

		const extra = ${JSON.stringify(extraPatch)};
		if (extra.voiceNote) {
			lumina.settings.voiceNote = { ...(lumina.settings.voiceNote || {}), ...extra.voiceNote };
		}
		if (extra.vaultHealth) {
			lumina.settings.vaultHealth = { ...(lumina.settings.vaultHealth || {}), ...extra.vaultHealth };
		}
		if (extra.autoSaveHistory !== undefined) {
			lumina.settings.chat.autoSaveHistory = extra.autoSaveHistory;
		}
		await lumina.saveSettings();
		if (extra.voiceNote) {
			lumina.updateRibbonIcon?.();
		}
	})()`);

	mockServer.clearRequests();
	try {
		return await fn();
	} finally {
		if (backupJson) {
			await client.evaluate(`(async () => {
				const lumina = app.plugins.plugins['lumina'];
				if (!lumina) return;
				const b = ${backupJson};
				lumina.settings.connections.providers = b.providers;
				lumina.settings.connections.taskProviderId = b.taskProviderId;
				lumina.settings.connections.taskModelId = b.taskModelId;
				lumina.settings.chat.autoSaveHistory = b.autoSaveHistory;
				if (b.splitChat === null) delete lumina.settings.chat.splitChat;
				else lumina.settings.chat.splitChat = b.splitChat;
				if (b.voiceNote === null) delete lumina.settings.voiceNote;
				else lumina.settings.voiceNote = b.voiceNote;
				if (b.batchWatch === null) delete lumina.settings.batchWatch;
				else lumina.settings.batchWatch = b.batchWatch;
				if (b.orphanNotes === null) delete lumina.settings.orphanNotes;
				else lumina.settings.orphanNotes = b.orphanNotes;
				if (b.vaultHealth === null) delete lumina.settings.vaultHealth;
				else lumina.settings.vaultHealth = b.vaultHealth;
				await lumina.saveSettings();
				lumina.folderWatchManager?.syncWatchers?.();
				lumina.updateRibbonIcon?.();
			})()`);
		}
	}
}

/**
 * 현재 로드된 빌드의 권한 상태(freemium / pro-active / inconsistent)를 정밀 판별합니다.
 */
export async function detectEntitlementMode(client) {
	const proStatus = await client.evaluate(`(() => {
		const lumina = app.plugins.plugins['lumina'];
		const cmds = Object.keys(app.commands.commands);
		const views = Object.keys(app.viewRegistry.viewByType);
		const showVoiceRibbon = lumina?.settings?.voiceNote?.showRibbonIcon ?? false;
		const showCaptureRibbon = lumina?.settings?.sourceCapture?.showRibbonIcon ?? false;
		const showResearchRibbon = lumina?.settings?.deepResearch?.showRibbonIcon ?? false;
		const showDailyRibbon = lumina?.settings?.dailyNote?.showRibbonIcon ?? false;
		return {
			hasLicenseCmd: cmds.includes('lumina:manage-pro-license'),
			hasSplitCmd: cmds.includes('lumina:open-split-chat'),
			hasBatchCmd: cmds.includes('lumina:open-batch-studio'),
			hasOrphanCmd: cmds.includes('lumina:open-orphan-notes'),
			hasVaultHealthCmd: cmds.includes('lumina:open-vault-health'),
			hasVoiceStudioCmd: cmds.includes('lumina:open-voice-studio'),
			hasVoiceToggleCmd: cmds.includes('lumina:toggle-voice-note-recording'),
			hasVoiceDailyJournalCmd: cmds.includes('lumina:voice-record-daily-journal'),
			hasVoiceUploadCmd: cmds.includes('lumina:transcribe-audio-file'),
			hasVoicePendingCmd: cmds.includes('lumina:process-pending-voice-notes'),
			hasCaptureCmd: cmds.includes('lumina:open-source-capture'),
			hasResearchCmd: cmds.includes('lumina:open-deep-research'),
			hasDailyHubCmd: cmds.includes('lumina:open-daily-hub'),
			hasDailyMorningCmd: cmds.includes('lumina:daily-morning-briefing'),
			hasDailyEveningCmd: cmds.includes('lumina:daily-evening-wrapup'),
			hasDailyRollupCmd: cmds.includes('lumina:daily-periodic-rollup'),
			hasSplitView: views.includes('lumina-split-chat'),
			hasBatchView: views.includes('lumina-batch-studio'),
			hasVaultHealthView: views.includes('lumina-vault-health'),
			hasCaptureView: views.includes('lumina-source-capture'),
			hasResearchView: views.includes('lumina-deep-research'),
			hasDailyHubView: views.includes('lumina-daily-hub'),
			hasVoiceStudioView: views.includes('lumina-voice-studio'),
			hasVoiceManager: !!lumina?.voiceNoteManager,
			hasFolderWatchManager: !!lumina?.folderWatchManager,
			hasVoiceRibbon: !!lumina?.voiceRibbonEl,
			showVoiceRibbon,
			voiceRibbonOk: !showVoiceRibbon || !!lumina?.voiceRibbonEl,
			hasCaptureRibbon: !!lumina?.captureRibbonEl,
			showCaptureRibbon,
			captureRibbonOk: !showCaptureRibbon || !!lumina?.captureRibbonEl,
			hasResearchRibbon: !!lumina?.deepResearchRibbonEl,
			showResearchRibbon,
			researchRibbonOk: !showResearchRibbon || !!lumina?.deepResearchRibbonEl,
			hasDailyRibbon: !!lumina?.dailyNoteRibbonEl,
			showDailyRibbon,
			dailyRibbonOk: !showDailyRibbon || !!lumina?.dailyNoteRibbonEl,
		};
	})()`);

	const featureEntriesPresent = [
		proStatus.hasLicenseCmd,
		proStatus.hasSplitCmd,
		proStatus.hasBatchCmd,
		proStatus.hasOrphanCmd,
		proStatus.hasVaultHealthCmd,
		proStatus.hasVoiceStudioCmd,
		proStatus.hasVoiceToggleCmd,
		proStatus.hasVoiceDailyJournalCmd,
		proStatus.hasVoiceUploadCmd,
		proStatus.hasVoicePendingCmd,
		proStatus.hasCaptureCmd,
		proStatus.hasResearchCmd,
		proStatus.hasDailyHubCmd,
		proStatus.hasDailyMorningCmd,
		proStatus.hasDailyEveningCmd,
		proStatus.hasDailyRollupCmd,
		proStatus.hasSplitView,
		proStatus.hasBatchView,
		proStatus.hasVaultHealthView,
		proStatus.hasCaptureView,
		proStatus.hasResearchView,
		proStatus.hasDailyHubView,
		proStatus.hasVoiceStudioView,
		proStatus.hasVoiceManager,
	];

	const allFeatureEntriesPresent =
		featureEntriesPresent.every(Boolean) &&
		proStatus.voiceRibbonOk &&
		proStatus.captureRibbonOk &&
		proStatus.researchRibbonOk &&
		proStatus.dailyRibbonOk;

	let mode = 'inconsistent';
	if (allFeatureEntriesPresent && proStatus.hasFolderWatchManager) {
		mode = 'pro-active';
	} else if (allFeatureEntriesPresent && !proStatus.hasFolderWatchManager) {
		mode = 'freemium';
	}

	return { mode, proStatus };
}

/**
 * SUITE 11: Pro 권한 게이트 및 2-모드 일관성 검증 (Freemium / Pro Active).
 */
export async function runProEntitlementGateSuite(client, input, reporter, options = {}) {
	reporter.startSuite('Pro Entitlement Gate & Feature Visibility');
	const tGate = Date.now();
	const { requiredMode = null } = options;

	try {
		const { mode, proStatus } = await detectEntitlementMode(client);

		if (mode === 'inconsistent') {
			reporter.record(
				'Pro Entitlement Consistency',
				false,
				`부분적/불일치 Pro 상태 감지: ${JSON.stringify(proStatus)}`,
				Date.now() - tGate,
			);
			return { mode, proStatus };
		}

		if (requiredMode && mode !== requiredMode) {
			reporter.record(
				`Required Entitlement Mode (${requiredMode})`,
				false,
				`요구 모드=${requiredMode}, 실제 빌드 모드=${mode} (${JSON.stringify(proStatus)})`,
				Date.now() - tGate,
			);
			return { mode, proStatus };
		}

		// freemium 또는 pro-active 모드에서 진입점 일관성 + 플러그인 리로드 복원력 검증
		reporter.record(
			`Entitlement Mode Detected: ${mode}`,
			true,
			`16개 Pro/라이선스 커맨드, 7개 Pro 뷰, VoiceManager=${proStatus.hasVoiceManager}, FolderWatchManager=${proStatus.hasFolderWatchManager}, VoiceRibbon=${proStatus.hasVoiceRibbon}, CaptureRibbon=${proStatus.hasCaptureRibbon}, ResearchRibbon=${proStatus.hasResearchRibbon}, DailyRibbon=${proStatus.hasDailyRibbon}`,
			Date.now() - tGate,
		);

		const tReload = Date.now();
		const reloadCheck = await client.evaluate(`(async () => {
			const existing = app.vault.getAbstractFileByPath('__lumina_e2e_voice_test__.md');
			if (existing) await app.vault.delete(existing, true);
			const f = await app.vault.create('__lumina_e2e_voice_test__.md', '# Reload Check');
			const leaf = app.workspace.getLeaf(false);
			try {
				await leaf.openFile(f);
				await new Promise((r) => setTimeout(r, 200));

				await app.plugins.disablePlugin('lumina');
				await new Promise((r) => setTimeout(r, 200));
				await app.plugins.enablePlugin('lumina');
				await new Promise((r) => setTimeout(r, 600));

				const lumina = app.plugins.plugins['lumina'];
				const viewActionCount = leaf.view?.containerEl?.querySelectorAll('.lumina-voice-view-action')?.length || 0;
				const statusBarCount = document.querySelectorAll('.status-bar-item.lumina-watch-statusbar').length;

				return {
					hasVoiceManager: !!lumina?.voiceNoteManager,
					hasFolderWatchManager: !!lumina?.folderWatchManager,
					viewActionCount,
					statusBarCount,
				};
			} finally {
				leaf?.detach?.();
				const target = app.vault.getAbstractFileByPath('__lumina_e2e_voice_test__.md');
				if (target) await app.vault.delete(target, true);
			}
		})()`);

		const expectedWatch = mode === 'pro-active';
		const expectedStatusBarCount = expectedWatch ? 1 : 0;
		reporter.record(
			'Pro Managers Clean Reload & Zero Duplicate ViewAction / StatusBar Leaks',
			reloadCheck.hasVoiceManager &&
				reloadCheck.hasFolderWatchManager === expectedWatch &&
				reloadCheck.viewActionCount === 1 &&
				reloadCheck.statusBarCount === expectedStatusBarCount,
			`VoiceMgr=${reloadCheck.hasVoiceManager}, WatchMgr=${reloadCheck.hasFolderWatchManager}, ViewActions=${reloadCheck.viewActionCount}, StatusBars=${reloadCheck.statusBarCount}`,
			Date.now() - tReload,
		);

		return { mode, proStatus };
	} catch (err) {
		reporter.record('Pro Entitlement Gate & Feature Visibility', false, err.message, Date.now() - tGate);
		return { mode: 'error', proStatus: null };
	}
}

/**
 * Freemium 모드 전용 잠금 UX, ProUpgradeModal 및 라이선스 라이브 전환 검증 스위트.
 */
export async function runFreemiumSuite(client, input, reporter, mockServer) {
	reporter.startSuite('Freemium Locks, ProUpgradeModal & License Lifecycle');

	await withMockProvider(client, mockServer, async () => {
		// 1. Split Chat Freemium 잠금 + ProUpgradeModal 라이선스 키 검증
		const tSplitLock = Date.now();
		try {
			await client.evaluate(`(async () => {
				app.workspace.getLeavesOfType('lumina-split-chat').forEach((l) => l.detach());
				app.commands.executeCommandById('lumina:open-split-chat');
				const deadline = Date.now() + 3500;
				while (Date.now() < deadline) {
					if (document.querySelector('.lumina-split-root')) break;
					await new Promise((r) => setTimeout(r, 100));
				}
			})()`);
			await sleep(250);

			const splitLock = await client.evaluate(`(async () => {
				const root = document.querySelector('.lumina-split-root');
				if (!root) return { success: false, reason: 'Split root not mounted' };
				const slotCount = root.querySelectorAll('.lumina-split-slotbar__cell, .lumina-split-slotbar__mobile-tab').length;
				const addBtn = root.querySelector('.lumina-split-header__add-btn');
				const addLocked = Boolean(addBtn?.classList.contains('is-locked'));

				// Blind & Winner 버튼 클릭(Track B) -> 활성화되지 않음 + 잠금 Notice 토스트 표시(모달 즉시 오픈 안 함)
				document.querySelectorAll('.notice').forEach((n) => n.remove());
				const blindBtn = root.querySelectorAll('.lumina-split-header__left .lumina-split-header__seg-btn')[1];
				const winnerBtn = root.querySelectorAll('.lumina-split-header__context-group .lumina-split-header__seg-btn')[1];
				blindBtn?.click();
				await new Promise((r) => setTimeout(r, 120));
				const blindNotActivated = Boolean(blindBtn) && !blindBtn.classList.contains('is-active');
				const hasTrackBNoticeLink = !!document.querySelector('.notice .lumina-pro-notice-link');
				const noModalOnTrackB = !document.querySelector('.lumina-pro-upgrade-modal');
				document.querySelectorAll('.notice').forEach((n) => n.remove());
				winnerBtn?.click();
				await new Promise((r) => setTimeout(r, 100));
				const winnerHasLockNotice = !!document.querySelector('.notice .lumina-pro-notice-link');
				const winnerNotActivated = Boolean(winnerBtn) && !winnerBtn.classList.contains('is-active') && winnerHasLockNotice;

				// + 모델 추가 클릭(Track A) -> 컨텍스트 맞춤 ProUpgradeModal 즉시 오픈
				document.querySelectorAll('.notice').forEach((n) => n.remove());
				addBtn?.click();
				await new Promise((r) => setTimeout(r, 200));
				const modal = document.querySelector('.lumina-pro-upgrade-modal');
				const hasContextBanner = Boolean(
					modal?.querySelector('.lumina-pro-upgrade-modal__context-text')?.textContent?.trim(),
				);
				const hasBonusBlock = Boolean(
					modal?.querySelector('.lumina-pro-upgrade-modal__bonus') &&
					(modal?.querySelector('.lumina-pro-upgrade-modal__bonus-text')?.textContent || '').trim().length > 0,
				);
				const highlightedCount = modal?.querySelectorAll('.lumina-pro-upgrade-modal__card.is-highlighted')?.length || 0;
				const trustCount = modal?.querySelectorAll('.lumina-pro-upgrade-modal__trust-item')?.length || 0;
				const licenseBody = modal?.querySelector('.lumina-pro-upgrade-modal__license-body');
				const licenseInitiallyCollapsed = Boolean(licenseBody?.classList.contains('is-collapsed'));

				// 접이식 라이선스 토글 클릭 -> 입력창 펼침 확인
				modal?.querySelector('.lumina-pro-upgrade-modal__license-toggle')?.click();
				await new Promise((r) => setTimeout(r, 80));
				const licenseExpanded = Boolean(licenseBody && !licenseBody.classList.contains('is-collapsed'));

				const keyInput = modal?.querySelector('.lumina-pro-upgrade-modal__license-input');
				const activateBtn = modal?.querySelector('.lumina-pro-upgrade-modal__activate-btn');
				document.querySelectorAll('.notice').forEach((n) => n.remove());
				activateBtn?.click();
				await new Promise((r) => setTimeout(r, 120));
				const emptyNoticeShown = document.querySelectorAll('.notice').length > 0;

				if (keyInput) {
					keyInput.value = 'LUMINA-TEST-KEY-1234';
				}
				const lumina = app.plugins.plugins['lumina'];
				const origActivate = lumina?.licenseManager?.activate?.bind(lumina.licenseManager);
				let invalidKeyErrorShown = false;
				try {
					if (lumina?.licenseManager) {
						lumina.licenseManager.activate = async () => ({
							ok: false,
							code: 'invalid_key',
							message: 'Invalid license key (E2E mock)',
						});
					}
					document.querySelectorAll('.notice').forEach((n) => n.remove());
					activateBtn?.click();
					const errDeadline = Date.now() + 2000;
					while (Date.now() < errDeadline) {
						const errEl = modal?.querySelector('.lumina-pro-upgrade-modal__error');
						if (errEl && !errEl.classList.contains('is-hidden') && (errEl.textContent || '').trim().length > 0) {
							invalidKeyErrorShown = true;
							break;
						}
						await new Promise((r) => setTimeout(r, 50));
					}
				} finally {
					if (lumina?.licenseManager && origActivate) {
						lumina.licenseManager.activate = origActivate;
					}
				}

				modal?.querySelector('.lumina-pro-upgrade-modal__close-btn')?.click();
				await new Promise((r) => setTimeout(r, 150));
				const modalClosed = !document.querySelector('.lumina-pro-upgrade-modal');

				// 쿨다운 완화 검증: 모달 닫기 직후 Track A 재클릭 시 토스트로 완화 -> 토스트 링크 클릭 시 모달 재오픈
				document.querySelectorAll('.notice').forEach((n) => n.remove());
				addBtn?.click();
				await new Promise((r) => setTimeout(r, 150));
				const cooldownDegradedToToast = !document.querySelector('.lumina-pro-upgrade-modal');
				const cooldownToastLink = document.querySelector('.notice .lumina-pro-notice-link');
				cooldownToastLink?.click();
				await new Promise((r) => setTimeout(r, 150));
				const reopenedFromToast = !!document.querySelector('.lumina-pro-upgrade-modal');
				document.querySelector('.lumina-pro-upgrade-modal__close-btn')?.click();
				await new Promise((r) => setTimeout(r, 120));

				return {
					success:
						slotCount === 2 &&
						addLocked &&
						blindNotActivated &&
						hasTrackBNoticeLink &&
						noModalOnTrackB &&
						winnerNotActivated &&
						!!modal &&
						hasContextBanner &&
						hasBonusBlock &&
						highlightedCount === 1 &&
						trustCount === 3 &&
						licenseInitiallyCollapsed &&
						licenseExpanded &&
						emptyNoticeShown &&
						invalidKeyErrorShown &&
						modalClosed &&
						cooldownDegradedToToast &&
						!!cooldownToastLink &&
						reopenedFromToast,
					slotCount,
					addLocked,
					hasTrackBNoticeLink,
					noModalOnTrackB,
					blindNotActivated,
					winnerNotActivated,
					modalOpened: !!modal,
					hasContextBanner,
					hasBonusBlock,
					highlightedCount,
					trustCount,
					licenseInitiallyCollapsed,
					licenseExpanded,
					emptyNoticeShown,
					invalidKeyErrorShown,
					modalClosed,
					cooldownDegradedToToast,
					reopenedFromToast,
				};
			})()`);

			reporter.record(
				'Freemium Split Chat: 2-Slot Cap, Blind/Winner Lock & ProUpgradeModal Flow',
				splitLock.success,
				`Slots=${splitLock.slotCount}, AddLocked=${splitLock.addLocked}, TrackBToast=${splitLock.hasTrackBNoticeLink}, Modal=${splitLock.modalOpened}(highlight=${splitLock.highlightedCount}, trust=${splitLock.trustCount}, bonus=${splitLock.hasBonusBlock}, toggle=${splitLock.licenseInitiallyCollapsed}->${splitLock.licenseExpanded}), CooldownToast=${splitLock.cooldownDegradedToToast}->${splitLock.reopenedFromToast}, EmptyNotice=${splitLock.emptyNoticeShown}, InvalidKeyErr=${splitLock.invalidKeyErrorShown}, Closed=${splitLock.modalClosed}`,
				Date.now() - tSplitLock,
			);

			// 1-1. Freemium Split Chat Happy Path: 무료 2슬롯으로 실제 프롬프트 전송 및 병렬 스트리밍 완료
			const tSplitFreeHappy = Date.now();
			await sendSplitPromptPhysically(client, input, 'E2E_FREEMIUM_SPLIT_2SLOT');
			const freeSplitRes = await client.evaluate(`(async () => {
				const deadline = Date.now() + 8000;
				let cards = [];
				while (Date.now() < deadline) {
					cards = Array.from(document.querySelectorAll('.lumina-split-root .lumina-split-card__content')).map((el) => el.textContent || '');
					if (
						cards.length >= 2 &&
						cards[0].includes('[RESP:mock-model-a]') &&
						cards[1].includes('[RESP:mock-model-b]') &&
						cards[0].includes('E2E_FREEMIUM_SPLIT_2SLOT') &&
						cards[1].includes('E2E_FREEMIUM_SPLIT_2SLOT')
					) {
						return { success: true, cardCount: cards.length };
					}
					await new Promise((r) => setTimeout(r, 120));
				}
				return { success: false, cardCount: cards.length, previews: cards.map((c) => c.slice(0, 60)) };
			})()`);
			reporter.record(
				'Freemium Split Chat Happy Path: 2-Slot Parallel Streaming Completes',
				Boolean(freeSplitRes.success),
				freeSplitRes.success
					? `Cards=${freeSplitRes.cardCount} streamed A/B`
					: `Cards=${freeSplitRes.cardCount}, Previews=${JSON.stringify(freeSplitRes.previews)}`,
				Date.now() - tSplitFreeHappy,
			);
		} finally {
			await client.evaluate(`
				document.querySelector('.lumina-pro-upgrade-modal__close-btn')?.click();
				document.querySelectorAll('.notice').forEach((n) => n.remove());
				app.workspace.getLeavesOfType('lumina-split-chat').forEach((l) => l.detach());
			`);
		}

		// 2. Batch Studio Freemium 잠금 (5개 제한 + Custom Prompt / Auto-Watch / Orphans, 5건 한도 내 일괄 수락 허용)
		await runBatchFreemiumCheck(client, reporter);

		// 3. Voice-to-Note Freemium 잠금 (설정 잠금 + 5분(300초) 초과 오디오 차단)
		await runProMcpFreemiumIsolationSuite(client, reporter, 'voice');
		const tVoiceLock = Date.now();
		try {
			await client.evaluate(`(async () => {
				app.setting.open();
				app.setting.openTabById('lumina');
				const deadline = Date.now() + 3000;
				while (Date.now() < deadline) {
					if (document.querySelector('.lumina-settings__nav-btn')) break;
					await new Promise((r) => setTimeout(r, 100));
				}
			})()`);
			await sleep(200);

			const settingLock = await client.evaluate(`(async () => {
				try {
					const container = app.setting.activeTab?.containerEl;
					const navBtns = Array.from(container?.querySelectorAll('.lumina-settings__nav-btn') || []);
					navBtns[4]?.click();
					await new Promise((r) => setTimeout(r, 200));
					const voiceAcc = container?.querySelector('.lumina-voice-accordion');
					if (voiceAcc && !voiceAcc.hasAttribute('open')) {
						voiceAcc.querySelector('summary')?.click();
						await new Promise((r) => setTimeout(r, 100));
					}
					const voiceAdv = voiceAcc?.querySelector('details.lumina-advanced-details');
					if (voiceAdv && !voiceAdv.hasAttribute('open')) {
						voiceAdv.querySelector('summary')?.click();
						await new Promise((r) => setTimeout(r, 100));
					}
					const proBadges = container?.querySelectorAll('.lumina-pro-badge-inline')?.length || 0;
					const lockedTextarea = !!container?.querySelector('textarea.is-locked[readonly]');
					return { proBadges, lockedTextarea };
				} finally {
					app.setting.close();
				}
			})()`);

			// Voice Studio 탭 Freemium 잠금 확인 (Pro 템플릿 칩 2종 잠금 + 클릭 시 우측 Pro 미리보기 배지 노출)
			const studioLock = await client.evaluate(`(async () => {
				try {
					app.workspace.getLeavesOfType('lumina-voice-studio').forEach((l) => l.detach());
					app.commands.executeCommandById('lumina:open-voice-studio');
					const dead = Date.now() + 3500;
					while (Date.now() < dead) {
						if (document.querySelector('.lumina-voice-studio')) break;
						await new Promise((r) => setTimeout(r, 80));
					}
					const studio = document.querySelector('.lumina-voice-studio');
					const lockedChips = Array.from(studio?.querySelectorAll('.lumina-vs-tpl-chip.is-locked') || []);
					let previewProBadgeShown = false;
					if (lockedChips.length > 0) {
						lockedChips[lockedChips.length - 1].click();
						await new Promise((r) => setTimeout(r, 120));
						previewProBadgeShown = Boolean(studio?.querySelector('.lumina-vs-tpl-preview__pro-pill'));
					}
					return {
						studioMounted: Boolean(studio),
						lockedChipCount: lockedChips.length,
						previewProBadgeShown,
					};
				} finally {
					app.workspace.getLeavesOfType('lumina-voice-studio').forEach((l) => l.detach());
				}
			})()`);

			// 305초(4000Hz 8-bit 모노 PCM WAV) 생성 후 transcribeVaultFile 호출 시 STT 요청 0건 + 차단 확인
			mockServer.clearRequests();
			const durationCheck = await client.evaluate(`(async () => {
				const lumina = app.plugins.plugins['lumina'];
				const sr = 4000;
				const sec = 305;
				const samples = sr * sec;
				const buf = new ArrayBuffer(44 + samples);
				const dv = new DataView(buf);
				const w = (o, s) => { for (let i = 0; i < s.length; i++) dv.setUint8(o + i, s.charCodeAt(i)); };
				w(0, 'RIFF');
				dv.setUint32(4, 36 + samples, true);
				w(8, 'WAVE');
				w(12, 'fmt ');
				dv.setUint32(16, 16, true);
				dv.setUint16(20, 1, true);
				dv.setUint16(22, 1, true);
				dv.setUint32(24, sr, true);
				dv.setUint32(28, sr, true);
				dv.setUint16(32, 1, true);
				dv.setUint16(34, 8, true);
				w(36, 'data');
				dv.setUint32(40, samples, true);

				const folder = '__lumina_e2e_voice_audio__';
				try {
					const existingFolder = app.vault.getAbstractFileByPath(folder);
					if (existingFolder) await app.vault.delete(existingFolder, true);
					await app.vault.createFolder(folder);
					const wavFile = await app.vault.createBinary(folder + '/too_long_305s.wav', buf);

					document.querySelectorAll('.notice').forEach((n) => n.remove());
					await lumina.voiceNoteManager.transcribeVaultFile(wavFile);
					await new Promise((r) => setTimeout(r, 200));
					const hasLockNotice =
						!!document.querySelector('.notice .lumina-pro-notice-link') ||
						!!document.querySelector('.lumina-pro-upgrade-modal');
					return { hasLockNotice };
				} finally {
					document.querySelector('.lumina-pro-upgrade-modal__close-btn')?.click();
					const f = app.vault.getAbstractFileByPath(folder);
					if (f) await app.vault.delete(f, true);
					document.querySelectorAll('.notice').forEach((n) => n.remove());
				}
			})()`);

			const sttAfterBlocked = mockServer.getSttRequests().length;
			reporter.record(
				'Freemium Voice-to-Note: Settings Badges/Readonly Vocab, Studio Template Locks & 5-Min (305s) Audio Gate',
				settingLock.proBadges >= 4 &&
					settingLock.lockedTextarea &&
					studioLock.studioMounted &&
					studioLock.lockedChipCount === 2 &&
					studioLock.previewProBadgeShown &&
					durationCheck.hasLockNotice &&
					sttAfterBlocked === 0,
				`ProBadges=${settingLock.proBadges}, LockedVocab=${settingLock.lockedTextarea}, StudioLock=${studioLock.studioMounted}/${studioLock.lockedChipCount}/${studioLock.previewProBadgeShown}, >300sNotice=${durationCheck.hasLockNotice}, SttRequests=${sttAfterBlocked}`,
				Date.now() - tVoiceLock,
			);

			// 3-0. Freemium Voice-to-Note Happy Path: 5분 이내(2초) 오디오는 LLM 호출 없이 순수 받아쓰기로 정상 저장
			const tVoiceHappy = Date.now();
			mockServer.clearRequests();
			const shortVoiceRes = await client.evaluate(`(async () => {
				const lumina = app.plugins.plugins['lumina'];
				const folder = '__lumina_e2e_voice_audio__';
				const notePath = '__lumina_e2e_voice_test__.md';
				const prevVoice = lumina.settings.voiceNote ? JSON.parse(JSON.stringify(lumina.settings.voiceNote)) : null;
				let leaf = null;
				try {
					lumina.settings.voiceNote = {
						...(lumina.settings.voiceNote || {}),
						sttMode: 'provider',
						sttProviderId: 'e2e-mock-prov',
						audioFolder: folder,
						audioStorageMode: 'discard',
						recordMode: 'post-process',
						defaultTemplate: 'verbatim',
					};
					await lumina.saveSettings();

					const oldFolder = app.vault.getAbstractFileByPath(folder);
					if (oldFolder) await app.vault.delete(oldFolder, true);
					const oldNote = app.vault.getAbstractFileByPath(notePath);
					if (oldNote) await app.vault.delete(oldNote, true);

					await app.vault.createFolder(folder);
					const targetNote = await app.vault.create(notePath, '# Freemium Voice Test\\n');
					leaf = app.workspace.getLeaf(false);
					await leaf.openFile(targetNote);
					app.workspace.setActiveLeaf(leaf, { focus: true });
					await new Promise((r) => setTimeout(r, 250));

					// 2초 8-bit PCM WAV 생성
					const sr = 4000;
					const sec = 2;
					const samples = sr * sec;
					const buf = new ArrayBuffer(44 + samples);
					const dv = new DataView(buf);
					const w = (o, s) => { for (let i = 0; i < s.length; i++) dv.setUint8(o + i, s.charCodeAt(i)); };
					w(0, 'RIFF');
					dv.setUint32(4, 36 + samples, true);
					w(8, 'WAVE');
					w(12, 'fmt ');
					dv.setUint32(16, 16, true);
					dv.setUint16(20, 1, true);
					dv.setUint16(22, 1, true);
					dv.setUint32(24, sr, true);
					dv.setUint32(28, sr, true);
					dv.setUint16(32, 1, true);
					dv.setUint16(34, 8, true);
					w(36, 'data');
					dv.setUint32(40, samples, true);

					const shortWav = await app.vault.createBinary(folder + '/short_2s.wav', buf);
					await lumina.voiceNoteManager.transcribeVaultFile(shortWav);

					let verbatimSaved = false;
					const dead = Date.now() + 6000;
					while (Date.now() < dead) {
						const txt = await app.vault.read(targetNote);
						if (txt.includes('VoiceTargetLink')) {
							verbatimSaved = true;
							break;
						}
						await new Promise((r) => setTimeout(r, 120));
					}

					// PostActionBar에서 Pro 전용 custom 템플릿 선택 시 무료 템플릿 유지 + Pro 잠금 안내 확인
					let reviewCustomBlocked = false;
					const reviewSel = document.querySelector('.lumina-voice-review-bar .lumina-voice-rselect');
					if (reviewSel) {
						document.querySelectorAll('.notice').forEach((n) => n.remove());
						document.querySelector('.lumina-pro-upgrade-modal__close-btn')?.click();
						const sSet = Object.getOwnPropertyDescriptor(window.HTMLSelectElement.prototype, 'value').set;
						sSet.call(reviewSel, 'custom');
						reviewSel.dispatchEvent(new Event('change', { bubbles: true }));
						await new Promise((r) => setTimeout(r, 150));
						const hasLockUi =
							!!document.querySelector('.notice .lumina-pro-notice-link') ||
							!!document.querySelector('.lumina-pro-upgrade-modal');
						reviewCustomBlocked = reviewSel.value === 'verbatim' && hasLockUi;
						document.querySelector('.lumina-pro-upgrade-modal__close-btn')?.click();
						document.querySelectorAll('.notice').forEach((n) => n.remove());
					}

					lumina.voiceNoteManager?.applyReview?.();

					// VoiceRecorderPill에서도 Pro 전용 custom 템플릿 선택 시 무료 템플릿 유지 + Pro 잠금 안내 확인
					let pillCustomBlocked = false;
					const origMediaDevices = navigator.mediaDevices;
					const origGetUserMedia = origMediaDevices?.getUserMedia?.bind(origMediaDevices);
					const AudioCtx = window.AudioContext || window.webkitAudioContext;
					const audioCtx = new AudioCtx();
					await audioCtx.resume().catch(() => {});
					const dest = audioCtx.createMediaStreamDestination();
					const osc = audioCtx.createOscillator();
					osc.connect(dest);
					osc.start();
					if (!navigator.mediaDevices) {
						Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { getUserMedia: async () => dest.stream } });
					} else {
						navigator.mediaDevices.getUserMedia = async () => dest.stream;
					}
					try {
						await lumina.voiceNoteManager.toggleRecording();
						const pDead = Date.now() + 3500;
						while (Date.now() < pDead) {
							if (document.querySelector('.lumina-voice-pill .lumina-voice-select')) break;
							await new Promise((r) => setTimeout(r, 80));
						}
						const pillSel = document.querySelector('.lumina-voice-pill .lumina-voice-select');
						if (pillSel) {
							const sSet = Object.getOwnPropertyDescriptor(window.HTMLSelectElement.prototype, 'value').set;
							sSet.call(pillSel, 'custom');
							pillSel.dispatchEvent(new Event('change', { bubbles: true }));
							await new Promise((r) => setTimeout(r, 150));
							const hasLockUi =
								!!document.querySelector('.notice .lumina-pro-notice-link') ||
								!!document.querySelector('.lumina-pro-upgrade-modal');
							pillCustomBlocked = pillSel.value === 'verbatim' && hasLockUi;
							document.querySelector('.lumina-pro-upgrade-modal__close-btn')?.click();
							document.querySelectorAll('.notice').forEach((n) => n.remove());
						}
					} finally {
						lumina.voiceNoteManager?.cancelRecording?.();
						try { osc.stop(); } catch {}
						try { await audioCtx.close(); } catch {}
						if (origMediaDevices && origGetUserMedia) origMediaDevices.getUserMedia = origGetUserMedia;
					}

					return { verbatimSaved, reviewCustomBlocked, pillCustomBlocked };
				} finally {
					lumina.voiceNoteManager?.cancelRecording?.();
					leaf?.detach?.();
					if (prevVoice === null) delete lumina.settings.voiceNote;
					else lumina.settings.voiceNote = prevVoice;
					await lumina.saveSettings();
					const f = app.vault.getAbstractFileByPath(folder);
					if (f) await app.vault.delete(f, true);
					const n = app.vault.getAbstractFileByPath(notePath);
					if (n) await app.vault.delete(n, true);
				}
			})()`);
			const freeSttCalls = mockServer.getSttRequests().length;
			const freeLlmCalls = mockServer.getChatRequests().length;
			reporter.record(
				'Freemium Voice-to-Note Happy Path: <=5-Min (2s) Verbatim Saves Without LLM Call & Blocks Custom Template',
				shortVoiceRes.verbatimSaved &&
					shortVoiceRes.reviewCustomBlocked &&
					shortVoiceRes.pillCustomBlocked &&
					freeSttCalls === 1 &&
					freeLlmCalls === 0,
				`Saved=${shortVoiceRes.verbatimSaved}, ReviewCustomBlocked=${shortVoiceRes.reviewCustomBlocked}, PillCustomBlocked=${shortVoiceRes.pillCustomBlocked}, STT=${freeSttCalls}, LLM=${freeLlmCalls}`,
				Date.now() - tVoiceHappy,
			);

			// 3-0b. Freemium Voice-to-Note 5분 소프트캡 UI: 30초 전 경고 배지/토스트 -> 5분 초과 연장 배지/토스트 -> 원본 오디오 보존 + 트림 전사
			const tVoiceSoftCap = Date.now();
			mockServer.clearRequests();
			const softCapRes = await client.evaluate(`(async () => {
				const lumina = app.plugins.plugins['lumina'];
				const folder = '__lumina_e2e_voice_audio__';
				const notePath = '__lumina_e2e_voice_softcap__.md';
				const prevVoice = lumina.settings.voiceNote ? JSON.parse(JSON.stringify(lumina.settings.voiceNote)) : null;
				const origMediaDevices = navigator.mediaDevices;
				const origGetUserMedia = origMediaDevices?.getUserMedia?.bind(origMediaDevices);
				const AudioCtx = window.AudioContext || window.webkitAudioContext;
				const audioCtx = new AudioCtx();
				await audioCtx.resume().catch(() => {});
				const dest = audioCtx.createMediaStreamDestination();
				const osc = audioCtx.createOscillator();
				osc.connect(dest);
				osc.start();
				let leaf = null;
				try {
					lumina.settings.voiceNote = {
						...(lumina.settings.voiceNote || {}),
						sttMode: 'provider',
						sttProviderId: 'e2e-mock-prov',
						audioFolder: folder,
						audioStorageMode: 'discard',
						recordMode: 'post-process',
						defaultTemplate: 'verbatim',
					};
					await lumina.saveSettings();

					const oldFolder = app.vault.getAbstractFileByPath(folder);
					if (oldFolder) await app.vault.delete(oldFolder, true);
					const oldNote = app.vault.getAbstractFileByPath(notePath);
					if (oldNote) await app.vault.delete(oldNote, true);

					await app.vault.createFolder(folder);
					const targetNote = await app.vault.create(notePath, '# Freemium Voice Soft-Cap Test\\n');
					leaf = app.workspace.getLeaf(false);
					await leaf.openFile(targetNote);
					app.workspace.setActiveLeaf(leaf, { focus: true });
					await new Promise((r) => setTimeout(r, 200));

					if (!navigator.mediaDevices) {
						Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { getUserMedia: async () => dest.stream } });
					} else {
						navigator.mediaDevices.getUserMedia = async () => dest.stream;
					}

					await lumina.voiceNoteManager.toggleRecording();
					const pDead = Date.now() + 3500;
					while (Date.now() < pDead) {
						if (document.querySelector('.lumina-voice-pill')) break;
						await new Promise((r) => setTimeout(r, 60));
					}

					const onElapsed = lumina.voiceNoteManager?.recorder?.callbacks?.onElapsed;
					if (typeof onElapsed !== 'function') {
						return { success: false, reason: 'recorder.callbacks.onElapsed unavailable' };
					}

					// 1) 4분 30초(270초) 시점: 30초 전 사전 경고 배지 + 타이머 클래스 + Notice 확인
					document.querySelectorAll('.notice').forEach((n) => n.remove());
					onElapsed(270);
					await new Promise((r) => setTimeout(r, 40));
					const warningBannerOk = Boolean(document.querySelector('.lumina-voice-limit-banner.is-warning'));
					const warningTimerOk = Boolean(document.querySelector('.lumina-voice-timer.is-warning'));
					const warningNoticeOk = document.querySelectorAll('.notice').length > 0;

					// 2) 5분 초과(301초) 시점: 강제 종료 없이 연장 녹음 배지 + 타이머 클래스 + Notice 확인
					document.querySelectorAll('.notice').forEach((n) => n.remove());
					onElapsed(301);
					await new Promise((r) => setTimeout(r, 60));
					const extendedBannerOk = Boolean(document.querySelector('.lumina-voice-limit-banner.is-over-limit'));
					const extendedTimerOk = Boolean(document.querySelector('.lumina-voice-timer.is-over-limit'));
					const extendedNoticeOk = document.querySelectorAll('.notice').length > 0;
					const stillRecordingOk = Boolean(document.querySelector('.lumina-voice-pill')) && Boolean(lumina.voiceNoteManager?.recorder);

					// 실제 오디오 프레임 수집 후 중지/전사
					await new Promise((r) => setTimeout(r, 850));
					document.querySelectorAll('.notice').forEach((n) => n.remove());
					document.querySelector('.lumina-pro-upgrade-modal__close-btn')?.click();
					await lumina.voiceNoteManager.stopAndProcess();

					let noteUpdatedOk = false;
					let hasAudioEmbed = false;
					const nDead = Date.now() + 8000;
					while (Date.now() < nDead) {
						const txt = await app.vault.read(targetNote);
						hasAudioEmbed = txt.includes('![[' + folder + '/');
						if (hasAudioEmbed && txt.includes('VoiceTargetLink')) {
							noteUpdatedOk = true;
							break;
						}
						await new Promise((r) => setTimeout(r, 120));
					}

					const audioFolderObj = app.vault.getAbstractFileByPath(folder);
					const preservedAudioFiles = Array.isArray(audioFolderObj?.children) ? audioFolderObj.children.length : 0;

					return {
						success:
							warningBannerOk &&
							warningTimerOk &&
							warningNoticeOk &&
							extendedBannerOk &&
							extendedTimerOk &&
							extendedNoticeOk &&
							stillRecordingOk &&
							noteUpdatedOk &&
							hasAudioEmbed &&
							preservedAudioFiles >= 1,
						warningBannerOk,
						warningTimerOk,
						warningNoticeOk,
						extendedBannerOk,
						extendedTimerOk,
						extendedNoticeOk,
						stillRecordingOk,
						noteUpdatedOk,
						hasAudioEmbed,
						preservedAudioFiles,
					};
				} finally {
					lumina.voiceNoteManager?.cancelRecording?.();
					try { osc.stop(); } catch {}
					try { await audioCtx.close(); } catch {}
					if (origMediaDevices && origGetUserMedia) origMediaDevices.getUserMedia = origGetUserMedia;
					document.querySelector('.lumina-pro-upgrade-modal__close-btn')?.click();
					document.querySelectorAll('.notice').forEach((n) => n.remove());
					leaf?.detach?.();
					if (prevVoice === null) delete lumina.settings.voiceNote;
					else lumina.settings.voiceNote = prevVoice;
					await lumina.saveSettings();
					const f = app.vault.getAbstractFileByPath(folder);
					if (f) await app.vault.delete(f, true);
					const n = app.vault.getAbstractFileByPath(notePath);
					if (n) await app.vault.delete(n, true);
				}
			})()`, 25000);
			const softCapSttReqs = mockServer.getSttRequests();
			const softCapSttCalls = softCapSttReqs.length;
			const softCapSttPayloadOk =
				softCapSttCalls === 1 &&
				Number(softCapSttReqs[0]?.byteLength) > 0 &&
				Boolean(softCapSttReqs[0]?.filename);
			const softCapLlmCalls = mockServer.getChatRequests().length;
			// 실제 5분 이상 오디오 트리밍 로직은 단위 테스트로 검증하며, E2E에서는 소프트캡 경고·배지·전체 오디오 보존·STT 전송을 검증합니다.
			reporter.record(
				'Freemium Voice-to-Note 5-Min Soft-Cap: 30s Warning, Extended Badge, Full Audio Preserved & Soft-Cap STT Request',
				Boolean(softCapRes.success) && softCapSttPayloadOk && softCapLlmCalls === 0,
				softCapRes.reason ||
					`Warn=${softCapRes.warningBannerOk}/${softCapRes.warningTimerOk}/${softCapRes.warningNoticeOk}, Ext=${softCapRes.extendedBannerOk}/${softCapRes.extendedTimerOk}/${softCapRes.extendedNoticeOk}, Active=${softCapRes.stillRecordingOk}, AudioSaved=${softCapRes.preservedAudioFiles}, Note=${softCapRes.noteUpdatedOk}, STT=${softCapSttCalls}(bytes=${softCapSttReqs[0]?.byteLength || 0}), LLM=${softCapLlmCalls}`,
				Date.now() - tVoiceSoftCap,
			);
		} catch (err) {
			reporter.record('Freemium Voice-to-Note Gate', false, err.message, Date.now() - tVoiceLock);
		}

		// 3-1. Freemium Vault Health: 무료 진단 노출 + Pro 치유 버튼 잠금(🔒 & 모달/토스트)
		await runHealthFreemiumCheck(client, reporter);
		await runProMcpFreemiumIsolationSuite(client, reporter, 'health');
		await runProMcpFreemiumIsolationSuite(client, reporter, 'graph');

		// 4. LicenseSection 라이선스 활성화 -> 무재시작 라이브 잠금 해제 -> Refresh -> Deactivate -> 재잠금 검증
		const tLicenseLive = Date.now();
		try {
			const liveRes = await client.evaluate(`(async () => {
				const lumina = app.plugins.plugins['lumina'];
				const lm = lumina?.licenseManager;
				const clientObj = lm?.client;
				if (!lumina || !lm || !clientObj) {
					return { success: false, reason: 'LicenseManager or client unavailable' };
				}

				const LICENSE_SECRET_KEY = 'lumina-pro-license-key';
				const LICENSE_STORAGE_KEY = 'lumina-license-state';
				const origSecretStorage = app.secretStorage;
				const origGetSecret = origSecretStorage?.getSecret?.bind(origSecretStorage);
				const origSetSecret = origSecretStorage?.setSecret?.bind(origSecretStorage);
				const memorySecrets = new Map();
				const origLocalCache = typeof app.loadLocalStorage === 'function'
					? app.loadLocalStorage(LICENSE_STORAGE_KEY)
					: null;
				const origWindowLocalCache = (() => {
					try {
						return window.localStorage.getItem(LICENSE_STORAGE_KEY);
					} catch {
						return null;
					}
				})();

				const origActivate = clientObj.activate.bind(clientObj);
				const origValidate = clientObj.validate.bind(clientObj);
				const origDeactivate = clientObj.deactivate.bind(clientObj);

				const waitFor = async (fn, timeoutMs = 3500) => {
					const deadline = Date.now() + timeoutMs;
					while (Date.now() < deadline) {
						const val = fn();
						if (val) return val;
						await new Promise((r) => setTimeout(r, 50));
					}
					return null;
				};

				try {
					if (origSecretStorage && origGetSecret && origSetSecret) {
						origSecretStorage.getSecret = (key) => {
							if (key === LICENSE_SECRET_KEY) {
								return memorySecrets.get(key) ?? null;
							}
							return origGetSecret(key);
						};
						origSecretStorage.setSecret = (key, val) => {
							if (key === LICENSE_SECRET_KEY) {
								memorySecrets.set(key, val);
								return;
							}
							origSetSecret(key, val);
						};
					}

					let activateMode = 'limit';
					let validateCalls = 0;
					let deactivateCalls = 0;

					clientObj.activate = async () => {
						if (activateMode === 'limit') {
							return { ok: false, code: 'activation_limit', detail: 'Activation limit reached (E2E)' };
						}
						return {
							ok: true,
							data: {
								activationId: 'e2e-act-1',
								status: 'granted',
								expiresAt: null,
								activationsCount: 1,
								limitActivations: 3,
							},
						};
					};
					clientObj.validate = async (key, activationId) => {
						validateCalls += 1;
						return {
							ok: true,
							data: {
								activationId: activationId ?? 'e2e-act-1',
								status: 'granted',
								expiresAt: null,
								activationsCount: 1,
								limitActivations: 3,
							},
						};
					};
					clientObj.deactivate = async () => {
						deactivateCalls += 1;
						return { ok: true };
					};

					// Obsidian 1.15+ 팝아웃 설정 창과 기존 모달 설정 창을 모두 지원하기 위해 activeTab 루트와 ownerDocument를 기준으로 탐색
					const getSettingRoot = () => app.setting?.activeTab?.containerEl || document;
					const getSettingDoc = () => app.setting?.activeTab?.containerEl?.ownerDocument || document;
					const queryInAnyDoc = (sel) => getSettingDoc().querySelector(sel) || document.querySelector(sel);

					// 1) manage-pro-license 커맨드로 Misc 라이선스 섹션 오픈
					app.commands.executeCommandById('lumina:manage-pro-license');
					const section = await waitFor(() => getSettingRoot().querySelector('.lumina-license-section'));
					if (!section) return { success: false, reason: 'LicenseSection did not open via command' };

					const inputEl = section.querySelector('input');
					const activateBtn = section.querySelector('.setting-item-control button');
					if (!inputEl || !activateBtn) {
						return { success: false, reason: 'License input or activate button missing' };
					}

					// 2) activation_limit 오류 및 인라인 포털 링크 노출 확인
					inputEl.value = 'LUMI-LIVE-TEST-E2E1';
					activateBtn.click();
					const limitErrOk = await waitFor(() => {
						const errEl = getSettingRoot().querySelector('.lumina-license-error');
						const portalEl = errEl?.querySelector('.lumina-license-portal-inline');
						return errEl && !errEl.classList.contains('is-hidden') && !!portalEl;
					});

					// 3) 성공 활성화 -> 활성 상태 배지/마스킹 키/기기 수 렌더링 확인
					activateMode = 'ok';
					activateBtn.click();
					const activeSection = await waitFor(() => {
						const sec = getSettingRoot().querySelector('.lumina-license-section');
						if (!sec?.querySelector('.lumina-license-badge.is-active')) return null;
						return sec;
					});
					const activeText = activeSection?.textContent || '';
					const activeUiOk =
						Boolean(activeSection) &&
						activeText.includes('LUMI••••E2E1') &&
						activeText.includes('1 / 3');

					app.setting.close();
					await new Promise((r) => setTimeout(r, 150));

					// 4) 무재시작 라이브 잠금 해제 확인 (FolderWatchManager + StatusBar + Split Chat + Batch Watch)
					const watchMgrUnlocked = await waitFor(
						() => lumina.folderWatchManager && document.querySelector('.status-bar-item.lumina-watch-statusbar'),
					);

					app.workspace.getLeavesOfType('lumina-split-chat').forEach((l) => l.detach());
					app.commands.executeCommandById('lumina:open-split-chat');
					const splitUnlocked = await waitFor(() => {
						const addBtn = document.querySelector('.lumina-split-root .lumina-split-header__add-btn');
						return addBtn && !addBtn.classList.contains('is-locked');
					});
					app.workspace.getLeavesOfType('lumina-split-chat').forEach((l) => l.detach());
					await new Promise((r) => setTimeout(r, 100));

					app.workspace.getLeavesOfType('lumina-batch-studio').forEach((l) => l.detach());
					app.commands.executeCommandById('lumina:open-batch-studio');
					const batchStudio = await waitFor(() => document.querySelector('div.lumina-batch-studio'));
					batchStudio?.querySelector('.lumina-batch-main-tab[data-tab="watch"]')?.click();
					await new Promise((r) => setTimeout(r, 150));
					const watchUnlocked =
						Boolean(batchStudio?.querySelector('.lumina-watch-pane')) &&
						!batchStudio.querySelector('.lumina-watch-pro-card');
					app.workspace.getLeavesOfType('lumina-batch-studio').forEach((l) => l.detach());
					await new Promise((r) => setTimeout(r, 100));

					// Voice-to-Note 설정 섹션 잠금 해제 확인 (PRO 배지 0 + readonly 잠금 해제)
					app.setting.open();
					app.setting.openTabById('lumina');
					const voiceSettingsUnlocked = await waitFor(() => {
						const c = app.setting.activeTab?.containerEl;
						const btns = Array.from(c?.querySelectorAll('.lumina-settings__nav-btn') || []);
						if (btns.length < 5) return null;
						if (!btns[4]?.classList.contains('is-active')) btns[4]?.click();
						const voiceAcc = c?.querySelector('.lumina-voice-accordion');
						if (voiceAcc && !voiceAcc.hasAttribute('open')) voiceAcc.querySelector('summary')?.click();
						const voiceAdv = voiceAcc?.querySelector('details.lumina-advanced-details');
						if (voiceAdv && !voiceAdv.hasAttribute('open')) voiceAdv.querySelector('summary')?.click();
						const badges = c?.querySelectorAll('.lumina-pro-badge-inline')?.length ?? -1;
						const lockedTa = c?.querySelector('textarea.is-locked');
						const hasVoiceHeading = Boolean(voiceAcc && (voiceAcc.querySelector('summary')?.textContent || '').trim().length > 0);
						return hasVoiceHeading && badges === 0 && !lockedTa;
					});
					app.setting.close();
					await new Promise((r) => setTimeout(r, 120));

					// Voice Studio 탭 Pro 잠금 해제 확인 (잠긴 템플릿 칩 0)
					app.workspace.getLeavesOfType('lumina-voice-studio').forEach((l) => l.detach());
					app.commands.executeCommandById('lumina:open-voice-studio');
					const voiceStudioPanel = await waitFor(() => document.querySelector('.lumina-voice-studio'));
					const voiceStudioUnlocked =
						Boolean(voiceStudioPanel) &&
						(voiceStudioPanel?.querySelectorAll('.lumina-vs-tpl-chip').length ?? 0) >= 5 &&
						(voiceStudioPanel?.querySelectorAll('.lumina-vs-tpl-chip.is-locked').length ?? -1) === 0;
					app.workspace.getLeavesOfType('lumina-voice-studio').forEach((l) => l.detach());
					await new Promise((r) => setTimeout(r, 100));

					// Vault Health Pro 버튼(Orphan Bulk + Broken Links) 잠금 해제 확인
					app.workspace.getLeavesOfType('lumina-vault-health').forEach((l) => l.detach());
					app.commands.executeCommandById('lumina:open-vault-health');
					const healthRoot = await waitFor(() => document.querySelector('div.lumina-vault-health'));
					healthRoot?.querySelector('[data-tab="orphans"]')?.click();
					await new Promise((r) => setTimeout(r, 150));
					const orphanBulkBtns = healthRoot?.querySelectorAll('.lumina-orphan-bulk-actions button') || [];
					const healthUnlocked =
						Boolean(healthRoot) &&
						orphanBulkBtns.length > 0 &&
						(healthRoot.querySelectorAll('.lumina-orphan-bulk-actions button.is-locked').length === 0);
					app.workspace.getLeavesOfType('lumina-vault-health').forEach((l) => l.detach());
					await new Promise((r) => setTimeout(r, 100));

					// Deep Research Pro 잠금 해제 확인 (깊이 버튼 자물쇠 0 + 템플릿 PRO 옵션 0)
					app.workspace.getLeavesOfType('lumina-deep-research').forEach((l) => l.detach());
					app.commands.executeCommandById('lumina:open-deep-research');
					const researchPanel = await waitFor(() => document.querySelector('.lumina-research-panel'));
					const researchDepthBtns = Array.from(
						researchPanel?.querySelectorAll('.lumina-option-group')[1]?.querySelectorAll('button') || [],
					);
					const researchDepthLocks = researchDepthBtns.filter((b) => (b.textContent || '').includes('🔒')).length;
					const researchTplOpts = Array.from(
						researchPanel?.querySelectorAll('select.lumina-template-select option') || [],
					);
					const researchTplLocks = researchTplOpts.filter((o) => (o.textContent || '').includes('🔒 PRO')).length;
					const researchUnlocked =
						Boolean(researchPanel) &&
						researchDepthBtns.length >= 2 &&
						researchDepthLocks === 0 &&
						researchTplOpts.length >= 2 &&
						researchTplLocks === 0;
					app.workspace.getLeavesOfType('lumina-deep-research').forEach((l) => l.detach());
					await new Promise((r) => setTimeout(r, 100));

					// Source-to-Note Pro 잠금 해제 확인 (상시 렌더링되는 템플릿 셀렉터 옵션 2개 이상 & 자물쇠 0)
					app.workspace.getLeavesOfType('lumina-source-capture').forEach((l) => l.detach());
					app.commands.executeCommandById('lumina:open-source-capture');
					const capturePanel = await waitFor(() => document.querySelector('.lumina-capture-panel.is-studio'));
					const captureTplOptions = Array.from(
						capturePanel?.querySelectorAll('#capture-template-select option') || [],
					);
					const captureTplLocks = captureTplOptions.filter((o) => (o.textContent || '').includes('🔒')).length;
					const captureUnlocked = Boolean(capturePanel) && captureTplOptions.length >= 2 && captureTplLocks === 0;
					app.workspace.getLeavesOfType('lumina-source-capture').forEach((l) => l.detach());
					await new Promise((r) => setTimeout(r, 100));

					// Daily Note AI Pro 잠금 해제 확인 (회고 탭 프리셋 자물쇠 0)
					app.workspace.getLeavesOfType('lumina-daily-hub').forEach((l) => l.detach());
					app.commands.executeCommandById('lumina:open-daily-hub');
					const dailyHub = await waitFor(() => document.querySelector('.lumina-daily-hub'));
					dailyHub?.querySelectorAll('button.lumina-daily-hub__tab')[1]?.click();
					await new Promise((r) => setTimeout(r, 150));
					const dailyPresetBtns = Array.from(
						dailyHub?.querySelectorAll('button.lumina-daily-preset') || [],
					);
					const dailyPresetLocks = dailyPresetBtns.filter((b) => (b.textContent || '').includes('🔒')).length;
					const dailyUnlocked = Boolean(dailyHub) && dailyPresetBtns.length >= 2 && dailyPresetLocks === 0;
					app.workspace.getLeavesOfType('lumina-daily-hub').forEach((l) => l.detach());
					await new Promise((r) => setTimeout(r, 100));

					// 5) Refresh Status 클릭 -> validate 호출 및 활성 상태 유지 확인
					app.commands.executeCommandById('lumina:manage-pro-license');
					const manageButtons = await waitFor(() => {
						const btns = getSettingRoot().querySelectorAll('.lumina-license-section .setting-item-control button');
						return btns.length >= 3 ? btns : null;
					});
					manageButtons?.[0]?.click();
					const refreshedOk = await waitFor(
						() => validateCalls >= 1 && !!getSettingRoot().querySelector('.lumina-license-section .lumina-license-badge.is-active'),
					);

					// 6) Deactivate Device 클릭 -> ConfirmModal 확인 -> 즉시 재잠금 확인
					const deactivateBtn = getSettingRoot().querySelectorAll('.lumina-license-section .setting-item-control button')[1];
					deactivateBtn?.click();
					const proceedBtn = await waitFor(() => queryInAnyDoc('.modal-container button.mod-cta'));
					proceedBtn?.click();

					const deactivatedToFree = await waitFor(() => {
						const sec = getSettingRoot().querySelector('.lumina-license-section');
						return sec && !sec.querySelector('.lumina-license-badge.is-active') && !!sec.querySelector('input');
					});
					app.setting.close();
					await new Promise((r) => setTimeout(r, 150));

					const watchRelockedMgr = !lumina.folderWatchManager && !document.querySelector('.status-bar-item.lumina-watch-statusbar');

					app.workspace.getLeavesOfType('lumina-batch-studio').forEach((l) => l.detach());
					app.commands.executeCommandById('lumina:open-batch-studio');
					const studioAfter = await waitFor(() => document.querySelector('div.lumina-batch-studio'));
					studioAfter?.querySelector('.lumina-batch-main-tab[data-tab="watch"]')?.click();
					const watchRelockedUi = await waitFor(() => !!document.querySelector('div.lumina-batch-studio .lumina-watch-pro-card'));
					app.workspace.getLeavesOfType('lumina-batch-studio').forEach((l) => l.detach());

					// Vault Health 재잠금 확인 (Orphan Bulk 4개 잠금 복구)
					app.workspace.getLeavesOfType('lumina-vault-health').forEach((l) => l.detach());
					app.commands.executeCommandById('lumina:open-vault-health');
					const healthAfter = await waitFor(() => document.querySelector('div.lumina-vault-health'));
					healthAfter?.querySelector('[data-tab="orphans"]')?.click();
					const healthRelockedUi = await waitFor(
						() => (document.querySelectorAll('div.lumina-vault-health .lumina-orphan-bulk-actions button.is-locked').length === 4),
					);
					app.workspace.getLeavesOfType('lumina-vault-health').forEach((l) => l.detach());

					// Deep Research 재잠금 확인 (standard/deep 깊이 버튼 자물쇠 2개 복구)
					app.workspace.getLeavesOfType('lumina-deep-research').forEach((l) => l.detach());
					app.commands.executeCommandById('lumina:open-deep-research');
					const researchRelockedUi = await waitFor(() => {
						const p = document.querySelector('.lumina-research-panel');
						const locks = Array.from(
							p?.querySelectorAll('.lumina-option-group')[1]?.querySelectorAll('button') || [],
						).filter((b) => (b.textContent || '').includes('🔒')).length;
						return Boolean(p) && locks === 2;
					});
					app.workspace.getLeavesOfType('lumina-deep-research').forEach((l) => l.detach());

					// Source-to-Note 재잠금 확인 (상시 렌더링되는 템플릿 셀렉터 옵션 자물쇠 복구)
					app.workspace.getLeavesOfType('lumina-source-capture').forEach((l) => l.detach());
					app.commands.executeCommandById('lumina:open-source-capture');
					const captureRelockedUi = await waitFor(() => {
						const p = document.querySelector('.lumina-capture-panel.is-studio');
						const tplLocks = Array.from(
							p?.querySelectorAll('#capture-template-select option') || [],
						).filter((o) => (o.textContent || '').includes('🔒')).length;
						return Boolean(p) && tplLocks >= 1;
					});
					app.workspace.getLeavesOfType('lumina-source-capture').forEach((l) => l.detach());

					// Daily Note AI 재잠금 확인 (회고 탭 Monthly/Custom 프리셋 자물쇠 복구)
					app.workspace.getLeavesOfType('lumina-daily-hub').forEach((l) => l.detach());
					app.commands.executeCommandById('lumina:open-daily-hub');
					const dailyAfter = await waitFor(() => document.querySelector('.lumina-daily-hub'));
					dailyAfter?.querySelectorAll('button.lumina-daily-hub__tab')[1]?.click();
					const dailyRelockedUi = await waitFor(() => {
						const h = document.querySelector('.lumina-daily-hub');
						const locks = Array.from(
							h?.querySelectorAll('button.lumina-daily-preset') || [],
						).filter((b) => (b.textContent || '').includes('🔒')).length;
						return Boolean(h) && locks >= 2;
					});
					app.workspace.getLeavesOfType('lumina-daily-hub').forEach((l) => l.detach());

					// Voice Studio 탭 재잠금 확인 (Pro 템플릿 칩 2종 잠금 복구)
					app.workspace.getLeavesOfType('lumina-voice-studio').forEach((l) => l.detach());
					app.commands.executeCommandById('lumina:open-voice-studio');
					const voiceStudioRelockedUi = await waitFor(() => {
						const vs = document.querySelector('.lumina-voice-studio');
						return Boolean(vs) && vs.querySelectorAll('.lumina-vs-tpl-chip.is-locked').length === 2;
					});
					app.workspace.getLeavesOfType('lumina-voice-studio').forEach((l) => l.detach());

					return {
						success:
							Boolean(limitErrOk) &&
							activeUiOk &&
							Boolean(watchMgrUnlocked) &&
							Boolean(splitUnlocked) &&
							watchUnlocked &&
							Boolean(voiceSettingsUnlocked) &&
							voiceStudioUnlocked &&
							Boolean(healthUnlocked) &&
							researchUnlocked &&
							captureUnlocked &&
							dailyUnlocked &&
							Boolean(refreshedOk) &&
							deactivateCalls >= 1 &&
							Boolean(deactivatedToFree) &&
							watchRelockedMgr &&
							Boolean(watchRelockedUi) &&
							Boolean(healthRelockedUi) &&
							Boolean(researchRelockedUi) &&
							Boolean(captureRelockedUi) &&
							Boolean(dailyRelockedUi) &&
							Boolean(voiceStudioRelockedUi),
						limitErrOk: Boolean(limitErrOk),
						activeUiOk,
						watchMgrUnlocked: Boolean(watchMgrUnlocked),
						splitUnlocked: Boolean(splitUnlocked),
						watchUnlocked,
						voiceSettingsUnlocked: Boolean(voiceSettingsUnlocked),
						voiceStudioUnlocked,
						healthUnlocked: Boolean(healthUnlocked),
						researchUnlocked,
						captureUnlocked,
						dailyUnlocked,
						refreshedOk: Boolean(refreshedOk),
						validateCalls,
						deactivateCalls,
						deactivatedToFree: Boolean(deactivatedToFree),
						watchRelockedMgr,
						watchRelockedUi: Boolean(watchRelockedUi),
						healthRelockedUi: Boolean(healthRelockedUi),
						researchRelockedUi: Boolean(researchRelockedUi),
						captureRelockedUi: Boolean(captureRelockedUi),
						dailyRelockedUi: Boolean(dailyRelockedUi),
						voiceStudioRelockedUi: Boolean(voiceStudioRelockedUi),
					};
				} finally {
					app.setting?.close?.();
					for (const docRef of new Set([document, app.setting?.activeTab?.containerEl?.ownerDocument].filter(Boolean))) {
						docRef.querySelectorAll('.modal-container .modal-close-button').forEach((b) => b.click());
					}
					document.querySelectorAll('.notice').forEach((n) => n.remove());
					app.workspace.getLeavesOfType('lumina-split-chat').forEach((l) => l.detach());
					app.workspace.getLeavesOfType('lumina-batch-studio').forEach((l) => l.detach());
					app.workspace.getLeavesOfType('lumina-vault-health').forEach((l) => l.detach());
					app.workspace.getLeavesOfType('lumina-deep-research').forEach((l) => l.detach());
					app.workspace.getLeavesOfType('lumina-source-capture').forEach((l) => l.detach());
					app.workspace.getLeavesOfType('lumina-daily-hub').forEach((l) => l.detach());
					app.workspace.getLeavesOfType('lumina-voice-studio').forEach((l) => l.detach());
					if (lm.hasStoredKey?.()) {
						await lm.deactivate({ forceLocalOnError: true }).catch(() => {});
					}
					clientObj.activate = origActivate;
					clientObj.validate = origValidate;
					clientObj.deactivate = origDeactivate;
					if (origSecretStorage && origGetSecret && origSetSecret) {
						origSecretStorage.getSecret = origGetSecret;
						origSecretStorage.setSecret = origSetSecret;
					}
					if (typeof app.saveLocalStorage === 'function') {
						app.saveLocalStorage(LICENSE_STORAGE_KEY, origLocalCache ?? null);
					}
					try {
						if (origWindowLocalCache === null) {
							window.localStorage.removeItem(LICENSE_STORAGE_KEY);
						} else {
							window.localStorage.setItem(LICENSE_STORAGE_KEY, origWindowLocalCache);
						}
					} catch {
						// localStorage 복원 불가 환경 무시
					}
				}
			})()`);

			reporter.record(
				'Freemium Live Transition: LicenseSection Activate -> Instant Pro Unlock -> Refresh -> Deactivate Relock',
				Boolean(liveRes.success),
				liveRes.reason ||
					`LimitErr=${liveRes.limitErrOk}, ActiveUI=${liveRes.activeUiOk}, WatchMgr=${liveRes.watchMgrUnlocked}, Split=${liveRes.splitUnlocked}, WatchUI=${liveRes.watchUnlocked}, VoiceUI=${liveRes.voiceSettingsUnlocked}/${liveRes.voiceStudioUnlocked}, HealthUI=${liveRes.healthUnlocked}, ResearchUI=${liveRes.researchUnlocked}, CaptureUI=${liveRes.captureUnlocked}, DailyUI=${liveRes.dailyUnlocked}, Refresh=${liveRes.refreshedOk}(v=${liveRes.validateCalls}), Deact=${liveRes.deactivatedToFree}(d=${liveRes.deactivateCalls}), Relock=${liveRes.watchRelockedMgr}/${liveRes.watchRelockedUi}/${liveRes.healthRelockedUi}/${liveRes.researchRelockedUi}/${liveRes.captureRelockedUi}/${liveRes.dailyRelockedUi}/${liveRes.voiceStudioRelockedUi}`,
				Date.now() - tLicenseLive,
			);
		} catch (err) {
			reporter.record('Freemium Live License Transition', false, err.message, Date.now() - tLicenseLive);
		}
	});

	// 4-2. 라이선스 엣지케이스 (오프라인 유예, 만료/30일 초과/시계 이상치, 레거시 스토리지 마이그레이션) & 실행 중 Pro->Free 다운그레이드
	const tLicEdge = Date.now();
	try {
		mockServer.setBatchDelayMs(1200);
		const edgeRes = await client.evaluate(`(async () => {
			const lumina = app.plugins.plugins['lumina'];
			const lm = lumina?.licenseManager;
			const clientObj = lm?.client;
			if (!lumina || !lm || !clientObj) {
				return { success: false, reason: 'LicenseManager or client unavailable' };
			}

			const LICENSE_SECRET_KEY = 'lumina-pro-license-key';
			const LICENSE_STORAGE_KEY = 'lumina-license-state';
			const testKey = 'LUMINA-E2E-EDGE-KEY-9999';
			const fnv1a = (key) => {
				let hash = 0x811c9dc5;
				for (let i = 0; i < key.length; i++) {
					hash ^= key.charCodeAt(i);
					hash = Math.imul(hash, 0x01000193);
				}
				return (hash >>> 0).toString(16).padStart(8, '0');
			};
			const fp = fnv1a(testKey);

			const origSecretStorage = app.secretStorage;
			const origGetSecret = origSecretStorage?.getSecret?.bind(origSecretStorage);
			const origSetSecret = origSecretStorage?.setSecret?.bind(origSecretStorage);
			const memorySecrets = new Map();
			const origLocalCache = typeof app.loadLocalStorage === 'function'
				? app.loadLocalStorage(LICENSE_STORAGE_KEY)
				: null;
			const origWindowLocalCache = (() => {
				try { return window.localStorage.getItem(LICENSE_STORAGE_KEY); } catch { return null; }
			})();
			const origActivate = clientObj.activate.bind(clientObj);
			const origValidate = clientObj.validate.bind(clientObj);
			const origDeactivate = clientObj.deactivate.bind(clientObj);
			const origProviders = JSON.parse(JSON.stringify(lumina.settings.connections.providers || []));
			const origProjects = JSON.parse(JSON.stringify(lumina.settings.projects || {}));
			const folder = '__lumina_e2e_downgrade_batch__';
			const DAY = 86400000;

			const waitFor = async (fn, ms = 4000) => {
				const d = Date.now() + ms;
				while (Date.now() < d) {
					const v = fn();
					if (v) return v;
					await new Promise((r) => setTimeout(r, 60));
				}
				return null;
			};

			try {
				if (origSecretStorage && origGetSecret && origSetSecret) {
					origSecretStorage.getSecret = (key) => (key === LICENSE_SECRET_KEY ? (memorySecrets.get(key) ?? null) : origGetSecret(key));
					origSecretStorage.setSecret = (key, val) => {
						if (key === LICENSE_SECRET_KEY) { memorySecrets.set(key, val); return; }
						origSetSecret(key, val);
					};
				}
				memorySecrets.set(LICENSE_SECRET_KEY, testKey);

				clientObj.activate = async () => ({
					ok: true,
					data: { activationId: 'e2e-edge-act', status: 'granted', expiresAt: null, activationsCount: 1, limitActivations: 3 },
				});
				clientObj.validate = async () => ({
					ok: true,
					data: { activationId: 'e2e-edge-act', status: 'granted', expiresAt: null, activationsCount: 1, limitActivations: 3 },
				});
				clientObj.deactivate = async () => ({ ok: true });

				const writeWinCache = (obj) => {
					window.localStorage.setItem(LICENSE_STORAGE_KEY, JSON.stringify(obj));
					if (typeof app.saveLocalStorage === 'function') app.saveLocalStorage(LICENSE_STORAGE_KEY, null);
				};

				const baseCache = {
					deviceId: 'e2e-edge-dev',
					activationId: 'e2e-edge-act',
					keyFingerprint: fp,
					status: 'active',
					verifiedAt: Date.now() - 5 * DAY,
					expiresAt: null,
					activationsCount: 1,
					limitActivations: 3,
				};

				const isProNow = () => {
					const tools = lumina.mcpManager?.getAllTools?.() || [];
					return tools.some((t) => t.name === 'queue_batch_job');
				};

				// A) 30일 오프라인 유예 (5일 경과 -> Pro 활성 유지)
				writeWinCache(baseCache);
				lm.hydrateFromCache();
				const graceStatus = lm.getSnapshot?.() || lm.getState?.() || null;
				const isGracePro = isProNow();

				// B) 명시적 만료 시각 경과 -> Free(expired)
				writeWinCache({ ...baseCache, expiresAt: Date.now() - 1000 });
				lm.hydrateFromCache();
				const expiredLocked = !isProNow();

				// C) 30일 오프라인 유예 초과(35일 전 검증) -> Free(expired)
				writeWinCache({ ...baseCache, verifiedAt: Date.now() - 35 * DAY });
				lm.hydrateFromCache();
				const overGraceLocked = !isProNow();

				// D) 미래 시계 이상치(+2일) -> Free(inactive)
				writeWinCache({ ...baseCache, verifiedAt: Date.now() + 2 * DAY });
				lm.hydrateFromCache();
				const clockSkewLocked = !isProNow();

				// E) 레거시 app.loadLocalStorage -> window.localStorage 마이그레이션
				let legacyMigratedOk = true;
				if (typeof app.saveLocalStorage === 'function' && typeof app.loadLocalStorage === 'function') {
					window.localStorage.removeItem(LICENSE_STORAGE_KEY);
					app.saveLocalStorage(LICENSE_STORAGE_KEY, { ...baseCache, verifiedAt: Date.now() });
					lm.hydrateFromCache();
					legacyMigratedOk = isProNow();
				}

				// F) 실행 중 Pro -> Free 다운그레이드 (Research/Daily/Watch/Batch 진행 중 강등)
				const mockProv = {
					id: 'e2e-dg-mock',
					type: 'custom',
					name: 'E2E DG Mock',
					baseUrl: ${JSON.stringify(mockServer.url)},
					credential: 'e2e-dg-key',
					availableModels: ${JSON.stringify(mockServer.availableModels)},
					isVerified: true,
					useNativeTools: true,
				};
				lumina.settings.connections.providers = [mockProv, ...origProviders.filter((p) => p.id !== 'e2e-dg-mock')];
				if (Array.isArray(lumina.settings.projects?.list)) {
					for (const p of lumina.settings.projects.list) {
						p.defaultProviderId = 'e2e-dg-mock';
						p.defaultModelId = 'mock-model-a';
					}
				}
				await lumina.saveSettings();

				// Pro 재활성화 보장
				memorySecrets.set(LICENSE_SECRET_KEY, '');
				await lm.activate(testKey);
				await new Promise((r) => setTimeout(r, 250));
				const watchActiveBefore = Boolean(lumina.folderWatchManager);

				// Deep Research 열고 deep 깊이 선택
				app.commands.executeCommandById('lumina:open-deep-research');
				const drPanel = await waitFor(() => document.querySelector('.lumina-research-panel'));
				const deepBtn = Array.from(drPanel?.querySelectorAll('.lumina-option-group')[1]?.querySelectorAll('button') || [])[2];
				deepBtn?.click();

				// Daily Hub 열고 Rollup 탭에서 monthly 선택
				app.commands.executeCommandById('lumina:open-daily-hub');
				const dHub = await waitFor(() => document.querySelector('.lumina-daily-hub'));
				dHub?.querySelectorAll('button.lumina-daily-hub__tab')[1]?.click();
				await new Promise((r) => setTimeout(r, 150));
				const monthlyBtn = Array.from(document.querySelectorAll('.lumina-daily-hub button.lumina-daily-preset'))[1];
				monthlyBtn?.click();

				// Batch Studio에서 느린 실행 준비 후 즉시 다운그레이드 트리거
				if (app.vault.getAbstractFileByPath(folder)) await app.vault.delete(app.vault.getAbstractFileByPath(folder), true);
				await app.vault.createFolder(folder);
				await app.vault.create(folder + '/dg_1.md', '# Downgrade Note 1\\nBody content for slow batch run.');
				await app.vault.create(folder + '/dg_2.md', '# Downgrade Note 2\\nBody content for slow batch run.');

				app.commands.executeCommandById('lumina:open-batch-studio');
				await waitFor(() => document.querySelector('div.lumina-batch-studio'));
				await new Promise((r) => setTimeout(r, 120));

				// 실행 중 다운그레이드 호출 (batchController abortActiveBatchRun + Watch/Research/Daily handleProDowngrade)
				await lm.deactivate({ forceLocalOnError: true });
				await new Promise((r) => setTimeout(r, 300));

				const watchDestroyedAfter = !lumina.folderWatchManager;
				const researchRelocked = Boolean(await waitFor(() => {
					const p = document.querySelector('.lumina-research-panel');
					if (!p) return true; // 닫혔거나 강등됨
					const locks = Array.from(p.querySelectorAll('.lumina-option-group')[1]?.querySelectorAll('button') || [])
						.filter((b) => (b.textContent || '').includes('🔒')).length;
					return locks === 2;
				}, 2500));
				const dailyRelocked = Boolean(await waitFor(() => {
					const h = document.querySelector('.lumina-daily-hub');
					if (!h) return true;
					const locks = Array.from(h.querySelectorAll('button.lumina-daily-preset'))
						.filter((b) => (b.textContent || '').includes('🔒')).length;
					return locks >= 2;
				}, 2500));

				return {
					success:
						isGracePro &&
						expiredLocked &&
						overGraceLocked &&
						clockSkewLocked &&
						legacyMigratedOk &&
						watchActiveBefore &&
						watchDestroyedAfter &&
						researchRelocked &&
						dailyRelocked,
					isGracePro,
					expiredLocked,
					overGraceLocked,
					clockSkewLocked,
					legacyMigratedOk,
					watchActiveBefore,
					watchDestroyedAfter,
					researchRelocked,
					dailyRelocked,
					hasGraceSnap: Boolean(graceStatus),
				};
			} finally {
				app.workspace.getLeavesOfType('lumina-deep-research').forEach((l) => l.detach());
				app.workspace.getLeavesOfType('lumina-daily-hub').forEach((l) => l.detach());
				app.workspace.getLeavesOfType('lumina-batch-studio').forEach((l) => l.detach());
				const d = app.vault.getAbstractFileByPath(folder);
				if (d) await app.vault.delete(d, true).catch(() => {});
				lumina.settings.connections.providers = origProviders;
				lumina.settings.projects = origProjects;
				await lumina.saveSettings();
				if (lm.hasStoredKey?.()) {
					await lm.deactivate({ forceLocalOnError: true }).catch(() => {});
				}
				clientObj.activate = origActivate;
				clientObj.validate = origValidate;
				clientObj.deactivate = origDeactivate;
				if (origSecretStorage && origGetSecret && origSetSecret) {
					origSecretStorage.getSecret = origGetSecret;
					origSecretStorage.setSecret = origSetSecret;
				}
				if (typeof app.saveLocalStorage === 'function') {
					app.saveLocalStorage(LICENSE_STORAGE_KEY, origLocalCache ?? null);
				}
				try {
					if (origWindowLocalCache === null) window.localStorage.removeItem(LICENSE_STORAGE_KEY);
					else window.localStorage.setItem(LICENSE_STORAGE_KEY, origWindowLocalCache);
				} catch {}
			}
		})()`, 30000);

		reporter.record(
			'Freemium License Edge Cases (Offline Grace, Expiry, Legacy Storage Migration) & Mid-Run Pro Downgrade',
			Boolean(edgeRes?.success),
			JSON.stringify(edgeRes),
			Date.now() - tLicEdge,
		);
	} catch (err) {
		reporter.record(
			'Freemium License Edge Cases (Offline Grace, Expiry, Legacy Storage Migration) & Mid-Run Pro Downgrade',
			false,
			err.message,
			Date.now() - tLicEdge,
		);
	} finally {
		mockServer.resetInjections?.();
	}

	// 5. Freemium Source-to-Note 게이트 및 무료 Happy Path 검증
	await runCaptureFreemiumSuite(client, input, reporter, mockServer);
	// 6. Freemium Deep Research 게이트 및 무료 Happy Path 검증
	await runResearchFreemiumSuite(client, input, reporter, mockServer);
	// 7. Freemium Daily Note AI 게이트 및 무료 Happy Path 검증
	await runDailyFreemiumSuite(client, input, reporter, mockServer);
}

/**
 * Batch Studio Freemium 잠금 및 무료 한도 내 일괄 수락 검증 헬퍼.
 */
async function runBatchFreemiumCheck(client, reporter) {
	const tBatchLock = Date.now();
	try {
		await client.evaluate(`(async () => {
			const folder = '__lumina_e2e_freemium_batch__';
			const existing = app.vault.getAbstractFileByPath(folder);
			if (existing) await app.vault.delete(existing, true);
			await app.vault.createFolder(folder);
			await app.vault.create(folder + '/TargetHub.md', 'Hub note for freemium autolink check.');
			for (let i = 1; i <= 7; i++) {
				await app.vault.create(folder + '/Note_' + i + '.md', 'Note ' + i + ' mentions TargetHub in plain text for autolink batch.');
			}
			app.workspace.getLeavesOfType('lumina-batch-studio').forEach((l) => l.detach());
			app.commands.executeCommandById('lumina:open-batch-studio');
			const deadline = Date.now() + 3500;
			while (Date.now() < deadline) {
				if (document.querySelector('div.lumina-batch-studio')) break;
				await new Promise((r) => setTimeout(r, 100));
			}
		})()`);
		await sleep(300);

		const batchLock = await client.evaluate(`(async () => {
			const studio = document.querySelector('div.lumina-batch-studio');
			if (!studio) return { success: false, reason: 'Batch Studio not mounted' };

			// Custom Prompt 탭 잠금 확인
			const recipeTabs = studio.querySelectorAll('.lumina-batch-recipe-tab');
			const customTabLocked = Boolean(recipeTabs[3]?.classList.contains('is-locked'));
			recipeTabs[3]?.click();
			await new Promise((r) => setTimeout(r, 120));
			const customPromptBlocked = !recipeTabs[3]?.classList.contains('is-active');
			document.querySelector('.lumina-pro-upgrade-modal__close-btn')?.click();
			await new Promise((r) => setTimeout(r, 100));

			// Autolink 7건 실행 -> 5개 staged + 2개 locked 확인
			recipeTabs[1]?.click();
			await new Promise((r) => setTimeout(r, 150));
			studio.querySelectorAll('.lumina-batch-segmented button')[1]?.click();
			await new Promise((r) => setTimeout(r, 100));
			const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
			const folderInput = studio.querySelector('.lumina-batch-field .lumina-folder-select__input');
			if (folderInput) {
				setter.call(folderInput, '__lumina_e2e_freemium_batch__');
				folderInput.dispatchEvent(new Event('input', { bubbles: true }));
			}
			await new Promise((r) => setTimeout(r, 300));
			studio.querySelector('.lumina-batch-start-btn')?.click();

			const deadline = Date.now() + 8000;
			while (Date.now() < deadline) {
				if (studio.querySelector('.lumina-batch-status-pill.is-completed')) break;
				await new Promise((r) => setTimeout(r, 100));
			}

			const stagedItems = studio.querySelectorAll('.lumina-batch-queue-item:not(.is-locked)').length;
			const lockedItems = Array.from(studio.querySelectorAll('.lumina-batch-queue-item.is-locked'));
			lockedItems[0]?.click();
			await new Promise((r) => setTimeout(r, 150));
			const hasLockedInspectorCard = !!studio.querySelector('.lumina-batch-locked-card');

			// 허용된 5건 중 첫 번째 Staged 항목 단건 수락(Single Apply) + 나머지 4건 일괄 수락(Bulk Apply) 잠금 해제 검증
			const unlockedItems = Array.from(studio.querySelectorAll('.lumina-batch-queue-item:not(.is-locked)'));
			const firstUnlockedItem = unlockedItems[0];
			const secondUnlockedItem = unlockedItems[1];
			const firstUnlockedPath = firstUnlockedItem?.querySelector('.lumina-batch-queue-item__path')?.textContent?.trim() || '';
			const secondUnlockedPath = secondUnlockedItem?.querySelector('.lumina-batch-queue-item__path')?.textContent?.trim() || '';
			firstUnlockedItem?.click();
			await new Promise((r) => setTimeout(r, 150));
			const bulkBtn = studio.querySelector('.lumina-batch-bulk-apply-btn');
			const bulkApplyUnlocked = Boolean(bulkBtn) && !bulkBtn.classList.contains('is-locked');
			studio.querySelectorAll('.lumina-batch-inspector-footer__single button')[1]?.click();
			let singleAppliedOk = false;
			const saDead = Date.now() + 4000;
			while (Date.now() < saDead && firstUnlockedPath) {
				const targetFile = app.vault.getAbstractFileByPath(firstUnlockedPath);
				const content = targetFile ? await app.vault.read(targetFile) : '';
				if (content.includes('[[TargetHub]]')) {
					singleAppliedOk = true;
					break;
				}
				await new Promise((r) => setTimeout(r, 100));
			}

			const lockedPaths = lockedItems
				.map((el) => el.querySelector('.lumina-batch-queue-item__path')?.textContent?.trim() || '')
				.filter(Boolean);

			// 나머지 4건(<=5건 무료 한도) 원클릭 일괄 수락 동작 검증
			studio.querySelector('.lumina-batch-bulk-apply-btn')?.click();
			let bulkAppliedOk = false;
			const baDead = Date.now() + 4000;
			while (Date.now() < baDead && secondUnlockedPath) {
				const targetFile = app.vault.getAbstractFileByPath(secondUnlockedPath);
				const content = targetFile ? await app.vault.read(targetFile) : '';
				if (content.includes('[[TargetHub]]')) {
					bulkAppliedOk = true;
					break;
				}
				await new Promise((r) => setTimeout(r, 100));
			}

			// 무료 한도 초과로 잠긴 파일들이 일괄 수락 시 디스크에서 수정되지 않았는지 반드시 검증
			let lockedUntouchedOk = lockedPaths.length >= 2;
			for (const lp of lockedPaths) {
				const lf = app.vault.getAbstractFileByPath(lp);
				const lContent = lf ? await app.vault.read(lf) : '';
				if (lContent.includes('[[TargetHub]]')) {
					lockedUntouchedOk = false;
					break;
				}
			}

			// Auto-Watch 탭 잠금 배너 확인
			studio.querySelector('.lumina-batch-main-tab[data-tab="watch"]')?.click();
			await new Promise((r) => setTimeout(r, 150));
			const hasWatchProCard = !!studio.querySelector('.lumina-watch-pro-card');

			// Orphan Notes 탭(Vault Health 뷰) Pro 잠금 버튼 확인
			app.workspace.getLeavesOfType('lumina-vault-health').forEach((l) => l.detach());
			app.commands.executeCommandById('lumina:open-orphan-notes');
			const orphanDead = Date.now() + 3500;
			while (Date.now() < orphanDead) {
				if (document.querySelector('div.lumina-vault-health .lumina-orphan-tab')) break;
				await new Promise((r) => setTimeout(r, 100));
			}
			await new Promise((r) => setTimeout(r, 200));
			const healthView = document.querySelector('div.lumina-vault-health');
			const orphanBulkLockedCount = healthView?.querySelectorAll('.lumina-orphan-bulk-actions button.is-locked').length || 0;

			return {
				success:
					customTabLocked &&
					customPromptBlocked &&
					lockedItems.length >= 2 &&
					stagedItems <= 5 &&
					hasLockedInspectorCard &&
					bulkApplyUnlocked &&
					singleAppliedOk &&
					bulkAppliedOk &&
					lockedUntouchedOk &&
					hasWatchProCard &&
					orphanBulkLockedCount === 4,
				customTabLocked,
				customPromptBlocked,
				stagedItems,
				lockedCount: lockedItems.length,
				hasLockedInspectorCard,
				bulkApplyUnlocked,
				singleAppliedOk,
				bulkAppliedOk,
				lockedUntouchedOk,
				hasWatchProCard,
				orphanBulkLockedCount,
			};
		})()`);

		reporter.record(
			'Freemium Batch Studio: 5-File Cap, Bulk Apply (<=5), Locked Card, Custom Prompt, Watch & Orphan Bulk Locks',
			batchLock.success,
			`CustomLocked=${batchLock.customTabLocked}/${batchLock.customPromptBlocked}, LockedQueue=${batchLock.lockedCount}, SingleApply=${batchLock.singleAppliedOk}, BulkApplyUnlocked=${batchLock.bulkApplyUnlocked}/${batchLock.bulkAppliedOk}, InspectorCard=${batchLock.hasLockedInspectorCard}, WatchProCard=${batchLock.hasWatchProCard}, OrphanBulkLocks=${batchLock.orphanBulkLockedCount}`,
			Date.now() - tBatchLock,
		);
		await runProMcpFreemiumIsolationSuite(client, reporter, 'batch');
	} finally {
		await client.evaluate(`(async () => {
			app.workspace.getLeavesOfType('lumina-batch-studio').forEach((l) => l.detach());
			app.workspace.getLeavesOfType('lumina-vault-health').forEach((l) => l.detach());
			const f = app.vault.getAbstractFileByPath('__lumina_e2e_freemium_batch__');
			if (f) await app.vault.delete(f, true);
		})()`);
	}
}

/**
 * Vault Health Freemium 무료 진단 + Pro 치유 버튼 잠금 검증 헬퍼.
 */
async function runHealthFreemiumCheck(client, reporter) {
	const tHealthFree = Date.now();
	try {
		const freeHealthRes = await client.evaluate(`(async () => {
			const base = '__lumina_e2e_freemium_health__';
			try {
				const old = app.vault.getAbstractFileByPath(base);
				if (old) await app.vault.delete(old, true);
				await app.vault.createFolder(base);
				const brokenLine1 = Array(10).fill('[[FreemiumGhostTarget]]').join(' ');
				const brokenLine2 = Array(10).fill('[[FreemiumSingleBroken]]').join(' ');
				await app.vault.create(base + '/BrokenFree.md', 'Links:\\n' + brokenLine1 + '\\n' + brokenLine2);
				await app.vault.create(base + '/FreemiumSingleBroken_Real.md', '# Freemium Real Target');
				await app.vault.create(base + '/TagFreeA.md', '---\\ntags:\\n  - FreeTag\\n---\\n#FreeTag');
				await app.vault.create(base + '/TagFreeB.md', '---\\ntags:\\n  - freetag\\n---\\n#freetag');
				const staleTxt = '# Stale Free\\n- [ ] Free stale task';
				await app.vault.create(base + '/StaleFree.md', staleTxt);
				const oldMtime = Date.now() - 45 * 86400 * 1000;
				await app.vault.adapter.write(base + '/StaleFree.md', staleTxt, { mtime: oldMtime });

				const mcDead = Date.now() + 5000;
				while (Date.now() < mcDead) {
					const unresolved = app.metadataCache.unresolvedLinks?.[base + '/BrokenFree.md'] || {};
					const tagFile = app.vault.getAbstractFileByPath(base + '/TagFreeA.md');
					const tagCache = tagFile ? app.metadataCache.getFileCache(tagFile) : null;
					if (
						'FreemiumGhostTarget' in unresolved &&
						'FreemiumSingleBroken' in unresolved &&
						tagCache
					) {
						break;
					}
					await new Promise((r) => setTimeout(r, 100));
				}

				app.workspace.getLeavesOfType('lumina-vault-health').forEach((l) => l.detach());
				app.commands.executeCommandById('lumina:open-vault-health');
				const oDead = Date.now() + 4000;
				while (Date.now() < oDead) {
					if (document.querySelector('div.lumina-vault-health')) break;
					await new Promise((r) => setTimeout(r, 100));
				}
				const health = document.querySelector('div.lumina-vault-health');
				// 직전 테스트가 open-orphan-notes를 실행해 전역 activeTab이 orphans로 남아있을 수 있으므로 overview 탭으로 전환
				health?.querySelector('[data-tab="overview"]')?.click();
				const ovDead = Date.now() + 3000;
				while (Date.now() < ovDead) {
					if (health?.querySelector('.lumina-health-overview .lumina-health-rescan-btn')) break;
					await new Promise((r) => setTimeout(r, 100));
				}
				// 마운트 직후 초기 스캔이 진행 중이면 완료를 기다린 뒤 새로 생성한 픽스처 포함 재스캔 실행
				const initScanDead = Date.now() + 8000;
				while (Date.now() < initScanDead) {
					const btn = health?.querySelector('.lumina-health-rescan-btn');
					if (btn && !btn.disabled) break;
					await new Promise((r) => setTimeout(r, 100));
				}
				health?.querySelector('.lumina-health-rescan-btn')?.click();
				const disDead = Date.now() + 600;
				while (Date.now() < disDead) {
					const btn = health?.querySelector('.lumina-health-rescan-btn');
					if (btn?.disabled) break;
					await new Promise((r) => setTimeout(r, 30));
				}
				const sDead = Date.now() + 9000;
				while (Date.now() < sDead) {
					const btn = health?.querySelector('.lumina-health-rescan-btn');
					const scoreTxt = health?.querySelector('.lumina-health-score-ring__num')?.textContent?.trim();
					if (btn && !btn.disabled && scoreTxt && scoreTxt !== '–') break;
					await new Promise((r) => setTimeout(r, 100));
				}
				const overviewScoreOk = !Number.isNaN(Number(health?.querySelector('.lumina-health-score-ring__num')?.textContent?.trim() || 'NaN'));

				const dismissLocks = () => {
					document.querySelector('.lumina-pro-upgrade-modal__close-btn')?.click();
					document.querySelectorAll('.notice').forEach((n) => n.remove());
				};
				const hasLockFeedback = () =>
					!!document.querySelector('.lumina-pro-upgrade-modal') ||
					!!document.querySelector('.notice .lumina-pro-notice-link');

				// Broken Links 탭: 무료 진단 + Pro 버튼 잠금 -> 무료 단건 로컬 후보 미리보기/수정 적용
				health?.querySelector('[data-tab="broken-links"]')?.click();
				await new Promise((r) => setTimeout(r, 200));
				for (let pageTry = 0; pageTry < 10; pageTry++) {
					const txt = health?.textContent || '';
					if (txt.includes('FreemiumGhostTarget') && txt.includes('FreemiumSingleBroken')) break;
					const moreBtn = health?.querySelector('.lumina-health-more-row button');
					if (!moreBtn) break;
					moreBtn.click();
					await new Promise((r) => setTimeout(r, 80));
				}
				const brokenDiagOk = (health?.textContent || '').includes('FreemiumGhostTarget');
				const brokenBtn = health?.querySelector('.lumina-health-pro-btn');
				const brokenHasLockIcon = (brokenBtn?.textContent || '').includes('🔒');
				dismissLocks();
				brokenBtn?.click();
				await new Promise((r) => setTimeout(r, 150));
				const brokenLockedClick = hasLockFeedback();
				dismissLocks();

				const singleItem = Array.from(health?.querySelectorAll('.lumina-health-item') || []).find((el) =>
					(el.querySelector('.lumina-health-broken-target')?.textContent || '').includes('FreemiumSingleBroken'),
				);
				const singleRow = singleItem?.querySelector('.lumina-health-single-fix-row');
				const singleSelect = singleRow?.querySelector('.lumina-health-single-select');
				const singlePreviewBtn = singleRow?.querySelector('.lumina-health-single-preview-btn');
				const singleApplyBtn = singleRow?.querySelector('.lumina-health-single-apply-btn');
				const hasSingleUi = Boolean(singleRow && singleSelect && singlePreviewBtn && singleApplyBtn);
				if (singleSelect) {
					const realOpt = Array.from(singleSelect.options || []).find((o) =>
						o.value.includes('FreemiumSingleBroken_Real.md'),
					);
					if (realOpt && singleSelect.value !== realOpt.value) {
						const sSet = Object.getOwnPropertyDescriptor(window.HTMLSelectElement.prototype, 'value').set;
						sSet.call(singleSelect, realOpt.value);
						singleSelect.dispatchEvent(new Event('change', { bubbles: true }));
						await new Promise((r) => setTimeout(r, 80));
					}
				}
				singlePreviewBtn?.click();
				const spDead = Date.now() + 2500;
				while (Date.now() < spDead) {
					if (singleItem?.querySelector('.lumina-health-single-preview') && !singleApplyBtn?.disabled) break;
					await new Promise((r) => setTimeout(r, 80));
				}
				const hasSinglePreview = Boolean(singleItem?.querySelector('.lumina-health-single-preview'));
				singleApplyBtn?.click();
				let singleFixedOnDisk = false;
				const sfDead = Date.now() + 4000;
				while (Date.now() < sfDead) {
					const bf = app.vault.getAbstractFileByPath(base + '/BrokenFree.md');
					const txt = bf ? await app.vault.read(bf) : '';
					if (txt.includes('[[FreemiumSingleBroken_Real]]') && txt.includes('[[FreemiumGhostTarget]]')) {
						singleFixedOnDisk = true;
						break;
					}
					await new Promise((r) => setTimeout(r, 100));
				}
				dismissLocks();

				// Tag Hygiene 탭: 무료 진단 + Pro 적용 버튼 잠금
				health?.querySelector('[data-tab="tags"]')?.click();
				await new Promise((r) => setTimeout(r, 200));
				const tagDiagOk = (health?.textContent || '').toLowerCase().includes('freetag');
				const tagBtn = Array.from(health?.querySelectorAll('.lumina-health-item__actions button.mod-cta') || []).find((b) =>
					(b.textContent || '').includes('🔒'),
				);
				const tagHasLockIcon = Boolean(tagBtn);
				tagBtn?.click();
				await new Promise((r) => setTimeout(r, 150));
				const tagLockedClick = hasLockFeedback();
				dismissLocks();

				// Overview 탭: AI 정리 리포트 버튼 잠금 + Stale Tasks 탭: 무료 진단 확인
				health?.querySelector('[data-tab="overview"]')?.click();
				await new Promise((r) => setTimeout(r, 150));
				const reportLockBtn = health?.querySelector('.lumina-health-report-btn');
				const staleHasLockIcon = (reportLockBtn?.textContent || '').includes('🔒');
				reportLockBtn?.click();
				await new Promise((r) => setTimeout(r, 150));
				const staleLockedClick = hasLockFeedback();
				dismissLocks();

				health?.querySelector('[data-tab="stale-tasks"]')?.click();
				await new Promise((r) => setTimeout(r, 200));
				const staleDiagOk = (health?.textContent || '').includes('StaleFree');

				return {
					success:
						overviewScoreOk &&
						brokenDiagOk &&
						brokenHasLockIcon &&
						brokenLockedClick &&
						hasSingleUi &&
						hasSinglePreview &&
						singleFixedOnDisk &&
						tagDiagOk &&
						tagHasLockIcon &&
						tagLockedClick &&
						staleDiagOk &&
						staleHasLockIcon &&
						staleLockedClick,
					overviewScoreOk,
					brokenDiagOk,
					brokenLockedClick,
					hasSingleUi,
					hasSinglePreview,
					singleFixedOnDisk,
					tagDiagOk,
					tagLockedClick,
					staleDiagOk,
					staleLockedClick,
				};
			} finally {
				document.querySelector('.lumina-pro-upgrade-modal__close-btn')?.click();
				document.querySelectorAll('.notice').forEach((n) => n.remove());
				app.workspace.getLeavesOfType('lumina-vault-health').forEach((l) => l.detach());
				const f = app.vault.getAbstractFileByPath(base);
				if (f) await app.vault.delete(f, true);
			}
		})()`);
		reporter.record(
			'Freemium Vault Health: Free Diagnostics & Pro Fixer Locks Across All Tabs',
			Boolean(freeHealthRes.success),
			`Score=${freeHealthRes.overviewScoreOk}, Broken=${freeHealthRes.brokenDiagOk}/${freeHealthRes.brokenLockedClick}, SingleFix=${freeHealthRes.hasSingleUi}/${freeHealthRes.hasSinglePreview}/${freeHealthRes.singleFixedOnDisk}, Tags=${freeHealthRes.tagDiagOk}/${freeHealthRes.tagLockedClick}, Stale=${freeHealthRes.staleDiagOk}/${freeHealthRes.staleLockedClick}`,
			Date.now() - tHealthFree,
		);
	} catch (err) {
		reporter.record('Freemium Vault Health: Free Diagnostics & Pro Fixer Locks Across All Tabs', false, err.message, Date.now() - tHealthFree);
	}
}

/**
 * Batch Studio Freemium 단독 실행 스위트 (`--batch-only --require-free`).
 */
export async function runBatchFreemiumSuite(client, _input, reporter, mockServer) {
	reporter.startSuite('Batch Studio (Freemium)');
	await withMockProvider(client, mockServer, () => runBatchFreemiumCheck(client, reporter));
}

/**
 * Vault Health Freemium 단독 실행 스위트 (`--health-only --require-free`).
 */
export async function runHealthFreemiumSuite(client, _input, reporter, mockServer) {
	reporter.startSuite('Vault Health (Freemium)');
	await withMockProvider(client, mockServer, async () => {
		await runHealthFreemiumCheck(client, reporter);
		await runProMcpFreemiumIsolationSuite(client, reporter, 'health');
		await runProMcpFreemiumIsolationSuite(client, reporter, 'graph');
	});
}

/**
 * Split Chat 프롬프트 입력창에 텍스트를 입력하고 전송 버튼이 활성화된 것을 확인한 뒤 물리 클릭으로 전송합니다.
 */
async function sendSplitPromptPhysically(client, input, text) {
	await client.evaluate(`(async () => {
		const root = document.querySelector('.lumina-split-root');
		root?.querySelector('.lumina-split-header')?.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
		document.body.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
		await new Promise((r) => setTimeout(r, 80));
		const ta = root?.querySelector('textarea');
		if (ta) {
			ta.scrollIntoView({ block: 'center' });
			ta.focus();
		}
	})()`);
	await input.type('.lumina-split-root textarea', text);
	await client.evaluate(`(async () => {
		const root = document.querySelector('.lumina-split-root');
		const ta = root?.querySelector('textarea');
		if (ta && ta.value !== ${JSON.stringify(text)}) {
			const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value').set;
			setter.call(ta, ${JSON.stringify(text)});
			ta.dispatchEvent(new Event('input', { bubbles: true }));
		}
		const dead = Date.now() + 2000;
		while (Date.now() < dead) {
			const btn = root?.querySelector('.lumina-chat__send-btn');
			if (btn && !btn.disabled) break;
			await new Promise((r) => setTimeout(r, 50));
		}
	})()`);
	await physicalClick(client, input, '.lumina-split-root .lumina-chat__send-btn');
}

/**
 * SUITE 12: Split Chat / Model Compare (Pro Active) 전체 E2E 스위트.
 */
export async function runSplitChatProSuite(client, input, reporter, mockServer) {
	reporter.startSuite('Split Chat / Model Compare (Pro)');

	await withMockProvider(client, mockServer, async () => {
		try {
			await cleanupProArtifacts(client);
			// 1. 진입점: 채팅 헤더 물리 클릭 & /arena 슬래시 실제 실행으로 SplitChatView 오픈
			const tEntry = Date.now();
			await client.evaluate(`(async () => {
				app.workspace.getLeavesOfType('lumina-chat').forEach((l) => l.detach());
				app.workspace.getLeavesOfType('lumina-split-chat').forEach((l) => l.detach());
				app.commands.executeCommandById('lumina:open-chat');
				const deadline = Date.now() + 3000;
				while (Date.now() < deadline) {
					if (document.querySelector('.lumina-chat-view textarea')) break;
					await new Promise((r) => setTimeout(r, 100));
				}
			})()`);
			await sleep(250);

			// 채팅 헤더 Lumina Tools 팝오버 -> Split Chat 항목 물리 클릭
			await physicalClick(client, input, '.lumina-chat__header button.lumina-chat__tools-btn');
			await sleep(150);
			await physicalClick(client, input, '.lumina-tools-menu [data-lumina-tool="split-chat"]');
			const headerMountOk = await client.evaluate(`(async () => {
				const deadline = Date.now() + 3500;
				while (Date.now() < deadline) {
					if (document.querySelector('.lumina-split-root')) return true;
					await new Promise((r) => setTimeout(r, 100));
				}
				return false;
			})()`);
			await client.evaluate(`app.workspace.getLeavesOfType('lumina-split-chat').forEach((l) => l.detach());`);
			await sleep(200);

			// /arena 슬래시 명령어 실제 클릭 실행으로 SplitChatView 오픈
			const slashOpenOk = await client.evaluate(`(async () => {
				const textarea = document.querySelector('.lumina-chat-view textarea');
				if (!textarea) return false;
				const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value').set;
				setter.call(textarea, '/arena');
				textarea.dispatchEvent(new Event('input', { bubbles: true }));
				await new Promise((r) => setTimeout(r, 200));
				const arenaItem = Array.from(document.querySelectorAll('.lumina-popup-selector__item')).find(
					(el) => (el.textContent || '').includes('/arena'),
				);
				arenaItem?.click();
				const deadline = Date.now() + 3500;
				while (Date.now() < deadline) {
					if (document.querySelector('.lumina-split-root')) return true;
					await new Promise((r) => setTimeout(r, 100));
				}
				return false;
			})()`);

			reporter.record(
				'Split Chat Entry Points (Physical Header Button Click & /arena Slash Execution)',
				headerMountOk && slashOpenOk,
				`HeaderPhysicalClick=${headerMountOk}, /arenaSlashOpen=${slashOpenOk}`,
				Date.now() - tEntry,
			);

			// 2. 슬롯 경계 (2 -> 3 -> 4 최대, 4 -> 3 -> 2 최소) & Temperature 오버라이드 영속화
			const tSlots = Date.now();
			const slotCheck = await client.evaluate(`(async () => {
				const root = document.querySelector('.lumina-split-root');
				if (!root) return { success: false, reason: 'Split root missing' };

				// 좌/우 사이드바로 인해 메인 영역이 680px 미만이면 compact(모바일 탭) 레이아웃이 되므로 데스크탑 Grid 슬롯 바 검증 전 사이드바를 접는다
				app.workspace.leftSplit?.collapse?.();
				app.workspace.rightSplit?.collapse?.();
				const wideDeadline = Date.now() + 2500;
				while (Date.now() < wideDeadline) {
					if (!root.classList.contains('is-compact') && root.querySelectorAll('.lumina-split-slotbar__cell').length > 0) break;
					await new Promise((r) => setTimeout(r, 100));
				}

				const getSlotCount = () => root.querySelectorAll('.lumina-split-slotbar__cell').length;
				const addBtn = root.querySelector('.lumina-split-header__add-btn');
				const count2 = getSlotCount();
				addBtn?.click();
				await new Promise((r) => setTimeout(r, 120));
				const count3 = getSlotCount();
				addBtn?.click();
				await new Promise((r) => setTimeout(r, 120));
				const count4 = getSlotCount();
				const disabledAtMax = Boolean(addBtn?.disabled);

				// 4 -> 2 제거
				let removeBtns = root.querySelectorAll('.lumina-split-slotbar__remove-btn');
				removeBtns[removeBtns.length - 1]?.click();
				await new Promise((r) => setTimeout(r, 120));
				removeBtns = root.querySelectorAll('.lumina-split-slotbar__remove-btn');
				removeBtns[removeBtns.length - 1]?.click();
				await new Promise((r) => setTimeout(r, 120));
				const backTo2 = getSlotCount();
				const removeHiddenAtMin = root.querySelectorAll('.lumina-split-slotbar__remove-btn').length === 0;

				// Slot A 온도 오버라이드 (1.5)
				const tempBtn = root.querySelector('.lumina-split-slotbar__cell .lumina-split-slotbar__tool-btn');
				tempBtn?.click();
				await new Promise((r) => setTimeout(r, 150));
				const rangeInput = root.querySelector('.lumina-split-slotbar__temp-popover input[type="range"]');
				if (rangeInput) {
					const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
					setter.call(rangeInput, '1.5');
					rangeInput.dispatchEvent(new Event('input', { bubbles: true }));
				}
				await new Promise((r) => setTimeout(r, 200));
				tempBtn?.click();

				const lumina = app.plugins.plugins['lumina'];
				const savedTemp = lumina?.settings?.chat?.splitChat?.lastSlots?.[0]?.temperatureOverride;
				const tempOverriddenClass = Boolean(tempBtn?.classList.contains('is-overridden'));

				return {
					success:
						count2 === 2 &&
						count3 === 3 &&
						count4 === 4 &&
						disabledAtMax &&
						backTo2 === 2 &&
						removeHiddenAtMin &&
						savedTemp === 1.5 &&
						tempOverriddenClass,
					count2,
					count3,
					count4,
					disabledAtMax,
					backTo2,
					removeHiddenAtMin,
					savedTemp,
				};
			})()`);

			reporter.record(
				'Split Chat Slot Bounds (2..4) & Per-Slot Temperature Persistence',
				slotCheck.success,
				`Slots=${slotCheck.count2}->${slotCheck.count3}->${slotCheck.count4}(disabled=${slotCheck.disabledAtMax})->${slotCheck.backTo2}(noRemove=${slotCheck.removeHiddenAtMin}), Temp=${slotCheck.savedTemp}`,
				Date.now() - tSlots,
			);

			// 3. 병렬 스트리밍, 부분 실패 격리, 단일 재시도, ⚡Fastest, 프롬프트 수정 재전송
			const tStream = Date.now();
			mockServer.clearRequests();
			// HTTP 500은 프로바이더 공통 재시도 레이어(withHttpRetry)가 자동 복구하므로, 부분 실패 격리·수동 재시도 UI 검증을 위해 비재시도 상태(403)를 주입
			mockServer.setFailOnce('mock-error', 403);

			// Slot A=mock-model-a, Slot B=mock-error 선택
			await client.evaluate(`(async () => {
				const root = document.querySelector('.lumina-split-root');
				const cells = root?.querySelectorAll('.lumina-split-slotbar__cell') || [];
				const pickModel = async (cell, modelId) => {
					if (!cell) return;
					cell.querySelector('.lumina-model-selector__trigger')?.click();
					await new Promise((r) => setTimeout(r, 120));
					const item = Array.from(cell.querySelectorAll('.lumina-popup-selector__item')).find(
						(el) => (el.querySelector('.lumina-popup-selector__item-name')?.textContent || '').trim() === modelId,
					);
					item?.click();
					await new Promise((r) => setTimeout(r, 120));
				};
				await pickModel(cells[0], 'mock-model-a');
				await pickModel(cells[1], 'mock-error');
			})()`);

			await sendSplitPromptPhysically(client, input, 'E2E_SPLIT_STREAM_PROMPT');

			const streamOutcome = await client.evaluate(`(async () => {
				const root = document.querySelector('.lumina-split-root');
				const deadline = Date.now() + 8000;
				while (Date.now() < deadline) {
					const cards = root.querySelectorAll('.lumina-split-card');
					const cardAText = cards[0]?.querySelector('.lumina-split-card__content')?.textContent || '';
					const cardBErr = cards[1]?.querySelector('.lumina-split-card__error');
					const retryBtn = cards[1]?.querySelector('.lumina-split-card__retry-inline');
					if (cardAText.includes('[RESP:mock-model-a]') && cardBErr && retryBtn) {
						return { slotAOk: true, slotBIsolatedError: true };
					}
					await new Promise((r) => setTimeout(r, 100));
				}
				return { slotAOk: false, slotBIsolatedError: false };
			})()`);

			// 단일 재시도 -> 성공 + Fastest 배지 확인
			let retryAndEditOk = { retryOk: false, fastestShown: false, editResentOk: false };
			if (streamOutcome.slotAOk && streamOutcome.slotBIsolatedError) {
				await physicalClick(client, input, '.lumina-split-card:nth-child(2) .lumina-split-card__retry-inline');
				retryAndEditOk = await client.evaluate(`(async () => {
					const root = document.querySelector('.lumina-split-root');
					let retryOk = false;
					let fastestShown = false;
					const deadline = Date.now() + 8000;
					while (Date.now() < deadline) {
						const cards = root.querySelectorAll('.lumina-split-card');
						const cardBText = cards[1]?.querySelector('.lumina-split-card__content')?.textContent || '';
						if (
							cardBText.includes('[RESP:mock-error]') &&
							!cards[1]?.querySelector('.lumina-split-card__error') &&
							!root.querySelector('.lumina-split-card__stop-btn')
						) {
							retryOk = true;
							fastestShown = !!root.querySelector('.lumina-split-card__fastest');
							break;
						}
						await new Promise((r) => setTimeout(r, 100));
					}

					// 프롬프트 수정 후 재전송 (ConfirmModal 자동 수락 포함)
					const editBtns = root.querySelectorAll('.lumina-split-turn__prompt-btn');
					editBtns[1]?.click();
					let editTa = null;
					const taDead = Date.now() + 1500;
					while (Date.now() < taDead) {
						editTa = root.querySelector('.lumina-message__edit-textarea');
						if (editTa) break;
						await new Promise((r) => setTimeout(r, 60));
					}
					if (editTa) {
						editTa.focus();
						const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value').set;
						setter.call(editTa, 'E2E_SPLIT_EDITED_PROMPT');
						editTa.dispatchEvent(new Event('input', { bubbles: true }));
						editTa.dispatchEvent(new Event('change', { bubbles: true }));
						await new Promise((r) => setTimeout(r, 120));
					}
					const primarySaveBtn = root.querySelector('.lumina-message__edit-btn--primary');
					primarySaveBtn?.click();
					let confirmClicked = false;
					const cmDead = Date.now() + 2500;
					while (Date.now() < cmDead) {
						const modals = document.querySelectorAll('.modal-container');
						const topModal = modals[modals.length - 1];
						const confirmBtn = topModal?.querySelector('button.mod-cta, button.mod-warning');
						if (confirmBtn) {
							confirmBtn.click();
							confirmClicked = true;
							break;
						}
						await new Promise((r) => setTimeout(r, 60));
					}

					let editResentOk = false;
					let lastTA = '';
					let lastTB = '';
					const editDeadline = Date.now() + 8000;
					while (Date.now() < editDeadline) {
						const promptTxt = root.querySelector('.lumina-split-turn__prompt-text')?.textContent || '';
						const cards = root.querySelectorAll('.lumina-split-card');
						lastTA = cards[0]?.querySelector('.lumina-split-card__content')?.textContent || '';
						lastTB = cards[1]?.querySelector('.lumina-split-card__content')?.textContent || '';
						const anyStop = !!root.querySelector('.lumina-split-card__stop-btn');
						if (
							!anyStop &&
							promptTxt.includes('E2E_SPLIT_EDITED_PROMPT') &&
							lastTA.includes('E2E_SPLIT_EDITED_PROMPT') &&
							lastTB.includes('E2E_SPLIT_EDITED_PROMPT')
						) {
							editResentOk = true;
							break;
						}
						await new Promise((r) => setTimeout(r, 100));
					}
					return {
						retryOk,
						fastestShown,
						editResentOk,
						editBtnCount: editBtns.length,
						editTaOk: Boolean(editTa),
						confirmClicked,
						lastTA: lastTA.slice(0, 60),
						lastTB: lastTB.slice(0, 60),
					};
				})()`);
			}

			const tempSentToServer = mockServer.getChatRequests().some(
				(r) => r.model === 'mock-model-a' && r.temperature === 1.5,
			);

			reporter.record(
				'Split Chat Parallel Streaming, Error Isolation, Single Retry, Fastest Badge & Turn Edit',
				streamOutcome.slotAOk &&
					streamOutcome.slotBIsolatedError &&
					retryAndEditOk.retryOk &&
					retryAndEditOk.fastestShown &&
					retryAndEditOk.editResentOk &&
					tempSentToServer,
				`StreamA=${streamOutcome.slotAOk}, ErrorIsolatedB=${streamOutcome.slotBIsolatedError}, RetryB=${retryAndEditOk.retryOk}, Fastest=${retryAndEditOk.fastestShown}, EditResend=${retryAndEditOk.editResentOk}(btns=${retryAndEditOk.editBtnCount},ta=${retryAndEditOk.editTaOk},cf=${retryAndEditOk.confirmClicked},A=${retryAndEditOk.lastTA},B=${retryAndEditOk.lastTB}), Temp1.5=${tempSentToServer}`,
				Date.now() - tStream,
			);

			// 3-B. HTTP 429 (Retry-After) 투명 자동 재시도 검증
			const tRateLimit = Date.now();
			mockServer.clearRequests();
			mockServer.setRateLimitOnce('mock-model-a');
			await sendSplitPromptPhysically(client, input, 'E2E_SPLIT_429_RETRY');
			const rateLimitRes = await client.evaluate(`(async () => {
				const root = document.querySelector('.lumina-split-root');
				const deadline = Date.now() + 10000;
				while (Date.now() < deadline) {
					const turns = root.querySelectorAll('.lumina-split-turn');
					const lastTurn = turns[turns.length - 1];
					const cards = lastTurn?.querySelectorAll('.lumina-split-card') || [];
					const aText = cards[0]?.querySelector('.lumina-split-card__content')?.textContent || '';
					const aErr = cards[0]?.querySelector('.lumina-split-card__error');
					const anyStop = !!root.querySelector('.lumina-split-card__stop-btn');
					if (!anyStop && !aErr && aText.includes('[RESP:mock-model-a]') && aText.includes('E2E_SPLIT_429_RETRY')) {
						return { recovered: true };
					}
					await new Promise((r) => setTimeout(r, 100));
				}
				return { recovered: false };
			})()`);
			const modelAReqCount = mockServer.getChatRequests().filter((r) => r.model === 'mock-model-a').length;
			reporter.record(
				'Split Chat HTTP 429 Retry-After Transparent Recovery',
				rateLimitRes.recovered && modelAReqCount >= 2,
				`Recovered=${rateLimitRes.recovered}, ModelAAttempts=${modelAReqCount}`,
				Date.now() - tRateLimit,
			);

			// 4. 개별 슬롯 스트리밍 중단 (mock-slow -> stop-btn)
			const tAbort = Date.now();
			await client.evaluate(`(async () => {
				const root = document.querySelector('.lumina-split-root');
				const cellB = root.querySelectorAll('.lumina-split-slotbar__cell')[1];
				cellB.querySelector('.lumina-model-selector__trigger')?.click();
				await new Promise((r) => setTimeout(r, 120));
				const slowItem = Array.from(cellB.querySelectorAll('.lumina-popup-selector__item')).find(
					(el) => (el.querySelector('.lumina-popup-selector__item-name')?.textContent || '').trim() === 'mock-slow',
				);
				slowItem?.click();
			})()`);
			await sleep(150);

			await sendSplitPromptPhysically(client, input, 'E2E_ABORT_SLOW_TURN');

			const abortResult = await client.evaluate(`(async () => {
				const root = document.querySelector('.lumina-split-root');
				let stopClicked = false;
				const stopDeadline = Date.now() + 4000;
				while (Date.now() < stopDeadline) {
					const turns = root.querySelectorAll('.lumina-split-turn');
					const lastTurn = turns[turns.length - 1];
					const cardB = lastTurn?.querySelectorAll('.lumina-split-card')[1];
					const slowStopBtn = cardB?.querySelector('.lumina-split-card__stop-btn');
					const cardBText = cardB?.querySelector('.lumina-split-card__content')?.textContent || '';
					if (slowStopBtn && cardBText.includes('slow-')) {
						slowStopBtn.click();
						stopClicked = true;
						break;
					}
					await new Promise((r) => setTimeout(r, 60));
				}

				let abortedPillOk = false;
				let slotACompleted = false;
				let cardBDebug = '';
				const settleDeadline = Date.now() + 6000;
				while (Date.now() < settleDeadline) {
					const turns = root.querySelectorAll('.lumina-split-turn');
					const lastTurn = turns[turns.length - 1];
					const cards = lastTurn?.querySelectorAll('.lumina-split-card') || [];
					const aText = cards[0]?.querySelector('.lumina-split-card__content')?.textContent || '';
					const bAborted = !!cards[1]?.querySelector('.lumina-split-card__aborted-pill');
					cardBDebug = (cards[1]?.querySelector('.lumina-split-card__status')?.textContent || '') + '|' + (cards[1]?.querySelector('.lumina-split-card__content')?.textContent || '').slice(0, 40);
					if (aText.includes('[RESP:mock-model-a]')) slotACompleted = true;
					if (bAborted) abortedPillOk = true;
					if (slotACompleted && abortedPillOk) break;
					await new Promise((r) => setTimeout(r, 100));
				}
				return { stopClicked, abortedPillOk, slotACompleted, cardBDebug };
			})()`);

			reporter.record(
				'Split Chat Individual Slot Stream Abort (mock-slow)',
				abortResult.stopClicked && abortResult.abortedPillOk && abortResult.slotACompleted,
				`StopClicked=${abortResult.stopClicked}, AbortedPill=${abortResult.abortedPillOk}, SlotACompleted=${abortResult.slotACompleted}${abortResult.abortedPillOk ? '' : ` (cardB=${abortResult.cardBDebug})`}`,
				Date.now() - tAbort,
			);

			// 5. Blind Arena 마스킹·투표·공개 + Winner Context 2턴째 맥락 상속 검증
			const tArena = Date.now();
			await client.evaluate(`(async () => {
				const root = document.querySelector('.lumina-split-root');
				// 새 비교 시작 (마지막 icon-btn)
				const rightIcons = root.querySelectorAll('.lumina-split-header__right .lumina-split-header__icon-btn');
				rightIcons[rightIcons.length - 1]?.click();
				await new Promise((r) => setTimeout(r, 150));

				const cellB = root.querySelectorAll('.lumina-split-slotbar__cell')[1];
				cellB.querySelector('.lumina-model-selector__trigger')?.click();
				await new Promise((r) => setTimeout(r, 120));
				const itemB = Array.from(cellB.querySelectorAll('.lumina-popup-selector__item')).find(
					(el) => (el.querySelector('.lumina-popup-selector__item-name')?.textContent || '').trim() === 'mock-model-b',
				);
				itemB?.click();
				await new Promise((r) => setTimeout(r, 120));

				// Blind + Winner 모드 활성화
				root.querySelectorAll('.lumina-split-header__left .lumina-split-header__seg-btn')[1]?.click();
				root.querySelectorAll('.lumina-split-header__context-group .lumina-split-header__seg-btn')[1]?.click();
			})()`);
			await sleep(150);

			await sendSplitPromptPhysically(client, input, 'E2E_ARENA_ROUND_1');

			const round1Check = await client.evaluate(`(async () => {
				const root = document.querySelector('.lumina-split-root');
				const deadline = Date.now() + 8000;
				while (Date.now() < deadline) {
					const voteBar = root.querySelector('.lumina-split-turn__vote-bar');
					if (voteBar) {
						const titles = Array.from(root.querySelectorAll('.lumina-split-card__model')).map((el) => el.textContent || '');
						const isMasked = titles.length >= 2 && titles.every((t) => !t.includes('mock-model-a') && !t.includes('mock-model-b'));
						// 첫 번째 모델 투표 -> 정체 공개 & 승자 배지 확인
						voteBar.querySelector('.lumina-split-turn__vote-btn')?.click();
						await new Promise((r) => setTimeout(r, 200));
						const revealedTitles = Array.from(root.querySelectorAll('.lumina-split-card__model')).map((el) => el.textContent || '');
						const isRevealed = revealedTitles.some((t) => t.includes('mock-model-a')) && revealedTitles.some((t) => t.includes('mock-model-b'));
						const winnerCard = root.querySelector('.lumina-split-card.is-winner');
						const winnerText = winnerCard?.querySelector('.lumina-split-card__content')?.textContent || '';
						return {
							ok: isMasked && isRevealed && !!winnerCard && winnerText.includes('[RESP:'),
							isMasked,
							isRevealed,
							winnerModel: winnerCard?.querySelector('.lumina-split-card__model')?.textContent || '',
						};
					}
					await new Promise((r) => setTimeout(r, 100));
				}
				return { ok: false, isMasked: false, isRevealed: false, winnerModel: '' };
			})()`);

			// 2라운드 전송 시 Winner Context가 양쪽 모델 히스토리에 모두 주입되는지 서버 요청 직접 검증
			mockServer.clearRequests();
			if (round1Check.ok) {
				await sendSplitPromptPhysically(client, input, 'E2E_ARENA_ROUND_2');
				await client.evaluate(`(async () => {
					const root = document.querySelector('.lumina-split-root');
					const deadline = Date.now() + 8000;
					while (Date.now() < deadline) {
						const turns = root.querySelectorAll('.lumina-split-turn');
						if (turns.length >= 2) {
							const cards = turns[1].querySelectorAll('.lumina-split-card');
							const done0 = (cards[0]?.querySelector('.lumina-split-card__content')?.textContent || '').includes('E2E_ARENA_ROUND_2');
							const done1 = (cards[1]?.querySelector('.lumina-split-card__content')?.textContent || '').includes('E2E_ARENA_ROUND_2');
							const stillStreaming = Boolean(turns[1].querySelector('.lumina-split-card__stop-btn'));
							if (done0 && done1 && !stillStreaming) break;
						}
						await new Promise((r) => setTimeout(r, 100));
					}
				})()`);
			}

			const round2Reqs = mockServer.getChatRequests().filter(
				(r) => r.stream && r.messages.some((m) => String(m.content || '').includes('E2E_ARENA_ROUND_2')),
			);
			const winnerTag = `[RESP:${round1Check.winnerModel}]`;
			const winnerInheritedByBoth =
				round2Reqs.length === 2 &&
				round2Reqs.every((r) =>
					r.messages.some((m) => m.role === 'assistant' && String(m.content || '').includes(winnerTag)),
				);

			reporter.record(
				'Split Chat Blind Arena (Mask -> Vote -> Reveal) & Winner Context Round-2 Inheritance',
				round1Check.ok && winnerInheritedByBoth,
				`Masked=${round1Check.isMasked}, Revealed=${round1Check.isRevealed}, Winner=${round1Check.winnerModel}, Round2InheritedBoth=${winnerInheritedByBoth}`,
				Date.now() - tArena,
			);

			// 6. Focus Modal, Export Markdown, History CRUD(저장/검색/이름변경/복원/삭제) & Single Chat 승격
			const tActions = Date.now();
			const actionsResult = await client.evaluate(`(async () => {
				const root = document.querySelector('.lumina-split-root');
				if (!root) return { success: false };

				// 6-A. Focus Modal 열기
				const firstCard = root.querySelector('.lumina-split-card');
				const expandBtn = firstCard?.querySelectorAll('.lumina-split-card__action-btn');
				expandBtn?.[expandBtn.length - 1]?.click();
				await new Promise((r) => setTimeout(r, 200));
				const focusModalOpened = !!root.querySelector('.lumina-split-focus-modal');
				return { focusModalOpened };
			})()`);

			// Escape 물리 키로 Focus Modal 닫기
			await input.pressEscape();
			await sleep(200);

			const crudAndPromote = await client.evaluate(`(async () => {
				const root = document.querySelector('.lumina-split-root');
				const focusModalClosed = !root?.querySelector('.lumina-split-focus-modal');

				// 6-B. 마크다운 내보내기 (기존 사용자 Arena Export 파일 보호를 위해 차집합 스냅샷 사용)
				const beforeArenaExports = new Set(
					app.vault.getMarkdownFiles()
						.filter((f) => f.path.startsWith('Lumina Exports/') && f.name.includes('[Arena]'))
						.map((f) => f.path),
				);
				const rightIcons = root.querySelectorAll('.lumina-split-header__right .lumina-split-header__icon-btn');
				const exportBtn = rightIcons[0];
				exportBtn?.click();
				let exportedPath = null;
				const expDeadline = Date.now() + 4000;
				while (Date.now() < expDeadline) {
					const found = app.vault.getMarkdownFiles().find(
						(f) => f.path.startsWith('Lumina Exports/') && f.name.includes('[Arena]') && !beforeArenaExports.has(f.path),
					);
					if (found) {
						exportedPath = found.path;
						break;
					}
					await new Promise((r) => setTimeout(r, 100));
				}
				if (exportedPath) {
					app.workspace.getLeavesOfType('markdown').forEach((l) => {
						if (l.view?.file?.path === exportedPath) l.detach();
					});
					const ef = app.vault.getAbstractFileByPath(exportedPath);
					if (ef) await app.vault.delete(ef, true);
				}

				// 6-C. 히스토리 드로어: 로드 -> 검색 -> 이름 변경 -> 새 비교 -> 복원 -> 삭제
				const historyToggle = root.querySelector('.lumina-split-header__left .lumina-split-header__icon-btn');
				historyToggle?.click();
				let sessionCount = 0;
				const histDeadline = Date.now() + 4000;
				while (Date.now() < histDeadline) {
					sessionCount = root.querySelectorAll('.lumina-split-drawer__item').length;
					if (sessionCount > 0) break;
					await new Promise((r) => setTimeout(r, 100));
				}

				// 이름 변경
				const firstItem = root.querySelector('.lumina-split-drawer__item');
				firstItem?.querySelector('.lumina-split-drawer__actions button')?.click();
				await new Promise((r) => setTimeout(r, 150));
				const renameInput = root.querySelector('.lumina-split-drawer__rename-input');
				if (renameInput) {
					const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
					setter.call(renameInput, 'Renamed E2E Arena');
					renameInput.dispatchEvent(new Event('input', { bubbles: true }));
					root.querySelector('.lumina-split-drawer__rename-box button')?.click();
				}
				await new Promise((r) => setTimeout(r, 300));

				// 검색 필터
				const searchInput = root.querySelector('.lumina-split-drawer__search-input');
				let renameMatched = false;
				let nonMatchFilteredOut = false;
				if (searchInput) {
					const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
					setter.call(searchInput, '__E2E_NO_MATCH_999__');
					searchInput.dispatchEvent(new Event('input', { bubbles: true }));
					await new Promise((r) => setTimeout(r, 150));
					nonMatchFilteredOut = root.querySelectorAll('.lumina-split-drawer__item').length === 0;

					setter.call(searchInput, 'Renamed E2E Arena');
					searchInput.dispatchEvent(new Event('input', { bubbles: true }));
					await new Promise((r) => setTimeout(r, 150));
					renameMatched = Array.from(root.querySelectorAll('.lumina-split-drawer__item-title')).some(
						(el) => (el.textContent || '').includes('Renamed E2E Arena'),
					);
				}
				renameMatched = Boolean(searchInput) && nonMatchFilteredOut && renameMatched;

				// 새 비교로 초기화 후 복원
				root.querySelector('.lumina-split-drawer__new-btn')?.click();
				await new Promise((r) => setTimeout(r, 150));
				const clearedTurns = root.querySelectorAll('.lumina-split-turn').length === 0;
				root.querySelector('.lumina-split-drawer__item')?.click();
				let restoredTurns = false;
				const restDeadline = Date.now() + 3000;
				while (Date.now() < restDeadline) {
					if (root.querySelectorAll('.lumina-split-turn').length > 0) {
						restoredTurns = true;
						break;
					}
					await new Promise((r) => setTimeout(r, 100));
				}

				// 6-D. 단일 채팅 승격 (Continue in Chat)
				const firstCardActions = root.querySelectorAll('.lumina-split-card')[0]?.querySelectorAll('.lumina-split-card__action-btn') || [];
				// [copy, saveAsNote, retry, continueInChat, expand]
				const promoteBtn = firstCardActions[firstCardActions.length - 2];
				promoteBtn?.click();
				let promotedToChat = false;
				const chatDeadline = Date.now() + 4000;
				while (Date.now() < chatDeadline) {
					const chatLeaves = app.workspace.getLeavesOfType('lumina-chat');
					const chatText = document.querySelector('.lumina-chat-view')?.textContent || '';
					if (chatLeaves.length > 0 && chatText.includes('[RESP:')) {
						promotedToChat = true;
						break;
					}
					await new Promise((r) => setTimeout(r, 100));
				}

				// Split 다시 포커스 후 히스토리 세션 삭제 (ConfirmModal 수락)
				app.workspace.getLeavesOfType('lumina-chat').forEach((l) => l.detach());
				const splitLeaf = app.workspace.getLeavesOfType('lumina-split-chat')[0];
				if (splitLeaf) app.workspace.setActiveLeaf(splitLeaf, { focus: true });
				await new Promise((r) => setTimeout(r, 200));
				if (!root.querySelector('.lumina-split-drawer')) {
					root.querySelector('.lumina-split-header__left .lumina-split-header__icon-btn')?.click();
				}
				const openDead = Date.now() + 2500;
				while (Date.now() < openDead) {
					const items = Array.from(root.querySelectorAll('.lumina-split-drawer__item'));
					if (items.some((el) => (el.textContent || '').includes('Renamed E2E Arena'))) break;
					await new Promise((r) => setTimeout(r, 80));
				}
				const drawerOpen = Boolean(root.querySelector('.lumina-split-drawer'));
				const targetRow = Array.from(root.querySelectorAll('.lumina-split-drawer__item')).find(
					(el) => (el.textContent || '').includes('Renamed E2E Arena'),
				);
				const delBtn = targetRow?.querySelector('.lumina-split-drawer__action-btn--delete') ?? root.querySelector('.lumina-split-drawer__action-btn--delete');
				delBtn?.click();
				let modalClicked = false;
				const cmDead = Date.now() + 2500;
				while (Date.now() < cmDead) {
					const modals = document.querySelectorAll('.modal-container');
					const topModal = modals[modals.length - 1];
					const confirmBtn = topModal?.querySelector('button.mod-warning, button.mod-cta');
					if (confirmBtn) {
						confirmBtn.click();
						modalClicked = true;
						break;
					}
					await new Promise((r) => setTimeout(r, 60));
				}
				let deletedCleanly = false;
				if (drawerOpen && targetRow && delBtn && modalClicked) {
					const delDead = Date.now() + 4000;
					while (Date.now() < delDead) {
						const stillExists = Array.from(root.querySelectorAll('.lumina-split-drawer__item-title')).some(
							(el) => (el.textContent || '').includes('Renamed E2E Arena'),
						);
						if (!stillExists) {
							deletedCleanly = true;
							break;
						}
						await new Promise((r) => setTimeout(r, 100));
					}
				}
				const delDebug = deletedCleanly
					? ''
					: '(drawer=' + drawerOpen + ',row=' + Boolean(targetRow) + ',btn=' + Boolean(delBtn) + ',modal=' + modalClicked + ',titles=' + Array.from(root.querySelectorAll('.lumina-split-drawer__item-title')).map((e) => (e.textContent || '').trim()).join(',') + ',notices=' + Array.from(document.querySelectorAll('.notice')).map((e) => (e.textContent || '').trim()).join('|') + ')';

				return {
					focusModalClosed,
					exportedOk: Boolean(exportedPath),
					sessionFound: sessionCount > 0,
					renameMatched,
					clearedTurns,
					restoredTurns,
					promotedToChat,
					deletedCleanly,
					delDebug,
				};
			})()`);

			reporter.record(
				'Split Chat Focus Modal, Export Markdown, History CRUD & Promote to Single Chat',
				actionsResult.focusModalOpened &&
					crudAndPromote.focusModalClosed &&
					crudAndPromote.exportedOk &&
					crudAndPromote.sessionFound &&
					crudAndPromote.renameMatched &&
					crudAndPromote.clearedTurns &&
					crudAndPromote.restoredTurns &&
					crudAndPromote.promotedToChat &&
					crudAndPromote.deletedCleanly,
				`Focus=${actionsResult.focusModalOpened}/${crudAndPromote.focusModalClosed}, Export=${crudAndPromote.exportedOk}, Rename=${crudAndPromote.renameMatched}, Restore=${crudAndPromote.clearedTurns}->${crudAndPromote.restoredTurns}, Promote=${crudAndPromote.promotedToChat}, Delete=${crudAndPromote.deletedCleanly}${crudAndPromote.delDebug || ''}`,
				Date.now() - tActions,
			);
		} catch (err) {
			reporter.record('Split Chat / Model Compare (Pro)', false, err.message, 0);
		} finally {
			await cleanupProArtifacts(client);
		}
	});
}

/**
 * SUITE 13: Batch Studio (5종 레시피, 제어, 롤백, Auto-Watch 실전 감시, Orphan Notes Pro) E2E 스위트.
 */
export async function runBatchStudioProSuite(client, input, reporter, mockServer) {
	reporter.startSuite('Batch Studio, Auto-Watch & Orphan Notes (Pro)');

	await withMockProvider(client, mockServer, async () => {
		try {
			// 1. 커맨드 오픈 + 파일 탐색기 폴더 우클릭(file-menu) 진입 확인
			const tOpen = Date.now();
			const openCheck = await client.evaluate(`(async () => {
				const lumina = app.plugins.plugins['lumina'];
				// 프로덕션/개발 빌드 모두에서 동작하도록 실제 볼트 TFolder 인스턴스 사용
				const menuTestPath = '__lumina_e2e_batch_test__';
				let folderObj = app.vault.getAbstractFileByPath(menuTestPath);
				if (!folderObj) {
					folderObj = await app.vault.createFolder(menuTestPath);
				}
				const menuItems = [];
				app.workspace.trigger('file-menu', {
					addItem(cb) {
						const it = { title: '', setTitle(t){ this.title = t; return this; }, setIcon(){ return this; }, setSection(){ return this; }, onClick(){ return this; } };
						cb(it);
						menuItems.push(it.title);
						return this;
					},
					addSeparator() { return this; },
				}, folderObj);

				app.workspace.getLeavesOfType('lumina-batch-studio').forEach((l) => l.detach());
				app.commands.executeCommandById('lumina:open-batch-studio');
				const deadline = Date.now() + 4000;
				while (Date.now() < deadline) {
					if (document.querySelector('div.lumina-batch-studio')) break;
					await new Promise((r) => setTimeout(r, 100));
				}
				const studio = document.querySelector('div.lumina-batch-studio');
				return {
					hasFileMenuEntry: menuItems.some((t) => t.includes('Lumina')),
					leafCount: app.workspace.getLeavesOfType('lumina-batch-studio').length,
					hasStudio: !!studio,
					recipeCount: studio?.querySelectorAll('.lumina-batch-recipe-tab').length || 0,
					mainTabCount: studio?.querySelectorAll('.lumina-batch-main-tab').length || 0,
					hasStatusBar: Boolean(lumina?.folderWatchManager) && !!document.querySelector('.status-bar-item.lumina-watch-statusbar'),
				};
			})()`);

			reporter.record(
				'Open Batch Studio, Folder Context Menu & StatusBar Registration',
				openCheck.hasFileMenuEntry &&
					openCheck.leafCount > 0 &&
					openCheck.hasStudio &&
					openCheck.recipeCount === 5 &&
					openCheck.mainTabCount === 3 &&
					openCheck.hasStatusBar,
				`FileMenu=${openCheck.hasFileMenuEntry}, Recipes=${openCheck.recipeCount}, MainTabs=${openCheck.mainTabCount}, StatusBar=${openCheck.hasStatusBar}`,
				Date.now() - tOpen,
			);

			// 2. Autolink: 샘플 테스트 -> 3건 실행 -> 큐 필터 -> 1건 거절 -> 1건 개별 수락(Auto-Advance) -> 남은 1건 일괄 적용 -> 롤백
			const tAutolink = Date.now();
			const alphaOrig = 'This E2E test note mentions LuminaBatchBeta and LuminaBatchGamma in plain text for autolink detection.';
			const betaOrig = 'This E2E test note mentions LuminaBatchAlpha in plain text for autolink detection.';
			const gammaOrig = 'This E2E test note mentions LuminaBatchAlpha in plain text for autolink detection (to be rejected).';

			await client.evaluate(`(async () => {
				const folder = '__lumina_e2e_batch_test__';
				const ex = app.vault.getAbstractFileByPath(folder);
				if (ex) await app.vault.delete(ex, true);
				await app.vault.createFolder(folder);
				await app.vault.create(folder + '/LuminaBatchAlpha.md', ${JSON.stringify(alphaOrig)});
				await app.vault.create(folder + '/LuminaBatchBeta.md', ${JSON.stringify(betaOrig)});
				await app.vault.create(folder + '/LuminaBatchGamma.md', ${JSON.stringify(gammaOrig)});
			})()`);
			await sleep(400);

			const autolinkRes = await client.evaluate(`(async () => {
				const studio = document.querySelector('div.lumina-batch-studio');
				const mainTabs = studio.querySelectorAll('.lumina-batch-main-tab');
				mainTabs[0]?.click();
				await new Promise((r) => setTimeout(r, 100));
				studio.querySelector('.lumina-batch-collapsed-bar button')?.click();
				await new Promise((r) => setTimeout(r, 100));

				studio.querySelectorAll('.lumina-batch-recipe-tab')[1]?.click();
				await new Promise((r) => setTimeout(r, 150));
				studio.querySelectorAll('.lumina-batch-segmented button')[1]?.click();
				await new Promise((r) => setTimeout(r, 100));

				const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
				const folderInput = studio.querySelector('.lumina-batch-field .lumina-folder-select__input');
				if (folderInput) {
					setter.call(folderInput, '__lumina_e2e_batch_test__');
					folderInput.dispatchEvent(new Event('input', { bubbles: true }));
				}
				const tagInput = studio.querySelector('.lumina-batch-field-split input[type="text"]');
				if (tagInput && tagInput.value) {
					setter.call(tagInput, '');
					tagInput.dispatchEvent(new Event('input', { bubbles: true }));
				}
				await new Promise((r) => setTimeout(r, 300));

				// 샘플 테스트
				studio.querySelector('.lumina-batch-sample-box button.lumina-batch-btn')?.click();
				let sampleMatched = false;
				const sDead = Date.now() + 5000;
				while (Date.now() < sDead) {
					const lines = Array.from(studio.querySelectorAll('.lumina-batch-sample-preview .lumina-batch-diff-line.is-added'));
					if (lines.some((el) => (el.textContent || '').includes('[[LuminaBatch'))) {
						sampleMatched = true;
						break;
					}
					await new Promise((r) => setTimeout(r, 100));
				}

				// 전체 배치 실행
				studio.querySelector('.lumina-batch-start-btn')?.click();
				const rDead = Date.now() + 8000;
				while (Date.now() < rDead) {
					if (studio.querySelector('.lumina-batch-status-pill.is-completed')) break;
					await new Promise((r) => setTimeout(r, 100));
				}

				// Staged 필터 전환 및 3건 확인
				studio.querySelectorAll('.lumina-batch-filter-tab')[1]?.click();
				await new Promise((r) => setTimeout(r, 100));
				const queueCount = studio.querySelectorAll('.lumina-batch-queue-item').length;

				// Gamma 선택 후 거절
				const gammaItem = Array.from(studio.querySelectorAll('.lumina-batch-queue-item')).find(
					(el) => (el.textContent || '').includes('Gamma'),
				);
				gammaItem?.click();
				await new Promise((r) => setTimeout(r, 100));
				studio.querySelectorAll('.lumina-batch-inspector-footer__single button')[0]?.click();
				await new Promise((r) => setTimeout(r, 150));

				// Alpha 선택 후 개별 수락 -> Auto-Advance로 Beta 포커스 이동 확인
				const alphaItem = Array.from(studio.querySelectorAll('.lumina-batch-queue-item')).find(
					(el) => (el.textContent || '').includes('Alpha'),
				);
				alphaItem?.click();
				await new Promise((r) => setTimeout(r, 100));
				studio.querySelectorAll('.lumina-batch-inspector-footer__single button')[1]?.click();
				await new Promise((r) => setTimeout(r, 300));
				const advancedToBeta = (studio.querySelector('.lumina-batch-inspector-title')?.textContent || '').includes('Beta');

				// 남은 Beta 일괄 적용
				studio.querySelector('.lumina-batch-bulk-apply-btn')?.click();
				let appliedCorrectly = false;
				const aDead = Date.now() + 5000;
				while (Date.now() < aDead) {
					const cA = await app.vault.read(app.vault.getAbstractFileByPath('__lumina_e2e_batch_test__/LuminaBatchAlpha.md'));
					const cB = await app.vault.read(app.vault.getAbstractFileByPath('__lumina_e2e_batch_test__/LuminaBatchBeta.md'));
					const cG = await app.vault.read(app.vault.getAbstractFileByPath('__lumina_e2e_batch_test__/LuminaBatchGamma.md'));
					if (cA.includes('[[LuminaBatchBeta]]') && cB.includes('[[LuminaBatchAlpha]]') && !cG.includes('[[')) {
						appliedCorrectly = true;
						break;
					}
					await new Promise((r) => setTimeout(r, 100));
				}

				// 히스토리 롤백 (일괄 + 개별 히스토리 모두 롤백)
				studio.querySelector('.lumina-batch-main-tab[data-tab="history"]')?.click();
				await new Promise((r) => setTimeout(r, 200));
				const cards = studio.querySelectorAll('.lumina-batch-history-card');
				for (const card of cards) {
					const btn = card.querySelector('button.lumina-batch-btn');
					if (btn) {
						btn.click();
						await new Promise((r) => setTimeout(r, 100));
						card.querySelector('.lumina-batch-confirm-inline button.mod-warning')?.click();
						await new Promise((r) => setTimeout(r, 250));
					}
				}
				const cAAfter = await app.vault.read(app.vault.getAbstractFileByPath('__lumina_e2e_batch_test__/LuminaBatchAlpha.md'));
				const cBAfter = await app.vault.read(app.vault.getAbstractFileByPath('__lumina_e2e_batch_test__/LuminaBatchBeta.md'));
				const rolledBackOk = !cAAfter.includes('[[') && !cBAfter.includes('[[');

				return {
					success: sampleMatched && queueCount === 3 && advancedToBeta && appliedCorrectly && rolledBackOk,
					sampleMatched,
					queueCount,
					advancedToBeta,
					appliedCorrectly,
					rolledBackOk,
				};
			})()`);

			reporter.record(
				'Batch Studio Autolink (Sample, Filter, Reject, Single Auto-Advance, Bulk Apply & Rollback)',
				autolinkRes.success,
				`Sample=${autolinkRes.sampleMatched}, Queue=${autolinkRes.queueCount}, AutoAdvance=${autolinkRes.advancedToBeta}, Applied=${autolinkRes.appliedCorrectly}, Rollback=${autolinkRes.rolledBackOk}`,
				Date.now() - tAutolink,
			);

			// 3. LLM 레시피 3종 (frontmatter + 인라인 태그 편집, summary-callout, custom-prompt)
			const tLlmRecipes = Date.now();
			const llmRecipesRes = await client.evaluate(`(async () => {
				const studio = document.querySelector('div.lumina-batch-studio');
				const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
				const taSetter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value').set;
				const selSetter = Object.getOwnPropertyDescriptor(window.HTMLSelectElement.prototype, 'value').set;

				const ensureWorkspaceExpanded = async () => {
					studio.querySelector('.lumina-batch-main-tab[data-tab="workspace"]')?.click();
					await new Promise((r) => setTimeout(r, 120));
					studio.querySelector('.lumina-batch-collapsed-bar button')?.click();
					await new Promise((r) => setTimeout(r, 120));
				};

				const rollbackTopHistory = async () => {
					studio.querySelector('.lumina-batch-main-tab[data-tab="history"]')?.click();
					await new Promise((r) => setTimeout(r, 150));
					const card = studio.querySelector('.lumina-batch-history-card');
					card?.querySelector('button.lumina-batch-btn')?.click();
					await new Promise((r) => setTimeout(r, 100));
					card?.querySelector('.lumina-batch-confirm-inline button.mod-warning')?.click();
					await new Promise((r) => setTimeout(r, 250));
				};

				// 3-A. Frontmatter 레시피 + 인라인 태그 추가/삭제
				await ensureWorkspaceExpanded();
				studio.querySelectorAll('.lumina-batch-recipe-tab')[0]?.click();
				await new Promise((r) => setTimeout(r, 150));
				const folderInput = studio.querySelector('.lumina-batch-field .lumina-folder-select__input');
				if (folderInput) {
					setter.call(folderInput, '__lumina_e2e_batch_test__');
					folderInput.dispatchEvent(new Event('input', { bubbles: true }));
				}
				await new Promise((r) => setTimeout(r, 250));
				studio.querySelector('.lumina-batch-start-btn')?.click();
				await new Promise((r) => setTimeout(r, 80));
				studio.querySelector('.lumina-batch-confirm-inline button.mod-warning')?.click();
				let fmDone = false;
				const fmDead = Date.now() + 8000;
				while (Date.now() < fmDead) {
					if (studio.querySelector('.lumina-batch-status-pill.is-completed') && studio.querySelector('.lumina-batch-tag-add')) {
						fmDone = true;
						break;
					}
					await new Promise((r) => setTimeout(r, 100));
				}

				// 인스펙터에서 커스텀 태그 인라인 추가 및 첫 태그 제거
				const addTagInput = studio.querySelector('.lumina-batch-tag-add input');
				if (addTagInput) {
					setter.call(addTagInput, 'e2e-edited-tag');
					addTagInput.dispatchEvent(new Event('input', { bubbles: true }));
					studio.querySelector('.lumina-batch-tag-add button')?.click();
				}
				await new Promise((r) => setTimeout(r, 100));
				studio.querySelector('.lumina-batch-inspector-pane .lumina-batch-tag-remove')?.click();
				await new Promise((r) => setTimeout(r, 100));
				studio.querySelector('.lumina-batch-bulk-apply-btn')?.click();
				await new Promise((r) => setTimeout(r, 400));

				const alphaFm = await app.vault.read(app.vault.getAbstractFileByPath('__lumina_e2e_batch_test__/LuminaBatchAlpha.md'));
				const fmAppliedOk = alphaFm.includes('e2e-edited-tag') && alphaFm.includes('Automated E2E generated summary description.');
				await rollbackTopHistory();

				// 3-B. Summary Callout 레시피
				await ensureWorkspaceExpanded();
				studio.querySelectorAll('.lumina-batch-recipe-tab')[2]?.click();
				await new Promise((r) => setTimeout(r, 150));
				studio.querySelector('.lumina-batch-start-btn')?.click();
				await new Promise((r) => setTimeout(r, 80));
				studio.querySelector('.lumina-batch-confirm-inline button.mod-warning')?.click();
				const sumDead = Date.now() + 8000;
				while (Date.now() < sumDead) {
					const txt = studio.querySelector('.lumina-batch-inspector-pane')?.textContent || '';
					if (studio.querySelector('.lumina-batch-status-pill.is-completed') && txt.includes('[!summary]')) break;
					await new Promise((r) => setTimeout(r, 100));
				}
				studio.querySelector('.lumina-batch-bulk-apply-btn')?.click();
				await new Promise((r) => setTimeout(r, 400));
				const alphaSum = await app.vault.read(app.vault.getAbstractFileByPath('__lumina_e2e_batch_test__/LuminaBatchAlpha.md'));
				const summaryAppliedOk = alphaSum.includes('> [!summary]') && alphaSum.includes('concise E2E generated summary callout');
				await rollbackTopHistory();

				// 3-C. Pro 전용 Custom Prompt 레시피 (변수 칩 클릭 + frontmatter-key 출력)
				await ensureWorkspaceExpanded();
				studio.querySelectorAll('.lumina-batch-recipe-tab')[3]?.click();
				await new Promise((r) => setTimeout(r, 150));
				studio.querySelector('.lumina-batch-var-chips .lumina-batch-chip-btn')?.click();
				await new Promise((r) => setTimeout(r, 80));
				const cpArea = studio.querySelector('.lumina-batch-card textarea.lumina-batch-textarea');
				if (cpArea) {
					taSetter.call(cpArea, 'E2E_CUSTOM_RECIPE for {{title}} in {{folder}}');
					cpArea.dispatchEvent(new Event('input', { bubbles: true }));
				}
				const outSel = studio.querySelector('.lumina-batch-options-group .lumina-batch-field-split select');
				if (outSel) {
					selSetter.call(outSel, 'frontmatter-key');
					outSel.dispatchEvent(new Event('change', { bubbles: true }));
				}
				const keyIn = studio.querySelector('.lumina-batch-options-group .lumina-batch-field-split input');
				if (keyIn) {
					setter.call(keyIn, 'e2e_custom_out');
					keyIn.dispatchEvent(new Event('input', { bubbles: true }));
				}
				await new Promise((r) => setTimeout(r, 200));
				studio.querySelector('.lumina-batch-start-btn')?.click();
				await new Promise((r) => setTimeout(r, 80));
				studio.querySelector('.lumina-batch-confirm-inline button.mod-warning')?.click();
				const cpDead = Date.now() + 8000;
				while (Date.now() < cpDead) {
					const txt = studio.querySelector('.lumina-batch-inspector-pane')?.textContent || '';
					if (studio.querySelector('.lumina-batch-status-pill.is-completed') && txt.includes('Custom E2E Output:')) break;
					await new Promise((r) => setTimeout(r, 100));
				}
				studio.querySelector('.lumina-batch-bulk-apply-btn')?.click();
				await new Promise((r) => setTimeout(r, 400));
				const alphaCp = await app.vault.read(app.vault.getAbstractFileByPath('__lumina_e2e_batch_test__/LuminaBatchAlpha.md'));
				const customAppliedOk = alphaCp.includes('e2e_custom_out:') && alphaCp.includes('Custom E2E Output:');
				await rollbackTopHistory();

				return {
					success: fmDone && fmAppliedOk && summaryAppliedOk && customAppliedOk,
					fmAppliedOk,
					summaryAppliedOk,
					customAppliedOk,
				};
			})()`);

			reporter.record(
				'Batch Studio LLM Recipes (Frontmatter + Tag Edit, Summary Callout, Pro Custom Prompt)',
				llmRecipesRes.success,
				`Frontmatter+TagEdit=${llmRecipesRes.fmAppliedOk}, SummaryCallout=${llmRecipesRes.summaryAppliedOk}, CustomPrompt=${llmRecipesRes.customAppliedOk}`,
				Date.now() - tLlmRecipes,
			);

			// 3-B. Malformed JSON 응답 시 부분 실패 격리 검증 (단일 항목 failed, 나머지 정상 staged)
			const tMalformed = Date.now();
			mockServer.clearRequests();
			mockServer.setMalformedJsonOnce('mock-model-a');
			const malformedRes = await client.evaluate(`(async () => {
				const studio = document.querySelector('div.lumina-batch-studio');
				const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
				studio.querySelector('.lumina-batch-main-tab[data-tab="workspace"]')?.click();
				await new Promise((r) => setTimeout(r, 120));
				studio.querySelector('.lumina-batch-collapsed-bar button')?.click();
				await new Promise((r) => setTimeout(r, 120));
				studio.querySelectorAll('.lumina-batch-recipe-tab')[0]?.click();
				await new Promise((r) => setTimeout(r, 150));
				const folderInput = studio.querySelector('.lumina-batch-field .lumina-folder-select__input');
				if (folderInput) {
					setter.call(folderInput, '__lumina_e2e_batch_test__');
					folderInput.dispatchEvent(new Event('input', { bubbles: true }));
				}
				await new Promise((r) => setTimeout(r, 250));
				studio.querySelector('.lumina-batch-start-btn')?.click();
				await new Promise((r) => setTimeout(r, 80));
				studio.querySelector('.lumina-batch-confirm-inline button.mod-warning')?.click();

				let completed = false;
				const dead = Date.now() + 8000;
				while (Date.now() < dead) {
					if (studio.querySelector('.lumina-batch-status-pill.is-completed')) {
						completed = true;
						break;
					}
					await new Promise((r) => setTimeout(r, 100));
				}

				// 전체 필터 탭 선택 후 실패/스테이징 항목 동시 공존 확인
				studio.querySelectorAll('.lumina-batch-filter-tab')[0]?.click();
				await new Promise((r) => setTimeout(r, 120));
				const failedCount = studio.querySelectorAll('.lumina-batch-queue-item:has(.lumina-batch-queue-item__icon.is-failed)').length;
				const stagedCount = studio.querySelectorAll('.lumina-batch-queue-item:has(.lumina-batch-queue-item__icon.is-staged)').length;
				return {
					success: completed && failedCount === 1 && stagedCount === 2,
					completed,
					failedCount,
					stagedCount,
				};
			})()`);
			reporter.record(
				'Batch Studio Malformed JSON Partial Failure Isolation',
				malformedRes.success,
				`Completed=${malformedRes.completed}, Failed=${malformedRes.failedCount}, Staged=${malformedRes.stagedCount}`,
				Date.now() - tMalformed,
			);

			// 4. Folder Move 3종 모드 (fixed, by-tag + fallback + 충돌 회피, ai-route)
			const tMove = Date.now();
			const moveRes = await client.evaluate(`(async () => {
				const studio = document.querySelector('div.lumina-batch-studio');
				const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
				const selSetter = Object.getOwnPropertyDescriptor(window.HTMLSelectElement.prototype, 'value').set;

				for (const folder of ['__lumina_e2e_move_src__', '__lumina_e2e_move_dest__', '__lumina_e2e_move_work__', '__lumina_e2e_move_fallback__']) {
					const ex = app.vault.getAbstractFileByPath(folder);
					if (ex) await app.vault.delete(ex, true);
					await app.vault.createFolder(folder);
				}
				await app.vault.create('__lumina_e2e_move_src__/WorkNote.md', '---\\ntags: [work]\\n---\\nWork tagged note with enough length to pass filter.');
				await app.vault.create('__lumina_e2e_move_src__/MiscNote.md', 'Untagged misc note with enough length to route to fallback folder.');
				// 이름 충돌(rename-suffix) 검증용 선배치 파일
				await app.vault.create('__lumina_e2e_move_work__/WorkNote.md', 'Existing file causing rename-suffix collision.');
				await new Promise((r) => setTimeout(r, 500));

				const prepMoveTab = async (mode) => {
					studio.querySelector('.lumina-batch-main-tab[data-tab="workspace"]')?.click();
					await new Promise((r) => setTimeout(r, 100));
					studio.querySelector('.lumina-batch-collapsed-bar button')?.click();
					await new Promise((r) => setTimeout(r, 100));
					studio.querySelectorAll('.lumina-batch-recipe-tab')[4]?.click();
					await new Promise((r) => setTimeout(r, 150));
					studio.querySelectorAll('.lumina-batch-segmented button')[1]?.click();
					await new Promise((r) => setTimeout(r, 100));
					const folderIn = studio.querySelector('.lumina-batch-field .lumina-folder-select__input');
					if (folderIn) {
						setter.call(folderIn, '__lumina_e2e_move_src__');
						folderIn.dispatchEvent(new Event('input', { bubbles: true }));
					}
					const modeSel = studio.querySelector('#lumina-batch-move-mode');
					if (modeSel) {
						selSetter.call(modeSel, mode);
						modeSel.dispatchEvent(new Event('change', { bubbles: true }));
					}
					await new Promise((r) => setTimeout(r, 200));
				};

				const runApplyAndRollback = async (verifyFn) => {
					studio.querySelector('.lumina-batch-start-btn')?.click();
					await new Promise((r) => setTimeout(r, 80));
					studio.querySelector('.lumina-batch-confirm-inline button.mod-warning')?.click();
					await new Promise((r) => setTimeout(r, 200));
					const rDead = Date.now() + 8000;
					while (Date.now() < rDead) {
						const hasWork = Array.from(studio.querySelectorAll('.lumina-batch-queue-item')).some(
							(el) => (el.textContent || '').includes('WorkNote'),
						);
						const applyBtn = studio.querySelector('.lumina-batch-bulk-apply-btn');
						if (
							!studio.querySelector('.lumina-batch-status-pill.is-running') &&
							studio.querySelector('.lumina-batch-status-pill.is-completed') &&
							hasWork &&
							applyBtn &&
							!applyBtn.disabled
						) {
							break;
						}
						await new Promise((r) => setTimeout(r, 100));
					}
					const queueCount = studio.querySelectorAll('.lumina-batch-queue-item').length;
					const applyBtn = studio.querySelector('.lumina-batch-bulk-apply-btn');
					applyBtn?.click();
					let ok = false;
					const vDead = Date.now() + 4000;
					while (Date.now() < vDead) {
						if (await verifyFn()) {
							ok = true;
							break;
						}
						await new Promise((r) => setTimeout(r, 120));
					}
					studio.querySelector('.lumina-batch-main-tab[data-tab="history"]')?.click();
					await new Promise((r) => setTimeout(r, 150));
					const card = studio.querySelector('.lumina-batch-history-card');
					card?.querySelector('button.lumina-batch-btn')?.click();
					await new Promise((r) => setTimeout(r, 100));
					card?.querySelector('.lumina-batch-confirm-inline button.mod-warning')?.click();
					await new Promise((r) => setTimeout(r, 400));
					return { ok, queueCount };
				};

				// 4-A. fixed
				await prepMoveTab('fixed');
				const fixedIn = studio.querySelector('#lumina-batch-move-target');
				if (fixedIn) {
					setter.call(fixedIn, '__lumina_e2e_move_dest__');
					fixedIn.dispatchEvent(new Event('input', { bubbles: true }));
				}
				await new Promise((r) => setTimeout(r, 150));
				const fixedRun = await runApplyAndRollback(async () =>
					!!app.vault.getAbstractFileByPath('__lumina_e2e_move_dest__/WorkNote.md') &&
					!!app.vault.getAbstractFileByPath('__lumina_e2e_move_dest__/MiscNote.md'),
				);
				const fixedOk = fixedRun.ok;
				const fixedRolledBack = !!app.vault.getAbstractFileByPath('__lumina_e2e_move_src__/WorkNote.md');

				// 4-B. by-tag + fallback + rename-suffix
				await prepMoveTab('by-tag');
				const tagSplitInputs = studio.querySelectorAll('.lumina-batch-options-group .lumina-batch-field-split input');
				if (tagSplitInputs[0] && tagSplitInputs[1]) {
					setter.call(tagSplitInputs[0], 'work');
					tagSplitInputs[0].dispatchEvent(new Event('input', { bubbles: true }));
					setter.call(tagSplitInputs[1], '__lumina_e2e_move_work__');
					tagSplitInputs[1].dispatchEvent(new Event('input', { bubbles: true }));
					studio.querySelector('.lumina-batch-options-group .lumina-batch-field-split > button.lumina-batch-btn')?.click();
				}
				const fbIn = studio.querySelector('#lumina-batch-move-fallback');
				if (fbIn) {
					setter.call(fbIn, '__lumina_e2e_move_fallback__');
					fbIn.dispatchEvent(new Event('input', { bubbles: true }));
				}
				await new Promise((r) => setTimeout(r, 150));
				const byTagRun = await runApplyAndRollback(async () =>
					!!app.vault.getAbstractFileByPath('__lumina_e2e_move_work__/WorkNote (1).md') &&
					!!app.vault.getAbstractFileByPath('__lumina_e2e_move_fallback__/MiscNote.md'),
				);
				const byTagOk = byTagRun.ok;

				// 4-C. ai-route (화이트리스트 후보 -> Mock LLM 선택)
				await prepMoveTab('ai-route');
				const candIn = studio.querySelector('.lumina-batch-options-group .lumina-batch-field-split input');
				if (candIn) {
					setter.call(candIn, '__lumina_e2e_move_dest__');
					candIn.dispatchEvent(new Event('input', { bubbles: true }));
					studio.querySelector('.lumina-batch-options-group .lumina-batch-field-split > button.lumina-batch-btn')?.click();
				}
				await new Promise((r) => setTimeout(r, 150));
				const aiRouteRun = await runApplyAndRollback(async () =>
					!!app.vault.getAbstractFileByPath('__lumina_e2e_move_dest__/WorkNote.md') &&
					!!app.vault.getAbstractFileByPath('__lumina_e2e_move_dest__/MiscNote.md'),
				);
				const aiRouteOk = aiRouteRun.ok;

				return {
					success: fixedOk && fixedRolledBack && byTagOk && aiRouteOk,
					fixedOk,
					fixedRolledBack,
					byTagOk,
					aiRouteOk,
				};
			})()`);

			reporter.record(
				'Batch Studio Folder Move All Modes (fixed, by-tag + conflict/fallback, ai-route)',
				moveRes.success,
				`Fixed=${moveRes.fixedOk}(rb=${moveRes.fixedRolledBack}), ByTag+Collision=${moveRes.byTagOk}, AiRoute=${moveRes.aiRouteOk}`,
				Date.now() - tMove,
			);

			// 5. 실행 제어: Pause -> Resume -> Cancel
			const tControl = Date.now();
			mockServer.setBatchDelayMs(600);
			let controlRes = { pausedOk: false, resumedOk: false, cancelledOk: false };
			try {
				controlRes = await client.evaluate(`(async () => {
					const studio = document.querySelector('div.lumina-batch-studio');
					const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
					studio.querySelector('.lumina-batch-main-tab[data-tab="workspace"]')?.click();
					await new Promise((r) => setTimeout(r, 100));
					studio.querySelector('.lumina-batch-collapsed-bar button')?.click();
					await new Promise((r) => setTimeout(r, 100));
					studio.querySelectorAll('.lumina-batch-recipe-tab')[0]?.click();
					await new Promise((r) => setTimeout(r, 120));
					const folderIn = studio.querySelector('.lumina-batch-field .lumina-folder-select__input');
					if (folderIn) {
						setter.call(folderIn, '__lumina_e2e_batch_test__');
						folderIn.dispatchEvent(new Event('input', { bubbles: true }));
					}
					await new Promise((r) => setTimeout(r, 200));
					studio.querySelector('.lumina-batch-start-btn')?.click();
					await new Promise((r) => setTimeout(r, 80));
					studio.querySelector('.lumina-batch-confirm-inline button.mod-warning')?.click();

					let pausedOk = false;
					let resumedOk = false;
					let cancelledOk = false;
					const deadline = Date.now() + 5000;
					while (Date.now() < deadline) {
						if (studio.querySelector('.lumina-batch-status-pill.is-running')) {
							const btns = studio.querySelectorAll('.lumina-batch-progress-actions button');
							btns[0]?.click(); // Pause
							await new Promise((r) => setTimeout(r, 150));
							pausedOk = !!studio.querySelector('.lumina-batch-status-pill.is-paused');
							if (pausedOk) {
								const pBtns = studio.querySelectorAll('.lumina-batch-progress-actions button');
								pBtns[0]?.click(); // Resume
								await new Promise((r) => setTimeout(r, 150));
								resumedOk = !!studio.querySelector('.lumina-batch-status-pill.is-running');
								const rBtns = studio.querySelectorAll('.lumina-batch-progress-actions button');
								const cancelBtn = rBtns[1];
								if (cancelBtn) {
									cancelBtn.click(); // Cancel
									const cDead = Date.now() + 2500;
									while (Date.now() < cDead) {
										const hasSkippedPill = Boolean(studio.querySelector('.lumina-batch-status-pill.is-skipped'));
										const hasSkippedQueueItem = Boolean(studio.querySelector('.lumina-batch-queue-item__icon.is-skipped'));
										const hasResumeCancelledBtn = Array.from(studio.querySelectorAll('.lumina-batch-progress-actions button.mod-cta'))
											.some((b) => /\\d+/.test(b.textContent || ''));
										const doneCompleted = Boolean(studio.querySelector('.lumina-batch-status-pill.is-completed'));
										if (hasSkippedPill || hasSkippedQueueItem || hasResumeCancelledBtn) {
											cancelledOk = true;
											break;
										}
										if (doneCompleted && !hasSkippedPill && !hasSkippedQueueItem && !hasResumeCancelledBtn) break;
										await new Promise((r) => setTimeout(r, 80));
									}
								}
							}
							break;
						}
						await new Promise((r) => setTimeout(r, 40));
					}
					return { pausedOk, resumedOk, cancelledOk };
				})()`);
			} finally {
				mockServer.setBatchDelayMs(0);
			}

			reporter.record(
				'Batch Studio Execution Controls (Pause, Resume & Cancel)',
				controlRes.pausedOk && controlRes.resumedOk && controlRes.cancelledOk,
				`Paused=${controlRes.pausedOk}, Resumed=${controlRes.resumedOk}, Cancelled=${controlRes.cancelledOk}`,
				Date.now() - tControl,
			);

			// 6. Pro Auto-Watch: 실제 vault.create 이벤트 기반 자동감시(auto-stage -> 수락 -> 롤백, auto-apply, 거절/토글/삭제)
			const tWatch = Date.now();
			const origWatchDeviceEnabled = await client.evaluate(`localStorage.getItem('lumina-batch-watch-device-enabled')`);
			const watchRes = await client.evaluate(`(async () => {
				const studio = document.querySelector('div.lumina-batch-studio');
				const lumina = app.plugins.plugins['lumina'];
				const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
				const selSetter = Object.getOwnPropertyDescriptor(window.HTMLSelectElement.prototype, 'value').set;

				for (const f of ['__lumina_e2e_watch_src__', '__lumina_e2e_watch_dest__']) {
					const ex = app.vault.getAbstractFileByPath(f);
					if (ex) await app.vault.delete(ex, true);
				}
				await app.vault.createFolder('__lumina_e2e_watch_src__');

				studio.querySelector('.lumina-batch-main-tab[data-tab="watch"]')?.click();
				await new Promise((r) => setTimeout(r, 200));
				const getWatchPane = () => studio.querySelector('.lumina-watch-pane');
				const deviceToggle = getWatchPane()?.querySelector('.lumina-watch-topbar input[type="checkbox"]');
				if (deviceToggle && !deviceToggle.checked) {
					deviceToggle.click();
					await new Promise((r) => setTimeout(r, 150));
				}

				// 새 규칙 생성: on-create, debounce=3s, frontmatter(disabled) or summary-callout -> fixed move, auto-stage
				getWatchPane()?.querySelector('.lumina-watch-topbar button.mod-cta')?.click();
				await new Promise((r) => setTimeout(r, 150));
				const editor = getWatchPane()?.querySelector('.lumina-watch-editor');
				if (!editor) return { success: false, reason: 'Watch rule editor missing' };
				setter.call(editor.querySelector('#lumina-watch-name'), 'E2E AutoWatch Rule');
				editor.querySelector('#lumina-watch-name').dispatchEvent(new Event('input', { bubbles: true }));
				setter.call(editor.querySelector('#lumina-watch-src'), '__lumina_e2e_watch_src__');
				editor.querySelector('#lumina-watch-src').dispatchEvent(new Event('input', { bubbles: true }));
				setter.call(editor.querySelector('#lumina-watch-debounce'), '3');
				editor.querySelector('#lumina-watch-debounce').dispatchEvent(new Event('input', { bubbles: true }));
				selSetter.call(editor.querySelector('#lumina-watch-movemode'), 'fixed');
				editor.querySelector('#lumina-watch-movemode').dispatchEvent(new Event('change', { bubbles: true }));
				await new Promise((r) => setTimeout(r, 100));
				setter.call(editor.querySelector('#lumina-watch-fixeddest'), '__lumina_e2e_watch_dest__');
				editor.querySelector('#lumina-watch-fixeddest').dispatchEvent(new Event('input', { bubbles: true }));
				selSetter.call(editor.querySelector('#lumina-watch-exec'), 'auto-stage');
				editor.querySelector('#lumina-watch-exec').dispatchEvent(new Event('change', { bubbles: true }));
				editor.querySelector('.lumina-watch-editor__footer button.mod-cta')?.click();
				await new Promise((r) => setTimeout(r, 250));

				// FolderWatchManager 시작 유예(8초)가 지날 때까지 대기
				const fwm = lumina.folderWatchManager;
				const elapsedSinceStart = Date.now() - (fwm?.startedAt || 0);
				if (elapsedSinceStart < 8200) {
					await new Promise((r) => setTimeout(r, 8200 - elapsedSinceStart));
				}

				// 6-A. 수동 스캔 버튼 없이 실제 vault.create 이벤트로 Auto-Stage 트리거 검증
				await app.vault.create(
					'__lumina_e2e_watch_src__/LiveCreatedStage.md',
					'Live vault create event document for Auto-Watch auto-stage E2E test with enough body content.',
				);
				let eventAutoStaged = false;
				const stDead = Date.now() + 9000;
				while (Date.now() < stDead) {
					const wp = getWatchPane();
					const stagedCards = wp?.querySelectorAll('.lumina-watch-col')[1]?.querySelectorAll('.lumina-watch-card') || [];
					if (Array.from(stagedCards).some((c) => (c.textContent || '').includes('LiveCreatedStage'))) {
						eventAutoStaged = true;
						break;
					}
					await new Promise((r) => setTimeout(r, 200));
				}
				const deferredInSource = !!app.vault.getAbstractFileByPath('__lumina_e2e_watch_src__/LiveCreatedStage.md');

				// 수락 -> 이동 & 프론트매터 반영 -> Watch 히스토리 롤백
				const stagedCol = getWatchPane()?.querySelectorAll('.lumina-watch-col')[1];
				stagedCol?.querySelector('.lumina-watch-card button.mod-cta')?.click();
				let approvedMoved = false;
				const apDead = Date.now() + 4000;
				while (Date.now() < apDead) {
					if (
						app.vault.getAbstractFileByPath('__lumina_e2e_watch_dest__/LiveCreatedStage.md') &&
						!app.vault.getAbstractFileByPath('__lumina_e2e_watch_src__/LiveCreatedStage.md')
					) {
						approvedMoved = true;
						break;
					}
					await new Promise((r) => setTimeout(r, 100));
				}

				// 히스토리 롤백 검증
				studio.querySelector('.lumina-batch-main-tab[data-tab="history"]')?.click();
				await new Promise((r) => setTimeout(r, 200));
				const watchHistCard = studio.querySelector('.lumina-batch-history-card');
				const hasWatchBadge = (watchHistCard?.textContent || '').includes('E2E AutoWatch Rule');
				watchHistCard?.querySelector('button.lumina-batch-btn')?.click();
				await new Promise((r) => setTimeout(r, 100));
				watchHistCard?.querySelector('.lumina-batch-confirm-inline button.mod-warning')?.click();
				await new Promise((r) => setTimeout(r, 350));
				const watchRolledBack = !!app.vault.getAbstractFileByPath('__lumina_e2e_watch_src__/LiveCreatedStage.md');

				// 6-B. 규칙 편집 -> auto-apply 전환 -> 실제 vault.create 즉시 이동 확인
				studio.querySelector('.lumina-batch-main-tab[data-tab="watch"]')?.click();
				await new Promise((r) => setTimeout(r, 250));
				const ruleCard = Array.from(getWatchPane()?.querySelectorAll('.lumina-watch-col')[0]?.querySelectorAll('.lumina-watch-card') || [])
					.find((c) => (c.textContent || '').includes('E2E AutoWatch Rule'));
				ruleCard?.querySelectorAll('.lumina-watch-card__actions button')[1]?.click(); // Edit
				await new Promise((r) => setTimeout(r, 200));
				const editForm = getWatchPane()?.querySelector('.lumina-watch-editor');
				if (!editForm) return { success: false, reason: 'Watch edit form missing after switching back' };
				selSetter.call(editForm.querySelector('#lumina-watch-exec'), 'auto-apply');
				editForm.querySelector('#lumina-watch-exec').dispatchEvent(new Event('change', { bubbles: true }));
				editForm.querySelector('.lumina-watch-editor__footer button.mod-cta')?.click();
				await new Promise((r) => setTimeout(r, 250));

				await app.vault.create(
					'__lumina_e2e_watch_src__/LiveAutoApply.md',
					'Live vault create event document for Auto-Watch auto-apply E2E test with enough body content.',
				);
				let autoAppliedMoved = false;
				const aaDead = Date.now() + 9000;
				while (Date.now() < aaDead) {
					if (
						app.vault.getAbstractFileByPath('__lumina_e2e_watch_dest__/LiveAutoApply.md') &&
						!app.vault.getAbstractFileByPath('__lumina_e2e_watch_src__/LiveAutoApply.md')
					) {
						autoAppliedMoved = true;
						break;
					}
					await new Promise((r) => setTimeout(r, 200));
				}

				// 6-C. 규칙 삭제 (인라인 확인 포함)
				const ruleCardAfter = Array.from(getWatchPane()?.querySelectorAll('.lumina-watch-col')[0]?.querySelectorAll('.lumina-watch-card') || [])
					.find((c) => (c.textContent || '').includes('E2E AutoWatch Rule'));
				ruleCardAfter?.querySelectorAll('.lumina-watch-card__actions button')[2]?.click(); // Delete
				await new Promise((r) => setTimeout(r, 100));
				ruleCardAfter?.querySelector('.lumina-watch-confirm-inline button.mod-warning')?.click(); // Confirm Delete
				await new Promise((r) => setTimeout(r, 200));
				const ruleDeleted = !Array.from(getWatchPane()?.querySelectorAll('.lumina-watch-col')[0]?.querySelectorAll('.lumina-watch-card') || [])
					.some((c) => (c.textContent || '').includes('E2E AutoWatch Rule'));

				return {
					success: eventAutoStaged && deferredInSource && approvedMoved && hasWatchBadge && watchRolledBack && autoAppliedMoved && ruleDeleted,
					eventAutoStaged,
					deferredInSource,
					approvedMoved,
					watchRolledBack,
					autoAppliedMoved,
					ruleDeleted,
				};
			})()`, 45000);

			reporter.record(
				'Auto-Watch Live Vault Event (Auto-Stage, Approve, History Rollback, Edit -> Auto-Apply & Delete)',
				watchRes.success,
				`EventAutoStage=${watchRes.eventAutoStaged}(deferred=${watchRes.deferredInSource}), Approved=${watchRes.approvedMoved}, Rollback=${watchRes.watchRolledBack}, AutoApply=${watchRes.autoAppliedMoved}, RuleDeleted=${watchRes.ruleDeleted}`,
				Date.now() - tWatch,
			);

			// 6-2. Auto-Watch 안전 불변식: 시작 유예(8s), 활성 에디터 편집 지연(deferral) & 자기 루프 차단
			const tWatchGuard = Date.now();
			const watchGuardRes = await client.evaluate(`(async () => {
				const lumina = app.plugins.plugins['lumina'];
				const fwm = lumina?.folderWatchManager;
				if (!fwm) return { success: false, reason: 'folderWatchManager unavailable' };

				const origRules = JSON.parse(JSON.stringify(lumina.settings.batchWatch?.rules || []));
				const srcFolder = '__lumina_e2e_watch_guard_src__';
				const destFolder = '__lumina_e2e_watch_guard_dest__';
				const graceRuleId = 'e2e-watch-guard-rule';
				const loopRuleId = 'e2e-watch-loop-rule';
				const origDeviceEnabled = fwm.getDeviceEnabled?.() ?? true;

				try {
					for (const p of [srcFolder, destFolder]) {
						const ex = app.vault.getAbstractFileByPath(p);
						if (ex) await app.vault.delete(ex, true);
					}
					await app.vault.createFolder(srcFolder);
					await app.vault.createFolder(destFolder);

					const rules = [
						{
							id: graceRuleId,
							name: 'E2E Guard Rule',
							enabled: true,
							sourceFolder: srcFolder,
							includeSubfolders: false,
							tagFilter: '',
							minContentLength: 0,
							skipIfAlreadyHasTarget: false,
							triggerMode: 'on-create-or-modify',
							debounceSec: 3,
							intervalMin: 15,
							recipes: ['frontmatter'],
							recipeOptions: {},
							moveAction: {
								mode: 'fixed',
								fixedTargetFolder: destFolder,
								tagMappings: [],
								aiCandidateFolders: [],
								fallbackFolder: '',
								conflictPolicy: 'rename-suffix',
								createFolderIfMissing: true,
							},
							executionMode: 'auto-apply',
						},
						{
							id: loopRuleId,
							name: 'E2E Self Loop Rule',
							enabled: true,
							sourceFolder: srcFolder,
							includeSubfolders: false,
							tagFilter: '',
							minContentLength: 0,
							skipIfAlreadyHasTarget: false,
							triggerMode: 'on-create',
							debounceSec: 3,
							intervalMin: 15,
							recipes: ['frontmatter'],
							recipeOptions: {},
							moveAction: {
								mode: 'fixed',
								fixedTargetFolder: srcFolder,
								tagMappings: [],
								aiCandidateFolders: [],
								fallbackFolder: '',
								conflictPolicy: 'rename-suffix',
								createFolderIfMissing: true,
							},
							executionMode: 'auto-apply',
						},
					];
					lumina.settings.batchWatch.rules = rules;
					await lumina.saveSettings();
					fwm.setDeviceEnabled(true);
					fwm.syncWatchers();

					// A) Startup Grace (8초): startedAt 직후 생성된 파일은 무시되어야 함
					fwm.startedAt = Date.now();
					const gracePath = srcFolder + '/DuringGrace.md';
					await app.vault.create(gracePath, 'Created during startup grace period.');
					await new Promise((r) => setTimeout(r, 1400));
					const graceIgnoredOk = Boolean(app.vault.getAbstractFileByPath(gracePath)) && !app.vault.getAbstractFileByPath(destFolder + '/DuringGrace.md');

					// B) Active-Editor Deferral: 활성 에디터에서 열려 있는 노트는 즉시 이동되지 않고 보류되어야 함
					fwm.startedAt = Date.now() - 10000;
					const activePath = srcFolder + '/ActiveEditing.md';
					const activeFile = await app.vault.create(activePath, 'Initial body while active in editor.');
					const leaf = app.workspace.getLeaf(true);
					await leaf.openFile(activeFile);
					app.workspace.setActiveLeaf(leaf, { focus: true });
					await new Promise((r) => setTimeout(r, 150));
					await app.vault.modify(activeFile, 'Updated while active in editor (should defer).');
					await new Promise((r) => setTimeout(r, 1500));
					const deferredWhileActiveOk = Boolean(app.vault.getAbstractFileByPath(activePath)) && !app.vault.getAbstractFileByPath(destFolder + '/ActiveEditing.md');
					leaf.detach();

					// C) Self-Loop Guard: sourceFolder === fixedDestFolder 실행 시 파일이 소실되거나 무한 복제되지 않음
					const loopPath = srcFolder + '/LoopGuard.md';
					await app.vault.create(loopPath, 'Self-loop guard note content.');
					await fwm.runRuleNow(loopRuleId).catch(() => {});
					await new Promise((r) => setTimeout(r, 800));
					const loopFile = app.vault.getAbstractFileByPath(loopPath);
					const dirEntry = app.vault.getAbstractFileByPath(srcFolder);
					const loopCopies = Array.isArray(dirEntry?.children)
						? dirEntry.children.filter((c) => c.name.startsWith('LoopGuard')).length
						: 0;
					const selfLoopBlockedOk = Boolean(loopFile) && loopCopies === 1;

					return {
						success: graceIgnoredOk && deferredWhileActiveOk && selfLoopBlockedOk,
						graceIgnoredOk,
						deferredWhileActiveOk,
						selfLoopBlockedOk,
						loopCopies,
					};
				} finally {
					lumina.settings.batchWatch.rules = origRules;
					await lumina.saveSettings();
					fwm.setDeviceEnabled(origDeviceEnabled);
					fwm.syncWatchers();
					for (const p of [srcFolder, destFolder]) {
						app.workspace.getLeavesOfType('markdown').forEach((l) => {
							if ((l.view?.file?.path || '').startsWith(p + '/')) l.detach();
						});
						const ex = app.vault.getAbstractFileByPath(p);
						if (ex) await app.vault.delete(ex, true).catch(() => {});
					}
				}
			})()`, 25000);

			reporter.record(
				'Auto-Watch Safety Invariants (Startup Grace, Active-Editor Deferral & Self-Loop Guard)',
				Boolean(watchGuardRes?.success),
				JSON.stringify(watchGuardRes),
				Date.now() - tWatchGuard,
			);
			await client.evaluate(`(() => {
				const orig = ${JSON.stringify(origWatchDeviceEnabled)};
				if (orig === null) localStorage.removeItem('lumina-batch-watch-device-enabled');
				else localStorage.setItem('lumina-batch-watch-device-enabled', orig);
			})()`).catch(() => {});

			// 7. Orphan Notes Pro 기능 전체 (진입점, AI 문맥 링크, MOC 생성, 일괄 아카이브/휴지통 + 내용 복원 롤백)
			const tOrphan = Date.now();
			const orphanRes = await client.evaluate(`(async () => {
				const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
				const folder = '__lumina_e2e_orphan_test__';
				for (const p of [folder, '__lumina_e2e_orphan_archive__']) {
					const ex = app.vault.getAbstractFileByPath(p);
					if (ex) await app.vault.delete(ex, true);
				}
				await app.vault.createFolder(folder);
				await app.vault.createFolder('__lumina_e2e_orphan_archive__');
				// 허브 노트와 공통 키워드(QuantumBananaProtocol)를 공유하는 고아노트 3개
				await app.vault.create(folder + '/HubAnchor.md', '# Hub Anchor\\nReferences [[HubTarget]] and discusses QuantumBananaProtocol architecture.');
				await app.vault.create(folder + '/HubTarget.md', '# Hub Target\\nLinked from HubAnchor.');
				await app.vault.create(folder + '/OrphanOne.md', 'OrphanOne discusses QuantumBananaProtocol in depth for E2E recommendation.');
				await app.vault.create(folder + '/OrphanTwo.md', 'OrphanTwo also covers QuantumBananaProtocol for MOC and bulk action.');
				await app.vault.create(folder + '/OrphanThree.md', 'OrphanThree covers QuantumBananaProtocol for AI contextual linking.');
				await new Promise((r) => setTimeout(r, 500));

				// lumina:open-orphan-notes 커맨드로 Vault Health의 Orphan 탭 바로 오픈 확인
				app.workspace.getLeavesOfType('lumina-vault-health').forEach((l) => l.detach());
				await new Promise((r) => setTimeout(r, 200));
				app.commands.executeCommandById('lumina:open-orphan-notes');
				const oDead = Date.now() + 4000;
				while (Date.now() < oDead) {
					if (document.querySelector('div.lumina-vault-health .lumina-orphan-tab')) break;
					await new Promise((r) => setTimeout(r, 100));
				}

				const health = document.querySelector('div.lumina-vault-health');
				const orphanTab = health?.querySelector('.lumina-orphan-tab');
				if (!orphanTab) return { success: false, reason: 'Orphan tab failed to open via command' };

				// 유예 기간 0일 + 폴더 필터 지정
				const graceIn = orphanTab.querySelector('.lumina-orphan-num-input');
				if (graceIn) {
					setter.call(graceIn, '0');
					graceIn.dispatchEvent(new Event('change', { bubbles: true }));
				}
				const folderFilterIn = orphanTab.querySelector('.lumina-orphan-folder-wrap .lumina-folder-select__input');
				if (folderFilterIn) {
					setter.call(folderFilterIn, folder);
					folderFilterIn.dispatchEvent(new Event('input', { bubbles: true }));
				}
				await new Promise((r) => setTimeout(r, 500));

				// 7-A. OrphanThree 선택 -> 추천 카드의 Pro AI 문맥 링크 생성 & 적용
				const threeBtn = Array.from(orphanTab.querySelectorAll('.lumina-orphan-item__body')).find(
					(b) => (b.textContent || '').includes('OrphanThree'),
				);
				threeBtn?.click();
				let aiAppliedOk = false;
				const recDead = Date.now() + 4000;
				while (Date.now() < recDead) {
					if (orphanTab.querySelectorAll('.lumina-orphan-rec-card').length > 0) break;
					await new Promise((r) => setTimeout(r, 100));
				}
				const aiBtn = orphanTab.querySelectorAll('.lumina-orphan-rec-card__actions button')[1];
				aiBtn?.click();
				const diffDead = Date.now() + 5000;
				while (Date.now() < diffDead) {
					if (orphanTab.querySelector('.lumina-orphan-diff-card')) break;
					await new Promise((r) => setTimeout(r, 100));
				}
				orphanTab.querySelector('.lumina-orphan-diff-card button.mod-cta')?.click();
				await new Promise((r) => setTimeout(r, 400));
				const threeContent = await app.vault.read(app.vault.getAbstractFileByPath(folder + '/OrphanThree.md'));
				aiAppliedOk = threeContent.includes('[[');

				// 7-B. OrphanOne, OrphanTwo 체크 -> Pro MOC 생성
				for (const name of ['OrphanOne', 'OrphanTwo']) {
					const cb = orphanTab.querySelector('.lumina-orphan-item input[aria-label="' + name + '"]');
					if (cb && !cb.checked) cb.click();
				}
				await new Promise((r) => setTimeout(r, 150));
				orphanTab.querySelectorAll('.lumina-orphan-bulk-actions button')[2]?.click(); // MOC
				await new Promise((r) => setTimeout(r, 150));
				const mocInputs = orphanTab.querySelectorAll('.lumina-orphan-moc-form input');
				if (mocInputs[0]) {
					setter.call(mocInputs[0], folder + '/OrphanMOC.md');
					mocInputs[0].dispatchEvent(new Event('input', { bubbles: true }));
				}
				orphanTab.querySelector('.lumina-orphan-moc-form button.mod-cta')?.click();
				await new Promise((r) => setTimeout(r, 450));
				const mocFile = app.vault.getAbstractFileByPath(folder + '/OrphanMOC.md');
				const mocContent = mocFile ? await app.vault.read(mocFile) : '';
				const mocCreatedOk = mocContent.includes('OrphanOne') && mocContent.includes('OrphanTwo');
				if (mocFile) await app.vault.delete(mocFile, true);
				await new Promise((r) => setTimeout(r, 350));

				// 7-C. OrphanOne, OrphanTwo 체크 -> Pro Bulk Archive -> 롤백
				for (const name of ['OrphanOne', 'OrphanTwo']) {
					const cb = orphanTab.querySelector('.lumina-orphan-item input[aria-label="' + name + '"]');
					if (cb && !cb.checked) cb.click();
				}
				const archIn = orphanTab.querySelector('.lumina-orphan-archive-group input');
				if (archIn) {
					setter.call(archIn, '__lumina_e2e_orphan_archive__');
					archIn.dispatchEvent(new Event('input', { bubbles: true }));
					archIn.dispatchEvent(new Event('change', { bubbles: true }));
				}
				await new Promise((r) => setTimeout(r, 150));
				orphanTab.querySelectorAll('.lumina-orphan-bulk-actions button')[1]?.click(); // Bulk Archive
				await new Promise((r) => setTimeout(r, 450));
				const bulkArchivedOk =
					!!app.vault.getAbstractFileByPath('__lumina_e2e_orphan_archive__/OrphanOne.md') &&
					!!app.vault.getAbstractFileByPath('__lumina_e2e_orphan_archive__/OrphanTwo.md');

				// 히스토리 롤백 후 원본 폴더 복귀 확인 + 재스캔 대기
				health.querySelector('.lumina-health-tab[data-tab="history"]')?.click();
				await new Promise((r) => setTimeout(r, 150));
				const hCard = health.querySelector('.lumina-batch-history-card');
				hCard?.querySelector('button.lumina-batch-btn')?.click();
				await new Promise((r) => setTimeout(r, 100));
				hCard?.querySelector('.lumina-batch-confirm-inline button.mod-warning')?.click();
				let bulkArchiveRolledBackOk = false;
				const arDead = Date.now() + 3000;
				while (Date.now() < arDead) {
					if (
						app.vault.getAbstractFileByPath(folder + '/OrphanOne.md') &&
						app.vault.getAbstractFileByPath(folder + '/OrphanTwo.md')
					) {
						bulkArchiveRolledBackOk = true;
						break;
					}
					await new Promise((r) => setTimeout(r, 100));
				}

				// 7-D. Pro Bulk Trash -> 히스토리 내용 복원 롤백
				health.querySelector('.lumina-health-tab[data-tab="orphans"]')?.click();
				await new Promise((r) => setTimeout(r, 400));
				let checkedCount = 0;
				for (const name of ['OrphanOne', 'OrphanTwo']) {
					const cb = health.querySelector('.lumina-orphan-item input[aria-label="' + name + '"]');
					if (cb) {
						if (!cb.checked) cb.click();
						if (cb.checked) checkedCount++;
					}
				}
				await new Promise((r) => setTimeout(r, 100));
				health.querySelector('.lumina-orphan-bulk-actions button.is-danger')?.click();
				await new Promise((r) => setTimeout(r, 120));
				health.querySelector('.lumina-orphan-confirm-row button.mod-warning')?.click();
				await new Promise((r) => setTimeout(r, 450));
				const bulkTrashedOk =
					checkedCount === 2 &&
					!app.vault.getAbstractFileByPath(folder + '/OrphanOne.md') &&
					!app.vault.getAbstractFileByPath(folder + '/OrphanTwo.md');

				health.querySelector('.lumina-health-tab[data-tab="history"]')?.click();
				await new Promise((r) => setTimeout(r, 150));
				const tCard = health.querySelector('.lumina-batch-history-card');
				tCard?.querySelector('button.lumina-batch-btn')?.click();
				await new Promise((r) => setTimeout(r, 100));
				tCard?.querySelector('.lumina-batch-confirm-inline button.mod-warning')?.click();
				await new Promise((r) => setTimeout(r, 400));
				const restoredFile = app.vault.getAbstractFileByPath(folder + '/OrphanOne.md');
				const restoredBody = restoredFile ? await app.vault.read(restoredFile) : '';
				const bulkTrashRolledBackOk = restoredBody.includes('QuantumBananaProtocol');

				return {
					success: aiAppliedOk && mocCreatedOk && bulkArchivedOk && bulkArchiveRolledBackOk && bulkTrashedOk && bulkTrashRolledBackOk,
					aiAppliedOk,
					mocCreatedOk,
					bulkArchivedOk,
					bulkArchiveRolledBackOk,
					checkedCount,
					bulkTrashedOk,
					bulkTrashRolledBackOk,
				};
			})()`);

			reporter.record(
				'Orphan Notes Pro (AI Contextual Link, MOC Create, Bulk Archive, Bulk Trash & Rollback)',
				orphanRes.success,
				`AiLink=${orphanRes.aiAppliedOk}, MOC=${orphanRes.mocCreatedOk}, BulkArchive=${orphanRes.bulkArchivedOk}, BulkTrash=${orphanRes.bulkTrashedOk}, Rollback=${orphanRes.bulkTrashRolledBackOk}`,
				Date.now() - tOrphan,
			);

			// 8. Batch Studio Pro MCP 3종 검증
			await runBatchProMcpTests(client, reporter);
		} catch (err) {
			reporter.record('Batch Studio, Auto-Watch & Orphan Notes (Pro)', false, err.message, 0);
		} finally {
			await cleanupProArtifacts(client);
		}
	});
}

/**
 * SUITE 14: Voice-to-Note (Pro Active) 전체 파이프라인 E2E 스위트.
 */
export async function runVoiceToNoteProSuite(client, input, reporter, mockServer) {
	reporter.startSuite('Voice-to-Note (Pro)');

	await withMockProvider(
		client,
		mockServer,
		async () => {
			try {
				// 1. 매니저, 5개 커맨드, 스튜디오 뷰, 리본 및 설정 UI 토글 반응성 확인
				const tMeta = Date.now();
				const ready = await client.evaluate(`(() => {
					const lumina = app.plugins.plugins['lumina'];
					const cmds = Object.keys(app.commands.commands);
					const views = Object.keys(app.viewRegistry.viewByType);
					return {
						hasManager: !!lumina?.voiceNoteManager,
						hasStudioCmd: cmds.includes('lumina:open-voice-studio'),
						hasStudioView: views.includes('lumina-voice-studio'),
						hasToggle: cmds.includes('lumina:toggle-voice-note-recording'),
						hasDailyJournal: cmds.includes('lumina:voice-record-daily-journal'),
						hasUpload: cmds.includes('lumina:transcribe-audio-file'),
						hasProcessPending: cmds.includes('lumina:process-pending-voice-notes'),
						hasRibbon: !!lumina?.voiceRibbonEl,
					};
				})()`);

				await client.evaluate(`(async () => {
					app.setting.open();
					app.setting.openTabById('lumina');
					const deadline = Date.now() + 3000;
					while (Date.now() < deadline) {
						if (document.querySelector('.lumina-settings__nav-btn')) break;
						await new Promise((r) => setTimeout(r, 100));
					}
				})()`);
				await sleep(200);

				const settingsToggleOk = await client.evaluate(`(async () => {
					const lumina = app.plugins.plugins['lumina'];
					const container = app.setting.activeTab?.containerEl;
					const navBtns = Array.from(container?.querySelectorAll('.lumina-settings__nav-btn') || []);
					navBtns[4]?.click();
					await new Promise((r) => setTimeout(r, 200));
					const voiceAcc = container?.querySelector('.lumina-voice-accordion');
					const hasHeading = Boolean(voiceAcc && (voiceAcc.querySelector('summary')?.textContent || '').trim().length > 0);
					// Misc 탭 리본 칩에서 Voice 리본 토글 OFF -> ON 반응형 확인
					navBtns[navBtns.length - 1]?.click();
					await new Promise((r) => setTimeout(r, 200));
					const voiceChip = container?.querySelector('button.lumina-ribbon-chip[data-ribbon-chip="voice"]');
					let offOk = false;
					let onOk = false;
					if (voiceChip) {
						voiceChip.click();
						await new Promise((r) => setTimeout(r, 150));
						offOk = !lumina?.voiceRibbonEl;
						voiceChip.click();
						await new Promise((r) => setTimeout(r, 150));
						onOk = !!lumina?.voiceRibbonEl;
					}
					return { hasHeading, offOk, onOk };
				})()`);
				await input.pressEscape();
				// 팝아웃 설정 창(Obsidian 1.15+)은 메인 창 Escape로 닫히지 않으므로 명시적으로 닫음
				await client.evaluate(`app.setting?.close?.()`).catch(() => {});
				await sleep(200);

				reporter.record(
					'Voice-to-Note Manager, 5 Commands, Studio View, Ribbon Toggle & Settings Section',
					ready.hasManager &&
						ready.hasStudioCmd &&
						ready.hasStudioView &&
						ready.hasToggle &&
						ready.hasDailyJournal &&
						ready.hasUpload &&
						ready.hasProcessPending &&
						ready.hasRibbon &&
						settingsToggleOk.hasHeading &&
						settingsToggleOk.offOk &&
						settingsToggleOk.onOk,
					`Mgr=${ready.hasManager}, StudioView=${ready.hasStudioView}, Ribbon=${ready.hasRibbon}, Heading=${settingsToggleOk.hasHeading}, Cmds=${ready.hasStudioCmd}/${ready.hasToggle}/${ready.hasDailyJournal}/${ready.hasUpload}/${ready.hasProcessPending}, RibbonToggle=${settingsToggleOk.offOk}->${settingsToggleOk.onOk}`,
					Date.now() - tMeta,
				);

				// 2. 전체 녹음 -> Stop & Process -> STT+LLM -> 볼트 오디오 저장 + 위키링크 + 메모 병합 + 검토 바 재정리/원본/Undo
				const tFull = Date.now();
				mockServer.clearRequests();
				const partA = await client.evaluate(`(async () => {
					const lumina = app.plugins.plugins['lumina'];
					await app.vault.create('VoiceTargetLink.md', '# Voice Target Link\\nTarget note for auto wikilink.');
					await app.vault.create('__lumina_e2e_voice_custom_tpl__.md', '## Custom Voice Summary\\n{{summary}}\\n\\n## Action Items\\n- [ ] Verify custom voice template E2E');
					const testFile = await app.vault.create('__lumina_e2e_voice_test__.md', '# Voice E2E Test\\nInitial line.');
					const leaf = app.workspace.getLeaf(false);
					await leaf.openFile(testFile);
					app.workspace.setActiveLeaf(leaf, { focus: true });
					await new Promise((r) => setTimeout(r, 350));

					const hasViewAction = !!leaf.view?.containerEl?.querySelector('.lumina-voice-view-action');

					const origMediaDevices = navigator.mediaDevices;
					const origGetUserMedia = origMediaDevices?.getUserMedia?.bind(origMediaDevices);
					const AudioCtx = window.AudioContext || window.webkitAudioContext;
					const audioCtx = new AudioCtx();
					await audioCtx.resume().catch(() => {});
					const dest = audioCtx.createMediaStreamDestination();
					const osc = audioCtx.createOscillator();
					osc.connect(dest);
					osc.start();
					if (!navigator.mediaDevices) {
						Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { getUserMedia: async () => dest.stream } });
					} else {
						navigator.mediaDevices.getUserMedia = async () => dest.stream;
					}

					try {
						leaf.view?.containerEl?.querySelector('.lumina-voice-view-action')?.click();
						const pDead = Date.now() + 4000;
						while (Date.now() < pDead) {
							if (document.querySelector('.lumina-voice-controls .lumina-voice-btn--primary')) break;
							await new Promise((r) => setTimeout(r, 80));
						}

						const wrap = document.querySelector('.lumina-voice-pill-wrap');
						const controls = wrap?.querySelector('.lumina-voice-controls');
						// 자막 토글, 일시정지 -> 재개
						controls?.querySelector('button.lumina-voice-btn:not(.lumina-voice-btn--icon):not(.lumina-voice-btn--primary)')?.click();
						await new Promise((r) => setTimeout(r, 120));
						const captionsShown = !!wrap?.querySelector('.lumina-voice-captions');

						controls?.querySelector('button[data-voice-action="pause"]')?.click();
						await new Promise((r) => setTimeout(r, 150));
						const pausedOk = !!wrap?.querySelector('.lumina-voice-dot.is-paused');
						controls?.querySelector('button[data-voice-action="resume"]')?.click();
						await new Promise((r) => setTimeout(r, 150));

						// 녹음 중 라이브 사용자 메모 입력 (Granola형 병합 검증용)
						const editor = leaf.view?.editor;
						if (editor) {
							const cur = editor.getValue();
							editor.setValue(cur + '\\nLive user memo during recording');
						}

						// MediaRecorder timeslice(2000ms) 청크 생성 보장 대기
						const cDead = Date.now() + 3500;
						await new Promise((r) => setTimeout(r, 2200));
						while (Date.now() < cDead) {
							if ((lumina?.voiceNoteManager?.recorder?.recordedChunks?.length || 0) > 0) break;
							await new Promise((r) => setTimeout(r, 100));
						}
						// Stop & Process 클릭!
						controls?.querySelector('button.lumina-voice-btn--primary')?.click();

						let reviewMounted = false;
						const rDead = Date.now() + 15000;
						while (Date.now() < rDead) {
							if (document.querySelector('.lumina-voice-review-bar')) {
								reviewMounted = true;
								break;
							}
							await new Promise((r) => setTimeout(r, 120));
						}

						// 에디터 인메모리 버퍼 우선 읽기 (autosave 2초 지연 회피)
						const currentNote = leaf.view?.editor ? leaf.view.editor.getValue() : await app.vault.read(testFile);
						const audioFolder = app.vault.getAbstractFileByPath('__lumina_e2e_voice_audio__');
						const audioSaved = Boolean(audioFolder?.children && audioFolder.children.length > 0);
						const hasEmbedAndLink = currentNote.includes('![[__lumina_e2e_voice_audio__/') &&
							currentNote.includes('[[VoiceTargetLink]]') &&
							currentNote.includes('#lumina-ts=');

						return { hasViewAction, captionsShown, pausedOk, reviewMounted, audioSaved, hasEmbedAndLink };
					} finally {
						try { osc.stop(); } catch {}
						try { await audioCtx.close(); } catch {}
						if (origMediaDevices && origGetUserMedia) origMediaDevices.getUserMedia = origGetUserMedia;
					}
				})()`);

				const sttCountBeforeReprocess = mockServer.getSttRequests().length;
				const partB = await client.evaluate(`(async () => {
					const lumina = app.plugins.plugins['lumina'];
					const testFile = app.vault.getAbstractFileByPath('__lumina_e2e_voice_test__.md');
					const mdLeaves = app.workspace.getLeavesOfType('markdown');
					const leaf = mdLeaves.find((l) => l.view?.file?.path === '__lumina_e2e_voice_test__.md') || null;
					const readNote = async () => (leaf?.view?.editor ? leaf.view.editor.getValue() : testFile ? await app.vault.read(testFile) : '');

					try {
						// 검토 바: Meeting 템플릿 재정리 -> Custom 템플릿 재정리 -> 원본만 남기기 -> Undo
						const selectReviewTemplate = (tpl) => {
							const sel = document.querySelector('.lumina-voice-rselect');
							if (!sel) return false;
							const sSet = Object.getOwnPropertyDescriptor(window.HTMLSelectElement.prototype, 'value').set;
							sSet.call(sel, tpl);
							sel.dispatchEvent(new Event('change', { bubbles: true }));
							return true;
						};

						selectReviewTemplate('meeting');
						let reprocessedMeeting = false;
						const mDead = Date.now() + 6000;
						while (Date.now() < mDead) {
							const txt = await readNote();
							if (txt.includes('## Meeting Minutes') && document.querySelector('.lumina-voice-rselect')) {
								reprocessedMeeting = true;
								break;
							}
							await new Promise((r) => setTimeout(r, 120));
						}

						// 재정리 중 status가 processing -> review로 전환되며 select DOM이 재생성되므로 다시 조회
						selectReviewTemplate('custom');
						let reprocessedCustom = false;
						const cTplDead = Date.now() + 6000;
						while (Date.now() < cTplDead) {
							const txt = await readNote();
							if (txt.includes('## Custom Voice Summary') && document.querySelector('.lumina-voice-review-bar button.lumina-voice-rbtn')) {
								reprocessedCustom = true;
								break;
							}
							await new Promise((r) => setTimeout(r, 120));
						}

						// 원본만 남기기
						const rBtns = Array.from(document.querySelectorAll('.lumina-voice-review-bar button.lumina-voice-rbtn'));
						const rawOnlyBtn = rBtns.find((b) => !b.classList.contains('lumina-voice-rbtn--primary') && !b.classList.contains('lumina-voice-rbtn--danger'));
						rawOnlyBtn?.click();
						let rawReplacedOk = false;
						const rawDead = Date.now() + 4000;
						while (Date.now() < rawDead) {
							const txt = await readNote();
							if (!txt.includes('## Meeting Minutes') && !txt.includes('## Custom Voice Summary') && txt.includes('![[__lumina_e2e_voice_audio__/')) {
								rawReplacedOk = true;
								break;
							}
							await new Promise((r) => setTimeout(r, 100));
						}

						// Undo -> 삽입된 블록 제거 & 검토 바 닫힘
						document.querySelector('.lumina-voice-rbtn--danger')?.click();
						let undoOk = false;
						const uDead = Date.now() + 4000;
						while (Date.now() < uDead) {
							const afterUndo = await readNote();
							if (!afterUndo.includes('![[__lumina_e2e_voice_audio__/') && !document.querySelector('.lumina-voice-review-bar')) {
								undoOk = true;
								break;
							}
							await new Promise((r) => setTimeout(r, 100));
						}

						return { reprocessedMeeting, reprocessedCustom, rawReplacedOk, undoOk };
					} finally {
						lumina?.voiceNoteManager?.cancelRecording?.();
						leaf?.detach?.();
					}
				})()`);

				const sttReqs = mockServer.getSttRequests();
				const chatReqs = mockServer.getChatRequests();
				const vocabSent = sttReqs.some((r) => r.prompt.includes('LuminaCustomTerm'));
				const userMemoSent = chatReqs.some((r) =>
					r.messages.some((m) => String(m.content || '').includes('Live user memo during recording')),
				);
				// reprocessWithTemplate는 오디오를 재전송하지 않아야 함
				const sttNoReupload = sttCountBeforeReprocess >= 1 && sttReqs.length === sttCountBeforeReprocess;

				reporter.record(
					'Voice-to-Note Full Pipeline (Record, Stop&Process, STT+Vocab, UserMemo, AutoLink, Review Reprocess & Undo)',
					partA.hasViewAction &&
						partA.captionsShown &&
						partA.pausedOk &&
						partA.reviewMounted &&
						partA.audioSaved &&
						partA.hasEmbedAndLink &&
						partB.reprocessedMeeting &&
						partB.reprocessedCustom &&
						partB.rawReplacedOk &&
						partB.undoOk &&
						vocabSent &&
						userMemoSent &&
						sttNoReupload,
					`Review=${partA.reviewMounted}, AudioSaved=${partA.audioSaved}, WikiLink+TS=${partA.hasEmbedAndLink}, Reprocess=${partB.reprocessedMeeting}/${partB.reprocessedCustom}, RawOnly=${partB.rawReplacedOk}, Undo=${partB.undoOk}, Vocab=${vocabSent}, Memo=${userMemoSent}, SttCalls=${sttCountBeforeReprocess}->${sttReqs.length}`,
					Date.now() - tFull,
				);

				// 2-B. Voice Studio 탭 E2E: 진입점(Tools 메뉴 & /voice) -> 스튜디오 녹음·메모 -> 탭 닫기/플로팅 필 핸드오프 -> 미저장 초안 격리·재정리·저장 -> 오디오 file-menu 초안 2단계 폐기
				const tStudio = Date.now();
				mockServer.clearRequests();
				await client.evaluate(`(async () => {
					app.workspace.getLeavesOfType('lumina-chat').forEach((l) => l.detach());
					app.workspace.getLeavesOfType('lumina-voice-studio').forEach((l) => l.detach());
					app.commands.executeCommandById('lumina:open-chat');
					const deadline = Date.now() + 3000;
					while (Date.now() < deadline) {
						if (document.querySelector('.lumina-chat-view textarea')) break;
						await new Promise((r) => setTimeout(r, 100));
					}
				})()`);
				await sleep(200);

				// 채팅 헤더 Lumina Tools 팝오버 -> Voice Studio 항목 물리 클릭
				await physicalClick(client, input, '.lumina-chat__header button.lumina-chat__tools-btn');
				await sleep(150);
				await physicalClick(client, input, '.lumina-tools-menu [data-lumina-tool="voice-note"]');
				const studioEntryRes = await client.evaluate(`(async () => {
					const waitFor = async (fn, ms = 4000) => {
						const d = Date.now() + ms;
						while (Date.now() < d) {
							const v = fn();
							if (v) return v;
							await new Promise((r) => setTimeout(r, 80));
						}
						return null;
					};
					const toolsMenuOpenOk = Boolean(await waitFor(() => document.querySelector('.lumina-voice-studio')));
					app.workspace.getLeavesOfType('lumina-voice-studio').forEach((l) => l.detach());
					await new Promise((r) => setTimeout(r, 150));

					// /voice 슬래시 명령어로 Voice Studio 탭 오픈
					const textarea = document.querySelector('.lumina-chat-view textarea');
					let slashOpenOk = false;
					if (textarea) {
						const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value').set;
						setter.call(textarea, '/voice');
						textarea.dispatchEvent(new Event('input', { bubbles: true }));
						await new Promise((r) => setTimeout(r, 200));
						const voiceItem = Array.from(document.querySelectorAll('.lumina-popup-selector__item')).find(
							(el) => (el.textContent || '').includes('/voice'),
						);
						voiceItem?.click();
						slashOpenOk = Boolean(await waitFor(() => document.querySelector('.lumina-voice-studio')));
					}
					return { toolsMenuOpenOk, slashOpenOk };
				})()`);

				const studioFlowA = await client.evaluate(`(async () => {
					const lumina = app.plugins.plugins['lumina'];
					const origMediaDevices = navigator.mediaDevices;
					const origGetUserMedia = origMediaDevices?.getUserMedia?.bind(origMediaDevices);
					const AudioCtx = window.AudioContext || window.webkitAudioContext;
					const audioCtx = new AudioCtx();
					await audioCtx.resume().catch(() => {});
					const dest = audioCtx.createMediaStreamDestination();
					const osc = audioCtx.createOscillator();
					osc.connect(dest);
					osc.start();
					if (!navigator.mediaDevices) {
						Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { getUserMedia: async () => dest.stream } });
					} else {
						navigator.mediaDevices.getUserMedia = async () => dest.stream;
					}

					const waitFor = async (fn, ms = 12000) => {
						const d = Date.now() + ms;
						while (Date.now() < d) {
							const v = fn();
							if (v) return v;
							await new Promise((r) => setTimeout(r, 100));
						}
						return null;
					};

					const studioNotePath = '__lumina_e2e_voice_studio_note__.md';
					const oldStudioNote = app.vault.getAbstractFileByPath(studioNotePath);
					if (oldStudioNote) await app.vault.delete(oldStudioNote, true);

					const audioFolder = app.vault.getAbstractFileByPath('__lumina_e2e_voice_audio__');
					const audioCountBefore = Array.isArray(audioFolder?.children) ? audioFolder.children.length : 0;

					try {
						const cta = await waitFor(() => document.querySelector('.lumina-voice-studio .lumina-vs-record-cta'), 4000);
						cta?.click();
						const recControls = await waitFor(() => document.querySelector('.lumina-voice-studio .lumina-vs-recorder__controls'), 4000);
						const pillHiddenInStudio = Boolean(recControls) && !document.querySelector('.lumina-voice-pill-wrap');

						// 스튜디오 라이브 메모 입력
						const memoEl = document.querySelector('#lumina-vs-memo-input');
						if (memoEl) {
							const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value').set;
							setter.call(memoEl, 'Studio live memo keyword');
							memoEl.dispatchEvent(new Event('input', { bubbles: true }));
						}

						// 녹음 중 스튜디오 탭 닫기 -> 플로팅 필 자동 핸드오프
						app.workspace.getLeavesOfType('lumina-voice-studio').forEach((l) => l.detach());
						const pillHandoffOk = Boolean(await waitFor(() => document.querySelector('.lumina-voice-pill-wrap button[data-voice-action="open-studio"]'), 4000));

						// 플로팅 필에서 스튜디오 다시 열기 -> 스튜디오 복귀 & 필 숨김
						document.querySelector('.lumina-voice-pill-wrap button[data-voice-action="open-studio"]')?.click();
						const studioReopenedOk = Boolean(await waitFor(
							() => document.querySelector('.lumina-voice-studio .lumina-vs-recorder__controls') && !document.querySelector('.lumina-voice-pill-wrap'),
							4000,
						));

						// MediaRecorder 청크 수집 대기 후 스튜디오에서 Stop & Process 클릭
						const cDead = Date.now() + 3500;
						await new Promise((r) => setTimeout(r, 2200));
						while (Date.now() < cDead) {
							if ((lumina?.voiceNoteManager?.recorder?.recordedChunks?.length || 0) > 0) break;
							await new Promise((r) => setTimeout(r, 100));
						}
						document.querySelector('.lumina-voice-studio .lumina-vs-recorder__controls button.is-primary')?.click();

						const draftMounted = Boolean(await waitFor(
							() => document.querySelector('.lumina-voice-studio .lumina-vs-ws-badge') && document.querySelector('.lumina-voice-studio .lumina-vs-action-bar'),
							15000,
						));

						// 미저장 초안 격리 확인: Save 전에는 볼트에 오디오·노트가 기록되지 않아야 함
						const audioFolderMid = app.vault.getAbstractFileByPath('__lumina_e2e_voice_audio__');
						const audioCountMid = Array.isArray(audioFolderMid?.children) ? audioFolderMid.children.length : 0;
						const draftIsolatedBeforeSave = draftMounted && audioCountMid === audioCountBefore && !app.vault.getAbstractFileByPath(studioNotePath);

						return {
							pillHiddenInStudio,
							pillHandoffOk,
							studioReopenedOk,
							draftMounted,
							draftIsolatedBeforeSave,
							audioCountBefore,
						};
					} finally {
						try { osc.stop(); } catch {}
						try { await audioCtx.close(); } catch {}
						if (origMediaDevices && origGetUserMedia) origMediaDevices.getUserMedia = origGetUserMedia;
					}
				})()`);

				const studioSttBeforeReprocess = mockServer.getSttRequests().length;
				const studioFlowB = await client.evaluate(`(async () => {
					const lumina = app.plugins.plugins['lumina'];
					const studioNotePath = '__lumina_e2e_voice_studio_note__.md';
					const waitFor = async (fn, ms = 10000) => {
						const d = Date.now() + ms;
						while (Date.now() < d) {
							const v = fn();
							if (v) return v;
							await new Promise((r) => setTimeout(r, 100));
						}
						return null;
					};
					try {
						// 1) 초안 상태에서 Meeting 템플릿 재정리 (STT 재호출 없이 미리보기만 갱신)
						const sel = document.querySelector('.lumina-voice-studio .lumina-vs-act-select');
						if (sel) {
							const sSet = Object.getOwnPropertyDescriptor(window.HTMLSelectElement.prototype, 'value').set;
							sSet.call(sel, 'meeting');
							sel.dispatchEvent(new Event('change', { bubbles: true }));
						}
						const draftReprocessedOk = Boolean(await waitFor(() => {
							const preview = document.querySelector('.lumina-voice-studio .lumina-vs-preview-scroll');
							return preview && (preview.textContent || '').includes('Meeting Minutes') && document.querySelector('.lumina-voice-studio .lumina-vs-act-btn.is-primary');
						}, 8000));

						// 2) 커스텀 제목 입력 후 Save 클릭 -> 볼트 노트 및 오디오 저장 확인
						const titleInput = document.querySelector('#lumina-vs-title');
						if (titleInput) {
							const iSet = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
							iSet.call(titleInput, '__lumina_e2e_voice_studio_note__');
							titleInput.dispatchEvent(new Event('input', { bubbles: true }));
						}
						document.querySelector('.lumina-voice-studio .lumina-vs-act-btn.is-primary')?.click();
						const savedNoteFile = await waitFor(() => app.vault.getAbstractFileByPath(studioNotePath), 8000);
						const savedText = savedNoteFile ? await app.vault.read(savedNoteFile) : '';
						const savedReturnedIdle = Boolean(await waitFor(() => document.querySelector('.lumina-voice-studio .lumina-vs-record-cta'), 4000));
						const draftSavedOk = Boolean(savedNoteFile) && savedText.includes('## Meeting Minutes') && savedText.includes('![[__lumina_e2e_voice_audio__/') && savedReturnedIdle;

						// 3) 볼트 오디오 file-menu 실제 클릭 -> 스튜디오 초안 오픈 -> 2단계 삭제(discardStudioDraft) 검증
						const sr = 8000;
						const samples = sr * 2;
						const buf = new ArrayBuffer(44 + samples);
						const dv = new DataView(buf);
						const w = (o, s) => { for (let i = 0; i < s.length; i++) dv.setUint8(o + i, s.charCodeAt(i)); };
						w(0, 'RIFF'); dv.setUint32(4, 36 + samples, true); w(8, 'WAVE');
						w(12, 'fmt '); dv.setUint32(16, 16, true); dv.setUint16(20, 1, true); dv.setUint16(22, 1, true);
						dv.setUint32(24, sr, true); dv.setUint32(28, sr, true); dv.setUint16(32, 1, true); dv.setUint16(34, 8, true);
						w(36, 'data'); dv.setUint32(40, samples, true);

						const folder = '__lumina_e2e_voice_audio__';
						if (!app.vault.getAbstractFileByPath(folder)) await app.vault.createFolder(folder);
						const studioWavPath = folder + '/e2e_studio_discard.wav';
						const existingWav = app.vault.getAbstractFileByPath(studioWavPath);
						if (existingWav) await app.vault.delete(existingWav, true);
						const studioWav = await app.vault.createBinary(studioWavPath, buf);

						app.workspace.getLeavesOfType('lumina-voice-studio').forEach((l) => l.detach());
						let capturedVoiceMenuClick = null;
						app.workspace.trigger('file-menu', {
							addItem(cb) {
								const it = {
									title: '',
									icon: '',
									setTitle(t) { this.title = t; return this; },
									setIcon(ic) { this.icon = ic; return this; },
									setSection() { return this; },
									onClick(fn) { if (this.icon === 'lumina-voice-note' || this.title.includes('Lumina')) capturedVoiceMenuClick = fn; return this; },
								};
								cb(it);
								return this;
							},
							addSeparator() { return this; },
						}, studioWav);

						const mdCountBeforeDiscard = app.vault.getMarkdownFiles().length;
						let fileMenuStudioDraftOk = false;
						let twoStepDiscardOk = false;
						if (typeof capturedVoiceMenuClick === 'function') {
							capturedVoiceMenuClick();
							fileMenuStudioDraftOk = Boolean(await waitFor(
								() => document.querySelector('.lumina-voice-studio .lumina-vs-ws-badge') && document.querySelector('.lumina-voice-studio .lumina-vs-act-btn.is-danger'),
								12000,
							));
							if (fileMenuStudioDraftOk) {
								const delBtn = document.querySelector('.lumina-voice-studio .lumina-vs-act-btn.is-danger');
								delBtn?.click();
								await new Promise((r) => setTimeout(r, 120));
								const confirmingOk = Boolean(delBtn?.classList.contains('is-confirming'));
								delBtn?.click();
								const backToIdle = Boolean(await waitFor(() => document.querySelector('.lumina-voice-studio .lumina-vs-record-cta'), 4000));
								twoStepDiscardOk = confirmingOk && backToIdle && app.vault.getMarkdownFiles().length === mdCountBeforeDiscard;
							}
						}

						return {
							draftReprocessedOk,
							draftSavedOk,
							fileMenuStudioDraftOk,
							twoStepDiscardOk,
						};
					} finally {
						try { lumina?.voiceNoteManager?.cancelRecording?.(); } catch {}
						app.workspace.getLeavesOfType('lumina-voice-studio').forEach((l) => l.detach());
						app.workspace.getLeavesOfType('lumina-chat').forEach((l) => l.detach());
						const sn = app.vault.getAbstractFileByPath(studioNotePath);
						if (sn) {
							try { await app.vault.delete(sn, true); } catch {}
						}
					}
				})()`);

				const studioSttReqs = mockServer.getSttRequests();
				const studioChatReqs = mockServer.getChatRequests();
				const studioMemoSent = studioChatReqs.some((r) =>
					r.messages.some((m) => String(m.content || '').includes('Studio live memo keyword')),
				);
				// 1회 녹음 + 1회 file-menu 변환 = 총 2회 STT (Meeting 재정리는 오디오 재전송 없음)
				const studioSttCountOk = studioSttBeforeReprocess === 1 && studioSttReqs.length === 2;

				reporter.record(
					'Voice Studio Tab: ToolsMenu & /voice Entry, Pill Handoff, Draft Isolation, Reprocess, Save & 2-Step Discard',
					studioEntryRes.toolsMenuOpenOk &&
						studioEntryRes.slashOpenOk &&
						studioFlowA.pillHiddenInStudio &&
						studioFlowA.pillHandoffOk &&
						studioFlowA.studioReopenedOk &&
						studioFlowA.draftMounted &&
						studioFlowA.draftIsolatedBeforeSave &&
						studioFlowB.draftReprocessedOk &&
						studioFlowB.draftSavedOk &&
						studioFlowB.fileMenuStudioDraftOk &&
						studioFlowB.twoStepDiscardOk &&
						studioMemoSent &&
						studioSttCountOk,
					`Entry=${studioEntryRes.toolsMenuOpenOk}/${studioEntryRes.slashOpenOk}, Handoff=${studioFlowA.pillHiddenInStudio}->${studioFlowA.pillHandoffOk}->${studioFlowA.studioReopenedOk}, DraftIsolated=${studioFlowA.draftIsolatedBeforeSave}, Reprocess=${studioFlowB.draftReprocessedOk}, Save=${studioFlowB.draftSavedOk}, FileMenuDraft=${studioFlowB.fileMenuStudioDraftOk}, Discard2Step=${studioFlowB.twoStepDiscardOk}, Memo=${studioMemoSent}, Stt=${studioSttBeforeReprocess}->${studioSttReqs.length}`,
					Date.now() - tStudio,
				);

				// 3. 빈 워크스페이스 새 노트 자동 생성 + file-menu 오디오 파일 변환 + 실제 Reading 모드 타임스탬프 싱크 재생
				const tVaultAudio = Date.now();
				mockServer.clearRequests();
				const vaultAudioRes = await client.evaluate(`(async () => {
					const lumina = app.plugins.plugins['lumina'];
					// 합성 3초 WAV 생성
					const sr = 8000;
					const samples = sr * 3;
					const buf = new ArrayBuffer(44 + samples);
					const dv = new DataView(buf);
					const w = (o, s) => { for (let i = 0; i < s.length; i++) dv.setUint8(o + i, s.charCodeAt(i)); };
					w(0, 'RIFF'); dv.setUint32(4, 36 + samples, true); w(8, 'WAVE');
					w(12, 'fmt '); dv.setUint32(16, 16, true); dv.setUint16(20, 1, true); dv.setUint16(22, 1, true);
					dv.setUint32(24, sr, true); dv.setUint32(28, sr, true); dv.setUint16(32, 1, true); dv.setUint16(34, 8, true);
					w(36, 'data'); dv.setUint32(40, samples, true);

					const folder = '__lumina_e2e_voice_audio__';
					if (!app.vault.getAbstractFileByPath(folder)) await app.vault.createFolder(folder);
					const wavFile = await app.vault.createBinary(folder + '/e2e_sample.wav', buf);

					// file-menu에 Voice 변환 메뉴 노출 확인
					const menuTitles = [];
					app.workspace.trigger('file-menu', {
						addItem(cb) {
							const it = { title: '', setTitle(t){ this.title = t; return this; }, setIcon(){ return this; }, setSection(){ return this; }, onClick(){ return this; } };
							cb(it); menuTitles.push(it.title); return this;
						},
						addSeparator() { return this; },
					}, wavFile);
					const hasAudioFileMenu = menuTitles.some((t) => t.includes('Lumina'));

					// 모든 마크다운 탭 닫고 transcribeVaultFile 호출 -> 새 노트 자동 생성 확인 (기존 Voice Note 보호를 위한 차집합 스냅샷)
					const beforeVoiceNotes = new Set(
						app.vault.getMarkdownFiles()
							.filter((f) => f.name.startsWith('Voice Note '))
							.map((f) => f.path),
					);
					app.workspace.getLeavesOfType('markdown').forEach((l) => l.detach());
					await new Promise((r) => setTimeout(r, 150));
					await lumina.voiceNoteManager.transcribeVaultFile(wavFile);
					let createdNotePath = null;
					const cDead = Date.now() + 6000;
					while (Date.now() < cDead) {
						const mdLeaf = app.workspace.getLeavesOfType('markdown').find(
							(l) => l.view?.file?.name?.startsWith('Voice Note ') && !beforeVoiceNotes.has(l.view.file.path),
						);
						if (mdLeaf && document.querySelector('.lumina-voice-review-bar')) {
							createdNotePath = mdLeaf.view.file.path;
							break;
						}
						await new Promise((r) => setTimeout(r, 100));
					}

					// 생성된 새 노트 Undo로 정리
					if (document.querySelector('.lumina-voice-rbtn--danger')) {
						document.querySelector('.lumina-voice-rbtn--danger')?.click();
						await new Promise((r) => setTimeout(r, 300));
					}

					// 실제 마크다운 Reading 모드에서 Obsidian 렌더링 오디오 + #lumina-ts=2 링크 시킹 검증
					const tsNote = await app.vault.create(
						'__lumina_e2e_voice_reading__.md',
						'![[' + folder + '/e2e_sample.wav]]\\n\\n> [!note]- Raw\\n> - **[00:02](#lumina-ts=2)** jump test\\n',
					);
					const rLeaf = app.workspace.getLeaf(false);
					await rLeaf.setViewState({ type: 'markdown', state: { file: tsNote.path, mode: 'preview' }, active: true });
					let audioEl = null;
					let tsLinkEl = null;
					const rdDead = Date.now() + 4000;
					while (Date.now() < rdDead) {
						const vc = rLeaf.view?.containerEl?.querySelector('.view-content');
						audioEl = vc?.querySelector('audio');
						tsLinkEl = vc?.querySelector('a[href="#lumina-ts=2"]');
						if (audioEl && tsLinkEl && audioEl.readyState >= 1) break;
						await new Promise((r) => setTimeout(r, 100));
					}
					let realTimestampSeekOk = false;
					if (audioEl && tsLinkEl) {
						let playAttempted = false;
						const origPlay = audioEl.play?.bind(audioEl);
						audioEl.play = () => {
							playAttempted = true;
							return origPlay ? origPlay().catch(() => {}) : Promise.resolve();
						};
						tsLinkEl.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
						await new Promise((r) => setTimeout(r, 120));
						realTimestampSeekOk = playAttempted && Math.round(audioEl.currentTime) === 2;
						try { audioEl.pause?.(); } catch {}
					}
					rLeaf.detach();
					await app.vault.delete(tsNote, true);

					return {
						hasAudioFileMenu,
						createdNewNoteOk: Boolean(createdNotePath),
						realTimestampSeekOk,
					};
				})()`);

				reporter.record(
					'Voice-to-Note New Note on Empty Workspace, File-Menu & Real Markdown Timestamp Seek',
					vaultAudioRes.hasAudioFileMenu && vaultAudioRes.createdNewNoteOk && vaultAudioRes.realTimestampSeekOk,
					`AudioFileMenu=${vaultAudioRes.hasAudioFileMenu}, NewNoteCreated=${vaultAudioRes.createdNewNoteOk}, RealReadingSeek2s=${vaultAudioRes.realTimestampSeekOk}`,
					Date.now() - tVaultAudio,
				);

				// 4. 크래시 복구 배너(IndexedDB), 마이크 권한 거부 에러 배너 & PendingVoiceScanner -> process-pending-voice-notes 제자리 교체
				const tResilience = Date.now();
				const resCheck = await client.evaluate(`(async () => {
					const lumina = app.plugins.plugins['lumina'];

					// 4-A. IndexedDB 백업 시드 -> 복구 배너 노출 -> 폐기
					await new Promise((resolve) => {
						const req = indexedDB.open('lumina-voice-recovery-v1', 1);
						req.onupgradeneeded = () => {
							if (!req.result.objectStoreNames.contains('sessions')) {
								req.result.createObjectStore('sessions', { keyPath: 'id' });
							}
						};
						req.onsuccess = () => {
							const db = req.result;
							const tx = db.transaction('sessions', 'readwrite');
							tx.objectStore('sessions').put({
								id: 'active',
								chunkBuffers: [new Uint8Array([1, 2, 3, 4]).buffer],
								mimeType: 'audio/wav',
								elapsedSec: 5,
								targetFilePath: null,
								templateId: 'clean',
								updatedAt: Date.now(),
							});
							tx.oncomplete = () => { db.close(); resolve(); };
						};
					});
					// init() 재호출 없이 새 매니저 리로드로 복구 배너 감지 검증
					await app.plugins.disablePlugin('lumina');
					await app.plugins.enablePlugin('lumina');
					await new Promise((r) => setTimeout(r, 600));
					const lumina2 = app.plugins.plugins['lumina'];
					const recoveryBannerShown = !!document.querySelector('.lumina-voice-pill--recovery');
					const recBtns = document.querySelectorAll('.lumina-voice-pill--recovery .lumina-voice-btn');
					recBtns[recBtns.length - 1]?.click(); // Discard
					let recoveryDismissed = false;
					const discDead = Date.now() + 2500;
					while (Date.now() < discDead) {
						if (!document.querySelector('.lumina-voice-pill--recovery')) {
							recoveryDismissed = true;
							break;
						}
						await new Promise((r) => setTimeout(r, 80));
					}

					// 4-B. 마이크 권한 거부 시 에러 배너 노출 & 닫기
					const origGUM = navigator.mediaDevices?.getUserMedia?.bind(navigator.mediaDevices);
					let errorBannerShown = false;
					let errorDismissed = false;
					try {
						if (navigator.mediaDevices) {
							navigator.mediaDevices.getUserMedia = async () => {
								const err = new Error('Permission denied');
								err.name = 'NotAllowedError';
								throw err;
							};
						}
						await lumina2.voiceNoteManager.startRecording();
						await new Promise((r) => setTimeout(r, 150));
						errorBannerShown = !!document.querySelector('.lumina-voice-pill--error');
						document.querySelector('.lumina-voice-pill--error button')?.click();
						await new Promise((r) => setTimeout(r, 150));
						errorDismissed = !document.querySelector('.lumina-voice-pill--error');
					} finally {
						if (navigator.mediaDevices && origGUM) navigator.mediaDevices.getUserMedia = origGUM;
					}

					// 4-C. PendingVoiceScanner & lumina:process-pending-voice-notes 제자리 교체
					const folder = '__lumina_e2e_voice_audio__';
					const audioPath = folder + '/e2e_sample.wav';
					const markerBlock = [
						'<!-- lumina-voice:pending id="e2e_p1" audio="' + audioPath + '" template="clean" -->',
						'![[' + audioPath + ']]',
						'> [!info] Pending desktop transcription',
						'<!-- /lumina-voice:pending -->',
					].join('\\n');
					const defNote = await app.vault.create(
						'__lumina_e2e_voice_deferred__.md',
						'# Deferred Voice Note\\n\\n' + markerBlock + '\\n\\nTrailing paragraph.',
					);

					// audio mtime이 3초(settleDelayMs) 이상 경과되도록 대기
					const wavObj = app.vault.getAbstractFileByPath(audioPath);
					const age = Date.now() - (wavObj?.stat?.mtime || 0);
					if (age < 3200) {
						await new Promise((r) => setTimeout(r, 3200 - age));
					}
					await lumina2.voiceNoteManager.pendingScanner?.refreshNow?.();
					await new Promise((r) => setTimeout(r, 200));
					const pendingBannerShown = !!document.querySelector('.lumina-voice-pill--recovery');

					app.commands.executeCommandById('lumina:process-pending-voice-notes');
					let pendingReplacedOk = false;
					const pDead = Date.now() + 8000;
					while (Date.now() < pDead) {
						const txt = await app.vault.read(defNote);
						if (!txt.includes('lumina-voice:pending') && txt.includes('## Key Points') && txt.includes('Trailing paragraph.')) {
							pendingReplacedOk = true;
							break;
						}
						await new Promise((r) => setTimeout(r, 120));
					}
					lumina2.voiceNoteManager?.applyReview?.();

					return {
						recoveryBannerShown,
						recoveryDismissed,
						errorBannerShown,
						errorDismissed,
						pendingBannerShown,
						pendingReplacedOk,
					};
				})()`);

				reporter.record(
					'Voice-to-Note Recovery Banner, Mic Denial Error Banner & Deferred Pending Scanner Replacement',
					resCheck.recoveryBannerShown &&
						resCheck.recoveryDismissed &&
						resCheck.errorBannerShown &&
						resCheck.errorDismissed &&
						resCheck.pendingBannerShown &&
						resCheck.pendingReplacedOk,
					`Recovery=${resCheck.recoveryBannerShown}->${resCheck.recoveryDismissed}, MicError=${resCheck.errorBannerShown}->${resCheck.errorDismissed}, PendingBanner=${resCheck.pendingBannerShown}, Replaced=${resCheck.pendingReplacedOk}`,
					Date.now() - tResilience,
				);

				// 5. 4번째 커맨드 lumina:voice-record-daily-journal 녹음 -> 오늘 데일리노트 저장 검증
				const tDailyJournal = Date.now();
				const djRes = await client.evaluate(`(async () => {
					const lumina = app.plugins.plugins['lumina'];
					const configDir = (app.vault.configDir || '.obsidian').replace(/\\/+$/, '');
					const dailyCfgPath = configDir + '/daily-notes.json';
					const corePluginsPath = configDir + '/core-plugins.json';
					const dailyFolder = '__lumina_e2e_voice_daily__';

					let dailyCfgExisted = false;
					let dailyCfgRaw = null;
					let corePluginsExisted = false;
					let corePluginsRaw = null;
					try {
						dailyCfgExisted = await app.vault.adapter.exists(dailyCfgPath);
						if (dailyCfgExisted) dailyCfgRaw = await app.vault.adapter.read(dailyCfgPath);
					} catch {}
					try {
						corePluginsExisted = await app.vault.adapter.exists(corePluginsPath);
						if (corePluginsExisted) corePluginsRaw = await app.vault.adapter.read(corePluginsPath);
					} catch {}

					const origMediaDevices = navigator.mediaDevices;
					const origGetUserMedia = origMediaDevices?.getUserMedia?.bind(origMediaDevices);
					const AudioCtx = window.AudioContext || window.webkitAudioContext;
					const audioCtx = new AudioCtx();
					let osc = null;
					try {
						let corePlugins = {};
						if (corePluginsExisted && corePluginsRaw) {
							try { corePlugins = JSON.parse(corePluginsRaw); } catch {}
						}
						if (Array.isArray(corePlugins)) {
							if (!corePlugins.includes('daily-notes')) corePlugins.push('daily-notes');
						} else if (corePlugins && typeof corePlugins === 'object') {
							corePlugins['daily-notes'] = true;
						}
						await app.vault.adapter.write(corePluginsPath, JSON.stringify(corePlugins));
						await app.vault.adapter.write(
							dailyCfgPath,
							JSON.stringify({ folder: dailyFolder, format: 'YYYY-MM-DD' }),
						);
						if (!app.vault.getAbstractFileByPath(dailyFolder)) {
							await app.vault.createFolder(dailyFolder);
						}

						await audioCtx.resume().catch(() => {});
						const dest = audioCtx.createMediaStreamDestination();
						osc = audioCtx.createOscillator();
						osc.connect(dest);
						osc.start();
						if (!navigator.mediaDevices) {
							Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { getUserMedia: async () => dest.stream } });
						} else {
							navigator.mediaDevices.getUserMedia = async () => dest.stream;
						}

						// 이전 테스트가 남긴 review bar/overlay 정리
						document.querySelectorAll('.lumina-voice-review-bar .lumina-voice-rbtn--danger').forEach((b) => b.click());
						try { lumina?.voiceNoteManager?.dismissReview?.(); } catch {}
						await new Promise((r) => setTimeout(r, 150));

						app.commands.executeCommandById('lumina:voice-record-daily-journal');
						const pDead = Date.now() + 4000;
						while (Date.now() < pDead) {
							if (document.querySelector('.lumina-voice-controls .lumina-voice-btn--primary')) break;
							await new Promise((r) => setTimeout(r, 80));
						}

						const selectEl = document.querySelector('.lumina-voice-pill-wrap select.lumina-voice-select');
						const templateSelected = selectEl?.value || '';

						const cDead = Date.now() + 3500;
						await new Promise((r) => setTimeout(r, 2200));
						while (Date.now() < cDead) {
							if ((lumina?.voiceNoteManager?.recorder?.recordedChunks?.length || 0) > 0) break;
							await new Promise((r) => setTimeout(r, 100));
						}

						document.querySelector('.lumina-voice-controls button.lumina-voice-btn--primary')?.click();

						const now = new Date();
						const today = now.getFullYear() + '-' + String(now.getMonth() + 1).padStart(2, '0') + '-' + String(now.getDate()).padStart(2, '0');
						const todayPath = dailyFolder + '/' + today + '.md';
						let noteContent = '';
						const wDead = Date.now() + 10000;
						while (Date.now() < wDead) {
							const f = app.vault.getAbstractFileByPath(todayPath);
							if (f) {
								noteContent = await app.vault.read(f);
								if (noteContent.includes('Hello from E2E voice recording') || noteContent.includes('VoiceTargetLink')) break;
							}
							await new Promise((r) => setTimeout(r, 150));
						}

						const appendedOk = noteContent.includes('Hello from E2E voice recording') || noteContent.includes('VoiceTargetLink');
						const dailyFiles = app.vault.getMarkdownFiles().filter((f) => f.path.includes(today)).map((f) => f.path);
						const reviewShown = Boolean(document.querySelector('.lumina-voice-review-bar'));
						const notices = Array.from(document.querySelectorAll('.notice')).map((n) => n.textContent?.trim()).filter(Boolean).slice(0, 3);
						return {
							success: templateSelected === 'daily-journal' && appendedOk,
							templateSelected,
							appendedOk,
							todayPath,
							noteLen: noteContent.length,
							...(appendedOk ? {} : { dailyFiles, reviewShown, notices, snippet: noteContent.slice(0, 120) }),
						};
					} finally {
						try { lumina?.voiceNoteManager?.cancelRecording?.(); } catch {}
						try { osc?.stop(); } catch {}
						try { await audioCtx.close(); } catch {}
						if (origMediaDevices && origGetUserMedia) {
							navigator.mediaDevices.getUserMedia = origGetUserMedia;
						}
						const df = app.vault.getAbstractFileByPath(dailyFolder);
						if (df) {
							try { await app.vault.delete(df, true); } catch {}
						}
						try {
							if (dailyCfgExisted && typeof dailyCfgRaw === 'string') {
								await app.vault.adapter.write(dailyCfgPath, dailyCfgRaw);
							} else if (await app.vault.adapter.exists(dailyCfgPath)) {
								await app.vault.adapter.remove(dailyCfgPath);
							}
						} catch {}
						try {
							if (corePluginsExisted && typeof corePluginsRaw === 'string') {
								await app.vault.adapter.write(corePluginsPath, corePluginsRaw);
							} else if (await app.vault.adapter.exists(corePluginsPath)) {
								await app.vault.adapter.remove(corePluginsPath);
							}
						} catch {}
					}
				})()`);

				reporter.record(
					'Voice-to-Note Daily Journal Command: Record & Append to Today Daily Note',
					Boolean(djRes?.success),
					JSON.stringify(djRes),
					Date.now() - tDailyJournal,
				);

				// 6. Voice-to-Note Pro MCP 2종 검증
				await runVoiceProMcpTests(client, reporter);
			} catch (err) {
				reporter.record('Voice-to-Note (Pro)', false, err.message, 0);
			} finally {
				await cleanupProArtifacts(client);
			}
		},
		{
			voiceNote: {
				sttMode: 'provider',
				sttProviderId: 'e2e-mock-prov',
				llmProviderId: 'e2e-mock-prov',
				llmModelId: 'mock-model-a',
				recordMode: 'post-process',
				audioStorageMode: 'vault',
				audioFolder: '__lumina_e2e_voice_audio__',
				defaultTemplate: 'clean',
				customTemplatePath: '__lumina_e2e_voice_custom_tpl__.md',
				includeRawTranscript: true,
				autoWikiLink: true,
				customVocabulary: ['LuminaCustomTerm'],
				showRibbonIcon: true,
				mobileCaptureMode: 'auto',
			},
		},
	);
}

/**
 * SUITE 15: Vault Health (Pro Active) 전체 5개 진단·치유 탭 및 디스크 캐시 복원 E2E 스위트.
 * - Overview (점수·5대 지표 카드·재스캔·디스크 캐시 복원)
 * - Duplicates (시맨틱 중복 탐지·방향 전환·AI 병합·백링크 리다이렉트·히스토리 롤백)
 * - Broken Links (깨진 링크 진단·Pro 매칭 Diff 미리보기·일괄 수정)
 * - Tag Hygiene (태그 파편화 Diff·정규화 적용·필수 프론트매터 키 추가 및 누락 진단)
 * - Stale Tasks (45일 방치 태스크 지연 로드·주간 정원사 AI 리포트 생성 및 저장)
 */
export async function runVaultHealthProSuite(client, input, reporter, mockServer) {
	reporter.startSuite('Vault Health (Pro)');

	await withMockProvider(
		client,
		mockServer,
		async () => {
			try {
				await cleanupProArtifacts(client);

				// 1. 테스트 픽스처 생성 + RAG 임베딩 벡터 주입 + 45일 전 mtime 부여
				await client.evaluate(`(async () => {
					const lumina = app.plugins.plugins['lumina'];
					const base = '__lumina_e2e_health__';
					const inbox = '__lumina_e2e_health_inbox__';
					for (const p of [base, inbox, '__lumina_e2e_health_archive__', '__lumina_e2e_health_reports__']) {
						const existing = app.vault.getAbstractFileByPath(p);
						if (existing) await app.vault.delete(existing, true);
					}
					await app.vault.createFolder(base);
					await app.vault.createFolder(inbox);

					// 중복 쌍(>100B) + DupBeta를 가리키는 백링크 노트
					const alphaText = '# DupAlpha\\n\\nThis note discusses distributed vector retrieval architecture, semantic caching, and Obsidian plugin lifecycle management in detail.';
					const betaText = '# DupBeta\\n\\nThis note covers distributed vector retrieval architecture and semantic caching in Obsidian plugins.';
					await app.vault.create(base + '/DupAlpha.md', alphaText);
					await app.vault.create(base + '/DupBeta.md', betaText);
					await app.vault.create(base + '/DupReferrer.md', '# Referrer\\nSee [[DupBeta]] for context.');

					// 깨진 링크 및 로컬 후보 노트
					await app.vault.create(base + '/BrokenSource.md', '# Broken Source\\nLinks to [[E2E_Ghost_Target]] here.');
					await app.vault.create(base + '/E2E_Ghost_Target_Real.md', '# Real Target\\nCanonical destination for E2E ghost target.');

					// 파편화 태그 노트 2건 + 프론트매터 누락 노트
					await app.vault.create(base + '/TagNoteA.md', '---\\ntags:\\n  - E2EHealthTag\\n---\\nBody #E2EHealthTag');
					await app.vault.create(base + '/TagNoteB.md', '---\\ntags:\\n  - e2ehealthtag\\n---\\nBody #e2ehealthtag');
					await app.vault.create(base + '/NoFmNote.md', '# No Frontmatter\\nPlain markdown body without frontmatter.');

					// 방치 태스크 및 장기 체류 인박스 노트 (45일 전 mtime)
					const staleContent = '# Stale Task Note\\n- [ ] E2E old unfinished task';
					const inboxContent = '# Old Inbox Note\\n- [ ] Triage me';
					await app.vault.create(base + '/StaleTaskNote.md', staleContent);
					await app.vault.create(inbox + '/OldInboxNote.md', inboxContent);
					const oldMtime = Date.now() - 45 * 86400 * 1000;
					await app.vault.adapter.write(base + '/StaleTaskNote.md', staleContent, { mtime: oldMtime });
					await app.vault.adapter.write(inbox + '/OldInboxNote.md', inboxContent, { mtime: oldMtime });

					const mtimeDead = Date.now() + 2500;
					while (Date.now() < mtimeDead) {
						const sf = app.vault.getAbstractFileByPath(base + '/StaleTaskNote.md');
						const ib = app.vault.getAbstractFileByPath(inbox + '/OldInboxNote.md');
						if (sf?.stat?.mtime && sf.stat.mtime <= oldMtime + 10000 && ib?.stat?.mtime && ib.stat.mtime <= oldMtime + 10000) {
							break;
						}
						await new Promise((r) => setTimeout(r, 100));
					}
					await new Promise((r) => setTimeout(r, 400));

					const hadIndexer = Boolean(lumina.indexer);
					const origIndexer = lumina.indexer;
					const ownDesc = hadIndexer
						? Object.getOwnPropertyDescriptor(lumina.indexer, 'indexedChildChunks')
						: undefined;
					window.__luminaHealthE2EBackup = { hadIndexer, origIndexer, ownDesc };
					if (!lumina.indexer) {
						lumina.indexer = { indexedChildChunks: [], oramaDb: null };
					}
					Object.defineProperty(lumina.indexer, 'indexedChildChunks', {
						value: [
							{ path: base + '/DupAlpha.md', embedding: [1, 0, 0, 0] },
							{ path: base + '/DupBeta.md', embedding: [0.99, 0.141067, 0, 0] },
						],
						configurable: true,
						writable: true,
					});

					return { hadIndexer, hasOwnDesc: Boolean(ownDesc) };
				})()`);

				// Overview & 디스크 캐시 복원 검증
				const tOverview = Date.now();
				const overviewRes = await client.evaluate(`(async () => {
					app.workspace.getLeavesOfType('lumina-vault-health').forEach((l) => l.detach());
					app.commands.executeCommandById('lumina:open-vault-health');
					const oDead = Date.now() + 4000;
					while (Date.now() < oDead) {
						if (document.querySelector('div.lumina-vault-health')) break;
						await new Promise((r) => setTimeout(r, 100));
					}
					const health = document.querySelector('div.lumina-vault-health');
					if (!health) return { success: false, reason: 'VaultHealth view not mounted' };

					// 이전 스위트가 orphans 등 다른 탭을 열어두었을 수 있으므로 overview 탭 명시 전환
					health.querySelector('[data-tab="overview"]')?.click();
					const ovDead = Date.now() + 2500;
					while (Date.now() < ovDead) {
						if (health.querySelector('.lumina-health-overview')) break;
						await new Promise((r) => setTimeout(r, 80));
					}

					const rescanBtn = health.querySelector('.lumina-health-rescan-btn');
					rescanBtn?.click();
					// Svelte가 isScanning=true로 disabled 상태를 반영할 때까지 짧게 대기 후 완료 폴링
					await new Promise((r) => setTimeout(r, 80));
					const sDead = Date.now() + 10000;
					while (Date.now() < sDead) {
						const btn = health.querySelector('.lumina-health-rescan-btn');
						const scoreTxt = health.querySelector('.lumina-health-score-ring__num')?.textContent?.trim();
						const dupPillTxt = health.querySelector('[data-category="duplicates"] .lumina-health-pill')?.textContent?.trim();
						if (btn && !btn.disabled && scoreTxt && scoreTxt !== '–' && dupPillTxt && dupPillTxt !== 'RAG' && dupPillTxt !== '–') {
							break;
						}
						await new Promise((r) => setTimeout(r, 100));
					}
					await new Promise((r) => setTimeout(r, 200));

					const scoreNum = Number(health.querySelector('.lumina-health-score-ring__num')?.textContent?.trim() || 'NaN');
					const dupPillAfterScan = health.querySelector('[data-category="duplicates"] .lumina-health-pill')?.textContent?.trim() || '';
					const cardCount = health.querySelectorAll('.lumina-health-card').length;

					// 리프 닫고 재오픈 시 디스크 캐시 즉시 복원 확인
					app.workspace.getLeavesOfType('lumina-vault-health').forEach((l) => l.detach());
					await new Promise((r) => setTimeout(r, 150));
					app.commands.executeCommandById('lumina:open-vault-health');
					const rDead = Date.now() + 4000;
					let restoredScore = NaN;
					let restoredDupPill = '';
					while (Date.now() < rDead) {
						const h2 = document.querySelector('div.lumina-vault-health');
						if (h2 && !h2.querySelector('.lumina-health-overview')) {
							h2.querySelector('[data-tab="overview"]')?.click();
						}
						const txt = h2?.querySelector('.lumina-health-score-ring__num')?.textContent?.trim();
						const dp = h2?.querySelector('[data-category="duplicates"] .lumina-health-pill')?.textContent?.trim() || '';
						if (txt && txt !== '–' && !Number.isNaN(Number(txt)) && dp && dp !== 'RAG' && dp !== '–') {
							restoredScore = Number(txt);
							restoredDupPill = dp;
							break;
						}
						await new Promise((r) => setTimeout(r, 80));
					}

					return {
						success:
							Number.isFinite(scoreNum) &&
							scoreNum >= 0 &&
							scoreNum <= 100 &&
							cardCount === 5 &&
							restoredScore === scoreNum &&
							Number(dupPillAfterScan) >= 1 &&
							restoredDupPill === dupPillAfterScan,
						scoreNum,
						cardCount,
						restoredScore,
						dupPillAfterScan,
						restoredDupPill,
					};
				})()`);

				reporter.record(
					'Vault Health Overview: Rescan, Score, 5 Metric Cards & Disk Cache Restore',
					Boolean(overviewRes.success),
					overviewRes.reason || `Score=${overviewRes.scoreNum}, Cards=${overviewRes.cardCount}, DupPill=${overviewRes.dupPillAfterScan}->${overviewRes.restoredDupPill}, Restored=${overviewRes.restoredScore}`,
					Date.now() - tOverview,
				);

				// 2. Duplicates: 중복 감지 -> 방향 전환 -> AI 초안 -> 병합/백링크 리다이렉트 -> 히스토리 롤백
				const tDup = Date.now();
				const dupRes = await client.evaluate(`(async () => {
					const health = document.querySelector('div.lumina-vault-health');
					if (!health) return { success: false, reason: 'Health view missing' };
					const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;

					health.querySelector('[data-tab="duplicates"]')?.click();
					let targetItem = null;
					const dDead = Date.now() + 3000;
					while (Date.now() < dDead) {
						const pairItems = Array.from(health.querySelectorAll('.lumina-health-item'));
						targetItem = pairItems.find((el) => (el.textContent || '').includes('DupAlpha') && (el.textContent || '').includes('DupBeta')) || null;
						if (targetItem) break;
						await new Promise((r) => setTimeout(r, 100));
					}
					if (!targetItem) return { success: false, reason: 'DupAlpha/DupBeta pair not detected' };

					targetItem.querySelector('.lumina-health-btn.is-pro-action')?.click();
					await new Promise((r) => setTimeout(r, 150));

					const rolesBefore = Array.from(targetItem.querySelectorAll('[data-merge-role]')).map((el) => el.getAttribute('data-merge-role'));
					const swapBtn = targetItem.querySelector('.lumina-health-keep-row button.lumina-health-btn');
					swapBtn?.click();
					await new Promise((r) => setTimeout(r, 100));
					const rolesSwapped = Array.from(targetItem.querySelectorAll('[data-merge-role]')).map((el) => el.getAttribute('data-merge-role'));
					// DupAlpha=keep, DupBeta=absorb가 되도록 최종 방향 보장 (DupReferrer [[DupBeta]] -> [[DupAlpha]] 검증용)
					if (rolesSwapped[0] !== 'keep') {
						swapBtn?.click();
						await new Promise((r) => setTimeout(r, 100));
					}
					const rolesFinal = Array.from(targetItem.querySelectorAll('[data-merge-role]')).map((el) => el.getAttribute('data-merge-role'));

					// 보관 폴더 설정 후 AI 초안 생성 (상단 공통 바의 아카이브 폴더 입력칸 사용)
					const archiveIn = health.querySelector('.lumina-health-dup-bar .lumina-folder-select__input')
						|| targetItem.querySelector('.lumina-health-merge-box .lumina-folder-select__input');
					if (archiveIn) {
						setter.call(archiveIn, '__lumina_e2e_health_archive__');
						archiveIn.dispatchEvent(new Event('input', { bubbles: true }));
					}
					await new Promise((r) => setTimeout(r, 100));

					targetItem.querySelector('.lumina-health-merge-controls button.mod-cta')?.click();
					const pDead = Date.now() + 6000;
					while (Date.now() < pDead) {
						if (targetItem.querySelector('.lumina-health-merge-preview')) break;
						await new Promise((r) => setTimeout(r, 100));
					}
					const hasPreview = !!targetItem.querySelector('.lumina-health-merge-preview');

					// 병합 적용
					targetItem.querySelector('.lumina-health-merge-footer button.mod-cta')?.click();
					let mergeAppliedOk = false;
					const mDead = Date.now() + 5000;
					while (Date.now() < mDead) {
						const archived = app.vault.getAbstractFileByPath('__lumina_e2e_health_archive__/DupBeta.md');
						const refFile = app.vault.getAbstractFileByPath('__lumina_e2e_health__/DupReferrer.md');
						const refTxt = refFile ? await app.vault.read(refFile) : '';
						if (archived && refTxt.includes('[[DupAlpha]]')) {
							mergeAppliedOk = true;
							break;
						}
						await new Promise((r) => setTimeout(r, 120));
					}
					await new Promise((r) => setTimeout(r, 400));

					// 히스토리 탭에서 롤백 검증
					health.querySelector('[data-tab="history"]')?.click();
					await new Promise((r) => setTimeout(r, 200));
					const hCard = health.querySelector('.lumina-batch-history-card');
					hCard?.querySelector('button.lumina-batch-btn')?.click();
					await new Promise((r) => setTimeout(r, 100));
					hCard?.querySelector('.lumina-batch-confirm-inline button.mod-warning')?.click();
					let rolledBackOk = false;
					const rbDead = Date.now() + 5000;
					while (Date.now() < rbDead) {
						const betaBack = app.vault.getAbstractFileByPath('__lumina_e2e_health__/DupBeta.md');
						const refFile = app.vault.getAbstractFileByPath('__lumina_e2e_health__/DupReferrer.md');
						const refTxt = refFile ? await app.vault.read(refFile) : '';
						if (betaBack && refTxt.includes('[[DupBeta]]')) {
							rolledBackOk = true;
							break;
						}
						await new Promise((r) => setTimeout(r, 120));
					}
					await new Promise((r) => setTimeout(r, 400));

					return {
						success:
							rolesBefore.length === 2 &&
							rolesBefore[0] !== rolesSwapped[0] &&
							rolesFinal[0] === 'keep' &&
							hasPreview &&
							mergeAppliedOk &&
							rolledBackOk,
						rolesBefore,
						rolesSwapped,
						hasPreview,
						mergeAppliedOk,
						rolledBackOk,
					};
				})()`);

				reporter.record(
					'Vault Health Duplicates: Detect, Swap Direction, AI Merge, Backlink Redirect & Rollback',
					Boolean(dupRes.success),
					dupRes.reason || `Swap=${JSON.stringify(dupRes.rolesBefore)}->${JSON.stringify(dupRes.rolesSwapped)}, Preview=${dupRes.hasPreview}, Merge=${dupRes.mergeAppliedOk}, Rollback=${dupRes.rolledBackOk}`,
					Date.now() - tDup,
				);

				// 3. Broken Links: 깨진 링크 노출 -> Pro 매칭 -> Diff 미리보기 -> 수정 적용
				const tBroken = Date.now();
				const brokenRes = await client.evaluate(`(async () => {
					const health = document.querySelector('div.lumina-vault-health');
					if (!health) return { success: false, reason: 'Health view missing' };

					// 이전 롤백 재스캔 완료 대기
					const wDead = Date.now() + 6000;
					while (Date.now() < wDead) {
						const btn = health.querySelector('.lumina-health-rescan-btn');
						if (!btn || !btn.disabled) break;
						await new Promise((r) => setTimeout(r, 100));
					}

					health.querySelector('[data-tab="broken-links"]')?.click();
					await new Promise((r) => setTimeout(r, 250));
					const hasBrokenTarget = (health.textContent || '').includes('E2E_Ghost_Target');
					const hasSingleRowBeforeBulk = Boolean(health.querySelector('.lumina-health-single-fix-row'));

					const ragBtn = health.querySelector('.lumina-health-toolbar .lumina-health-rag-btn');
					if (ragBtn) {
						ragBtn.click();
						const rDead = Date.now() + 6000;
						while (Date.now() < rDead) {
							const currentRagBtn = health.querySelector('.lumina-health-toolbar .lumina-health-rag-btn');
							if (!currentRagBtn || !currentRagBtn.disabled) break;
							await new Promise((r) => setTimeout(r, 100));
						}
					}
					const selectAllCb = health.querySelector('.lumina-health-select-all input[type="checkbox"]');
					if (selectAllCb && !selectAllCb.checked) {
						selectAllCb.click();
						await new Promise((r) => setTimeout(r, 80));
					}
					health.querySelector('.lumina-health-review-btn')?.click();
					const fDead = Date.now() + 6000;
					while (Date.now() < fDead) {
						if (health.querySelector('.lumina-health-fix-panel')) break;
						await new Promise((r) => setTimeout(r, 100));
					}
					const hasFixPanel = !!health.querySelector('.lumina-health-fix-panel');
					const singleRowHiddenInBulk = !health.querySelector('.lumina-health-single-fix-row');
					health.querySelector('.lumina-health-fix-panel .lumina-health-pro-btn')?.click();

					let fixedOnDisk = false;
					const aDead = Date.now() + 5000;
					while (Date.now() < aDead) {
						const f = app.vault.getAbstractFileByPath('__lumina_e2e_health__/BrokenSource.md');
						const txt = f ? await app.vault.read(f) : '';
						if (txt.includes('[[E2E_Ghost_Target_Real]]') && !txt.includes('[[E2E_Ghost_Target]]')) {
							fixedOnDisk = true;
							break;
						}
						await new Promise((r) => setTimeout(r, 100));
					}
					await new Promise((r) => setTimeout(r, 400));

					return {
						success: hasBrokenTarget && hasSingleRowBeforeBulk && hasFixPanel && singleRowHiddenInBulk && fixedOnDisk,
						hasBrokenTarget,
						hasSingleRowBeforeBulk,
						hasFixPanel,
						singleRowHiddenInBulk,
						fixedOnDisk,
					};
				})()`);

				reporter.record(
					'Vault Health Broken Links: Scan, Pro Match Preview & Apply Fix',
					Boolean(brokenRes.success),
					brokenRes.reason || `Target=${brokenRes.hasBrokenTarget}, SingleRow=${brokenRes.hasSingleRowBeforeBulk}->hidden=${brokenRes.singleRowHiddenInBulk}, FixPanel=${brokenRes.hasFixPanel}, FixedOnDisk=${brokenRes.fixedOnDisk}`,
					Date.now() - tBroken,
				);

				// 4. Tag Hygiene: 태그 파편화 Diff 미리보기 + 정규화 적용 + 필수 프론트매터 누락 검사
				const tTags = Date.now();
				const tagRes = await client.evaluate(`(async () => {
					const health = document.querySelector('div.lumina-vault-health');
					if (!health) return { success: false, reason: 'Health view missing' };
					const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;

					const wDead = Date.now() + 6000;
					while (Date.now() < wDead) {
						const btn = health.querySelector('.lumina-health-rescan-btn');
						if (!btn || !btn.disabled) break;
						await new Promise((r) => setTimeout(r, 100));
					}

					health.querySelector('[data-tab="tags"]')?.click();
					await new Promise((r) => setTimeout(r, 250));

					const tagItems = Array.from(health.querySelectorAll('.lumina-health-item'));
					const targetGroup = tagItems.find((el) => (el.textContent || '').toLowerCase().includes('e2ehealthtag'));
					if (!targetGroup) return { success: false, reason: 'E2EHealthTag cluster not found' };

					const previewBtn = targetGroup.querySelector('.lumina-health-item__actions button.lumina-health-btn:not(.mod-cta)');
					previewBtn?.click();
					await new Promise((r) => setTimeout(r, 200));
					const hasDiffPreview = !!targetGroup.querySelector('.lumina-health-diff-stack');

					targetGroup.querySelector('.lumina-health-item__actions button.mod-cta')?.click();
					let normalizedOnDisk = false;
					const nDead = Date.now() + 5000;
					while (Date.now() < nDead) {
						const fA = app.vault.getAbstractFileByPath('__lumina_e2e_health__/TagNoteA.md');
						const fB = app.vault.getAbstractFileByPath('__lumina_e2e_health__/TagNoteB.md');
						const tA = fA ? await app.vault.read(fA) : '';
						const tB = fB ? await app.vault.read(fB) : '';
						const tagA = (tA.match(/#(?:E2EHealthTag|e2ehealthtag)/)?.[0]) || '';
						const tagB = (tB.match(/#(?:E2EHealthTag|e2ehealthtag)/)?.[0]) || '';
						if (tagA && tagA === tagB) {
							normalizedOnDisk = true;
							break;
						}
						await new Promise((r) => setTimeout(r, 120));
					}
					await new Promise((r) => setTimeout(r, 400));

					// 필수 프론트매터 키 추가 후 NoFmNote 누락 노출 확인
					health.querySelectorAll('.lumina-health-subtab')[1]?.click();
					await new Promise((r) => setTimeout(r, 150));
					const keyIn = health.querySelector('.lumina-health-key-input');
					if (keyIn) {
						setter.call(keyIn, 'e2e_req_key');
						keyIn.dispatchEvent(new Event('input', { bubbles: true }));
					}
					await new Promise((r) => setTimeout(r, 80));
					health.querySelector('.lumina-health-inline-add button')?.click();

					let missingFmDetected = false;
					const fmDead = Date.now() + 6000;
					while (Date.now() < fmDead) {
						const rows = Array.from(health.querySelectorAll('.lumina-health-fm-row'));
						if (rows.some((r) => (r.textContent || '').includes('NoFmNote') && (r.textContent || '').includes('e2e_req_key'))) {
							missingFmDetected = true;
							break;
						}
						await new Promise((r) => setTimeout(r, 120));
					}

					return {
						success: hasDiffPreview && normalizedOnDisk && missingFmDetected,
						hasDiffPreview,
						normalizedOnDisk,
						missingFmDetected,
					};
				})()`);

				reporter.record(
					'Vault Health Tag Hygiene: Diff Preview, Tag Normalization & Missing Frontmatter',
					Boolean(tagRes.success),
					tagRes.reason || `Preview=${tagRes.hasDiffPreview}, Normalized=${tagRes.normalizedOnDisk}, MissingFM=${tagRes.missingFmDetected}`,
					Date.now() - tTags,
				);

				// 5. Stale Tasks & Weekly Gardener Report
				const tStale = Date.now();
				const staleRes = await client.evaluate(`(async () => {
					const health = document.querySelector('div.lumina-vault-health');
					if (!health) return { success: false, reason: 'Health view missing' };
					const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;

					health.querySelector('[data-tab="stale-tasks"]')?.click();
					await new Promise((r) => setTimeout(r, 300));

					const staleItems = Array.from(health.querySelectorAll('.lumina-health-item'));
					const staleCard = staleItems.find((el) => (el.textContent || '').includes('StaleTaskNote'));
					if (!staleCard) return { success: false, reason: 'StaleTaskNote not detected' };

					staleCard.querySelector('.lumina-health-task-actions button')?.click();
					let taskExpanded = false;
					const lDead = Date.now() + 3000;
					while (Date.now() < lDead) {
						if ((staleCard.querySelector('.lumina-health-task-list')?.textContent || '').includes('E2E old unfinished task')) {
							taskExpanded = true;
							break;
						}
						await new Promise((r) => setTimeout(r, 80));
					}

					// 개요 탭에서 주간 정원사 AI 리포트 패널 열기 -> 폴더 설정 -> 초안 생성 -> 저장
					health.querySelector('[data-tab="overview"]')?.click();
					await new Promise((r) => setTimeout(r, 150));
					health.querySelector('.lumina-health-report-btn')?.click();
					await new Promise((r) => setTimeout(r, 150));

					const reportFolderIn = health.querySelector('.lumina-health-action-box .lumina-folder-select__input');
					if (reportFolderIn) {
						setter.call(reportFolderIn, '__lumina_e2e_health_reports__');
						reportFolderIn.dispatchEvent(new Event('input', { bubbles: true }));
					}
					await new Promise((r) => setTimeout(r, 100));

					health.querySelector('.lumina-health-action-controls button.mod-cta')?.click();
					const gDead = Date.now() + 6000;
					while (Date.now() < gDead) {
						if (health.querySelector('.lumina-health-preview-wrap')) break;
						await new Promise((r) => setTimeout(r, 100));
					}
					const hasDraft = !!health.querySelector('.lumina-health-preview-wrap');

					health.querySelector('.lumina-health-action-footer button.mod-cta')?.click();
					let savedReportOk = false;
					const sDead = Date.now() + 5000;
					while (Date.now() < sDead) {
						const files = app.vault.getMarkdownFiles().filter((f) => f.path.startsWith('__lumina_e2e_health_reports__/'));
						if (files.length > 0) {
							const txt = await app.vault.read(files[0]);
							if (txt.includes('Review stale E2E tasks')) {
								savedReportOk = true;
								break;
							}
						}
						await new Promise((r) => setTimeout(r, 100));
					}

					return {
						success: taskExpanded && hasDraft && savedReportOk,
						taskExpanded,
						hasDraft,
						savedReportOk,
					};
				})()`);

				reporter.record(
					'Vault Health Stale Tasks: Lazy Task Load & Weekly Gardener Report Generation/Save',
					Boolean(staleRes.success),
					staleRes.reason || `TaskExpanded=${staleRes.taskExpanded}, Draft=${staleRes.hasDraft}, Saved=${staleRes.savedReportOk}`,
					Date.now() - tStale,
				);

				// 6. Vault Health Pro MCP 7종(+HealthMcpApprovalModal) & Semantic Graph Pro MCP 2종 검증
				await runHealthProMcpTests(client, reporter);
				await runGraphProMcpTests(client, reporter);
			} catch (err) {
				reporter.record('Vault Health (Pro)', false, err.message, 0);
			} finally {
				await client.evaluate(`(() => {
					const lumina = app.plugins.plugins['lumina'];
					const b = window.__luminaHealthE2EBackup;
					delete window.__luminaHealthE2EBackup;
					if (lumina && b) {
						if (!b.hadIndexer) {
							lumina.indexer = b.origIndexer;
						} else if (lumina.indexer) {
							if (b.ownDesc) {
								Object.defineProperty(lumina.indexer, 'indexedChildChunks', b.ownDesc);
							} else {
								delete lumina.indexer.indexedChildChunks;
							}
						}
					}
				})()`).catch(() => {});
				await cleanupProArtifacts(client);
			}
		},
		{
			vaultHealth: {
				staleTaskDays: 30,
				inboxFolders: ['__lumina_e2e_health_inbox__'],
				requiredFrontmatterKeys: [],
			},
		},
	);
}

/**
 * SUITE 15-5: 모바일 에뮬레이션 환경(390x844) 내 Pro 기능 전체 E2E 검증.
 */
export async function runMobileProSuites(client, input, reporter, mockServer, options = {}) {
	const { mode } = await detectEntitlementMode(client);
	const { requiredMode = null } = options;

	if (requiredMode && mode !== requiredMode) {
		reporter.record(
			`Mobile Required Entitlement Mode (${requiredMode})`,
			false,
			`모바일 요구 모드=${requiredMode}, 실제 빌드 모드=${mode}`,
			0,
		);
		return;
	}

	if (mode === 'freemium') {
		await withMockProvider(client, mockServer, async () => {
			const tMobFree = Date.now();
			mockServer.clearRequests();
			const mobFreeRes = await client.evaluate(`(async () => {
			app.workspace.leftSplit?.collapse?.();
			app.workspace.rightSplit?.collapse?.();

			// 1) Batch Studio: Auto-Watch 잠금 카드 + 오버플로 0
			app.workspace.getLeavesOfType('lumina-batch-studio').forEach((l) => l.detach());
			app.commands.executeCommandById('lumina:open-batch-studio');
			const bDead = Date.now() + 3500;
			while (Date.now() < bDead) {
				if (document.querySelector('div.lumina-batch-studio')) break;
				await new Promise((r) => setTimeout(r, 100));
			}
			const studio = document.querySelector('div.lumina-batch-studio');
			studio?.querySelector('.lumina-batch-main-tab[data-tab="watch"]')?.click();
			await new Promise((r) => setTimeout(r, 150));
			const hasWatchProCard = !!studio?.querySelector('.lumina-watch-pro-card');
			const batchOverflowOk = studio ? studio.scrollWidth <= studio.clientWidth + 4 : false;
			app.workspace.getLeavesOfType('lumina-batch-studio').forEach((l) => l.detach());

			// 2) Split Chat: 2슬롯 상한 + '+' 잠금 + 오버플로 0
			app.workspace.getLeavesOfType('lumina-split-chat').forEach((l) => l.detach());
			app.commands.executeCommandById('lumina:open-split-chat');
			const sDead = Date.now() + 3500;
			while (Date.now() < sDead) {
				if (document.querySelector('.lumina-split-root')) break;
				await new Promise((r) => setTimeout(r, 100));
			}
			await new Promise((r) => setTimeout(r, 200));
			const splitRoot = document.querySelector('.lumina-split-root');
			const mobileSlotTabs = splitRoot?.querySelectorAll('.lumina-split-slotbar__mobile-tab')?.length || 0;
			const splitAddLocked = Boolean(splitRoot?.querySelector('.lumina-split-header__add-btn')?.classList.contains('is-locked'));
			const splitOverflowOk = splitRoot ? splitRoot.scrollWidth <= splitRoot.clientWidth + 4 : false;
			app.workspace.getLeavesOfType('lumina-split-chat').forEach((l) => l.detach());
			// detach() 직후 예약되는 Obsidian workspace.updateLayout -> focusLeaf가
			// 방금 열린 설정 모달(app.setting)을 닫는 레이스를 방지하기 위해 레이아웃 안정화 대기
			await new Promise((r) => setTimeout(r, 250));

			// 3) Voice-to-Note: 설정 PRO 배지/readonly + 305초 WAV 차단
			app.setting.open();
			app.setting.openTabById('lumina');
			const vDead = Date.now() + 3000;
			while (Date.now() < vDead) {
				if (document.querySelector('.lumina-settings__nav-btn')) break;
				await new Promise((r) => setTimeout(r, 100));
			}
			await new Promise((r) => setTimeout(r, 150));
			const setContainer = app.setting.activeTab?.containerEl;
			const navBtns = Array.from(setContainer?.querySelectorAll('.lumina-settings__nav-btn') || []);
			navBtns[4]?.click();
			await new Promise((r) => setTimeout(r, 200));
			const voiceAcc = setContainer?.querySelector('.lumina-voice-accordion');
			if (voiceAcc && !voiceAcc.hasAttribute('open')) {
				voiceAcc.querySelector('summary')?.click();
				await new Promise((r) => setTimeout(r, 100));
			}
			const voiceAdv = voiceAcc?.querySelector('details.lumina-advanced-details');
			if (voiceAdv && !voiceAdv.hasAttribute('open')) {
				voiceAdv.querySelector('summary')?.click();
				await new Promise((r) => setTimeout(r, 100));
			}
			const voiceProBadges = setContainer?.querySelectorAll('.lumina-pro-badge-inline')?.length || 0;
			const voiceLockedVocab = !!setContainer?.querySelector('textarea.is-locked[readonly]');
			app.setting.close();
			const closeDead = Date.now() + 1500;
			while (Date.now() < closeDead) {
				if (!document.querySelector('.modal-container')) break;
				await new Promise((r) => setTimeout(r, 50));
			}

			let voice305Blocked = false;
			const vFolder = '__lumina_e2e_voice_audio__';
			try {
				const lumina = app.plugins.plugins['lumina'];
				const sr = 4000;
				const sec = 305;
				const samples = sr * sec;
				const buf = new ArrayBuffer(44 + samples);
				const dv = new DataView(buf);
				const w = (o, s) => { for (let i = 0; i < s.length; i++) dv.setUint8(o + i, s.charCodeAt(i)); };
				w(0, 'RIFF');
				dv.setUint32(4, 36 + samples, true);
				w(8, 'WAVE');
				w(12, 'fmt ');
				dv.setUint32(16, 16, true);
				dv.setUint16(20, 1, true);
				dv.setUint16(22, 1, true);
				dv.setUint32(24, sr, true);
				dv.setUint32(28, sr, true);
				dv.setUint16(32, 1, true);
				dv.setUint16(34, 8, true);
				w(36, 'data');
				dv.setUint32(40, samples, true);
				const exF = app.vault.getAbstractFileByPath(vFolder);
				if (exF) await app.vault.delete(exF, true);
				await app.vault.createFolder(vFolder);
				const wavFile = await app.vault.createBinary(vFolder + '/mobile_too_long_305s.wav', buf);
				document.querySelectorAll('.notice').forEach((n) => n.remove());
				await lumina.voiceNoteManager.transcribeVaultFile(wavFile);
				await new Promise((r) => setTimeout(r, 200));
				voice305Blocked =
					!!document.querySelector('.notice .lumina-pro-notice-link') ||
					!!document.querySelector('.lumina-pro-upgrade-modal');
			} finally {
				document.querySelector('.lumina-pro-upgrade-modal__close-btn')?.click();
				document.querySelectorAll('.notice').forEach((n) => n.remove());
				const exF = app.vault.getAbstractFileByPath(vFolder);
				if (exF) await app.vault.delete(exF, true);
			}

			// 3-2) Voice Studio 탭 모바일 Freemium 잠금(2칩) + 가로 오버플로 0 확인
			app.workspace.getLeavesOfType('lumina-voice-studio').forEach((l) => l.detach());
			app.commands.executeCommandById('lumina:open-voice-studio');
			const vsDead = Date.now() + 3500;
			while (Date.now() < vsDead) {
				if (document.querySelector('.lumina-voice-studio.is-mobile')) break;
				await new Promise((r) => setTimeout(r, 100));
			}
			const voiceStudioRoot = document.querySelector('.lumina-voice-studio.is-mobile');
			const voiceStudioLockedChips = voiceStudioRoot?.querySelectorAll('.lumina-vs-tpl-chip.is-locked')?.length || 0;
			const voiceStudioOverflowOk = voiceStudioRoot ? voiceStudioRoot.scrollWidth <= voiceStudioRoot.clientWidth + 4 : false;
			app.workspace.getLeavesOfType('lumina-voice-studio').forEach((l) => l.detach());
			await new Promise((r) => setTimeout(r, 150));

			// 4) Vault Health: 무료 진단 + Orphan Bulk 4잠금 + 오버플로 0
			app.workspace.getLeavesOfType('lumina-vault-health').forEach((l) => l.detach());
			app.commands.executeCommandById('lumina:open-vault-health');
			const hDead = Date.now() + 3500;
			while (Date.now() < hDead) {
				if (document.querySelector('div.lumina-vault-health')) break;
				await new Promise((r) => setTimeout(r, 100));
			}
			const healthRoot = document.querySelector('div.lumina-vault-health');
			if (healthRoot && !healthRoot.querySelector('.lumina-health-overview')) {
				healthRoot.querySelector('[data-tab="overview"]')?.click();
				const hovDead = Date.now() + 2000;
				while (Date.now() < hovDead) {
					if (healthRoot.querySelector('.lumina-health-overview')) break;
					await new Promise((r) => setTimeout(r, 100));
				}
			}
			const healthOverflowOverview = healthRoot ? healthRoot.scrollWidth <= healthRoot.clientWidth + 4 : false;
			healthRoot?.querySelector('[data-tab="orphans"]')?.click();
			await new Promise((r) => setTimeout(r, 200));
			const orphanBulkLocks = healthRoot?.querySelectorAll('.lumina-orphan-bulk-actions button.is-locked')?.length || 0;
			const healthOverflowOrphan = healthRoot ? healthRoot.scrollWidth <= healthRoot.clientWidth + 4 : false;
			app.workspace.getLeavesOfType('lumina-vault-health').forEach((l) => l.detach());

			return {
				success:
					hasWatchProCard &&
					batchOverflowOk &&
					mobileSlotTabs === 2 &&
					splitAddLocked &&
					splitOverflowOk &&
					voiceProBadges >= 4 &&
					voiceLockedVocab &&
					voice305Blocked &&
					voiceStudioLockedChips === 2 &&
					voiceStudioOverflowOk &&
					healthOverflowOverview &&
					healthOverflowOrphan &&
					orphanBulkLocks === 4,
				hasWatchProCard,
				batchOverflowOk,
				mobileSlotTabs,
				splitAddLocked,
				splitOverflowOk,
				voiceProBadges,
				voiceLockedVocab,
				voice305Blocked,
				voiceStudioLockedChips,
				voiceStudioOverflowOk,
				healthOverflowOverview,
				healthOverflowOrphan,
				orphanBulkLocks,
			};
		})()`);
			const mobFreeSttCalls = mockServer.getSttRequests().length;
			reporter.record(
				'Mobile Freemium: Batch, Split 2-Slot, Voice 5-Min Gate & Vault Health Locks/Overflow',
				Boolean(mobFreeRes.success) && mobFreeSttCalls === 0,
				`Watch=${mobFreeRes.hasWatchProCard}, Split=${mobFreeRes.mobileSlotTabs}/${mobFreeRes.splitAddLocked}, Voice=${mobFreeRes.voiceProBadges}/${mobFreeRes.voiceLockedVocab}/${mobFreeRes.voice305Blocked}/StudioLocks=${mobFreeRes.voiceStudioLockedChips}(stt=${mobFreeSttCalls}), HealthOrphanLocks=${mobFreeRes.orphanBulkLocks}, OverflowOK=${mobFreeRes.batchOverflowOk}/${mobFreeRes.splitOverflowOk}/${mobFreeRes.voiceStudioOverflowOk}/${mobFreeRes.healthOverflowOverview}/${mobFreeRes.healthOverflowOrphan}`,
				Date.now() - tMobFree,
			);
		}, {
			// 볼트의 기존 local-whisper / defer-to-desktop 설정 때문에 모바일 지연 모드로 우회되지 않도록 격리
			voiceNote: {
				sttMode: 'auto',
				mobileCaptureMode: 'auto',
			},
		});
		await runMobileCaptureChecks(client, input, reporter, mockServer, mode);
		await runMobileResearchChecks(client, input, reporter, mockServer, mode);
		await runMobileDailyChecks(client, input, reporter, mockServer, mode);
		return;
	}

	if (mode !== 'pro-active') {
		reporter.record('Mobile Pro Suite Mode Dispatch', false, `Unexpected entitlement mode: ${String(mode)}`, 0);
		return;
	}

	// Pro Active 모바일 테스트 (5-A Split Chat, 5-B Voice-to-Note, 5-C Batch Studio)
	await withMockProvider(
		client,
		mockServer,
		async () => {
			try {
			// 5-A. Mobile Split Chat (Pro): 컴팩트 탭 + 실제 프롬프트 스트리밍 + 탭 전환 + 백드롭 드로어 닫기
			const tMobSplit = Date.now();
			const mobSplitRes = await client.evaluate(`(async () => {
				app.workspace.getLeavesOfType('lumina-split-chat').forEach((l) => l.detach());
				app.commands.executeCommandById('lumina:open-split-chat');
				const deadline = Date.now() + 3500;
				while (Date.now() < deadline) {
					if (document.querySelector('.lumina-split-root')) break;
					await new Promise((r) => setTimeout(r, 100));
				}
				await new Promise((r) => setTimeout(r, 250));

				const root = document.querySelector('.lumina-split-root');
				const hasMobileSlotBar = !!root?.querySelector('.lumina-split-slotbar__mobile');
				const noDesktopGrid = !root?.querySelector('.lumina-split-slotbar__grid');
				const tabs = Array.from(root?.querySelectorAll('.lumina-split-slotbar__mobile-tab') || []);

				// 실제 프롬프트 전송 및 스트리밍 완료
				const ta = root?.querySelector('textarea');
				if (ta) {
					const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value').set;
					setter.call(ta, 'MOBILE_SPLIT_E2E');
					ta.dispatchEvent(new Event('input', { bubbles: true }));
				}
				await new Promise((r) => setTimeout(r, 80));
				root?.querySelector('.lumina-chat__send-btn')?.click();

				let streamedA = false;
				let streamedB = false;
				const sDead = Date.now() + 8000;
				while (Date.now() < sDead) {
					const cardText = root?.querySelector('.lumina-split-card__content')?.textContent || '';
					if (cardText.includes('[RESP:mock-model-a]')) {
						streamedA = true;
						break;
					}
					await new Promise((r) => setTimeout(r, 100));
				}

				if (tabs.length >= 2) {
					tabs[1].click();
					const bDead = Date.now() + 5000;
					while (Date.now() < bDead) {
						const cardB = root?.querySelector('.lumina-split-card__content')?.textContent || '';
						if (cardB.includes('[RESP:mock-model-b]')) {
							streamedB = true;
							break;
						}
						await new Promise((r) => setTimeout(r, 100));
					}
				}

				// 드로어 열기 및 백드롭 클릭 닫기
				root?.querySelector('.lumina-split-header__left .lumina-split-header__icon-btn')?.click();
				await new Promise((r) => setTimeout(r, 150));
				const backdrop = root?.querySelector('.lumina-split-root__drawer-backdrop');
				const drawerOpened = Boolean(root?.querySelector('.lumina-split-root__drawer-wrap')) && Boolean(backdrop);
				if (backdrop) backdrop.click();
				await new Promise((r) => setTimeout(r, 150));
				const drawerClosedByBackdrop = drawerOpened && !root?.querySelector('.lumina-split-root__drawer-wrap');
				const noOverflow = root ? root.clientWidth > 0 && root.scrollWidth <= root.clientWidth + 4 : false;

				app.workspace.getLeavesOfType('lumina-split-chat').forEach((l) => l.detach());
				return {
					success: hasMobileSlotBar && noDesktopGrid && tabs.length >= 2 && streamedA && streamedB && drawerClosedByBackdrop && noOverflow,
					hasMobileSlotBar,
					tabCount: tabs.length,
					streamedA,
					streamedB,
					drawerClosedByBackdrop,
					noOverflow,
				};
			})()`);

			reporter.record(
				'Mobile Split Chat (Pro): Compact Tabs, Live Streaming, Tab Switch & Backdrop Drawer',
				mobSplitRes.success,
				`MobileBar=${mobSplitRes.hasMobileSlotBar}(tabs=${mobSplitRes.tabCount}), StreamA/B=${mobSplitRes.streamedA}/${mobSplitRes.streamedB}, BackdropClose=${mobSplitRes.drawerClosedByBackdrop}, OverflowOK=${mobSplitRes.noOverflow}`,
				Date.now() - tMobSplit,
			);

			// 5-B. Mobile Voice-to-Note (Pro): local-whisper 숨김 + 실제 지연 캡처 볼트 저장/마커 삽입 + 클라우드 STT 완료(.is-mobile)
			const tMobVoice = Date.now();
			const mobVoicePart1 = await client.evaluate(`(async () => {
				const lumina = app.plugins.plugins['lumina'];
				lumina.settings.voiceNote = {
					...(lumina.settings.voiceNote || {}),
					sttMode: 'auto',
					mobileCaptureMode: 'auto',
					audioFolder: '__lumina_e2e_voice_audio__',
				};
				await lumina.saveSettings();

				app.setting.open();
				app.setting.openTabById('lumina');
				const sDead = Date.now() + 3000;
				while (Date.now() < sDead) {
					if (document.querySelector('.lumina-settings__nav-btn')) break;
					await new Promise((r) => setTimeout(r, 100));
				}
				await new Promise((r) => setTimeout(r, 150));
				const container = app.setting.activeTab?.containerEl;
				const navBtns = Array.from(container?.querySelectorAll('.lumina-settings__nav-btn') || []);
				navBtns[4]?.click();
				await new Promise((r) => setTimeout(r, 200));
				const voiceAcc = container?.querySelector('.lumina-voice-accordion');
				if (voiceAcc && !voiceAcc.hasAttribute('open')) {
					voiceAcc.querySelector('summary')?.click();
					await new Promise((r) => setTimeout(r, 100));
				}
				const voiceAdv = voiceAcc?.querySelector('details.lumina-advanced-details');
				if (voiceAdv && !voiceAdv.hasAttribute('open')) {
					voiceAdv.querySelector('summary')?.click();
					await new Promise((r) => setTimeout(r, 100));
				}

				const selects = Array.from(container?.querySelectorAll('select') || []);
				const sttSel = selects.find((s) => Array.from(s.options).some((o) => o.value === 'provider'));
				const localWhisperExcluded = sttSel ? !Array.from(sttSel.options).some((o) => o.value === 'local-whisper') : false;
				const localModelHidden = !selects.some((s) => Array.from(s.options).some((o) => o.value.includes('Xenova/whisper')));
				app.setting.close();
				const modalCloseDead = Date.now() + 2000;
				while (Date.now() < modalCloseDead && document.querySelector('.modal-container')) {
					await new Promise((r) => setTimeout(r, 50));
				}

				// 0) 모바일 Pro Voice Studio 탭 레이아웃·잠금 해제·가로 오버플로 0 확인
				app.workspace.getLeavesOfType('lumina-voice-studio').forEach((l) => l.detach());
				app.commands.executeCommandById('lumina:open-voice-studio');
				const mobVsDead = Date.now() + 3500;
				while (Date.now() < mobVsDead) {
					if (document.querySelector('.lumina-voice-studio.is-mobile')) break;
					await new Promise((r) => setTimeout(r, 100));
				}
				const mobVsEl = document.querySelector('.lumina-voice-studio.is-mobile');
				const mobileStudioOk =
					Boolean(mobVsEl) &&
					(mobVsEl?.querySelectorAll('.lumina-vs-tpl-chip.is-locked')?.length ?? -1) === 0 &&
					(mobVsEl ? mobVsEl.scrollWidth <= mobVsEl.clientWidth + 4 : false);
				app.workspace.getLeavesOfType('lumina-voice-studio').forEach((l) => l.detach());
				await new Promise((r) => setTimeout(r, 150));

				const origGUM = navigator.mediaDevices?.getUserMedia?.bind(navigator.mediaDevices);
				const AudioCtx = window.AudioContext || window.webkitAudioContext;
				const audioCtx = new AudioCtx();
				await audioCtx.resume().catch(() => {});
				const dest = audioCtx.createMediaStreamDestination();
				const osc = audioCtx.createOscillator();
				osc.connect(dest);
				osc.start();
				if (navigator.mediaDevices) navigator.mediaDevices.getUserMedia = async () => dest.stream;

				let deferredSavedMarker = false;
				let defDebug = {};
				try {
					const oldMob = app.vault.getAbstractFileByPath('__lumina_e2e_mobile_voice__.md');
					if (oldMob) await app.vault.delete(oldMob, true);
					const mobNote = await app.vault.create('__lumina_e2e_mobile_voice__.md', '# Mobile Voice Test\\n');
					let existingRootLeaf = app.workspace.getMostRecentLeaf(app.workspace.rootSplit);
					if (!existingRootLeaf) {
						app.workspace.iterateRootLeaves((l) => {
							if (!existingRootLeaf) existingRootLeaf = l;
						});
					}
					const leaf = existingRootLeaf
						? (app.workspace.setActiveLeaf(existingRootLeaf, { focus: true }), app.workspace.getLeaf('tab'))
						: app.workspace.createLeafInParent(app.workspace.rootSplit, 0);
					// 데스크탑 Obsidian MarkdownView 생성자의 mobileToolbar.isVisible NPE 방지를 위해 openFile 구간만 임시 해제
					const setMobFlag = (mob) => {
						const p = window.__luminaObsidianMod?.Platform;
						if (p) {
							Object.defineProperty(p, 'isMobile', { value: mob, configurable: true, writable: true });
							Object.defineProperty(p, 'isDesktop', { value: !mob, configurable: true, writable: true });
							Object.defineProperty(p, 'isDesktopApp', { value: !mob, configurable: true, writable: true });
							Object.defineProperty(p, 'isMobileApp', { value: mob, configurable: true, writable: true });
						}
						app.isMobile = mob;
					};
					setMobFlag(false);
					try {
						await leaf.openFile(mobNote, { state: { mode: 'source' } });
					} finally {
						setMobFlag(true);
					}
					app.workspace.setActiveLeaf(leaf, { focus: true });
					await new Promise((r) => setTimeout(r, 300));
					const readMobNote = async () => (leaf.view?.editor ? leaf.view.editor.getValue() : await app.vault.read(mobNote));

					// 1) 지연 캡처 실제 Stop & Save -> 볼트 오디오 + pending 마커 삽입 확인 (기존 Voice Note 스냅샷으로 오삭제 방지)
					const beforeVoiceNotes = new Set(
						app.vault.getMarkdownFiles()
							.filter((f) => f.name.startsWith('Voice Note '))
							.map((f) => f.path),
					);
					lumina.settings.voiceNote.mobileCaptureMode = 'defer-to-desktop';
					await lumina.saveSettings();
					app.commands.executeCommandById('lumina:toggle-voice-note-recording');
					const dDead = Date.now() + 3000;
					while (Date.now() < dDead) {
						if (document.querySelector('.lumina-voice-controls .lumina-voice-btn--primary')) break;
						await new Promise((r) => setTimeout(r, 80));
					}
					const cDead = Date.now() + 3800;
					await new Promise((r) => setTimeout(r, 2200));
					while (Date.now() < cDead) {
						if ((lumina?.voiceNoteManager?.recorder?.recordedChunks?.length || 0) > 0) break;
						await new Promise((r) => setTimeout(r, 100));
					}
					const chunksBefore = lumina?.voiceNoteManager?.recorder?.recordedChunks?.length || 0;
					const primaryText = document.querySelector('.lumina-voice-controls .lumina-voice-btn--primary')?.textContent?.trim() || '';
					const targetBeforeStop = lumina?.voiceNoteManager?.targetFile?.path ?? null;
					const activeAtStop = app.workspace.getActiveFile()?.path ?? null;
					document.querySelector('.lumina-voice-controls .lumina-voice-btn--primary')?.click();
					const saveDead = Date.now() + 8000;
					while (Date.now() < saveDead) {
						const content = await readMobNote();
						if (content.includes('<!-- lumina-voice:pending') && content.includes('![[__lumina_e2e_voice_audio__/')) {
							deferredSavedMarker = true;
							break;
						}
						await new Promise((r) => setTimeout(r, 100));
					}
					const createdVoiceNotes = app.vault.getMarkdownFiles().filter(
						(f) => f.name.startsWith('Voice Note ') && !beforeVoiceNotes.has(f.path),
					);
					defDebug = {
						chunksBefore,
						primaryText,
						targetBeforeStop,
						activeAtStop,
						edSnippet: (await readMobNote()).slice(0, 60),
						voiceNotes: createdVoiceNotes.length,
						vnPath: createdVoiceNotes[0]?.path ?? null,
					};
					for (const vnf of createdVoiceNotes) {
						try { await app.vault.delete(vnf, true); } catch {}
					}
					const idleDead = Date.now() + 3000;
					while (Date.now() < idleDead) {
						if (!document.querySelector('.lumina-voice-pill')) break;
						await new Promise((r) => setTimeout(r, 80));
					}
				} finally {
					lumina?.voiceNoteManager?.cancelRecording?.();
					try { osc.stop(); } catch {}
					try { await audioCtx.close(); } catch {}
					if (navigator.mediaDevices && origGUM) navigator.mediaDevices.getUserMedia = origGUM;
				}
				return { localWhisperExcluded, localModelHidden, mobileStudioOk, deferredSavedMarker, defDebug };
			})()`, 35000);

			const sttCountBeforeMobPart2 = mockServer.getSttRequests().length;
			const mobVoicePart2 = await client.evaluate(`(async () => {
				const lumina = app.plugins.plugins['lumina'];
				const origGUM = navigator.mediaDevices?.getUserMedia?.bind(navigator.mediaDevices);
				const AudioCtx = window.AudioContext || window.webkitAudioContext;
				const audioCtx = new AudioCtx();
				await audioCtx.resume().catch(() => {});
				const dest = audioCtx.createMediaStreamDestination();
				const osc = audioCtx.createOscillator();
				osc.connect(dest);
				osc.start();
				if (navigator.mediaDevices) navigator.mediaDevices.getUserMedia = async () => dest.stream;

				let cloudMobileReviewOk = false;
				let pillBottomPx = -1;
				const mobNote = app.vault.getAbstractFileByPath('__lumina_e2e_mobile_voice__.md');
				const leaf = app.workspace.getLeavesOfType('markdown').find((l) => l.view?.file?.path === '__lumina_e2e_mobile_voice__.md') || null;
				try {
					if (mobNote && leaf) {
						app.workspace.setActiveLeaf(leaf, { focus: true });
					}
					// 2) 클라우드 STT 모드 -> .is-mobile 필 위치 + Stop&Process -> 모바일 검토 바 마운트 & Undo
					lumina.settings.voiceNote.mobileCaptureMode = 'auto';
					lumina.settings.voiceNote.sttMode = 'provider';
					lumina.settings.voiceNote.sttProviderId = 'e2e-mock-prov';
					lumina.settings.voiceNote.recordMode = 'post-process';
					await lumina.saveSettings();

					app.commands.executeCommandById('lumina:toggle-voice-note-recording');
					const pDead = Date.now() + 3500;
					while (Date.now() < pDead) {
						const wrap = document.querySelector('.lumina-voice-pill-wrap.is-mobile');
						if (wrap && document.querySelector('.lumina-voice-controls .lumina-voice-btn--primary')) {
							pillBottomPx = parseFloat(getComputedStyle(wrap).bottom || '-1');
							break;
						}
						await new Promise((r) => setTimeout(r, 80));
					}
					const cDead2 = Date.now() + 3800;
					await new Promise((r) => setTimeout(r, 1000));
					while (Date.now() < cDead2) {
						if ((lumina?.voiceNoteManager?.recorder?.recordedChunks?.length || 0) > 0) break;
						await new Promise((r) => setTimeout(r, 100));
					}
					document.querySelector('.lumina-voice-controls .lumina-voice-btn--primary')?.click();
					const revDead = Date.now() + 10000;
					while (Date.now() < revDead) {
						if (document.querySelector('.lumina-voice-review-wrap.is-mobile')) {
							cloudMobileReviewOk = true;
							break;
						}
						await new Promise((r) => setTimeout(r, 120));
					}
					document.querySelector('.lumina-voice-rbtn--danger')?.click();
					await new Promise((r) => setTimeout(r, 300));
				} finally {
					lumina?.voiceNoteManager?.cancelRecording?.();
					try { osc.stop(); } catch {}
					try { await audioCtx.close(); } catch {}
					if (navigator.mediaDevices && origGUM) navigator.mediaDevices.getUserMedia = origGUM;
					leaf?.detach?.();
					if (mobNote) {
						try { await app.vault.delete(mobNote, true); } catch {}
					}
				}
				return { cloudMobileReviewOk, pillBottomPx };
			})()`, 35000);

			const mobSttReceived = mockServer.getSttRequests().length > sttCountBeforeMobPart2;
			const mobVoiceRes = {
				...mobVoicePart1,
				...mobVoicePart2,
				mobSttReceived,
				success:
					mobVoicePart1.localWhisperExcluded &&
					mobVoicePart1.localModelHidden &&
					mobVoicePart1.mobileStudioOk &&
					mobVoicePart1.deferredSavedMarker &&
					mobSttReceived &&
					mobVoicePart2.cloudMobileReviewOk &&
					mobVoicePart2.pillBottomPx >= 60,
			};

			reporter.record(
				'Mobile Voice-to-Note (Pro): Studio Layout, Deferred Save Marker, Cloud STT Review & .is-mobile Offset',
				mobVoiceRes.success,
				`WhisperHidden=${mobVoiceRes.localWhisperExcluded}/${mobVoiceRes.localModelHidden}, MobileStudio=${mobVoiceRes.mobileStudioOk}, DeferredMarker=${mobVoiceRes.deferredSavedMarker}(${JSON.stringify(mobVoiceRes.defDebug || {})}), SttReceived=${mobSttReceived}, CloudReview=${mobVoiceRes.cloudMobileReviewOk}, Bottom=${mobVoiceRes.pillBottomPx}px`,
				Date.now() - tMobVoice,
			);

			// 5-C. Mobile Batch Studio (Pro): 실행, 실제 일괄 적용 디스크 검증, 워크벤치 높이 & 가로 오버플로 0
			const tMobBatch = Date.now();
			const mobBatchRes = await client.evaluate(`(async () => {
				const folder = '__lumina_mobile_batch_e2e__';
				try {
					app.workspace.leftSplit?.collapse?.();
					app.workspace.rightSplit?.collapse?.();
					const ex = app.vault.getAbstractFileByPath(folder);
					if (ex) await app.vault.delete(ex, true);
					await app.vault.createFolder(folder);
					await app.vault.create(folder + '/MobileBatchAlpha.md', 'Mobile E2E document mentioning MobileBatchBeta in plain text.');
					await app.vault.create(folder + '/MobileBatchBeta.md', 'Mobile E2E document mentioning MobileBatchAlpha in plain text.');
					await new Promise((r) => setTimeout(r, 250));

					app.workspace.getLeavesOfType('lumina-batch-studio').forEach((l) => l.detach());
					app.commands.executeCommandById('lumina:open-batch-studio');
					const dDead = Date.now() + 3500;
					while (Date.now() < dDead) {
						if (document.querySelector('div.lumina-batch-studio')) break;
						await new Promise((r) => setTimeout(r, 100));
					}
					await new Promise((r) => setTimeout(r, 200));

					const studio = document.querySelector('div.lumina-batch-studio');
					const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
					studio.querySelector('.lumina-batch-main-tab[data-tab="workspace"]')?.click();
					await new Promise((r) => setTimeout(r, 100));
					studio.querySelector('.lumina-batch-collapsed-bar button')?.click();
					await new Promise((r) => setTimeout(r, 100));
					studio.querySelectorAll('.lumina-batch-recipe-tab')[1]?.click();
					await new Promise((r) => setTimeout(r, 150));
					studio.querySelectorAll('.lumina-batch-segmented button')[1]?.click();
					await new Promise((r) => setTimeout(r, 100));
					const fIn = studio.querySelector('.lumina-batch-field .lumina-folder-select__input');
					if (fIn) {
						setter.call(fIn, folder);
						fIn.dispatchEvent(new Event('input', { bubbles: true }));
					}
					await new Promise((r) => setTimeout(r, 250));
					studio.querySelector('.lumina-batch-start-btn')?.click();
					const rDead = Date.now() + 8000;
					while (Date.now() < rDead) {
						if (studio.querySelector('.lumina-batch-status-pill.is-completed') && studio.querySelector('.lumina-batch-workbench')) break;
						await new Promise((r) => setTimeout(r, 100));
					}

					const wbHeight = Math.round(studio.querySelector('.lumina-batch-workbench')?.getBoundingClientRect().height || 0);
					studio.querySelector('.lumina-batch-collapsed-bar button')?.click();
					await new Promise((r) => setTimeout(r, 150));
					const wbHeightExpanded = Math.round(studio.querySelector('.lumina-batch-workbench')?.getBoundingClientRect().height || 0);

					// 실제 모바일 일괄 적용 검증
					studio.querySelector('.lumina-batch-bulk-apply-btn')?.click();
					await new Promise((r) => setTimeout(r, 400));
					const cA = await app.vault.read(app.vault.getAbstractFileByPath(folder + '/MobileBatchAlpha.md'));
					const appliedOnMobile = cA.includes('[[MobileBatchBeta]]');

					const noOverflow = studio.scrollWidth <= studio.clientWidth + 4;
					studio.querySelector('.lumina-batch-main-tab[data-tab="watch"]')?.click();
					await new Promise((r) => setTimeout(r, 150));
					const watchPane = studio.querySelector('.lumina-watch-pane');
					const watchOk = watchPane ? watchPane.scrollWidth <= watchPane.clientWidth + 4 : false;

					app.commands.executeCommandById('lumina:open-orphan-notes');
					const mOrphanDead = Date.now() + 3000;
					while (Date.now() < mOrphanDead) {
						if (document.querySelector('div.lumina-vault-health .lumina-orphan-tab')) break;
						await new Promise((r) => setTimeout(r, 100));
					}
					await new Promise((r) => setTimeout(r, 150));
					const orphanPane = document.querySelector('div.lumina-vault-health .lumina-orphan-tab');
					const orphanOk = orphanPane ? orphanPane.scrollWidth <= orphanPane.clientWidth + 4 : false;

					return {
						success: wbHeight >= 120 && wbHeightExpanded >= 120 && appliedOnMobile && noOverflow && orphanOk && watchOk,
						wbHeight,
						wbHeightExpanded,
						appliedOnMobile,
						noOverflow,
						orphanOk,
						watchOk,
					};
				} finally {
					app.workspace.getLeavesOfType('lumina-batch-studio').forEach((l) => l.detach());
					app.workspace.getLeavesOfType('lumina-vault-health').forEach((l) => l.detach());
					const f = app.vault.getAbstractFileByPath(folder);
					if (f) await app.vault.delete(f, true);
				}
			})()`);

			reporter.record(
				'Mobile Batch Studio (Pro): Apply on Disk, Workbench Height & Zero Overflow',
				mobBatchRes.success,
				`Applied=${mobBatchRes.appliedOnMobile}, WorkbenchH=${mobBatchRes.wbHeight}/${mobBatchRes.wbHeightExpanded}px, OverflowOK=${mobBatchRes.noOverflow}/${mobBatchRes.orphanOk}/${mobBatchRes.watchOk}`,
				Date.now() - tMobBatch,
			);

			// 5-D. Mobile Vault Health (Pro): 5개 탭 전환 시 가로 오버플로 0 검증
			const tMobHealth = Date.now();
			const mobHealthRes = await client.evaluate(`(async () => {
				try {
					app.workspace.getLeavesOfType('lumina-vault-health').forEach((l) => l.detach());
					app.commands.executeCommandById('lumina:open-vault-health');
					const dDead = Date.now() + 3500;
					while (Date.now() < dDead) {
						if (document.querySelector('div.lumina-vault-health .lumina-health-overview')) break;
						await new Promise((r) => setTimeout(r, 100));
					}
					const health = document.querySelector('div.lumina-vault-health');
					if (!health) return { success: false, reason: 'VaultHealth not mounted on mobile' };

					const tabResults = {};
					for (const tabId of ['overview', 'duplicates', 'broken-links', 'tags', 'stale-tasks']) {
						const tabBtn = health.querySelector('[data-tab="' + tabId + '"]');
						if (!tabBtn) {
							tabResults[tabId] = false;
							continue;
						}
						tabBtn.click();
						await new Promise((r) => setTimeout(r, 150));
						const tabActive = tabBtn.classList.contains('is-active') || tabBtn.getAttribute('aria-selected') === 'true';
						tabResults[tabId] = tabActive && health.clientWidth > 0 && health.scrollWidth <= health.clientWidth + 4;
					}
					const allOk = Object.values(tabResults).every(Boolean);
					return { success: allOk, tabResults };
				} finally {
					app.workspace.getLeavesOfType('lumina-vault-health').forEach((l) => l.detach());
				}
			})()`);
			reporter.record(
				'Mobile Vault Health (Pro): Zero Horizontal Overflow Across All 5 Tabs',
				Boolean(mobHealthRes.success),
				mobHealthRes.reason || `Tabs=${JSON.stringify(mobHealthRes.tabResults)}`,
				Date.now() - tMobHealth,
			);

			await runMobileCaptureChecks(client, input, reporter, mockServer, mode);
			await runMobileResearchChecks(client, input, reporter, mockServer, mode);
			await runMobileDailyChecks(client, input, reporter, mockServer, mode);
			} finally {
				await cleanupProArtifacts(client).catch(() => {});
			}
		},
		{
			voiceNote: {
				audioFolder: '__lumina_e2e_voice_audio__',
				llmProviderId: 'e2e-mock-prov',
				llmModelId: 'mock-model-a',
				defaultTemplate: 'clean',
			},
		},
	);
}
