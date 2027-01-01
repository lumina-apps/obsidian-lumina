<script lang="ts">
	import { Notice, Platform } from "obsidian";
	import { onDestroy, tick, untrack } from "svelte";
	import type LuminaPlugin from "../../../main";
	import { hasProFeature } from "../../../core/store/entitlementStore";
	import {
		clearAllDuplicateMergeSessions,
		clearDuplicateMergeDraft,
		closeDuplicateMergeSession,
		getHealthState,
		healthStore,
		openDuplicateMergeSession,
		patchDuplicateMergeDraft,
		patchDuplicateMergeOptions,
		patchDuplicateMergeSession,
		patchHealthState,
	} from "../../../core/store/healthStore";
	import { activeProject, activeProjectId } from "../../../core/store/projectStore";
	import { settingsStore, verifiedProviders } from "../../../core/store/settingsStore";
	import {
		getBatchEligibleProviders,
		getResolvedBatchAutoLlmInfo,
	} from "../../../core/vault/vaultLlmHelper";
	import { debugLogger } from "../../../shared/debugLogger";
	import { tStore } from "../../../shared/locales/index";
	import type {
		DuplicateMergeProposal,
		DuplicateNotePair,
	} from "../../../shared/types/health.types";
	import { PROVIDER_LABELS } from "../../../shared/types/settings.types";
	import BatchDiffPreview from "../../../shared/ui/BatchDiffPreview.svelte";
	import BatchFolderSelect from "../../../shared/ui/BatchFolderSelect.svelte";
	import { normalizeError } from "../../../shared/utils/errorUtils";
	import { icon } from "../../../shared/utils/iconAction";
	import { formatLlmError } from "../../../shared/utils/llmErrorFormatter";
	import { parseProviderModelValue, toProviderModelValue } from "../../../shared/utils/modelUtils";
	import { requestProUpgrade } from "../../../shared/utils/proUpgradeModal";
	import { listVaultFolders } from "../../../shared/utils/vaultQueryUtils";
	import { useConfirmKey } from "../../../shared/utils/useConfirmState.svelte.ts";
	import { openLinkTextSafely } from "../../../shared/utils/workspaceNavUtils";
	import {
		DEFAULT_DUPLICATE_ARCHIVE_FOLDER,
		applyDuplicateMerge,
		proposeDuplicateMerge,
		recommendKeepSide,
		type DuplicateCleanupMode,
	} from "../fixers/duplicateMergeFixer";

	let {
		plugin,
		ragAvailable,
		pairs,
		totalCount = pairs.length,
		focusedPath = null,
		onRescan,
	}: {
		plugin: LuminaPlugin;
		ragAvailable: boolean;
		pairs: DuplicateNotePair[];
		totalCount?: number;
		focusedPath?: string | null;
		onRescan?: (opts?: { waitForMetadata?: boolean }) => void;
	} = $props();

	const isProHealth = hasProFeature("vault-health");

	const mergeOptions = $derived($healthStore.duplicateMergeOptions);
	const archiveFolder = $derived(mergeOptions.archiveFolder);
	const cleanupMode = $derived<DuplicateCleanupMode>(mergeOptions.cleanupMode);
	const preserveContextAlias = $derived(mergeOptions.preserveContextAlias);

	const mergeSession = $derived($healthStore.duplicateMergeSession);
	const mergeDrafts = $derived($healthStore.duplicateMergeDrafts);
	const activeMergePairId = $derived(mergeSession?.pairId ?? null);
	const activeMergePair = $derived(
		activeMergePairId ? (pairs.find((p) => p.id === activeMergePairId) ?? null) : null,
	);
	const keepSide = $derived(mergeSession?.keepSide ?? "A");
	const showFullDiff = $derived(mergeSession?.showFullDiff ?? false);
	const proposal = $derived(mergeSession?.proposal ?? null);

	const aliasHintText = $derived.by(() => {
		if (!activeMergePair) {
			return {
				short: $tStore("vaultHealth.mergePreserveAliasGenericHint"),
				full: $tStore("vaultHealth.mergePreserveAliasGenericHint"),
			};
		}
		const kept = keepSide === "A" ? activeMergePair.basenameA : activeMergePair.basenameB;
		const absorbed = keepSide === "A" ? activeMergePair.basenameB : activeMergePair.basenameA;
		return {
			short: $tStore("vaultHealth.mergePreserveAliasHint", {
				absorbed: truncateNoteTitle(absorbed),
				kept: truncateNoteTitle(kept),
			}),
			full: $tStore("vaultHealth.mergePreserveAliasHint", {
				absorbed,
				kept,
			}),
		};
	});

	// 사용 가능한 프로바이더 및 모델 목록 (Batch Studio와 동일한 자동 해석/선택 규칙 공유)
	const liveSettings = $derived($settingsStore ?? plugin.settings);
	const eligibleProviders = $derived.by(() => {
		const source =
			$verifiedProviders.length > 0
				? $verifiedProviders
				: (liveSettings?.connections?.providers ?? []);
		return getBatchEligibleProviders(source);
	});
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
	const modelOptions = $derived.by(() => {
		const opts: Array<{ value: string; label: string }> = [];
		for (const p of eligibleProviders) {
			const providerName = PROVIDER_LABELS[p.type] ?? p.type;
			for (const m of p.availableModels) {
				opts.push({
					value: toProviderModelValue(p.id, m),
					label: `${providerName} · ${m}`,
				});
			}
		}
		return opts;
	});
	const selectedModelValue = $derived.by(() => {
		if (!mergeOptions.providerId || !mergeOptions.modelId) return "";
		const candidate = toProviderModelValue(mergeOptions.providerId, mergeOptions.modelId);
		return modelOptions.some((opt) => opt.value === candidate) ? candidate : "";
	});

	/** 좁은 화면(접이식 상단 바)에서 1줄 요약에 표시할 현재 모델·정리 방식 요약 */
	const compactBarSummary = $derived.by(() => {
		const modeText =
			cleanupMode === "trash"
				? $tStore("vaultHealth.mergeCleanupTrash")
				: archiveFolder.trim() || DEFAULT_DUPLICATE_ARCHIVE_FOLDER;
		const matchedModel = selectedModelValue
			? modelOptions.find((opt) => opt.value === selectedModelValue)?.label
			: undefined;
		const modelText =
			matchedModel ??
			(autoResolvedLlmInfo?.modelId || $tStore("batchStudio.options.modelAutoTask"));
		return `${modeText} · ${modelText}`;
	});

	function handleModelSelect(rawValue: string): void {
		if (!rawValue) {
			patchDuplicateMergeOptions({ providerId: "", modelId: "" });
			return;
		}
		const parsed = parseProviderModelValue(rawValue);
		if (parsed) {
			patchDuplicateMergeOptions({
				providerId: parsed.providerId,
				modelId: parsed.modelId,
			});
		}
	}
	const CONFIRM_TIMEOUT_MS = 3500;
	const discardConfirm = useConfirmKey<string>({ timeoutMs: CONFIRM_TIMEOUT_MS });
	const regenerateConfirm = useConfirmKey<string>({ timeoutMs: CONFIRM_TIMEOUT_MS });
	let generatingPairId = $state<string | null>(null);
	const isGenerating = $derived(generatingPairId !== null);
	let isApplying = $state(false);
	let compactBarOpen = $state(false);
	let paneEl = $state<HTMLDivElement | null>(null);
	let lastScrolledFocusKey = "";
	let draftAbortController: AbortController | null = null;
	let isDestroyed = false;
	let silentAbort = false;

	function cancelDraftGeneration(silent = false): void {
		silentAbort = silent;
		draftAbortController?.abort();
	}

	onDestroy(() => {
		isDestroyed = true;
		cancelDraftGeneration(true);
	});

	let lastProjectId: string | null = null;

	function resetMergeState(): void {
		cancelDraftGeneration(true);
		discardConfirm.reset();
		regenerateConfirm.reset();
		clearAllDuplicateMergeSessions();
	}

	function closeMergePanel(): void {
		discardConfirm.reset();
		regenerateConfirm.reset();
		closeDuplicateMergeSession();
	}

	/**
	 * 초안의 영향받는 백링크 목록에서 실제 링크 텍스트 수정이 필요한 파일 수와
	 * 동명 파일로 인해 별도 수정 없이 유지 노트에 자동 연결되는 파일 수를 분리 집계합니다.
	 */
	function getProposalBacklinkCounts(p: DuplicateMergeProposal): {
		rewriteCount: number;
		autoKeptCount: number;
	} {
		if (!p.affectedBacklinks) {
			return { rewriteCount: p.backlinkPaths.length, autoKeptCount: 0 };
		}
		let rewriteCount = 0;
		let autoKeptCount = 0;
		for (const item of p.affectedBacklinks) {
			if (item.replacedCount > 0) {
				rewriteCount++;
			} else if (!item.staleCacheSkipped) {
				autoKeptCount++;
			}
		}
		return { rewriteCount, autoKeptCount };
	}

	$effect(() => {
		const nextPid = $activeProjectId ?? "";
		if (lastProjectId === null) {
			lastProjectId = nextPid;
			return;
		}
		if (nextPid === lastProjectId) return;
		lastProjectId = nextPid;
		resetMergeState();
	});

	$effect(() => {
		const pairIds = new Set(pairs.map((p) => p.id));
		const activeGenId = untrack(() => generatingPairId);
		if (activeGenId !== null && !pairIds.has(activeGenId)) {
			cancelDraftGeneration(true);
		}
		const currentPairId = untrack(() => getHealthState().duplicateMergeSession?.pairId ?? null);
		if (currentPairId !== null && !pairIds.has(currentPairId)) {
			clearDuplicateMergeDraft(currentPairId);
		}
	});

	$effect(() => {
		if (!$isProHealth && activeMergePairId !== null) {
			resetMergeState();
		}
	});

	$effect(() => {
		if (!focusedPath || pairs.length === 0) {
			lastScrolledFocusKey = "";
			return;
		}
		const matchedPair = pairs.find(
			(p) => p.pathA === focusedPath || p.pathB === focusedPath,
		);
		if (!matchedPair) return;
		const focusKey = `${focusedPath}::${matchedPair.id}`;
		if (focusKey === lastScrolledFocusKey) return;
		lastScrolledFocusKey = focusKey;
		void tick().then(() => {
			const targetEl = paneEl?.querySelector<HTMLElement>('[data-focused="true"]');
			if (targetEl && typeof targetEl.scrollIntoView === "function") {
				targetEl.scrollIntoView({ behavior: "smooth", block: "center" });
			}
		});
	});

	const vaultFolders = $derived.by(() => {
		void pairs;
		return listVaultFolders(plugin.app);
	});

	const recommendationsByPairId = $derived.by(() => {
		const map = new Map<string, ReturnType<typeof recommendKeepSide>>();
		for (const p of pairs) {
			map.set(p.id, recommendKeepSide(plugin.app, p));
		}
		return map;
	});

	/** 비정상(NaN/Infinity) 유사도가 전달되더라도 UI에 NaN%가 노출되지 않도록 0~100 정수로 정규화합니다. */
	function formatSimilarityPct(similarity: number): number {
		if (typeof similarity !== "number" || !Number.isFinite(similarity)) return 0;
		return Math.round(Math.min(1, Math.max(0, similarity)) * 100);
	}

	/** 안내 문구에서 긴 노트 제목이 레이아웃을 밀어내지 않도록 지정 길이로 줄입니다. */
	function truncateNoteTitle(title: string, maxLen = 18): string {
		const trimmed = title.trim();
		if (trimmed.length <= maxLen) return trimmed;
		return `${trimmed.slice(0, maxLen - 1)}…`;
	}

	function openNote(path: string): void {
		void openLinkTextSafely(plugin.app, path, "", false);
	}

	async function openSideBySide(pair: DuplicateNotePair): Promise<void> {
		await openLinkTextSafely(plugin.app, pair.pathA, "", "tab");
		const splitTarget = Platform.isMobile && !Platform.isTablet ? "tab" : "split";
		await openLinkTextSafely(plugin.app, pair.pathB, "", splitTarget);
	}

	function handleOpenMergePanel(pair: DuplicateNotePair): void {
		if (!$isProHealth) {
			requestProUpgrade(plugin.app, {
				focusFeature: "vault-health",
				reasonMessage: $tStore("vaultHealth.proLockedReason"),
			});
			return;
		}
		if (isApplying) return;
		if (activeMergePairId === pair.id) {
			closeMergePanel();
			return;
		}
		discardConfirm.reset();
		regenerateConfirm.reset();
		const rec = recommendationsByPairId.get(pair.id) ?? recommendKeepSide(plugin.app, pair);
		openDuplicateMergeSession(pair.id, rec.recommendedSide);
	}

	function handleSwapKeepSide(): void {
		cancelDraftGeneration(true);
		discardConfirm.reset();
		regenerateConfirm.reset();
		patchDuplicateMergeSession({
			keepSide: keepSide === "A" ? "B" : "A",
			proposal: null,
			showFullDiff: false,
		});
	}

	function handleDraftButtonClick(pair: DuplicateNotePair): void {
		if (isGenerating || isApplying) return;
		const hasExistingProposal = proposal !== null && proposal.pairId === pair.id;
		if (!hasExistingProposal) {
			regenerateConfirm.reset();
			void handleGenerateDraft(pair);
			return;
		}
		regenerateConfirm.confirmOrArm(pair.id, () => void handleGenerateDraft(pair));
	}

	async function handleGenerateDraft(pair: DuplicateNotePair): Promise<void> {
		if (!$isProHealth) {
			requestProUpgrade(plugin.app, {
				focusFeature: "vault-health",
				reasonMessage: $tStore("vaultHealth.proLockedReason"),
			});
			return;
		}
		if (isGenerating || isApplying) return;

		const currentState = getHealthState();
		const currentSession = currentState.duplicateMergeSession;
		if (!currentSession || currentSession.pairId !== pair.id) return;
		const currentOptions = currentState.duplicateMergeOptions;

		cancelDraftGeneration(true);
		const controller = new AbortController();
		draftAbortController = controller;
		silentAbort = false;
		generatingPairId = pair.id;
		patchDuplicateMergeDraft(pair.id, { proposal: null, showFullDiff: false });
		try {
			const nextProposal = await proposeDuplicateMerge(plugin.app, plugin, pair, {
				keepSide: currentSession.keepSide,
				archiveFolder: currentOptions.archiveFolder,
				cleanupMode: currentOptions.cleanupMode,
				preserveContextAlias: currentOptions.preserveContextAlias,
				providerId: currentOptions.providerId,
				modelId: currentOptions.modelId,
				signal: controller.signal,
			});
			if (
				controller.signal.aborted ||
				isDestroyed ||
				!pairs.some((p) => p.id === pair.id)
			) {
				return;
			}
			patchDuplicateMergeDraft(pair.id, { proposal: nextProposal });
		} catch (err) {
			const isAbort =
				controller.signal.aborted ||
				((err instanceof DOMException || err instanceof Error) && err.name === "AbortError");
			if (isAbort) {
				if (!isDestroyed && !silentAbort) {
					new Notice($tStore("vaultHealth.llmRequestCancelled"));
				}
				return;
			}
			const msg = formatLlmError(err);
			debugLogger.logError("health", normalizeError(err, `Duplicate merge draft failed: ${msg}`));
			new Notice(msg);
		} finally {
			if (draftAbortController === controller) {
				generatingPairId = null;
				draftAbortController = null;
			}
		}
	}

	async function handleApplyMerge(pair: DuplicateNotePair): Promise<void> {
		if (!$isProHealth) {
			requestProUpgrade(plugin.app, {
				focusFeature: "vault-health",
				reasonMessage: $tStore("vaultHealth.proLockedReason"),
			});
			return;
		}
		const currentSession = getHealthState().duplicateMergeSession;
		const currentProposal = currentSession?.proposal ?? null;
		if (!currentSession || !currentProposal || currentProposal.pairId !== pair.id || isApplying) {
			return;
		}
		discardConfirm.reset();
		regenerateConfirm.reset();
		isApplying = true;
		try {
			const keepName = currentSession.keepSide === "A" ? pair.basenameA : pair.basenameB;
			const archiveName = currentSession.keepSide === "A" ? pair.basenameB : pair.basenameA;
			const backlinkCounts = getProposalBacklinkCounts(currentProposal);
			const res = await applyDuplicateMerge(plugin.app, currentProposal, {
				excludedPaths: $activeProject?.ragExcludedPaths ?? [],
				actionLabel: $tStore("vaultHealth.historyMergeAction", {
					keep: keepName,
					archive: archiveName,
					backlinks: backlinkCounts.rewriteCount,
				}),
			});
			const preserved = res.preservedBacklinks ?? 0;
			if (res.migratedBacklinks === 0 && preserved > 0) {
				new Notice(
					$tStore("vaultHealth.mergeAppliedAutoKeptNotice", {
						path: res.keepPath,
						kept: preserved,
					}),
				);
			} else if (res.migratedBacklinks > 0 && preserved > 0) {
				new Notice(
					$tStore("vaultHealth.mergeAppliedMixedNotice", {
						path: res.keepPath,
						backlinks: res.migratedBacklinks,
						kept: preserved,
					}),
				);
			} else {
				new Notice(
					$tStore("vaultHealth.mergeAppliedNotice", {
						path: res.keepPath,
						backlinks: res.migratedBacklinks,
					}),
				);
			}
			clearDuplicateMergeDraft(pair.id);
			if (focusedPath !== null) {
				patchHealthState({ focusedDuplicatePath: null });
			}
			onRescan?.({ waitForMetadata: true });
		} catch (err) {
			const msg = formatLlmError(err);
			debugLogger.logError("health", normalizeError(err, `Apply duplicate merge failed: ${msg}`));
			new Notice(msg);
		} finally {
			isApplying = false;
		}
	}
