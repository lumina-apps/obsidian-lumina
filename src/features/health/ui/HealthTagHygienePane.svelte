<script lang="ts">
	import { Notice } from "obsidian";
	import { untrack } from "svelte";
	import type LuminaPlugin from "../../../main";
	import { sendFrontmatterMissingToWorkspace } from "../../../core/store/batchStore";
	import { hasProFeature } from "../../../core/store/entitlementStore";
	import { activeProjectId } from "../../../core/store/projectStore";
	import { settingsStore } from "../../../core/store/settingsStore";
	import { activateMainView } from "../../../core/views/viewHelper";
	import { BATCH_STUDIO_VIEW_TYPE } from "../../../shared/constants/viewTypes";
	import { debugLogger } from "../../../shared/debugLogger";
	import { tStore } from "../../../shared/locales/index";
	import {
		resolveVaultHealthPreferences,
		type MissingFrontmatterItem,
		type TagFragmentGroup,
	} from "../../../shared/types/health.types";
	import BatchDiffPreview from "../../../shared/ui/BatchDiffPreview.svelte";
	import { normalizeError } from "../../../shared/utils/errorUtils";
	import { icon } from "../../../shared/utils/iconAction";
	import { isImeComposingEvent } from "../../../shared/utils/imeUtils";
	import { requestProUpgrade } from "../../../shared/utils/proUpgradeModal";
	import { openLinkTextSafely } from "../../../shared/utils/workspaceNavUtils";
	import {
		applyTagNormalization,
		HealthPreviewStaleError,
		previewTagNormalization,
		type TagNormalizationFilePreview,
	} from "../fixers/tagNormalizerFixer";

	import { persistVaultHealthPreferences } from "../staleTasksHelper";

	let {
		plugin,
		tagFragments,
		tagFragmentSuggestions = [],
		missingFrontmatter,
		onRescan,
	}: {
		plugin: LuminaPlugin;
		tagFragments: TagFragmentGroup[];
		tagFragmentSuggestions?: TagFragmentGroup[];
		missingFrontmatter: MissingFrontmatterItem[];
		onRescan: (opts?: { waitForMetadata?: boolean }) => void;
	} = $props();

	const isProHealth = hasProFeature("vault-health");
	const isProBatch = hasProFeature("batch-studio");
	const PAGE_SIZE = 50;

	let subTab = $state<"fragments" | "frontmatter">("fragments");
	let selectedTargets = $state<Record<string, string>>({});
	let previewGroupKey = $state<string | null>(null);
	let previewTargetTag = $state<string | null>(null);
	let previews = $state<TagNormalizationFilePreview[]>([]);
	let isPreviewLoading = $state(false);
	let isApplying = $state(false);
	const isBusy = $derived(isPreviewLoading || isApplying);
	let previewRequestId = 0;
	let visibleFragmentsCount = $state(PAGE_SIZE);
	let visibleSuggestionsCount = $state(PAGE_SIZE);
	let visibleMissingCount = $state(PAGE_SIZE);
	let lastProjectId: string | null = null;
	const visibleFragments = $derived(tagFragments.slice(0, visibleFragmentsCount));
	const visibleSuggestions = $derived(tagFragmentSuggestions.slice(0, visibleSuggestionsCount));
	const visibleMissing = $derived(missingFrontmatter.slice(0, visibleMissingCount));

	function clearPreviewState(): void {
		previewRequestId += 1;
		previewGroupKey = null;
		previewTargetTag = null;
		previews = [];
		isPreviewLoading = false;
	}

	$effect(() => {
		void tagFragments;
		visibleFragmentsCount = PAGE_SIZE;
		untrack(() => {
			clearPreviewState();
		});
	});

	$effect(() => {
		void tagFragmentSuggestions;
		visibleSuggestionsCount = PAGE_SIZE;
		untrack(() => {
			clearPreviewState();
		});
	});

	$effect(() => {
		void missingFrontmatter;
		visibleMissingCount = PAGE_SIZE;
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
			clearPreviewState();
			selectedTargets = {};
		});
	});

	let localPrefsTick = $state(0);
	const healthPrefs = $derived.by(() => {
		void localPrefsTick;
		void $settingsStore?.vaultHealth;
		return resolveVaultHealthPreferences(
			plugin.settings?.vaultHealth ?? $settingsStore?.vaultHealth,
		);
	});
	let newRequiredKeyInput = $state("");

	const requiredBuiltinKeys = $derived(
		healthPrefs.requiredFrontmatterKeys
			.map((k) => k.trim())
			.filter((k) => {
				const lower = k.toLowerCase();
				return lower === "tags" || lower === "tag" || lower === "description";
			}),
	);
	const requiredCustomKeys = $derived(
		healthPrefs.requiredFrontmatterKeys
			.map((k) => k.trim())
			.filter((k) => {
				const lower = k.toLowerCase();
				return lower !== "" && lower !== "tags" && lower !== "tag" && lower !== "description";
			}),
	);
	const showPerCustomKeyActions = $derived(
		(requiredBuiltinKeys.length > 0 && requiredCustomKeys.length > 0) ||
			requiredCustomKeys.length > 1,
	);
	const isMainBatchFillCustomOnly = $derived(
		requiredBuiltinKeys.length === 0 && requiredCustomKeys.length > 0,
	);
	/** 커스텀 키가 함께 있거나 커스텀 키 단독일 때는 메인 버튼도 실제 대상 키를 명시해 혼동을 방지합니다. */
	const mainBatchFillLabel = $derived.by(() => {
		if (requiredCustomKeys.length === 0) {
			return $tStore("vaultHealth.proFrontmatterFillBtn");
		}
		const targetKeys =
			requiredBuiltinKeys.length > 0 ? requiredBuiltinKeys : requiredCustomKeys;
		return $tStore("vaultHealth.proFrontmatterFillCustomKeyBtn", {
			key: targetKeys.join(", "),
		});
	});

	/** 필수 프론트매터 키 변경분만 최신 설정에 병합 저장하고 즉시 재스캔합니다. */
	async function persistRequiredKeys(nextKeys: string[]): Promise<void> {
		await persistVaultHealthPreferences(plugin, { requiredFrontmatterKeys: nextKeys });
		localPrefsTick++;
		onRescan();
	}

	function handleAddRequiredKey(): void {
		const key = newRequiredKeyInput.trim();
		newRequiredKeyInput = "";
		if (!key) return;
		if (healthPrefs.requiredFrontmatterKeys.includes(key)) return;
		void persistRequiredKeys([...healthPrefs.requiredFrontmatterKeys, key]);
	}

	function handleRemoveRequiredKey(key: string): void {
		void persistRequiredKeys(healthPrefs.requiredFrontmatterKeys.filter((k) => k !== key));
	}

	function getGroupStateKey(group: TagFragmentGroup, isSuggested: boolean): string {
		return isSuggested ? `suggested:${group.canonicalKey}` : group.canonicalKey;
	}

	function getTargetTag(group: TagFragmentGroup, isSuggested: boolean): string {
		const key = getGroupStateKey(group, isSuggested);
		return selectedTargets[key] ?? (isSuggested ? "" : group.recommendedTag);
	}

	/** 지정한 대표 태그 기준으로 태그 정규화 Diff 미리보기를 불러옵니다. */
	async function loadPreview(
		group: TagFragmentGroup,
		isSuggested: boolean,
		targetOverride?: string,
	): Promise<void> {
		if (isApplying) return;
		const groupKey = getGroupStateKey(group, isSuggested);
		const target = targetOverride ?? getTargetTag(group, isSuggested);
		if (!target) return;

		const requestId = ++previewRequestId;
		isPreviewLoading = true;
		try {
			const nextPreviews = await previewTagNormalization(plugin.app, group, target);
			if (requestId !== previewRequestId) return;
			if (nextPreviews.length === 0) {
				new Notice($tStore("vaultHealth.tagNoChangesNotice"));
				previewGroupKey = null;
				previewTargetTag = null;
				previews = [];
				return;
			}
			previewGroupKey = groupKey;
			previewTargetTag = target;
			previews = nextPreviews;
		} catch (err) {
			if (requestId !== previewRequestId) return;
			if (previewTargetTag !== target) {
				previewGroupKey = null;
				previewTargetTag = null;
				previews = [];
			}
			debugLogger.logError("health", normalizeError(err, `Tag preview failed: ${err}`));
			new Notice(String(err));
		} finally {
			if (requestId === previewRequestId) {
				isPreviewLoading = false;
			}
		}
	}

	/** 변형 태그 칩 선택 시 대표 태그를 변경하고, 해당 그룹의 Diff가 열려 있으면 새 대표 태그로 자동 갱신합니다. */
	function selectVariant(group: TagFragmentGroup, isSuggested: boolean, tag: string): void {
		if (isApplying) return;
		const groupKey = getGroupStateKey(group, isSuggested);
		const currentTarget = getTargetTag(group, isSuggested);
		if (currentTarget === tag) return;

		selectedTargets = { ...selectedTargets, [groupKey]: tag };
		if (previewGroupKey === groupKey) {
			void loadPreview(group, isSuggested, tag);
		}
	}

	async function handlePreview(group: TagFragmentGroup, isSuggested = false): Promise<void> {
		if (isApplying) return;
		const groupKey = getGroupStateKey(group, isSuggested);
		if (previewGroupKey === groupKey && previews.length > 0) {
			clearPreviewState();
			return;
		}
		if (isPreviewLoading) return;
		await loadPreview(group, isSuggested);
	}

	async function handleApplyNormalize(
		group: TagFragmentGroup,
		isSuggested = false,
	): Promise<void> {
		if (!$isProHealth) {
			requestProUpgrade(plugin.app, {
				focusFeature: "vault-health",
				reasonMessage: $tStore("vaultHealth.proLockedReason"),
			});
			return;
		}
		if (isBusy) return;
		const groupKey = getGroupStateKey(group, isSuggested);
		const target = getTargetTag(group, isSuggested);
		if (!target) return;

		isApplying = true;
		previewRequestId += 1;
		try {
			const filePreviews =
				previewGroupKey === groupKey && previewTargetTag === target && previews.length > 0
					? previews
					: await previewTagNormalization(plugin.app, group, target);
			if (filePreviews.length === 0) {
				new Notice($tStore("vaultHealth.tagNoChangesNotice"));
				return;
			}
			const label = $tStore("vaultHealth.historyTagNormalizeAction", {
				tag: target,
				count: filePreviews.length,
			});
			const res = await applyTagNormalization(plugin.app, filePreviews, label);
			new Notice($tStore("vaultHealth.tagApplyDone", { count: res.modifiedCount }));
			clearPreviewState();
			onRescan({ waitForMetadata: true });
		} catch (err) {
			if (err instanceof HealthPreviewStaleError) {
				new Notice(err.message);
				const refreshed = await previewTagNormalization(plugin.app, group, target);
				if (refreshed.length > 0) {
					previewGroupKey = groupKey;
					previewTargetTag = target;
					previews = refreshed;
				} else {
					clearPreviewState();
				}
				return;
			}
			debugLogger.logError("health", normalizeError(err, `Tag normalization failed: ${err}`));
			new Notice(String(err));
		} finally {
			isApplying = false;
		}
	}

	/** 지정한 키 목록이 Batch Studio의 커스텀 프롬프트(Pro) 레시피를 필요로 하는지 판별합니다. */
	function requiresCustomPromptRecipe(keys: readonly string[]): boolean {
		const cleaned = keys.map((k) => k.trim().toLowerCase()).filter((k) => k.length > 0);
		const hasBuiltin = cleaned.some(
			(k) => k === "tags" || k === "tag" || k === "description",
		);
		const hasCustom = cleaned.some(
			(k) => k !== "tags" && k !== "tag" && k !== "description",
		);
		return hasCustom && !hasBuiltin;
	}

	/** 지정한 프론트매터 키 목록으로 Batch Studio 작업 공간을 엽니다. */
	function openBatchFrontmatterForKeys(keys: readonly string[]): void {
		if (!$isProBatch && requiresCustomPromptRecipe(keys)) {
			requestProUpgrade(plugin.app, {
				focusFeature: "batch-studio",
				reasonMessage: $tStore("batchStudio.proCustomPromptNotice"),
			});
			return;
		}
		const ok = sendFrontmatterMissingToWorkspace(keys);
		if (!ok) {
			new Notice($tStore("batchStudio.execution.alreadyRunningNotice"));
			return;
		}
		void activateMainView(plugin.app.workspace, BATCH_STUDIO_VIEW_TYPE);
	}

	function handleOpenBatchFrontmatter(): void {
		const keysToSend =
			requiredBuiltinKeys.length > 0 ? requiredBuiltinKeys : healthPrefs.requiredFrontmatterKeys;
		openBatchFrontmatterForKeys(keysToSend);
	}

	function openNote(path: string): void {
		void openLinkTextSafely(plugin.app, path, "", false);
	}
