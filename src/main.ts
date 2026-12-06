import { Notice, Platform, Plugin, PluginSettingTab, App } from 'obsidian';
import { get } from 'svelte/store';
// Note: LuminaSettingTab is no longer imported statically to improve startup time.
import { ChatView, CHAT_VIEW_TYPE } from './features/chat/chatView';
import { DebugView, DEBUG_VIEW_TYPE } from './features/debug/debugView';
import { GraphView, GRAPH_VIEW_TYPE } from './features/graph/graphView';
import { SplitChatView, SPLIT_CHAT_VIEW_TYPE } from './features/chat/split/splitChatView';
import { BatchStudioView, BATCH_STUDIO_VIEW_TYPE } from './features/batch/batchStudioView';
import { VaultHealthView, VAULT_HEALTH_VIEW_TYPE } from './features/health/vaultHealthView';
import { abortActiveBatchRun } from './features/batch/batchController';
import { resetBatchStore } from './core/store/batchStore';
import { resetBatchWatchStore } from './core/store/batchWatchStore';
import { resetHealthStore, getHealthState, setHealthReport } from './core/store/healthStore';
import { activeProjectId } from './core/store/projectStore';
import type { LuminaSettings } from './core/settings/settings.types';
import type { EmbeddingWorkerBridge } from './features/rag/workerBridge';
import type { VaultIndexer } from './features/rag/indexer';
import { loadSystemLocaleCache } from './shared/locales/translator';
import { setLanguage, t } from './shared/locales/helpers';
import { debugLogger } from './shared/debugLogger';
import { registerLuminaIcons } from './shared/icons';
import { normalizeError } from './shared/utils/errorUtils';
import { openSettingsTab } from './shared/utils/openSettingsTab';
import {
	registerProLicenseUiHandlers,
	resetProUpgradeModalCooldown,
} from './shared/utils/proUpgradeModal';
import { findSupportedProvider, isRagEffectiveOnCurrentPlatform } from './shared/utils/modelUtils';
import { runMigrations, migrateRemovedProviders } from './core/settings/migrations';
import { activateView, activateMainView, closeView } from './core/views/viewHelper';
import {
	canUseFeature,
	canUseProFeature,
	entitlementStore,
	initEntitlementStore,
	isProActive,
	resetEntitlementState,
} from './core/store/entitlementStore';
import { LicenseManager } from './core/license/licenseManager';
import { resetVoiceStore } from './core/store/voiceStore';
import { cleanupApprovalListener } from './features/chat/utils/approvalListener';
import { SettingsManager } from './core/settings/settingsManager';
import { CommandManager } from './core/commands/commandManager';
import { EventManager } from './core/events/eventManager';
import { RagWatchManager } from './features/rag/watchManager';

import type { McpManager } from './core/mcp/mcpManager';
import type { QuickActionHandler } from './features/editor/quickActionHandler';
import type { FrontmatterManager } from './features/frontmatter/frontmatterManager';
import type { CanvasManager } from './features/canvas/canvasManager';
import type { VoiceNoteManager } from './features/voice/voiceManager';
import type { FolderWatchManager } from './features/batch/watch/folderWatchManager';
import type { SkillManager } from './core/skills/skillManager';
import { getEffectiveSkillExcludedPaths } from './core/skills/skillSettings';
import type { MemoryManager } from './core/memory/memoryManager';
import { getEffectiveMemoryExcludedPaths } from './core/memory/memorySettings';
// Lazy Loading Type
import type { LuminaSettingTab, TabId } from './core/settings/settingTab';

class LazyLuminaSettingTab extends PluginSettingTab {
	private plugin: LuminaPlugin;
	private realTab: LuminaSettingTab | null = null;
	private loadingPromise: Promise<void> | null = null;
	private isDisplayed = false;
	private pendingNavigation: {
		tabId: TabId;
		sectionSelector?: string;
		options?: { requireAdvanced?: boolean };
	} | null = null;

	constructor(app: App, plugin: LuminaPlugin) {
		super(app, plugin);
		this.plugin = plugin;
	}

	/** 특정 서브 탭 및 섹션으로 이동 예약 (최초 로드 전에도 안전하게 지연 적용) */
	navigateTo(
		tabId: TabId,
		sectionSelector?: string,
		options?: { requireAdvanced?: boolean },
	): void {
		this.pendingNavigation = { tabId, sectionSelector, options };
		if (this.realTab) {
			this.realTab.navigateTo(tabId, sectionSelector, options);
			this.pendingNavigation = null;
		}
	}

