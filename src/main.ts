import { Notice, Platform, Plugin } from 'obsidian';
import { get } from 'svelte/store';
// Note: LuminaSettingTab is no longer imported statically to improve startup time.
import { ChatView, CHAT_VIEW_TYPE } from './features/chat/chatView';
import { DebugView, DEBUG_VIEW_TYPE } from './features/debug/debugView';
import { GraphView, GRAPH_VIEW_TYPE } from './features/graph/graphView';
import { SplitChatView, SPLIT_CHAT_VIEW_TYPE } from './features/chat/split/splitChatView';
import { BatchStudioView, BATCH_STUDIO_VIEW_TYPE } from './features/batch/batchStudioView';
import { VaultHealthView, VAULT_HEALTH_VIEW_TYPE } from './features/health/vaultHealthView';
import { SourceCaptureView, SOURCE_CAPTURE_VIEW_TYPE } from './features/capture/ui/SourceCaptureView';
import { DeepResearchView, DEEP_RESEARCH_VIEW_TYPE } from './features/research/ui/DeepResearchView';
import { DailyHubView, DAILY_HUB_VIEW_TYPE } from './features/daily/ui/DailyHubView';
import { VoiceStudioView, VOICE_STUDIO_VIEW_TYPE } from './features/voice/ui/VoiceStudioView';
import { abortActiveBatchRun, handleBatchProDowngrade } from './features/batch/batchController';
import { resetBatchStore } from './core/store/batchStore';
import { resetBatchWatchStore } from './core/store/batchWatchStore';
import { resetHealthStore, getHealthState, setHealthReport } from './core/store/healthStore';
import { activeProjectId } from './core/store/projectStore';
import type { WebSearchConnectionTestResult, WebSearchProviderConfig } from './shared/types/settings.types';
import type { LuminaSettings } from './core/settings/settings.types';
import { LazyLuminaSettingTab } from './core/settings/lazySettingTab';
import type { EmbeddingWorkerBridge } from './features/rag/workerBridge';
import type { VaultIndexer } from './features/rag/indexer';
import { RagExcludedPathSyncer } from './features/rag/excludedPathSync';
import { loadSystemLocaleCache } from './shared/locales/translator';
import { ensureEnLocaleLoaded, setLanguage, t } from './shared/locales/helpers';
import { debugLogger } from './shared/debugLogger';
import { registerLuminaIcons } from './shared/icons';
import { normalizeError } from './shared/utils/errorUtils';
import { openSettingsTab } from './shared/utils/openSettingsTab';
import { validateCaptureUriUrl } from './shared/utils/captureUriUtils';
import { LazyManagerSlot } from './shared/utils/lazyManagerSlot';
import {
	registerProLicenseUiHandlers,
	resetProUpgradeModalCooldown,
} from './shared/utils/proUpgradeModal';
import { findSupportedProvider, isRagEffectiveOnCurrentPlatform } from './shared/utils/modelUtils';
import { runMigrations, migrateRemovedProviders } from './core/settings/migrations';
import { activateView, closeView } from './core/views/viewHelper';
import { RibbonManager } from './core/views/ribbonManager';
import {
	canUseFeature,
	canUseProFeature,
	entitlementStore,
	initEntitlementStore,
	isProActive,
	resetEntitlementState,
} from './core/store/entitlementStore';
import { LicenseManager } from './core/license/licenseManager';
import { clearPendingWebGpuGuards } from './core/inference/webgpuGuard';
import { resetVoiceStore } from './core/store/voiceStore';
import { resetCaptureStore } from './core/store/captureStore';
import { resetResearchStore, sanitizeResearchStoreForFree } from './core/store/researchStore';
import { resetDailyRollupToFreeRange, resetDailyStore } from './core/store/dailyStore';
import { cleanupApprovalListener } from './features/chat/utils/approvalListener';
import { clearTurnAttachmentSnapshotCache } from './features/chat/utils/contextBuilder';
import { SettingsManager } from './core/settings/settingsManager';
import { CommandManager } from './core/commands/commandManager';
import { EventManager } from './core/events/eventManager';
import { RagWatchManager } from './features/rag/watchManager';
import { projectIndexCache } from './features/rag/projectIndexCache';
import { geminiContextCacheManager } from './core/llm-providers/cloud/gemini-cache-manager';
import { nativeRerankFallbackCache } from './core/llm-providers/rerank-fallback';
import {
	registerProToolHandlers,
	resetRegisteredProToolHandlers,
} from './core/mcp/server/handlerRegistry';

