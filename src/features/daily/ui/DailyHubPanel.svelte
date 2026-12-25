<script lang="ts">
	import { Component, MarkdownRenderer, Platform, TFile, normalizePath } from "obsidian";
	import type LuminaPlugin from "../../../main";
	import { dailyStore, patchDailyState, setDailyActiveTab } from "../../../core/store/dailyStore";
	import {
		FREE_MAX_DAILY_RANGE_DAYS,
		PRO_MAX_DAILY_RANGE_DAYS,
		hasProFeature,
	} from "../../../core/store/entitlementStore";
	import { settingsStore } from "../../../core/store/settingsStore";
	import {
		calculateInclusiveDateRangeDays,
		findDailyNoteFileForExactPath,
		getDailyNotePath,
		getTodayIsoDate,
		listDailyNotesInRange,
		resolvePeriodicNoteConfig,
		shiftIsoDate,
		type DailyNoteEntry,
	} from "../../../core/vault/dailyNoteService";
	import { tStore } from "../../../shared/locales/index";
	import BatchFolderSelect from "../../../shared/ui/BatchFolderSelect.svelte";
	import { iconAction } from "../../../shared/utils/domUtils";
	import { sanitizeFilePath, sanitizeFilename } from "../../../shared/utils/fileUtils";
	import { listVaultFolders } from "../../../shared/utils/vaultQueryUtils";
	import type {
		DailyBriefingMode,
		DailyRollupPeriod,
		DailyTemplateKind,
	} from "../../../shared/types/daily.types";
	import { requestProUpgrade } from "../../../shared/utils/proUpgradeModal";
	import { VaultMarkdownSuggestModal } from "../../../shared/utils/vaultMarkdownSuggestModal";
	import type { DailyNoteManager } from "../dailyNoteManager";
	import {
		resolveDailyNotePreferences,
		updateDailyNotePreferences,
	} from "../dailyPreferences";
	import {
		getDailyTemplatePrefKey,
		validateDailyTemplatePath,
	} from "../dailyTemplates";
	import DailyTemplateBar from "./DailyTemplateBar.svelte";

	let {
		plugin,
		manager,
	}: {
		plugin: LuminaPlugin;
		manager: DailyNoteManager;
	} = $props();

	const isPro = hasProFeature("daily-note");
	const isMobile = Platform.isMobile;
	const todayIso = getTodayIsoDate();

	// ── 브리핑 / 랩업 미리보기 DOM 참조 및 오늘 데일리노트 대상 ──
	let briefingPreviewContainerEl = $state<HTMLDivElement | null>(null);
	let briefingResultSectionEl = $state<HTMLDivElement | null>(null);
	let todayDailyNotePath = $state("");
	let todayDailyNoteExists = $state(false);

	// ── 주간·월간 회고 UI 로컬 상태 ──
	let matchingNotes = $state<DailyNoteEntry[] | null>(null);
	let isNotesListExpanded = $state(false);
	let isCountingNotes = $state(false);
	let previewViewMode = $state<"rendered" | "edit">("rendered");
	let previewContainerEl = $state<HTMLDivElement | null>(null);
	let previewSectionEl = $state<HTMLDivElement | null>(null);
	let resolvedOutputFolder = $state("");
	let confirmingRegenerate = $state(false);
	let vaultRevision = $state(0);

	const activeTab = $derived($dailyStore.activeTab);
	const isBriefingRunning = $derived($dailyStore.isBriefingRunning);
	const activeBriefingMode = $derived($dailyStore.activeBriefingMode);
	const briefingError = $derived($dailyStore.briefingError);
	const lastBriefingResult = $derived($dailyStore.lastBriefingResult);

	const rollupPeriod = $derived($dailyStore.rollupPeriod);
	const startDate = $derived($dailyStore.startDate);
	const endDate = $derived($dailyStore.endDate);
	const isRollupRunning = $derived($dailyStore.isRollupRunning);
	const rollupProgress = $derived($dailyStore.rollupProgress);
	const rollupError = $derived($dailyStore.rollupError);
	const rollupMarkdown = $derived($dailyStore.rollupMarkdown);
	const rollupTitle = $derived($dailyStore.rollupTitle);
	const rollupUsedMapReduce = $derived($dailyStore.rollupUsedMapReduce);
	const savedRollupPath = $derived($dailyStore.savedRollupPath);
	const savedRollupSnapshot = $derived($dailyStore.savedRollupSnapshot);
	const rollupFolderOverride = $derived($dailyStore.rollupFolderOverride);
	const memoryCandidates = $derived($dailyStore.memoryCandidates);
	const selectedCandidateIds = $derived(new Set($dailyStore.selectedCandidateIds));
	const isSavingMemory = $derived($dailyStore.isSavingMemory);

	const vaultFolders = $derived.by(() => {
		void vaultRevision;
		return listVaultFolders(plugin.app);
	});

	const liveSettings = $derived($settingsStore ?? plugin.settings);
	const dailyPrefs = $derived(resolveDailyNotePreferences(liveSettings));

	const morningTemplateValidation = $derived.by(() => {
		void vaultRevision;
		if (!$isPro) {
			return { status: "empty" as const, normalizedPath: "" as const };
		}
		return validateDailyTemplatePath(plugin.app, dailyPrefs.customBriefingTemplatePath);
	});

	const eveningTemplateValidation = $derived.by(() => {
		void vaultRevision;
		if (!$isPro) {
			return { status: "empty" as const, normalizedPath: "" as const };
		}
		return validateDailyTemplatePath(plugin.app, dailyPrefs.customWrapupTemplatePath);
	});

	const rollupTemplateValidation = $derived.by(() => {
		void vaultRevision;
		if (!$isPro) {
			return { status: "empty" as const, normalizedPath: "" as const };
		}
		return validateDailyTemplatePath(plugin.app, dailyPrefs.customRollupTemplatePath);
	});

	const effectiveOutputFolder = $derived(
		rollupFolderOverride !== null ? rollupFolderOverride : resolvedOutputFolder,
	);

	// 미저장 또는 저장 후 제목·본문이 수정된 초안이 있는지 여부
	const hasUnsavedRollupDraft = $derived(
		rollupMarkdown.trim().length > 0 &&
			(!savedRollupPath ||
				savedRollupSnapshot === null ||
				savedRollupSnapshot.markdown !== rollupMarkdown ||
				savedRollupSnapshot.title !== rollupTitle),
	);

	const matchingNotesCount = $derived(matchingNotes === null ? null : matchingNotes.length);

	const rollupStatusText = $derived.by(() => {
		if (!rollupProgress) {
			return $tStore("dailyNote.rollup.generating");
		}
		if (rollupProgress.stage === "chunk") {
			return $tStore("dailyNote.rollup.progressChunk", {
				current: rollupProgress.current,
				total: rollupProgress.total,
			});
		}
		if (rollupProgress.stage === "reduce") {
			return $tStore("dailyNote.rollup.progressReduce");
		}
		return $tStore("dailyNote.rollup.progressMemory");
	});

	const rangeDays = $derived.by(() => {
		try {
			return calculateInclusiveDateRangeDays(startDate, endDate);
		} catch {
			return 0;
		}
	});

	// 저장 시 생성될 예상 볼트 경로 (saveRollupNoteToVault 규칙과 동일)
	const previewSavePath = $derived.by(() => {
		const safeFolder = effectiveOutputFolder ? sanitizeFilePath(effectiveOutputFolder, false) : "";
		const rawTitle = (rollupTitle || `Review ${startDate} ~ ${endDate}`).trim();
		const baseName = sanitizeFilename(rawTitle) || "Periodic Review";
		return safeFolder
			? normalizePath(`${safeFolder}/${baseName}.md`)
			: normalizePath(`${baseName}.md`);
	});

	let noteCountRequestSeq = 0;
	async function refreshNoteCount(): Promise<void> {
		const reqId = ++noteCountRequestSeq;
		if (!startDate || !endDate || rangeDays <= 0) {
			matchingNotes = [];
			isNotesListExpanded = false;
			return;
		}
		const maxAllowed = $isPro ? PRO_MAX_DAILY_RANGE_DAYS : FREE_MAX_DAILY_RANGE_DAYS;
		if (rangeDays > maxAllowed) {
			matchingNotes = null;
			isNotesListExpanded = false;
			return;
		}
		isCountingNotes = true;
		try {
			const entries = await listDailyNotesInRange(plugin.app, startDate, endDate, {
				maxDays: maxAllowed,
			});
			if (reqId !== noteCountRequestSeq) return;
			matchingNotes = entries;
			if (entries.length === 0) {
				isNotesListExpanded = false;
			}
		} catch {
			if (reqId !== noteCountRequestSeq) return;
			matchingNotes = [];
			isNotesListExpanded = false;
		} finally {
			if (reqId === noteCountRequestSeq) {
				isCountingNotes = false;
			}
		}
	}

	let targetNoteRequestSeq = 0;
	async function refreshTodayDailyNoteTarget(): Promise<void> {
		const reqId = ++targetNoteRequestSeq;
		try {
			const path = await getDailyNotePath(plugin.app, todayIso);
			if (reqId !== targetNoteRequestSeq) return;
			const { file } = findDailyNoteFileForExactPath(plugin.app, path, {
				matchMode: "unique",
			});
			todayDailyNotePath = file ? file.path : path;
			todayDailyNoteExists = file instanceof TFile;
		} catch {
			if (reqId !== targetNoteRequestSeq) return;
			const fallbackPath = `${todayIso}.md`;
			todayDailyNotePath = fallbackPath;
			todayDailyNoteExists = plugin.app.vault.getAbstractFileByPath(fallbackPath) instanceof TFile;
		}
	}

	let outputFolderRequestSeq = 0;
	async function refreshOutputFolder(period: DailyRollupPeriod): Promise<void> {
		const reqId = ++outputFolderRequestSeq;
		const prefs = resolveDailyNotePreferences(plugin.settings);
		let folder = prefs.rollupOutputFolder;
		if (!folder && (period === "weekly" || period === "monthly")) {
			try {
				const periodicCfg = await resolvePeriodicNoteConfig(plugin.app, period);
				folder = periodicCfg.folder;
			} catch {
				folder = "";
			}
		}
		if (reqId === outputFolderRequestSeq) {
			resolvedOutputFolder = folder;
		}
	}

	$effect(() => {
		// 브리핑 탭 활성 또는 삽입 결과 변경 시 오늘 데일리노트 경로·존재 여부 갱신
		const tab = activeTab;
		void lastBriefingResult;
		if (tab === "briefing") {
			void refreshTodayDailyNoteTarget();
		}
	});

	$effect(() => {
		// startDate, endDate, isPro 변경 시 발견된 데일리노트 목록 갱신
		void startDate;
		void endDate;
		void $isPro;
		void refreshNoteCount();
	});

	$effect(() => {
		// 볼트 폴더 생성·삭제·이름변경 시 드롭다운 목록 갱신
		const vault = plugin.app.vault;
		if (typeof vault?.on !== "function") return;
		const bump = () => {
			vaultRevision += 1;
		};
		const refs = [
			vault.on("create", bump),
			vault.on("delete", bump),
			vault.on("rename", bump),
		].filter((ref): ref is NonNullable<typeof ref> => Boolean(ref));
		return () => {
			for (const ref of refs) {
				vault.offref?.(ref);
			}
		};
	});

	$effect(() => {
		// 재생성 확인 바 자동 해제 (탭 전환·초안 저장·실행 시작·6초 타임아웃)
		if (!confirmingRegenerate) return;
		if (!hasUnsavedRollupDraft || isRollupRunning || activeTab !== "rollup") {
			confirmingRegenerate = false;
			return;
		}
		const timer = window.setTimeout(() => {
			confirmingRegenerate = false;
		}, 6000);
		return () => {
			window.clearTimeout(timer);
		};
	});

	$effect(() => {
		// 회고 기간 변경 시 저장 예정 폴더 갱신
		const period = rollupPeriod;
		void refreshOutputFolder(period);
	});

	/** 접힘 콜아웃(`> [!tip]-`)을 미리보기에서는 펼침 상태로 렌더링하도록 변환합니다. */
	function expandCalloutForPreview(markdown: string): string {
		return markdown.replace(/^(>\s*\[![^\]]+\])-/m, "$1+");
	}

	$effect(() => {
		// 브리핑/랩업 삽입 결과 미리보기 렌더링 (되돌리기 완료 시 생략)
		const el = briefingPreviewContainerEl;
		const res = lastBriefingResult;
		if (!el || !res || res.undone || !res.markdown) return;
		let cancelled = false;
		const comp = new Component();
		comp.load();
		const tempContainer = document.createElement("div");
		void Promise.resolve(
			MarkdownRenderer.render(
				plugin.app,
				expandCalloutForPreview(res.markdown),
				tempContainer,
				res.path,
				comp,
			),
		)
			.then(() => {
				if (cancelled) return;
				el.replaceChildren();
				while (tempContainer.firstChild) {
					el.appendChild(tempContainer.firstChild);
				}
			})
			.catch(() => {
				// 비동기 렌더링 중 취소되거나 실패한 경우 기존 미리보기 상태 유지
			});
		return () => {
			cancelled = true;
			comp.unload();
		};
	});

	$effect(() => {
		// 미리보기 모드 활성 시 Obsidian MarkdownRenderer로 회고 본문 렌더링
		if (previewViewMode !== "rendered") return;
		const el = previewContainerEl;
		const body = rollupMarkdown;
		if (!el || !body) return;
		let cancelled = false;
		const comp = new Component();
		comp.load();
		const tempContainer = document.createElement("div");
		void Promise.resolve(
			MarkdownRenderer.render(plugin.app, body, tempContainer, effectiveOutputFolder || "", comp),
		)
			.then(() => {
				if (cancelled) return;
				el.replaceChildren();
				while (tempContainer.firstChild) {
					el.appendChild(tempContainer.firstChild);
				}
			})
			.catch(() => {
				// 비동기 렌더링 중 취소되거나 실패한 경우 기존 미리보기 상태 유지
			});
		return () => {
			cancelled = true;
			comp.unload();
		};
	});

	function selectPeriodPreset(next: DailyRollupPeriod): void {
		if (!$isPro && next !== "weekly") {
			requestProUpgrade(plugin.app, {
				focusFeature: "daily-note",
				reasonMessage: $tStore("dailyNote.rollup.proRangeNotice"),
			});
			return;
		}
		confirmingRegenerate = false;
		if (next === "weekly") {
			patchDailyState({
				rollupPeriod: next,
				rollupError: null,
				endDate: todayIso,
				startDate: shiftIsoDate(todayIso, -6),
			});
		} else if (next === "monthly") {
			patchDailyState({
				rollupPeriod: next,
				rollupError: null,
				endDate: todayIso,
				startDate: shiftIsoDate(todayIso, -29),
			});
		} else {
			patchDailyState({
				rollupPeriod: next,
				rollupError: null,
			});
		}
	}

	async function openNoteByPath(path: string): Promise<void> {
		const abs = plugin.app.vault.getAbstractFileByPath(path);
		if (abs instanceof TFile) {
			// 현재 데일리노트 AI 탭을 덮어쓰지 않고 새 탭으로 노트를 엽니다.
			await plugin.app.workspace.getLeaf("tab")?.openFile?.(abs);
		}
	}

	function handlePickTemplate(kind: DailyTemplateKind): void {
		if (!$isPro) {
			requestProUpgrade(plugin.app, {
				focusFeature: "daily-note",
				reasonMessage: $tStore("dailyNote.settings.proTemplateLocked"),
			});
			return;
		}
		const prefKey = getDailyTemplatePrefKey(kind);
		new VaultMarkdownSuggestModal(
			plugin.app,
			$tStore("dailyNote.templates.pickPlaceholder"),
			(file) => {
				void updateDailyNotePreferences(plugin, { [prefKey]: file.path });
			},
		).open();
	}

	function handleResetTemplate(kind: DailyTemplateKind): void {
		const prefKey = getDailyTemplatePrefKey(kind);
		void updateDailyNotePreferences(plugin, { [prefKey]: "" });
	}

	async function runBriefing(mode: DailyBriefingMode): Promise<void> {
		await manager.runBriefingInHub(mode);
		if ($dailyStore.lastBriefingResult) {
			window.requestAnimationFrame(() => {
				briefingResultSectionEl?.scrollIntoView?.({ behavior: "smooth", block: "nearest" });
			});
		}
	}

	function cancelBriefing(): void {
		manager.cancelBriefingInHub();
	}

	async function handleUndoBriefing(): Promise<void> {
		await manager.undoLastBriefing();
	}

	async function handleGenerateRollup(force = false): Promise<void> {
		if (isRollupRunning) return;
		if (!$isPro && (rollupPeriod !== "weekly" || rangeDays > FREE_MAX_DAILY_RANGE_DAYS)) {
			requestProUpgrade(plugin.app, {
				focusFeature: "daily-note",
				reasonMessage: $tStore("dailyNote.rollup.proRangeNotice"),
			});
			return;
		}
		if (!force && hasUnsavedRollupDraft) {
			confirmingRegenerate = true;
			return;
		}
		confirmingRegenerate = false;
		const prevMarkdown = rollupMarkdown;
		await manager.runRollupInHub();
		if ($dailyStore.rollupMarkdown && $dailyStore.rollupMarkdown !== prevMarkdown) {
			previewViewMode = "rendered";
			window.requestAnimationFrame(() => {
				previewSectionEl?.scrollIntoView?.({ behavior: "smooth", block: "start" });
			});
		}
	}

	function cancelRollup(): void {
		manager.cancelRollupInHub();
	}

	async function handleSaveRollup(): Promise<void> {
		await manager.saveRollupNote();
	}

	function toggleCandidate(id: string): void {
		const next = new Set(selectedCandidateIds);
		if (next.has(id)) {
			next.delete(id);
		} else {
			next.add(id);
		}
		patchDailyState({ selectedCandidateIds: Array.from(next) });
	}

	async function handleSaveMemoryCandidates(): Promise<void> {
		await manager.saveRollupMemoryCandidates();
	}