	display(): void {
		this.isDisplayed = true;
		if (this.realTab) {
			if (this.pendingNavigation) {
				this.realTab.navigateTo(
					this.pendingNavigation.tabId,
					this.pendingNavigation.sectionSelector,
					this.pendingNavigation.options,
				);
				this.pendingNavigation = null;
				this.realTab.renderDisplay(false);
				return;
			}
			this.realTab.renderDisplay();
			return;
		}

		this.containerEl.empty();
		this.containerEl.createDiv({ text: t('common.loading') || 'Loading settings...', cls: 'setting-item-description' });

		if (!this.loadingPromise) {
			this.loadingPromise = (async () => {
				const { LuminaSettingTab: RealTab } = await import('./core/settings/settingTab');
				this.realTab = new RealTab(this.app, this.plugin);
				// Proxy the container element so real tab can manipulate it
				this.realTab.containerEl = this.containerEl;
			})().then(() => {
				if (this.realTab && this.isDisplayed) {
					if (this.pendingNavigation) {
						this.realTab.navigateTo(
							this.pendingNavigation.tabId,
							this.pendingNavigation.sectionSelector,
							this.pendingNavigation.options,
						);
						this.pendingNavigation = null;
						this.realTab.renderDisplay(false);
					} else {
						this.realTab.renderDisplay();
					}
				}
			}).catch((err) => {
				this.loadingPromise = null;
				new Notice(t('uiMessages.errorLoadingSettings') || 'Failed to load settings tab.');
				debugLogger.logError('ui', normalizeError(err, `Setting tab load error: ${err}`));
			});
		}
	}

	hide(): void {
		this.isDisplayed = false;
		if (this.realTab) {
			this.realTab.hide();
		} else {
			super.hide();
		}
	}

	refreshDisplay(): void {
		if (this.realTab) {
			this.realTab.refreshDisplay();
		}
	}

	getSettingDefinitions(): import('obsidian').SettingDefinition[] {
		return [];
	}
}

export default class LuminaPlugin extends Plugin {
	settings!: LuminaSettings;
	embeddingWorker: EmbeddingWorkerBridge | null = null;
	indexer: VaultIndexer | null = null;
	mcpManager!: McpManager;
	isFirstRun: boolean = false;
	private ribbonEl: HTMLElement | null = null;
	private graphRibbonEl: HTMLElement | null = null;
	private batchRibbonEl: HTMLElement | null = null;
	private voiceRibbonEl: HTMLElement | null = null;
	public settingTab: LazyLuminaSettingTab | null = null;
	public frontmatterManager!: FrontmatterManager;
	public quickActionHandler!: QuickActionHandler;
	public canvasManager?: CanvasManager;
	public voiceNoteManager: VoiceNoteManager | null = null;
	public folderWatchManager: FolderWatchManager | null = null;
	public skillManager: SkillManager | null = null;
	public memoryManager: MemoryManager | null = null;

	/** 플러그인 언로드 여부 — 비동기 초기화 중 언로드되면 MCP 생성을 건너뛰기 위한 플래그 */
	private _unloaded = false;
	private hasRegisteredSplitView = false;
	private hasRegisteredBatchView = false;
	private hasRegisteredHealthView = false;
	private unsubSplitEntitlement: (() => void) | null = null;
	private unsubHealthProject: (() => void) | null = null;
	private voiceManagerLoading: Promise<VoiceNoteManager | null> | null = null;
	private folderWatchLoading: Promise<FolderWatchManager | null> | null = null;
	private skillManagerLoading: Promise<SkillManager | null> | null = null;
	private skillRagReindexTimer: number | null = null;
	private memoryManagerLoading: Promise<MemoryManager | null> | null = null;
	private memoryRagReindexTimer: number | null = null;

	/** 플러그인이 언로드 과정에 있는지 반환 */
	get isUnloaded(): boolean {
		return this._unloaded;
	}

	// Managers
	public settingsManager!: SettingsManager;
	public commandManager!: CommandManager;
	private eventManager!: EventManager;
	public watchManager!: RagWatchManager;
	public licenseManager!: LicenseManager;

	// ─── Lifecycle ───────────────────────────────────────────────────────

