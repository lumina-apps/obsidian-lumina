<script lang="ts">
	import { tick } from "svelte";
	import type LuminaPlugin from "../../../main";
	import { patchResearchState, researchStore } from "../../../core/store/researchStore";
	import { tStore } from "../../../shared/locales/index";
	import { icon } from "../../../shared/utils/iconAction";
	import { useConfirmState } from "../../../shared/utils/useConfirmState.svelte.ts";
	import { openLinkTextSafely } from "../../../shared/utils/workspaceNavUtils";
	import type { ResearchEvidenceItem } from "../../../shared/types/research.types";
	import type { ResearchController } from "../researchController";

	let {
		plugin,
		controller,
	}: {
		plugin: LuminaPlugin;
		controller: ResearchController;
	} = $props();

	const state = $derived($researchStore);
	let filterTab = $state<"all" | "vault" | "web">("all");
	let citedOnly = $state(false);
	let listEl = $state<HTMLDivElement | null>(null);
	const resynthConfirm = useConfirmState();

	const isSelectionLocked = $derived(
		state.phase === "collecting" ||
			state.phase === "gap-analyzing" ||
			state.phase === "synthesizing" ||
			state.phase === "verifying" ||
			state.phase === "saving",
	);

	$effect(() => {
		if (!state.isDraftDirty || state.phase !== "review") {
			resynthConfirm.reset();
		}
	});

	function handleResynthesizeClick() {
		resynthConfirm.confirmOrArm(
			() => void controller.resynthesizeSelected(),
			Boolean(state.draft && state.isDraftDirty),
		);
	}

	const vaultCount = $derived(state.evidence.filter((e) => e.sourceType === "vault").length);
	const webCount = $derived(state.evidence.filter((e) => e.sourceType === "web").length);
	const selectedCount = $derived(state.evidence.filter((e) => e.selected).length);
	const usedEvidenceIdSet = $derived(new Set(state.draft?.usedEvidenceIds ?? []));
	const citedCount = $derived(
		state.draft ? state.evidence.filter((e) => usedEvidenceIdSet.has(e.id)).length : 0,
	);

	$effect(() => {
		if (!state.draft) {
			citedOnly = false;
		}
	});

	const filteredItems = $derived.by(() => {
		let items = state.evidence;
		if (filterTab === "vault") items = items.filter((e) => e.sourceType === "vault");
		else if (filterTab === "web") items = items.filter((e) => e.sourceType === "web");
		if (state.draft && citedOnly) {
			items = items.filter((e) => usedEvidenceIdSet.has(e.id));
		}
		return items;
	});

	$effect(() => {
		const targetId = state.highlightedEvidenceId;
		if (!targetId || !listEl) return;
		const targetItem = state.evidence.find((e) => e.id === targetId);
		// 현재 필터 탭에서 강조 대상이 숨겨져 있으면 전체 탭으로 자동 전환 후 스크롤
		if (targetItem && filterTab !== "all" && targetItem.sourceType !== filterTab) {
			filterTab = "all";
		}
		if (citedOnly && targetItem && !usedEvidenceIdSet.has(targetItem.id)) {
			citedOnly = false;
		}
		let cancelled = false;
		void tick().then(() => {
			if (cancelled || !listEl) return;
			const cardEl = listEl.querySelector(`[data-evidence-id="${targetId}"]`);
			if (cardEl && typeof cardEl.scrollIntoView === "function") {
				cardEl.scrollIntoView({ behavior: "smooth", block: "center" });
			}
		});
		const timer = window.setTimeout(() => {
			if ($researchStore.highlightedEvidenceId === targetId) {
				patchResearchState({ highlightedEvidenceId: null });
			}
		}, 2400);
		return () => {
			cancelled = true;
			window.clearTimeout(timer);
		};
	});

	function displayBadge(item: ResearchEvidenceItem): string {
		if (item.sourceType === "vault") return item.id;
		const webNum = state.draft?.webCitationNumbers?.[item.id];
		return webNum !== undefined ? `[${webNum}]` : item.id;
	}

	function openVaultNote(item: ResearchEvidenceItem) {
		if (!item.path) return;
		void openLinkTextSafely(plugin.app, item.path, "", true);
	}
</script>

