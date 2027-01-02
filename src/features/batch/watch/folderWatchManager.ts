/**
 * folderWatchManager.ts
 *
 * Pro 백그라운드 폴더 자동감시 매니저.
 * - `vault.on('create' | 'modify' | 'rename' | 'delete')` + 주기 스캔(`interval`) 지원
 * - 시작 유예·Sync mtime 신선도 검사·자가수정 쿨다운·활성 에디터 보류·버스트 차단·일일 상한 적용
 * - `auto-stage`(검토 대기열) 및 `auto-apply`(즉시 반영 + 원클릭 롤백 스냅샷) 지원
 */

import { Notice, Platform, TFile, normalizePath, type App, type EventRef, type TAbstractFile } from 'obsidian';
import type LuminaPlugin from '../../../main';
import {
	addWatchActivityLog,
	batchWatchStore,
	getBatchWatchState,
	hydrateDailyUsage,
	hydrateWatchStagedAndLogs,
	patchBatchWatchState,
	readDeviceDailyUsage,
	readDeviceWatchEnabled,
	removeStagedItemsByPath,
	removeWatchStagedItem,
	updateStagedItemsForRename,
	writeDeviceDailyUsage,
	writeDeviceWatchEnabled,
} from '../../../core/store/batchWatchStore';
import { canUseProFeature } from '../../../core/store/entitlementStore';
import { t } from '../../../shared/locales/helpers';
import type {
	FolderWatchRule,
	WatchActivityLogEntry,
	WatchApproveAllSummary,
	WatchApproveResult,
	WatchStagedItem,
} from '../../../shared/types/batchWatch.types';
import { getParentFolder, sanitizeFolderPath } from './folderMover';
import {
	approveWatchStagedItemDetailed,
	executeWatchJob,
	type WatchJobExecutorContext,
} from './watchJobExecutor';
import {
	loadPersistedWatchState,
	savePersistedWatchState,
} from './watchStatePersistence';
import {
	collectMatchingWatchFiles,
	getWatchExcludedPaths,
	isEligibleWatchMarkdownFile,
	isPathManagedByFrontmatterRule,
	matchesWatchRuleFolder,
} from './watchRuleMatcher';

/** 시작 직후 초기 Sync 유입 이벤트를 무시하는 유예 시간 (ms) */
import { generateUUID } from '../../../shared/utils/uuid';
const DEFAULT_STARTUP_GRACE_MS = 8000;
/** 신규 파일 생성 시 로컬 생성으로 간주하는 최대 mtime 경과 시간 (ms) */
const DEFAULT_MTIME_MAX_AGE_MS = 10000;
/** 자가 수정/이동 직후 재트리거를 막기 위한 쿨다운 시간 (ms) */
const DEFAULT_SELF_COOLDOWN_MS = 3500;
/** 버스트 유입 판별 윈도우 (ms) */
const DEFAULT_BURST_WINDOW_MS = 10000;
/** 429 Rate Limit 발생 시 재시도 대기 시간 (ms) */
const DEFAULT_RATE_LIMIT_WAIT_MS = 10000;
/** 검토 대기열/활동 로그 디스크 영속화 디바운스 (ms) */
const PERSIST_STATE_DEBOUNCE_MS = 300;

export interface FolderWatchManagerOptions {
	/** 시작 유예 시간 (ms, 테스트용 단축 가능) */
	startupGraceMs?: number;
	/** mtime 신선도 기준 (ms, 0이면 검사 생략) */
	mtimeMaxAgeMs?: number;
	/** 자가 수정 쿨다운 (ms) */
	selfCooldownMs?: number;
	/** 버스트 윈도우 (ms) */
	burstWindowMs?: number;
	/** Rate Limit 재시도 대기 시간 (ms) */
	rateLimitRetryWaitMs?: number;
}

interface WatchJob {
	ruleId: string;
	filePath: string;
	/** 사용자가 "지금 실행"으로 직접 트리거한 수동 실행 잡 여부 */
	manual?: boolean;
}

/**
 * 폴더 자동감시 백그라운드 런타임 매니저
 */
export class FolderWatchManager {
	private plugin: LuminaPlugin;
	private app: App;
	private destroyed = false;
	private startedAt = 0;

	private readonly startupGraceMs: number;
	private readonly mtimeMaxAgeMs: number;
	private readonly selfCooldownMs: number;
	private readonly burstWindowMs: number;
	private readonly rateLimitRetryWaitMs: number;

	private vaultEventRefs: EventRef[] = [];
	private stagedSyncEventRefs: EventRef[] = [];
	private workspaceEventRefs: EventRef[] = [];
	private debounceTimers: Map<string, number> = new Map();
	private intervalTimers: number[] = [];