	async onload() {
		// ── 매니저 초기화 ───────────────────────────────────────────────
		initEntitlementStore();
		this.settingsManager = new SettingsManager(this);
		this.commandManager = new CommandManager(this);
		this.eventManager = new EventManager(this);
		this.watchManager = new RagWatchManager(this);

		// ── 커스텀 아이콘 등록 ──────────────────────────────────────────
		registerLuminaIcons();

		await this.settingsManager.loadSettings();
		await this.settingsManager.loadSecrets();
		if (migrateRemovedProviders(this)) {
			await this.settingsManager.saveSettings();
		}

		// 캐시된 라이선스 상태 즉시 복원 및 Pro UI 핸들러 등록
		this.licenseManager = new LicenseManager(this.app);
		this.licenseManager.hydrateFromCache();
		registerProLicenseUiHandlers({
			getCheckoutUrl: () => this.licenseManager.getCheckoutUrl(),
			getPortalUrl: () => this.licenseManager.getPortalUrl(),
			getDisplayPrice: () => this.licenseManager.getDisplayPrice(),
			activateKey: (key) => this.licenseManager.activate(key),
			isProActive: () => get(isProActive),
			openLicenseSettings: () => {
				this.settingTab?.navigateTo('misc', '.lumina-license-section');
				openSettingsTab(this.app, this.manifest.id);
			},
		});

		// 이전 세션이나 비정상 언로드로 남은 고아 리본 항목 정리
		this.cleanupLegacyRibbonItems();

		// 기본 언어 즉시 적용 (en.json은 정적 캐시되어 있어 지연 없음)
		// 이후 onLayoutReady에서 비동기적으로 실제 시스템/사용자 언어 적용
		void setLanguage('en');

		// ── View 등록 ──────────────────────────────────────────────────
		this.registerView(CHAT_VIEW_TYPE, (leaf) => new ChatView(leaf, this));
		this.registerView(DEBUG_VIEW_TYPE, (leaf) => new DebugView(leaf, this));
		this.registerView(GRAPH_VIEW_TYPE, (leaf) => new GraphView(leaf, this));
		if (canUseFeature('split-chat')) {
			this.ensureSplitViewRegistered();
		}
		if (canUseFeature('batch-studio')) {
			this.ensureBatchViewRegistered();
		}
		if (canUseFeature('vault-health')) {
			this.ensureHealthViewRegistered();
		}

		// ── 리본 아이콘 ────────────────────────────────────────────────
		this.updateRibbonIcon();

		// ── 설정 탭 (Lazy Wrapper 등록) ─────────────────────────────────
		this.settingTab = new LazyLuminaSettingTab(this.app, this);
		this.addSettingTab(this.settingTab);

		// ── 지연 초기화 (onLayoutReady) ──────────────────────────────────
		this.app.workspace.onLayoutReady(async () => {
			
			// ── 언어 및 동적 모듈 로딩 병렬 처리 ─────────────────────────────
			const initLocale = async () => {
				if (this.settings.connections.language === 'system') {
					const success = await loadSystemLocaleCache(this.app);
					if (success) {
						await setLanguage('system');
					} else {
						await setLanguage('en');
					}
				} else {
					await setLanguage(this.settings.connections.language);
				}
				this.refreshLocales();
			};

			// 지연 로딩할 무거운 모듈들 및 locale 설정 병렬 대기
			const [
				,
				[
					{ McpManager },
					{ setupApprovalListener },
					{ QuickActionHandler },
					{ InlineAISuggest },
					{ inlineDiffExtension },
					{ FrontmatterManager },
					{ AutocompleteHandler },
					{ buildInlineAutocompleteExtension },
					{ buildPromptBarExtension }
				]
			] = await Promise.all([
				initLocale(),
				Promise.all([
					import('./core/mcp/mcpManager'),
					import('./features/chat/utils/approvalListener'),
					import('./features/editor/quickActionHandler'),
					import('./features/editor/inlineSuggest'),
					import('./features/editor/diffExtension'),
					import('./features/frontmatter/frontmatterManager'),
					import('./features/editor/autocompleteHandler'),
					import('./features/editor/autocompleteExtension'),
					import('./features/editor/promptBarExtension')
				])
			]);

			// ── 비동기 초기화 중 플러그인이 언로드되었으면 이후 작업 중단
			if (this._unloaded) return;

			// ── 라이선스 백그라운드 재검증 (24시간 쿨다운)
			this.licenseManager.startBackgroundValidation();

			// ── 설정 마이그레이션 ──────────────────────────────────────────
			const needsSave = runMigrations(this);
			if (needsSave) {
				await this.settingsManager.saveSettings();
				if (this._unloaded) return;
			}

			// ── Approval Listener 초기화
			setupApprovalListener(this.app);

			// ── MCP 매니저 초기화 및 동기화
			this.mcpManager = new McpManager(this);
			this.mcpManager.syncServers().catch((err: unknown) => {
				debugLogger.logError(
					'mcp',
					normalizeError(err, `MCP sync failed on startup: ${err}`),
				);
				new Notice(t('uiMessages.mcpSyncError'));
			});

			// ── 퀵 액션 핸들러 및 커맨드/이벤트 등록
			this.quickActionHandler = new QuickActionHandler(this);
			this.commandManager.registerCommands();
			this.eventManager.registerEvents();
			if (canUseFeature('voice-note')) {
				void this.ensureVoiceNoteManager();
			}
			if (canUseFeature('vault-health')) {
				import('./features/health/healthReportPersistence')
					.then(({ hydrateHealthReportFromDisk }) => {
						if (!this._unloaded) {
							void hydrateHealthReportFromDisk(this);
						}
					})
					.catch(() => {
						// ignore health cache preload errors
					});
			}
			if (canUseProFeature('batch-studio')) {
				void this.ensureFolderWatchManager();
			}
			if (this.settings.skills?.enabled) {
				void this.ensureSkillManager();
			}
			if (this.settings.memory?.enabled) {
				void this.ensureMemoryManager();
			}
			this.unsubSplitEntitlement = entitlementStore.subscribe(() => {
				this.syncSplitEntitlement();
			});
			let lastObservedHealthProjectId = (this.settings?.projects?.activeProjectId ?? '')
				.trim()
				.replace(/[^a-zA-Z0-9_-]/g, '_');
			this.unsubHealthProject = activeProjectId.subscribe((rawId) => {
				const nextId = (rawId ?? '').trim().replace(/[^a-zA-Z0-9_-]/g, '_');
				if (nextId === lastObservedHealthProjectId) return;
				lastObservedHealthProjectId = nextId;
				if (!canUseFeature('vault-health') || this._unloaded) return;

				const healthState = getHealthState();
				if (healthState.report && healthState.reportProjectId !== nextId) {
					setHealthReport(null);
				}
				import('./features/health/healthReportPersistence')
					.then(({ hydrateHealthReportFromDisk }) => {
						if (!this._unloaded) {
							void hydrateHealthReportFromDisk(this);
						}
					})
					.catch(() => {
						// ignore health cache reload errors on project switch
					});
			});

			// ── 인라인 서제스트 및 Diff Extension 초기화
			this.registerEditorSuggest(new InlineAISuggest(this));
			this.registerEditorExtension(inlineDiffExtension);
			
			// ── 인라인 고스트 텍스트 자동완성 및 플로팅 즉석 프롬프트 바 초기화
			const autocompleteHandler = new AutocompleteHandler(this);
			this.registerEditorExtension(buildInlineAutocompleteExtension(autocompleteHandler));
			this.registerEditorExtension(buildPromptBarExtension(this));

			// ── 프론트매터 매니저 초기화
			this.frontmatterManager = new FrontmatterManager(this);
			this.frontmatterManager.registerIfEnabled();

			// ── 캔버스 매니저 초기화
			const { CanvasManager: RealCanvasManager } = await import('./features/canvas/canvasManager');
			if (this._unloaded) return;
			this.canvasManager = new RealCanvasManager(this);
			this.canvasManager.registerEvents();

			// debugMode ON이면 자동으로 패널 열기
			if (this.settings.misc.debugMode) {
				void activateView(this.app.workspace, DEBUG_VIEW_TYPE, false);
			}

			// RAG 워커 초기화
			if (this.settings.connections.ragEnabled) {
				if (Platform.isMobile && !isRagEffectiveOnCurrentPlatform(this.settings.connections)) {
					if (this.settings.connections.embedding.mode === 'auto' && this.isFirstRun) {
						new Notice(t('uiMessages.noticeMobileRag'), 10000);
					}
				} else {
					const emb = this.settings.connections.embedding;
					const customEmbProvider = emb.mode === 'custom'
						? findSupportedProvider(this.settings.connections.providers, emb.providerId)
						: undefined;
					const missingSyncedCloudKey = Boolean(
						Platform.isMobile &&
						emb.mode === 'custom' &&
						customEmbProvider &&
						customEmbProvider.type !== 'custom' &&
						!customEmbProvider.credential?.trim(),
					);
					if (missingSyncedCloudKey) {
						debugLogger.logSystem('rag', 'Skipping RAG startup init on mobile until synced cloud API key is configured locally.');
					} else {
						if (this.isFirstRun && !Platform.isMobile) {
							const noteCount = this.app.vault.getMarkdownFiles().length;
							if (noteCount > 10000) {
								new Notice(t('uiMessages.noticeLargeVault', { count: noteCount }), 10000);
							} else {
								new Notice(t('uiMessages.noticeIndexing'), 8000);
							}
						}
						import('./features/rag/ragInitializer').then(({ initEmbeddingWorker }) => {
							if (this._unloaded) return;
							initEmbeddingWorker(this, true, this.isFirstRun).catch((err) => {
								debugLogger.logError('rag', normalizeError(err, `RAG init fail: ${err}`));
							});
						}).catch((err) => {
							debugLogger.logError('rag', normalizeError(err, `ragInitializer import fail: ${err}`));
						});
					}
				}
			}
		});
	}

