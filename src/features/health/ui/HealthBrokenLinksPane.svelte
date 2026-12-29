<script lang="ts">
	import { Notice } from "obsidian";
	import { onDestroy, untrack } from "svelte";
	import type LuminaPlugin from "../../../main";
	import { hasProFeature } from "../../../core/store/entitlementStore";
	import {
		getHealthState,
		healthStore,
		setBrokenLinkRagCandidates,
	} from "../../../core/store/healthStore";
	import { activeProject, activeProjectId } from "../../../core/store/projectStore";
	import { debugLogger } from "../../../shared/debugLogger";
	import { tStore } from "../../../shared/locales/index";
	import { normalizeError } from "../../../shared/utils/errorUtils";
	import { icon } from "../../../shared/utils/iconAction";
	import { requestProUpgrade } from "../../../shared/utils/proUpgradeModal";
	import { openLinkTextSafely } from "../../../shared/utils/workspaceNavUtils";
	import {
		computeHealthSettingsSignature,
		resolveHealthCacheProjectId,
		saveHealthReportCache,
	} from "../healthReportPersistence";
	import { isMetadataCacheReady } from "../scanners/healthScanner";
	import type {
		BrokenLinkCandidate,
		BrokenLinkIssue,
	} from "../../../shared/types/health.types";
	import {
		applyBrokenLinkFixes,
		applySingleBrokenLinkFix,
		findRagCandidatesForBrokenLinksBatch,
		HealthPreviewStaleError,
		previewBrokenLinkFixes,
		type BrokenLinkFilePreview,
		type BrokenLinkFixMapping,
	} from "../fixers/brokenLinkFixer";
	import BrokenLinksFixWorkspace from "./BrokenLinksFixWorkspace.svelte";
	import BrokenLinkIssueCard from "./BrokenLinkIssueCard.svelte";

	let {
		plugin,
		issues,
		onRescan,
	}: {
		plugin: LuminaPlugin;
		issues: BrokenLinkIssue[];
		onRescan?: (opts?: { waitForMetadata?: boolean }) => void;
	} = $props();

	const isProHealth = hasProFeature("vault-health");
	const PAGE_SIZE = 50;
	const AUTO_SELECT_MIN_SCORE = 0.85;
	const DEFAULT_PREVIEW_LIMIT = 6;

	let isMatching = $state(false);
	let isApplying = $state(false);
	let isBuildingPreviews = $state(false);
	let matchProgress = $state<{ completed: number; total: number } | null>(null);
	let matchAbortController: AbortController | null = null;
	let isDestroyed = false;
	let previewSeq = 0;
	let lastProjectId: string | null = null;
	const ragCandidatesByLink = $derived($healthStore.brokenLinkRagCandidates);
	let selectedTargetByLink = $state<Record<string, string>>({});
	let previews = $state<BrokenLinkFilePreview[]>([]);
	let showFixWorkspace = $state(false);
	let showAllPreviews = $state(false);
	let singleTargetByLink = $state<Record<string, string>>({});
	let singlePreviewLink = $state<string | null>(null);
	let singlePreviews = $state<BrokenLinkFilePreview[]>([]);
	let previewingSingleLink = $state<string | null>(null);
	let applyingSingleLink = $state<string | null>(null);
	const isAnyBusy = $derived(
		isMatching ||
			isApplying ||
			isBuildingPreviews ||
			previewingSingleLink !== null ||
			applyingSingleLink !== null,
	);
	let visibleCount = $state(PAGE_SIZE);
	const visibleIssues = $derived(issues.slice(0, visibleCount));
	const selectedLinkCount = $derived(
		issues.filter((i) => Boolean(selectedTargetByLink[i.targetLink])).length,
	);

	/** 스캔/프로젝트 전환 시 이전 프리뷰와 선택 상태를 모두 초기화합니다. */
	function resetWorkspaceState(): void {
		previewSeq++;
		matchAbortController?.abort();
		matchAbortController = null;
		showFixWorkspace = false;
		showAllPreviews = false;
		previews = [];
		selectedTargetByLink = {};
		singleTargetByLink = {};
		singlePreviewLink = null;
		singlePreviews = [];
		isBuildingPreviews = false;
	}

	/** 오매칭 자동 적용을 방지하기 위해 높은 신뢰도 후보만 기본 선택 대상으로 인정합니다. */
	function shouldAutoSelectCandidate(cand: BrokenLinkCandidate): boolean {
		return cand.reason === "exact-alias" || cand.score >= AUTO_SELECT_MIN_SCORE;
	}

	$effect(() => {
		void issues;
		visibleCount = PAGE_SIZE;
		untrack(() => {
			resetWorkspaceState();
		});
	});

	$effect(() => {
		const nextPid = $activeProjectId ?? "";
		if (lastProjectId === null) {
			lastProjectId = nextPid;
			return;
		}
		if (nextPid === lastProjectId) return;
		lastProjectId = nextPid;
		untrack(() => {
			resetWorkspaceState();
		});
	});

	$effect(() => {
		if (!$isProHealth && (showFixWorkspace || previews.length > 0)) {
			showFixWorkspace = false;
			previews = [];
		}
	});

	onDestroy(() => {
		isDestroyed = true;
		matchAbortController?.abort();
		matchAbortController = null;
	});

	function handleCancelRagMatch(): void {
		matchAbortController?.abort();
	}

	function openNote(path: string): void {
		void openLinkTextSafely(plugin.app, path, "", false);
	}

	function getMergedCandidates(issue: BrokenLinkIssue): BrokenLinkCandidate[] {
		return ragCandidatesByLink[issue.targetLink] ?? issue.candidates;
	}

	async function buildPreviewsFromSelections(): Promise<BrokenLinkFilePreview[]> {
		const mappings: BrokenLinkFixMapping[] = [];
		for (const issue of issues) {
			const replacementPath = selectedTargetByLink[issue.targetLink];
			if (!replacementPath) continue;
			mappings.push({
				targetLink: issue.targetLink,
				sourcePaths: issue.sourcePaths,
				replacementPath,
			});
		}
		if (mappings.length === 0) return [];
		return previewBrokenLinkFixes(plugin.app, mappings);
	}

	/** 시퀀스 가드를 적용해 가장 최근 선택 기준으로만 Diff 프리뷰를 갱신합니다. */
	async function rebuildPreviewsSequenced(): Promise<BrokenLinkFilePreview[] | null> {
		const seq = ++previewSeq;
		isBuildingPreviews = true;
		try {
			const nextPreviews = await buildPreviewsFromSelections();
			if (isDestroyed || seq !== previewSeq) return null;
			previews = nextPreviews;
			if (nextPreviews.length <= DEFAULT_PREVIEW_LIMIT) {
				showAllPreviews = false;
			}
			return nextPreviews;
		} finally {
			if (seq === previewSeq) {
				isBuildingPreviews = false;
			}
		}
	}

	async function handleRagMatchAll(): Promise<void> {
		if (!$isProHealth) {
			requestProUpgrade(plugin.app, {
				focusFeature: "vault-health",
				reasonMessage: $tStore("vaultHealth.proLockedReason"),
			});
			return;
		}
		if (isAnyBusy || issues.length === 0) return;

		singlePreviewLink = null;
		singlePreviews = [];
		matchAbortController?.abort();
		const controller = new AbortController();
		matchAbortController = controller;
		isMatching = true;
		matchProgress = { completed: 0, total: issues.length };

		try {
			const excludedPaths = $activeProject?.ragExcludedPaths ?? [];
			const nextCandidates = await findRagCandidatesForBrokenLinksBatch(
				plugin.app,
				plugin,
				issues,
				{
					excludedPaths,
					signal: controller.signal,
					onProgress: (completed, total) => {
						if (!controller.signal.aborted && !isDestroyed) {
							matchProgress = { completed, total };
						}
					},
				},
			);
			if (controller.signal.aborted || isDestroyed) return;

			const nextSelections: Record<string, string> = {};
			for (const issue of issues) {
				const cands = nextCandidates[issue.targetLink] ?? [];
				if (cands.length > 0 && shouldAutoSelectCandidate(cands[0])) {
					nextSelections[issue.targetLink] = cands[0].path;
				}
			}

			setBrokenLinkRagCandidates(nextCandidates);
			const currentReport = getHealthState().report;
			if (currentReport && isMetadataCacheReady(plugin.app)) {
				void saveHealthReportCache(
					plugin.app,
					currentReport,
					nextCandidates,
					resolveHealthCacheProjectId(plugin),
					computeHealthSettingsSignature(plugin),
				);
			}
			selectedTargetByLink = nextSelections;
			showFixWorkspace = true;
			showAllPreviews = false;
			const nextPreviews = await rebuildPreviewsSequenced();
			if (controller.signal.aborted || isDestroyed || nextPreviews === null) return;
			if (nextPreviews.length === 0) {
				new Notice($tStore("vaultHealth.brokenLinkNoMatchNotice"));
			}
		} catch (err) {
			const isAbort =
				(err instanceof DOMException || err instanceof Error) && err.name === "AbortError";
			if (isAbort) {
				if (!isDestroyed) {
					new Notice($tStore("vaultHealth.brokenLinkRagMatchCancelled"));
				}
				return;
			}
			debugLogger.logError("health", normalizeError(err, `Broken link RAG matching failed: ${err}`));
			new Notice(String(err));
		} finally {
			isMatching = false;
			matchProgress = null;
			if (matchAbortController === controller) {
				matchAbortController = null;
			}
		}
	}

	async function handleOpenFixWorkspace(): Promise<void> {
		if (!$isProHealth) {
			requestProUpgrade(plugin.app, {
				focusFeature: "vault-health",
				reasonMessage: $tStore("vaultHealth.proLockedReason"),
			});
			return;
		}
		if (isAnyBusy || issues.length === 0) return;

		if (showFixWorkspace) {
			previewSeq++;
			showFixWorkspace = false;
			showAllPreviews = false;
			previews = [];
			return;
		}

		singlePreviewLink = null;
		singlePreviews = [];

		// 캐시된 RAG 후보(없으면 로컬 후보)에서 기존 유효 선택을 유지하거나 고신뢰도 1순위만 기본 선택
		const nextSelections: Record<string, string> = {};
		for (const issue of issues) {
			const cands = getMergedCandidates(issue);
			const current = selectedTargetByLink[issue.targetLink];
			if (current && cands.some((c) => c.path === current)) {
				nextSelections[issue.targetLink] = current;
			} else if (cands.length > 0 && shouldAutoSelectCandidate(cands[0])) {
				nextSelections[issue.targetLink] = cands[0].path;
			}
		}

		selectedTargetByLink = nextSelections;
		showFixWorkspace = true;
		showAllPreviews = false;
		const nextPreviews = await rebuildPreviewsSequenced();
		if (isDestroyed || nextPreviews === null) return;
		if (nextPreviews.length === 0) {
			new Notice($tStore("vaultHealth.brokenLinkNoMatchNotice"));
		}
	}

	async function handleTargetChange(targetLink: string, nextPath: string): Promise<void> {
		selectedTargetByLink = { ...selectedTargetByLink, [targetLink]: nextPath };
		await rebuildPreviewsSequenced();
	}

	async function handleApplyFixes(): Promise<void> {
		if (!$isProHealth || isAnyBusy) return;
		const nextPreviews = previews.length > 0 ? previews : await buildPreviewsFromSelections();
		if (nextPreviews.length === 0) {
			new Notice($tStore("vaultHealth.brokenLinkNoMatchNotice"));
			return;
		}

		isApplying = true;
		try {
			const res = await applyBrokenLinkFixes(
				plugin.app,
				nextPreviews,
				$tStore("vaultHealth.historyBrokenLinkAction", { count: nextPreviews.length }),
			);
			new Notice($tStore("vaultHealth.brokenLinkApplyDone", { count: res.modifiedCount }));
			previews = [];
			showFixWorkspace = false;
			onRescan?.({ waitForMetadata: true });
		} catch (err) {
			if (err instanceof HealthPreviewStaleError) {
				new Notice(err.message);
				const refreshed = await buildPreviewsFromSelections();
				if (!isDestroyed) {
					previews = refreshed;
				}
				return;
			}
			debugLogger.logError("health", normalizeError(err, `Broken link apply failed: ${err}`));
			new Notice(String(err));
		} finally {
			isApplying = false;
		}
	}

	function getSingleSelectedTarget(issue: BrokenLinkIssue): string {
		const cands = getMergedCandidates(issue);
		const chosen = singleTargetByLink[issue.targetLink];
		if (chosen && cands.some((c) => c.path === chosen)) {
			return chosen;
		}
		return cands[0]?.path ?? "";
	}

	function handleSingleTargetChange(targetLink: string, nextPath: string): void {
		singleTargetByLink = { ...singleTargetByLink, [targetLink]: nextPath };
		if (singlePreviewLink === targetLink) {
			singlePreviewLink = null;
			singlePreviews = [];
		}
	}

	async function buildSingleFixPreview(
		issue: BrokenLinkIssue,
		replacementPath: string,
	): Promise<BrokenLinkFilePreview[]> {
		if (!replacementPath) return [];
		return previewBrokenLinkFixes(plugin.app, [
			{
				targetLink: issue.targetLink,
				sourcePaths: issue.sourcePaths,
				replacementPath,
			},
		]);
	}

	/** 단일 깨진 링크에 대한 Diff 미리보기를 토글합니다 (무료 허용). */
	async function handleSinglePreview(issue: BrokenLinkIssue): Promise<void> {
		if (singlePreviewLink === issue.targetLink) {
			singlePreviewLink = null;
			singlePreviews = [];
			return;
		}
		if (isAnyBusy) return;
		const replacementPath = getSingleSelectedTarget(issue);
		if (!replacementPath) {
			new Notice($tStore("vaultHealth.brokenLinkNoMatchNotice"));
			return;
		}

		previewingSingleLink = issue.targetLink;
		try {
			const nextPreviews = await buildSingleFixPreview(issue, replacementPath);
			if (isDestroyed) return;
			if (nextPreviews.length === 0) {
				new Notice($tStore("vaultHealth.brokenLinkNoMatchNotice"));
				singlePreviewLink = null;
				singlePreviews = [];
				return;
			}
			singlePreviewLink = issue.targetLink;
			singlePreviews = nextPreviews;
		} catch (err) {
			debugLogger.logError("health", normalizeError(err, `Broken link single preview failed: ${err}`));
			new Notice(String(err));
		} finally {
			previewingSingleLink = null;
		}
	}

	/** 선택된 로컬 후보로 단일 깨진 링크 1건을 수정합니다 (무료 허용 + 히스토리 롤백 지원). */
	async function handleApplySingleFix(issue: BrokenLinkIssue): Promise<void> {
		if (isAnyBusy) return;
		const replacementPath = getSingleSelectedTarget(issue);
		if (!replacementPath) {
			new Notice($tStore("vaultHealth.brokenLinkNoMatchNotice"));
			return;
		}

		applyingSingleLink = issue.targetLink;
		try {
			const filePreviews =
				singlePreviewLink === issue.targetLink && singlePreviews.length > 0
					? singlePreviews
					: await buildSingleFixPreview(issue, replacementPath);
			if (isDestroyed) return;
			if (filePreviews.length === 0) {
				new Notice($tStore("vaultHealth.brokenLinkNoMatchNotice"));
				return;
			}
			const label = $tStore("vaultHealth.historyBrokenLinkSingleAction", {
				target: issue.targetLink,
				count: filePreviews.length,
			});
			const res = await applySingleBrokenLinkFix(
				plugin.app,
				issue.targetLink,
				filePreviews,
				label,
			);
			new Notice($tStore("vaultHealth.brokenLinkApplyDone", { count: res.modifiedCount }));
			singlePreviewLink = null;
			singlePreviews = [];
			onRescan?.({ waitForMetadata: true });
		} catch (err) {
			if (err instanceof HealthPreviewStaleError) {
				new Notice(err.message);
				const refreshed = await buildSingleFixPreview(issue, replacementPath);
				if (!isDestroyed) {
					if (refreshed.length > 0) {
						singlePreviewLink = issue.targetLink;
						singlePreviews = refreshed;
					} else {
						singlePreviewLink = null;
						singlePreviews = [];
					}
				}
				return;
			}
			debugLogger.logError("health", normalizeError(err, `Broken link single apply failed: ${err}`));
			new Notice(String(err));
		} finally {
			applyingSingleLink = null;
		}
	}