	private processingPaths: Set<string> = new Set();
	private selfActionCooldown: Map<string, number> = new Map();
	private activeFilePath: string | null = null;
	private deferredActivePaths: Map<string, Set<string>> = new Map();

	/** 규칙별 버스트 감지용 고유 파일 경로 타임스탬프 맵 (ruleId -> filePath -> lastEventTs) */
	private burstFileTimestamps: Map<string, Map<string, number>> = new Map();
	private burstCooldownUntil: Map<string, number> = new Map();

	private jobQueue: WatchJob[] = [];
	private queuedKeys: Set<string> = new Set();
	private draining = false;
	private approvingAll = false;
	private activeAbortController: AbortController | null = null;

	private statusBarEl: HTMLElement | null = null;
	private unsubWatchStore: (() => void) | null = null;
	private persistTimer: number | null = null;
	private hasPendingPersist = false;
	private lastObservedStagedRef: WatchStagedItem[] | null = null;
	private lastObservedLogRef: WatchActivityLogEntry[] | null = null;

	constructor(plugin: LuminaPlugin, opts?: FolderWatchManagerOptions) {
		this.plugin = plugin;
		this.app = plugin.app;
		this.startupGraceMs = opts?.startupGraceMs ?? DEFAULT_STARTUP_GRACE_MS;
		this.mtimeMaxAgeMs = opts?.mtimeMaxAgeMs ?? DEFAULT_MTIME_MAX_AGE_MS;
		this.selfCooldownMs = opts?.selfCooldownMs ?? DEFAULT_SELF_COOLDOWN_MS;
		this.burstWindowMs = opts?.burstWindowMs ?? DEFAULT_BURST_WINDOW_MS;
		this.rateLimitRetryWaitMs = opts?.rateLimitRetryWaitMs ?? DEFAULT_RATE_LIMIT_WAIT_MS;
	}

	/**
	 * 매니저를 초기화하고 기기별 활성화 상태/일일 사용량 복원, 대기열 비동기 복원,
	 * 상태바 등록 및 감시 리스너를 시작합니다.
	 */
	init(): void {
		if (this.destroyed) return;
		this.startedAt = Date.now();
		const isMobile = typeof Platform !== 'undefined' && Boolean(Platform?.isMobile);
		const deviceEnabled = readDeviceWatchEnabled(isMobile, this.app);
		patchBatchWatchState({ deviceWatchEnabled: deviceEnabled });
		hydrateDailyUsage(readDeviceDailyUsage(this.app));

		const initialState = getBatchWatchState();
		this.lastObservedStagedRef = initialState.stagedItems;
		this.lastObservedLogRef = initialState.activityLog;

		this.activeFilePath = this.app.workspace?.getActiveFile?.()?.path ?? null;

		if (
			!isMobile &&
			(this.plugin.settings.batchWatch?.showStatusBar ?? true) &&
			typeof this.plugin.addStatusBarItem === 'function'
		) {
			this.statusBarEl = this.plugin.addStatusBarItem();
			this.statusBarEl.addClass('lumina-watch-statusbar');
			this.statusBarEl.addEventListener('click', () => {
				void this.openWatchTab();
			});
		}

		// 상태바 표시 여부와 무관하게 영속화 저장 및 대기열 rename/delete 리스너 동기화를 유지합니다.
		this.unsubWatchStore = batchWatchStore.subscribe((state) => {
			this.updateStatusBar();
			this.syncStagedSyncListeners();
			if (
				state.stagedItems !== this.lastObservedStagedRef ||
				state.activityLog !== this.lastObservedLogRef
			) {
				this.lastObservedStagedRef = state.stagedItems;
				this.lastObservedLogRef = state.activityLog;
				this.schedulePersistState();
			}
		});

		this.syncWatchers();
		void this.hydratePersistedState();
	}

	/**
	 * 현재 기기의 백그라운드 자동감시 활성화 상태를 변경하고 Obsidian 로컬 스토리지에 저장합니다.
	 */
	setDeviceEnabled(enabled: boolean): void {
		writeDeviceWatchEnabled(enabled, this.app);
		patchBatchWatchState({ deviceWatchEnabled: enabled });
		if (!enabled) {
			// 감시 비활성화 시 대기 중인 자동(비수동) 잡이 나중에 일괄 폭주 실행되지 않도록 정리합니다.
			this.jobQueue = this.jobQueue.filter((job) => job.manual);
			this.queuedKeys = new Set(this.jobQueue.map((job) => `${job.ruleId}::${job.filePath}`));
			this.syncQueuedCount();
		}
		this.syncWatchers();
	}