	onunload() {
		this._unloaded = true;
		registerProLicenseUiHandlers(null);
		resetProUpgradeModalCooldown();
		this.licenseManager?.destroy();
		this.unsubSplitEntitlement?.();
		this.unsubSplitEntitlement = null;
		this.unsubHealthProject?.();
		this.unsubHealthProject = null;
		abortActiveBatchRun();
		resetBatchStore();
		resetHealthStore();
		resetEntitlementState();
		if (this.ribbonEl) {
			this.removeRibbonButton(this.ribbonEl);
			this.ribbonEl = null;
		}
		if (this.graphRibbonEl) {
			this.removeRibbonButton(this.graphRibbonEl);
			this.graphRibbonEl = null;
		}
		if (this.batchRibbonEl) {
			this.removeRibbonButton(this.batchRibbonEl);
			this.batchRibbonEl = null;
		}
		if (this.voiceRibbonEl) {
			this.removeRibbonButton(this.voiceRibbonEl);
			this.voiceRibbonEl = null;
		}
		this.indexer?.destroy();
		this.embeddingWorker?.terminate();
		this.watchManager?.clearWatchEvents();
		this.frontmatterManager?.destroy();
		this.canvasManager?.destroy();
		this.voiceNoteManager?.destroy();
		this.voiceNoteManager = null;
		this.voiceManagerLoading = null;
		resetVoiceStore();
		this.folderWatchManager?.destroy();
		this.folderWatchManager = null;
		this.folderWatchLoading = null;
		if (this.skillRagReindexTimer !== null) {
			window.clearTimeout(this.skillRagReindexTimer);
			this.skillRagReindexTimer = null;
		}
		this.skillManager?.destroy();
		this.skillManager = null;
		this.skillManagerLoading = null;
		if (this.memoryRagReindexTimer !== null) {
			window.clearTimeout(this.memoryRagReindexTimer);
			this.memoryRagReindexTimer = null;
		}
		this.memoryManager?.destroy();
		this.memoryManager = null;
		this.memoryManagerLoading = null;
		resetBatchWatchStore();
		cleanupApprovalListener();
		void this.mcpManager?.destroy();
		// 프로젝트별 인덱서 캐시 정리
		import('./features/rag/projectIndexCache').then(({ projectIndexCache }) => {
			projectIndexCache.destroyAll();
		}).catch(() => { /* ignore */ });
		// Gemini Explicit 컨텍스트 캐시 정리
		import('./core/llm-providers/cloud/gemini-cache-manager').then(({ geminiContextCacheManager }) => {
			void geminiContextCacheManager.destroyAll();
		}).catch(() => { /* ignore */ });
	}