import type { McpManager } from './core/mcp/mcpManager';
import type { QuickActionHandler } from './features/editor/quickActionHandler';
import type { FrontmatterManager } from './features/frontmatter/frontmatterManager';
import type { CanvasManager } from './features/canvas/canvasManager';
import type { VoiceNoteManager } from './features/voice/voiceManager';
import type { FolderWatchManager } from './features/batch/watch/folderWatchManager';
import type { SkillManager } from './core/skills/skillManager';
import type { MemoryManager } from './core/memory/memoryManager';
import type { SourceCaptureManager } from './features/capture/captureManager';
import type { DeepResearchManager } from './features/research/researchManager';
import type { DailyNoteManager } from './features/daily/dailyNoteManager';

export default class LuminaPlugin extends Plugin {
	settings!: LuminaSettings;
	embeddingWorker: EmbeddingWorkerBridge | null = null;
	indexer: VaultIndexer | null = null;
	mcpManager!: McpManager;
	isFirstRun: boolean = false;
	public settingTab: LazyLuminaSettingTab | null = null;
	public frontmatterManager!: FrontmatterManager;
	public quickActionHandler!: QuickActionHandler;
	public canvasManager?: CanvasManager;
	public voiceNoteManager: VoiceNoteManager | null = null;
	public folderWatchManager: FolderWatchManager | null = null;
	public skillManager: SkillManager | null = null;
	public memoryManager: MemoryManager | null = null;
	public sourceCaptureManager: SourceCaptureManager | null = null;
	public deepResearchManager: DeepResearchManager | null = null;
	public dailyNoteManager: DailyNoteManager | null = null;

	/** 플러그인 언로드 여부 — 비동기 초기화 중 언로드되면 MCP 생성을 건너뛰기 위한 플래그 */
	private _unloaded = false;
	private hasRegisteredSplitView = false;
	private hasRegisteredBatchView = false;
	private hasRegisteredHealthView = false;
	private hasRegisteredCaptureView = false;
	private hasRegisteredResearchView = false;
	private hasRegisteredDailyView = false;
	private hasRegisteredVoiceView = false;
	private unsubSplitEntitlement: (() => void) | null = null;
	private unsubHealthProject: (() => void) | null = null;

	/** 지연 로드 매니저 슬롯 (외부 null 초기화와의 동기화를 위해 기존 public 필드를 직접 참조) */
	private readonly voiceManagerSlot = new LazyManagerSlot<VoiceNoteManager>({
		canLoad: () => canUseFeature('voice-note') && !this._unloaded,
		getInstance: () => this.voiceNoteManager,
		setInstance: (manager) => {
			this.voiceNoteManager = manager;
		},
		importFactory: async () => {
			const { VoiceNoteManager: RealVoiceManager } = await import('./features/voice/voiceManager');
			return () => new RealVoiceManager(this);
		},
		init: (manager) => manager.init(),
	});

	private readonly folderWatchSlot = new LazyManagerSlot<FolderWatchManager>({
		canLoad: () => canUseProFeature('batch-studio') && !this._unloaded,
		getInstance: () => this.folderWatchManager,
		setInstance: (manager) => {
			this.folderWatchManager = manager;
		},
		importFactory: async () => {
			const { FolderWatchManager: RealFolderWatchManager } = await import(
				'./features/batch/watch/folderWatchManager'
			);
			return () => new RealFolderWatchManager(this);
		},
		init: (manager) => manager.init(),
	});

	private readonly skillManagerSlot = new LazyManagerSlot<SkillManager>({
		canLoad: () => Boolean(this.settings.skills?.enabled) && !this._unloaded,
		getInstance: () => this.skillManager,
		setInstance: (manager) => {
			this.skillManager = manager;
		},
		importFactory: async () => {
			const { SkillManager: RealSkillManager } = await import('./core/skills/skillManager');
			return () => new RealSkillManager(this);
		},
		init: (manager) => manager.init(),
	});