	/**
	 * 설정 변경 또는 권한/활성 토글 변화에 맞춰 볼트 이벤트·타이머를 재구성합니다.
	 */
	syncWatchers(): void {
		this.clearWatchListenersAndTimers();
		this.updateStatusBar();

		if (this.destroyed || !canUseProFeature('batch-studio')) {
			this.clearStagedSyncListeners();
			return;
		}

		const deviceEnabled = getBatchWatchState().deviceWatchEnabled;
		const enabledRules = this.getEnabledRules();
		if (!deviceEnabled || enabledRules.length === 0) {
			this.syncStagedSyncListeners();
			return;
		}

		this.clearStagedSyncListeners();
		this.activeFilePath = this.app.workspace?.getActiveFile?.()?.path ?? null;

		const refCreate = this.app.vault.on('create', (file: TAbstractFile) => {
			this.handleVaultEvent('create', file);
		});
		const refModify = this.app.vault.on('modify', (file: TAbstractFile) => {
			this.handleVaultEvent('modify', file);
		});
		const refRename = this.app.vault.on('rename', (file: TAbstractFile, oldPath: string) => {
			this.handleRenameEvent(file, oldPath);
		});
		const refDelete = this.app.vault.on('delete', (file: TAbstractFile) => {
			this.handleDeleteEvent(file);
		});
		this.vaultEventRefs.push(refCreate, refModify, refRename, refDelete);

		if (this.app.workspace && typeof this.app.workspace.on === 'function') {
			const refFileOpen = this.app.workspace.on('file-open', (file) => {
				this.handleFileOpen(file);
			});
			this.workspaceEventRefs.push(refFileOpen);
		}

		// 주기적 스캔(interval) 규칙 타이머 등록
		for (const rule of enabledRules) {
			if (rule.triggerMode !== 'interval') continue;
			const intervalMs = Math.max(1, rule.intervalMin || 15) * 60 * 1000;
			const timer = window.setInterval(() => {
				void this.scanRuleFolder(rule.id);
			}, intervalMs);
			this.intervalTimers.push(timer);
		}
	}

	/**
	 * 지정한 파일 경로가 활성화된 자동감시 규칙의 `frontmatter` 레시피에 의해 관리되는지 반환합니다.
	 * (`FrontmatterManager`가 동일 파일에 중복 LLM 호출을 하지 않도록 양보 판단에 사용)
	 */
	isPathManagedForFrontmatter(filePath: string): boolean {
		if (this.destroyed || !canUseProFeature('batch-studio')) return false;
		if (!getBatchWatchState().deviceWatchEnabled) return false;
		return isPathManagedByFrontmatterRule(
			filePath,
			this.getEnabledRules(),
			this.getExcludedPaths(),
		);
	}

	/**
	 * 특정 감시 규칙 대상 폴더를 즉시 1회 스캔하여 대기열에 추가합니다.
	 * (수동 실행이므로 기기 감시 토글 OFF 또는 규칙 비활성 상태에서도 1회 실행됩니다.)
	 */
	async runRuleNow(ruleId: string): Promise<number> {
		if (this.destroyed || !canUseProFeature('batch-studio')) return 0;
		const rule = this.getAllRules().find((r) => r.id === ruleId);
		if (!rule) return 0;

		const matchedFiles = this.collectMatchingFilesForRule(rule);
		for (const file of matchedFiles) {
			this.enqueueJob(rule.id, file.path, true);
		}
		if (matchedFiles.length > 0) {
			void this.drainQueue();
		}
		return matchedFiles.length;
	}

	/**
	 * Auto-Stage 검토 대기 항목 1건을 실제 볼트 파일에 적용하고 상세 결과 사유를 반환합니다.
	 */
	async approveStagedItemDetailed(stagedId: string): Promise<WatchApproveResult> {
		return approveWatchStagedItemDetailed(this.createExecutorContext(), stagedId);
	}

	/**
	 * Auto-Stage 검토 대기 항목 1건을 실제 볼트 파일에 적용(내용 수정 + 폴더 이동)하고 롤백 스냅샷을 기록합니다.
	 */
	async approveStagedItem(stagedId: string): Promise<boolean> {
		const res = await this.approveStagedItemDetailed(stagedId);
		return res.status === 'applied';
	}