	// ─── Settings ───────────────────────────────────────────────────────

	async loadSettings() {
		await this.settingsManager.loadSettings();
	}

	async saveSettings() {
		await this.settingsManager.saveSettings();
	}

	refreshSettingTab(): void {
		if (
			this.settingTab &&
			this.settingTab.containerEl &&
			this.settingTab.containerEl.offsetParent !== null
		) {
			this.settingTab.refreshDisplay();
		}
	}

	/** 진행 중인 배치 실행을 즉시 중단합니다. */
	public abortActiveBatchRun(): void {
		abortActiveBatchRun();
	}

	/** Pro 권한 활성 시 SplitChatView를 1회 지연 등록 */
	private ensureSplitViewRegistered(): void {
		if (this.hasRegisteredSplitView) return;
		this.registerView(SPLIT_CHAT_VIEW_TYPE, (leaf) => new SplitChatView(leaf, this));
		this.hasRegisteredSplitView = true;
	}

	/** Pro 권한 활성 시 BatchStudioView를 1회 지연 등록 */
	private ensureBatchViewRegistered(): void {
		if (this.hasRegisteredBatchView) return;
		this.registerView(BATCH_STUDIO_VIEW_TYPE, (leaf) => new BatchStudioView(leaf, this));
		this.hasRegisteredBatchView = true;
	}

	/** 볼트 건강검진(VaultHealthView)을 1회 지연 등록 */
	private ensureHealthViewRegistered(): void {
		if (this.hasRegisteredHealthView) return;
		this.registerView(VAULT_HEALTH_VIEW_TYPE, (leaf) => new VaultHealthView(leaf, this));
		this.hasRegisteredHealthView = true;
	}

	/** Pro 권한('voice-note') 활성 시 VoiceNoteManager를 1회 지연 로드하여 초기화 */
	public async ensureVoiceNoteManager(): Promise<VoiceNoteManager | null> {
		if (!canUseFeature('voice-note') || this._unloaded) return null;
		if (this.voiceNoteManager) return this.voiceNoteManager;
		if (this.voiceManagerLoading) return this.voiceManagerLoading;

		this.voiceManagerLoading = (async () => {
			try {
				const { VoiceNoteManager: RealVoiceManager } = await import('./features/voice/voiceManager');
				if (this._unloaded || !canUseFeature('voice-note')) {
					return null;
				}
				const manager = new RealVoiceManager(this);
				await manager.init();
				if (this._unloaded || !canUseFeature('voice-note')) {
					manager.destroy();
					return null;
				}
				this.voiceNoteManager = manager;
				return manager;
			} finally {
				this.voiceManagerLoading = null;
			}
		})();

		return this.voiceManagerLoading;
	}