</script>

<div class="lumina-health-pane" bind:this={paneEl}>
	{#if !ragAvailable}
		<div class="lumina-health-empty">
			<span class="lumina-health-empty__icon" use:icon={"sparkles"}></span>
			<p>{$tStore("vaultHealth.ragDisabledHint")}</p>
		</div>
	{:else if pairs.length === 0}
		<div class="lumina-health-empty">
			<span class="lumina-health-empty__icon" use:icon={"check-circle"}></span>
			<p>{$tStore("vaultHealth.emptyCategory")}</p>
		</div>
	{:else}
		{#if $isProHealth}
			<div class="lumina-health-dup-bar" class:is-expanded={compactBarOpen}>
				<div class="lumina-health-dup-bar__inner">
					<button
						type="button"
						class="lumina-health-dup-bar__toggle"
						aria-expanded={compactBarOpen}
						onclick={() => (compactBarOpen = !compactBarOpen)}
					>
						<span class="lumina-health-dup-bar__toggle-left">
							<span class="lumina-health-btn-icon" use:icon={"sliders-horizontal"}></span>
							<span class="lumina-health-dup-bar__summary" title={compactBarSummary}>
								{compactBarSummary}
							</span>
						</span>
						<span class="lumina-health-dup-bar__toggle-right">
							<span>{$tStore("common.settings")}</span>
							<span
								class="lumina-health-btn-icon"
								use:icon={compactBarOpen ? "chevron-up" : "chevron-down"}
							></span>
						</span>
					</button>

					<div class="lumina-health-dup-bar__body">
						<div
							class="lumina-health-dup-bar__grid"
							class:is-two-col={cleanupMode !== "archive"}
						>
							<label class="lumina-health-merge-field">
								<span class="lumina-health-merge-field__label">
									{$tStore("vaultHealth.mergeCleanupModeLabel")}
								</span>
								<select
									class="dropdown lumina-health-select"
									disabled={isGenerating || isApplying}
									value={cleanupMode}
									onchange={(e) => {
										const nextMode: DuplicateCleanupMode =
											e.currentTarget.value === "trash" ? "trash" : "archive";
										patchDuplicateMergeOptions({ cleanupMode: nextMode });
									}}
								>
									<option value="archive">{$tStore("vaultHealth.mergeCleanupArchive")}</option>
									<option value="trash">{$tStore("vaultHealth.mergeCleanupTrash")}</option>
								</select>
							</label>

							{#if cleanupMode === "archive"}
								<div class="lumina-health-merge-field">
									<span class="lumina-health-merge-field__label">
										{$tStore("vaultHealth.mergeArchiveFolderLabel")}
									</span>
									<BatchFolderSelect
										folders={vaultFolders}
										value={archiveFolder}
										disabled={isGenerating || isApplying}
										placeholder={DEFAULT_DUPLICATE_ARCHIVE_FOLDER}
										onChange={(val) => {
											patchDuplicateMergeOptions({ archiveFolder: val });
										}}
									/>
								</div>
							{/if}

							<label class="lumina-health-merge-field">
								<span class="lumina-health-merge-field__label">
									{$tStore("batchStudio.options.modelLabel")}
								</span>
								<select
									class="dropdown lumina-health-select"
									data-duplicate-model-select="true"
									disabled={isGenerating || isApplying}
									value={selectedModelValue}
									onchange={(e) => handleModelSelect(e.currentTarget.value)}
								>
									<option value="">{autoModelOptionLabel}</option>
									{#each modelOptions as opt (opt.value)}
										<option value={opt.value}>{opt.label}</option>
									{/each}
								</select>
							</label>
						</div>

						<div class="lumina-health-dup-bar__footer">
							<div class="lumina-health-dup-bar__checkbox-wrap">
								<label class="lumina-health-checkbox-label">
									<input
										type="checkbox"
										disabled={isGenerating || isApplying}
										checked={preserveContextAlias}
										onchange={(e) => {
											// 링크 표시명 유지 여부는 백링크 리다이렉트 시점에만 적용되므로 생성된 본문 초안을 유지한 채 옵션만 갱신
											patchDuplicateMergeOptions({
												preserveContextAlias: e.currentTarget.checked,
											});
										}}
									/>
									<span>{$tStore("vaultHealth.mergePreserveAliasLabel")}</span>
								</label>
								<p class="lumina-health-checkbox-hint" title={aliasHintText.full}>
									{aliasHintText.short}
								</p>
							</div>

							{#if totalCount > pairs.length}
								<span class="lumina-health-limit-hint is-inline">
									{$tStore("vaultHealth.duplicatesTopLimitHint", {
										shown: pairs.length,
										total: totalCount,
									})}
								</span>
							{/if}
						</div>

						{#if cleanupMode === "trash"}
							<div class="lumina-health-trash-warning">
								{$tStore("vaultHealth.mergeTrashWarning")}
							</div>
						{/if}
					</div>
				</div>
			</div>
		{/if}

		<div class="lumina-health-list-wrap">
			<div class="lumina-health-list">
				{#if !$isProHealth && totalCount > pairs.length}
					<div class="lumina-health-limit-hint">
						{$tStore("vaultHealth.duplicatesTopLimitHint", {
							shown: pairs.length,
							total: totalCount,
						})}
					</div>
				{/if}
				{#each pairs as pair (pair.id)}
				{@const isFocused = focusedPath !== null && (pair.pathA === focusedPath || pair.pathB === focusedPath)}
				{@const isMergeOpen = activeMergePairId === pair.id}
				{@const isGeneratingThisPair = generatingPairId === pair.id}
				{@const isRegenerateConfirming = regenerateConfirm.isConfirming(pair.id)}
				{@const hasSavedDraft = Boolean(mergeDrafts[pair.id]?.proposal)}
				{@const rec = recommendationsByPairId.get(pair.id)}
				<article
					class="lumina-health-item"
					class:is-focused={isFocused}
					class:is-merge-open={isMergeOpen && $isProHealth}
					data-focused={isFocused ? "true" : undefined}
				>
					<div class="lumina-health-item__top">
						<div class="lumina-health-item__badges">
							<span class="lumina-health-sim-badge">
								{$tStore("vaultHealth.similarityLabel", {
									pct: formatSimilarityPct(pair.similarity),
								})}
							</span>
							{#if isGeneratingThisPair && $isProHealth}
								<span class="lumina-health-generating-badge">
									{$tStore("vaultHealth.mergeGenerating")}
								</span>
							{:else if hasSavedDraft && $isProHealth}
								<span class="lumina-health-draft-badge">
									{$tStore("vaultHealth.mergeDraftSavedBadge")}
								</span>
							{/if}
						</div>
						<div class="lumina-health-item__actions">
							<button
								type="button"
								class="lumina-health-btn"
								onclick={() => void openSideBySide(pair)}
							>
								<span class="lumina-health-btn-icon" use:icon={"columns-2"}></span>
								<span>{$tStore("vaultHealth.openSideBySideBtn")}</span>
							</button>
							<button
								type="button"
								class="lumina-health-btn is-pro-action"
								class:is-active={isMergeOpen && $isProHealth}
								aria-expanded={$isProHealth ? isMergeOpen : undefined}
								disabled={isApplying}
								onclick={() => handleOpenMergePanel(pair)}
							>
								<span class="lumina-health-btn-icon" use:icon={"git-merge"}></span>
								<span>{$tStore("vaultHealth.proMergeBtn")}</span>
								{#if !$isProHealth}
									<span>🔒</span>
								{:else}
									<span
										class="lumina-health-btn-icon"
										use:icon={isMergeOpen ? "chevron-up" : "chevron-down"}
									></span>
								{/if}
							</button>
						</div>
					</div>

					<div class="lumina-health-dup-pair">
						<button
							type="button"
							class="lumina-health-note-link"
							onclick={() => openNote(pair.pathA)}
						>
							<span class="lumina-health-note-head">
								<strong>{pair.basenameA}</strong>
								{#if isMergeOpen && $isProHealth}
									<span
										class="lumina-health-role-badge"
										class:is-keep={keepSide === "A"}
										class:is-absorb={keepSide !== "A"}
										data-merge-role={keepSide === "A" ? "keep" : "absorb"}
									>
										{keepSide === "A"
											? $tStore("vaultHealth.mergeKeepBadge")
											: $tStore("vaultHealth.mergeAbsorbBadge")}
									</span>
								{/if}
								{#if rec?.recommendedSide === "A"}
									<span class="lumina-health-rec-badge">{$tStore("vaultHealth.mergeRecommendedBadge")}</span>
								{/if}
							</span>
							<span class="lumina-health-note-path">{pair.pathA}</span>
							{#if rec}
								<span class="lumina-health-note-meta">
									{$tStore("vaultHealth.mergeBacklinkCount", { count: rec.metricsA.backlinks })} · {Math.max(1, Math.round(pair.sizeA / 100) / 10)} KB
								</span>
							{/if}
						</button>
						<span class="lumina-health-dup-vs">↔</span>
						<button
							type="button"
							class="lumina-health-note-link"
							onclick={() => openNote(pair.pathB)}
						>
							<span class="lumina-health-note-head">
								<strong>{pair.basenameB}</strong>
								{#if isMergeOpen && $isProHealth}
									<span
										class="lumina-health-role-badge"
										class:is-keep={keepSide === "B"}
										class:is-absorb={keepSide !== "B"}
										data-merge-role={keepSide === "B" ? "keep" : "absorb"}
									>
										{keepSide === "B"
											? $tStore("vaultHealth.mergeKeepBadge")
											: $tStore("vaultHealth.mergeAbsorbBadge")}
									</span>
								{/if}
								{#if rec?.recommendedSide === "B"}
									<span class="lumina-health-rec-badge">{$tStore("vaultHealth.mergeRecommendedBadge")}</span>
								{/if}
							</span>
							<span class="lumina-health-note-path">{pair.pathB}</span>
							{#if rec}
								<span class="lumina-health-note-meta">
									{$tStore("vaultHealth.mergeBacklinkCount", { count: rec.metricsB.backlinks })} · {Math.max(1, Math.round(pair.sizeB / 100) / 10)} KB
								</span>
							{/if}
						</button>
					</div>

					{#if isMergeOpen && $isProHealth}
						<div class="lumina-health-merge-box">
							<div class="lumina-health-merge-controls">
								<div class="lumina-health-merge-action-row">
									<div class="lumina-health-merge-field lumina-health-merge-field--keep">
										<span class="lumina-health-merge-field__label">
											{$tStore("vaultHealth.mergeKeepLabel")}
										</span>
										<div class="lumina-health-keep-row">
											<select
												class="dropdown lumina-health-select"
												aria-label={$tStore("vaultHealth.mergeKeepLabel")}
												disabled={isGenerating || isApplying}
												value={keepSide}
												onchange={(e) => {
													const nextKeepSide: "A" | "B" = e.currentTarget.value === "B" ? "B" : "A";
													cancelDraftGeneration(true);
													discardConfirm.reset();
													regenerateConfirm.reset();
													patchDuplicateMergeSession({
														keepSide: nextKeepSide,
														proposal: null,
														showFullDiff: false,
													});
												}}
											>
												<option value="A">{pair.basenameA} ({pair.pathA})</option>
												<option value="B">{pair.basenameB} ({pair.pathB})</option>
											</select>
											<button
												type="button"
												class="lumina-health-btn lumina-health-swap-btn"
												disabled={isGenerating || isApplying}
												onclick={handleSwapKeepSide}
												title={$tStore("vaultHealth.mergeSwapBtn")}
											>
												<span class="lumina-health-btn-icon" use:icon={"arrow-left-right"}></span>
												<span>{$tStore("vaultHealth.mergeSwapBtn")}</span>
											</button>
										</div>
									</div>

									<div class="lumina-health-merge-actions">
										{#if isGeneratingThisPair}
											<button
												type="button"
												class="lumina-health-btn"
												onclick={() => cancelDraftGeneration(false)}
											>
												{$tStore("common.cancel")}
											</button>
										{/if}
										<button
											type="button"
											class="lumina-health-btn lumina-health-draft-btn"
											class:mod-cta={!isRegenerateConfirming}
											class:is-confirming={isRegenerateConfirming}
											disabled={isGenerating || isApplying}
											onclick={() => handleDraftButtonClick(pair)}
										>
											<span
												class="lumina-health-btn-icon"
												use:icon={isRegenerateConfirming ? "alert-triangle" : "sparkles"}
											></span>
											<span>
												{isGeneratingThisPair
													? $tStore("vaultHealth.mergeGenerating")
													: isRegenerateConfirming
														? $tStore("vaultHealth.mergeRegenerateConfirmBtn")
														: $tStore("vaultHealth.mergeDraftBtn")}
											</span>
										</button>
									</div>
								</div>
							</div>

							{#if proposal && proposal.pairId === pair.id}
								{@const changedLineCount = proposal.diffLines.filter((l) => l.type !== "same").length}
								{@const backlinkCounts = getProposalBacklinkCounts(proposal)}
								{@const isDiscardConfirming = discardConfirm.isConfirming(pair.id)}
								<div class="lumina-health-merge-preview">
									{#if backlinkCounts.rewriteCount > 0 && backlinkCounts.autoKeptCount > 0}
										<div class="lumina-health-backlink-hint">
											{$tStore("vaultHealth.mergeBacklinksMixedNotice", {
												migrate: backlinkCounts.rewriteCount,
												kept: backlinkCounts.autoKeptCount,
											})}
										</div>
									{:else if backlinkCounts.rewriteCount > 0}
										<div class="lumina-health-backlink-hint">
											{$tStore("vaultHealth.mergeBacklinksNotice", {
												count: backlinkCounts.rewriteCount,
											})}
										</div>
									{:else if backlinkCounts.autoKeptCount > 0}
										<div class="lumina-health-backlink-hint">
											{$tStore("vaultHealth.mergeBacklinksAutoKeptNotice", {
												count: backlinkCounts.autoKeptCount,
											})}
										</div>
									{/if}
									{#if proposal.affectedBacklinks && proposal.affectedBacklinks.length > 0}
										<div class="lumina-health-affected-list">
											<div class="lumina-health-affected-title">
												{$tStore("vaultHealth.mergeAffectedFilesTitle", {
													count: proposal.affectedBacklinks.length,
												})}
											</div>
											{#each proposal.affectedBacklinks as item (item.path)}
												<div class="lumina-health-affected-item">
													<span class="lumina-health-affected-path">
														{item.path}
														{#if item.isCanvas}
															<span class="lumina-health-mini-tag">canvas</span>
														{/if}
														{#if item.replacedCount > 0}
															({item.replacedCount})
														{:else if !item.staleCacheSkipped}
															<span class="lumina-health-mini-tag">
																{$tStore("vaultHealth.mergeBacklinkAutoKeptTag")}
															</span>
														{/if}
													</span>
													{#if item.hasEmbed}
														<span class="lumina-health-warn-badge">
															{$tStore("vaultHealth.mergeEmbedWarningBadge")}
														</span>
													{/if}
													{#if item.lostSubpaths.length > 0}
														<span class="lumina-health-warn-badge">
															{$tStore("vaultHealth.mergeLostSubpathWarningBadge", {
																subpaths: item.lostSubpaths.join(", "),
															})}
														</span>
													{/if}
													{#if item.staleCacheSkipped}
														<span class="lumina-health-warn-badge">
															{$tStore("vaultHealth.mergeStaleCacheWarningBadge")}
														</span>
													{/if}
												</div>
											{/each}
										</div>
									{/if}
									<BatchDiffPreview
										lines={proposal.diffLines}
										onlyChanged
										maxLines={showFullDiff ? undefined : 40}
										compact
									/>
									{#if changedLineCount > 40}
										<div>
											<button
												type="button"
												class="lumina-health-btn"
												onclick={() =>
													patchDuplicateMergeSession({ showFullDiff: !showFullDiff })}
											>
												{showFullDiff
													? $tStore("vaultHealth.mergeCollapseDiffBtn")
													: $tStore("vaultHealth.mergeShowAllDiffBtn", { count: changedLineCount })}
											</button>
										</div>
									{/if}
									<div class="lumina-health-merge-footer">
										<button
											type="button"
											class="mod-cta lumina-health-btn"
											disabled={isApplying || isGenerating}
											onclick={() => void handleApplyMerge(pair)}
										>
											<span class="lumina-health-btn-icon" use:icon={"check"}></span>
											<span>
												{cleanupMode === "trash"
													? $tStore("vaultHealth.mergeApplyTrashBtn")
													: $tStore("vaultHealth.mergeApplyBtn")}
											</span>
										</button>
										<button
											type="button"
											class="lumina-health-btn"
											class:is-confirming={isDiscardConfirming}
											disabled={isApplying}
											onclick={() =>
												discardConfirm.confirmOrArm(pair.id, () =>
													clearDuplicateMergeDraft(pair.id),
												)}
										>
											{isDiscardConfirming
												? $tStore("vaultHealth.mergeDiscardConfirmBtn")
												: $tStore("common.cancel")}
										</button>
									</div>
								</div>
							{/if}
						</div>
					{/if}
				</article>
			{/each}
			</div>
		</div>
	{/if}
</div>

<style>
	.lumina-health-pane {
		container-type: inline-size;
		flex: 1;
		min-height: 0;
		overflow-y: auto;
		padding: 0;
	}

	.lumina-health-dup-bar {
		position: sticky;
		top: 0;
		z-index: 5;
		padding: 10px 16px;
		border-bottom: 1px solid var(--background-modifier-border);
		background: var(--background-primary);
	}

	.lumina-health-dup-bar__inner {
		max-width: 960px;
		margin: 0 auto;
		display: flex;
		flex-direction: column;
		gap: 8px;
	}

	/* 넓은 화면에서는 접이식 토글 버튼을 숨기고 전체 설정 폼을 바로 표시 */
	.lumina-health-dup-bar__toggle {
		display: none;
		align-items: center;
		justify-content: space-between;
		gap: 8px;
		width: 100%;
		padding: 5px 8px;
		border-radius: 6px;
		border: 1px solid var(--background-modifier-border);
		background: var(--background-secondary);
		color: var(--text-normal);
		font-size: 12px;
		cursor: pointer;
		box-shadow: none;
	}

	.lumina-health-dup-bar__toggle:hover {
		border-color: var(--background-modifier-border-hover);
	}

	.lumina-health-dup-bar__toggle-left {
		display: inline-flex;
		align-items: center;
		gap: 6px;
		min-width: 0;
		flex: 1;
	}

	.lumina-health-dup-bar__summary {
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
		font-size: 11.5px;
		color: var(--text-muted);
	}

	.lumina-health-dup-bar__toggle-right {
		display: inline-flex;
		align-items: center;
		gap: 4px;
		flex-shrink: 0;
		font-size: 11.5px;
		font-weight: 600;
		color: var(--text-normal);
	}

	.lumina-health-dup-bar__body {
		display: flex;
		flex-direction: column;
		gap: 8px;
	}

	.lumina-health-dup-bar__grid {
		display: grid;
		grid-template-columns: minmax(0, 1fr) minmax(0, 1.15fr) minmax(0, 1.25fr);
		align-items: end;
		gap: 10px;
	}

	.lumina-health-dup-bar__grid.is-two-col {
		grid-template-columns: minmax(0, 1fr) minmax(0, 1.35fr);
	}

	.lumina-health-dup-bar__footer {
		display: flex;
		flex-wrap: wrap;
		align-items: flex-start;
		justify-content: space-between;
		gap: 6px 12px;
	}

	.lumina-health-dup-bar__checkbox-wrap {
		flex: 1 1 280px;
		min-width: 0;
		display: flex;
		flex-direction: column;
		gap: 2px;
	}

	.lumina-health-list-wrap {
		padding: 12px 16px 16px;
	}

	.lumina-health-list {
		display: flex;
		flex-direction: column;
		gap: 10px;
		max-width: 960px;
		margin: 0 auto;
	}

	.lumina-health-limit-hint {
		font-size: 12px;
		color: var(--text-muted);
		padding: 6px 10px;
		border-radius: 6px;
		border: 1px solid var(--background-modifier-border);
		background: var(--background-secondary);
	}

	.lumina-health-limit-hint.is-inline {
		padding: 2px 8px;
		font-size: 11px;
		margin-left: auto;
	}

	.lumina-health-item {
		display: flex;
		flex-direction: column;
		gap: 10px;
		padding: 12px 14px;
		border-radius: 8px;
		border: 1px solid var(--background-modifier-border);
		background: var(--background-secondary);
	}

	.lumina-health-item.is-focused {
		border-color: var(--interactive-accent);
		box-shadow: 0 0 0 1px var(--interactive-accent);
	}

	.lumina-health-item.is-merge-open {
		border-color: color-mix(
			in srgb,
			var(--interactive-accent) 55%,
			var(--background-modifier-border)
		);
	}

	.lumina-health-item__top {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		justify-content: space-between;
		gap: 8px;
	}

	.lumina-health-item__badges {
		display: inline-flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 6px;
	}

	.lumina-health-sim-badge {
		padding: 2px 8px;
		border-radius: 999px;
		font-size: 11px;
		font-weight: 700;
		background: color-mix(in srgb, var(--color-orange) 16%, transparent);
		color: var(--color-orange);
	}

	.lumina-health-draft-badge {
		padding: 2px 8px;
		border-radius: 999px;
		font-size: 11px;
		font-weight: 600;
		background: color-mix(in srgb, var(--interactive-accent) 14%, transparent);
		color: var(--interactive-accent);
	}

	.lumina-health-generating-badge {
		padding: 2px 8px;
		border-radius: 999px;
		font-size: 11px;
		font-weight: 600;
		background: color-mix(in srgb, var(--color-blue) 16%, transparent);
		color: var(--color-blue);
	}

	.lumina-health-item__actions {
		display: flex;
		flex-wrap: wrap;
		gap: 6px;
	}

	.lumina-health-btn {
		display: inline-flex;
		align-items: center;
		gap: 5px;
		padding: 5px 10px;
		border-radius: 6px;
		font-size: 12px;
		cursor: pointer;
	}

	.lumina-health-btn:disabled {
		opacity: 0.55;
		cursor: not-allowed;
	}

	.lumina-health-btn.is-confirming {
		color: var(--text-error);
		border-color: color-mix(in srgb, var(--text-error) 50%, transparent);
		background: color-mix(in srgb, var(--text-error) 10%, var(--background-primary));
		font-weight: 600;
	}

	.lumina-health-btn.is-confirming:hover:not(:disabled) {
		background: color-mix(in srgb, var(--text-error) 16%, var(--background-primary));
	}

	.lumina-health-btn.is-pro-action {
		border-color: color-mix(in srgb, var(--interactive-accent) 45%, transparent);
		color: var(--interactive-accent);
	}

	.lumina-health-btn.is-pro-action.is-active {
		background: var(--interactive-accent);
		border-color: var(--interactive-accent);
		color: var(--text-on-accent);
		font-weight: 600;
	}

	.lumina-health-btn.is-pro-action.is-active:hover:not(:disabled) {
		background: var(--interactive-accent-hover);
		border-color: var(--interactive-accent-hover);
	}

	.lumina-health-btn-icon {
		display: inline-flex;
		align-items: center;
		width: 14px;
		height: 14px;
	}

	.lumina-health-btn-icon :global(svg) {
		width: 14px;
		height: 14px;
	}

	.lumina-health-dup-pair {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 8px;
	}

	.lumina-health-note-link {
		flex: 1 1 220px;
		display: flex;
		flex-direction: column;
		align-items: flex-start;
		gap: 2px;
		padding: 8px 10px;
		border-radius: 6px;
		border: 1px solid var(--background-modifier-border);
		background: var(--background-primary);
		text-align: left;
		cursor: pointer;
		height: auto;
	}

	.lumina-health-note-link:hover {
		border-color: var(--interactive-accent);
	}

	.lumina-health-note-path {
		font-size: 11px;
		color: var(--text-muted);
		word-break: break-all;
	}

	.lumina-health-dup-vs {
		color: var(--text-muted);
		font-weight: 700;
	}

	.lumina-health-merge-box {
		container-type: inline-size;
		border-top: 1px solid var(--background-modifier-border);
		padding-top: 12px;
		display: flex;
		flex-direction: column;
		gap: 10px;
	}

	.lumina-health-merge-controls {
		display: flex;
		flex-direction: column;
		gap: 8px;
	}

	.lumina-health-merge-action-row {
		display: flex;
		flex-wrap: wrap;
		align-items: flex-end;
		gap: 10px;
	}

	.lumina-health-merge-field--keep {
		flex: 1 1 320px;
	}

	.lumina-health-merge-field {
		min-width: 0;
		display: flex;
		flex-direction: column;
		gap: 5px;
		font-size: 11.5px;
		color: var(--text-muted);
	}

	.lumina-health-merge-field__label {
		font-weight: 500;
		line-height: 1.3;
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
	}

	/* Obsidian 네이티브 select.dropdown의 쉐브론 아이콘(background-image)을 유지하면서 드롭다운 외형을 명확히 표시 */
	select.lumina-health-select {
		box-sizing: border-box;
		width: 100%;
		min-width: 0;
		height: 32px;
		padding-block: 0;
		padding-inline: 10px 28px;
		border-radius: 6px;
		border: 1px solid var(--background-modifier-border);
		background-color: var(--background-primary);
		color: var(--text-normal);
		font-size: 12px;
		line-height: 1.2;
		box-shadow: none;
		text-overflow: ellipsis;
		cursor: pointer;
		transition: border-color 0.15s ease, background-color 0.15s ease;
	}

	select.lumina-health-select:hover:not(:disabled) {
		border-color: var(--background-modifier-border-hover);
		background-color: var(--background-primary-alt);
	}

	select.lumina-health-select:focus-visible {
		outline: none;
		border-color: var(--interactive-accent);
		box-shadow: 0 0 0 2px color-mix(in srgb, var(--interactive-accent) 20%, transparent);
	}

	select.lumina-health-select:disabled {
		opacity: 0.55;
		cursor: not-allowed;
	}

	/* 세로 flex 필드 안에서 BatchFolderSelect의 flex: 1 1 0이 세로 높이를 왜곡하지 않도록 고정 */
	.lumina-health-merge-field :global(.lumina-folder-select) {
		flex: 0 0 auto;
	}

	.lumina-health-merge-field :global(.lumina-folder-select__input) {
		height: 32px;
		padding-top: 0;
		padding-bottom: 0;
	}

	.lumina-health-merge-preview {
		display: flex;
		flex-direction: column;
		gap: 8px;
	}

	.lumina-health-backlink-hint {
		font-size: 12px;
		color: var(--text-accent);
	}

	.lumina-health-note-head {
		display: flex;
		align-items: center;
		gap: 6px;
		flex-wrap: wrap;
	}

	.lumina-health-rec-badge {
		padding: 1px 6px;
		border-radius: 999px;
		font-size: 10px;
		font-weight: 700;
		background: color-mix(in srgb, var(--color-green) 16%, transparent);
		color: var(--color-green);
	}

	.lumina-health-role-badge {
		padding: 1px 6px;
		border-radius: 999px;
		font-size: 10px;
		font-weight: 700;
	}

	.lumina-health-role-badge.is-keep {
		background: color-mix(in srgb, var(--interactive-accent) 18%, transparent);
		color: var(--interactive-accent);
	}

	.lumina-health-role-badge.is-absorb {
		background: color-mix(in srgb, var(--color-orange) 16%, transparent);
		color: var(--color-orange);
	}

	.lumina-health-note-meta {
		font-size: 11px;
		color: var(--text-muted);
	}

	.lumina-health-keep-row {
		display: flex;
		flex-wrap: nowrap;
		gap: 6px;
		align-items: center;
		min-width: 0;
	}

	.lumina-health-keep-row select.lumina-health-select {
		flex: 1 1 0;
		min-width: 0;
		width: auto;
	}

	.lumina-health-swap-btn {
		flex-shrink: 0;
		height: 32px;
		padding: 0 9px;
		white-space: nowrap;
	}

	.lumina-health-checkbox-hint {
		margin: 0;
		padding-left: 22px;
		font-size: 11px;
		line-height: 1.35;
		color: var(--text-muted);
		overflow-wrap: anywhere;
		display: -webkit-box;
		-webkit-line-clamp: 2;
		-webkit-box-orient: vertical;
		overflow: hidden;
	}

	.lumina-health-merge-actions {
		display: inline-flex;
		align-items: center;
		gap: 6px;
		margin-left: auto;
		flex-shrink: 0;
	}

	.lumina-health-draft-btn {
		height: 32px;
		white-space: nowrap;
	}

	@container (max-width: 680px) {
		.lumina-health-dup-bar {
			padding: 8px 12px;
		}

		.lumina-health-dup-bar__toggle {
			display: flex;
		}

		.lumina-health-dup-bar__body {
			display: none;
			max-height: 60vh;
			overflow-y: auto;
			padding-top: 2px;
		}

		.lumina-health-dup-bar.is-expanded .lumina-health-dup-bar__body {
			display: flex;
		}

		.lumina-health-dup-bar__grid,
		.lumina-health-dup-bar__grid.is-two-col {
			grid-template-columns: minmax(0, 1fr);
		}
	}

	:global(body.is-mobile) select.lumina-health-select {
		height: auto;
		min-height: 34px;
		font-size: 14px;
	}

	.lumina-health-checkbox-label {
		display: inline-flex;
		align-items: center;
		gap: 6px;
		font-size: 12px;
		color: var(--text-normal);
		cursor: pointer;
	}

	.lumina-health-trash-warning {
		font-size: 11.5px;
		color: var(--text-warning);
		padding: 6px 8px;
		border-radius: 6px;
		background: color-mix(in srgb, var(--color-orange) 12%, transparent);
	}

	.lumina-health-affected-list {
		display: flex;
		flex-direction: column;
		gap: 4px;
		padding: 8px 10px;
		border-radius: 6px;
		background: var(--background-primary);
		border: 1px solid var(--background-modifier-border);
	}

	.lumina-health-affected-title {
		font-size: 11.5px;
		font-weight: 600;
		color: var(--text-muted);
	}

	.lumina-health-affected-item {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 6px;
		font-size: 11.5px;
	}

	.lumina-health-affected-path {
		word-break: break-all;
	}

	.lumina-health-mini-tag {
		padding: 0 5px;
		border-radius: 4px;
		font-size: 10px;
		background: var(--background-modifier-hover);
		color: var(--text-muted);
	}

	.lumina-health-warn-badge {
		padding: 1px 6px;
		border-radius: 4px;
		font-size: 10.5px;
		background: color-mix(in srgb, var(--color-orange) 16%, transparent);
		color: var(--color-orange);
	}

	.lumina-health-merge-footer {
		display: flex;
		gap: 8px;
		align-items: center;
	}

	.lumina-health-empty {
		display: flex;
		flex-direction: column;
		align-items: center;
		justify-content: center;
		gap: 8px;
		padding: 48px 20px;
		text-align: center;
		color: var(--text-muted);
	}

	.lumina-health-empty__icon {
		display: inline-flex;
		opacity: 0.6;
	}

	.lumina-health-empty__icon :global(svg) {
		width: 28px;
		height: 28px;
	}
</style>
