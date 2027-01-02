<script lang="ts">
	import { tStore } from '../../../../shared/locales/index';
	import { iconAction } from '../../../../shared/utils/domUtils';
	import { extractFileName } from '../../../../shared/utils/fileUtils';
	import DiscoveryCard from '../DiscoveryCard.svelte';
	import type { SearchResult } from '../../../../shared/types/rag.types';
	import type { DiscoveryState, StagedNote } from '../../../../core/store/discoveryStore';

	let {
		discoveryState,
		isUpdating,
		stagedItems,
		alreadyLinkedPaths,
		hasActiveFilter = false,
		onInsertTag,
		onOpenFile,
		onInsertLink,
		onInsertLinksAsList,
		onOpenInSplit,
		onToggleStage,
		onOpenDuplicateHealth,
	} = $props<{
		discoveryState: DiscoveryState;
		isUpdating: boolean;
		stagedItems: StagedNote[];
		alreadyLinkedPaths?: ReadonlySet<string>;
		hasActiveFilter?: boolean;
		onInsertTag: (tag: string) => void;
		onOpenFile: (path: string, e?: MouseEvent) => void;
		onInsertLink: (path: string) => void;
		onInsertLinksAsList?: (paths: string[], asChecklist: boolean) => void;
		onOpenInSplit: (path: string) => void;
		onToggleStage: (result: SearchResult) => void;
		onOpenDuplicateHealth?: (path: string, sourcePath?: string, similarity?: number) => void;
	}>();

	let selectedPaths = $state<string[]>([]);
	let asChecklist = $state(false);
	let lastSelectionInitKey = '';

	const isAutoFillMode = $derived(
		(discoveryState.contextMode === 'moc' || discoveryState.contextMode === 'empty-note') &&
		discoveryState.similarNotes.length > 0
	);

	const allSelected = $derived(
		isAutoFillMode &&
		discoveryState.similarNotes.length > 0 &&
		discoveryState.similarNotes.every((r: SearchResult) => selectedPaths.includes(r.chunk.path))
	);

	const someSelected = $derived(
		isAutoFillMode && selectedPaths.length > 0 && !allSelected
	);

	// 파일 또는 후보 목록이 바뀔 때 아직 연결되지 않은 노트들을 기본 선택 상태로 초기화
	$effect(() => {
		const mode = discoveryState.contextMode ?? 'content';
		const notes: SearchResult[] = discoveryState.similarNotes;
		if ((mode !== 'moc' && mode !== 'empty-note') || notes.length === 0) {
			if (lastSelectionInitKey !== '') {
				lastSelectionInitKey = '';
				selectedPaths = [];
			}
			return;
		}
		const initKey = `${discoveryState.lastSearchedFilePath ?? ''}|${mode}|${notes.map((r: SearchResult) => r.chunk.path).join('|')}`;
		if (initKey !== lastSelectionInitKey) {
			lastSelectionInitKey = initKey;
			selectedPaths = notes
				.map((r: SearchResult) => r.chunk.path)
				.filter((p: string) => !alreadyLinkedPaths?.has(p));
		}
	});

	function toggleSelectPath(path: string): void {
		if (selectedPaths.includes(path)) {
			selectedPaths = selectedPaths.filter(p => p !== path);
		} else {
			selectedPaths = [...selectedPaths, path];
		}
	}

	function toggleSelectAll(): void {
		if (allSelected) {
			selectedPaths = [];
		} else {
			selectedPaths = discoveryState.similarNotes.map((r: SearchResult) => r.chunk.path);
		}
	}

	function handleBulkInsert(): void {
		if (selectedPaths.length === 0) return;
		onInsertLinksAsList?.(selectedPaths, asChecklist);
	}
</script>

