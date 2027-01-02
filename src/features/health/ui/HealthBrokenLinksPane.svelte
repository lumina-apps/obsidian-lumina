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
	import BrokenLinksFixWorkspace, {
		type BrokenLinkReviewItem,
	} from "./BrokenLinksFixWorkspace.svelte";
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

	type BrokenLinkSortKey = "refs-desc" | "no-candidates-first" | "score-desc" | "name-asc";

	let viewMode = $state<"list" | "review">("list");
	let sortBy = $state<BrokenLinkSortKey>("refs-desc");
	let isMatching = $state(false);
	let isApplying = $state(false);
	let isBuildingPreviews = $state(false);
	let matchProgress = $state<{ completed: number; total: number } | null>(null);
	let matchAbortController: AbortController | null = null;
	let isDestroyed = false;
	let previewSeq = 0;
	let lastProjectId: string | null = null;

	const ragCandidatesByLink = $derived($healthStore.brokenLinkRagCandidates);
	/** 링크별 선택된 대체 노트 경로 (단건 수정과 일괄 수정이 동일한 선택 상태를 공유) */
	let selectedTargetByLink = $state<Record<string, string>>({});
	/** 일괄 수정 대상으로 체크된 깨진 링크 집합 */
	let checkedLinks = $state<Set<string>>(new Set());
	/** 검토 화면 진입 시점의 검토 대상 링크 순서 (검토 화면에서 체크 해제해도 재선택 가능하게 유지) */
	let reviewTargetLinks = $state<string[]>([]);
	let previews = $state<BrokenLinkFilePreview[]>([]);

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

	function getMergedCandidates(issue: BrokenLinkIssue): BrokenLinkCandidate[] {
		return ragCandidatesByLink[issue.targetLink] ?? issue.candidates;
	}

	/** 오매칭 자동 선택을 방지하기 위해 일치율 85% 이상 또는 별칭 완전 일치 후보만 인정합니다. */
	function shouldAutoSelectCandidate(cand: BrokenLinkCandidate): boolean {
		return cand.reason === "exact-alias" || cand.score >= AUTO_SELECT_MIN_SCORE;
	}

	function getSelectedTarget(issue: BrokenLinkIssue): string {
		const cands = getMergedCandidates(issue);
		const chosen = selectedTargetByLink[issue.targetLink];
		if (chosen && cands.some((c) => c.path === chosen)) {
			return chosen;
		}
		return cands[0]?.path ?? "";
	}

	const issueByTarget = $derived.by(() => {
		const map = new Map<string, BrokenLinkIssue>();
		for (const issue of issues) {
			map.set(issue.targetLink, issue);
		}
		return map;
	});

	const fixableIssues = $derived(
		issues.filter((issue) => getMergedCandidates(issue).length > 0),
	);
	const issuesWithoutCandidates = $derived(
		issues.filter((issue) => getMergedCandidates(issue).length === 0),
	);
	const unsearchedMissingIssues = $derived(
		issuesWithoutCandidates.filter((issue) => !(issue.targetLink in ragCandidatesByLink)),
	);
	const hasRagSearchRun = $derived(
		issues.some((issue) => issue.targetLink in ragCandidatesByLink),
	);
	const ragAddedCount = $derived(
		issues.filter(
			(issue) =>
				issue.candidates.length === 0 &&
				(ragCandidatesByLink[issue.targetLink]?.length ?? 0) > 0,
		).length,
	);
	const highConfidenceIssues = $derived(
		fixableIssues.filter((issue) => {
			const top = getMergedCandidates(issue)[0];
			return Boolean(top && shouldAutoSelectCandidate(top));
		}),
	);
	function getTopCandidateScore(issue: BrokenLinkIssue): number {
		const cands = getMergedCandidates(issue);
		return cands.length > 0 ? cands[0].score : -1;
	}

	const sortedIssues = $derived.by(() => {
		const list = [...issues];
		switch (sortBy) {
			case "no-candidates-first":
				return list.sort((a, b) => {
					const aHas = getMergedCandidates(a).length > 0 ? 1 : 0;
					const bHas = getMergedCandidates(b).length > 0 ? 1 : 0;
					if (aHas !== bHas) return aHas - bHas;
					return b.count - a.count || a.targetLink.localeCompare(b.targetLink);
				});
			case "score-desc":
				return list.sort((a, b) => {
					const diff = getTopCandidateScore(b) - getTopCandidateScore(a);
					if (diff !== 0) return diff;
					return b.count - a.count || a.targetLink.localeCompare(b.targetLink);
				});
			case "name-asc":
				return list.sort((a, b) => a.targetLink.localeCompare(b.targetLink));
			case "refs-desc":
			default:
				return list.sort(
					(a, b) => b.count - a.count || a.targetLink.localeCompare(b.targetLink),
				);
		}
	});
	const visibleIssues = $derived(sortedIssues.slice(0, visibleCount));

	const checkedCount = $derived(
		issues.filter(
			(issue) =>
				checkedLinks.has(issue.targetLink) && Boolean(getSelectedTarget(issue)),
		).length,
	);
	const allFixableChecked = $derived(
		fixableIssues.length > 0 &&
			fixableIssues.every((issue) => checkedLinks.has(issue.targetLink)),
	);
	const someFixableChecked = $derived(checkedCount > 0 && !allFixableChecked);
	const allHighConfidenceChecked = $derived(
		highConfidenceIssues.length > 0 &&
			highConfidenceIssues.every((issue) => checkedLinks.has(issue.targetLink)),
	);

	const reviewItems = $derived.by<BrokenLinkReviewItem[]>(() => {
		const items: BrokenLinkReviewItem[] = [];
		for (const targetLink of reviewTargetLinks) {
			const issue = issueByTarget.get(targetLink);
			if (!issue) continue;
			const candidates = getMergedCandidates(issue);
			if (candidates.length === 0) continue;
			items.push({
				issue,
				candidates,
				isChecked: checkedLinks.has(targetLink),
				selectedTarget: getSelectedTarget(issue),
			});
		}
		return items;
	});

	const reviewCheckedCount = $derived(
		reviewItems.filter((item) => item.isChecked && Boolean(item.selectedTarget)).length,
	);

	/** 스캔/프로젝트 전환 시 화면 모드, 선택 상태, 프리뷰를 모두 초기화합니다. */
	function resetWorkspaceState(): void {
		previewSeq++;
		matchAbortController?.abort();
		matchAbortController = null;
		viewMode = "list";
		previews = [];
		selectedTargetByLink = {};
		checkedLinks = new Set();
		reviewTargetLinks = [];
		singlePreviewLink = null;
		singlePreviews = [];
		isBuildingPreviews = false;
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
		if (!$isProHealth && (viewMode === "review" || previews.length > 0 || checkedLinks.size > 0)) {
			viewMode = "list";
			previews = [];
			checkedLinks = new Set();
			reviewTargetLinks = [];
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

	function requirePro(): boolean {
		if ($isProHealth) return true;
		requestProUpgrade(plugin.app, {
			focusFeature: "vault-health",
			reasonMessage: $tStore("vaultHealth.proLockedReason"),
		});
		return false;
	}

	async function buildPreviewsForReview(): Promise<BrokenLinkFilePreview[]> {
		const mappings: BrokenLinkFixMapping[] = [];
		for (const item of reviewItems) {
			if (!item.isChecked || !item.selectedTarget) continue;
			mappings.push({
				targetLink: item.issue.targetLink,
				sourcePaths: item.issue.sourcePaths,
				replacementPath: item.selectedTarget,
			});
		}
		if (mappings.length === 0) return [];
		return previewBrokenLinkFixes(plugin.app, mappings);
	}

	/** 시퀀스 가드를 적용해 가장 최근 선택 기준으로만 일괄 Diff 프리뷰를 갱신합니다. */
	async function rebuildPreviewsSequenced(): Promise<BrokenLinkFilePreview[] | null> {
		const seq = ++previewSeq;
		isBuildingPreviews = true;
		try {
			const nextPreviews = await buildPreviewsForReview();
			if (isDestroyed || seq !== previewSeq) return null;
			previews = nextPreviews;
			return nextPreviews;
		} finally {
			if (seq === previewSeq) {
				isBuildingPreviews = false;
			}
		}
	}

	/**
	 * 후보가 없는 깨진 링크만 대상으로 RAG 의미 검색을 실행해 대체 후보를 보강합니다.
	 * 화면 모드나 체크 상태는 변경하지 않고 순수하게 후보 목록만 갱신합니다.
	 */
	async function handleRagMatchMissing(): Promise<void> {
		if (!requirePro()) return;
		const targetIssues = unsearchedMissingIssues;
		if (isAnyBusy || targetIssues.length === 0) return;

		singlePreviewLink = null;
		singlePreviews = [];
		matchAbortController?.abort();
		const controller = new AbortController();
		matchAbortController = controller;
		isMatching = true;
		matchProgress = { completed: 0, total: targetIssues.length };

		try {
			const excludedPaths = $activeProject?.ragExcludedPaths ?? [];
			const nextCandidates = await findRagCandidatesForBrokenLinksBatch(
				plugin.app,
				plugin,
				targetIssues,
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

			const mergedRagCandidates: Record<string, BrokenLinkCandidate[]> = {
				...ragCandidatesByLink,
				...nextCandidates,
			};
			const nextSelections: Record<string, string> = { ...selectedTargetByLink };
			let foundCount = 0;

			for (const issue of targetIssues) {
				const cands = nextCandidates[issue.targetLink] ?? [];
				if (cands.length === 0) continue;
				foundCount++;
				if (!nextSelections[issue.targetLink]) {
					nextSelections[issue.targetLink] = cands[0].path;
				}
			}

			setBrokenLinkRagCandidates(mergedRagCandidates);
			const currentReport = getHealthState().report;
			if (currentReport && isMetadataCacheReady(plugin.app)) {
				void saveHealthReportCache(
					plugin.app,
					currentReport,
					mergedRagCandidates,
					resolveHealthCacheProjectId(plugin),
					computeHealthSettingsSignature(plugin),
				);
			}

			selectedTargetByLink = nextSelections;

			if (foundCount > 0) {
				new Notice(
					$tStore("vaultHealth.brokenLinkRagMatchDoneNotice", {
						count: foundCount,
					}),
				);
			} else {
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

	/** RAG 검색으로 추가된 대체 후보를 모두 초기화해 기본 파일명 매칭 상태로 되돌립니다. */
	function handleResetRagCandidates(): void {
		if (isAnyBusy) return;

		setBrokenLinkRagCandidates({});
		const currentReport = getHealthState().report;
		if (currentReport && isMetadataCacheReady(plugin.app)) {
			void saveHealthReportCache(
				plugin.app,
				currentReport,
				{},
				resolveHealthCacheProjectId(plugin),
				computeHealthSettingsSignature(plugin),
			);
		}

		// 로컬 후보가 없는 항목은 체크·선택·단건 미리보기에서도 함께 정리
		const nextChecked = new Set(checkedLinks);
		const nextSelections: Record<string, string> = { ...selectedTargetByLink };
		for (const issue of issues) {
			if (issue.candidates.length === 0) {
				nextChecked.delete(issue.targetLink);
				delete nextSelections[issue.targetLink];
				if (singlePreviewLink === issue.targetLink) {
					singlePreviewLink = null;
					singlePreviews = [];
				}
			} else if (
				nextSelections[issue.targetLink] &&
				!issue.candidates.some((c) => c.path === nextSelections[issue.targetLink])
			) {
				nextSelections[issue.targetLink] = issue.candidates[0].path;
			}
		}
		checkedLinks = nextChecked;
		selectedTargetByLink = nextSelections;

		new Notice($tStore("vaultHealth.brokenLinkRagResetNotice"));
	}

	function handleToggleCheck(targetLink: string): void {
		if (!requirePro()) return;
		if (isAnyBusy) return;
		const next = new Set(checkedLinks);
		if (next.has(targetLink)) {
			next.delete(targetLink);
		} else {
			next.add(targetLink);
		}
		checkedLinks = next;
		if (viewMode === "review") {
			void rebuildPreviewsSequenced();
		}
	}

	function handleToggleSelectAll(): void {
		if (!requirePro()) return;
		if (isAnyBusy || fixableIssues.length === 0) return;
		if (allFixableChecked) {
			checkedLinks = new Set();
		} else {
			checkedLinks = new Set(fixableIssues.map((issue) => issue.targetLink));
		}
	}

	function handleToggleHighConfidence(): void {
		if (!requirePro()) return;
		if (isAnyBusy) return;
		if (highConfidenceIssues.length === 0) {
			new Notice($tStore("vaultHealth.brokenLinkNoHighConfidenceNotice"));
			return;
		}
		const next = new Set(checkedLinks);
		if (allHighConfidenceChecked) {
			for (const issue of highConfidenceIssues) {
				next.delete(issue.targetLink);
			}
		} else {
			for (const issue of highConfidenceIssues) {
				next.add(issue.targetLink);
			}
		}
		checkedLinks = next;
	}

	/** 체크된 항목을 가지고 패널 내 2단계 '일괄 수정 검토' 화면으로 전환합니다. */
	async function handleEnterReview(): Promise<void> {
		if (!requirePro()) return;
		if (isAnyBusy || issues.length === 0) return;

		const activeLinks = sortedIssues
			.filter(
				(issue) =>
					checkedLinks.has(issue.targetLink) && Boolean(getSelectedTarget(issue)),
			)
			.map((issue) => issue.targetLink);

		if (activeLinks.length === 0) {
			return;
		}

		singlePreviewLink = null;
		singlePreviews = [];
		reviewTargetLinks = activeLinks;
		viewMode = "review";

		const nextPreviews = await rebuildPreviewsSequenced();
		if (isDestroyed || nextPreviews === null) return;
		if (nextPreviews.length === 0) {
			new Notice($tStore("vaultHealth.brokenLinkNoMatchNotice"));
		}
	}

	/** 검토 화면에서 목록 화면으로 복귀합니다 (기존 체크·대상 선택 상태는 유지). */
	function handleBackToList(): void {
		if (isAnyBusy) return;
		previewSeq++;
		viewMode = "list";
		previews = [];
		isBuildingPreviews = false;
	}

	function handleTargetChange(targetLink: string, nextPath: string): void {
		selectedTargetByLink = { ...selectedTargetByLink, [targetLink]: nextPath };
		if (singlePreviewLink === targetLink) {
			singlePreviewLink = null;
			singlePreviews = [];
		}
		if (viewMode === "review" && checkedLinks.has(targetLink)) {
			void rebuildPreviewsSequenced();
		}
	}

	async function handleApplyFixes(): Promise<void> {
		if (!$isProHealth || isAnyBusy) return;
		const nextPreviews = previews.length > 0 ? previews : await buildPreviewsForReview();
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
			viewMode = "list";
			checkedLinks = new Set();
			reviewTargetLinks = [];
			onRescan?.({ waitForMetadata: true });
		} catch (err) {
			if (err instanceof HealthPreviewStaleError) {
				new Notice(err.message);
				const refreshed = await buildPreviewsForReview();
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
		const replacementPath = getSelectedTarget(issue);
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

	/** 선택된 후보로 단일 깨진 링크 1건을 수정합니다 (무료 허용 + 히스토리 롤백 지원). */
	async function handleApplySingleFix(issue: BrokenLinkIssue): Promise<void> {
		if (isAnyBusy) return;
		const replacementPath = getSelectedTarget(issue);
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
	{:else if viewMode === "review"}
		<BrokenLinksFixWorkspace
			{reviewItems}
			{previews}
			selectedLinkCount={reviewCheckedCount}
			{isAnyBusy}
			{isBuildingPreviews}
			onBack={handleBackToList}
			onToggleCheck={handleToggleCheck}
			onTargetChange={handleTargetChange}
			onOpenNote={openNote}
			onApplyFixes={() => void handleApplyFixes()}
		/>
	{:else}
		<div class="lumina-health-toolbar">
			<div class="lumina-health-toolbar__left">
				<span class="lumina-health-toolbar__count">
					{$tStore("vaultHealth.issuesCount", { count: issues.length })}
				</span>
				<select
					class="dropdown lumina-health-select lumina-health-sort-select"
					aria-label={$tStore("vaultHealth.brokenLinkSortLabel")}
					value={sortBy}
					onchange={(e) => {
						sortBy = (e.currentTarget as HTMLSelectElement).value as BrokenLinkSortKey;
						visibleCount = PAGE_SIZE;
					}}
				>
					<option value="refs-desc">{$tStore("vaultHealth.brokenLinkSortRefsDesc")}</option>
					<option value="no-candidates-first">
						{$tStore("vaultHealth.brokenLinkSortNoCandidatesFirst")}
					</option>
					<option value="score-desc">{$tStore("vaultHealth.brokenLinkSortScoreDesc")}</option>
					<option value="name-asc">{$tStore("vaultHealth.brokenLinkSortNameAsc")}</option>
				</select>
			</div>
			{#if unsearchedMissingIssues.length > 0 || hasRagSearchRun || isMatching}
				<div class="lumina-health-toolbar__actions">
					{#if isMatching}
						<button
							type="button"
							class="lumina-health-btn lumina-health-pro-btn lumina-health-rag-btn"
							disabled={true}
						>
							<span class="lumina-health-btn-icon" use:icon={"sparkles"}></span>
							<span>
								{matchProgress
									? $tStore("vaultHealth.brokenLinkRagMatchingProgress", {
											current: matchProgress.completed,
											total: matchProgress.total,
										})
									: $tStore("vaultHealth.brokenLinkRagMatching")}
							</span>
						</button>
						<button
							type="button"
							class="lumina-health-btn"
							onclick={handleCancelRagMatch}
						>
							{$tStore("common.cancel")}
						</button>
					{:else}
						{#if hasRagSearchRun}
							<span class="lumina-health-rag-status">
								{ragAddedCount > 0
									? $tStore("vaultHealth.brokenLinkRagAddedStatus", {
											count: ragAddedCount,
										})
									: $tStore("vaultHealth.brokenLinkRagNoneFoundStatus")}
							</span>
							<button
								type="button"
								class="lumina-health-btn lumina-health-rag-reset-btn"
								disabled={isAnyBusy}
								onclick={handleResetRagCandidates}
							>
								<span class="lumina-health-btn-icon" use:icon={"rotate-ccw"}></span>
								<span>{$tStore("vaultHealth.brokenLinkRagResetBtn")}</span>
							</button>
						{/if}
						{#if unsearchedMissingIssues.length > 0}
							<button
								type="button"
								class="lumina-health-btn lumina-health-pro-btn lumina-health-rag-btn"
								title={$tStore("vaultHealth.proBrokenLinkTooltip")}
								disabled={isAnyBusy}
								onclick={() => void handleRagMatchMissing()}
							>
								<span class="lumina-health-btn-icon" use:icon={"sparkles"}></span>
								<span>
									{$tStore("vaultHealth.proBrokenLinkBtn", {
										count: unsearchedMissingIssues.length,
									})}
								</span>
								{#if !$isProHealth}
									<span>🔒</span>
								{/if}
							</button>
						{/if}
					{/if}
				</div>
			{/if}
		</div>

		{#if fixableIssues.length > 0}
			<div class="lumina-health-subbar">
				<div class="lumina-health-subbar__group">
					<label class="lumina-health-select-all">
						<input
							type="checkbox"
							checked={allFixableChecked}
							indeterminate={someFixableChecked}
							disabled={isAnyBusy}
							onchange={(e) => {
								if (!$isProHealth) {
									e.currentTarget.checked = false;
								}
								handleToggleSelectAll();
							}}
						/>
						<span>
							{$tStore("vaultHealth.brokenLinkSelectAllLabel", {
								selected: checkedCount,
								total: fixableIssues.length,
							})}
						</span>
					</label>
					<button
						type="button"
						class="lumina-health-btn lumina-health-quick-select-btn"
						class:is-active={allHighConfidenceChecked && $isProHealth}
						aria-pressed={allHighConfidenceChecked && $isProHealth}
						title={!$isProHealth ? $tStore("vaultHealth.proLockedReason") : undefined}
						disabled={isAnyBusy || highConfidenceIssues.length === 0}
						onclick={handleToggleHighConfidence}
					>
						<span>
							{$tStore(
								allHighConfidenceChecked && $isProHealth
									? "vaultHealth.brokenLinkDeselectHighConfidenceBtn"
									: "vaultHealth.brokenLinkSelectHighConfidenceBtn",
								{
									count: highConfidenceIssues.length,
								},
							)}
						</span>
						{#if !$isProHealth}
							<span aria-hidden="true">🔒</span>
						{/if}
					</button>
				</div>
				<button
					type="button"
					class="mod-cta lumina-health-pro-btn lumina-health-review-btn"
					disabled={isAnyBusy || ($isProHealth && checkedCount === 0)}
					onclick={() => void handleEnterReview()}
				>
					<span class="lumina-health-btn-icon" use:icon={"list-checks"}></span>
					<span>
						{checkedCount > 0
							? $tStore("vaultHealth.brokenLinkOpenFixCountBtn", {
									count: checkedCount,
								})
							: $tStore("vaultHealth.brokenLinkOpenFixBtn")}
					</span>
					{#if !$isProHealth}
						<span>🔒</span>
					{/if}
				</button>
			</div>
		{/if}

		<div class="lumina-health-list">
			{#each visibleIssues as issue (issue.targetLink)}
				<BrokenLinkIssueCard
					{issue}
					candidates={getMergedCandidates(issue)}
					isProHealth={$isProHealth}
					{isAnyBusy}
					isChecked={checkedLinks.has(issue.targetLink)}
					selectedTarget={getSelectedTarget(issue)}
					isSinglePreviewOpen={singlePreviewLink === issue.targetLink}
					{singlePreviews}
					isApplyingSingle={applyingSingleLink === issue.targetLink}
					onOpenNote={openNote}
					onToggleCheck={() => handleToggleCheck(issue.targetLink)}
					onTargetChange={(nextPath) => handleTargetChange(issue.targetLink, nextPath)}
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

	.lumina-health-toolbar__left {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 10px;
	}

	.lumina-health-toolbar__count {
		font-size: 12.5px;
		color: var(--text-muted);
		font-weight: 600;
	}

	.lumina-health-sort-select {
		width: auto;
		max-width: 220px;
	}

	.lumina-health-toolbar__actions {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 8px;
	}

	.lumina-health-rag-status {
		display: inline-flex;
		align-items: center;
		padding: 3px 8px;
		border-radius: 999px;
		font-size: 11.5px;
		font-weight: 600;
		background: color-mix(in srgb, var(--interactive-accent) 14%, transparent);
		color: var(--interactive-accent);
	}

	.lumina-health-subbar {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		justify-content: space-between;
		gap: 8px 14px;
		max-width: 960px;
		width: 100%;
		margin: 0 auto;
		padding: 8px 12px;
		border-radius: 8px;
		border: 1px solid var(--background-modifier-border);
		background: var(--background-secondary);
	}

	.lumina-health-subbar__group {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 10px;
	}

	.lumina-health-select-all {
		display: inline-flex;
		align-items: center;
		gap: 6px;
		font-size: 12px;
		color: var(--text-normal);
		cursor: pointer;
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

	.lumina-health-pane :global(.lumina-health-btn.is-active) {
		border-color: var(--interactive-accent);
		color: var(--text-normal);
		background: color-mix(in srgb, var(--interactive-accent) 12%, transparent);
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

	.lumina-health-pane :global(.lumina-health-btn:disabled),
	.lumina-health-pane :global(.lumina-health-pro-btn:disabled) {
		opacity: 0.55;
		cursor: not-allowed;
	}

	/* Obsidian 네이티브 select.dropdown의 쉐브론 아이콘(background-image)을 유지하면서 드롭다운 외형을 명확히 표시 */
	.lumina-health-pane :global(select.lumina-health-select) {
		box-sizing: border-box;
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

	.lumina-health-pane :global(select.lumina-health-select:hover:not(:disabled)) {
		border-color: var(--background-modifier-border-hover);
		background-color: var(--background-primary-alt);
	}

	.lumina-health-pane :global(select.lumina-health-select:focus-visible) {
		outline: none;
		border-color: var(--interactive-accent);
		box-shadow: 0 0 0 2px color-mix(in srgb, var(--interactive-accent) 20%, transparent);
	}

	.lumina-health-pane :global(select.lumina-health-select:disabled) {
		opacity: 0.55;
		cursor: not-allowed;
	}

	:global(body.is-mobile) .lumina-health-pane :global(select.lumina-health-select) {
		height: auto;
		min-height: 34px;
		font-size: 14px;
	}

	.lumina-health-pane :global(.lumina-health-broken-target) {
		font-size: 13px;
		font-weight: 600;
		color: var(--text-error);
		background: color-mix(in srgb, var(--color-red) 10%, transparent);
		padding: 2px 6px;
		border-radius: 4px;
	}

	.lumina-health-pane :global(.lumina-health-diff-stack) {
		display: flex;
		flex-direction: column;
		gap: 8px;
	}

	.lumina-health-pane :global(.lumina-health-diff-file__path) {
		font-size: 12px;
		color: var(--text-normal);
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
