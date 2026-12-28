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
	import { icon } from "../../../shared/utils/iconAction";
	import { toProviderModelValue } from "../../../shared/utils/modelUtils";
	import { openSettingsTab } from "../../../shared/utils/openSettingsTab";
	import { openLinkTextSafely } from "../../../shared/utils/workspaceNavUtils";
	import { BatchStudioController } from "../batchController";
	import {
		computeLineDiff,
		estimateBatchResources,
		filterOutExistingSummaryCallouts,
		listVaultFolders,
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
	let containerWidth = $state(isPhone ? 0 : 960);
	let mobileWorkspacePane = $state<"list" | "detail">("list");

	const controller = untrack(() => new BatchStudioController(plugin));

	let vaultTick = $state(0);

	// 볼트 파일 및 메타데이터 변화 시 대상 노트 수 재계산 트리거 (대량 변경 시 디바운스로 부하 방지)
	onMount(() => {
		let resizeObserver: ResizeObserver | null = null;
		if (isMobile && !isPhone && studioRootEl && typeof ResizeObserver !== "undefined") {
			containerWidth = studioRootEl.clientWidth || containerWidth;
			resizeObserver = new ResizeObserver((entries) => {
				const nextWidth = entries[0]?.contentRect.width;
				if (typeof nextWidth === "number" && nextWidth > 0) {
					containerWidth = nextWidth;
				}
			});
			resizeObserver.observe(studioRootEl);
		}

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
		const vaultRefs = [
			plugin.app.vault.on("create", bump),
			plugin.app.vault.on("delete", bump),
			plugin.app.vault.on("rename", bump),
		].filter((r): r is NonNullable<typeof r> => Boolean(r));
		const metaRef = plugin.app.metadataCache?.on("changed", bump);

		return () => {
			resizeObserver?.disconnect();
			if (bumpTimer !== null) {
				window.clearTimeout(bumpTimer);
				bumpTimer = null;
			}
			for (const ref of vaultRefs) {
				plugin.app.vault.offref(ref);
			}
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

	// 필터링된 대상 노트 및 리소스 추산
	const resolution = $derived.by(() => {
		void vaultTick;
		const orphanPreferences = $settingsStore?.orphanNotes ?? plugin.settings?.orphanNotes;
		return resolveTargetFiles(
			plugin.app,
			state.scopeConfig,
			state.activeRecipeId,
			state.recipeOptions,
			$activeProject?.ragExcludedPaths ?? [],
			orphanPreferences,
		);
	});

	// 요약 콜아웃 스마트 스킵 비동기 사전 필터링 결과 (버튼 카운트 및 미리보기 정확도 유지)
	let summaryFilteredMatched = $state<typeof resolution.matched | null>(null);
	let summaryFilterSeq = 0;

	$effect(() => {
		const isSummarySkip =
			state.activeRecipeId === "summary-callout" && state.scopeConfig.skipIfAlreadyHasTarget;
		const candidates = resolution.matched;
		void counts.applied;
		void vaultTick;

		if (!isSummarySkip || candidates.length === 0) {
			summaryFilteredMatched = null;
			return;
		}

		// 폴더/조건 전환 시 비동기 필터링 완료 전 이전 폴더 결과 잔상이 노출되지 않도록 즉시 초기화합니다.
		summaryFilteredMatched = null;
		const seq = ++summaryFilterSeq;
		void filterOutExistingSummaryCallouts(plugin.app, candidates).then((filtered) => {
			if (seq === summaryFilterSeq) {
				summaryFilteredMatched = filtered;
			}
		});
	});

	const resolvedMatchedFiles = $derived(summaryFilteredMatched ?? resolution.matched);
	const resolvedSkippedCount = $derived(
		resolution.skippedCount + Math.max(0, resolution.matched.length - resolvedMatchedFiles.length),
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

	const isCompactMobile = $derived(isMobile && (isPhone || containerWidth <= 720));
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

	function handleInspectorKeydown(e: KeyboardEvent): void {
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

	function getRecipeLabel(recipeId: BatchRecipeId): string {
		switch (recipeId) {
			case "frontmatter":
				return $tStore("batchStudio.recipes.frontmatter");
			case "autolink":
				return $tStore("batchStudio.recipes.autolink");
			case "summary-callout":
				return $tStore("batchStudio.recipes.summaryCallout");
			case "custom-prompt":
				return $tStore("batchStudio.recipes.customPrompt");
			case "folder-move":
				return $tStore("batchStudio.recipes.folderMove");
		}
	}

	function formatTimestamp(ts: number): string {
		return new Date(ts).toLocaleString();
	}

	function openNoteInWorkspace(path: string): void {
		void openLinkTextSafely(plugin.app, path, "", false);
	}
</script>

<!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
<div class="lumina-batch-studio" bind:this={studioRootEl} onkeydown={handleInspectorKeydown} role="region" aria-label={$tStore("batchStudio.title")}>
	<!-- 상단 헤더: 브랜드 + 3개 메인 탭 -->
	<header class="lumina-batch-header">
		<div class="lumina-batch-brand">
			<span class="lumina-batch-brand__icon" use:icon={"lumina-batch-studio"}></span>
			<h2 class="lumina-batch-brand__title">{$tStore("batchStudio.title")}</h2>
		</div>

		<div class="lumina-batch-main-tabs">
			<button
				type="button"
				class="lumina-batch-main-tab"
				data-tab="workspace"
				class:is-active={state.activeMainTab === "workspace"}
				onclick={() => patchBatchState({ activeMainTab: "workspace" })}
			>
				<span class="lumina-batch-tab-icon" use:icon={"sliders"}></span>
				<span>{$tStore("batchStudio.workspaceTab")}</span>
			</button>
			<button
				type="button"
				class="lumina-batch-main-tab"
				data-tab="watch"
				class:is-active={state.activeMainTab === "watch"}
				onclick={() => patchBatchState({ activeMainTab: "watch" })}
			>
				<span class="lumina-batch-tab-icon" use:icon={"folder-sync"}></span>
				<span>
					{$tStore("batchStudio.watch.tabTitle")}
					{#if $watchStagedCount > 0}
						({$watchStagedCount})
					{:else if !$isProBatch}
						🔒
					{/if}
				</span>
			</button>
			<button
				type="button"
				class="lumina-batch-main-tab"
				data-tab="history"
				class:is-active={state.activeMainTab === "history"}
				onclick={() => patchBatchState({ activeMainTab: "history" })}
			>
				<span class="lumina-batch-tab-icon" use:icon={"history"}></span>
				<span>{$tStore("common.history")} ({state.history.length})</span>
			</button>
		</div>
	</header>

	{#if state.activeMainTab === "watch"}
		<BatchWatchTab {plugin} />
	{:else if state.activeMainTab === "history"}
		<BatchHistoryPane
			history={state.history}
			{getRecipeLabel}
			{formatTimestamp}
			onRollback={(historyId) => controller.rollbackHistoryEntry(historyId)}
		/>
	{:else}
		<BatchSetupPane
			{plugin}
			{controller}
			{isRunningOrPaused}
			{isLocalOnlyRecipe}
			{selectedModelValue}
			{modelOptions}
			{autoModelOptionLabel}
			onOpenConnectionsSettings={openConnectionsSettings}
			{vaultFolders}
			{moveConfig}
			{resolvedMatchedFiles}
			{resolvedSkippedCount}
			totalScanned={resolution.totalScanned}
			effectiveMatchedCount={effectiveMatchedForEstimate.length}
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
		background: var(--background-primary);
		color: var(--text-normal);
		font-size: 13px;
	}

	.lumina-batch-header {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		justify-content: space-between;
		gap: 10px;
		padding: 10px 16px;
		border-bottom: 1px solid var(--background-modifier-border);
		background: var(--background-secondary);
		flex-shrink: 0;
	}

	.lumina-batch-brand {
		display: flex;
		align-items: center;
		gap: 8px;
	}

	.lumina-batch-brand__icon {
		display: inline-flex;
		color: var(--interactive-accent);
	}

	.lumina-batch-brand__title {
		margin: 0;
		font-size: 15px;
		font-weight: 600;
	}

	.lumina-batch-main-tabs {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 6px;
	}

	.lumina-batch-main-tab {
		display: inline-flex;
		align-items: center;
		gap: 5px;
		padding: 5px 10px;
		border-radius: 6px;
		border: 1px solid var(--background-modifier-border);
		background: var(--background-primary);
		color: var(--text-muted);
		font-size: 12px;
		cursor: pointer;
	}

	.lumina-batch-main-tab.is-active {
		border-color: var(--interactive-accent);
		background: var(--interactive-accent);
		color: var(--text-on-accent);
		font-weight: 600;
	}

	.lumina-batch-tab-icon {
		display: inline-flex;
		align-items: center;
		width: 14px;
		height: 14px;
	}

	.lumina-batch-tab-icon :global(svg) {
		width: 14px;
		height: 14px;
	}

	@media (max-width: 720px) {
		.lumina-batch-studio {
			overflow-y: auto;
		}
	}

	/* 모바일(폰+태블릿) 배치 스튜디오 컨테이너 쿼리 기준 및 버튼 컴팩트 높이 */
	:global(body.is-mobile) .lumina-batch-studio {
		container-type: inline-size;
	}

	:global(body.is-mobile) .lumina-batch-studio button:not(.lumina-folder-select__icon-btn) {
		height: auto;
		min-height: 28px;
		box-shadow: none;
	}

	:global(body.is-mobile) .lumina-batch-main-tab {
		padding: 4px 10px;
		line-height: 1.2;
	}

	@media (max-width: 720px) {
		:global(body.is-mobile) .lumina-batch-studio {
			overflow-y: auto;
		}
	}

	/* 좁은 배치 스튜디오(폰·태블릿 분할 창 <= 720px)에서 루트 스크롤 허용 */
	@container (max-width: 720px) {
		:global(body.is-mobile) .lumina-batch-studio {
			overflow-y: auto;
		}
	}
</style>
