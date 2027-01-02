<script lang="ts">
	import { onMount, untrack } from 'svelte';
	import type LuminaPlugin from '../../../../main';
	import { activeProjectId } from '../../../../core/store/projectStore';
	import { settingsStore } from '../../../../core/store/settingsStore';
	import { healthStore, setHealthActiveTab } from '../../../../core/store/healthStore';
	import { activateMainView } from '../../../../core/views/viewHelper';
	import { VAULT_HEALTH_VIEW_TYPE } from '../../../../shared/constants/viewTypes';
	import {
		countVaultHealthQuickIssues,
		type VaultHealthQuickSummary,
	} from '../../../../shared/utils/healthQuickUtils';
	import { calculateHealthScore } from '../../../../shared/utils/healthScoreUtils';
	import {
		resolveEffectiveHealthIgnoredFolders,
		resolveOrphanPreferences,
	} from '../../../../shared/utils/orphanUtils';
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

	let quickSummary = $state<VaultHealthQuickSummary>({
		orphanCount: 0,
		brokenLinkCount: 0,
		totalQuickIssues: 0,
	});
	let baselineQuickSummary = $state<VaultHealthQuickSummary | null>(null);
	let lastReportKey = '';
	let orphanTimer: number | null = null;

	const normalizedProjectId = $derived(
		($activeProjectId ?? '').trim().replace(/[^a-zA-Z0-9_-]/g, '_'),
	);

	// 현재 활성 프로젝트와 일치하는 캐시 리포트만 사용 (불일치 시 경량 실시간 집계로 폴백)
	const effectiveReport = $derived.by(() => {
		const hs = $healthStore;
		if (!hs.report) return null;
		if (hs.reportProjectId !== null && hs.reportProjectId !== normalizedProjectId) {
			return null;
		}
		return hs.report;
	});

	// 리포트가 새로 채워지거나 재스캔된 시점의 경량 지표를 기준선으로 저장
	$effect(() => {
		const rep = effectiveReport;
		const key = rep ? `${rep.scannedAt}:${rep.totalIssues}` : '';
		if (key === lastReportKey) return;
		lastReportKey = key;
		baselineQuickSummary = rep ? untrack(() => ({ ...quickSummary })) : null;
	});

	const liveHealthDisplay = $derived.by(() => {
		if (!effectiveReport) {
			return {
				score: null as number | null,
				totalIssues: quickSummary.totalQuickIssues,
				hasIssues: quickSummary.totalQuickIssues > 0,
			};
		}

		const orphanDelta = baselineQuickSummary
			? quickSummary.orphanCount - baselineQuickSummary.orphanCount
			: 0;
		const brokenDelta = baselineQuickSummary
			? quickSummary.brokenLinkCount - baselineQuickSummary.brokenLinkCount
			: 0;
		const totalIssues = Math.max(0, effectiveReport.totalIssues + orphanDelta + brokenDelta);

		let score = effectiveReport.score;
		if (orphanDelta !== 0 || brokenDelta !== 0) {
			const nextOrphans = Math.max(0, effectiveReport.orphans.length + orphanDelta);
			const nextBroken = Math.max(0, effectiveReport.brokenLinks.length + brokenDelta);
			const tagHygieneCount =
				effectiveReport.tagFragments.length + effectiveReport.missingFrontmatter.length;
			score = calculateHealthScore(
				effectiveReport.totalMarkdown,
				{
					duplicates: effectiveReport.duplicates.length,
					orphans: nextOrphans,
					brokenLinks: nextBroken,
					tagHygiene: tagHygieneCount,
					staleTasks: effectiveReport.staleTasks.length,
				},
				effectiveReport.ragAvailable,
			).score;
		}

		return {
			score,
			totalIssues,
			hasIssues: totalIssues > 0,
		};
	});

	const healthHasIssues = $derived(liveHealthDisplay.hasIssues);

	/** 볼트 건강검진 빠른 이슈 개수를 재계산합니다. */
	function refreshOrphanCount(): void {
		const prefs = resolveOrphanPreferences(plugin.settings?.orphanNotes);
		quickSummary = countVaultHealthQuickIssues(plugin.app, {
			mode: prefs.mode,
			gracePeriodDays: prefs.gracePeriodDays,
			excludedPaths,
			ignoredPaths: prefs.ignoredPaths,
			ignoredFolders: resolveEffectiveHealthIgnoredFolders(prefs),
			ignoredTags: prefs.ignoredTags,
		});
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
			{#if effectiveReport && liveHealthDisplay.score !== null}
				{$tStore('discovery.healthBarScore', {
					score: liveHealthDisplay.score,
					count: liveHealthDisplay.totalIssues,
				})}
			{:else if liveHealthDisplay.totalIssues > 0}
				{$tStore('discovery.healthBarQuick', { count: liveHealthDisplay.totalIssues })}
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
		min-height: 30px;
		padding: 5px 10px;
		border: none;
		border-bottom: 1px solid var(--background-modifier-border);
		border-radius: 0;
		background: var(--background-secondary-alt, var(--background-secondary));
		color: var(--text-muted);
		font-size: 11.5px;
		cursor: pointer;
		flex-shrink: 0;
		text-align: left;
		box-shadow: none;
		transition: background-color 0.15s ease;
	}

	.lumina-discovery__orphan-bar.has-orphans {
		background: color-mix(in srgb, var(--color-orange, var(--interactive-accent)) 8%, var(--background-secondary));
		color: var(--text-normal);
	}

	.lumina-discovery__orphan-bar:hover {
		background: var(--background-modifier-hover);
	}

	.lumina-discovery__orphan-bar.has-orphans:hover {
		background: color-mix(in srgb, var(--color-orange, var(--interactive-accent)) 14%, var(--background-secondary));
	}

	.lumina-discovery__orphan-bar-left {
		display: inline-flex;
		align-items: center;
		gap: 6px;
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
		color: var(--text-muted);
	}

	.lumina-discovery__orphan-bar.has-orphans .lumina-discovery__orphan-icon {
		color: var(--text-warning, var(--text-accent));
	}

	.lumina-discovery__orphan-icon :global(svg) {
		width: 14px;
		height: 14px;
	}

	.lumina-discovery__orphan-cta {
		font-size: 11px;
		font-weight: 600;
		color: var(--text-accent);
		background: color-mix(in srgb, var(--interactive-accent) 12%, transparent);
		padding: 1px 7px;
		border-radius: 999px;
		white-space: nowrap;
		flex-shrink: 0;
	}

	:global(body.is-mobile) .lumina-discovery__orphan-bar {
		min-height: 36px;
		padding: 6px 12px;
		font-size: 12.5px;
	}

	:global(body.is-mobile) .lumina-discovery__orphan-cta {
		font-size: 11.5px;
		padding: 2px 8px;
	}
</style>