	/**
	 * 검토 대기열의 모든 Auto-Stage 항목을 순차 적용하고 성공/충돌/실패 요약 결과를 반환합니다.
	 */
	async approveAllStagedDetailed(): Promise<WatchApproveAllSummary> {
		const summary: WatchApproveAllSummary = { total: 0, applied: 0, conflict: 0, failed: 0 };
		if (this.destroyed || this.approvingAll || !canUseProFeature('batch-studio')) {
			return summary;
		}
		this.approvingAll = true;
		try {
			const items = [...getBatchWatchState().stagedItems];
			summary.total = items.length;
			for (const item of items) {
				if (this.destroyed) break;
				const res = await approveWatchStagedItemDetailed(this.createExecutorContext(), item.id, {
					silentNotice: true,
				});
				if (res.status === 'applied') {
					summary.applied++;
				} else if (res.status === 'conflict') {
					summary.conflict++;
				} else if (res.status === 'not-found' || res.status === 'error') {
					summary.failed++;
				}
			}
			return summary;
		} finally {
			this.approvingAll = false;
		}
	}

	/**
	 * 검토 대기열의 모든 Auto-Stage 항목을 순차 적용합니다.
	 */
	async approveAllStaged(): Promise<number> {
		const summary = await this.approveAllStagedDetailed();
		return summary.applied;
	}

	/**
	 * 충돌 등으로 보류된 Auto-Stage 항목을 현재 파일 본문 기준으로 다시 스테이징 큐에 추가합니다.
	 * (수동 재실행이므로 일일 상한을 우회합니다.)
	 */
	async restageStagedItem(
		stagedId: string,
	): Promise<'queued' | 'rule-missing' | 'file-missing'> {
		if (this.destroyed || !canUseProFeature('batch-studio')) return 'file-missing';
		const item = getBatchWatchState().stagedItems.find((s) => s.id === stagedId);
		if (!item) return 'file-missing';

		const abstractFile = this.app.vault.getAbstractFileByPath(item.path);
		if (!(abstractFile instanceof TFile)) {
			removeWatchStagedItem(stagedId);
			return 'file-missing';
		}

		const rule = this.getAllRules().find((r) => r.id === item.ruleId);
		if (!rule) {
			return 'rule-missing';
		}

		this.enqueueJob(rule.id, item.path, true);
		void this.drainQueue();
		return 'queued';
	}

	/**
	 * 현재 실행 중인 백그라운드 작업과 대기 큐를 즉시 중단·비우고 취소된 대기 건수를 반환합니다.
	 */
	stopProcessing(): number {
		const cleared = this.jobQueue.length;
		this.jobQueue = [];
		this.queuedKeys.clear();
		if (this.activeAbortController) {
			this.activeAbortController.abort();
		}
		patchBatchWatchState({ isProcessing: false, activeJobPath: null, queuedCount: 0 });
		return cleared;
	}

	/**
	 * Auto-Stage 검토 대기 항목 1건을 거절하고 대기열에서 제거합니다.
	 */
	rejectStagedItem(stagedId: string): void {
		removeWatchStagedItem(stagedId);
	}

	/**
	 * 모든 이벤트 리스너, 타이머, 진행 중인 작업, 상태바 UI를 완전히 정리합니다.
	 */
	destroy(): void {
		this.destroyed = true;
		if (this.activeAbortController) {
			this.activeAbortController.abort();
			this.activeAbortController = null;
		}
		this.clearWatchListenersAndTimers();
		this.clearStagedSyncListeners();
		this.jobQueue = [];
		this.queuedKeys.clear();
		this.processingPaths.clear();
		this.selfActionCooldown.clear();
		this.deferredActivePaths.clear();
		this.burstFileTimestamps.clear();
		this.burstCooldownUntil.clear();
		this.draining = false;

		if (this.persistTimer !== null) {
			window.clearTimeout(this.persistTimer);
			this.persistTimer = null;
		}
		if (this.hasPendingPersist) {
			this.hasPendingPersist = false;
			const state = getBatchWatchState();
			void savePersistedWatchState(this.app, state.stagedItems, state.activityLog);
		}

		this.unsubWatchStore?.();
		this.unsubWatchStore = null;
		if (this.statusBarEl) {
			this.statusBarEl.detach();
			this.statusBarEl = null;
		}
		patchBatchWatchState({ isProcessing: false, activeJobPath: null, queuedCount: 0 });
	}

	// ── Private Event & Queue Helpers ────────────────────────────────────────

	private async hydratePersistedState(): Promise<void> {
		if (this.destroyed || !canUseProFeature('batch-studio')) return;
		const loaded = await loadPersistedWatchState(this.app);
		if (!loaded || this.destroyed || !canUseProFeature('batch-studio')) return;

		hydrateWatchStagedAndLogs(loaded.stagedItems, loaded.activityLog);
		const after = getBatchWatchState();
		this.lastObservedStagedRef = after.stagedItems;
		this.lastObservedLogRef = after.activityLog;
		this.syncStagedSyncListeners();
		this.updateStatusBar();

		if (loaded.prunedCount > 0) {
			this.schedulePersistState();
		}
	}