	/** Pro 권한('batch-studio') 활성 시 FolderWatchManager를 1회 지연 로드하여 초기화 */
	public async ensureFolderWatchManager(): Promise<FolderWatchManager | null> {
		if (!canUseProFeature('batch-studio') || this._unloaded) return null;
		if (this.folderWatchManager) return this.folderWatchManager;
		if (this.folderWatchLoading) return this.folderWatchLoading;

		this.folderWatchLoading = (async () => {
			try {
				const { FolderWatchManager: RealFolderWatchManager } = await import(
					'./features/batch/watch/folderWatchManager'
				);
				if (this._unloaded || !canUseProFeature('batch-studio')) {
					return null;
				}
				const manager = new RealFolderWatchManager(this);
				manager.init();
				if (this._unloaded || !canUseProFeature('batch-studio')) {
					manager.destroy();
					return null;
				}
				this.folderWatchManager = manager;
				return manager;
			} finally {
				this.folderWatchLoading = null;
			}
		})();

		return this.folderWatchLoading;
	}

	/** Agent Skills 활성화 시 SkillManager를 1회 지연 로드하여 초기화 */
	public async ensureSkillManager(): Promise<SkillManager | null> {
		if (!this.settings.skills?.enabled || this._unloaded) return null;
		if (this.skillManager) return this.skillManager;
		if (this.skillManagerLoading) return this.skillManagerLoading;

		this.skillManagerLoading = (async () => {
			try {
				const { SkillManager: RealSkillManager } = await import(
					'./core/skills/skillManager'
				);
				if (this._unloaded || !this.settings.skills?.enabled) {
					return null;
				}
				const manager = new RealSkillManager(this);
				manager.init();
				if (this._unloaded || !this.settings.skills?.enabled) {
					manager.destroy();
					return null;
				}
				this.skillManager = manager;
				return manager;
			} finally {
				this.skillManagerLoading = null;
			}
		})();

		return this.skillManagerLoading;
	}

	/**
	 * Agent Skills 폴더 경로 또는 활성화 상태 변경 시 RAG 제외 경로를 즉시 동기화하고,
	 * 자동 동기화 모드에서는 디바운스 후 증분 인덱싱을 실행합니다.
	 */
	public syncSkillExcludedPathsToRag(): void {
		const skillPaths = getEffectiveSkillExcludedPaths(this.settings.skills);
		this.indexer?.setSkillExcludedPaths(skillPaths);

		void import('./features/rag/projectIndexCache')
			.then(({ projectIndexCache }) => {
				projectIndexCache.updateSkillExcludedPaths(skillPaths);
			})
			.catch(() => {
				// RAG 모듈 미로드 상태는 무시
			});

		if (!this.settings.connections?.ragEnabled || !this.indexer) {
			return;
		}
		if (this.settings.rag?.syncMode === 'manual') {
			return;
		}

		if (this.skillRagReindexTimer !== null) {
			window.clearTimeout(this.skillRagReindexTimer);
		}
		this.skillRagReindexTimer = window.setTimeout(() => {
			this.skillRagReindexTimer = null;
			if (this._unloaded) return;
			const indexer = this.indexer;
			if (!indexer || indexer.isDestroyed) return;
			void indexer.updateIndex().catch((err: unknown) => {
				debugLogger.logError(
					'rag',
					normalizeError(err, `스킬 경로 변경 후 재인덱싱 실패: ${err}`),
				);
			});
		}, 1500);
	}

	/** 크로스세션 장기메모리 활성화 시 MemoryManager를 1회 지연 로드하여 초기화 */
	public async ensureMemoryManager(): Promise<MemoryManager | null> {
		if (!this.settings.memory?.enabled || this._unloaded) return null;
		if (this.memoryManager) return this.memoryManager;
		if (this.memoryManagerLoading) return this.memoryManagerLoading;

		this.memoryManagerLoading = (async () => {
			try {
				const { MemoryManager: RealMemoryManager } = await import(
					'./core/memory/memoryManager'
				);
				if (this._unloaded || !this.settings.memory?.enabled) {
					return null;
				}
				const manager = new RealMemoryManager(this);
				manager.init();
				if (this._unloaded || !this.settings.memory?.enabled) {
					manager.destroy();
					return null;
				}
				this.memoryManager = manager;
				return manager;
			} finally {
				this.memoryManagerLoading = null;
			}
		})();

		return this.memoryManagerLoading;
	}

