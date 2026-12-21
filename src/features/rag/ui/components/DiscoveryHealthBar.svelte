<script lang="ts">
	import { onMount, untrack } from 'svelte';
	import type LuminaPlugin from '../../../../main';
	import { settingsStore } from '../../../../core/store/settingsStore';
	import { healthStore, setHealthActiveTab } from '../../../../core/store/healthStore';
	import { activateMainView } from '../../../../core/views/viewHelper';
	import { VAULT_HEALTH_VIEW_TYPE } from '../../../../shared/constants/viewTypes';
	import { countVaultHealthQuickIssues } from '../../../../shared/utils/healthQuickUtils';
	import { resolveOrphanPreferences } from '../../../../shared/utils/orphanUtils';
	import { iconAction } from '../../../../shared/utils/domUtils';
	import { tStore } from '../../../../shared/locales/index';

	let {
		plugin,
		isActive,
		excludedPaths = [],
	}: {
		plugin: LuminaPlugin;
		isActive: boolean;
		excludedPaths?: string[];
	} = $props();

	let quickIssuesCount = $state(0);
	let orphanTimer: number | null = null;

	const cachedHealthReport = $derived($healthStore.report);
	const healthHasIssues = $derived(
		cachedHealthReport ? cachedHealthReport.totalIssues > 0 : quickIssuesCount > 0,
	);

	/** 볼트 건강검진 빠른 이슈 개수를 재계산합니다. */
	function refreshOrphanCount(): void {
		const prefs = resolveOrphanPreferences(plugin.settings?.orphanNotes);
		const summary = countVaultHealthQuickIssues(plugin.app, {
			mode: prefs.mode,
			gracePeriodDays: prefs.gracePeriodDays,
			excludedPaths,
			ignoredPaths: prefs.ignoredPaths,
			ignoredFolders: prefs.ignoredFolders,
			ignoredTags: prefs.ignoredTags,
		});
		quickIssuesCount = summary.totalQuickIssues;
	}

	/** 볼트/메타데이터 변경 이벤트 폭주 방지를 위한 디바운스 갱신입니다. */
	function scheduleOrphanCountRefresh(): void {
		if (orphanTimer !== null) window.clearTimeout(orphanTimer);
		orphanTimer = window.setTimeout(() => {
			orphanTimer = null;
			refreshOrphanCount();
		}, 300);
	}

	/** 볼트 건강검진 개요 탭으로 이동합니다. */
	function openOrphanManager(): void {
		setHealthActiveTab('overview');
		void activateMainView(plugin.app.workspace, VAULT_HEALTH_VIEW_TYPE);
	}

	onMount(() => {
		refreshOrphanCount();
		const vaultRefs = [
			plugin.app.vault?.on?.('create', scheduleOrphanCountRefresh),
			plugin.app.vault?.on?.('delete', scheduleOrphanCountRefresh),
			plugin.app.vault?.on?.('rename', scheduleOrphanCountRefresh),
		].filter((r): r is NonNullable<typeof r> => Boolean(r));
		const metaRef = plugin.app.metadataCache?.on?.('changed', scheduleOrphanCountRefresh);

		return () => {
			if (orphanTimer !== null) {
				window.clearTimeout(orphanTimer);
				orphanTimer = null;
			}
			for (const ref of vaultRefs) {
				plugin.app.vault?.offref?.(ref);
			}
			if (metaRef) {
				plugin.app.metadataCache?.offref?.(metaRef);
			}
		};
	});

	$effect(() => {
		const active = isActive;
		void $settingsStore?.orphanNotes;
		if (active) {
			untrack(() => {
				refreshOrphanCount();
			});
		}
	});
</script>

<button
	type="button"
	class="lumina-discovery__orphan-bar"
	class:has-orphans={healthHasIssues}
	onclick={openOrphanManager}
>
	<span class="lumina-discovery__orphan-bar-left">
		<span
			class="lumina-discovery__orphan-icon"
			use:iconAction={healthHasIssues ? 'lumina-vault-health' : 'check'}
		></span>
		<span>
			{#if cachedHealthReport}
				{$tStore('discovery.healthBarScore', {
					score: cachedHealthReport.score,
					count: cachedHealthReport.totalIssues,
				})}
			{:else if quickIssuesCount > 0}
				{$tStore('discovery.healthBarQuick', { count: quickIssuesCount })}
			{:else}
				{$tStore('discovery.healthBarClean')}
			{/if}
		</span>
	</span>
	<span class="lumina-discovery__orphan-cta">
		{$tStore('discovery.healthBarAction')} →
	</span>
</button>

<style>
	.lumina-discovery__orphan-bar {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 8px;
		width: 100%;
		min-height: 28px;
		padding: 4px 10px;
		border: none;
		border-bottom: 1px solid var(--background-modifier-border);
		border-radius: 0;
		background: var(--background-secondary);
		color: var(--text-muted);
		font-size: 11.5px;
		cursor: pointer;
		flex-shrink: 0;
		text-align: left;
	}

	.lumina-discovery__orphan-bar.has-orphans {
		color: var(--text-normal);
	}

	.lumina-discovery__orphan-bar:hover {
		background: var(--background-modifier-hover);
	}

	.lumina-discovery__orphan-bar-left {
		display: inline-flex;
		align-items: center;
		gap: 5px;
		min-width: 0;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}

	.lumina-discovery__orphan-icon {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		flex-shrink: 0;
	}

	.lumina-discovery__orphan-icon :global(svg) {
		width: 14px;
		height: 14px;
	}

	.lumina-discovery__orphan-cta {
		font-weight: 600;
		color: var(--text-accent);
		white-space: nowrap;
	}

	:global(body.is-mobile) .lumina-discovery__orphan-bar {
		min-height: 34px;
		padding: 6px 12px;
		font-size: 12.5px;
	}
</style>