	private schedulePersistState(): void {
		if (this.destroyed) return;
		this.hasPendingPersist = true;
		if (this.persistTimer !== null) {
			window.clearTimeout(this.persistTimer);
		}
		this.persistTimer = window.setTimeout(() => {
			this.persistTimer = null;
			if (!this.hasPendingPersist) return;
			this.hasPendingPersist = false;
			const state = getBatchWatchState();
			void savePersistedWatchState(this.app, state.stagedItems, state.activityLog);
		}, PERSIST_STATE_DEBOUNCE_MS);
	}

	private syncQueuedCount(): void {
		const nextCount = this.jobQueue.length;
		if (getBatchWatchState().queuedCount !== nextCount) {
			patchBatchWatchState({ queuedCount: nextCount });
		}
	}

	private clearStagedSyncListeners(): void {
		for (const ref of this.stagedSyncEventRefs) {
			this.app.vault?.offref?.(ref);
		}
		this.stagedSyncEventRefs = [];
	}

	private syncStagedSyncListeners(): void {
		const needLightSync =
			!this.destroyed &&
			canUseProFeature('batch-studio') &&
			this.vaultEventRefs.length === 0 &&
			getBatchWatchState().stagedItems.length > 0;

		if (!needLightSync) {
			this.clearStagedSyncListeners();
			return;
		}
		if (this.stagedSyncEventRefs.length > 0) return;

		const refRename = this.app.vault.on('rename', (file: TAbstractFile, oldPath: string) => {
			this.handleRenameEvent(file, oldPath);
		});
		const refDelete = this.app.vault.on('delete', (file: TAbstractFile) => {
			this.handleDeleteEvent(file);
		});
		this.stagedSyncEventRefs.push(refRename, refDelete);
	}

	private clearWatchListenersAndTimers(): void {
		for (const ref of this.vaultEventRefs) {
			this.app.vault?.offref?.(ref);
		}
		this.vaultEventRefs = [];

		for (const ref of this.workspaceEventRefs) {
			this.app.workspace?.offref?.(ref);
		}
		this.workspaceEventRefs = [];

		for (const timer of this.debounceTimers.values()) {
			window.clearTimeout(timer);
		}
		this.debounceTimers.clear();

		for (const timer of this.intervalTimers) {
			window.clearInterval(timer);
		}
		this.intervalTimers = [];

		this.deferredActivePaths.clear();
	}

	private getAllRules(): FolderWatchRule[] {
		return this.plugin.settings.batchWatch?.rules ?? [];
	}

	private getEnabledRules(): FolderWatchRule[] {
		return this.getAllRules().filter(
			(r) => r.enabled && sanitizeFolderPath(r.sourceFolder).length > 0,
		);
	}

	private getExcludedPaths(): string[] {
		return getWatchExcludedPaths(this.app, this.plugin);
	}

	private isEligibleMarkdownFile(file: TAbstractFile): file is TFile {
		return isEligibleWatchMarkdownFile(file, this.getExcludedPaths());
	}

	private matchesRuleFolder(filePath: string, rule: FolderWatchRule): boolean {
		return matchesWatchRuleFolder(filePath, rule);
	}

	private markSelfCooldown(filePath: string): void {
		this.selfActionCooldown.set(normalizePath(filePath), Date.now() + this.selfCooldownMs);
	}

	private isInSelfCooldown(filePath: string): boolean {
		const norm = normalizePath(filePath);
		const until = this.selfActionCooldown.get(norm);
		if (!until) return false;
		if (Date.now() > until) {
			this.selfActionCooldown.delete(norm);
			return false;
		}
		return true;
	}

