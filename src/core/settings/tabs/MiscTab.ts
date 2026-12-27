import { Notice, Setting, Platform, ButtonComponent, setIcon } from 'obsidian';
import type { LuminaSettingTab } from '../settingTab';
import { t, setLanguage, removeDynamicLocale } from '../../../shared/locales/helpers';
import { wrapAsync } from '../../../shared/utils/settingHelpers';
import { normalizeError } from '../../../shared/utils/errorUtils';
import { ConfirmModal } from '../../../shared/utils/modal';
import { debugLogger } from '../../../shared/debugLogger';
import { resetIndexing } from '../../store/ragStore';
import { resetDiscoveryState } from '../../store/discoveryStore';
import { sessionProviderId, sessionModelId } from '../../store/chatStore';
import { loadSystemLocaleCache } from '../../../shared/locales/translator';
import { initEmbeddingWorker } from '../../../features/rag/ragInitializer';
import { projectIndexCache } from '../../../features/rag/projectIndexCache';
import { EmbeddingStore } from '../../../features/rag/embeddingStore';
import { getVaultId } from '../../../features/rag/storage';
import { runMigrations } from '../migrations';
import { activateView, closeView } from '../../views/viewHelper';
import { DEBUG_VIEW_TYPE } from '../../../shared/constants/viewTypes';
import { canUseFeature, canUseProFeature } from '../../store/entitlementStore';
import { resetBatchStore } from '../../store/batchStore';
import { resetBatchWatchStore } from '../../store/batchWatchStore';
import { resetHealthStore } from '../../store/healthStore';
import { renderLicenseSection } from './misc/LicenseSection';
import { renderLanguageSection } from './connections/LanguageSection';
import { renderAdvancedDetails } from './accordionHelper';
import { isRagEffectiveOnCurrentPlatform } from '../../../shared/utils/modelUtils';