<div class="lumina-evidence-pane">
	<div class="lumina-evidence-controls">
		<div class="lumina-evidence-tabs" role="group">
			<button
				type="button"
				class="lumina-evidence-tab-btn"
				class:is-active={filterTab === "all"}
				aria-pressed={filterTab === "all"}
				onclick={() => (filterTab = "all")}
			>
				{$tStore("deepResearch.evidence.tabAll", { count: state.evidence.length })}
			</button>
			<button
				type="button"
				class="lumina-evidence-tab-btn"
				class:is-active={filterTab === "vault"}
				aria-pressed={filterTab === "vault"}
				onclick={() => (filterTab = "vault")}
			>
				{$tStore("deepResearch.evidence.tabVault", { count: vaultCount })}
			</button>
			<button
				type="button"
				class="lumina-evidence-tab-btn"
				class:is-active={filterTab === "web"}
				aria-pressed={filterTab === "web"}
				onclick={() => (filterTab = "web")}
			>
				{$tStore("deepResearch.evidence.tabWeb", { count: webCount })}
			</button>
		</div>
		{#if state.draft}
			<button
				type="button"
				role="switch"
				class="lumina-evidence-cited-toggle"
				class:is-active={citedOnly}
				aria-checked={citedOnly}
				onclick={() => (citedOnly = !citedOnly)}
			>
				<span class="lumina-evidence-switch-track" aria-hidden="true">
					<span class="lumina-evidence-switch-thumb"></span>
				</span>
				<span>{$tStore("deepResearch.evidence.citedOnlyToggle", { count: citedCount })}</span>
			</button>
		{/if}
	</div>

	<div class="lumina-evidence-list" bind:this={listEl}>
		{#if filteredItems.length === 0}
			<div class="lumina-evidence-empty">{$tStore("deepResearch.evidence.empty")}</div>
		{:else}
			{#each filteredItems as item (item.id)}
				<div
					class="lumina-evidence-card"
					class:is-highlighted={state.highlightedEvidenceId === item.id}
					class:is-unselected={!item.selected}
					data-evidence-id={item.id}
				>
					<div class="lumina-evidence-card-head">
						<input
							type="checkbox"
							checked={item.selected}
							disabled={isSelectionLocked}
							title={isSelectionLocked
								? $tStore("deepResearch.evidence.selectionLockedHint")
								: undefined}
							onchange={() => controller.toggleEvidenceSelection(item.id)}
						/>
						<span class="lumina-evidence-id">{displayBadge(item)}</span>
						{#if item.sourceType === "vault"}
							<button type="button" class="lumina-evidence-title-btn" onclick={() => openVaultNote(item)}>
								[[{item.title}]]
							</button>
						{:else if item.url}
							<a class="lumina-evidence-title-link" href={item.url} target="_blank" rel="noopener noreferrer">
								{item.title}
							</a>
						{:else}
							<span class="lumina-evidence-title-text">{item.title}</span>
						{/if}
					</div>
					<div class="lumina-evidence-meta">
						{#if item.sourceType === "vault" && item.score !== undefined}
							<span class="lumina-meta-tag">{Math.round(Math.min(1, Math.max(0, item.score)) * 100)}%</span>
						{/if}
						{#if item.sourceType === "web"}
							{#if item.domain}
								<span class="lumina-meta-domain">{item.domain}</span>
							{/if}
							<span class="lumina-meta-tag">
								{$tStore(`deepResearch.evidence.status.${item.extractStatus}`)}
							</span>
						{/if}
						{#if state.draft}
							{@const isCited = usedEvidenceIdSet.has(item.id)}
							<span class="lumina-citation-status-badge" class:is-cited={isCited}>
								{$tStore(isCited ? "deepResearch.evidence.citedBadge" : "deepResearch.evidence.uncitedBadge")}
							</span>
						{/if}
					</div>
					{#if item.snippet}
						<div class="lumina-evidence-snippet">{item.snippet}</div>
					{/if}
				</div>
			{/each}
		{/if}
	</div>

	{#if (state.phase === "review" || state.phase === "error") && state.evidence.length > 0}
		<div class="lumina-evidence-footer">
			<button
				type="button"
				class="lumina-evidence-resynth-btn"
				class:mod-cta={state.evidenceSelectionDirty && !resynthConfirm.confirming}
				class:is-confirming={resynthConfirm.confirming}
				disabled={selectedCount === 0}
				onclick={handleResynthesizeClick}
			>
				<span class="lumina-evidence-resynth-icon" use:icon={resynthConfirm.confirming ? "alert-triangle" : "refresh-cw"}></span>
				<span>
					{resynthConfirm.confirming
						? $tStore("deepResearch.evidence.confirmResynthOverwriteBtn")
						: $tStore("deepResearch.evidence.resynthesizeBtn", { count: selectedCount })}
				</span>
			</button>
		</div>
	{/if}
</div>

<style>
	.lumina-evidence-pane {
		display: flex;
		flex-direction: column;
		height: 100%;
		border-left: 1px solid var(--background-modifier-border);
		padding: 10px 12px;
		gap: 8px;
		min-width: 0;
	}
	.lumina-evidence-controls {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 6px 10px;
		flex-wrap: wrap;
	}
	.lumina-evidence-tabs {
		display: inline-flex;
		align-items: center;
		gap: 2px;
		padding: 2px;
		border-radius: 7px;
		border: 1px solid var(--background-modifier-border);
		background: var(--background-secondary);
		flex-shrink: 0;
	}
	button.lumina-evidence-tab-btn {
		display: inline-flex;
		align-items: center;
		height: auto;
		padding: 3px 8px;
		border: none;
		border-radius: 5px;
		background: transparent;
		box-shadow: none;
		color: var(--text-muted);
		font-size: 0.78em;
		font-weight: 500;
		line-height: 1.3;
		white-space: nowrap;
		cursor: pointer;
		transition: background 0.12s ease, color 0.12s ease;
	}
	button.lumina-evidence-tab-btn:hover {
		color: var(--text-normal);
		box-shadow: none;
	}
	button.lumina-evidence-tab-btn.is-active {
		background: var(--background-primary);
		color: var(--text-normal);
		font-weight: 600;
		box-shadow: 0 1px 2px rgba(0, 0, 0, 0.1);
	}
	button.lumina-evidence-cited-toggle {
		display: inline-flex;
		align-items: center;
		gap: 6px;
		height: auto;
		padding: 2px 4px;
		border: none;
		border-radius: 6px;
		background: transparent;
		box-shadow: none;
		color: var(--text-muted);
		font-size: 0.78em;
		font-weight: 500;
		line-height: 1.3;
		white-space: nowrap;
		cursor: pointer;
		transition: color 0.12s ease;
	}
	button.lumina-evidence-cited-toggle:hover {
		color: var(--text-normal);
		background: transparent;
		box-shadow: none;
	}
	button.lumina-evidence-cited-toggle.is-active {
		color: var(--text-normal);
		font-weight: 600;
	}
	.lumina-evidence-switch-track {
		position: relative;
		display: inline-flex;
		align-items: center;
		width: 26px;
		height: 15px;
		border-radius: 999px;
		background: var(--background-modifier-border-hover, var(--background-modifier-border));
		transition: background 0.15s ease;
		flex-shrink: 0;
	}
	.lumina-evidence-switch-thumb {
		width: 11px;
		height: 11px;
		border-radius: 50%;
		background: var(--toggle-thumb-color, #ffffff);
		box-shadow: 0 1px 2px rgba(0, 0, 0, 0.22);
		transform: translateX(2px);
		transition: transform 0.15s ease;
	}
	button.lumina-evidence-cited-toggle.is-active .lumina-evidence-switch-track {
		background: var(--interactive-accent);
	}
	button.lumina-evidence-cited-toggle.is-active .lumina-evidence-switch-thumb {
		transform: translateX(13px);
	}
	.lumina-evidence-list {
		flex: 1;
		overflow-y: auto;
		display: flex;
		flex-direction: column;
		gap: 8px;
		padding-right: 2px;
	}
	.lumina-evidence-empty {
		color: var(--text-muted);
		font-size: 0.84em;
		padding: 12px 4px;
	}
	.lumina-evidence-card {
		border: 1px solid var(--background-modifier-border);
		border-radius: 8px;
		padding: 8px 10px;
		background: var(--background-secondary);
		display: flex;
		flex-direction: column;
		gap: 4px;
		transition: border-color 0.2s ease, box-shadow 0.2s ease;
	}
	.lumina-evidence-card.is-highlighted {
		border-color: var(--interactive-accent);
		box-shadow: 0 0 0 2px color-mix(in srgb, var(--interactive-accent) 30%, transparent);
	}
	.lumina-evidence-card.is-unselected {
		opacity: 0.55;
	}
	.lumina-evidence-card-head {
		display: flex;
		align-items: center;
		gap: 6px;
		min-width: 0;
	}
	.lumina-evidence-id {
		font-size: 0.72em;
		font-weight: 700;
		padding: 1px 5px;
		border-radius: 4px;
		background: var(--background-primary);
		color: var(--interactive-accent);
		flex-shrink: 0;
	}
	.lumina-evidence-title-btn,
	.lumina-evidence-title-link,
	.lumina-evidence-title-text {
		background: transparent;
		border: none;
		box-shadow: none;
		padding: 0;
		cursor: pointer;
		font-size: 0.84em;
		font-weight: 600;
		color: var(--text-normal);
		text-align: left;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
		text-decoration: none;
	}
	.lumina-evidence-title-btn:hover,
	.lumina-evidence-title-link:hover {
		color: var(--interactive-accent);
		text-decoration: underline;
	}
	.lumina-evidence-meta {
		display: flex;
		gap: 6px;
		font-size: 0.72em;
		color: var(--text-muted);
	}
	.lumina-meta-tag {
		padding: 1px 5px;
		border-radius: 4px;
		background: var(--background-primary);
	}
	.lumina-citation-status-badge {
		padding: 1px 6px;
		border-radius: 999px;
		background: var(--background-primary);
		color: var(--text-muted);
		font-weight: 500;
	}
	.lumina-citation-status-badge.is-cited {
		background: color-mix(in srgb, var(--color-green, #2ea043) 16%, transparent);
		color: var(--color-green, #2ea043);
		font-weight: 600;
	}
	.lumina-evidence-snippet {
		font-size: 0.78em;
		color: var(--text-muted);
		line-height: 1.4;
		display: -webkit-box;
		-webkit-line-clamp: 3;
		line-clamp: 3;
		-webkit-box-orient: vertical;
		overflow: hidden;
	}
	.lumina-evidence-footer {
		padding-top: 8px;
		border-top: 1px solid var(--background-modifier-border);
		display: flex;
		justify-content: stretch;
	}
	.lumina-evidence-resynth-btn {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		gap: 6px;
		width: 100%;
		padding: 7px 12px;
		border-radius: 7px;
		font-size: 0.84em;
		font-weight: 500;
		line-height: 1.25;
		color: var(--text-normal);
		background: var(--interactive-normal);
		border: 1px solid var(--background-modifier-border);
		box-shadow: var(--input-shadow);
		cursor: pointer;
		transition: background 0.12s ease, border-color 0.12s ease, opacity 0.12s ease;
	}
	.lumina-evidence-resynth-btn:hover:not(:disabled) {
		background: var(--interactive-hover);
		border-color: var(--background-modifier-border-hover);
	}
	.lumina-evidence-resynth-btn.mod-cta {
		background: var(--interactive-accent);
		color: var(--text-on-accent);
		border-color: var(--interactive-accent);
		font-weight: 600;
	}
	.lumina-evidence-resynth-btn.mod-cta:hover:not(:disabled) {
		background: var(--interactive-accent-hover);
		border-color: var(--interactive-accent-hover);
	}
	.lumina-evidence-resynth-btn.is-confirming {
		color: var(--text-error);
		border-color: color-mix(in srgb, var(--text-error) 50%, transparent);
		background: color-mix(in srgb, var(--text-error) 10%, var(--background-primary));
		font-weight: 600;
	}
	.lumina-evidence-resynth-btn.is-confirming:hover:not(:disabled) {
		background: color-mix(in srgb, var(--text-error) 16%, var(--background-primary));
	}
	.lumina-evidence-resynth-btn:disabled {
		opacity: 0.45;
		cursor: not-allowed;
	}
	.lumina-evidence-resynth-icon {
		display: inline-flex;
		align-items: center;
		width: 14px;
		height: 14px;
		flex-shrink: 0;
	}
	.lumina-evidence-resynth-icon :global(svg) {
		width: 14px;
		height: 14px;
	}
</style>