	/**
	 * 장기메모리 폴더 경로 또는 활성화 상태 변경 시 RAG 제외 경로를 즉시 동기화하고,
	 * 자동 동기화 모드에서는 디바운스 후 증분 인덱싱을 실행합니다.
	 */
	public syncMemoryExcludedPathsToRag(): void {
		const memoryPaths = getEffectiveMemoryExcludedPaths(this.settings.memory);
		this.indexer?.setMemoryExcludedPaths(memoryPaths);

		void import('./features/rag/projectIndexCache')
			.then(({ projectIndexCache }) => {
				projectIndexCache.updateMemoryExcludedPaths(memoryPaths);
			})
			.catch(() => {
				// RAG 모듈 미로드 상태는 무시
			});

		if (!this.settings.connections?.ragEnabled || !this.indexer) {
			return;
		}
		if (this.settings.rag?.syncMode === 'manual') {
			return;
		}

		if (this.memoryRagReindexTimer !== null) {
			window.clearTimeout(this.memoryRagReindexTimer);
		}
		this.memoryRagReindexTimer = window.setTimeout(() => {
			this.memoryRagReindexTimer = null;
			if (this._unloaded) return;
			const indexer = this.indexer;
			if (!indexer || indexer.isDestroyed) return;
			void indexer.updateIndex().catch((err: unknown) => {
				debugLogger.logError(
					'rag',
					normalizeError(err, `메모리 경로 변경 후 재인덱싱 실패: ${err}`),
				);
			});
		}, 1500);
	}

	/** 런타임 권한 변경 시 View·커맨드 등록/해제 동기화 */
	private syncSplitEntitlement(): void {
		if (canUseFeature('split-chat')) {
			this.ensureSplitViewRegistered();
		} else {
			closeView(this.app.workspace, SPLIT_CHAT_VIEW_TYPE);
		}

		if (canUseFeature('batch-studio')) {
			this.ensureBatchViewRegistered();
		} else {
			abortActiveBatchRun();
			resetBatchStore();
			closeView(this.app.workspace, BATCH_STUDIO_VIEW_TYPE);
		}

		if (canUseFeature('vault-health')) {
			this.ensureHealthViewRegistered();
		} else {
			resetHealthStore();
			closeView(this.app.workspace, VAULT_HEALTH_VIEW_TYPE);
		}

		if (canUseProFeature('batch-studio')) {
			void this.ensureFolderWatchManager();
		} else {
			this.folderWatchManager?.destroy();
			this.folderWatchManager = null;
			this.folderWatchLoading = null;
			resetBatchWatchStore();
		}

		if (canUseFeature('voice-note')) {
			void this.ensureVoiceNoteManager();
		} else {
			this.voiceNoteManager?.destroy();
			this.voiceNoteManager = null;
			this.voiceManagerLoading = null;
			resetVoiceStore();
		}

		this.commandManager.syncProCommands();
		this.updateRibbonIcon();
	}

	// ─── Locales ────────────────────────────────────────────────────────

	refreshLocales(): void {
		this.updateRibbonIcon();
		for (const type of [CHAT_VIEW_TYPE, GRAPH_VIEW_TYPE, DEBUG_VIEW_TYPE, SPLIT_CHAT_VIEW_TYPE, BATCH_STUDIO_VIEW_TYPE, VAULT_HEALTH_VIEW_TYPE]) {
			const leaves = this.app.workspace.getLeavesOfType(type);
			leaves.forEach((leaf) => {
				const view = leaf.view;
				if (typeof view.getDisplayText === 'function') {
					const newTitle = view.getDisplayText();
					const tabHeaderInnerTitleEl = (leaf as unknown as { tabHeaderInnerTitleEl?: HTMLElement }).tabHeaderInnerTitleEl;
					if (tabHeaderInnerTitleEl) tabHeaderInnerTitleEl.innerText = newTitle;
				}
			});
		}
	}

	// ─── Ribbon Icon ────────────────────────────────────────────────────

	private cleanupLegacyRibbonItems(): void {
		try {
			const ribbon = (this.app.workspace as unknown as {
				leftRibbon?: {
					items?: Array<{ id: string; buttonEl?: HTMLElement }>;
					removeRibbonAction?: (id: string) => void;
					onChange?: (save: boolean) => void;
				};
			}).leftRibbon;
			if (ribbon && Array.isArray(ribbon.items)) {
				let changed = false;
				for (let i = ribbon.items.length - 1; i >= 0; i--) {
					const item = ribbon.items[i];
					if (item && item.id.startsWith(`${this.manifest.id}:`)) {
						item.buttonEl?.detach();
						if (typeof ribbon.removeRibbonAction === 'function' && item.id) {
							ribbon.removeRibbonAction(item.id);
						}
						const remainingIdx = ribbon.items.indexOf(item);
						if (remainingIdx !== -1) {
							ribbon.items.splice(remainingIdx, 1);
						}
						changed = true;
					}
				}
				if (changed) {
					ribbon.onChange?.(false);
				}
			}
			if (typeof document !== 'undefined') {
				document
					.querySelectorAll<HTMLElement>(".side-dock-ribbon-action[aria-label*='Lumina']")
					.forEach((el) => el.detach());
			}
		} catch {
			// ignore leftRibbon not ready
		}
	}