	private handleVaultEvent(kind: 'create' | 'modify', abstractFile: TAbstractFile): void {
		if (this.destroyed || !canUseProFeature('batch-studio')) return;
		if (!getBatchWatchState().deviceWatchEnabled) return;
		if (!this.isEligibleMarkdownFile(abstractFile)) return;

		const filePath = normalizePath(abstractFile.path);
		if (this.processingPaths.has(filePath) || this.isInSelfCooldown(filePath)) {
			return;
		}

		if (kind === 'create') {
			// 1. 시작 유예 기간 중 초기 동기화 이벤트 무시
			if (this.startupGraceMs > 0 && Date.now() - this.startedAt < this.startupGraceMs) {
				return;
			}
			// 2. 외부 동기화로 내려온 과거 mtime 파일 무시
			const mtime = abstractFile.stat?.mtime ?? 0;
			if (
				this.mtimeMaxAgeMs > 0 &&
				mtime > 0 &&
				Date.now() - mtime > this.mtimeMaxAgeMs
			) {
				return;
			}
		}

		const matchingRules = this.getEnabledRules().filter((rule) => {
			if (kind === 'create') {
				if (rule.triggerMode !== 'on-create' && rule.triggerMode !== 'on-create-or-modify') {
					return false;
				}
			} else if (rule.triggerMode !== 'on-create-or-modify') {
				return false;
			}
			return this.matchesRuleFolder(filePath, rule);
		});

		if (matchingRules.length === 0) return;

		for (const rule of matchingRules) {
			// 현재 사용자가 직접 편집 중인 파일은 다른 노트로 이동할 때까지 보류
			if (this.activeFilePath && normalizePath(this.activeFilePath) === filePath) {
				let set = this.deferredActivePaths.get(filePath);
				if (!set) {
					set = new Set<string>();
					this.deferredActivePaths.set(filePath, set);
				}
				set.add(rule.id);
				continue;
			}

			this.scheduleRuleForFile(rule, filePath);
		}
	}

	private handleFileOpen(file: TFile | null): void {
		const prev = this.activeFilePath ? normalizePath(this.activeFilePath) : null;
		const next = file ? normalizePath(file.path) : null;
		this.activeFilePath = next;

		if (!prev || prev === next) return;

		const deferredRuleIds = this.deferredActivePaths.get(prev);
		if (!deferredRuleIds) return;
		this.deferredActivePaths.delete(prev);

		for (const ruleId of deferredRuleIds) {
			const rule = this.getEnabledRules().find((r) => r.id === ruleId);
			if (rule && this.matchesRuleFolder(prev, rule)) {
				this.scheduleRuleForFile(rule, prev);
			}
		}
	}

	private handleRenameEvent(file: TAbstractFile, oldPath: string): void {
		const normOld = normalizePath(oldPath);
		const normNew = normalizePath(file.path);
		const oldSuffix = `::${normOld}`;

		// 비활성 규칙을 포함해 이전 경로의 모든 디바운스 타이머를 정리합니다.
		for (const [key, timer] of this.debounceTimers.entries()) {
			if (key.endsWith(oldSuffix)) {
				window.clearTimeout(timer);
				this.debounceTimers.delete(key);
			}
		}

		const deferred = this.deferredActivePaths.get(normOld);
		if (deferred) {
			this.deferredActivePaths.delete(normOld);
			this.deferredActivePaths.set(normNew, deferred);
		}

		const excludedPaths = this.getExcludedPaths();
		const isEligibleFile =
			file instanceof TFile && isEligibleWatchMarkdownFile(file, excludedPaths);
		const allRules = this.getAllRules();

		// 대기 큐(jobQueue) 내 동일 파일 경로 잡 동기화
		if (this.jobQueue.length > 0) {
			const nextQueue: WatchJob[] = [];
			const nextKeys = new Set<string>();
			for (const job of this.jobQueue) {
				if (job.filePath !== normOld) {
					nextQueue.push(job);
					nextKeys.add(`${job.ruleId}::${job.filePath}`);
					continue;
				}
				const rule = allRules.find((r) => r.id === job.ruleId);
				if (isEligibleFile && rule && this.matchesRuleFolder(normNew, rule)) {
					const updatedJob: WatchJob = { ...job, filePath: normNew };
					nextQueue.push(updatedJob);
					nextKeys.add(`${updatedJob.ruleId}::${updatedJob.filePath}`);
				}
			}
			this.jobQueue = nextQueue;
			this.queuedKeys = nextKeys;
			this.syncQueuedCount();
		}

		// Auto-Stage 검토 대기열(stagedItems) 동기화
		updateStagedItemsForRename(normOld, (item) => {
			if (!isEligibleFile) {
				return null;
			}
			let nextMove = item.moveProposal;
			if (nextMove) {
				const rule = allRules.find((r) => r.id === item.ruleId);
				const targetParent = getParentFolder(normalizePath(nextMove.toPath));
				const newParent = getParentFolder(normNew);
				const movedOutsideRule = Boolean(rule && !this.matchesRuleFolder(normNew, rule));
				const alreadyInTarget = newParent === targetParent;
				if (movedOutsideRule || alreadyInTarget) {
					nextMove = undefined;
				} else {
					const nextToPath = targetParent
						? normalizePath(`${targetParent}/${file.name}`)
						: normalizePath(file.name);
					nextMove = {
						...nextMove,
						fromPath: normNew,
						toPath: nextToPath,
					};
				}
			}
			if (item.steps.length === 0 && !nextMove) {
				return null;
			}
			const { moveProposal: _prevMove, ...rest } = item;
			void _prevMove;
			return {
				...rest,
				path: normNew,
				basename: file.basename,
				...(nextMove ? { moveProposal: nextMove } : {}),
			};
		});
	}

