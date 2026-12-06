<script lang="ts">
	import { Notice, Platform, TFile, normalizePath } from "obsidian";
	import { onDestroy, onMount, untrack } from "svelte";
	import type LuminaPlugin from "../../../main";
	import type { MocGroupBy } from "../../../core/mcp/server/handlers/utils/mocUtils";
	import { sendOrphansToWorkspace } from "../../../core/store/batchStore";
	import { hasProFeature } from "../../../core/store/entitlementStore";
	import { activeProject } from "../../../core/store/projectStore";
	import { syncSettingsStore } from "../../../core/store/settingsStore";
	import { activateMainView } from "../../../core/views/viewHelper";
	import { BATCH_STUDIO_VIEW_TYPE } from "../../../shared/constants/viewTypes";
	import { debugLogger } from "../../../shared/debugLogger";
	import { tStore } from "../../../shared/locales/index";
	import type {
		OrphanAiLinkProposal,
		OrphanDetectionMode,
		OrphanLinkDirection,
		OrphanLinkSuggestion,
		OrphanNoteItem,
		OrphanNotesPreferences,
		OrphanSortKey,
	} from "../../../shared/types/orphan.types";
	import { normalizeError } from "../../../shared/utils/errorUtils";
	import { formatLlmError } from "../../../shared/utils/llmErrorFormatter";
	import {
		DEFAULT_ORPHAN_PREFERENCES,
		resolveOrphanPreferences,
	} from "../../../shared/utils/orphanUtils";
	import { requestProUpgrade } from "../../../shared/utils/proUpgradeModal";
	import { openLinkTextSafely } from "../../../shared/utils/workspaceNavUtils";
	import { computeLineDiff } from "../../../shared/utils/lineDiff";
	import { listVaultFolders, listVaultTags } from "../../../shared/utils/vaultQueryUtils";
	import {
		applyAiContextualLinkProposal,
		archiveOrphanFiles,
		createOrAppendOrphanMoc,
		insertOrphanWikiLink,
		proposeAiContextualLink,
		recordOrphanHistory,
		trashOrphanFiles,
	} from "../orphans/orphanActionService";
	import { recommendLinksForOrphan } from "../orphans/orphanRecommender";
	import { clearCanvasRefCache, scanOrphanNotes } from "../orphans/orphanScanner";
	import BatchOrphanInspector from "./BatchOrphanInspector.svelte";
	import BatchOrphanListPane from "./BatchOrphanListPane.svelte";
	import BatchOrphanToolbar from "./BatchOrphanToolbar.svelte";

	let {
		plugin,
		onRescan,
	}: {
		plugin: LuminaPlugin;
		onRescan?: () => void;
	} = $props();

	// 데스크탑 환경에는 영향을 주지 않도록 Platform.isMobile 하위에서만 좁은 모바일(폰·태블릿 분할창) 분기를 활성화합니다.
	const isMobile = typeof Platform !== "undefined" && Boolean(Platform?.isMobile);
	const isPhone = typeof Platform !== "undefined" && Boolean(Platform?.isPhone);
	let tabRootEl = $state<HTMLDivElement | null>(null);
	let containerWidth = $state(isPhone ? 0 : 960);
	let mobilePane = $state<"list" | "detail">("list");
	let mobileFiltersOpen = $state(false);

	const isProBatch = hasProFeature("vault-health");

	let prefs = $state<OrphanNotesPreferences>(
		untrack(() => resolveOrphanPreferences(plugin.settings?.orphanNotes)),
	);
	let emptyOnly = $state(false);
	let showIgnored = $state(false);
	let folderFilter = $state("");
	let searchQuery = $state("");
	let sortBy = $state<OrphanSortKey>("mtime-desc");
	let excludePanelOpen = $state(false);
	let excludeFolderInput = $state("");
	let excludeTagInput = $state("");

	let items = $state<OrphanNoteItem[]>([]);
	let totalMarkdown = $state(0);
	let ignoredCount = $state(0);
	let isScanning = $state(false);

	let selectedPath = $state<string | null>(null);
	let checkedPaths = $state<string[]>([]);

	let previewText = $state("");
	let isLoadingDetail = $state(false);
	let suggestions = $state<OrphanLinkSuggestion[]>([]);
	let linkDirection = $state<OrphanLinkDirection>("from-orphan");

	let isProcessingAction = $state(false);
	let aiProposal = $state<OrphanAiLinkProposal | null>(null);
	let aiLoadingTargetPath = $state<string | null>(null);

	$effect(() => {
		if (!$isProBatch && (aiProposal !== null || mocFormOpen)) {
			aiProposal = null;
			mocFormOpen = false;
		}
	});

	let confirmBulkTrash = $state(false);
	let mocFormOpen = $state(false);
	let mocPathInput = $state("MOCs/Orphan Notes.md");
	let mocTitleInput = $state("Orphan Notes MOC");
	let mocGroupBy = $state<MocGroupBy>("folder");

	let scanSeq = 0;
	let detailSeq = 0;
	let rescanTimer: number | null = null;
	let detailAbortController: AbortController | null = null;

	const selectedItem = $derived(items.find((i) => i.path === selectedPath) ?? null);
	const isCompactMobile = $derived(isMobile && (isPhone || containerWidth <= 720));
	const effectiveMobilePane = $derived<"list" | "detail" | null>(
		isCompactMobile ? (mobilePane === "detail" && selectedItem ? "detail" : "list") : null,
	);
	const activeMobileFilterCount = $derived(
		(prefs.mode !== "isolated" ? 1 : 0) + (emptyOnly ? 1 : 0) + (showIgnored ? 1 : 0),
	);
	const checkedSet = $derived(new Set(checkedPaths));
	const selectedCount = $derived(checkedPaths.length);
	const allVisibleChecked = $derived(
		items.length > 0 && items.every((item) => checkedSet.has(item.path)),
	);
	const vaultFolders = $derived.by(() => {
		void items;
		return listVaultFolders(plugin.app);
	});
	const vaultTags = $derived.by(() => {
		void items;
		return listVaultTags(plugin.app);
	});
	const excludeRuleCount = $derived(prefs.ignoredFolders.length + prefs.ignoredTags.length);
	const availableExcludeFolders = $derived.by(() => {
		const ignoredSet = new Set(prefs.ignoredFolders.map((f) => normalizeExcludeFolder(f)));
		return vaultFolders.filter((f) => !ignoredSet.has(normalizeExcludeFolder(f)));
	});
	const availableExcludeTags = $derived.by(() => {
		const ignoredSet = new Set(
			prefs.ignoredTags.map((t) => normalizeExcludeTag(t).toLowerCase()),
		);
		return vaultTags.filter((t) => !ignoredSet.has(normalizeExcludeTag(t).toLowerCase()));
	});
	const aiDiffLines = $derived(
		aiProposal ? computeLineDiff(aiProposal.beforeContent, aiProposal.afterContent) : [],
	);

	onMount(() => {
		void runScan();

		let resizeObserver: ResizeObserver | null = null;
		if (isMobile && !isPhone && tabRootEl && typeof ResizeObserver !== "undefined") {
			containerWidth = tabRootEl.clientWidth || containerWidth;
			resizeObserver = new ResizeObserver((entries) => {
				const nextWidth = entries[0]?.contentRect.width;
				if (typeof nextWidth === "number" && nextWidth > 0) {
					containerWidth = nextWidth;
				}
			});
			resizeObserver.observe(tabRootEl);
		}

		const scheduleRescan = () => {
			if (rescanTimer !== null) {
				window.clearTimeout(rescanTimer);
			}
			rescanTimer = window.setTimeout(() => {
				rescanTimer = null;
				void runScan();
			}, 250);
		};

		const vaultRefs = [
			plugin.app.vault?.on?.("create", scheduleRescan),
			plugin.app.vault?.on?.("delete", scheduleRescan),
			plugin.app.vault?.on?.("rename", scheduleRescan),
		].filter((r): r is NonNullable<typeof r> => Boolean(r));
		const metaRef = plugin.app.metadataCache?.on?.("changed", scheduleRescan);

		return () => {
			resizeObserver?.disconnect();
			if (rescanTimer !== null) {
				window.clearTimeout(rescanTimer);
				rescanTimer = null;
			}
			for (const ref of vaultRefs) {
				plugin.app.vault?.offref?.(ref);
			}
			if (metaRef) {
				plugin.app.metadataCache?.offref?.(metaRef);
			}
			detailAbortController?.abort();
			clearCanvasRefCache();
		};
	});

	onDestroy(() => {
		if (rescanTimer !== null) {
			window.clearTimeout(rescanTimer);
			rescanTimer = null;
		}
		detailAbortController?.abort();
	});

	async function persistPreferences(next: OrphanNotesPreferences): Promise<void> {
		prefs = next;
		if (!plugin.settings) return;
		plugin.settings.orphanNotes = { ...next };
		if (typeof plugin.saveSettings === "function") {
			try {
				await plugin.saveSettings();
				syncSettingsStore(plugin.settings);
			} catch (err) {
				debugLogger.logError("batch", normalizeError(err, "Orphan settings save failed"));
			}
		}
	}

	async function runScan(): Promise<void> {
		const seq = ++scanSeq;
		isScanning = true;
		try {
			const excludedPaths = $activeProject?.ragExcludedPaths ?? [];
			const res = await scanOrphanNotes(plugin.app, {
				mode: prefs.mode,
				gracePeriodDays: prefs.gracePeriodDays,
				includeCanvasRefs: prefs.includeCanvasRefs,
				emptyOnly,
				folderFilter,
				searchQuery,
				showIgnored,
				sortBy,
				ignoredPaths: prefs.ignoredPaths,
				ignoredFolders: prefs.ignoredFolders,
				ignoredTags: prefs.ignoredTags,
				excludedPaths,
			});
			if (seq !== scanSeq) return;

			items = res.items;
			totalMarkdown = res.totalMarkdown;
			ignoredCount = res.ignoredCount;

			const visiblePathSet = new Set(res.items.map((i) => i.path));
			checkedPaths = checkedPaths.filter((p) => visiblePathSet.has(p));

			if (selectedPath && !visiblePathSet.has(selectedPath)) {
				selectedPath = res.items[0]?.path ?? null;
			} else if (!selectedPath && res.items.length > 0) {
				selectedPath = res.items[0].path;
			}
		} catch (err) {
			debugLogger.logError("batch", normalizeError(err, "Orphan scan failed"));
		} finally {
			if (seq === scanSeq) {
				isScanning = false;
			}
		}
	}

	$effect(() => {
		const path = selectedPath;
		void loadInspectorForPath(path);
	});

	async function loadInspectorForPath(path: string | null): Promise<void> {
		detailAbortController?.abort();
		aiProposal = null;
		aiLoadingTargetPath = null;

		if (!path) {
			previewText = "";
			suggestions = [];
			isLoadingDetail = false;
			return;
		}

		const abstractFile = plugin.app.vault?.getAbstractFileByPath?.(path);
		if (!(abstractFile instanceof TFile)) {
			previewText = "";
			suggestions = [];
			isLoadingDetail = false;
			return;
		}

		const seq = ++detailSeq;
		const ac = new AbortController();
		detailAbortController = ac;
		isLoadingDetail = true;

		try {
			const excludedPaths = $activeProject?.ragExcludedPaths ?? [];
			const [raw, recs] = await Promise.all([
				plugin.app.vault.read(abstractFile),
				recommendLinksForOrphan(plugin.app, plugin, abstractFile, {
					topK: 5,
					excludedPaths,
				}),
			]);
			if (seq !== detailSeq || ac.signal.aborted) return;
			previewText = raw.slice(0, 1500);
			suggestions = recs;
		} catch (err) {
			if (seq === detailSeq && !ac.signal.aborted) {
				debugLogger.logError("batch", normalizeError(err, "Orphan detail load failed"));
				previewText = "";
				suggestions = [];
			}
		} finally {
			if (seq === detailSeq) {
				isLoadingDetail = false;
			}
		}
	}

	function handleModeChange(mode: OrphanDetectionMode): void {
		void persistPreferences({ ...prefs, mode })
			.then(() => runScan())
			.then(() => onRescan?.());
	}

	function handleGraceDaysChange(val: number): void {
		const safe = Number.isFinite(val) ? Math.max(0, Math.floor(val)) : 7;
		void persistPreferences({ ...prefs, gracePeriodDays: safe })
			.then(() => runScan())
			.then(() => onRescan?.());
	}

	function handleCanvasToggle(checked: boolean): void {
		void persistPreferences({ ...prefs, includeCanvasRefs: checked })
			.then(() => runScan())
			.then(() => onRescan?.());
	}

	function handleArchiveFolderChange(val: string): void {
		void persistPreferences({
			...prefs,
			archiveFolder: val.trim() || DEFAULT_ORPHAN_PREFERENCES.archiveFolder,
		});
	}

	/** 제외 폴더 입력값을 볼트 상대 경로 형식으로 정규화합니다. */
	function normalizeExcludeFolder(raw: string): string {
		const trimmed = raw.trim().replace(/\\/g, "/").replace(/^\/+|\/+$/g, "");
		return trimmed ? normalizePath(trimmed) : "";
	}

	/** 제외 태그 입력값에서 선행 `#`과 공백을 제거합니다. */
	function normalizeExcludeTag(raw: string): string {
		return raw.trim().replace(/^#+/, "").trim();
	}

	/** 제외 폴더를 추가하고 설정 저장 및 재스캔을 수행합니다. */
	async function handleAddIgnoredFolder(raw?: string): Promise<void> {
		const norm = normalizeExcludeFolder(raw ?? excludeFolderInput);
		if (!norm) return;
		const exists = prefs.ignoredFolders.some((f) => normalizeExcludeFolder(f) === norm);
		excludeFolderInput = "";
		if (exists) return;

		await persistPreferences({
			...prefs,
			ignoredFolders: [...prefs.ignoredFolders, norm],
		});
		await runScan();
		onRescan?.();
	}

	/** 제외 폴더를 목록에서 제거하고 재스캔합니다. */
	async function handleRemoveIgnoredFolder(folder: string): Promise<void> {
		const target = normalizeExcludeFolder(folder);
		await persistPreferences({
			...prefs,
			ignoredFolders: prefs.ignoredFolders.filter((f) => normalizeExcludeFolder(f) !== target),
		});
		await runScan();
		onRescan?.();
	}

	/** 제외 태그를 추가하고 설정 저장 및 재스캔을 수행합니다. */
	async function handleAddIgnoredTag(raw?: string): Promise<void> {
		const norm = normalizeExcludeTag(raw ?? excludeTagInput);
		if (!norm) return;
		const lower = norm.toLowerCase();
		const exists = prefs.ignoredTags.some(
			(t) => normalizeExcludeTag(t).toLowerCase() === lower,
		);
		excludeTagInput = "";
		if (exists) return;

		await persistPreferences({
			...prefs,
			ignoredTags: [...prefs.ignoredTags, norm],
		});
		await runScan();
		onRescan?.();
	}

	/** 제외 태그를 목록에서 제거하고 재스캔합니다. */
	async function handleRemoveIgnoredTag(tag: string): Promise<void> {
		const target = normalizeExcludeTag(tag).toLowerCase();
		await persistPreferences({
			...prefs,
			ignoredTags: prefs.ignoredTags.filter(
				(t) => normalizeExcludeTag(t).toLowerCase() !== target,
			),
		});
		await runScan();
		onRescan?.();
	}

	function toggleChecked(path: string): void {
		confirmBulkTrash = false;
		if (checkedSet.has(path)) {
			checkedPaths = checkedPaths.filter((p) => p !== path);
		} else {
			checkedPaths = [...checkedPaths, path];
		}
	}

	function toggleSelectAllVisible(): void {
		confirmBulkTrash = false;
		if (allVisibleChecked) {
			checkedPaths = [];
		} else {
			checkedPaths = items.map((i) => i.path);
		}
	}

	/** 고아 노트 항목을 선택하고, 좁은 모바일 화면에서는 상세(인스펙터) 뷰로 전환합니다. */
	function handleSelectOrphanItem(path: string): void {
		selectedPath = path;
		if (isCompactMobile) {
			mobilePane = "detail";
		}
	}

	function openNote(path: string): void {
		void openLinkTextSafely(plugin.app, path, "", false);
	}

	async function handleToggleIgnore(item: OrphanNoteItem): Promise<void> {
		const norm = normalizePath(item.path);
		const exists = prefs.ignoredPaths.some((p) => normalizePath(p) === norm);
		const nextIgnored = exists
			? prefs.ignoredPaths.filter((p) => normalizePath(p) !== norm)
			: [...prefs.ignoredPaths, norm];

		await persistPreferences({ ...prefs, ignoredPaths: nextIgnored });
		new Notice(
			exists
				? $tStore("batchStudio.orphans.unignoredNotice", { name: item.basename })
				: $tStore("batchStudio.orphans.ignoredNotice", { name: item.basename }),
		);
		if (isCompactMobile && !exists && !showIgnored) {
			mobilePane = "list";
		}
		await runScan();
		onRescan?.();
	}

	async function handleInsertSingleLink(suggestion: OrphanLinkSuggestion): Promise<void> {
		if (!selectedItem || isProcessingAction) return;
		const orphanFile = plugin.app.vault.getAbstractFileByPath(selectedItem.path);
		const targetFile = plugin.app.vault.getAbstractFileByPath(suggestion.path);
		if (!(orphanFile instanceof TFile) || !(targetFile instanceof TFile)) return;

		isProcessingAction = true;
		try {
			const res = await insertOrphanWikiLink(
				plugin.app,
				orphanFile,
				targetFile,
				linkDirection,
			);
			if (res.skipped) {
				new Notice($tStore("batchStudio.orphans.linkAlreadyExists"));
			} else if (res.snapshot) {
				recordOrphanHistory(
					[res.snapshot],
					$tStore("batchStudio.orphans.historyLinkAction", { count: 1 }),
				);
				new Notice(
					$tStore("batchStudio.orphans.linkInsertedNotice", { name: suggestion.basename }),
				);
				await runScan();
				await loadInspectorForPath(selectedPath);
				onRescan?.();
			}
		} catch (err) {
			const msg = formatLlmError(err);
			debugLogger.logError("batch", normalizeError(err, `Insert orphan link failed: ${msg}`));
			new Notice(msg);
		} finally {
			isProcessingAction = false;
		}
	}

	async function handleProposeAiLink(suggestion: OrphanLinkSuggestion): Promise<void> {
		if (!$isProBatch) {
			requestProUpgrade(plugin.app, {
				focusFeature: "vault-health",
				reasonMessage: $tStore("batchStudio.orphans.proAiLinkNotice"),
			});
			return;
		}
		if (!selectedItem || aiLoadingTargetPath || isProcessingAction) return;
		const orphanFile = plugin.app.vault.getAbstractFileByPath(selectedItem.path);
		const targetFile = plugin.app.vault.getAbstractFileByPath(suggestion.path);
		if (!(orphanFile instanceof TFile) || !(targetFile instanceof TFile)) return;

		aiLoadingTargetPath = suggestion.path;
		aiProposal = null;
		try {
			aiProposal = await proposeAiContextualLink(
				plugin.app,
				plugin,
				orphanFile,
				targetFile,
				linkDirection,
			);
		} catch (err) {
			const msg = formatLlmError(err);
			debugLogger.logError("batch", normalizeError(err, `AI contextual link failed: ${msg}`));
			new Notice(msg);
		} finally {
			aiLoadingTargetPath = null;
		}
	}

	async function handleApplyAiProposal(): Promise<void> {
		if (!$isProBatch) {
			requestProUpgrade(plugin.app, {
				focusFeature: "vault-health",
				reasonMessage: $tStore("batchStudio.orphans.proAiLinkNotice"),
			});
			return;
		}
		if (!aiProposal || isProcessingAction) return;
		isProcessingAction = true;
		try {
			const snapshot = await applyAiContextualLinkProposal(plugin.app, aiProposal);
			if (snapshot) {
				recordOrphanHistory(
					[snapshot],
					$tStore("batchStudio.orphans.historyAiLinkAction", { count: 1 }),
				);
				new Notice(
					$tStore("batchStudio.orphans.linkInsertedNotice", {
						name: aiProposal.modifiedFilePath,
					}),
				);
				aiProposal = null;
				await runScan();
				await loadInspectorForPath(selectedPath);
				onRescan?.();
			} else {
				new Notice($tStore("batchStudio.orphans.linkAlreadyExists"));
				aiProposal = null;
			}
		} catch (err) {
			const msg = formatLlmError(err);
			debugLogger.logError("batch", normalizeError(err, `Apply AI link failed: ${msg}`));
			new Notice(msg);
		} finally {
			isProcessingAction = false;
		}
	}

	async function handleArchiveSingle(item: OrphanNoteItem): Promise<void> {
		if (isProcessingAction) return;
		const file = plugin.app.vault.getAbstractFileByPath(item.path);
		if (!(file instanceof TFile)) return;

		isProcessingAction = true;
		try {
			const excludedPaths = $activeProject?.ragExcludedPaths ?? [];
			const res = await archiveOrphanFiles(
				plugin.app,
				[file],
				prefs.archiveFolder,
				excludedPaths,
			);
			if (res.snapshots.length > 0) {
				recordOrphanHistory(
					res.snapshots,
					$tStore("batchStudio.orphans.historyArchiveAction", { count: res.movedCount }),
				);
				new Notice(
					$tStore("batchStudio.orphans.archivedNotice", {
						count: res.movedCount,
						folder: prefs.archiveFolder,
					}),
				);
				if (isCompactMobile) {
					mobilePane = "list";
				}
				await runScan();
				onRescan?.();
			}
		} catch (err) {
			const msg = formatLlmError(err);
			debugLogger.logError("batch", normalizeError(err, `Archive single failed: ${msg}`));
			new Notice(msg);
		} finally {
			isProcessingAction = false;
		}
	}

	async function handleTrashSingle(item: OrphanNoteItem): Promise<void> {
		if (isProcessingAction) return;
		const file = plugin.app.vault.getAbstractFileByPath(item.path);
		if (!(file instanceof TFile)) return;

		isProcessingAction = true;
		try {
			const res = await trashOrphanFiles(plugin.app, [file]);
			if (res.snapshots.length > 0) {
				recordOrphanHistory(
					res.snapshots,
					$tStore("batchStudio.orphans.historyTrashAction", { count: res.trashedCount }),
				);
				new Notice(
					$tStore("batchStudio.orphans.trashedNotice", { count: res.trashedCount }),
				);
				if (isCompactMobile) {
					mobilePane = "list";
				}
				await runScan();
				onRescan?.();
			}
		} catch (err) {
			const msg = formatLlmError(err);
			debugLogger.logError("batch", normalizeError(err, `Trash single failed: ${msg}`));
			new Notice(msg);
		} finally {
			isProcessingAction = false;
		}
	}

	function resolveCheckedFiles(): TFile[] {
		const files: TFile[] = [];
		for (const p of checkedPaths) {
			const f = plugin.app.vault.getAbstractFileByPath(p);
			if (f instanceof TFile) files.push(f);
		}
		return files;
	}

	async function handleBulkLink(): Promise<void> {
		if (!$isProBatch) {
			requestProUpgrade(plugin.app, {
				focusFeature: "vault-health",
				reasonMessage:
					checkedPaths.length > 0
						? $tStore("proUpgrade.contextOrphanBulk", { count: checkedPaths.length })
						: $tStore("batchStudio.orphans.proBulkNotice"),
			});
			return;
		}
		const targetFiles = resolveCheckedFiles();
		if (targetFiles.length === 0 || isProcessingAction) return;

		isProcessingAction = true;
		try {
			const excludedPaths = $activeProject?.ragExcludedPaths ?? [];
			const snapshots = [];
			for (const orphanFile of targetFiles) {
				const recs = await recommendLinksForOrphan(plugin.app, plugin, orphanFile, {
					topK: 1,
					excludedPaths,
				});
				if (recs.length === 0) continue;
				const topFile = plugin.app.vault.getAbstractFileByPath(recs[0].path);
				if (!(topFile instanceof TFile)) continue;
				const res = await insertOrphanWikiLink(
					plugin.app,
					orphanFile,
					topFile,
					linkDirection,
				);
				if (!res.skipped && res.snapshot) {
					snapshots.push(res.snapshot);
				}
			}

			if (snapshots.length > 0) {
				recordOrphanHistory(
					snapshots,
					$tStore("batchStudio.orphans.historyLinkAction", { count: snapshots.length }),
				);
				new Notice(
					$tStore("batchStudio.orphans.bulkLinkDone", { count: snapshots.length }),
				);
				checkedPaths = [];
				await runScan();
				onRescan?.();
			} else {
				new Notice($tStore("batchStudio.orphans.bulkLinkNone"));
			}
		} catch (err) {
			const msg = formatLlmError(err);
			debugLogger.logError("batch", normalizeError(err, `Bulk link failed: ${msg}`));
			new Notice(msg);
		} finally {
			isProcessingAction = false;
		}
	}

	async function handleBulkArchive(): Promise<void> {
		if (!$isProBatch) {
			requestProUpgrade(plugin.app, {
				focusFeature: "vault-health",
				reasonMessage:
					checkedPaths.length > 0
						? $tStore("proUpgrade.contextOrphanBulk", { count: checkedPaths.length })
						: $tStore("batchStudio.orphans.proBulkNotice"),
			});
			return;
		}
		const targetFiles = resolveCheckedFiles();
		if (targetFiles.length === 0 || isProcessingAction) return;

		isProcessingAction = true;
		try {
			const excludedPaths = $activeProject?.ragExcludedPaths ?? [];
			const res = await archiveOrphanFiles(
				plugin.app,
				targetFiles,
				prefs.archiveFolder,
				excludedPaths,
			);
			if (res.snapshots.length > 0) {
				recordOrphanHistory(
					res.snapshots,
					$tStore("batchStudio.orphans.historyArchiveAction", { count: res.movedCount }),
				);
				new Notice(
					$tStore("batchStudio.orphans.archivedNotice", {
						count: res.movedCount,
						folder: prefs.archiveFolder,
					}),
				);
				checkedPaths = [];
				await runScan();
				onRescan?.();
			}
		} catch (err) {
			const msg = formatLlmError(err);
			debugLogger.logError("batch", normalizeError(err, `Bulk archive failed: ${msg}`));
			new Notice(msg);
		} finally {
			isProcessingAction = false;
		}
	}

	async function handleBulkTrash(): Promise<void> {
		if (!$isProBatch) {
			requestProUpgrade(plugin.app, {
				focusFeature: "vault-health",
				reasonMessage:
					checkedPaths.length > 0
						? $tStore("proUpgrade.contextOrphanBulk", { count: checkedPaths.length })
						: $tStore("batchStudio.orphans.proBulkNotice"),
			});
			return;
		}
		const targetFiles = resolveCheckedFiles();
		if (targetFiles.length === 0 || isProcessingAction) return;

		confirmBulkTrash = false;
		isProcessingAction = true;
		try {
			const res = await trashOrphanFiles(plugin.app, targetFiles);
			if (res.snapshots.length > 0) {
				recordOrphanHistory(
					res.snapshots,
					$tStore("batchStudio.orphans.historyTrashAction", { count: res.trashedCount }),
				);
				new Notice(
					$tStore("batchStudio.orphans.trashedNotice", { count: res.trashedCount }),
				);
				checkedPaths = [];
				await runScan();
				onRescan?.();
			}
		} catch (err) {
			const msg = formatLlmError(err);
			debugLogger.logError("batch", normalizeError(err, `Bulk trash failed: ${msg}`));
			new Notice(msg);
		} finally {
			isProcessingAction = false;
		}
	}

	function handleOpenMocForm(): void {
		if (!$isProBatch) {
			requestProUpgrade(plugin.app, {
				focusFeature: "vault-health",
				reasonMessage: $tStore("batchStudio.orphans.proMocNotice"),
			});
			return;
		}
		mocFormOpen = !mocFormOpen;
	}

	async function handleCreateMoc(): Promise<void> {
		if (!$isProBatch) return;
		const targetFiles = resolveCheckedFiles();
		if (targetFiles.length === 0 || isProcessingAction) return;

		isProcessingAction = true;
		try {
			const excludedPaths = $activeProject?.ragExcludedPaths ?? [];
			const res = await createOrAppendOrphanMoc(
				plugin.app,
				targetFiles,
				mocPathInput,
				mocTitleInput,
				mocGroupBy,
				excludedPaths,
			);
			if (res.snapshot) {
				recordOrphanHistory(
					[res.snapshot],
					$tStore("batchStudio.orphans.historyMocAction", { count: res.addedCount }),
				);
			}
			new Notice(
				$tStore("batchStudio.orphans.mocSavedNotice", {
					path: res.mocPath,
					count: res.addedCount,
				}),
			);
			mocFormOpen = false;
			checkedPaths = [];
			await runScan();
			onRescan?.();
		} catch (err) {
			const msg = formatLlmError(err);
			debugLogger.logError("batch", normalizeError(err, `Create MOC failed: ${msg}`));
			new Notice(msg);
		} finally {
			isProcessingAction = false;
		}
	}

	function handleSendToWorkspace(): void {
		const ok = sendOrphansToWorkspace(prefs.mode);
		if (!ok) {
			new Notice($tStore("batchStudio.execution.alreadyRunningNotice"));
			return;
		}
		void activateMainView(plugin.app.workspace, BATCH_STUDIO_VIEW_TYPE);
	}

	function formatSize(bytes: number): string {
		if (bytes < 1024) return `${bytes} B`;
		return `${(bytes / 1024).toFixed(1)} KB`;
	}

	function formatDate(ts: number): string {
		if (!ts) return "-";
		return new Date(ts).toLocaleDateString();
	}
</script>

<div
	class="lumina-orphan-tab"
	class:is-mobile-detail={effectiveMobilePane === "detail"}
	bind:this={tabRootEl}
>
	<!-- 상단 필터 및 제어 바 -->
	<BatchOrphanToolbar
		{prefs}
		bind:emptyOnly
		bind:showIgnored
		bind:folderFilter
		bind:searchQuery
		bind:sortBy
		bind:excludePanelOpen
		bind:excludeFolderInput
		bind:excludeTagInput
		bind:mobileFiltersOpen
		{isCompactMobile}
		{activeMobileFilterCount}
		{excludeRuleCount}
		{ignoredCount}
		{isScanning}
		{vaultFolders}
		{availableExcludeFolders}
		{availableExcludeTags}
		{normalizeExcludeTag}
		onModeChange={handleModeChange}
		onGraceDaysChange={handleGraceDaysChange}
		onCanvasToggle={handleCanvasToggle}
		onScan={runScan}
		onAddIgnoredFolder={handleAddIgnoredFolder}
		onRemoveIgnoredFolder={handleRemoveIgnoredFolder}
		onAddIgnoredTag={handleAddIgnoredTag}
		onRemoveIgnoredTag={handleRemoveIgnoredTag}
		onSendToWorkspace={handleSendToWorkspace}
	/>

	<!-- 본문 2단 마스터-디테일 영역 -->
	<div
		class="lumina-orphan-workbench"
		class:is-mobile-list={effectiveMobilePane === "list"}
		class:is-mobile-detail={effectiveMobilePane === "detail"}
	>
		<BatchOrphanListPane
			{items}
			{totalMarkdown}
			{isScanning}
			{selectedPath}
			{checkedSet}
			{selectedCount}
			{allVisibleChecked}
			isProBatch={$isProBatch}
			{isProcessingAction}
			bind:confirmBulkTrash
			{mocFormOpen}
			bind:mocPathInput
			bind:mocTitleInput
			bind:mocGroupBy
			{formatDate}
			{formatSize}
			onToggleSelectAllVisible={toggleSelectAllVisible}
			onToggleChecked={toggleChecked}
			onSelectItem={handleSelectOrphanItem}
			onBulkLink={handleBulkLink}
			onBulkArchive={handleBulkArchive}
			onOpenMocForm={handleOpenMocForm}
			onRequestBulkTrashConfirm={() => {
				if (!$isProBatch) {
					requestProUpgrade(plugin.app, {
						focusFeature: "vault-health",
						reasonMessage:
							checkedPaths.length > 0
								? $tStore("proUpgrade.contextOrphanBulk", {
										count: checkedPaths.length,
									})
								: $tStore("batchStudio.orphans.proBulkNotice"),
					});
					return;
				}
				confirmBulkTrash = true;
			}}
			onConfirmBulkTrash={handleBulkTrash}
			onCreateMoc={handleCreateMoc}
		/>

		<BatchOrphanInspector
			{isCompactMobile}
			{selectedItem}
			{vaultFolders}
			archiveFolder={prefs.archiveFolder}
			{isProcessingAction}
			{isLoadingDetail}
			{suggestions}
			bind:linkDirection
			isProBatch={$isProBatch}
			{aiLoadingTargetPath}
			bind:aiProposal
			{aiDiffLines}
			{previewText}
			onMobileBack={() => (mobilePane = "list")}
			onOpenNote={openNote}
			onArchiveFolderChange={handleArchiveFolderChange}
			onArchiveSingle={handleArchiveSingle}
			onTrashSingle={handleTrashSingle}
			onToggleIgnore={handleToggleIgnore}
			onInsertSingleLink={handleInsertSingleLink}
			onProposeAiLink={handleProposeAiLink}
			onApplyAiProposal={handleApplyAiProposal}
		/>
	</div>
</div>

<style>
	.lumina-orphan-tab {
		display: flex;
		flex-direction: column;
		flex: 1;
		min-height: 0;
		max-width: 100%;
		overflow: hidden;
		overflow-x: hidden;
	}

	.lumina-orphan-workbench {
		display: grid;
		grid-template-columns: minmax(270px, 370px) minmax(0, 1fr);
		flex: 1;
		min-height: 0;
		overflow: hidden;
	}

	/* 좁은 모바일(폰·태블릿 분할창)에서만 1열 스택 적용하여 태블릿 가로폭에서는 2단 레이아웃 유지 */
	@container (max-width: 720px) {
		:global(body.is-mobile) .lumina-orphan-workbench {
			grid-template-columns: 1fr;
			grid-template-rows: minmax(200px, 44%) minmax(0, 1fr);
		}

		:global(body.is-mobile) .lumina-orphan-workbench :global(.lumina-orphan-list-pane) {
			border-right: none;
			border-bottom: 1px solid var(--background-modifier-border);
		}
	}

	/* 좁은 모바일 화면 목록/상세(Master-Detail) 전환 레이아웃 */
	:global(body.is-mobile) .lumina-orphan-tab.is-mobile-detail :global(.lumina-orphan-toolbar) {
		display: none;
	}

	:global(body.is-mobile) .lumina-orphan-workbench.is-mobile-list,
	:global(body.is-mobile) .lumina-orphan-workbench.is-mobile-detail {
		grid-template-columns: 1fr;
		grid-template-rows: minmax(0, 1fr);
	}

	:global(body.is-mobile) .lumina-orphan-workbench.is-mobile-list :global(.lumina-orphan-inspector),
	:global(body.is-mobile) .lumina-orphan-workbench.is-mobile-detail :global(.lumina-orphan-list-pane) {
		display: none;
	}

	:global(body.is-mobile) .lumina-orphan-workbench.is-mobile-list :global(.lumina-orphan-list-pane) {
		border-right: none;
		border-bottom: none;
	}
</style>
