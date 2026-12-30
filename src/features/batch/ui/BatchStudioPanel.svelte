<script lang="ts">
	import { Platform } from "obsidian";
	import { onDestroy, onMount, untrack } from "svelte";
	import type LuminaPlugin from "../../../main";
	import {
		batchQueueCounts,
		batchStore,
		createDefaultFolderMoveConfig,
		patchBatchState,
	} from "../../../core/store/batchStore";
	import { watchStagedCount } from "../../../core/store/batchWatchStore";
	import {
		FREE_MAX_BATCH_FILES,
		hasProFeature,
	} from "../../../core/store/entitlementStore";
	import { settingsStore, verifiedProviders } from "../../../core/store/settingsStore";
	import { activeProject } from "../../../core/store/projectStore";
	import { tStore } from "../../../shared/locales/index";
	import type { BatchRecipeId } from "../../../shared/types/batch.types";
	import BatchHistoryPane from "../../../shared/ui/BatchHistoryPane.svelte";
	import StudioTabHeader, {
		type StudioTabItem,
	} from "../../../shared/ui/StudioTabHeader.svelte";
	import { toProviderModelValue } from "../../../shared/utils/modelUtils";
	import { openSettingsTab } from "../../../shared/utils/openSettingsTab";
	import { resolveEffectiveHealthIgnoredFolders } from "../../../shared/utils/orphanUtils";
	import { useContainerWidth } from "../../../shared/utils/useContainerWidth.svelte.ts";
	import { subscribeVaultEvents } from "../../../shared/utils/vaultWatchHelper";
	import { openLinkTextSafely } from "../../../shared/utils/workspaceNavUtils";
	import { BatchStudioController } from "../batchController";
	import {
		computeLineDiff,
		estimateBatchResources,
		listVaultFolders,
		resolveAsyncTargetFiles,
		resolveTargetFiles,
	} from "../batchTargetResolver";
	import {
		getBatchEligibleProviders,
		getResolvedBatchAutoLlmInfo,
	} from "../recipes/batchRecipes";
	import BatchSetupPane from "./BatchSetupPane.svelte";
	import BatchWatchTab from "./BatchWatchTab.svelte";
	import BatchWorkspacePane from "./BatchWorkspacePane.svelte";

	let { plugin }: { plugin: LuminaPlugin } = $props();

	// 데스크탑 환경에는 영향을 주지 않도록 Platform.isMobile 하위에서만 좁은 모바일 목록/상세 전환을 활성화합니다.
	const isMobile = typeof Platform !== "undefined" && Boolean(Platform?.isMobile);
	const isPhone = typeof Platform !== "undefined" && Boolean(Platform?.isPhone);
	let studioRootEl = $state<HTMLDivElement | null>(null);
	const container = useContainerWidth(() => studioRootEl, {
		mobileOnly: true,
		fallbackWidth: isPhone ? 0 : 960,
	});
	let mobileWorkspacePane = $state<"list" | "detail">("list");

	const controller = untrack(() => new BatchStudioController(plugin));

	let vaultTick = $state(0);

	// 볼트 파일 및 메타데이터 변화 시 대상 노트 수 재계산 트리거 (대량 변경 시 디바운스로 부하 방지)
	onMount(() => {
		let bumpTimer: number | null = null;
		const bump = () => {
			if (bumpTimer !== null) {
				window.clearTimeout(bumpTimer);
			}
			bumpTimer = window.setTimeout(() => {
				bumpTimer = null;
				vaultTick++;
			}, 200);
		};
		const unsubVault = subscribeVaultEvents(plugin.app, ["create", "delete", "rename"], bump);
		const metaRef = plugin.app.metadataCache?.on("changed", bump);

		return () => {
			if (bumpTimer !== null) {
				window.clearTimeout(bumpTimer);
				bumpTimer = null;
			}
			unsubVault();
			if (metaRef) {
				plugin.app.metadataCache?.offref(metaRef);
			}
		};
	});

	onDestroy(() => {
		// 탭을 닫아도 실행 중인 배치가 계속 돌 수 있게 controller는 cancel하지 않고,
		// 플러그인 언로드 시 main.ts에서 abortActiveBatchRun()을 호출합니다.
	});

	const state = $derived($batchStore);
	const counts = $derived($batchQueueCounts);
	const isProBatch = hasProFeature("batch-studio");
	const isRunningOrPaused = $derived(
		state.runState === "running" || state.runState === "paused",
	);

	$effect(() => {
		if (!$isProBatch && state.activeRecipeId === "custom-prompt" && !isRunningOrPaused) {
			patchBatchState({ activeRecipeId: "frontmatter" });
		}
	});

	// 사용 가능한 프로바이더 및 모델 옵션
	const liveSettings = $derived($settingsStore ?? plugin.settings);
	const eligibleProviders = $derived(getBatchEligibleProviders($verifiedProviders));
	const autoResolvedLlmInfo = $derived.by(() => {
		const activeSettings = liveSettings;
		void $verifiedProviders;
		return getResolvedBatchAutoLlmInfo({ ...plugin, settings: activeSettings } as LuminaPlugin);
	});
	const autoModelOptionLabel = $derived(
		autoResolvedLlmInfo
			? `${$tStore("batchStudio.options.modelAutoTask")} · [${autoResolvedLlmInfo.providerName}] ${autoResolvedLlmInfo.modelId}`
			: $tStore("batchStudio.options.modelAutoTask"),
	);

	/** LLM 연결 설정 탭으로 이동합니다. */
	function openConnectionsSettings(): void {
		plugin.settingTab?.navigateTo?.("connections");
		openSettingsTab(plugin.app, plugin.manifest?.id ?? "lumina");
	}
	const modelOptions = $derived.by(() => {
		const opts: Array<{ value: string; label: string; providerType: string }> = [];
		for (const p of eligibleProviders) {
			for (const m of p.availableModels) {
				opts.push({
					value: toProviderModelValue(p.id, m),
					label: `${p.type} · ${m}`,
					providerType: p.type,
				});
			}
		}
		return opts;
	});

	const selectedModelValue = $derived(
		state.recipeOptions.providerId && state.recipeOptions.modelId
			? toProviderModelValue(state.recipeOptions.providerId, state.recipeOptions.modelId)
			: "",
	);

	const activeProviderType = $derived.by(() => {
		if (state.recipeOptions.providerId) {
			return (
				eligibleProviders.find((p) => p.id === state.recipeOptions.providerId)?.type ??
				undefined
			);
		}
		const resolvedId = autoResolvedLlmInfo?.providerId;
		return (
			eligibleProviders.find((p) => p.id === resolvedId)?.type ?? eligibleProviders[0]?.type
		);
	});

	// 볼트 내 폴더 목록 (자동완성용)
	const vaultFolders = $derived.by(() => {
		void vaultTick;
		return listVaultFolders(plugin.app);
	});

	const orphanPreferences = $derived($settingsStore?.orphanNotes ?? plugin.settings?.orphanNotes);

	// 볼트 건강검진 제외 규칙 활성화 시 실제로 제외되는 폴더·태그 목록
	const healthIgnoredEntries = $derived.by(() => {
		const folders = resolveEffectiveHealthIgnoredFolders(orphanPreferences);
		const tags = (orphanPreferences?.ignoredTags ?? [])
			.map((tag) => tag.trim().replace(/^#+/, ""))
			.filter((tag) => tag.length > 0)
			.map((tag) => `#${tag}`);
		return [...folders, ...tags];
	});

	// 필터링된 대상 노트 및 리소스 추산
	const resolution = $derived.by(() => {
		void vaultTick;
		return resolveTargetFiles(
			plugin.app,
			state.scopeConfig,
			state.activeRecipeId,
			state.recipeOptions,
			$activeProject?.ragExcludedPaths ?? [],
			orphanPreferences,
		);
	});

	// 본문 최소 글자 수 및 요약 콜아웃 스마트 스킵 비동기 사전 필터링 결과·mtime 캐시
	const bodyLengthCache = new Map<string, { mtime: number; bodyLength: number }>();
	const summaryCalloutCache = new Map<string, { mtime: number; hasCallout: boolean }>();
	let asyncFilterResult = $state<{
		summarySkip: boolean;
		files: typeof resolution.matched;
	} | null>(null);
	let isSummaryFiltering = $state(false);
	let asyncFilterSeq = 0;

	const isSummarySkipActive = $derived(
		state.activeRecipeId === "summary-callout" && state.scopeConfig.skipIfAlreadyHasTarget,
	);

	$effect(() => {
		const isSummarySkip = isSummarySkipActive;
		const minContentLength = state.scopeConfig.minContentLength;
		const activeRecipeId = state.activeRecipeId;
		const needsAsyncFilter = isSummarySkip || minContentLength > 0;
		const isWorkspaceTab = state.activeMainTab === "workspace";
		const candidates = resolution.matched;
		void counts.applied;
		void vaultTick;

		if (!needsAsyncFilter || candidates.length === 0) {
			asyncFilterSeq++;
			asyncFilterResult = null;
			isSummaryFiltering = false;
			return;
		}
		if (!isWorkspaceTab) {
			return;
		}

		// 요약 콜아웃 스킵 활성 시에만 필터링 중 표시·버튼 잠금으로 전체 개수 깜빡임을 방지합니다.
		isSummaryFiltering = isSummarySkip;
		const seq = ++asyncFilterSeq;
		void resolveAsyncTargetFiles(plugin.app, candidates, {
			minContentLength,
			recipeId: activeRecipeId,
			skipIfAlreadyHasTarget: isSummarySkip,
			bodyLengthCache,
			summaryCalloutCache,
		}).then((filtered) => {
			if (seq === asyncFilterSeq) {
				asyncFilterResult = { summarySkip: isSummarySkip, files: filtered };
				if (isSummarySkip) {
					isSummaryFiltering = false;
				}
			}
		});
	});

	const resolvedMatchedFiles = $derived.by(() => {
		if (isSummarySkipActive) {
			if (resolution.matched.length === 0) return [];
			return asyncFilterResult?.summarySkip === true ? asyncFilterResult.files : [];
		}
		if (state.scopeConfig.minContentLength > 0) {
			return asyncFilterResult?.summarySkip === false
				? asyncFilterResult.files
				: resolution.matched;
		}
		return resolution.matched;
	});
	const resolvedSkippedCount = $derived(
		isSummarySkipActive && asyncFilterResult?.summarySkip !== true
			? resolution.skippedCount
			: resolution.skippedCount +
					Math.max(0, resolution.matched.length - resolvedMatchedFiles.length),
	);

	const effectiveMatchedForEstimate = $derived(
		$isProBatch ? resolvedMatchedFiles : resolvedMatchedFiles.slice(0, FREE_MAX_BATCH_FILES),
	);
	const lockedPreviewCount = $derived(
		!$isProBatch ? Math.max(0, resolvedMatchedFiles.length - FREE_MAX_BATCH_FILES) : 0,
	);

	const moveConfig = $derived(
		state.recipeOptions.moveConfig ?? createDefaultFolderMoveConfig("fixed"),
	);
	const isLocalOnlyRecipe = $derived(
		state.activeRecipeId === "autolink" ||
			(state.activeRecipeId === "folder-move" && moveConfig.mode !== "ai-route"),
	);

	const resourceEstimate = $derived(
		estimateBatchResources(
			effectiveMatchedForEstimate,
			state.activeRecipeId,
			activeProviderType,
			moveConfig.mode,
		),
	);

	// 필터된 큐 목록
	const filteredQueue = $derived.by(() => {
		const f = state.queueFilter;
		if (f === "all") return state.queue;
		return state.queue.filter((item) => item.status === f);
	});

	const stagedItems = $derived(state.queue.filter((q) => q.status === "staged"));
	const allStagedSelected = $derived(
		stagedItems.length > 0 && stagedItems.every((q) => q.selected),
	);

	// 우측 검수 패널에 표시할 선택 항목
	const selectedItem = $derived(
		state.queue.find((q) => q.path === state.selectedPath) ?? null,
	);

	const isCompactMobile = $derived(isMobile && (isPhone || container.width <= 720));
	const effectiveMobileWorkspacePane = $derived<"list" | "detail" | null>(
		isCompactMobile ? (mobileWorkspacePane === "detail" && selectedItem ? "detail" : "list") : null,
	);

	$effect(() => {
		if (isMobile && state.queue.length === 0) {
			mobileWorkspacePane = "list";
		}
	});

	const selectedLineDiff = $derived.by(() => {
		if (
			selectedItem?.proposed?.kind === "content" &&
			selectedItem.proposed.beforeContent !== undefined &&
			selectedItem.proposed.afterContent !== undefined
		) {
			return computeLineDiff(
				selectedItem.proposed.beforeContent,
				selectedItem.proposed.afterContent,
			);
		}
		return [];
	});

	const sampleLineDiff = $derived.by(() => {
		if (
			state.sampleResult?.kind === "content" &&
			state.sampleResult.beforeContent !== undefined &&
			state.sampleResult.afterContent !== undefined
		) {
			return computeLineDiff(
				state.sampleResult.beforeContent,
				state.sampleResult.afterContent,
			);
		}
		return [];
	});

	const progressPercent = $derived(
		counts.total > 0 ? Math.round((counts.done / counts.total) * 100) : 0,
	);

	// 현재 워크스페이스 세션에서 반영되어 즉시 롤백 가능한 히스토리 항목
	const activeRollbackEntry = $derived(
		state.activeRunHistoryId
			? (state.history.find(
					(h) => h.id === state.activeRunHistoryId && !h.rolledBack && h.snapshots.length > 0,
				) ?? null)
			: null,
	);

	const recipeDefs = $derived<
		Array<{ id: BatchRecipeId; iconName: string; label: string; desc: string }>
	>([
		{
			id: "frontmatter",
			iconName: "tags",
			label: $tStore("batchStudio.recipes.frontmatter"),
			desc: $tStore("batchStudio.recipes.frontmatterDesc"),
		},
		{
			id: "autolink",
			iconName: "link",
			label: $tStore("batchStudio.recipes.autolink"),
			desc: $tStore("batchStudio.recipes.autolinkDesc"),
		},
		{
			id: "summary-callout",
			iconName: "file-text",
			label: $tStore("batchStudio.recipes.summaryCallout"),
			desc: $tStore("batchStudio.recipes.summaryCalloutDesc"),
		},
		{
			id: "custom-prompt",
			iconName: "sparkles",
			label: $tStore("batchStudio.recipes.customPrompt"),
			desc: $tStore("batchStudio.recipes.customPromptDesc"),
		},
		{
			id: "folder-move",
			iconName: "folder-input",
			label: $tStore("batchStudio.recipes.folderMove"),
			desc: $tStore("batchStudio.recipes.folderMoveDesc"),
		},
	]);

	const activeRecipeDef = $derived(
		recipeDefs.find((r) => r.id === state.activeRecipeId) ?? recipeDefs[0],
	);

	// 하단 큐를 생성한 실제 실행 레시피 정보 (상단에서 다른 레시피를 탐색할 때도 하단 출처를 일관되게 표시)
	const activeRunRecipeDef = $derived(
		state.activeRunRecipeId
			? (recipeDefs.find((r) => r.id === state.activeRunRecipeId) ?? activeRecipeDef)
			: activeRecipeDef,
	);
	const isRunRecipeDifferent = $derived(
		Boolean(state.activeRunRecipeId && state.activeRunRecipeId !== state.activeRecipeId),
	);

	function handleInspectorKeydown(e: KeyboardEvent): void {
		// 비활성 탭(자동감시·히스토리) 또는 좁은 모바일 목록 화면에서는 숨겨진 작업 공간 제안 반영을 차단합니다.
		if (state.activeMainTab !== "workspace") return;
		if (effectiveMobileWorkspacePane === "list") return;
		if (!selectedItem || selectedItem.status !== "staged") return;
		if (state.isApplying || state.applyingPaths.includes(selectedItem.path)) return;
		const target = e.target as HTMLElement | null;
		const tag = target?.tagName?.toLowerCase();
		if (tag === "input" || tag === "textarea" || tag === "select") return;

		if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
			e.preventDefault();
			void controller.applySingleItem(selectedItem.path);
		}
	}

	function openNoteInWorkspace(path: string): void {
		void openLinkTextSafely(plugin.app, path, "", false);
	}

	const mainTabs = $derived<StudioTabItem<"workspace" | "watch" | "history">[]>([
		{
			id: "workspace",
			icon: "sliders",
			label: $tStore("batchStudio.workspaceTab"),
		},
		{
			id: "watch",
			icon: "folder-sync",
			label: $tStore("batchStudio.watch.tabTitle"),
			suffix:
				$watchStagedCount > 0
					? `(${$watchStagedCount})`
					: !$isProBatch
						? "🔒"
						: undefined,
		},
		{
			id: "history",
			icon: "history",
			label: $tStore("common.history"),
			suffix: `(${state.history.length})`,
		},
	]);
</script>

<!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
<div class="lumina-batch-studio" bind:this={studioRootEl} onkeydown={handleInspectorKeydown} role="region" aria-label={$tStore("batchStudio.title")}>
	<!-- 상단 헤더: 브랜드 + 3개 메인 탭 -->
	<StudioTabHeader
		brandIcon="lumina-batch-studio"
		brandTitle={$tStore("batchStudio.title")}
		tabs={mainTabs}
		activeTabId={state.activeMainTab}
		onSelectTab={(id) =>
			patchBatchState({ activeMainTab: id as "workspace" | "watch" | "history" })}
		headerClass="lumina-batch-header"
		brandClass="lumina-batch-brand"
		brandIconClass="lumina-batch-brand__icon"
		brandTitleClass="lumina-batch-brand__title"
		tabsClass="lumina-batch-main-tabs"
		tabClass="lumina-batch-main-tab"
		tabIconClass="lumina-batch-tab-icon"
	/>

	{#if state.activeMainTab === "watch"}
		<BatchWatchTab {plugin} {vaultFolders} />
	{:else if state.activeMainTab === "history"}
		<BatchHistoryPane
			history={state.history}
			onRollback={(historyId) => controller.rollbackHistoryEntry(historyId)}
		/>
	{:else}
		<BatchSetupPane
			{plugin}
			{controller}
			{isRunningOrPaused}
			{isLocalOnlyRecipe}
			{isSummaryFiltering}
			{selectedModelValue}
			{modelOptions}
			{autoModelOptionLabel}
			onOpenConnectionsSettings={openConnectionsSettings}
			{vaultFolders}
			{healthIgnoredEntries}
			{moveConfig}
			{resolvedMatchedFiles}
			{resolvedSkippedCount}
			totalScanned={resolution.totalScanned}
			{lockedPreviewCount}
			{resourceEstimate}
			{recipeDefs}
			{activeRecipeDef}
			{sampleLineDiff}
		/>

		<BatchWorkspacePane
			{plugin}
			{controller}
			{isCompactMobile}
			bind:mobileWorkspacePane
			{effectiveMobileWorkspacePane}
			{filteredQueue}
			{stagedItems}
			{allStagedSelected}
			{selectedItem}
			{selectedLineDiff}
			{progressPercent}
			{activeRollbackEntry}
			{activeRunRecipeDef}
			{isRunRecipeDifferent}
			onOpenNote={openNoteInWorkspace}
		/>
	{/if}
</div>

<style>
	.lumina-batch-studio {
		display: flex;
		flex-direction: column;
		height: 100%;
		overflow: hidden;
		container-type: inline-size;
		background: var(--background-primary);
		color: var(--text-normal);
		font-size: 13px;
	}

	/* 잠금·비활성 상태의 탭·버튼·입력 요소에 손가락(pointer) 커서가 표시되지 않도록 통일 */
	.lumina-batch-studio :global(button:disabled),
	.lumina-batch-studio :global(input:disabled),
	.lumina-batch-studio :global(select:disabled),
	.lumina-batch-studio :global(textarea:disabled) {
		cursor: not-allowed;
	}

	@media (max-width: 720px) {
		.lumina-batch-studio {
			overflow-y: auto;
		}
	}

	/* 모바일(폰+태블릿) 버튼 컴팩트 높이 */
	:global(body.is-mobile) .lumina-batch-studio :global(button:not(.lumina-folder-select__icon-btn)) {
		height: auto;
		min-height: 28px;
		box-shadow: none;
	}

	/* 좁은 배치 스튜디오(데스크톱 분할 창·폰·태블릿 <= 720px)에서 루트 스크롤 허용 */
	@container (max-width: 720px) {
		.lumina-batch-studio {
			overflow-y: auto;
		}
	}
</style>