</script>

<div class="lumina-health-pane">
	{#if issues.length === 0}
		<div class="lumina-health-empty">
			<span class="lumina-health-empty__icon" use:icon={"check-circle"}></span>
			<p>{$tStore("vaultHealth.emptyCategory")}</p>
		</div>
	{:else}
		<div class="lumina-health-toolbar">
			<span class="lumina-health-toolbar__count">
				{$tStore("vaultHealth.issuesCount", { count: issues.length })}
			</span>
			<div class="lumina-health-toolbar__actions">
				<button
					type="button"
					class="mod-cta lumina-health-pro-btn"
					disabled={isAnyBusy}
					onclick={() => void handleRagMatchAll()}
				>
					<span class="lumina-health-btn-icon" use:icon={"sparkles"}></span>
					<span>
						{isMatching && matchProgress
							? $tStore("vaultHealth.brokenLinkRagMatchingProgress", {
									current: matchProgress.completed,
									total: matchProgress.total,
								})
							: isMatching
								? $tStore("vaultHealth.brokenLinkRagMatching")
								: $tStore("vaultHealth.proBrokenLinkBtn")}
					</span>
					{#if !$isProHealth}
						<span>🔒</span>
					{/if}
				</button>
				{#if isMatching}
					<button
						type="button"
						class="lumina-health-btn"
						onclick={handleCancelRagMatch}
					>
						{$tStore("common.cancel")}
					</button>
				{/if}
				<button
					type="button"
					class="lumina-health-btn"
					disabled={isAnyBusy}
					onclick={() => void handleOpenFixWorkspace()}
				>
					<span class="lumina-health-btn-icon" use:icon={"wrench"}></span>
					<span>
						{showFixWorkspace
							? $tStore("vaultHealth.brokenLinkCloseFixBtn")
							: $tStore("vaultHealth.brokenLinkOpenFixBtn")}
					</span>
					{#if !$isProHealth}
						<span>🔒</span>
					{/if}
				</button>
			</div>
		</div>

		{#if showFixWorkspace}
			<BrokenLinksFixWorkspace
				{previews}
				{selectedLinkCount}
				{isAnyBusy}
				{isBuildingPreviews}
				bind:showAllPreviews
				defaultPreviewLimit={DEFAULT_PREVIEW_LIMIT}
				onApplyFixes={() => void handleApplyFixes()}
			/>
		{/if}

		<div class="lumina-health-list">
			{#each visibleIssues as issue (issue.targetLink)}
				<BrokenLinkIssueCard
					{issue}
					candidates={getMergedCandidates(issue)}
					{showFixWorkspace}
					isProHealth={$isProHealth}
					{isAnyBusy}
					batchSelectedTarget={selectedTargetByLink[issue.targetLink] ?? ""}
					singleTarget={getSingleSelectedTarget(issue)}
					isSinglePreviewOpen={singlePreviewLink === issue.targetLink}
					{singlePreviews}
					isApplyingSingle={applyingSingleLink === issue.targetLink}
					onOpenNote={openNote}
					onBatchTargetChange={(nextPath) => void handleTargetChange(issue.targetLink, nextPath)}
					onSingleTargetChange={(nextPath) => handleSingleTargetChange(issue.targetLink, nextPath)}
					onSinglePreview={() => void handleSinglePreview(issue)}
					onApplySingleFix={() => void handleApplySingleFix(issue)}
				/>
			{/each}
			{#if issues.length > visibleIssues.length}
				<div class="lumina-health-more-row">
					<button
						type="button"
						class="lumina-health-btn"
						onclick={() => (visibleCount += PAGE_SIZE)}
					>
						{$tStore("vaultHealth.showMoreBtn", {
							count: issues.length - visibleIssues.length,
						})}
					</button>
				</div>
			{/if}
		</div>
	{/if}
</div>

<style>
	.lumina-health-pane {
		flex: 1;
		overflow-y: auto;
		padding: 16px;
		display: flex;
		flex-direction: column;
		gap: 12px;
	}

	.lumina-health-toolbar {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		justify-content: space-between;
		gap: 8px;
		max-width: 960px;
		width: 100%;
		margin: 0 auto;
	}

	.lumina-health-toolbar__count {
		font-size: 12.5px;
		color: var(--text-muted);
		font-weight: 600;
	}

	.lumina-health-toolbar__actions {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 8px;
	}

	.lumina-health-pane :global(.lumina-health-btn) {
		display: inline-flex;
		align-items: center;
		gap: 5px;
		padding: 5px 10px;
		border-radius: 6px;
		font-size: 12px;
		cursor: pointer;
	}

	.lumina-health-pane :global(.lumina-health-more-note) {
		font-size: 11.5px;
		color: var(--text-muted);
	}

	.lumina-health-more-row {
		display: flex;
		justify-content: center;
		padding-top: 4px;
	}

	.lumina-health-pane :global(.lumina-health-pro-btn) {
		display: inline-flex;
		align-items: center;
		gap: 6px;
		padding: 6px 12px;
		border-radius: 6px;
		font-size: 12px;
		cursor: pointer;
	}

	.lumina-health-pane :global(.lumina-health-diff-stack) {
		display: flex;
		flex-direction: column;
		gap: 8px;
	}

	.lumina-health-pane :global(.lumina-health-diff-file__path) {
		font-size: 11px;
		color: var(--text-muted);
		margin-bottom: 4px;
	}

	.lumina-health-list {
		display: flex;
		flex-direction: column;
		gap: 10px;
		max-width: 960px;
		width: 100%;
		margin: 0 auto;
	}

	.lumina-health-pane :global(.lumina-health-btn-icon) {
		display: inline-flex;
		align-items: center;
		width: 13px;
		height: 13px;
	}

	.lumina-health-pane :global(.lumina-health-btn-icon svg) {
		width: 13px;
		height: 13px;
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
