<script lang="ts">
	import { Notice } from "obsidian";
	import { untrack } from "svelte";
	import type LuminaPlugin from "../../../main";
	import { sendFrontmatterMissingToWorkspace } from "../../../core/store/batchStore";
	import { hasProFeature } from "../../../core/store/entitlementStore";
	import { syncSettingsStore } from "../../../core/store/settingsStore";
	import { activateMainView } from "../../../core/views/viewHelper";
	import { BATCH_STUDIO_VIEW_TYPE } from "../../../shared/constants/viewTypes";
	import { debugLogger } from "../../../shared/debugLogger";
	import { tStore } from "../../../shared/locales/index";
	import {
		resolveVaultHealthPreferences,
		type MissingFrontmatterItem,
		type TagFragmentGroup,
		type VaultHealthPreferences,
	} from "../../../shared/types/health.types";
	import BatchDiffPreview from "../../../shared/ui/BatchDiffPreview.svelte";
	import { normalizeError } from "../../../shared/utils/errorUtils";
	import { icon } from "../../../shared/utils/iconAction";
	import { requestProUpgrade } from "../../../shared/utils/proUpgradeModal";
	import { openLinkTextSafely } from "../../../shared/utils/workspaceNavUtils";
	import {
		applyTagNormalization,
		previewTagNormalization,
		type TagNormalizationFilePreview,
	} from "../fixers/tagNormalizerFixer";

	let {
		plugin,
		tagFragments,
		missingFrontmatter,
		onRescan,
	}: {
		plugin: LuminaPlugin;
		tagFragments: TagFragmentGroup[];
		missingFrontmatter: MissingFrontmatterItem[];
		onRescan: () => void;
	} = $props();

	const isProHealth = hasProFeature("vault-health");

	let subTab = $state<"fragments" | "frontmatter">("fragments");
	let selectedTargets = $state<Record<string, string>>({});
	let previewGroupKey = $state<string | null>(null);
	let previews = $state<TagNormalizationFilePreview[]>([]);
	let isBusy = $state(false);
	let healthPrefs = $state<VaultHealthPreferences>(
		untrack(() => resolveVaultHealthPreferences(plugin.settings?.vaultHealth)),
	);
	let newRequiredKeyInput = $state("");

	/** 필수 프론트매터 키 설정을 저장하고 스토어 동기화 후 재스캔합니다. */
	async function persistHealthPrefs(next: VaultHealthPreferences): Promise<void> {
		const resolved = resolveVaultHealthPreferences(next);
		healthPrefs = resolved;
		if (plugin.settings) {
			plugin.settings.vaultHealth = { ...resolved };
			if (typeof plugin.saveSettings === "function") {
				try {
					await plugin.saveSettings();
					syncSettingsStore(plugin.settings);
				} catch (err) {
					debugLogger.logError(
						"health",
						normalizeError(err, "Vault health settings save failed"),
					);
				}
			}
		}
		onRescan();
	}

	function handleAddRequiredKey(): void {
		const key = newRequiredKeyInput.trim();
		newRequiredKeyInput = "";
		if (!key) return;
		if (healthPrefs.requiredFrontmatterKeys.includes(key)) return;
		void persistHealthPrefs({
			...healthPrefs,
			requiredFrontmatterKeys: [...healthPrefs.requiredFrontmatterKeys, key],
		});
	}

	function handleRemoveRequiredKey(key: string): void {
		void persistHealthPrefs({
			...healthPrefs,
			requiredFrontmatterKeys: healthPrefs.requiredFrontmatterKeys.filter((k) => k !== key),
		});
	}

	function getTargetTag(group: TagFragmentGroup): string {
		return selectedTargets[group.canonicalKey] ?? group.recommendedTag;
	}

	function selectVariant(canonicalKey: string, tag: string): void {
		selectedTargets = { ...selectedTargets, [canonicalKey]: tag };
		if (previewGroupKey === canonicalKey) {
			previewGroupKey = null;
			previews = [];
		}
	}

	async function handlePreview(group: TagFragmentGroup): Promise<void> {
		if (isBusy) return;
		isBusy = true;
		try {
			const target = getTargetTag(group);
			const nextPreviews = await previewTagNormalization(plugin.app, group, target);
			if (nextPreviews.length === 0) {
				new Notice($tStore("vaultHealth.tagNoChangesNotice"));
				previewGroupKey = null;
				previews = [];
				return;
			}
			previewGroupKey = group.canonicalKey;
			previews = nextPreviews;
		} catch (err) {
			debugLogger.logError("health", normalizeError(err, `Tag preview failed: ${err}`));
			new Notice(String(err));
		} finally {
			isBusy = false;
		}
	}

	async function handleApplyNormalize(group: TagFragmentGroup): Promise<void> {
		if (!$isProHealth) {
			requestProUpgrade(plugin.app, {
				focusFeature: "vault-health",
				reasonMessage: $tStore("vaultHealth.proLockedReason"),
			});
			return;
		}
		if (isBusy) return;
		isBusy = true;
		try {
			const target = getTargetTag(group);
			const filePreviews =
				previewGroupKey === group.canonicalKey && previews.length > 0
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
			previewGroupKey = null;
			previews = [];
			onRescan();
		} catch (err) {
			debugLogger.logError("health", normalizeError(err, `Tag normalization failed: ${err}`));
			new Notice(String(err));
		} finally {
			isBusy = false;
		}
	}

	function handleOpenBatchFrontmatter(): void {
		if (!$isProHealth) {
			requestProUpgrade(plugin.app, {
				focusFeature: "vault-health",
				reasonMessage: $tStore("vaultHealth.proLockedReason"),
			});
			return;
		}
		const ok = sendFrontmatterMissingToWorkspace();
		if (!ok) {
			new Notice($tStore("batchStudio.execution.alreadyRunningNotice"));
			return;
		}
		void activateMainView(plugin.app.workspace, BATCH_STUDIO_VIEW_TYPE);
	}

	function openNote(path: string): void {
		void openLinkTextSafely(plugin.app, path, "", false);
	}