	private handleDeleteEvent(file: TAbstractFile): void {
		const norm = normalizePath(file.path);
		const suffix = `::${norm}`;
		for (const [key, timer] of this.debounceTimers.entries()) {
			if (key.endsWith(suffix)) {
				window.clearTimeout(timer);
				this.debounceTimers.delete(key);
			}
		}
		this.deferredActivePaths.delete(norm);

		if (this.jobQueue.length > 0) {
			this.jobQueue = this.jobQueue.filter((job) => job.filePath !== norm);
			this.queuedKeys = new Set(this.jobQueue.map((job) => `${job.ruleId}::${job.filePath}`));
			this.syncQueuedCount();
		}

		removeStagedItemsByPath(norm);
	}

	private scheduleRuleForFile(rule: FolderWatchRule, filePath: string): void {
		const now = Date.now();
		const cooldownUntil = this.burstCooldownUntil.get(rule.id) ?? 0;
		if (now < cooldownUntil) {
			return;
		}

		const normPath = normalizePath(filePath);
		const burstLimit = Math.max(2, this.plugin.settings.batchWatch?.burstLimit ?? 8);
		let fileMap = this.burstFileTimestamps.get(rule.id);
		if (!fileMap) {
			fileMap = new Map<string, number>();
			this.burstFileTimestamps.set(rule.id, fileMap);
		}
		for (const [trackedPath, ts] of fileMap.entries()) {
			if (now - ts > this.burstWindowMs) {
				fileMap.delete(trackedPath);
			}
		}
		fileMap.set(normPath, now);

		// 버스트 차단(Circuit Breaker): 단시간 내 서로 다른 대량 파일 유입 시 자동 실행 중단
		if (fileMap.size >= burstLimit) {
			const uniqueCount = fileMap.size;
			this.burstFileTimestamps.delete(rule.id);
			this.burstCooldownUntil.set(rule.id, now + this.burstWindowMs);
			const prefix = `${rule.id}::`;
			for (const [key, timer] of this.debounceTimers.entries()) {
				if (key.startsWith(prefix)) {
					window.clearTimeout(timer);
					this.debounceTimers.delete(key);
				}
			}
			// 이미 큐에 적재된 해당 규칙의 비수동(자동) 잡도 함께 취소해 폭주를 방지합니다.
			this.jobQueue = this.jobQueue.filter((job) => !(job.ruleId === rule.id && !job.manual));
			this.queuedKeys = new Set(this.jobQueue.map((job) => `${job.ruleId}::${job.filePath}`));
			this.syncQueuedCount();

			addWatchActivityLog({
				id: generateUUID(),
				timestamp: now,
				ruleId: rule.id,
				ruleName: rule.name,
				path: normPath,
				status: 'burst-paused',
				detail: `${uniqueCount} files in ${Math.round(this.burstWindowMs / 1000)}s`,
			});
			new Notice(
				t('batchStudio.watch.burstPausedNotice', {
					count: uniqueCount,
					folder: rule.sourceFolder,
				}),
				6000,
			);
			return;
		}

		const timerKey = `${rule.id}::${normPath}`;
		const existingTimer = this.debounceTimers.get(timerKey);
		if (existingTimer !== undefined) {
			window.clearTimeout(existingTimer);
		}

		const delayMs = Math.max(0, rule.debounceSec) * 1000;
		const timer = window.setTimeout(() => {
			this.debounceTimers.delete(timerKey);
			this.enqueueJob(rule.id, normPath);
			void this.drainQueue();
		}, delayMs);
		this.debounceTimers.set(timerKey, timer);
	}

	private collectMatchingFilesForRule(rule: FolderWatchRule): TFile[] {
		return collectMatchingWatchFiles(this.app, rule, this.getExcludedPaths());
	}

	private async scanRuleFolder(ruleId: string): Promise<void> {
		if (this.destroyed || !canUseProFeature('batch-studio')) return;
		if (!getBatchWatchState().deviceWatchEnabled) return;
		const rule = this.getEnabledRules().find((r) => r.id === ruleId);
		if (!rule) return;

		const matched = this.collectMatchingFilesForRule(rule);
		for (const file of matched) {
			if (this.activeFilePath && normalizePath(this.activeFilePath) === normalizePath(file.path)) {
				continue;
			}
			this.enqueueJob(rule.id, file.path);
		}
		if (matched.length > 0) {
			void this.drainQueue();
		}
	}