<div class="lumina-discovery__context-view" class:is-updating={isUpdating}>
	<!-- 중복 노트 경고 -->
	{#if discoveryState.duplicateNote}
		{@const dupPath = discoveryState.duplicateNote.chunk.path}
		{@const dupSimilarity =
			discoveryState.duplicateNote.rawVectorScore ??
			discoveryState.duplicateNote.vectorScore ??
			discoveryState.duplicateNote.score}
		<div class="lumina-discovery__warning-box">
			<div class="lumina-discovery__warning-title">
				<span use:iconAction={"alert-triangle"} style="display: flex; align-items: center;"></span>
				<span>{$tStore('discovery.duplicateWarning')}</span>
			</div>
			<div
				class="lumina-discovery__warning-link"
				onclick={(e) => onOpenFile(dupPath, e)}
				onauxclick={(e) => { if (e.button === 1) onOpenFile(dupPath, e); }}
				role="button"
				tabindex="0"
				onkeydown={(e) => { if(e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onOpenFile(dupPath); } }}
			>
				[[{extractFileName(dupPath)}]]
			</div>
			{#if onOpenDuplicateHealth}
				<button
					type="button"
					class="lumina-discovery__warning-health-btn"
					onclick={() => onOpenDuplicateHealth(dupPath, discoveryState.activeFile?.path, dupSimilarity)}
				>
					{$tStore('discovery.duplicateOpenHealthBtn')}
				</button>
			{/if}
		</div>
	{/if}

	<!-- 추천 태그 -->
	{#if discoveryState.recommendedTags.length > 0}
		<div class="lumina-discovery__section">
			<div class="lumina-discovery__section-title">
				<span use:iconAction={"tags"}></span> {$tStore('discovery.recommendedTags')}
			</div>
			<div class="lumina-discovery__tags">
				{#each discoveryState.recommendedTags as tagObj}
					<button class="lumina-discovery__tag-chip" onclick={() => onInsertTag(tagObj.tag)}>
						{tagObj.tag} <span class="lumina-discovery__tag-score">({Math.round(tagObj.score * 100)}%)</span> +
					</button>
				{/each}
			</div>
		</div>
	{/if}

	<!-- 빈 노트/MOC 일괄 삽입 도구 패널 (목록과 분리된 독립 섹션) -->
	{#if isAutoFillMode}
		<div class="lumina-discovery__autofill-bar">
			<div class="lumina-discovery__autofill-header">
				<span class="lumina-discovery__autofill-title-group">
					<span class="lumina-discovery__autofill-icon-tile" use:iconAction={"list-plus"}></span>
					<span class="lumina-discovery__autofill-badge">
						{discoveryState.contextMode === 'moc'
							? $tStore('discovery.mocAutoFillBadge')
							: $tStore('discovery.emptyNoteTitleBadge')}
					</span>
				</span>
				<div
					class="lumina-discovery__format-segment"
					role="group"
					aria-label={$tStore('discovery.insertFormatLabel')}
				>
					<button
						type="button"
						class="lumina-discovery__format-btn"
						class:is-active={!asChecklist}
						aria-pressed={!asChecklist}
						title={$tStore('discovery.insertAsListTooltip')}
						onclick={() => { asChecklist = false; }}
					>
						<span class="lumina-discovery__format-icon" use:iconAction={"list"}></span>
						<span>{$tStore('discovery.insertAsList')}</span>
					</button>
					<button
						type="button"
						class="lumina-discovery__format-btn"
						class:is-active={asChecklist}
						aria-pressed={asChecklist}
						title={$tStore('discovery.insertAsChecklistTooltip')}
						onclick={() => { asChecklist = true; }}
					>
						<span class="lumina-discovery__format-icon" use:iconAction={"list-checks"}></span>
						<span>{$tStore('discovery.insertAsChecklist')}</span>
					</button>
				</div>
			</div>
			<p class="lumina-discovery__autofill-hint">
				{discoveryState.contextMode === 'moc'
					? $tStore('discovery.mocAutoFillHint')
					: $tStore('discovery.emptyNoteAutoFillHint')}
			</p>
			<div class="lumina-discovery__autofill-controls">
				<label
					class="lumina-discovery__select-all-check"
					title={allSelected ? $tStore('discovery.deselectAll') : $tStore('discovery.selectAll')}
				>
					<input
						type="checkbox"
						class="lumina-discovery__select-all-input"
						checked={allSelected}
						indeterminate={someSelected}
						onchange={toggleSelectAll}
					/>
					<span>
						{$tStore('discovery.selectedCount', {
							selected: selectedPaths.length,
							total: discoveryState.similarNotes.length,
						})}
					</span>
				</label>
				{#if onInsertLinksAsList}
					<button
						type="button"
						class="lumina-discovery__autofill-insert-btn"
						disabled={selectedPaths.length === 0}
						title={asChecklist
							? $tStore('discovery.insertAsChecklistTooltip')
							: $tStore('discovery.insertAsListTooltip')}
						onclick={handleBulkInsert}
					>
						<span class="lumina-discovery__autofill-insert-icon" use:iconAction={"plus"}></span>
						<span>
							{asChecklist
								? $tStore('discovery.insertSelectedChecklist', { count: selectedPaths.length })
								: $tStore('discovery.insertSelectedLinks', { count: selectedPaths.length })}
						</span>
					</button>
				{/if}
			</div>
		</div>
	{/if}

	<!-- 유사 문서 목록 -->
	{#if discoveryState.similarNotes.length > 0}
		<div class="lumina-discovery__section">
			<div class="lumina-discovery__section-title">
				<span class="lumina-discovery__section-title-main">
					<span use:iconAction={"network"}></span>
					<span>{$tStore('discovery.relatedNotes')}</span>
				</span>
				{#if hasActiveFilter}
					<span class="lumina-discovery__filter-badge">
						{$tStore('discovery.filterAppliedBadge')}
					</span>
				{/if}
			</div>
			<div class="lumina-discovery__results-list">
				{#each discoveryState.similarNotes as result (result.chunk.id)}
					<DiscoveryCard
						{result}
						isStaged={stagedItems.some(i => i.path === result.chunk.path)}
						selectable={isAutoFillMode}
						selected={selectedPaths.includes(result.chunk.path)}
						onToggleSelect={toggleSelectPath}
						onOpen={onOpenFile}
						onInsertLink={onInsertLink}
						onOpenInSplit={onOpenInSplit}
						onToggleStage={onToggleStage}
					/>
				{/each}
			</div>
		</div>
	{:else if discoveryState.activeFile}
		<div class="lumina-discovery__no-results lumina-discovery__empty">
			<span>{$tStore('discovery.noResults')}</span>
		</div>
	{:else}
		<div class="lumina-discovery__no-results lumina-discovery__empty">
			<span>{$tStore('discovery.noActiveFile')}</span>
		</div>
	{/if}
</div>

<style>
	.is-updating {
		opacity: 0.5;
		transition: opacity 0.2s ease;
	}

	.lumina-discovery__context-view {
		display: flex;
		flex-direction: column;
		gap: 14px;
	}

	.lumina-discovery__warning-box {
		background: rgba(var(--color-red-rgb), 0.1);
		border: 1px solid var(--color-red);
		padding: 12px;
		border-radius: 6px;
		color: var(--text-normal);
	}

	.lumina-discovery__warning-title {
		display: flex;
		align-items: center;
		gap: 6px;
		font-weight: 600;
		font-size: 13px;
		margin-bottom: 6px;
		color: var(--text-error);
	}

	.lumina-discovery__warning-link {
		font-size: 13px;
		cursor: pointer;
		text-decoration: underline;
		font-family: var(--font-monospace);
	}

	.lumina-discovery__warning-health-btn {
		margin-top: 8px;
		padding: 3px 8px;
		font-size: 11.5px;
		border-radius: 5px;
		border: 1px solid var(--background-modifier-border);
		background: var(--background-primary);
		color: var(--text-accent);
		cursor: pointer;
		height: auto;
	}

	.lumina-discovery__section {
		display: flex;
		flex-direction: column;
		gap: 12px;
	}

	.lumina-discovery__section-title {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 6px;
		font-size: 12px;
		font-weight: 700;
		color: var(--text-muted);
		text-transform: uppercase;
		letter-spacing: 0.5px;
	}

	.lumina-discovery__section-title-main {
		display: inline-flex;
		align-items: center;
		gap: 6px;
		min-width: 0;
	}

	.lumina-discovery__filter-badge {
		font-size: 10px;
		font-weight: 600;
		text-transform: none;
		letter-spacing: 0;
		color: var(--text-accent);
		background: color-mix(in srgb, var(--interactive-accent) 12%, transparent);
		border: 1px solid color-mix(in srgb, var(--interactive-accent) 28%, transparent);
		padding: 1px 6px;
		border-radius: 999px;
		white-space: nowrap;
		flex-shrink: 0;
	}

	.lumina-discovery__tags {
		display: flex;
		flex-wrap: wrap;
		gap: 6px;
	}

	.lumina-discovery__tag-chip {
		background: var(--background-secondary);
		border: 1px solid var(--background-modifier-border);
		padding: 4px 10px;
		border-radius: 12px;
		font-size: 11px;
		color: var(--text-normal);
		cursor: pointer;
		transition: all 0.2s ease;
		display: flex;
		align-items: center;
		gap: 4px;
	}

	.lumina-discovery__tag-chip:hover {
		background: var(--interactive-accent);
		color: white;
		border-color: var(--interactive-accent);
	}

	.lumina-discovery__tag-score {
		opacity: 0.6;
		font-size: 10px;
	}

	.lumina-discovery__results-list {
		display: flex;
		flex-direction: column;
		gap: 12px;
	}

	.lumina-discovery__autofill-bar {
		display: flex;
		flex-direction: column;
		gap: 6px;
		padding: 8px 10px;
		border-radius: 7px;
		background: var(--background-primary);
		border: 1px solid var(--background-modifier-border);
		box-shadow: var(--shadow-s, 0 1px 2px rgba(0, 0, 0, 0.06));
	}

	.lumina-discovery__autofill-header {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		justify-content: space-between;
		gap: 6px;
	}

	.lumina-discovery__autofill-title-group {
		display: inline-flex;
		align-items: center;
		gap: 6px;
		min-width: 0;
	}

	.lumina-discovery__autofill-icon-tile {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		flex-shrink: 0;
		width: 20px;
		height: 20px;
		border-radius: 5px;
		background: var(--interactive-accent);
		color: var(--text-on-accent);
	}

	.lumina-discovery__autofill-icon-tile :global(svg) {
		width: 12px;
		height: 12px;
	}

	.lumina-discovery__autofill-badge {
		font-size: 12px;
		font-weight: 700;
		color: var(--text-normal);
		line-height: 1.2;
	}

	.lumina-discovery__autofill-hint {
		margin: 0;
		font-size: 10.5px;
		line-height: 1.3;
		color: var(--text-muted);
	}

	.lumina-discovery__autofill-controls {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		justify-content: space-between;
		gap: 6px;
		padding-top: 6px;
		border-top: 1px solid var(--background-modifier-border);
	}

	.lumina-discovery__format-segment {
		display: inline-flex;
		align-items: center;
		gap: 2px;
		padding: 2px;
		border-radius: 6px;
		background: var(--background-secondary);
		border: 1px solid var(--background-modifier-border);
	}

	.lumina-discovery__format-btn {
		display: inline-flex;
		align-items: center;
		gap: 4px;
		padding: 2px 7px;
		font-size: 11px;
		line-height: 1.3;
		height: auto;
		border: none;
		border-radius: 4px;
		background: transparent;
		color: var(--text-muted);
		box-shadow: none;
		cursor: pointer;
		white-space: nowrap;
		transition: background-color 0.15s ease, color 0.15s ease;
	}

	.lumina-discovery__format-btn:hover:not(.is-active) {
		color: var(--text-normal);
		background: var(--background-modifier-hover);
	}

	.lumina-discovery__format-btn.is-active {
		background: color-mix(in srgb, var(--interactive-accent) 16%, transparent);
		color: var(--text-accent);
		font-weight: 600;
	}

	.lumina-discovery__format-icon {
		display: inline-flex;
		align-items: center;
		flex-shrink: 0;
	}

	.lumina-discovery__format-icon :global(svg) {
		width: 12px;
		height: 12px;
	}

	.lumina-discovery__select-all-check {
		display: inline-flex;
		align-items: center;
		gap: 6px;
		font-size: 11.5px;
		color: var(--text-muted);
		cursor: pointer;
		user-select: none;
	}

	.lumina-discovery__select-all-check:hover {
		color: var(--text-normal);
	}

	.lumina-discovery__select-all-input {
		margin: 0;
		cursor: pointer;
		accent-color: var(--interactive-accent);
	}

	.lumina-discovery__autofill-insert-btn {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		gap: 4px;
		margin-left: auto;
		width: auto;
		padding: 4px 10px;
		font-size: 11px;
		font-weight: 600;
		height: auto;
		border-radius: 5px;
		border: none;
		background: var(--interactive-accent);
		color: var(--text-on-accent);
		cursor: pointer;
		white-space: nowrap;
		box-shadow: none;
		transition: background-color 0.15s ease, opacity 0.15s ease;
	}

	.lumina-discovery__autofill-insert-icon {
		display: inline-flex;
		align-items: center;
		flex-shrink: 0;
	}

	.lumina-discovery__autofill-insert-icon :global(svg) {
		width: 12px;
		height: 12px;
	}

	.lumina-discovery__autofill-insert-btn:hover:not(:disabled) {
		background: var(--interactive-accent-hover);
	}

	.lumina-discovery__autofill-insert-btn:disabled {
		opacity: 0.45;
		cursor: not-allowed;
	}

	:global(body.is-mobile) .lumina-discovery__format-btn,
	:global(body.is-mobile) .lumina-discovery__autofill-insert-btn {
		min-height: 28px;
		padding-inline: 10px;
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
</style>
