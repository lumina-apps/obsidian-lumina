<script lang="ts">
	import DiscoveryCard from '../DiscoveryCard.svelte';
	import type { SearchResult } from '../../../../shared/types/rag.types';
	import type { StagedNote } from '../../../../core/store/discoveryStore';
	import { tStore } from '../../../../shared/locales/index';
	import { iconAction } from '../../../../shared/utils/domUtils';

	let {
		searchResults,
		searchQuery,
		isSearching,
		stagedItems,
		hasActiveFilter = false,
		onOpenFile,
		onInsertLink,
		onOpenInSplit,
		onToggleStage,
		onClearSearch,
	}: {
		searchResults: SearchResult[];
		searchQuery: string;
		isSearching: boolean;
		stagedItems: StagedNote[];
		hasActiveFilter?: boolean;
		onOpenFile: (path: string, e?: MouseEvent) => void;
		onInsertLink: (path: string) => void;
		onOpenInSplit: (path: string) => void;
		onToggleStage: (result: SearchResult) => void;
		onClearSearch?: () => void;
	} = $props();
</script>

<div class="lumina-discovery__search-results" class:is-updating={isSearching}>
	<!-- 볼트 전체 시맨틱 검색 모드 헤더 -->
	<div class="lumina-discovery__mode-bar">
		<div class="lumina-discovery__mode-bar-title">
			<span class="lumina-discovery__mode-bar-icon" use:iconAction={'search'}></span>
			<span>{$tStore('discovery.searchResultsHeader', { count: searchResults.length })}</span>
			{#if hasActiveFilter}
				<span class="lumina-discovery__mode-filter-badge">
					{$tStore('discovery.filterAppliedBadge')}
				</span>
			{/if}
		</div>
		{#if onClearSearch}
			<button
				type="button"
				class="lumina-discovery__mode-back-btn"
				onclick={onClearSearch}
			>
				<span class="lumina-discovery__mode-back-icon" use:iconAction={'arrow-left'}></span>
				<span>{$tStore('discovery.backToRelated')}</span>
			</button>
		{/if}
	</div>

	{#if searchResults.length === 0}
		<div class="lumina-discovery__no-results lumina-discovery__empty">
			<span>{$tStore('common.noResults')}</span>
		</div>
	{:else}
		<div class="lumina-discovery__results-list">
			{#each searchResults as result (result.chunk.id)}
				<DiscoveryCard
					{result}
					{searchQuery}
					isStaged={stagedItems.some(i => i.path === result.chunk.path)}
					onOpen={onOpenFile}
					onInsertLink={onInsertLink}
					onOpenInSplit={onOpenInSplit}
					onToggleStage={onToggleStage}
				/>
			{/each}
		</div>
	{/if}
</div>

<style>
	.is-updating {
		opacity: 0.5;
		transition: opacity 0.2s ease;
	}

	.lumina-discovery__search-results {
		display: flex;
		flex-direction: column;
		gap: 10px;
	}

	.lumina-discovery__mode-bar {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		justify-content: space-between;
		gap: 6px;
		padding: 6px 8px;
		border-radius: 6px;
		background: color-mix(in srgb, var(--interactive-accent) 6%, var(--background-secondary));
		border: 1px solid color-mix(in srgb, var(--interactive-accent) 22%, var(--background-modifier-border));
	}

	.lumina-discovery__mode-bar-title {
		display: inline-flex;
		align-items: center;
		gap: 5px;
		font-size: 11.5px;
		font-weight: 600;
		color: var(--text-normal);
		min-width: 0;
	}

	.lumina-discovery__mode-bar-icon {
		display: inline-flex;
		align-items: center;
		color: var(--text-accent);
		flex-shrink: 0;
	}

	.lumina-discovery__mode-bar-icon :global(svg) {
		width: 13px;
		height: 13px;
	}

	.lumina-discovery__mode-filter-badge {
		font-size: 10px;
		font-weight: 600;
		color: var(--text-accent);
		background: color-mix(in srgb, var(--interactive-accent) 14%, transparent);
		padding: 1px 6px;
		border-radius: 999px;
		white-space: nowrap;
	}

	.lumina-discovery__mode-back-btn {
		display: inline-flex;
		align-items: center;
		gap: 4px;
		padding: 2px 7px;
		font-size: 11px;
		font-weight: 500;
		height: auto;
		border-radius: 4px;
		border: 1px solid var(--background-modifier-border);
		background: var(--background-primary);
		color: var(--text-muted);
		box-shadow: none;
		cursor: pointer;
		white-space: nowrap;
		transition: color 0.15s ease, background-color 0.15s ease, border-color 0.15s ease;
	}

	.lumina-discovery__mode-back-btn:hover {
		color: var(--text-normal);
		background: var(--background-modifier-hover);
		border-color: var(--interactive-accent);
	}

	.lumina-discovery__mode-back-icon {
		display: inline-flex;
		align-items: center;
		flex-shrink: 0;
	}

	.lumina-discovery__mode-back-icon :global(svg) {
		width: 11px;
		height: 11px;
	}

	.lumina-discovery__results-list {
		display: flex;
		flex-direction: column;
		gap: 12px;
	}

	.lumina-discovery__no-results {
		display: flex;
		align-items: center;
		justify-content: center;
		color: var(--text-muted);
		font-size: 13px;
		gap: 8px;
		padding: 20px 0;
	}

	:global(body.is-mobile) .lumina-discovery__mode-back-btn {
		min-height: 28px;
		padding: 3px 9px;
		font-size: 11.5px;
	}
</style>