</script>

{#snippet renderTagGroupCard(group: TagFragmentGroup, isSuggested: boolean)}
	{@const groupKey = getGroupStateKey(group, isSuggested)}
	{@const targetTag = getTargetTag(group, isSuggested)}
	{@const isPreviewOpen = previewGroupKey === groupKey && previews.length > 0}
	<article class="lumina-health-item">
		<div class="lumina-health-item__top">
			<div class="lumina-health-tag-variants">
				{#each group.variants as variant (variant.tag)}
					<button
						type="button"
						class="lumina-health-variant-chip"
						class:is-selected={targetTag === variant.tag}
						disabled={isApplying}
						title={$tStore("vaultHealth.tagCanonicalHint")}
						onclick={() => selectVariant(group, isSuggested, variant.tag)}
					>
						<span>#{variant.tag}</span>
						<span class="lumina-health-variant-count">×{variant.count}</span>
					</button>
				{/each}
			</div>

			<div class="lumina-health-item__actions">
				<button
					type="button"
					class="lumina-health-btn"
					class:is-active={isPreviewOpen}
					aria-expanded={isPreviewOpen}
					disabled={(isBusy && !isPreviewOpen) || !targetTag}
					onclick={() => void handlePreview(group, isSuggested)}
				>
					<span class="lumina-health-btn-icon" use:icon={"eye"}></span>
					<span>{$tStore("vaultHealth.previewDiffBtn")}</span>
				</button>
				<button
					type="button"
					class="mod-cta lumina-health-btn"
					disabled={isBusy || !targetTag}
					onclick={() => void handleApplyNormalize(group, isSuggested)}
				>
					<span class="lumina-health-btn-icon" use:icon={"wand-sparkles"}></span>
					<span>{$tStore("vaultHealth.proTagNormalizeBtn")}</span>
					{#if !$isProHealth}
						<span>🔒</span>
					{/if}
				</button>
			</div>
		</div>

		<div class="lumina-health-canonical-row">
			<span class="lumina-health-muted">{$tStore("vaultHealth.tagCanonicalLabel")}:</span>
			{#if targetTag}
				<code>#{targetTag}</code>
				<span class="lumina-health-muted">({$tStore("vaultHealth.tagCanonicalHint")})</span>
			{:else}
				<span class="lumina-health-muted">{$tStore("vaultHealth.tagSuggestedSelectFirst")}</span>
			{/if}
		</div>

		{#if isPreviewOpen}
			<div class="lumina-health-diff-stack">
				{#each previews.slice(0, 5) as preview (preview.path)}
					<div class="lumina-health-diff-file">
						<button
							type="button"
							class="lumina-health-diff-file__link"
							title={`${$tStore("common.openNote")}: ${preview.path}`}
							aria-label={`${$tStore("common.openNote")}: ${preview.path}`}
							onclick={() => openNote(preview.path)}
						>
							<span class="lumina-health-diff-file__path">{preview.path}</span>
							<span class="lumina-health-diff-file__open-icon" use:icon={"external-link"}></span>
						</button>
						<BatchDiffPreview lines={preview.diffLines} onlyChanged maxLines={12} compact />
					</div>
				{/each}
				{#if previews.length > 5}
					<div class="lumina-health-muted">
						{$tStore("vaultHealth.moreItemsCount", { count: previews.length - 5 })}
					</div>
				{/if}
			</div>
		{/if}
	</article>
{/snippet}

<div class="lumina-health-pane">
	<div class="lumina-health-subtabs">
		<button
			type="button"
			class="lumina-health-subtab"
			class:is-active={subTab === "fragments"}
			onclick={() => (subTab = "fragments")}
		>
			{$tStore("vaultHealth.tagSubTabFragmented")} ({tagFragments.length})
		</button>
		<button
			type="button"
			class="lumina-health-subtab"
			class:is-active={subTab === "frontmatter"}
			onclick={() => (subTab = "frontmatter")}
		>
			{$tStore("vaultHealth.tagSubTabFrontmatter")} ({missingFrontmatter.length})
		</button>
	</div>

	{#if subTab === "fragments"}
		{#if tagFragments.length === 0 && tagFragmentSuggestions.length === 0}
			<div class="lumina-health-empty">
				<span class="lumina-health-empty__icon" use:icon={"check-circle"}></span>
				<p>{$tStore("vaultHealth.emptyCategory")}</p>
			</div>
		{:else}
			<div class="lumina-health-list">
				{#each visibleFragments as group (group.canonicalKey)}
					{@render renderTagGroupCard(group, false)}
				{/each}
				{#if tagFragments.length > visibleFragments.length}
					<div class="lumina-health-more-row">
						<button
							type="button"
							class="lumina-health-btn"
							onclick={() => (visibleFragmentsCount += PAGE_SIZE)}
						>
							{$tStore("vaultHealth.showMoreBtn", {
								count: tagFragments.length - visibleFragments.length,
							})}
						</button>
					</div>
				{/if}

				{#if tagFragmentSuggestions.length > 0}
					<details class="lumina-health-suggested-section">
						<summary class="lumina-health-suggested-summary">
							<span>
								{$tStore("vaultHealth.tagSuggestedSectionTitle", {
									count: tagFragmentSuggestions.length,
								})}
							</span>
						</summary>
						<p class="lumina-health-muted lumina-health-suggested-hint">
							{$tStore("vaultHealth.tagSuggestedSectionHint")}
						</p>
						<div class="lumina-health-suggested-list">
							{#each visibleSuggestions as group (group.canonicalKey)}
								{@render renderTagGroupCard(group, true)}
							{/each}
							{#if tagFragmentSuggestions.length > visibleSuggestions.length}
								<div class="lumina-health-more-row">
									<button
										type="button"
										class="lumina-health-btn"
										onclick={() => (visibleSuggestionsCount += PAGE_SIZE)}
									>
										{$tStore("vaultHealth.showMoreBtn", {
											count: tagFragmentSuggestions.length - visibleSuggestions.length,
										})}
									</button>
								</div>
							{/if}
						</div>
					</details>
				{/if}
			</div>
		{/if}
	{:else}
		<section class="lumina-health-settings-box">
			<div class="lumina-health-settings-row">
				<span class="lumina-health-settings-label">
					{$tStore("vaultHealth.requiredKeysSettingLabel")}
				</span>
				<div class="lumina-health-inline-add">
					<input
						type="text"
						class="lumina-health-key-input"
						placeholder={$tStore("vaultHealth.requiredKeysPlaceholder")}
						bind:value={newRequiredKeyInput}
						onkeydown={(e) => {
							if (e.key === "Enter") {
								if (isImeComposingEvent(e)) return;
								e.preventDefault();
								handleAddRequiredKey();
							}
						}}
					/>
					<button
						type="button"
						class="lumina-health-btn"
						disabled={!newRequiredKeyInput.trim()}
						onclick={handleAddRequiredKey}
					>
						{$tStore("common.add")}
					</button>
				</div>
			</div>

			{#if healthPrefs.requiredFrontmatterKeys.length > 0}
				<div class="lumina-health-chip-list">
					{#each healthPrefs.requiredFrontmatterKeys as key (key)}
						<span class="lumina-health-chip">
							<code>{key}</code>
							<button
								type="button"
								class="lumina-health-chip__remove"
								onclick={() => handleRemoveRequiredKey(key)}
								aria-label="Remove key"
							>
								×
							</button>
						</span>
					{/each}
				</div>
			{:else}
				<div class="lumina-health-muted">{$tStore("vaultHealth.requiredKeysEmptyHint")}</div>
			{/if}
		</section>

		{#if missingFrontmatter.length === 0}
			<div class="lumina-health-empty">
				<span class="lumina-health-empty__icon" use:icon={"check-circle"}></span>
				<p>{$tStore("vaultHealth.emptyCategory")}</p>
			</div>
		{:else}
			<div class="lumina-health-toolbar">
				<span class="lumina-health-toolbar__count">
					{$tStore("vaultHealth.issuesCount", { count: missingFrontmatter.length })}
				</span>
				<div class="lumina-health-toolbar__actions">
					{#if requiredBuiltinKeys.length > 0 || requiredCustomKeys.length <= 1}
						<button
							type="button"
							class="mod-cta lumina-health-btn"
							title={isMainBatchFillCustomOnly && !$isProBatch
								? $tStore("batchStudio.proCustomPromptNotice")
								: undefined}
							onclick={handleOpenBatchFrontmatter}
						>
							<span class="lumina-health-btn-icon" use:icon={"lumina-batch-studio"}></span>
							<span>{mainBatchFillLabel}</span>
							{#if isMainBatchFillCustomOnly && !$isProBatch}
								<span aria-hidden="true">🔒</span>
							{/if}
						</button>
					{/if}
					{#if showPerCustomKeyActions}
						{#each requiredCustomKeys as customKey (customKey)}
							<button
								type="button"
								class="lumina-health-btn lumina-health-custom-key-batch-btn"
								title={!$isProBatch
									? $tStore("batchStudio.proCustomPromptNotice")
									: undefined}
								onclick={() => openBatchFrontmatterForKeys([customKey])}
							>
								<span class="lumina-health-btn-icon" use:icon={"lumina-batch-studio"}></span>
								<span>
									{$tStore("vaultHealth.proFrontmatterFillCustomKeyBtn", {
										key: customKey,
									})}
								</span>
								{#if !$isProBatch}
									<span aria-hidden="true">🔒</span>
								{/if}
							</button>
						{/each}
					{/if}
				</div>
			</div>

			<div class="lumina-health-list">
				{#each visibleMissing as item (item.path)}
					<button
						type="button"
						class="lumina-health-fm-row"
						onclick={() => openNote(item.path)}
					>
						<div class="lumina-health-fm-row__info">
							<strong>{item.basename}</strong>
							<span class="lumina-health-muted">{item.path}</span>
						</div>
						<span class="lumina-health-missing-pill">
							{$tStore("vaultHealth.missingKeysLabel", { keys: item.missingKeys.join(", ") })}
						</span>
					</button>
				{/each}
				{#if missingFrontmatter.length > visibleMissing.length}
					<div class="lumina-health-more-row">
						<button
							type="button"
							class="lumina-health-btn"
							onclick={() => (visibleMissingCount += PAGE_SIZE)}
						>
							{$tStore("vaultHealth.showMoreBtn", {
								count: missingFrontmatter.length - visibleMissing.length,
							})}
						</button>
					</div>
				{/if}
			</div>
		{/if}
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

	.lumina-health-subtabs {
		display: flex;
		gap: 6px;
		max-width: 960px;
		width: 100%;
		margin: 0 auto;
	}

	.lumina-health-subtab {
		padding: 5px 12px;
		border-radius: 6px;
		border: 1px solid var(--background-modifier-border);
		background: var(--background-secondary);
		color: var(--text-muted);
		font-size: 12px;
		cursor: pointer;
	}

	.lumina-health-subtab.is-active {
		border-color: var(--interactive-accent);
		background: color-mix(in srgb, var(--interactive-accent) 16%, transparent);
		color: var(--text-normal);
		font-weight: 600;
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
		gap: 6px;
	}

	.lumina-health-list {
		display: flex;
		flex-direction: column;
		gap: 10px;
		max-width: 960px;
		width: 100%;
		margin: 0 auto;
	}

	.lumina-health-item {
		display: flex;
		flex-direction: column;
		gap: 8px;
		padding: 12px 14px;
		border-radius: 8px;
		border: 1px solid var(--background-modifier-border);
		background: var(--background-secondary);
	}

	.lumina-health-item__top {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		justify-content: space-between;
		gap: 8px;
	}

	.lumina-health-tag-variants {
		display: flex;
		flex-wrap: wrap;
		gap: 6px;
	}

	.lumina-health-variant-chip {
		display: inline-flex;
		align-items: center;
		gap: 5px;
		padding: 3px 9px;
		border-radius: 999px;
		border: 1px solid var(--background-modifier-border);
		background: var(--background-primary);
		font-size: 12px;
		cursor: pointer;
		height: auto;
	}

	.lumina-health-variant-chip.is-selected {
		border-color: var(--interactive-accent);
		background: color-mix(in srgb, var(--interactive-accent) 16%, transparent);
		font-weight: 600;
	}

	.lumina-health-variant-count {
		font-size: 11px;
		color: var(--text-muted);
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

	.lumina-health-btn:disabled,
	.lumina-health-variant-chip:disabled {
		opacity: 0.55;
		cursor: not-allowed;
	}

	.lumina-health-btn.is-active {
		border-color: var(--interactive-accent);
		color: var(--text-normal);
		background: color-mix(in srgb, var(--interactive-accent) 12%, transparent);
	}

	.lumina-health-btn-icon {
		display: inline-flex;
		align-items: center;
		width: 13px;
		height: 13px;
	}

	.lumina-health-btn-icon :global(svg) {
		width: 13px;
		height: 13px;
	}

	.lumina-health-canonical-row {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 6px;
		font-size: 12px;
	}

	.lumina-health-muted {
		font-size: 11.5px;
		color: var(--text-muted);
	}

	.lumina-health-diff-stack {
		display: flex;
		flex-direction: column;
		gap: 10px;
		margin-top: 4px;
	}

	.lumina-health-diff-file {
		display: flex;
		flex-direction: column;
		gap: 4px;
	}

	.lumina-health-diff-file__link {
		display: inline-flex;
		align-items: center;
		gap: 5px;
		width: fit-content;
		max-width: 100%;
		padding: 2px 6px;
		margin-left: -6px;
		border: none;
		border-radius: 4px;
		background: transparent;
		box-shadow: none;
		color: var(--text-muted);
		font-size: 12px;
		font-weight: 400;
		text-align: left;
		cursor: pointer;
		height: auto;
	}

	.lumina-health-diff-file__link:hover {
		background: var(--background-modifier-hover);
		color: var(--text-normal);
	}

	.lumina-health-diff-file__path {
		min-width: 0;
		word-break: break-word;
	}

	.lumina-health-diff-file__open-icon {
		display: inline-flex;
		align-items: center;
		flex-shrink: 0;
		opacity: 0.7;
	}

	.lumina-health-diff-file__open-icon :global(svg) {
		width: 12px;
		height: 12px;
	}

	.lumina-health-diff-file__link:hover .lumina-health-diff-file__open-icon {
		opacity: 1;
	}

	.lumina-health-fm-row {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 10px;
		padding: 10px 12px;
		border-radius: 8px;
		border: 1px solid var(--background-modifier-border);
		background: var(--background-secondary);
		text-align: left;
		cursor: pointer;
		height: auto;
	}

	.lumina-health-fm-row:hover {
		border-color: var(--interactive-accent);
	}

	.lumina-health-fm-row__info {
		display: flex;
		flex-direction: column;
		gap: 2px;
		min-width: 0;
	}

	.lumina-health-missing-pill {
		padding: 2px 8px;
		border-radius: 999px;
		font-size: 11px;
		background: color-mix(in srgb, var(--color-orange) 16%, transparent);
		color: var(--color-orange);
		white-space: nowrap;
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

	.lumina-health-settings-box {
		max-width: 960px;
		width: 100%;
		margin: 0 auto;
		padding: 10px 12px;
		border-radius: 8px;
		border: 1px solid var(--background-modifier-border);
		background: var(--background-secondary);
		display: flex;
		flex-direction: column;
		gap: 8px;
	}

	.lumina-health-settings-row {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		justify-content: space-between;
		gap: 8px;
	}

	.lumina-health-settings-label {
		font-size: 12px;
		font-weight: 600;
		color: var(--text-muted);
	}

	.lumina-health-inline-add {
		display: flex;
		align-items: center;
		gap: 6px;
	}

	.lumina-health-key-input {
		width: 180px;
		font-size: 12px;
	}

	.lumina-health-chip-list {
		display: flex;
		flex-wrap: wrap;
		gap: 6px;
	}

	.lumina-health-chip {
		display: inline-flex;
		align-items: center;
		gap: 5px;
		padding: 2px 8px;
		border-radius: 999px;
		border: 1px solid var(--background-modifier-border);
		background: var(--background-primary);
		font-size: 11.5px;
	}

	.lumina-health-chip__remove {
		padding: 0 2px;
		border: none;
		background: transparent;
		color: var(--text-muted);
		cursor: pointer;
		font-size: 13px;
		line-height: 1;
		height: auto;
		box-shadow: none;
	}

	.lumina-health-chip__remove:hover {
		color: var(--text-normal);
	}

	.lumina-health-more-row {
		display: flex;
		justify-content: center;
		padding-top: 4px;
	}

	.lumina-health-suggested-section {
		margin-top: 6px;
		padding: 10px 12px;
		border-radius: 8px;
		border: 1px dashed var(--background-modifier-border);
		background: var(--background-secondary);
	}

	.lumina-health-suggested-summary {
		cursor: pointer;
		font-size: 12.5px;
		font-weight: 600;
		color: var(--text-muted);
	}

	.lumina-health-suggested-hint {
		margin: 8px 0;
	}

	.lumina-health-suggested-list {
		display: flex;
		flex-direction: column;
		gap: 10px;
	}

	/* 좁은 모바일 화면에서 필수 키 입력칸 가변 폭 및 삭제 버튼 터치 타겟 보정 */
	:global(body.is-mobile) .lumina-health-inline-add {
		flex: 1 1 100%;
		flex-wrap: wrap;
	}

	:global(body.is-mobile) .lumina-health-key-input {
		flex: 1 1 140px;
		width: auto;
		min-width: 0;
	}

	:global(body.is-mobile) .lumina-health-chip__remove {
		min-width: 28px;
		min-height: 28px;
		display: inline-flex;
		align-items: center;
		justify-content: center;
	}
</style>