</script>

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
		{#if tagFragments.length === 0}
			<div class="lumina-health-empty">
				<span class="lumina-health-empty__icon" use:icon={"check-circle"}></span>
				<p>{$tStore("vaultHealth.emptyCategory")}</p>
			</div>
		{:else}
			<div class="lumina-health-list">
				{#each tagFragments as group (group.canonicalKey)}
					{@const targetTag = getTargetTag(group)}
					<article class="lumina-health-item">
						<div class="lumina-health-item__top">
							<div class="lumina-health-tag-variants">
								{#each group.variants as variant (variant.tag)}
									<button
										type="button"
										class="lumina-health-variant-chip"
										class:is-selected={targetTag === variant.tag}
										title={$tStore("vaultHealth.tagCanonicalHint")}
										onclick={() => selectVariant(group.canonicalKey, variant.tag)}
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
									disabled={isBusy}
									onclick={() => void handlePreview(group)}
								>
									<span class="lumina-health-btn-icon" use:icon={"eye"}></span>
									<span>{$tStore("vaultHealth.tagPreviewBtn")}</span>
								</button>
								<button
									type="button"
									class="mod-cta lumina-health-btn"
									disabled={isBusy}
									onclick={() => void handleApplyNormalize(group)}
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
							<code>#{targetTag}</code>
							<span class="lumina-health-muted">({$tStore("vaultHealth.tagCanonicalHint")})</span>
						</div>

						{#if previewGroupKey === group.canonicalKey && previews.length > 0}
							<div class="lumina-health-diff-stack">
								{#each previews.slice(0, 5) as preview (preview.path)}
									<div class="lumina-health-diff-file">
										<div class="lumina-health-diff-file__path">{preview.path}</div>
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
				{/each}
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
						{$tStore("vaultHealth.addKeyBtn")}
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
				<button
					type="button"
					class="mod-cta lumina-health-btn"
					onclick={handleOpenBatchFrontmatter}
				>
					<span class="lumina-health-btn-icon" use:icon={"lumina-batch-studio"}></span>
					<span>{$tStore("vaultHealth.proFrontmatterFillBtn")}</span>
					{#if !$isProHealth}
						<span>🔒</span>
					{/if}
				</button>
			</div>

			<div class="lumina-health-list">
				{#each missingFrontmatter.slice(0, 100) as item (item.path)}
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
				{#if missingFrontmatter.length > 100}
					<div class="lumina-health-muted">
						{$tStore("vaultHealth.moreItemsCount", { count: missingFrontmatter.length - 100 })}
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
		gap: 8px;
		margin-top: 4px;
	}

	.lumina-health-diff-file__path {
		font-size: 11px;
		color: var(--text-muted);
		margin-bottom: 4px;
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
</style>