	private readonly memoryManagerSlot = new LazyManagerSlot<MemoryManager>({
		canLoad: () => Boolean(this.settings.memory?.enabled) && !this._unloaded,
		getInstance: () => this.memoryManager,
		setInstance: (manager) => {
			this.memoryManager = manager;
		},
		importFactory: async () => {
			const { MemoryManager: RealMemoryManager } = await import('./core/memory/memoryManager');
			return () => new RealMemoryManager(this);
		},
		init: (manager) => manager.init(),
	});

	private readonly sourceCaptureSlot = new LazyManagerSlot<SourceCaptureManager>({
		canLoad: () => canUseFeature('source-capture') && !this._unloaded,
		getInstance: () => this.sourceCaptureManager,
		setInstance: (manager) => {
			this.sourceCaptureManager = manager;
		},
		importFactory: async () => {
			const { SourceCaptureManager: RealSourceCaptureManager } = await import(
				'./features/capture/captureManager'
			);
			return () => new RealSourceCaptureManager(this);
		},
		init: (manager) => manager.init(),
	});

	private readonly deepResearchSlot = new LazyManagerSlot<DeepResearchManager>({
		canLoad: () => canUseFeature('deep-research') && !this._unloaded,
		getInstance: () => this.deepResearchManager,
		setInstance: (manager) => {
			this.deepResearchManager = manager;
		},
		importFactory: async () => {
			const { DeepResearchManager: RealDeepResearchManager } = await import(
				'./features/research/researchManager'
			);
			return () => new RealDeepResearchManager(this);
		},
		init: (manager) => manager.init(),
	});

	private readonly dailyNoteManagerSlot = new LazyManagerSlot<DailyNoteManager>({
		canLoad: () => canUseFeature('daily-note') && !this._unloaded,
		getInstance: () => this.dailyNoteManager,
		setInstance: (manager) => {
			this.dailyNoteManager = manager;
		},
		importFactory: async () => {
			const { DailyNoteManager: RealDailyNoteManager } = await import(
				'./features/daily/dailyNoteManager'
			);
			return () => new RealDailyNoteManager(this);
		},
		init: (manager) => manager.init(),
	});

	/** 플러그인이 언로드 과정에 있는지 반환 */
	get isUnloaded(): boolean {
		return this._unloaded;
	}

	/** E2E 테스트 호환용 리본 엘리먼트 접근자 */
	get ribbonEl(): HTMLElement | null {
		return this.ribbonManager?.ribbonEl ?? null;
	}

	get graphRibbonEl(): HTMLElement | null {
		return this.ribbonManager?.graphRibbonEl ?? null;
	}

	get batchRibbonEl(): HTMLElement | null {
		return this.ribbonManager?.batchRibbonEl ?? null;
	}

	get voiceRibbonEl(): HTMLElement | null {
		return this.ribbonManager?.voiceRibbonEl ?? null;
	}

	get captureRibbonEl(): HTMLElement | null {
		return this.ribbonManager?.captureRibbonEl ?? null;
	}

	get deepResearchRibbonEl(): HTMLElement | null {
		return this.ribbonManager?.deepResearchRibbonEl ?? null;
	}

	get dailyNoteRibbonEl(): HTMLElement | null {
		return this.ribbonManager?.dailyNoteRibbonEl ?? null;
	}

	// Managers
	public settingsManager!: SettingsManager;
	public commandManager!: CommandManager;
	private eventManager!: EventManager;
	public watchManager!: RagWatchManager;
	public licenseManager!: LicenseManager;
	private ribbonManager!: RibbonManager;
	private ragExcludedPathSyncer!: RagExcludedPathSyncer;

	// ─── Lifecycle ───────────────────────────────────────────────────────

