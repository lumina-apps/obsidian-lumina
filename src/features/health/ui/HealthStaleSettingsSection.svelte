<script lang="ts">
	import { untrack } from "svelte";
	import type LuminaPlugin from "../../../main";
	import { settingsStore } from "../../../core/store/settingsStore";
	import { tStore } from "../../../shared/locales/index";
	import {
		resolveVaultHealthPreferences,
		type VaultHealthPreferences,
	} from "../../../shared/types/health.types";
	import BatchFolderSelect from "../../../shared/ui/BatchFolderSelect.svelte";
	import {
		clampStaleTaskDays,
		computeAddedInboxFolder,
		computeRemovedInboxFolder,
		persistVaultHealthPreferences,
	} from "../staleTasksHelper";

	let {
		plugin,
		vaultFolders,
		showInboxFolders = true,
		onRescan,
	}: {
		plugin: LuminaPlugin;
		vaultFolders: string[];
		showInboxFolders?: boolean;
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
	let staleDaysDraft = $state<number>(
		untrack(() =>
			resolveVaultHealthPreferences(plugin.settings?.vaultHealth ?? $settingsStore?.vaultHealth)
				.staleTaskDays,
		),
	);
	let inboxFolderInput = $state("");

	// 외부 또는 타 뷰에서 staleTaskDays가 변경되면 입력 드래프트를 동기화합니다.
	$effect(() => {
		staleDaysDraft = healthPrefs.staleTaskDays;
	});

	const availableInboxFolders = $derived.by(() => {
		const configured = new Set(healthPrefs.inboxFolders);
		return vaultFolders.filter((f) => !configured.has(f));
	});

	/** 변경된 건강검진 설정 필드만 병합 저장하고 즉시 재스캔을 트리거합니다. */
	async function persistHealthPatch(patch: Partial<VaultHealthPreferences>): Promise<void> {
		const resolved = await persistVaultHealthPreferences(plugin, patch);
		localPrefsTick++;
		staleDaysDraft = resolved.staleTaskDays;
		onRescan?.();
	}

	function handleStaleDaysCommit(): void {
		const nextDays = clampStaleTaskDays(staleDaysDraft, healthPrefs.staleTaskDays);
		if (nextDays === healthPrefs.staleTaskDays) {
			staleDaysDraft = nextDays;
			return;
		}
		void persistHealthPatch({ staleTaskDays: nextDays });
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
		<label class="lumina-health-settings-field" title={$tStore("vaultHealth.staleDaysBaseHint")}>
			<span>{$tStore("vaultHealth.staleDaysSettingLabel")}</span>
			<div class="lumina-health-days-input-wrap">
				<input
					type="number"
					class="lumina-health-number-input"
					min={1}
					max={3650}
					bind:value={staleDaysDraft}
					onchange={handleStaleDaysCommit}
				/>
				<span class="lumina-health-muted">{$tStore("vaultHealth.staleDaysUnit")}</span>
				<span class="lumina-health-muted">· {$tStore("vaultHealth.staleDaysBaseHint")}</span>
			</div>
		</label>

		{#if showInboxFolders}
			<div class="lumina-health-field">
				<span>{$tStore("vaultHealth.inboxFoldersSettingLabel")}</span>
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
		{/if}
	</div>

	{#if showInboxFolders}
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
	{/if}
</section>

<style>
	.lumina-health-action-box {
		max-width: 960px;
		width: 100%;
		margin: 0 auto;
		padding: 12px 14px;
		border-radius: 8px;
		border: 1px solid var(--background-modifier-border);
		background: var(--background-secondary);
		display: flex;
		flex-direction: column;
		gap: 10px;
	}

	.lumina-health-settings-row {
		display: flex;
		flex-wrap: wrap;
		align-items: flex-end;
		gap: 12px;
	}

	.lumina-health-settings-field {
		display: flex;
		flex-direction: column;
		gap: 4px;
		font-size: 11.5px;
		color: var(--text-muted);
	}

	.lumina-health-days-input-wrap {
		display: flex;
		align-items: center;
		gap: 6px;
	}

	.lumina-health-number-input {
		width: 78px;
		font-size: 12px;
	}

	.lumina-health-field {
		flex: 1 1 220px;
		display: flex;
		flex-direction: column;
		gap: 4px;
		font-size: 11.5px;
		color: var(--text-muted);
	}

	.lumina-health-inline-add {
		display: flex;
		align-items: center;
		gap: 6px;
	}

	.lumina-health-inline-add :global(.lumina-folder-select) {
		flex: 1;
		min-width: 0;
	}

	.lumina-health-btn {
		display: inline-flex;
		align-items: center;
		gap: 5px;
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
</style>
