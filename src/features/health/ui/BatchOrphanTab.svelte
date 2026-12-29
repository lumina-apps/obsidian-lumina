<script lang="ts">
	import { Platform } from "obsidian";
	import { onDestroy, onMount, untrack } from "svelte";
	import type LuminaPlugin from "../../../main";
	import type { MocGroupBy } from "../../../core/mcp/server/handlers/utils/mocUtils";
	import { hasProFeature } from "../../../core/store/entitlementStore";
	import { activeProject, activeProjectId } from "../../../core/store/projectStore";
	import { settingsStore } from "../../../core/store/settingsStore";
	import type {
		OrphanAiLinkProposal,
		OrphanDetectionMode,
		OrphanLinkDirection,
		OrphanLinkSuggestion,
		OrphanNoteItem,
		OrphanNotesPreferences,
		OrphanSortKey,
	} from "../../../shared/types/orphan.types";
	import {
		DEFAULT_ORPHAN_PREFERENCES,
		resolveEffectiveHealthIgnoredFolders,
		resolveOrphanPreferences,
	} from "../../../shared/utils/orphanUtils";
	import { openLinkTextSafely } from "../../../shared/utils/workspaceNavUtils";
	import { computeLineDiff } from "../../../shared/utils/lineDiff";
	import { useContainerWidth } from "../../../shared/utils/useContainerWidth.svelte.ts";
	import { listVaultFolders, listVaultTags } from "../../../shared/utils/vaultQueryUtils";
	import { createOrphanActionRunner } from "../orphans/orphanActionRunner";
	import {
		computeAddedIgnoredFolder,
		computeAddedIgnoredTag,
		computeRemovedIgnoredFolder,
		computeRemovedIgnoredTag,
		formatOrphanDate,
		formatOrphanSize,
		normalizeExcludeFolder,
		normalizeExcludeTag,
		persistOrphanPreferences,
	} from "../orphans/orphanPreferencesHelper";
	import { createOrphanScanCoordinator } from "../orphans/orphanScanCoordinator";
	import BatchOrphanInspector from "./BatchOrphanInspector.svelte";
	import BatchOrphanListPane from "./BatchOrphanListPane.svelte";
	import BatchOrphanToolbar from "./BatchOrphanToolbar.svelte";

	let {
		plugin,
		onRescan,
		onOrphansSynced,
	}: {
		plugin: LuminaPlugin;
		onRescan?: () => void;
		onOrphansSynced?: (payload: { items: OrphanNoteItem[]; totalMarkdown: number }) => void;
	} = $props();

	// 모바일(폰·720px 이하 분할창)과 좁은 데스크탑 패널(640px 이하)에서 목록↔상세(Master-Detail) 전환을 활성화합니다.
	const DESKTOP_COMPACT_BREAKPOINT_PX = 640;
	const MOBILE_COMPACT_BREAKPOINT_PX = 720;
	const isMobile = typeof Platform !== "undefined" && Boolean(Platform?.isMobile);
	const isPhone = typeof Platform !== "undefined" && Boolean(Platform?.isPhone);
	let tabRootEl = $state<HTMLDivElement | null>(null);
	const container = useContainerWidth(() => tabRootEl, {
		mobileOnly: false,
		fallbackWidth: isPhone ? 0 : 960,
	});
	let mobilePane = $state<"list" | "detail">("list");
	let mobileFiltersOpen = $state(false);

	const isProBatch = hasProFeature("vault-health");

	let prefs = $state<OrphanNotesPreferences>(
		untrack(() => resolveOrphanPreferences(plugin.settings?.orphanNotes)),
	);

	// 외부 또는 타 뷰에서 orphanNotes 설정이 변경되면 로컬 상태를 동기화합니다.
	let lastSettingsOrphanRef: unknown = undefined;
	$effect(() => {
		const external = $settingsStore?.orphanNotes;
		if (lastSettingsOrphanRef === undefined) {
			lastSettingsOrphanRef = external;
			return;
		}
		if (external === lastSettingsOrphanRef) return;
		lastSettingsOrphanRef = external;
		prefs = resolveOrphanPreferences(plugin.settings?.orphanNotes ?? external);
	});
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

	const selectedItem = $derived(items.find((i) => i.path === selectedPath) ?? null);
	const isCompactMobile = $derived(
		isMobile
			? isPhone || container.width <= MOBILE_COMPACT_BREAKPOINT_PX
			: container.width <= DESKTOP_COMPACT_BREAKPOINT_PX,
	);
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

	async function persistPreferences(patch: Partial<OrphanNotesPreferences>): Promise<void> {
		const resolved = await persistOrphanPreferences(plugin, patch);
		prefs = resolved;
	}

	let cancelAiAction: () => void = () => {
		aiProposal = null;
		aiLoadingTargetPath = null;
	};

	const coordinator = createOrphanScanCoordinator({
		getPlugin: () => plugin,
		getScanOptions: () => ({
			mode: prefs.mode,
			gracePeriodDays: prefs.gracePeriodDays,
			includeCanvasRefs: prefs.includeCanvasRefs,
			emptyOnly,
			folderFilter,
			searchQuery,
			showIgnored,
			sortBy,
			ignoredPaths: prefs.ignoredPaths,
			ignoredFolders: resolveEffectiveHealthIgnoredFolders(prefs),
			ignoredTags: prefs.ignoredTags,
			excludedPaths: $activeProject?.ragExcludedPaths ?? [],
		}),
		getExcludedPaths: () => $activeProject?.ragExcludedPaths ?? [],
		getCheckedPaths: () => checkedPaths,
		setCheckedPaths: (paths) => {
			checkedPaths = paths;
		},
		getSelectedPath: () => selectedPath,
		setSelectedPath: (path) => {
			selectedPath = path;
		},
		setItems: (nextItems) => {
			items = nextItems;
		},
		setTotalMarkdown: (count) => {
			totalMarkdown = count;
		},
		setIgnoredCount: (count) => {
			ignoredCount = count;
		},
		setIsScanning: (val) => {
			isScanning = val;
		},
		setPreviewText: (text) => {
			previewText = text;
		},
		setSuggestions: (recs) => {
			suggestions = recs;
		},
		setIsLoadingDetail: (val) => {
			isLoadingDetail = val;
		},
		clearAiProposal: () => {
			cancelAiAction();
		},
		onScanCompleted: (result) => {
			// 검색어·폴더·빈노트·무시노트 필터가 모두 꺼진 기본 뷰 결과만 상위 리포트 배지와 동기화
			if (!emptyOnly && !showIgnored && !folderFilter.trim() && !searchQuery.trim()) {
				onOrphansSynced?.(result);
			}
		},
	});

	const actions = createOrphanActionRunner({
		getPlugin: () => plugin,
		getPrefs: () => prefs,
		updatePrefs: persistPreferences,
		getExcludedPaths: () => $activeProject?.ragExcludedPaths ?? [],
		getIsProBatch: () => $isProBatch,
		getIsCompactMobile: () => isCompactMobile,
		setMobilePane: (pane) => {
			mobilePane = pane;
		},
		getShowIgnored: () => showIgnored,
		getSelectedItem: () => selectedItem,
		getSelectedPath: () => selectedPath,
		getCheckedPaths: () => checkedPaths,
		setCheckedPaths: (paths) => {
			checkedPaths = paths;
		},
		getLinkDirection: () => linkDirection,
		getIsProcessingAction: () => isProcessingAction,
		setIsProcessingAction: (val) => {
			isProcessingAction = val;
		},
		getAiProposal: () => aiProposal,
		setAiProposal: (val) => {
			aiProposal = val;
		},
		getAiLoadingTargetPath: () => aiLoadingTargetPath,
		setAiLoadingTargetPath: (val) => {
			aiLoadingTargetPath = val;
		},
		setConfirmBulkTrash: (val) => {
			confirmBulkTrash = val;
		},
		getMocFormOpen: () => mocFormOpen,
		setMocFormOpen: (val) => {
			mocFormOpen = val;
		},
		getMocInputs: () => ({
			path: mocPathInput,
			title: mocTitleInput,
			groupBy: mocGroupBy,
		}),
		runScan: coordinator.runScan,
		loadInspectorForPath: coordinator.loadInspectorForPath,
		onRescan: () => onRescan?.(),
	});
	cancelAiAction = actions.cancelAiProposal;

	onMount(() => {
		void coordinator.runScan();
		coordinator.subscribeVaultEvents();

		return () => {
			coordinator.destroy();
		};
	});

	onDestroy(() => {
		actions.cancelAiProposal();
		coordinator.destroy();
	});

	$effect(() => {
		const path = selectedPath;
		void coordinator.loadInspectorForPath(path);
	});

	// 활성 프로젝트 전환 시 선택·체크·확인 바·AI 제안을 초기화하고 새 프로젝트 기준으로 재스캔합니다.
	let lastProjectId: string | null = null;
	$effect(() => {
		const nextPid = $activeProjectId ?? "";
		if (lastProjectId === null) {
			lastProjectId = nextPid;
			return;
		}
		if (nextPid === lastProjectId) return;
		lastProjectId = nextPid;
		untrack(() => {
			actions.cancelAiProposal();
			checkedPaths = [];
			selectedPath = null;
			confirmBulkTrash = false;
			mocFormOpen = false;
			mobilePane = "list";
			void coordinator.runScan();
		});
	});

	function handleModeChange(mode: OrphanDetectionMode): void {
		void persistPreferences({ mode })
			.then(() => coordinator.runScan())
			.then(() => onRescan?.());
	}

	function handleGraceDaysChange(val: number): void {
		const safe = Number.isFinite(val) ? Math.max(0, Math.floor(val)) : 7;
		void persistPreferences({ gracePeriodDays: safe })
			.then(() => coordinator.runScan())
			.then(() => onRescan?.());
	}

	function handleCanvasToggle(checked: boolean): void {
		void persistPreferences({ includeCanvasRefs: checked })
			.then(() => coordinator.runScan())
			.then(() => onRescan?.());
	}

	function handleArchiveFolderChange(val: string): void {
		void persistPreferences({
			archiveFolder: val.trim() || DEFAULT_ORPHAN_PREFERENCES.archiveFolder,
		});
	}

	/** 제외 폴더를 추가하고 설정 저장 및 재스캔을 수행합니다. */
	async function handleAddIgnoredFolder(raw?: string): Promise<void> {
		const source = raw ?? excludeFolderInput;
		if (!normalizeExcludeFolder(source)) return;
		excludeFolderInput = "";
		const { next, added } = computeAddedIgnoredFolder(prefs, source);
		if (!added) return;

		await persistPreferences({ ignoredFolders: next.ignoredFolders });
		await coordinator.runScan();
		onRescan?.();
	}

	/** 제외 폴더를 목록에서 제거하고 재스캔합니다. */
	async function handleRemoveIgnoredFolder(folder: string): Promise<void> {
		const next = computeRemovedIgnoredFolder(prefs, folder);
		await persistPreferences({ ignoredFolders: next.ignoredFolders });
		await coordinator.runScan();
		onRescan?.();
	}

	/** 제외 태그를 추가하고 설정 저장 및 재스캔을 수행합니다. */
	async function handleAddIgnoredTag(raw?: string): Promise<void> {
		const source = raw ?? excludeTagInput;
		if (!normalizeExcludeTag(source)) return;
		excludeTagInput = "";
		const { next, added } = computeAddedIgnoredTag(prefs, source);
		if (!added) return;

		await persistPreferences({ ignoredTags: next.ignoredTags });
		await coordinator.runScan();
		onRescan?.();
	}

	/** 제외 태그를 목록에서 제거하고 재스캔합니다. */
	async function handleRemoveIgnoredTag(tag: string): Promise<void> {
		const next = computeRemovedIgnoredTag(prefs, tag);
		await persistPreferences({ ignoredTags: next.ignoredTags });
		await coordinator.runScan();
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
		onScan={coordinator.runScan}
		onAddIgnoredFolder={handleAddIgnoredFolder}
		onRemoveIgnoredFolder={handleRemoveIgnoredFolder}
		onAddIgnoredTag={handleAddIgnoredTag}
		onRemoveIgnoredTag={handleRemoveIgnoredTag}
		onSendToWorkspace={actions.sendToWorkspace}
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
			formatDate={formatOrphanDate}
			formatSize={formatOrphanSize}
			onToggleSelectAllVisible={toggleSelectAllVisible}
			onToggleChecked={toggleChecked}
			onSelectItem={handleSelectOrphanItem}
			onBulkLink={actions.bulkLink}
			onBulkArchive={actions.bulkArchive}
			onOpenMocForm={actions.openMocForm}
			onRequestBulkTrashConfirm={actions.requestBulkTrashConfirm}
			onConfirmBulkTrash={actions.bulkTrash}
			onCreateMoc={actions.createMoc}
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
			onArchiveSingle={actions.archiveSingle}
			onTrashSingle={actions.trashSingle}
			onToggleIgnore={actions.toggleIgnore}
			onInsertSingleLink={actions.insertSingleLink}
			onProposeAiLink={actions.proposeAiLink}
			onApplyAiProposal={actions.applyAiProposal}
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

	/* 좁은 화면(모바일 및 좁은 데스크탑 분할창) 목록/상세(Master-Detail) 전환 레이아웃 */
	.lumina-orphan-tab.is-mobile-detail :global(.lumina-orphan-toolbar) {
		display: none;
	}

	.lumina-orphan-workbench.is-mobile-list,
	.lumina-orphan-workbench.is-mobile-detail {
		grid-template-columns: 1fr;
		grid-template-rows: minmax(0, 1fr);
	}

	.lumina-orphan-workbench.is-mobile-list :global(.lumina-orphan-inspector),
	.lumina-orphan-workbench.is-mobile-detail :global(.lumina-orphan-list-pane) {
		display: none;
	}

	.lumina-orphan-workbench.is-mobile-list :global(.lumina-orphan-list-pane) {
		border-right: none;
		border-bottom: none;
	}
</style>