	async onload() {
		// ── 매니저 초기화 ───────────────────────────────────────────────
		initEntitlementStore();
		this.settingsManager = new SettingsManager(this);
		this.commandManager = new CommandManager(this);
		this.eventManager = new EventManager(this);
		this.watchManager = new RagWatchManager(this);
		this.ribbonManager = new RibbonManager(this);
		this.ragExcludedPathSyncer = new RagExcludedPathSyncer(this);

		// ── 커스텀 아이콘 등록 ──────────────────────────────────────────
		registerLuminaIcons();

		// 프로덕션 번들에서 압축된 en.json을 마이그레이션·시크릿 경고·리본/커맨드 등록 전에 1회 해제
		await ensureEnLocaleLoaded();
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
			getRegularPrice: () => this.licenseManager.getRegularPrice(),
			activateKey: (key) => this.licenseManager.activate(key),
			isProActive: () => get(isProActive),
			openLicenseSettings: () => {
				this.settingTab?.navigateTo('misc', '.lumina-license-section');
				openSettingsTab(this.app, this.manifest.id);
			},
		});

		// 이전 세션이나 비정상 언로드로 남은 고아 리본 항목 정리
		this.ribbonManager.cleanupLegacyRibbonItems();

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
		if (canUseFeature('source-capture')) {
			this.ensureCaptureViewRegistered();
		}
		if (canUseFeature('deep-research')) {
			this.ensureResearchViewRegistered();
		}
		if (canUseFeature('daily-note')) {
			this.ensureDailyViewRegistered();
		}
		if (canUseFeature('voice-note')) {
			this.ensureVoiceViewRegistered();
		}

		// ── 리본 아이콘 ────────────────────────────────────────────────
		this.updateRibbonIcon();

		// ── Pro MCP 툴 지연 핸들러 등록 (core → features 역방향 참조 방지) ──
		registerProToolHandlers({
			get_vault_health_summary: async (args, ctx, pathGuard) => {
				const { getVaultHealthSummaryHandler } = await import('./features/health/mcp/proHealthHandlers');
				return getVaultHealthSummaryHandler(args, ctx, pathGuard);
			},
			query_vault_health_issues: async (args, ctx, pathGuard) => {
				const { queryVaultHealthIssuesHandler } = await import('./features/health/mcp/proHealthHandlers');
				return queryVaultHealthIssuesHandler(args, ctx, pathGuard);
			},
			get_broken_link_candidates: async (args, ctx, pathGuard) => {
				const { getBrokenLinkCandidatesHandler } = await import('./features/health/mcp/proHealthHandlers');
				return getBrokenLinkCandidatesHandler(args, ctx, pathGuard);
			},
			get_orphan_link_suggestions: async (args, ctx, pathGuard) => {
				const { getOrphanLinkSuggestionsHandler } = await import('./features/health/mcp/proHealthHandlers');
				return getOrphanLinkSuggestionsHandler(args, ctx, pathGuard);
			},
			extract_source_content: async (args, ctx, pathGuard) => {
				const { extractSourceContentHandler } = await import('./features/capture/mcp/proCaptureHandlers');
				return extractSourceContentHandler(args, ctx, pathGuard);
			},
			capture_sources_to_note: async (args, ctx, pathGuard) => {
				const { captureSourcesToNoteHandler } = await import('./features/capture/mcp/proCaptureHandlers');
				return captureSourcesToNoteHandler(args, ctx, pathGuard);
			},
			transcribe_audio_to_note: async (args, ctx, pathGuard) => {
				const { transcribeAudioToNoteHandler } = await import('./features/voice/mcp/proVoiceHandlers');
				return transcribeAudioToNoteHandler(args, ctx, pathGuard);
			},
			list_pending_voice_notes: async (args, ctx, pathGuard) => {
				const { listPendingVoiceNotesHandler } = await import('./features/voice/mcp/proVoiceHandlers');
				return listPendingVoiceNotesHandler(args, ctx, pathGuard);
			},
			get_semantic_neighbors: async (args, ctx, pathGuard) => {
				const { getSemanticNeighborsHandler } = await import('./features/graph/mcp/proGraphHandlers');
				return getSemanticNeighborsHandler(args, ctx, pathGuard);
			},
			export_semantic_graph_canvas: async (args, ctx, pathGuard) => {
				const [{ createExportSemanticGraphCanvasHandler }, { buildGraphData }] = await Promise.all([
					import('./features/canvas/mcp/proCanvasHandlers'),
					import('./features/graph/graphDataBuilder'),
				]);
				const handler = createExportSemanticGraphCanvasHandler(buildGraphData);
				return handler(args, ctx, pathGuard);
			},
			normalize_tag_group: async (args, ctx, pathGuard) => {
				const { normalizeTagGroupHandler } = await import('./features/health/mcp/proHealthHealingHandlers');
				return normalizeTagGroupHandler(args, ctx, pathGuard);
			},
			fix_broken_links: async (args, ctx, pathGuard) => {
				const { fixBrokenLinksHandler } = await import('./features/health/mcp/proHealthHealingHandlers');
				return fixBrokenLinksHandler(args, ctx, pathGuard);
			},
			merge_duplicate_notes: async (args, ctx, pathGuard) => {
				const { mergeDuplicateNotesHandler } = await import('./features/health/mcp/proHealthHealingHandlers');
				return mergeDuplicateNotesHandler(args, ctx, pathGuard);
			},
			collect_research_evidence: async (args, ctx, pathGuard) => {
				const { collectEvidenceHandler } = await import('./features/research/mcp/proResearchHandlers');
				return collectEvidenceHandler(args, ctx, pathGuard);
			},
			finalize_research_report: async (args, ctx, pathGuard) => {
				const { finalizeReportHandler } = await import('./features/research/mcp/proResearchHandlers');
				return finalizeReportHandler(args, ctx, pathGuard);
			},
			run_deep_research: async (args, ctx, pathGuard) => {
				const { runDeepResearchHandler } = await import('./features/research/mcp/proResearchHandlers');
				return runDeepResearchHandler(args, ctx, pathGuard);
			},
			list_research_sessions: async (args, ctx, pathGuard) => {
				const { listResearchSessionsHandler } = await import('./features/research/mcp/proResearchHandlers');
				return listResearchSessionsHandler(args, ctx, pathGuard);
			},
			get_research_session: async (args, ctx, pathGuard) => {
				const { getResearchSessionHandler } = await import('./features/research/mcp/proResearchHandlers');
				return getResearchSessionHandler(args, ctx, pathGuard);
			},
			plan_deep_research: async (args, ctx, pathGuard) => {
				const { planDeepResearchHandler } = await import('./features/research/mcp/proResearchHandlers');
				return planDeepResearchHandler(args, ctx, pathGuard);
			},
			run_daily_briefing: async (args, ctx, pathGuard) => {
				const { runDailyBriefingHandler } = await import('./features/daily/mcp/proDailyHandlers');
				return runDailyBriefingHandler(args, ctx, pathGuard);
			},
			run_periodic_rollup: async (args, ctx, pathGuard) => {
				const { runPeriodicRollupHandler } = await import('./features/daily/mcp/proDailyHandlers');
				return runPeriodicRollupHandler(args, ctx, pathGuard);
			},
		});

		// ── 설정 탭 (Lazy Wrapper 등록) ─────────────────────────────────
		this.settingTab = new LazyLuminaSettingTab(this.app, this);
		this.addSettingTab(this.settingTab);

		// ── Obsidian URI 프로토콜 핸들러 (obsidian://lumina-capture) ────
		this.registerObsidianProtocolHandler('lumina-capture', (params) => {
			void this.handleCaptureProtocol(params);
		});

		// ── 지연 초기화 (onLayoutReady) ──────────────────────────────────
		this.app.workspace.onLayoutReady(() => this.initOnLayoutReady());
	}

	onunload() {
		this._unloaded = true;
		resetRegisteredProToolHandlers();
		registerProLicenseUiHandlers(null);
		resetProUpgradeModalCooldown();
		this.licenseManager?.destroy();
		this.eventManager?.destroy();
		this.unsubSplitEntitlement?.();
		this.unsubSplitEntitlement = null;
		this.unsubHealthProject?.();
		this.unsubHealthProject = null;
		abortActiveBatchRun();
		resetBatchStore();
		resetHealthStore();
		resetEntitlementState();
		this.ribbonManager?.destroy();
		this.indexer?.destroy();
		this.embeddingWorker?.terminate();
		clearPendingWebGpuGuards(this.app);
		this.watchManager?.clearWatchEvents();
		this.frontmatterManager?.destroy();
		this.canvasManager?.destroy();
		this.voiceManagerSlot.destroy();
		resetVoiceStore();
		this.folderWatchSlot.destroy();
		this.ragExcludedPathSyncer?.destroy();
		this.skillManagerSlot.destroy();
		this.memoryManagerSlot.destroy();
		this.sourceCaptureSlot.destroy();
		resetCaptureStore();
		this.deepResearchSlot.destroy();
		resetResearchStore();
		this.dailyNoteManagerSlot.destroy();
		resetDailyStore();
		resetBatchWatchStore();
		cleanupApprovalListener();
		void this.mcpManager?.destroy();
		// 프로젝트별 인덱서 캐시 정리
		projectIndexCache.destroyAll();
		// Gemini Explicit 컨텍스트 캐시 정리
		void geminiContextCacheManager.destroyAll();
		// 세션 턴 첨부 스냅샷 캐시 정리
		clearTurnAttachmentSnapshotCache();
		// 네이티브 rerank 미지원 엔드포인트 세션 캐시 정리
		nativeRerankFallbackCache.clear();
	}

	// ─── Startup Helpers ────────────────────────────────────────────────

	/** 시스템 또는 사용자 설정 언어를 비동기로 적용하고 뷰 타이틀을 갱신합니다. */
	private async initLocale(): Promise<void> {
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
	}

	/** 워크스페이스 레이아웃 준비 완료 후 무거운 도메인 모듈과 이벤트를 지연 초기화합니다. */
	private async initOnLayoutReady(): Promise<void> {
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
				{ buildPromptBarExtension },
			],
		] = await Promise.all([
			this.initLocale(),
			Promise.all([
				import('./core/mcp/mcpManager'),
				import('./features/chat/utils/approvalListener'),
				import('./features/editor/quickActionHandler'),
				import('./features/editor/inlineSuggest'),
				import('./features/editor/diffExtension'),
				import('./features/frontmatter/frontmatterManager'),
				import('./features/editor/autocompleteHandler'),
				import('./features/editor/autocompleteExtension'),
				import('./features/editor/promptBarExtension'),
			]),
		]);

		// 비동기 초기화 중 플러그인이 언로드되었으면 이후 작업 중단
		if (this._unloaded) return;

		// 라이선스 백그라운드 재검증 (24시간 쿨다운)
		this.licenseManager.startBackgroundValidation();

		// 설정 마이그레이션
		const needsSave = runMigrations(this);
		if (needsSave) {
			await this.settingsManager.saveSettings();
			if (this._unloaded) return;
		}

		// Approval Listener 초기화
		setupApprovalListener(this.app);

		// MCP 매니저 초기화 및 동기화
		this.mcpManager = new McpManager(this);
		this.mcpManager.syncServers().catch((err: unknown) => {
			debugLogger.logError(
				'mcp',
				normalizeError(err, `MCP sync failed on startup: ${err}`),
			);
			new Notice(t('uiMessages.mcpSyncError'));
		});

		// 퀵 액션 핸들러 및 커맨드/이벤트 등록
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
		this.setupHealthProjectSync();

		// 인라인 서제스트 및 Diff Extension 초기화
		this.registerEditorSuggest(new InlineAISuggest(this));
		this.registerEditorExtension(inlineDiffExtension);

		// 인라인 고스트 텍스트 자동완성 및 플로팅 즉석 프롬프트 바 초기화
		const autocompleteHandler = new AutocompleteHandler(this);
		this.registerEditorExtension(buildInlineAutocompleteExtension(autocompleteHandler));
		this.registerEditorExtension(buildPromptBarExtension(this));

		// 프론트매터 매니저 초기화
		this.frontmatterManager = new FrontmatterManager(this);
		this.frontmatterManager.registerIfEnabled();

		// 캔버스 매니저 초기화
		const { CanvasManager: RealCanvasManager } = await import('./features/canvas/canvasManager');
		if (this._unloaded) return;
		this.canvasManager = new RealCanvasManager(this);
		this.canvasManager.registerEvents();

		// debugMode ON이면 자동으로 패널 열기
		if (this.settings.misc.debugMode) {
			void activateView(this.app.workspace, DEBUG_VIEW_TYPE, false);
		}

		// RAG 워커 초기화
		this.startRagOnStartup();
	}

	/** 활성 프로젝트 전환 시 Vault Health 캐시 리포트를 프로젝트별로 재로드합니다. */
	private setupHealthProjectSync(): void {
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
	}

	/** 플랫폼 및 설정 조건을 확인한 뒤 RAG 임베딩 워커를 지연 시작합니다. */
	private startRagOnStartup(): void {
		if (!this.settings.connections.ragEnabled) return;

		if (Platform.isMobile && !isRagEffectiveOnCurrentPlatform(this.settings.connections)) {
			if (this.settings.connections.embedding.mode === 'auto' && this.isFirstRun) {
				new Notice(t('uiMessages.noticeMobileRag'), 10000);
			}
			return;
		}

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
			return;
		}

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

	// ─── Settings ───────────────────────────────────────────────────────

	async loadSettings() {
		await this.settingsManager.loadSettings();
		await this.settingsManager.loadSecrets();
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

	// ─── Feature Views & Lazy Managers ──────────────────────────────────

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

	/** Source-to-Note Studio(SourceCaptureView)를 1회 지연 등록 */
	private ensureCaptureViewRegistered(): void {
		if (this.hasRegisteredCaptureView) return;
		this.registerView(SOURCE_CAPTURE_VIEW_TYPE, (leaf) => new SourceCaptureView(leaf, this));
		this.hasRegisteredCaptureView = true;
	}

	/** Deep Research Studio(DeepResearchView)를 1회 지연 등록 */
	private ensureResearchViewRegistered(): void {
		if (this.hasRegisteredResearchView) return;
		this.registerView(DEEP_RESEARCH_VIEW_TYPE, (leaf) => new DeepResearchView(leaf, this));
		this.hasRegisteredResearchView = true;
	}

	/** Daily Note AI 메인 탭(DailyHubView)을 1회 지연 등록 */
	private ensureDailyViewRegistered(): void {
		if (this.hasRegisteredDailyView) return;
		this.registerView(DAILY_HUB_VIEW_TYPE, (leaf) => new DailyHubView(leaf, this));
		this.hasRegisteredDailyView = true;
	}

	/** Voice-to-Note 전용 스튜디오 탭(VoiceStudioView)을 1회 지연 등록 */
	private ensureVoiceViewRegistered(): void {
		if (this.hasRegisteredVoiceView) return;
		this.registerView(VOICE_STUDIO_VIEW_TYPE, (leaf) => new VoiceStudioView(leaf, this));
		this.hasRegisteredVoiceView = true;
	}

	/** Pro 권한('voice-note') 활성 시 VoiceNoteManager를 1회 지연 로드하여 초기화 */
	public ensureVoiceNoteManager(): Promise<VoiceNoteManager | null> {
		return this.voiceManagerSlot.ensure();
	}

	/** Pro 권한('batch-studio') 활성 시 FolderWatchManager를 1회 지연 로드하여 초기화 */
	public ensureFolderWatchManager(): Promise<FolderWatchManager | null> {
		return this.folderWatchSlot.ensure();
	}

	/** Agent Skills 활성화 시 SkillManager를 1회 지연 로드하여 초기화 */
	public ensureSkillManager(): Promise<SkillManager | null> {
		return this.skillManagerSlot.ensure();
	}

	/**
	 * Agent Skills 폴더 경로 또는 활성화 상태 변경 시 RAG 제외 경로를 즉시 동기화하고,
	 * 자동 동기화 모드에서는 디바운스 후 증분 인덱싱을 실행합니다.
	 */
	public syncSkillExcludedPathsToRag(): void {
		this.ragExcludedPathSyncer.syncSkill();
	}

	/** 크로스세션 장기메모리 활성화 시 MemoryManager를 1회 지연 로드하여 초기화 */
	public ensureMemoryManager(): Promise<MemoryManager | null> {
		return this.memoryManagerSlot.ensure();
	}

	/** Source-to-Note 권한 활성 시 SourceCaptureManager를 1회 지연 로드하여 초기화 */
	public ensureSourceCaptureManager(): Promise<SourceCaptureManager | null> {
		return this.sourceCaptureSlot.ensure();
	}

	/** Deep Research 권한 활성 시 DeepResearchManager를 1회 지연 로드하여 초기화 */
	public ensureDeepResearchManager(): Promise<DeepResearchManager | null> {
		return this.deepResearchSlot.ensure();
	}

	/** Daily Note 권한 활성 시 DailyNoteManager를 1회 지연 로드하여 초기화 */
	public ensureDailyNoteManager(): Promise<DailyNoteManager | null> {
		return this.dailyNoteManagerSlot.ensure();
	}

	/**
	 * 장기메모리 폴더 경로 또는 활성화 상태 변경 시 RAG 제외 경로를 즉시 동기화하고,
	 * 자동 동기화 모드에서는 디바운스 후 증분 인덱싱을 실행합니다.
	 */
	public syncMemoryExcludedPathsToRag(): void {
		this.ragExcludedPathSyncer.syncMemory();
	}

	/**
	 * `obsidian://lumina-capture?url=...` 외부 URI 프로토콜 요청을 검증 후 처리합니다.
	 * 콜드 스타트 시 레이아웃 준비 완료를 기다린 뒤 Studio 탭에 URL만 프리필합니다.
	 */
	private async handleCaptureProtocol(params: Record<string, string>): Promise<void> {
		if (this._unloaded || !canUseFeature('source-capture')) return;

		const rawUrl = typeof params?.url === 'string' ? params.url.trim() : '';
		let validatedUrl: string | undefined;
		if (rawUrl) {
			const valid = validateCaptureUriUrl(rawUrl);
			if (!valid) {
				debugLogger.logWarn('capture', `Blocked invalid URI protocol url: ${rawUrl}`);
				new Notice(t('sourceCapture.quickConnect.invalidUrlNotice'));
				return;
			}
			validatedUrl = valid;
		}

		await new Promise<void>((resolve) => this.app.workspace.onLayoutReady(() => resolve()));
		if (this._unloaded || !canUseFeature('source-capture')) return;

		const manager = await this.ensureSourceCaptureManager();
		if (!manager || this._unloaded) return;

		await manager.openStudioView({ initialUrl: validatedUrl });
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
			handleBatchProDowngrade();
			this.folderWatchSlot.destroy();
			resetBatchWatchStore();
		}

		if (canUseFeature('voice-note')) {
			this.ensureVoiceViewRegistered();
			void this.ensureVoiceNoteManager();
		} else {
			this.voiceManagerSlot.destroy();
			resetVoiceStore();
			closeView(this.app.workspace, VOICE_STUDIO_VIEW_TYPE);
		}

		if (canUseFeature('source-capture')) {
			this.ensureCaptureViewRegistered();
		} else {
			this.sourceCaptureSlot.destroy();
			resetCaptureStore();
			closeView(this.app.workspace, SOURCE_CAPTURE_VIEW_TYPE);
		}

		if (canUseFeature('deep-research')) {
			this.ensureResearchViewRegistered();
			if (!canUseProFeature('deep-research')) {
				if (this.deepResearchManager) {
					this.deepResearchManager.handleProDowngrade();
				} else {
					sanitizeResearchStoreForFree();
				}
			}
		} else {
			this.deepResearchSlot.destroy();
			resetResearchStore();
			closeView(this.app.workspace, DEEP_RESEARCH_VIEW_TYPE);
		}

		if (canUseFeature('daily-note')) {
			this.ensureDailyViewRegistered();
			if (!canUseProFeature('daily-note')) {
				if (this.dailyNoteManager) {
					this.dailyNoteManager.handleProDowngrade();
				} else {
					resetDailyRollupToFreeRange();
				}
			}
		} else {
			this.dailyNoteManagerSlot.destroy();
			resetDailyStore();
			closeView(this.app.workspace, DAILY_HUB_VIEW_TYPE);
		}

		this.commandManager.syncProCommands();
		this.updateRibbonIcon();
		this.eventManager?.syncPdfViewActions();
	}

	// ─── Locales ────────────────────────────────────────────────────────

	refreshLocales(): void {
		this.updateRibbonIcon();
		this.commandManager?.refreshCommandLocales();
		for (const type of [CHAT_VIEW_TYPE, GRAPH_VIEW_TYPE, DEBUG_VIEW_TYPE, SPLIT_CHAT_VIEW_TYPE, BATCH_STUDIO_VIEW_TYPE, VAULT_HEALTH_VIEW_TYPE, SOURCE_CAPTURE_VIEW_TYPE, DEEP_RESEARCH_VIEW_TYPE, DAILY_HUB_VIEW_TYPE, VOICE_STUDIO_VIEW_TYPE]) {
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

	updateRibbonIcon(): void {
		this.ribbonManager.updateRibbonIcons();
	}

	/** 웹 검색 프로바이더 연결 테스트 실행 (core → features 역방향 참조 방지용 브릿지) */
	async testWebSearchConnection(
		config: WebSearchProviderConfig,
	): Promise<WebSearchConnectionTestResult> {
		const { testWebSearchConnection } = await import('./features/web-search/webSearchService');
		return await testWebSearchConnection(config);
	}
}
