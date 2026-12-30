<script lang="ts">
	import type LuminaPlugin from "../../../main";
	import { settingsStore } from "../../../core/store/settingsStore";
	import { tStore } from "../../../shared/locales/index";
	import {
		resolveVaultHealthPreferences,
		type VaultHealthPreferences,
	} from "../../../shared/types/health.types";
	import BatchFolderSelect from "../../../shared/ui/BatchFolderSelect.svelte";
	import {
		computeAddedInboxFolder,
		computeRemovedInboxFolder,
		persistVaultHealthPreferences,
	} from "../staleTasksHelper";

	let {
		plugin,
		vaultFolders,
		onPrefsChanged,
		onRescan,
	}: {
		plugin: LuminaPlugin;
		vaultFolders: string[];
		onPrefsChanged?: () => void;
		onRescan?: (opts?: { waitForMetadata?: boolean }) => void;
	} = $props();

	let localPrefsTick = $state(0);
	const healthPrefs = $derived.by(() => {
		void localPrefsTick;
		void $settingsStore?.vaultHealth;
		return resolveVaultHealthPreferences(
			plugin.settings?.vaultHealth ?? $settingsStore?.vaultHealth,
		);
	});
	let inboxFolderInput = $state("");

	const availableInboxFolders = $derived.by(() => {
		const configured = new Set(healthPrefs.inboxFolders);
		return vaultFolders.filter((f) => !configured.has(f));
	});

	/** 변경된 추가 인박스 폴더 설정만 병합 저장하고 즉시 재스캔을 트리거합니다. */
	async function persistHealthPatch(patch: Partial<VaultHealthPreferences>): Promise<void> {
		await persistVaultHealthPreferences(plugin, patch);
		localPrefsTick++;
		onPrefsChanged?.();
		onRescan?.();
	}

	function handleAddInboxFolder(raw?: string): void {
		const source = raw ?? inboxFolderInput;
		inboxFolderInput = "";
		const { next, added } = computeAddedInboxFolder(healthPrefs, source);
		if (!added) return;
		void persistHealthPatch({ inboxFolders: next.inboxFolders });
	}

	function handleRemoveInboxFolder(folder: string): void {
		const next = computeRemovedInboxFolder(healthPrefs, folder);
		void persistHealthPatch({ inboxFolders: next.inboxFolders });
	}
</script>

<section class="lumina-health-action-box lumina-health-settings-box">
	<div class="lumina-health-settings-row">
		<span class="lumina-health-settings-label">
			{$tStore("vaultHealth.inboxFoldersSettingLabel")}
		</span>
		<div class="lumina-health-inline-add">
			<BatchFolderSelect
				folders={availableInboxFolders}
				value={inboxFolderInput}
				placeholder="Inbox"
				onChange={(val) => (inboxFolderInput = val)}
				onSelect={(selected) => handleAddInboxFolder(selected)}
				onEnter={() => handleAddInboxFolder()}
			/>
			{#if inboxFolderInput.trim()}
				<button
					type="button"
					class="lumina-health-btn"
					onclick={() => handleAddInboxFolder()}
				>
					{$tStore("common.add")}
				</button>
			{/if}
		</div>
	</div>

	{#if healthPrefs.inboxFolders.length > 0}
		<div class="lumina-health-chip-list">
			{#each healthPrefs.inboxFolders as folder (folder)}
				<span class="lumina-health-chip">
					<span>{folder}</span>
					<button
						type="button"
						class="lumina-health-chip__remove"
						onclick={() => handleRemoveInboxFolder(folder)}
						aria-label="Remove folder"
					>
						×
					</button>
				</span>
			{/each}
		</div>
	{/if}
	<div class="lumina-health-muted">{$tStore("vaultHealth.inboxFoldersAutoHint")}</div>
</section>

<style>
	.lumina-health-action-box {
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
		gap: 8px 12px;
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
		flex: 1 1 220px;
		max-width: 300px;
		min-width: 0;
	}

	.lumina-health-inline-add :global(.lumina-folder-select) {
		flex: 1 1 0;
		min-width: 0;
	}

	.lumina-health-btn {
		display: inline-flex;
		align-items: center;
		gap: 5px;
		flex-shrink: 0;
		white-space: nowrap;
		padding: 4px 10px;
		border-radius: 6px;
		font-size: 12px;
		cursor: pointer;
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

	.lumina-health-muted {
		font-size: 11.5px;
		color: var(--text-muted);
	}

	@media (max-width: 520px) {
		.lumina-health-inline-add {
			max-width: 100%;
		}
	}

	:global(body.is-mobile) .lumina-health-inline-add {
		max-width: 100%;
	}
</style>