	private enqueueJob(ruleId: string, filePath: string, manual = false): void {
		const normPath = normalizePath(filePath);
		const key = `${ruleId}::${normPath}`;
		if (this.queuedKeys.has(key)) {
			if (manual) {
				const existing = this.jobQueue.find(
					(job) => job.ruleId === ruleId && job.filePath === normPath,
				);
				if (existing) {
					existing.manual = true;
				}
			}
			return;
		}
		this.queuedKeys.add(key);
		this.jobQueue.push({ ruleId, filePath: normPath, ...(manual ? { manual: true } : {}) });
		this.syncQueuedCount();
	}

	private async drainQueue(): Promise<void> {
		if (this.draining || this.destroyed) return;
		this.draining = true;
		const ac = new AbortController();
		this.activeAbortController = ac;

		try {
			while (this.jobQueue.length > 0 && !this.destroyed && !ac.signal.aborted) {
				if (!canUseProFeature('batch-studio')) {
					// Pro 권한 해제 시 잔여 큐가 무한 재진입하지 않도록 함께 비웁니다.
					this.jobQueue = [];
					this.queuedKeys.clear();
					break;
				}
				const job = this.jobQueue.shift();
				if (!job) break;
				this.queuedKeys.delete(`${job.ruleId}::${job.filePath}`);
				this.syncQueuedCount();

				// 비수동 자동 잡은 기기 감시 토글이 OFF이면 큐에 잔류시키지 않고 즉시 폐기합니다.
				if (!job.manual && !getBatchWatchState().deviceWatchEnabled) {
					continue;
				}

				const rule = this.getAllRules().find((r) => r.id === job.ruleId);
				if (!rule || (!rule.enabled && !job.manual)) continue;

				patchBatchWatchState({ isProcessing: true, activeJobPath: job.filePath });
				await executeWatchJob(this.createExecutorContext(), rule, job.filePath, ac.signal, {
					manual: job.manual,
				});
			}
		} finally {
			if (this.activeAbortController === ac) {
				this.activeAbortController = null;
			}
			this.draining = false;
			// stopProcessing() 직후 drain 종료 전에 새로 유입된 잡이 영구 대기하지 않도록 재진입합니다.
			const hasMoreWork =
				!this.destroyed && canUseProFeature('batch-studio') && this.jobQueue.length > 0;
			if (hasMoreWork) {
				patchBatchWatchState({ queuedCount: this.jobQueue.length });
				void this.drainQueue();
			} else {
				patchBatchWatchState({
					isProcessing: false,
					activeJobPath: null,
					queuedCount: this.jobQueue.length,
				});
			}
		}
	}

	private createExecutorContext(): WatchJobExecutorContext {
		return {
			app: this.app,
			plugin: this.plugin,
			rateLimitRetryWaitMs: this.rateLimitRetryWaitMs,
			isDestroyed: () => this.destroyed,
			getExcludedPaths: () => this.getExcludedPaths(),
			getAllRules: () => this.getAllRules(),
			markSelfCooldown: (filePath) => this.markSelfCooldown(filePath),
			processingPaths: this.processingPaths,
			onDailyUsageUpdated: (dateKey, count) => {
				writeDeviceDailyUsage(dateKey, count, this.app);
			},
		};
	}

	private updateStatusBar(): void {
		if (!this.statusBarEl) return;
		if (this.destroyed || !canUseProFeature('batch-studio')) {
			this.statusBarEl.setCssStyles({ display: 'none' });
			return;
		}
		const state = getBatchWatchState();
		const enabledRules = this.getEnabledRules();
		const stagedCount = state.stagedItems.length;

		if ((!state.deviceWatchEnabled || enabledRules.length === 0) && stagedCount === 0) {
			this.statusBarEl.setCssStyles({ display: 'none' });
			return;
		}

		this.statusBarEl.setCssStyles({ display: '' });
		if (state.isProcessing) {
			this.statusBarEl.setText(t('batchStudio.watch.statusBarProcessing'));
		} else if (stagedCount > 0) {
			this.statusBarEl.setText(
				t('batchStudio.watch.statusBarStaged', { count: stagedCount }),
			);
		} else {
			this.statusBarEl.setText(
				t('batchStudio.watch.statusBarActive', { count: enabledRules.length }),
			);
		}
	}

	private async openWatchTab(): Promise<void> {
		const { patchBatchState } = await import('../../../core/store/batchStore');
		const { activateMainView } = await import('../../../core/views/viewHelper');
		const { BATCH_STUDIO_VIEW_TYPE } = await import('../../../shared/constants/viewTypes');
		patchBatchState({ activeMainTab: 'watch' });
		await activateMainView(this.app.workspace, BATCH_STUDIO_VIEW_TYPE);
	}
}