</script>

<div class="lumina-daily-hub" class:is-mobile={isMobile}>
	<div class="lumina-daily-hub__header">
		<div class="lumina-daily-hub__title-row">
			<span
				class="lumina-daily-hub__title-icon"
				use:iconAction={"lumina-daily-note"}
				aria-hidden="true"
			></span>
			<h2 class="lumina-daily-hub__title">{$tStore("dailyNote.hub.title")}</h2>
		</div>
		<p class="lumina-daily-hub__subtitle">{$tStore("dailyNote.hub.subtitle")}</p>
	</div>

	<div class="lumina-daily-hub__tabs" role="tablist">
		<button
			type="button"
			role="tab"
			aria-selected={activeTab === "briefing"}
			class="lumina-daily-hub__tab"
			class:is-active={activeTab === "briefing"}
			onclick={() => setDailyActiveTab("briefing")}
		>
			<span class="lumina-daily-hub__tab-icon" use:iconAction={"sunrise"}></span>
			<span>{$tStore("dailyNote.hub.tabBriefing")}</span>
		</button>
		<button
			type="button"
			role="tab"
			aria-selected={activeTab === "rollup"}
			class="lumina-daily-hub__tab"
			class:is-active={activeTab === "rollup"}
			onclick={() => setDailyActiveTab("rollup")}
		>
			<span class="lumina-daily-hub__tab-icon" use:iconAction={"calendar-range"}></span>
			<span>{$tStore("dailyNote.hub.tabRollup")}</span>
		</button>
	</div>

	{#if activeTab === "briefing"}
		{#if todayDailyNotePath}
			<div class="lumina-daily-target-bar">
				<span
					class="lumina-daily-target-bar__icon"
					use:iconAction={"file-text"}
					aria-hidden="true"
				></span>
				<span class="lumina-daily-target-bar__label">
					{$tStore("dailyNote.briefing.targetNoteLabel")}
				</span>
				<code class="lumina-daily-target-bar__path">{todayDailyNotePath}</code>
				{#if !todayDailyNoteExists}
					<span class="lumina-daily-target-bar__hint">
						({$tStore("dailyNote.briefing.targetNoteAutoCreate")})
					</span>
				{/if}
			</div>
		{/if}

		<div class="lumina-daily-hub__cards">
			<div class="lumina-daily-card">
				<div class="lumina-daily-card__top">
					<span class="lumina-daily-card__icon" use:iconAction={"sunrise"}></span>
					<span class="lumina-daily-card__title">
						{$tStore("dailyNote.briefing.morningTitle")}
					</span>
				</div>
				<p class="lumina-daily-card__desc">{$tStore("dailyNote.briefing.morningDesc")}</p>
				<DailyTemplateBar
					kind="morning"
					validation={morningTemplateValidation}
					isPro={$isPro}
					disabled={isBriefingRunning}
					onPick={() => handlePickTemplate("morning")}
					onReset={() => handleResetTemplate("morning")}
					onOpen={(path) => void openNoteByPath(path)}
				/>
				<button
					type="button"
					class="mod-cta lumina-daily-card__btn"
					disabled={isBriefingRunning}
					onclick={() => void runBriefing("morning")}
				>
					{isBriefingRunning && activeBriefingMode === "morning"
						? $tStore("dailyNote.briefing.generating")
						: $tStore("dailyNote.briefing.morningBtn")}
				</button>
			</div>

			<div class="lumina-daily-card">
				<div class="lumina-daily-card__top">
					<span class="lumina-daily-card__icon" use:iconAction={"moon"}></span>
					<span class="lumina-daily-card__title">
						{$tStore("dailyNote.briefing.eveningTitle")}
					</span>
				</div>
				<p class="lumina-daily-card__desc">{$tStore("dailyNote.briefing.eveningDesc")}</p>
				<DailyTemplateBar
					kind="evening"
					validation={eveningTemplateValidation}
					isPro={$isPro}
					disabled={isBriefingRunning}
					onPick={() => handlePickTemplate("evening")}
					onReset={() => handleResetTemplate("evening")}
					onOpen={(path) => void openNoteByPath(path)}
				/>
				<button
					type="button"
					class="mod-cta lumina-daily-card__btn"
					disabled={isBriefingRunning}
					onclick={() => void runBriefing("evening")}
				>
					{isBriefingRunning && activeBriefingMode === "evening"
						? $tStore("dailyNote.briefing.generatingWrapup")
						: $tStore("dailyNote.briefing.eveningBtn")}
				</button>
			</div>
		</div>

		{#if isBriefingRunning}
			<div class="lumina-daily-status">
				<span>
					{$tStore(
						activeBriefingMode === "evening"
							? "dailyNote.briefing.generatingWrapup"
							: "dailyNote.briefing.generating",
					)}
				</span>
				<button type="button" onclick={cancelBriefing}>{$tStore("common.cancel")}</button>
			</div>
		{/if}

		{#if briefingError}
			<div class="lumina-daily-error">{briefingError}</div>
		{/if}

		{#if lastBriefingResult}
			{@const result = lastBriefingResult}
			<div class="lumina-daily-briefing-result" bind:this={briefingResultSectionEl}>
				<div class="lumina-daily-result-bar">
					<span class="lumina-daily-result-bar__msg">
						{result.undone
							? $tStore(
									result.mode === "evening"
										? "dailyNote.briefing.undoneWrapupNotice"
										: "dailyNote.briefing.undoneNotice",
								)
							: $tStore("dailyNote.briefing.appliedNotice", { path: result.path })}
					</span>
					<div class="lumina-daily-result-bar__actions">
						<button
							type="button"
							onclick={() => void openNoteByPath(result.path)}
						>
							{$tStore("common.openNote")}
						</button>
						{#if !result.undone}
							<button type="button" onclick={() => void handleUndoBriefing()}>
								{$tStore("common.undo")}
							</button>
						{/if}
					</div>
				</div>

				{#if !result.undone && result.markdown}
					<div class="lumina-daily-field">
						<span class="lumina-daily-field__label">
							{$tStore("common.preview")}
						</span>
						<div
							class="lumina-daily-rendered-preview lumina-daily-briefing-preview markdown-rendered"
							bind:this={briefingPreviewContainerEl}
						></div>
					</div>
				{/if}
			</div>
		{/if}
	{:else}
		<div class="lumina-daily-rollup">
			<div class="lumina-daily-presets">
				<button
					type="button"
					class="lumina-daily-preset"
					class:is-active={rollupPeriod === "weekly"}
					onclick={() => selectPeriodPreset("weekly")}
				>
					{$tStore("dailyNote.rollup.presetWeekly")}
				</button>
				<button
					type="button"
					class="lumina-daily-preset"
					class:is-active={rollupPeriod === "monthly"}
					onclick={() => selectPeriodPreset("monthly")}
				>
					{$tStore("dailyNote.rollup.presetMonthly")}{!$isPro ? " 🔒 PRO" : ""}
				</button>
				<button
					type="button"
					class="lumina-daily-preset"
					class:is-active={rollupPeriod === "custom"}
					onclick={() => selectPeriodPreset("custom")}
				>
					{$tStore("dailyNote.rollup.presetCustom")}{!$isPro ? " 🔒 PRO" : ""}
				</button>
			</div>

			{#if rollupPeriod === "custom" && $isPro}
				<div class="lumina-daily-dates">
					<label>
						<span>{$tStore("dailyNote.rollup.startDate")}</span>
						<input
							type="date"
							value={startDate}
							oninput={(e) => patchDailyState({ startDate: (e.currentTarget as HTMLInputElement).value })}
						/>
					</label>
					<label>
						<span>{$tStore("dailyNote.rollup.endDate")}</span>
						<input
							type="date"
							value={endDate}
							oninput={(e) => patchDailyState({ endDate: (e.currentTarget as HTMLInputElement).value })}
						/>
					</label>
				</div>
			{/if}

			<div class="lumina-daily-summary-card">
				<div class="lumina-daily-summary-row">
					<div class="lumina-daily-summary-range">
						<span class="lumina-daily-summary-icon" use:iconAction={"calendar"}></span>
						<span class="lumina-daily-summary-dates">{startDate} → {endDate}</span>
						{#if rangeDays > 0}
							<span class="lumina-daily-days-chip">{rangeDays}d</span>
						{/if}
					</div>
					{#if !isCountingNotes && matchingNotes && matchingNotes.length > 0}
						<button
							type="button"
							class="lumina-daily-summary-count is-expandable"
							aria-expanded={isNotesListExpanded}
							onclick={() => {
								isNotesListExpanded = !isNotesListExpanded;
							}}
						>
							<span class="lumina-daily-summary-icon" use:iconAction={"file-text"}></span>
							<span>
								{$tStore("dailyNote.rollup.foundNotes", { count: matchingNotes.length })}
							</span>
							<span
								class="lumina-daily-summary-chevron"
								class:is-open={isNotesListExpanded}
								use:iconAction={"chevron-down"}
							></span>
						</button>
					{:else}
						<div
							class="lumina-daily-summary-count"
							class:is-empty={!isCountingNotes && matchingNotesCount === 0}
						>
							<span class="lumina-daily-summary-icon" use:iconAction={"file-text"}></span>
							{#if isCountingNotes}
								<span>…</span>
							{:else if matchingNotesCount !== null}
								<span>
									{$tStore("dailyNote.rollup.foundNotes", { count: matchingNotesCount })}
								</span>
							{:else}
								<span>—</span>
							{/if}
						</div>
					{/if}
				</div>

				{#if isNotesListExpanded && matchingNotes && matchingNotes.length > 0}
					<div class="lumina-daily-notes-list">
						{#each matchingNotes as entry (entry.path)}
							<span class="lumina-daily-note-chip" title={entry.path}>
								{entry.file.basename}
							</span>
						{/each}
					</div>
				{:else if !isCountingNotes && matchingNotesCount === 0}
					<div class="lumina-daily-empty-hint">
						{$tStore("dailyNote.rollup.emptyNotesHint")}
					</div>
				{/if}
			</div>

			<DailyTemplateBar
				kind="rollup"
				validation={rollupTemplateValidation}
				isPro={$isPro}
				disabled={isRollupRunning}
				onPick={() => handlePickTemplate("rollup")}
				onReset={() => handleResetTemplate("rollup")}
				onOpen={(path) => void openNoteByPath(path)}
			/>

			<div class="lumina-daily-rollup__actions is-primary-row">
				{#if isRollupRunning}
					<button
						type="button"
						class="lumina-daily-cancel-btn"
						onclick={cancelRollup}
					>
						{$tStore("common.cancel")}
					</button>
				{/if}
				<button
					type="button"
					class="mod-cta lumina-daily-generate-btn"
					disabled={isRollupRunning || matchingNotesCount === 0}
					onclick={() => void handleGenerateRollup()}
				>
					<span class="lumina-daily-btn-icon" use:iconAction={"sparkles"}></span>
					<span>
						{isRollupRunning
							? rollupStatusText
							: $tStore("dailyNote.rollup.generateBtn")}
					</span>
				</button>
			</div>

			{#if confirmingRegenerate}
				<div class="lumina-daily-confirm-bar" role="alert">
					<span class="lumina-daily-confirm-bar__msg">
						{$tStore("dailyNote.rollup.confirmRegeneratePrompt")}
					</span>
					<div class="lumina-daily-confirm-bar__actions">
						<button
							type="button"
							class="mod-warning lumina-daily-confirm-bar__ok"
							disabled={isRollupRunning}
							onclick={() => void handleGenerateRollup(true)}
						>
							{$tStore("dailyNote.rollup.confirmRegenerateBtn")}
						</button>
						<button
							type="button"
							class="lumina-daily-confirm-bar__cancel"
							onclick={() => {
								confirmingRegenerate = false;
							}}
						>
							{$tStore("common.cancel")}
						</button>
					</div>
				</div>
			{/if}

			{#if rollupError}
				<div class="lumina-daily-error">{rollupError}</div>
			{/if}

			{#if rollupMarkdown}
				<div class="lumina-daily-preview" bind:this={previewSectionEl}>
					{#if rollupUsedMapReduce}
						<div class="lumina-daily-hint">{$tStore("dailyNote.rollup.mapReduceBadge")}</div>
					{/if}

					<div class="lumina-daily-field">
						<div class="lumina-daily-save-meta">
							<div class="lumina-daily-field">
								<label class="lumina-daily-field__label" for="lumina-rollup-title">
									{$tStore("dailyNote.rollup.titleLabel")}
								</label>
								<div class="lumina-daily-title-input-wrap">
									<input
										id="lumina-rollup-title"
										type="text"
										class="lumina-daily-title-input"
										value={rollupTitle}
										oninput={(e) => patchDailyState({ rollupTitle: (e.currentTarget as HTMLInputElement).value })}
										placeholder={$tStore("dailyNote.rollup.titlePlaceholder")}
									/>
									<span class="lumina-daily-title-ext">.md</span>
								</div>
							</div>

							<div class="lumina-daily-field">
								<label class="lumina-daily-field__label" for="lumina-rollup-folder">
									{$tStore("dailyNote.rollup.folderLabel")}
								</label>
								<BatchFolderSelect
									id="lumina-rollup-folder"
									folders={vaultFolders}
									value={effectiveOutputFolder}
									placeholder={$tStore("dailyNote.rollup.folderPlaceholder")}
									onChange={(val) => patchDailyState({ rollupFolderOverride: val })}
								/>
							</div>
						</div>
						<div class="lumina-daily-save-path">
							{$tStore("dailyNote.rollup.savePathPreview", { path: previewSavePath })}
						</div>
					</div>

					<div class="lumina-daily-field">
						<div class="lumina-daily-field__header">
							<span class="lumina-daily-field__label">
								{$tStore("dailyNote.rollup.contentLabel")}
							</span>
							<div
								class="lumina-daily-view-toggle"
								role="group"
								aria-label={$tStore("dailyNote.rollup.contentLabel")}
							>
								<button
									type="button"
									class="lumina-daily-view-toggle__btn"
									class:is-active={previewViewMode === "rendered"}
									aria-pressed={previewViewMode === "rendered"}
									onclick={() => {
										previewViewMode = "rendered";
									}}
								>
									<span class="lumina-daily-btn-icon" use:iconAction={"eye"}></span>
									<span>{$tStore("common.preview")}</span>
								</button>
								<button
									type="button"
									class="lumina-daily-view-toggle__btn"
									class:is-active={previewViewMode === "edit"}
									aria-pressed={previewViewMode === "edit"}
									onclick={() => {
										previewViewMode = "edit";
									}}
								>
									<span class="lumina-daily-btn-icon" use:iconAction={"pencil"}></span>
									<span>{$tStore("dailyNote.rollup.editModeBtn")}</span>
								</button>
							</div>
						</div>

						{#if previewViewMode === "rendered"}
							<div
								class="lumina-daily-rendered-preview markdown-rendered"
								bind:this={previewContainerEl}
							></div>
						{:else}
							<textarea
								class="lumina-daily-textarea"
								rows="16"
								aria-label={$tStore("dailyNote.rollup.contentLabel")}
								value={rollupMarkdown}
								oninput={(e) => patchDailyState({ rollupMarkdown: (e.currentTarget as HTMLTextAreaElement).value })}
							></textarea>
						{/if}
					</div>

					<div class="lumina-daily-rollup__actions">
						<button
							type="button"
							class="mod-cta"
							onclick={() => void handleSaveRollup()}
						>
							{$tStore("dailyNote.rollup.saveBtn")}
						</button>
						{#if savedRollupPath}
							<span class="lumina-daily-saved-label">{savedRollupPath}</span>
						{/if}
					</div>
				</div>
			{/if}

			{#if savedRollupPath && memoryCandidates.length > 0}
				<div class="lumina-daily-memory">
					<div class="lumina-daily-memory__title">
						{$tStore("dailyNote.rollup.memoryHeading")}
					</div>
					{#each memoryCandidates as candidate (candidate.id)}
						<label class="lumina-daily-memory__item">
							<input
								type="checkbox"
								checked={selectedCandidateIds.has(candidate.id)}
								onchange={() => toggleCandidate(candidate.id)}
							/>
							<div>
								<div class="lumina-daily-memory__content">{candidate.content}</div>
								{#if candidate.reason}
									<div class="lumina-daily-memory__reason">{candidate.reason}</div>
								{/if}
							</div>
						</label>
					{/each}
					<div class="lumina-daily-rollup__actions">
						<button
							type="button"
							class="mod-cta"
							disabled={selectedCandidateIds.size === 0 || isSavingMemory}
							onclick={() => void handleSaveMemoryCandidates()}
						>
							{$tStore("dailyNote.rollup.saveMemoryBtn")}
						</button>
					</div>
				</div>
			{/if}
		</div>
	{/if}
</div>

<style>
	.lumina-daily-hub {
		display: flex;
		flex-direction: column;
		gap: 14px;
		max-width: 840px;
		width: 100%;
		margin: 0 auto;
		padding: 20px 24px 32px;
		box-sizing: border-box;
	}

	.lumina-daily-hub.is-mobile {
		padding: 14px 12px 24px;
	}

	.lumina-daily-hub button {
		cursor: pointer;
	}

	.lumina-daily-hub button:disabled {
		cursor: not-allowed;
	}

	.lumina-daily-hub__title-row {
		display: flex;
		align-items: center;
		gap: 8px;
	}

	.lumina-daily-hub__title-icon {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		width: 20px;
		height: 20px;
		color: var(--interactive-accent);
		flex-shrink: 0;
	}

	.lumina-daily-hub__title-icon :global(svg) {
		width: 20px;
		height: 20px;
	}

	.lumina-daily-hub__title {
		margin: 0;
		font-size: 1.25em;
		line-height: 1.25;
	}

	.lumina-daily-hub__subtitle {
		margin: 4px 0 0;
		font-size: 0.9em;
		color: var(--text-muted);
	}

	.lumina-daily-hub__tabs {
		display: flex;
		align-items: stretch;
		gap: 4px;
		border-bottom: 1px solid var(--background-modifier-border);
		padding: 0;
		margin: 0;
	}

	button.lumina-daily-hub__tab {
		flex: 1;
		display: inline-flex;
		align-items: center;
		justify-content: center;
		gap: 6px;
		height: auto;
		min-height: 36px;
		margin: 0 0 -1px 0;
		padding: 9px 14px;
		border: none;
		border-bottom: 2px solid transparent;
		border-radius: 6px 6px 0 0;
		background: transparent;
		box-shadow: none;
		color: var(--text-muted);
		font-size: var(--font-ui-small, 13px);
		font-weight: 500;
		white-space: nowrap;
		cursor: pointer;
		transition: color 0.15s ease, background-color 0.15s ease, border-color 0.15s ease;
	}

	button.lumina-daily-hub__tab:hover {
		color: var(--text-normal);
		background: var(--background-modifier-hover);
		box-shadow: none;
	}

	button.lumina-daily-hub__tab:focus-visible {
		outline: 2px solid var(--interactive-accent);
		outline-offset: -2px;
	}

	button.lumina-daily-hub__tab.is-active {
		color: var(--text-accent);
		border-bottom-color: var(--interactive-accent);
		background: transparent;
		box-shadow: none;
		font-weight: 600;
	}

	.lumina-daily-hub__tab-icon {
		display: inline-flex;
		align-items: center;
	}

	.lumina-daily-hub__tab-icon :global(svg) {
		width: 14px;
		height: 14px;
	}

	.lumina-daily-target-bar {
		display: flex;
		align-items: center;
		flex-wrap: wrap;
		gap: 6px;
		padding: 8px 12px;
		border: 1px solid var(--background-modifier-border);
		border-radius: 8px;
		background: var(--background-secondary);
		font-size: 0.84em;
		color: var(--text-muted);
	}

	.lumina-daily-target-bar__icon {
		display: inline-flex;
		align-items: center;
		color: var(--text-accent);
		flex-shrink: 0;
	}

	.lumina-daily-target-bar__icon :global(svg) {
		width: 14px;
		height: 14px;
	}

	.lumina-daily-target-bar__label {
		font-weight: 500;
		color: var(--text-normal);
	}

	.lumina-daily-target-bar__path {
		padding: 1px 6px;
		border-radius: 4px;
		background: var(--background-primary);
		border: 1px solid var(--background-modifier-border);
		font-family: var(--font-monospace);
		font-size: 0.92em;
		color: var(--text-normal);
		word-break: break-all;
	}

	.lumina-daily-target-bar__hint {
		font-size: 0.92em;
		color: var(--text-muted);
	}

	.lumina-daily-hub__cards {
		display: grid;
		grid-template-columns: repeat(2, minmax(0, 1fr));
		gap: 12px;
	}

	.is-mobile .lumina-daily-hub__cards {
		grid-template-columns: 1fr;
	}

	.lumina-daily-card {
		display: flex;
		flex-direction: column;
		gap: 10px;
		padding: 16px;
		border: 1px solid var(--background-modifier-border);
		border-radius: 10px;
		background: var(--background-secondary);
	}

	.lumina-daily-card__top {
		display: flex;
		align-items: center;
		gap: 8px;
	}

	.lumina-daily-card__icon {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		width: 26px;
		height: 26px;
		border-radius: 6px;
		background: var(--background-primary);
		border: 1px solid var(--background-modifier-border);
		color: var(--text-accent);
		flex-shrink: 0;
	}

	.lumina-daily-card__icon :global(svg) {
		width: 14px;
		height: 14px;
	}

	.lumina-daily-card__title {
		font-weight: 600;
		font-size: 0.96em;
	}

	.lumina-daily-card__desc {
		margin: 0;
		flex: 1;
		font-size: 0.85em;
		line-height: 1.45;
		color: var(--text-muted);
	}

	button.lumina-daily-card__btn {
		width: 100%;
		min-height: 34px;
		justify-content: center;
	}

	.lumina-daily-briefing-result {
		display: flex;
		flex-direction: column;
		gap: 10px;
		padding-top: 10px;
		border-top: 1px solid var(--background-modifier-border);
	}

	.lumina-daily-result-bar__msg {
		overflow-wrap: anywhere;
	}

	.lumina-daily-status,
	.lumina-daily-result-bar {
		display: flex;
		align-items: center;
		justify-content: space-between;
		flex-wrap: wrap;
		gap: 8px;
		padding: 8px 10px;
		border-radius: 6px;
		background: var(--background-secondary);
		font-size: 0.86em;
	}

	.lumina-daily-result-bar__actions,
	.lumina-daily-rollup__actions {
		display: flex;
		flex-wrap: wrap;
		gap: 8px;
		align-items: center;
		justify-content: flex-end;
	}

	.lumina-daily-rollup__actions.is-primary-row {
		flex-wrap: nowrap;
		justify-content: flex-end;
	}

	button.lumina-daily-generate-btn {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		gap: 6px;
		min-height: 34px;
		padding: 0 16px;
		white-space: nowrap;
	}

	button.lumina-daily-cancel-btn {
		min-height: 34px;
		padding: 0 12px;
		flex-shrink: 0;
		white-space: nowrap;
	}

	.lumina-daily-btn-icon {
		display: inline-flex;
		align-items: center;
	}

	.lumina-daily-btn-icon :global(svg) {
		width: 14px;
		height: 14px;
	}

	.lumina-daily-presets {
		display: grid;
		grid-template-columns: repeat(3, minmax(0, 1fr));
		gap: 4px;
		padding: 3px;
		border-radius: 8px;
		background: var(--background-secondary);
		border: 1px solid var(--background-modifier-border);
	}

	@media (max-width: 480px) {
		.lumina-daily-presets {
			grid-template-columns: 1fr;
		}
	}

	button.lumina-daily-preset {
		height: auto;
		min-height: 32px;
		margin: 0;
		padding: 6px 8px;
		border-radius: 6px;
		border: 1px solid transparent;
		background: transparent;
		box-shadow: none;
		color: var(--text-muted);
		font-size: 0.84em;
		font-weight: 500;
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
		cursor: pointer;
		transition: color 0.15s ease, background-color 0.15s ease, border-color 0.15s ease;
	}

	button.lumina-daily-preset:hover {
		color: var(--text-normal);
		background: var(--background-modifier-hover);
		box-shadow: none;
	}

	button.lumina-daily-preset.is-active {
		background: var(--background-primary);
		border-color: var(--background-modifier-border);
		color: var(--text-normal);
		font-weight: 600;
		box-shadow: 0 1px 2px rgba(0, 0, 0, 0.08);
	}

	.lumina-daily-dates {
		display: grid;
		grid-template-columns: repeat(2, minmax(0, 1fr));
		gap: 10px;
	}

	.lumina-daily-dates label {
		display: flex;
		flex-direction: column;
		gap: 4px;
		font-size: 0.82em;
		color: var(--text-muted);
	}

	.lumina-daily-dates input[type="date"] {
		width: 100%;
	}

	.lumina-daily-summary-card {
		display: flex;
		flex-direction: column;
		gap: 8px;
		padding: 10px 12px;
		border-radius: 8px;
		border: 1px solid var(--background-modifier-border);
		background: var(--background-secondary);
	}

	.lumina-daily-summary-row {
		display: flex;
		align-items: center;
		justify-content: space-between;
		flex-wrap: wrap;
		gap: 10px;
	}

	.lumina-daily-summary-range {
		display: inline-flex;
		align-items: center;
		gap: 8px;
		min-width: 0;
	}

	.lumina-daily-summary-dates {
		font-family: var(--font-monospace);
		font-variant-numeric: tabular-nums;
		font-size: 0.86em;
		color: var(--text-normal);
	}

	.lumina-daily-days-chip {
		padding: 1px 6px;
		border-radius: 999px;
		background: var(--background-primary);
		border: 1px solid var(--background-modifier-border);
		font-size: 0.76em;
		font-weight: 600;
		color: var(--text-muted);
	}

	.lumina-daily-summary-count {
		display: inline-flex;
		align-items: center;
		gap: 5px;
		height: auto;
		margin: 0;
		padding: 3px 9px;
		border-radius: 999px;
		background: color-mix(in srgb, var(--interactive-accent) 14%, var(--background-primary));
		border: 1px solid color-mix(in srgb, var(--interactive-accent) 35%, transparent);
		box-shadow: none;
		font-size: 0.82em;
		font-weight: 600;
		color: var(--text-accent);
	}

	button.lumina-daily-summary-count.is-expandable {
		cursor: pointer;
		transition: background-color 0.15s ease, border-color 0.15s ease;
	}

	button.lumina-daily-summary-count.is-expandable:hover {
		background: color-mix(in srgb, var(--interactive-accent) 22%, var(--background-primary));
		border-color: color-mix(in srgb, var(--interactive-accent) 55%, transparent);
		box-shadow: none;
	}

	.lumina-daily-summary-count.is-empty {
		background: var(--background-primary);
		border-color: var(--background-modifier-border);
		color: var(--text-muted);
	}

	.lumina-daily-summary-icon,
	.lumina-daily-summary-chevron {
		display: inline-flex;
		align-items: center;
		color: currentColor;
		opacity: 0.85;
	}

	.lumina-daily-summary-icon :global(svg),
	.lumina-daily-summary-chevron :global(svg) {
		width: 14px;
		height: 14px;
	}

	.lumina-daily-summary-chevron {
		transition: transform 0.15s ease;
	}

	.lumina-daily-summary-chevron.is-open {
		transform: rotate(180deg);
	}

	.lumina-daily-notes-list {
		display: flex;
		flex-wrap: wrap;
		gap: 5px;
		padding-top: 8px;
		border-top: 1px solid var(--background-modifier-border);
		max-height: 112px;
		overflow-y: auto;
	}

	.lumina-daily-note-chip {
		display: inline-flex;
		align-items: center;
		padding: 2px 8px;
		border-radius: 6px;
		background: var(--background-primary);
		border: 1px solid var(--background-modifier-border);
		font-family: var(--font-monospace);
		font-size: 0.78em;
		color: var(--text-normal);
	}

	.lumina-daily-empty-hint {
		padding-top: 6px;
		border-top: 1px solid var(--background-modifier-border);
		font-size: 0.8em;
		line-height: 1.4;
		color: var(--text-muted);
	}

	.lumina-daily-hint {
		font-size: 0.84em;
		color: var(--text-muted);
	}

	.lumina-daily-error {
		padding: 8px 10px;
		border-radius: 6px;
		background: var(--background-modifier-error);
		color: var(--text-on-accent);
		font-size: 0.85em;
	}

	.lumina-daily-preview,
	.lumina-daily-memory,
	.lumina-daily-rollup {
		display: flex;
		flex-direction: column;
		gap: 10px;
	}

	.lumina-daily-preview {
		margin-top: 4px;
		padding-top: 14px;
		border-top: 1px solid var(--background-modifier-border);
		gap: 12px;
	}

	.lumina-daily-field {
		display: flex;
		flex-direction: column;
		gap: 6px;
	}

	.lumina-daily-field__header {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 8px;
	}

	.lumina-daily-field__label {
		font-size: 0.82em;
		font-weight: 600;
		color: var(--text-muted);
	}

	.lumina-daily-title-input-wrap {
		display: flex;
		align-items: center;
		border: 1px solid var(--background-modifier-border);
		border-radius: 6px;
		background: var(--background-modifier-form-field);
		transition: border-color 0.15s ease, box-shadow 0.15s ease;
	}

	.lumina-daily-title-input-wrap:focus-within {
		border-color: var(--interactive-accent);
		box-shadow: 0 0 0 1px var(--interactive-accent);
	}

	.lumina-daily-title-input-wrap input.lumina-daily-title-input,
	.lumina-daily-title-input-wrap input.lumina-daily-title-input:focus {
		flex: 1;
		width: 100%;
		border: none;
		background: transparent;
		box-shadow: none;
		outline: none;
		font-size: 0.96em;
		font-weight: 600;
		padding: 7px 10px;
	}

	.lumina-daily-title-ext {
		padding: 0 10px 0 4px;
		font-family: var(--font-monospace);
		font-size: 0.82em;
		color: var(--text-faint);
		user-select: none;
	}

	.lumina-daily-save-meta {
		display: grid;
		grid-template-columns: minmax(0, 1.35fr) minmax(0, 1fr);
		gap: 10px;
		align-items: start;
	}

	.is-mobile .lumina-daily-save-meta {
		grid-template-columns: 1fr;
	}

	@media (max-width: 560px) {
		.lumina-daily-save-meta {
			grid-template-columns: 1fr;
		}
	}

	.lumina-daily-confirm-bar {
		display: flex;
		align-items: center;
		justify-content: space-between;
		flex-wrap: wrap;
		gap: 8px;
		padding: 8px 12px;
		border-radius: 8px;
		border: 1px solid color-mix(in srgb, var(--text-warning) 45%, transparent);
		background: color-mix(in srgb, var(--text-warning) 10%, var(--background-secondary));
		font-size: 0.84em;
	}

	.lumina-daily-confirm-bar__msg {
		color: var(--text-warning);
		font-weight: 500;
	}

	.lumina-daily-confirm-bar__actions {
		display: flex;
		align-items: center;
		gap: 6px;
		flex-shrink: 0;
	}

	.lumina-daily-save-path {
		font-family: var(--font-monospace);
		font-size: 0.78em;
		color: var(--text-muted);
		overflow-wrap: anywhere;
	}

	.lumina-daily-view-toggle {
		display: inline-flex;
		align-items: center;
		gap: 2px;
		padding: 2px;
		border-radius: 6px;
		border: 1px solid var(--background-modifier-border);
		background: var(--background-secondary);
		flex-shrink: 0;
	}

	button.lumina-daily-view-toggle__btn {
		display: inline-flex;
		align-items: center;
		gap: 4px;
		height: auto;
		margin: 0;
		padding: 3px 9px;
		border: none;
		border-radius: 4px;
		background: transparent;
		box-shadow: none;
		color: var(--text-muted);
		font-size: 0.78em;
		font-weight: 500;
		cursor: pointer;
	}

	button.lumina-daily-view-toggle__btn:hover {
		color: var(--text-normal);
		box-shadow: none;
	}

	button.lumina-daily-view-toggle__btn.is-active {
		background: var(--background-primary);
		color: var(--text-normal);
		font-weight: 600;
		box-shadow: 0 1px 2px rgba(0, 0, 0, 0.08);
	}

	.lumina-daily-rendered-preview {
		min-height: 260px;
		max-height: 55vh;
		overflow-y: auto;
		padding: 16px 18px;
		border-radius: 8px;
		border: 1px solid var(--background-modifier-border);
		background: var(--background-primary);
		font-size: 0.92em;
		line-height: 1.65;
		user-select: text;
	}

	.lumina-daily-rendered-preview.lumina-daily-briefing-preview {
		min-height: 140px;
		max-height: 55vh;
	}

	.lumina-daily-rendered-preview :global(> :first-child) {
		margin-top: 0;
	}

	.lumina-daily-rendered-preview :global(> :last-child) {
		margin-bottom: 0;
	}

	.lumina-daily-textarea {
		width: 100%;
		min-height: 280px;
		max-height: 60vh;
		padding: 12px 14px;
		font-family: var(--font-monospace);
		font-size: 0.86em;
		line-height: 1.55;
		resize: vertical;
	}

	.lumina-daily-memory {
		padding: 12px;
		border-radius: 8px;
		border: 1px solid var(--background-modifier-border);
		background: var(--background-secondary);
	}

	.lumina-daily-memory__title {
		font-weight: 600;
		font-size: 0.9em;
	}

	.lumina-daily-memory__item {
		display: flex;
		align-items: flex-start;
		gap: 8px;
		font-size: 0.85em;
	}

	.lumina-daily-memory__reason {
		font-size: 0.85em;
		color: var(--text-muted);
	}

	.lumina-daily-saved-label {
		font-size: 0.82em;
		color: var(--text-muted);
	}
</style>