	private removeRibbonButton(buttonEl: HTMLElement | null): void {
		if (!buttonEl) return;
		try {
			const ribbon = (this.app.workspace as unknown as {
				leftRibbon?: {
					items?: Array<{ id: string; buttonEl?: HTMLElement }>;
					removeRibbonAction?: (id: string) => void;
					onChange?: (save: boolean) => void;
				};
			}).leftRibbon;
			if (ribbon && Array.isArray(ribbon.items)) {
				const idx = ribbon.items.findIndex((item) => item.buttonEl === buttonEl);
				if (idx !== -1) {
					const item = ribbon.items[idx];
					if (typeof ribbon.removeRibbonAction === 'function' && item.id) {
						ribbon.removeRibbonAction(item.id);
					}
					const remainingIdx = ribbon.items.indexOf(item);
					if (remainingIdx !== -1) {
						ribbon.items.splice(remainingIdx, 1);
					}
					ribbon.onChange?.(false);
				}
			}
		} catch (e) {
			debugLogger.logDebug('main', `Failed to remove ribbon action cleanly: ${e}`);
		}
		buttonEl.detach();
	}

	updateRibbonIcon(): void {
		// 1. Chat Ribbon Icon
		if (this.settings.misc.showRibbonIcon) {
			if (!this.ribbonEl) {
				this.ribbonEl = this.addRibbonIcon('message-circle', t('uiMessages.ribbonTitle'), () => {
					void activateView(this.app.workspace, CHAT_VIEW_TYPE);
				});
			} else {
				this.ribbonEl.setAttribute('aria-label', t('uiMessages.ribbonTitle'));
			}
		} else {
			if (this.ribbonEl) {
				this.removeRibbonButton(this.ribbonEl);
				this.ribbonEl = null;
			}
		}

		// 2. Graph Ribbon Icon
		if (this.settings.misc.showGraphRibbonIcon) {
			if (!this.graphRibbonEl) {
				this.graphRibbonEl = this.addRibbonIcon('network', t('graph.title'), () => {
					void activateMainView(this.app.workspace, GRAPH_VIEW_TYPE);
				});
			} else {
				this.graphRibbonEl.setAttribute('aria-label', t('graph.title'));
			}
		} else {
			if (this.graphRibbonEl) {
				this.removeRibbonButton(this.graphRibbonEl);
				this.graphRibbonEl = null;
			}
		}

		// 2-1. Batch Studio Ribbon Icon (접근 권한 활성 + 사용자 토글 ON 시 노출)
		const showBatchRibbon =
			canUseFeature('batch-studio') && (this.settings?.misc?.showBatchRibbonIcon ?? false);
		if (showBatchRibbon) {
			if (!this.batchRibbonEl) {
				this.batchRibbonEl = this.addRibbonIcon(
					'lumina-batch-studio',
					t('batchStudio.title'),
					() => {
						if (!canUseFeature('batch-studio')) return;
						void activateMainView(this.app.workspace, BATCH_STUDIO_VIEW_TYPE);
					},
				);
			} else {
				this.batchRibbonEl.setAttribute('aria-label', t('batchStudio.title'));
			}
		} else {
			if (this.batchRibbonEl) {
				this.removeRibbonButton(this.batchRibbonEl);
				this.batchRibbonEl = null;
			}
		}

		// 3. Voice-to-Note Ribbon Icon (Pro 권한 활성 시에만 노출)
		const showVoiceRibbon =
			canUseFeature('voice-note') && (this.settings?.voiceNote?.showRibbonIcon ?? true);
		if (showVoiceRibbon) {
			if (!this.voiceRibbonEl) {
				this.voiceRibbonEl = this.addRibbonIcon(
					'lumina-voice-note',
					t('voiceNote.cmdToggleRecord'),
					() => {
						if (!canUseFeature('voice-note')) return;
						void this.ensureVoiceNoteManager().then((manager) => {
							void manager?.toggleRecording();
						});
					},
				);
			} else {
				this.voiceRibbonEl.setAttribute('aria-label', t('voiceNote.cmdToggleRecord'));
			}
		} else {
			if (this.voiceRibbonEl) {
				this.removeRibbonButton(this.voiceRibbonEl);
				this.voiceRibbonEl = null;
			}
		}
	}
}