export function renderMiscTab(tab: LuminaSettingTab, el: HTMLElement): void {
	const s = tab.plugin.settings.misc;

	// ── Lumina Pro 라이선스 ────────────────────────────────────────────────
	renderLicenseSection(tab, el);

	// ── 언어 설정 ──────────────────────────────────────────────────────────
	renderLanguageSection(tab, el);

	// ── 인터페이스 및 메뉴 ─────────────────────────────────────────────────
	tab.sectionHeading(el, t('settings.misc.uiSection'));

	new Setting(el)
		.setName(t('settings.misc.contextMenu.name'))
		.setDesc(t('settings.misc.contextMenu.desc'))
		.addToggle(toggle => {
			toggle.setValue(s.contextMenuEnabled).onChange(async (val) => {
				s.contextMenuEnabled = val;
				await tab.saveAndSync();
			});
		});

	// 통합 리본 아이콘 칩 7종
	const ribbonSetting = new Setting(el)
		.setName(t('settings.misc.ribbonIcons.heading'))
		.setDesc(t('settings.misc.ribbonIcons.desc'))
		.setClass('lumina-ribbon-chips-setting');
	ribbonSetting.settingEl.dataset.searchKeywords =
		'ribbon icon chat graph batch voice capture research deep daily note 리본 아이콘 채팅 그래프 배치 음성 캡처 딥리서치 리서치 데일리 데일리노트';

	const chipsWrap = ribbonSetting.controlEl.createDiv({ cls: 'lumina-ribbon-chips' });

	const addRibbonChip = (
		id: string,
		icon: string,
		label: string,
		initialActive: boolean,
		onToggle: (nextVal: boolean) => Promise<void>,
	) => {
		let isActive = initialActive;
		const chipBtn = chipsWrap.createEl('button', {
			cls: `lumina-ribbon-chip${isActive ? ' is-active' : ''}`,
			attr: {
				type: 'button',
				'aria-pressed': String(isActive),
				'data-ribbon-chip': id,
			},
		});
		const iconSpan = chipBtn.createSpan({ cls: 'lumina-ribbon-chip__icon' });
		setIcon(iconSpan, icon);
		chipBtn.createSpan({ text: label, cls: 'lumina-ribbon-chip__label' });

		chipBtn.addEventListener('click', wrapAsync(async () => {
			isActive = !isActive;
			chipBtn.classList.toggle('is-active', isActive);
			chipBtn.setAttribute('aria-pressed', String(isActive));
			await onToggle(isActive);
		}));
	};

	addRibbonChip('chat', 'message-square', t('settings.misc.ribbonIcons.chat'), s.showRibbonIcon, async (next) => {
		s.showRibbonIcon = next;
		await tab.saveAndSync();
		tab.plugin.updateRibbonIcon?.();
	});

	addRibbonChip('graph', 'git-fork', t('settings.misc.ribbonIcons.graph'), s.showGraphRibbonIcon, async (next) => {
		s.showGraphRibbonIcon = next;
		await tab.saveAndSync();
		tab.plugin.updateRibbonIcon?.();
	});

	if (canUseFeature('batch-studio')) {
		addRibbonChip('batch', 'layers', t('settings.misc.ribbonIcons.batch'), s.showBatchRibbonIcon ?? false, async (next) => {
			s.showBatchRibbonIcon = next;
			await tab.saveAndSync();
			tab.plugin.updateRibbonIcon?.();
		});
	}

	if (canUseFeature('voice-note')) {
		const voiceRibbonEnabled = tab.plugin.settings.voiceNote?.showRibbonIcon ?? false;
		addRibbonChip('voice', 'mic', t('settings.misc.ribbonIcons.voice'), voiceRibbonEnabled, async (next) => {
			tab.plugin.settings.voiceNote = {
				...(tab.plugin.settings.voiceNote ?? {}),
				showRibbonIcon: next,
			};
			await tab.saveAndSync();
			tab.plugin.updateRibbonIcon?.();
		});
	}

	if (canUseFeature('source-capture')) {
		const captureRibbonEnabled = tab.plugin.settings.sourceCapture?.showRibbonIcon ?? false;
		addRibbonChip('capture', 'inbox', t('settings.misc.ribbonIcons.capture'), captureRibbonEnabled, async (next) => {
			tab.plugin.settings.sourceCapture = {
				...(tab.plugin.settings.sourceCapture ?? {}),
				showRibbonIcon: next,
			};
			await tab.saveAndSync();
			tab.plugin.updateRibbonIcon?.();
		});
	}

	if (canUseFeature('deep-research')) {
		const researchRibbonEnabled = tab.plugin.settings.deepResearch?.showRibbonIcon ?? false;
		addRibbonChip('research', 'lumina-deep-research', t('deepResearch.title'), researchRibbonEnabled, async (next) => {
			tab.plugin.settings.deepResearch = {
				...(tab.plugin.settings.deepResearch ?? {}),
				showRibbonIcon: next,
			};
			await tab.saveAndSync();
			tab.plugin.updateRibbonIcon?.();
		});
	}

	if (canUseFeature('daily-note')) {
		const dailyRibbonEnabled = tab.plugin.settings.dailyNote?.showRibbonIcon ?? false;
		addRibbonChip('daily', 'lumina-daily-note', t('dailyNote.hub.title'), dailyRibbonEnabled, async (next) => {
			tab.plugin.settings.dailyNote = {
				...(tab.plugin.settings.dailyNote ?? {}),
				showRibbonIcon: next,
			};
			await tab.saveAndSync();
			tab.plugin.updateRibbonIcon?.();
		});
	}

	// ── 버전 정보 (기본 노출) ──────────────────────────────────────────────
	tab.sectionHeading(el, t('settings.misc.versionInfo.name'));
	const { version } = (tab.app as unknown as { plugins?: { manifests?: Record<string, { version?: string }> } } | undefined)?.plugins?.manifests?.['lumina'] ?? { version: '—' };
	new Setting(el)
		.setName(`Lumina v${version}`)
		.setDesc(t('settings.misc.versionInfo.desc'))
		.addButton(btn => {
			btn.setButtonText('GitHub →').onClick(() => {
				window.open('https://github.com/lumina-apps/obsidian-lumina/releases', '_blank');
			});
		});

	// ── 시스템 및 진단 (인라인 고급 접기) ──────────────────────────────────
	renderAdvancedDetails(
		tab,
		el,
		'misc-system-advanced',
		(advBody) => {
			new Setting(advBody)
				.setName(t('settings.misc.debugMode.name'))
				.setDesc(t('settings.misc.debugMode.desc'))
				.addToggle(toggle => {
					toggle.setValue(s.debugMode).onChange(async (val) => {
						s.debugMode = val;
						await tab.saveAndSync();
						// 토글에 따라 DevLog 패널 자동 열기/닫기
						if (val) {
							void activateView(tab.plugin.app.workspace, DEBUG_VIEW_TYPE);
						} else {
							closeView(tab.plugin.app.workspace, DEBUG_VIEW_TYPE);
						}
					});
				});

			// 데이터 초기화
			new Setting(advBody)
				.setName(t('settings.misc.factoryReset.name'))
				.setDesc(t('settings.misc.factoryReset.desc'))
				.addButton((btn: ButtonComponent) => {
					btn.setButtonText(t('settings.misc.factoryReset.button'));
					const btnCompat = btn as unknown as { setDestructive?: () => void; setWarning?: () => void };
					if (typeof btnCompat.setDestructive === 'function') {
						btnCompat.setDestructive();
					} else if (typeof btnCompat.setWarning === 'function') {
						btnCompat.setWarning();
					}
					btn.onClick(wrapAsync(async () => {
						new ConfirmModal(
							tab.app,
							t('settings.misc.factoryReset.confirmTitle'),
							t('settings.misc.factoryReset.confirmMsg'),
							wrapAsync(async () => {
								// 1. 설정 초기화 전 기존 프로젝트 ID 목록 수집 (IndexedDB 정리용)
								const projectIds = new Set<string>([
									'default',
									...(tab.plugin.settings.projects?.list?.map((p) => p.id) ?? []),
								]);

								// 2. 파일 감시, 캐시된 인덱서, 임베딩 워커, 배치/폴더 감시 매니저 정리 (캐시 재기록 방지)
								tab.plugin.watchManager?.clearWatchEvents();
								tab.plugin.abortActiveBatchRun?.();
								if (tab.plugin.folderWatchManager) {
									tab.plugin.folderWatchManager.destroy();
									tab.plugin.folderWatchManager = null;
								}
								projectIndexCache.destroyAll();
								if (tab.plugin.indexer) {
									tab.plugin.indexer.destroy();
									tab.plugin.indexer = null;
								}
								if (tab.plugin.embeddingWorker) {
									tab.plugin.embeddingWorker.terminate(false);
									tab.plugin.embeddingWorker = null;
								}

								// 3. 모든 프로젝트의 IndexedDB 임베딩 저장소 삭제
								if (typeof indexedDB !== 'undefined') {
									const vaultId = getVaultId(tab.app);
									const dbStores: EmbeddingStore[] = [new EmbeddingStore()];
									for (const pid of projectIds) {
										dbStores.push(new EmbeddingStore(pid, vaultId));
										dbStores.push(new EmbeddingStore(pid));
									}
									for (const store of dbStores) {
										try {
											await store.clear();
										} catch (e) {
											debugLogger.logWarn('rag', `IndexedDB 삭제 실패: ${e}`);
										}
									}
								}

								// 4. 브라우저 Cache Storage 내 로컬 임베딩 모델 캐시 삭제
								if (typeof caches !== 'undefined') {
									try {
										await caches.delete('transformers-cache');
									} catch (e) {
										debugLogger.logWarn('rag', `로컬 모델 브라우저 캐시 삭제 실패: ${e}`);
									}
								}

								// 5. 인덱스 및 다운로드된 모델(storage 폴더) 삭제
								try {
									const storagePath = `${tab.app.vault.configDir}/plugins/lumina/storage`;
									if (await tab.app.vault.adapter.exists(storagePath)) {
										await tab.app.vault.adapter.rmdir(storagePath, true);
									}
								} catch (e) {
									debugLogger.logError('system', normalizeError(e, `스토리지 삭제 실패: ${e}`));
								}

								// 6. 언어 번역 캐시(locales 폴더 및 메모리 캐시) 삭제
								removeDynamicLocale('system');
								try {
									const localesPath = `${tab.app.vault.configDir}/plugins/lumina/locales`;
									if (await tab.app.vault.adapter.exists(localesPath)) {
										await tab.app.vault.adapter.rmdir(localesPath, true);
									}
								} catch (e) {
									debugLogger.logError('system', normalizeError(e, `번역 캐시 삭제 실패: ${e}`));
								}

								// 7. 프론트매터 및 MCP 매니저(내장 서버, 외부 연결, CLI 설정) 정리
								tab.plugin.frontmatterManager?.clearEvents();
								if (tab.plugin.mcpManager) {
									if (Platform.isDesktop) {
										try {
											await tab.plugin.mcpManager.cleanupCliMcp();
										} catch (e) {
											debugLogger.logWarn('mcp', `CLI MCP 설정 정리 실패: ${e}`);
										}
									}
									try {
										await tab.plugin.mcpManager.destroy();
									} catch (e) {
										debugLogger.logError('mcp', normalizeError(e, `MCP 매니저 종료 실패: ${e}`));
									}
								}

								// 8. SecretStorage 시크릿 일괄 삭제 후 설정 초기화
								tab.plugin.settingsManager?.clearAllSecrets();
								await tab.plugin.saveData({});
								await tab.plugin.loadSettings();

								// 9. 언어 설정 다시 반영 및 뷰/리본 로캘 갱신
								if (tab.plugin.settings.connections.language === 'system') {
									const success = await loadSystemLocaleCache(tab.app);
									if (success) {
										await setLanguage('system');
									} else {
										await setLanguage('en');
									}
								} else {
									await setLanguage(tab.plugin.settings.connections.language);
								}
								tab.plugin.refreshLocales?.();

								// 10. 초기 마이그레이션(기본 퀵 액션 다국어화, configDir 제외 경로 등) 및 커맨드 재등록
								if (runMigrations(tab.plugin)) {
									await tab.plugin.saveSettings();
								}
								tab.plugin.commandManager?.registerQuickActions?.();

								// 11. 런타임 스토어, 로거 및 UI 상태 초기화
								resetIndexing();
								resetDiscoveryState();
								resetBatchStore();
								resetBatchWatchStore();
								resetHealthStore();
								sessionProviderId.set(null);
								sessionModelId.set(null);
								debugLogger.clear();

								if (canUseProFeature('batch-studio')) {
									void tab.plugin.ensureFolderWatchManager?.();
								}

								tab.plugin.updateRibbonIcon?.();
								closeView(tab.plugin.app.workspace, DEBUG_VIEW_TYPE);

								// 12. RAG 자동 재인덱싱
								if (tab.plugin.settings.connections.ragEnabled) {
									if (Platform.isMobile && !isRagEffectiveOnCurrentPlatform(tab.plugin.settings.connections)) {
										if (tab.plugin.settings.connections.embedding.mode === 'auto') {
											new Notice(t('uiMessages.noticeMobileRag'), 10000);
										}
									} else {
										initEmbeddingWorker(tab.plugin, false, true).catch((err: unknown) => {
											debugLogger.logError('rag', normalizeError(err, `RAG 재초기화 실패: ${err}`));
										});
									}
								}

								new Notice(t('settings.misc.factoryReset.success'), 3000);
								tab.refreshDisplay();
							})
						).open();
					}));
				});
		},
		{
			label: t('settings.misc.systemSection'),
			searchKeywords: 'system diagnostics debug log factory reset initialize',
		},
	);
}
