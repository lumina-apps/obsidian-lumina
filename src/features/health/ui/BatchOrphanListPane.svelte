<script lang="ts">
	import type { MocGroupBy } from "../../../core/mcp/server/handlers/utils/mocUtils";
	import { tStore } from "../../../shared/locales/index";
	import type { OrphanNoteItem } from "../../../shared/types/orphan.types";
	import { icon } from "../../../shared/utils/iconAction";

	let {
		items,
		totalMarkdown,
		isScanning,
		selectedPath,
		checkedSet,
		selectedCount,
		allVisibleChecked,
		isProBatch,
		isProcessingAction,
		confirmBulkTrash = $bindable(),
		mocFormOpen,
		mocPathInput = $bindable(),
		mocTitleInput = $bindable(),
		mocGroupBy = $bindable(),
		formatDate,
		formatSize,
		onToggleSelectAllVisible,
		onToggleChecked,
		onSelectItem,
		onBulkLink,
		onBulkArchive,
		onOpenMocForm,
		onRequestBulkTrashConfirm,
		onConfirmBulkTrash,
		onCreateMoc,
	}: {
		items: OrphanNoteItem[];
		totalMarkdown: number;
		isScanning: boolean;
		selectedPath: string | null;
		checkedSet: Set<string>;
		selectedCount: number;
		allVisibleChecked: boolean;
		isProBatch: boolean;
		isProcessingAction: boolean;
		confirmBulkTrash: boolean;
		mocFormOpen: boolean;
		mocPathInput: string;
		mocTitleInput: string;
		mocGroupBy: MocGroupBy;
		formatDate: (ts: number) => string;
		formatSize: (bytes: number) => string;
		onToggleSelectAllVisible: () => void;
		onToggleChecked: (path: string) => void;
		onSelectItem: (path: string) => void;
		onBulkLink: () => Promise<void>;
		onBulkArchive: () => Promise<void>;
		onOpenMocForm: () => void;
		onRequestBulkTrashConfirm: () => void;
		onConfirmBulkTrash: () => Promise<void>;
		onCreateMoc: () => Promise<void>;
	} = $props();
</script>

<aside class="lumina-orphan-list-pane">
	<div class="lumina-orphan-list-header">
		<label class="lumina-orphan-check-pill">
			<input
				type="checkbox"
				checked={allVisibleChecked}
				onchange={onToggleSelectAllVisible}
			/>
			<span>
				{$tStore("batchStudio.orphans.summaryCount", {
					count: items.length,
					total: totalMarkdown,
				})}
			</span>
		</label>
		{#if selectedCount > 0}
			<span class="lumina-orphan-selected-badge">
				{$tStore("batchStudio.orphans.selectedBadge", { count: selectedCount })}
			</span>
		{/if}
	</div>

	<div class="lumina-orphan-list-scroll">
		{#if isScanning && items.length === 0}
			<div class="lumina-orphan-empty">
				<p>{$tStore("batchStudio.orphans.scanning")}</p>
			</div>
		{:else if items.length === 0}
			<div class="lumina-orphan-empty">
				<span class="lumina-orphan-empty__icon" use:icon={"check-circle-2"}></span>
				<p>{$tStore("batchStudio.orphans.emptyList")}</p>
			</div>
		{:else}
			{#each items as item (item.path)}
				<div
					class="lumina-orphan-item"
					class:is-active={selectedPath === item.path}
				>
					<input
						type="checkbox"
						checked={checkedSet.has(item.path)}
						onclick={(e) => e.stopPropagation()}
						onchange={() => onToggleChecked(item.path)}
						aria-label={item.basename}
					/>
					<button
						type="button"
						class="lumina-orphan-item__body"
						onclick={() => onSelectItem(item.path)}
					>
						<div class="lumina-orphan-item__title-row">
							<span class="lumina-orphan-item__title" title={item.basename}>
								{item.basename}
							</span>
							{#if item.isEmpty}
								<span class="lumina-orphan-pill is-warn">
									{$tStore("batchStudio.orphans.emptyBadge")}
								</span>
							{/if}
							{#if item.isIgnored}
								<span class="lumina-orphan-pill">
									{$tStore("batchStudio.orphans.ignoredBadge")}
								</span>
							{/if}
						</div>
						<div class="lumina-orphan-item__meta">
							<span class="lumina-orphan-item__folder" title={item.folder || "/"}>
								{item.folder || "/"}
							</span>
							<span class="lumina-orphan-item__meta-stat">· {formatDate(item.mtime)}</span>
							<span class="lumina-orphan-item__meta-stat">· {formatSize(item.size)}</span>
						</div>
					</button>
				</div>
			{/each}
		{/if}
	</div>

	<!-- 하단 일괄 작업 바 (Pro 잠금) -->
	<div class="lumina-orphan-bulk-bar">
		{#if confirmBulkTrash}
			<div class="lumina-orphan-confirm-row">
				<span>
					{$tStore("batchStudio.orphans.bulkTrashConfirm", { count: selectedCount })}
				</span>
				<button
					type="button"
					class="mod-warning"
					disabled={isProcessingAction}
					onclick={() => void onConfirmBulkTrash()}
				>
					{$tStore("batchStudio.orphans.confirmTrashBtn")}
				</button>
				<button type="button" onclick={() => (confirmBulkTrash = false)}>
					{$tStore("common.cancel")}
				</button>
			</div>
		{:else}
			<div class="lumina-orphan-bulk-actions">
				<button
					type="button"
					class="lumina-orphan-btn"
					class:is-locked={!isProBatch}
					disabled={selectedCount === 0 || isProcessingAction}
					title={$tStore("batchStudio.orphans.bulkLinkBtn")}
					onclick={() => void onBulkLink()}
				>
					<span class="lumina-orphan-icon" use:icon={"link"}></span>
					<span class="lumina-orphan-btn__label">{$tStore("batchStudio.orphans.bulkLinkBtn")}</span>
					{#if !isProBatch}<span class="lumina-orphan-btn__lock" aria-hidden="true">🔒</span>{/if}
				</button>

				<button
					type="button"
					class="lumina-orphan-btn"
					class:is-locked={!isProBatch}
					disabled={selectedCount === 0 || isProcessingAction}
					title={$tStore("batchStudio.orphans.bulkArchiveBtn")}
					onclick={() => void onBulkArchive()}
				>
					<span class="lumina-orphan-icon" use:icon={"archive"}></span>
					<span class="lumina-orphan-btn__label">{$tStore("batchStudio.orphans.bulkArchiveBtn")}</span>
					{#if !isProBatch}<span class="lumina-orphan-btn__lock" aria-hidden="true">🔒</span>{/if}
				</button>

				<button
					type="button"
					class="lumina-orphan-btn"
					class:is-locked={!isProBatch}
					disabled={selectedCount === 0 || isProcessingAction}
					title={$tStore("batchStudio.orphans.bulkMocBtn")}
					onclick={onOpenMocForm}
				>
					<span class="lumina-orphan-icon" use:icon={"list-tree"}></span>
					<span class="lumina-orphan-btn__label">{$tStore("batchStudio.orphans.bulkMocBtn")}</span>
					{#if !isProBatch}<span class="lumina-orphan-btn__lock" aria-hidden="true">🔒</span>{/if}
				</button>

				<button
					type="button"
					class="lumina-orphan-btn is-danger"
					class:is-locked={!isProBatch}
					disabled={selectedCount === 0 || isProcessingAction}
					title={$tStore("batchStudio.orphans.bulkTrashBtn")}
					onclick={onRequestBulkTrashConfirm}
				>
					<span class="lumina-orphan-icon" use:icon={"trash-2"}></span>
					<span class="lumina-orphan-btn__label">{$tStore("batchStudio.orphans.bulkTrashBtn")}</span>
					{#if !isProBatch}<span class="lumina-orphan-btn__lock" aria-hidden="true">🔒</span>{/if}
				</button>
			</div>
		{/if}

		{#if mocFormOpen && isProBatch}
			<div class="lumina-orphan-moc-form">
				<input
					type="text"
					class="lumina-orphan-input"
					placeholder={$tStore("batchStudio.orphans.mocPathPlaceholder")}
					bind:value={mocPathInput}
				/>
				<input
					type="text"
					class="lumina-orphan-input"
					placeholder={$tStore("batchStudio.orphans.mocTitlePlaceholder")}
					bind:value={mocTitleInput}
				/>
				<div class="lumina-orphan-moc-form__row">
					<select class="dropdown lumina-orphan-select" bind:value={mocGroupBy}>
						<option value="folder">{$tStore("batchStudio.orphans.mocGroupFolder")}</option>
						<option value="tag">{$tStore("batchStudio.orphans.mocGroupTag")}</option>
						<option value="none">{$tStore("batchStudio.orphans.mocGroupNone")}</option>
					</select>
					<button
						type="button"
						class="mod-cta"
						disabled={selectedCount === 0 || isProcessingAction}
						onclick={() => void onCreateMoc()}
					>
						{$tStore("batchStudio.orphans.mocCreateBtn")}
					</button>
				</div>
			</div>
		{/if}
	</div>
</aside>

<style>
	.lumina-orphan-list-pane {
		display: flex;
		flex-direction: column;
		border-right: 1px solid var(--background-modifier-border);
		background: var(--background-secondary);
		min-height: 0;
	}

	.lumina-orphan-list-header {
		display: flex;
		align-items: center;
		justify-content: space-between;
		padding: 8px 12px;
		border-bottom: 1px solid var(--background-modifier-border);
		flex-shrink: 0;
	}

	.lumina-orphan-check-pill {
		display: inline-flex;
		align-items: center;
		gap: 5px;
		font-size: 12px;
		color: var(--text-muted);
	}

	.lumina-orphan-selected-badge {
		font-size: 11px;
		font-weight: 600;
		color: var(--interactive-accent);
	}

	.lumina-orphan-list-scroll {
		flex: 1;
		overflow-y: auto;
		padding: 6px;
		display: flex;
		flex-direction: column;
		gap: 4px;
	}

	.lumina-orphan-item {
		display: flex;
		align-items: center;
		gap: 8px;
		padding: 6px 8px;
		border-radius: 6px;
		border: 1px solid transparent;
	}

	.lumina-orphan-item:hover {
		background: var(--background-modifier-hover);
	}

	.lumina-orphan-item.is-active {
		background: var(--background-primary);
		border-color: var(--interactive-accent);
	}

	.lumina-orphan-item input[type="checkbox"] {
		flex-shrink: 0;
		margin: 0;
	}

	/* 옵시디언 기본 button(inline-flex 가로 배치·중앙정렬·고정높이·그림자) 스타일을 초기화하고 2줄 세로 스택으로 정렬 */
	.lumina-orphan-item .lumina-orphan-item__body {
		display: flex;
		flex-direction: column;
		align-items: stretch;
		justify-content: center;
		gap: 2px;
		flex: 1;
		width: 100%;
		min-width: 0;
		height: auto;
		border: none;
		border-radius: 0;
		background: transparent;
		box-shadow: none;
		text-align: left;
		padding: 0;
		cursor: pointer;
		color: inherit;
		font-weight: normal;
		line-height: 1.35;
	}

	.lumina-orphan-item .lumina-orphan-item__body:hover,
	.lumina-orphan-item .lumina-orphan-item__body:active {
		background: transparent;
		box-shadow: none;
	}

	.lumina-orphan-item .lumina-orphan-item__body:focus-visible {
		outline: 2px solid var(--background-modifier-border-focus);
		outline-offset: 2px;
		border-radius: 4px;
	}

	.lumina-orphan-item__title-row {
		display: flex;
		align-items: center;
		justify-content: flex-start;
		gap: 6px;
		width: 100%;
		min-width: 0;
	}

	.lumina-orphan-item__title {
		flex: 0 1 auto;
		min-width: 0;
		font-size: 13px;
		font-weight: 500;
		text-align: left;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}

	.lumina-orphan-item__meta {
		display: flex;
		align-items: center;
		flex-wrap: nowrap;
		gap: 4px;
		width: 100%;
		min-width: 0;
		font-size: 11px;
		color: var(--text-muted);
		line-height: 1.3;
	}

	.lumina-orphan-item__folder {
		flex: 0 1 auto;
		min-width: 0;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}

	.lumina-orphan-item__meta-stat {
		flex-shrink: 0;
		white-space: nowrap;
	}

	.lumina-orphan-pill {
		flex-shrink: 0;
		white-space: nowrap;
		font-size: 10px;
		padding: 1px 6px;
		border-radius: 999px;
		background: var(--background-modifier-border);
		color: var(--text-muted);
	}

	.lumina-orphan-pill.is-warn {
		color: var(--text-warning);
	}

	.lumina-orphan-bulk-bar {
		padding: 8px 10px;
		border-top: 1px solid var(--background-modifier-border);
		background: var(--background-primary);
		display: flex;
		flex-direction: column;
		gap: 8px;
		flex-shrink: 0;
	}

	.lumina-orphan-bulk-actions {
		display: grid;
		grid-template-columns: repeat(2, minmax(0, 1fr));
		gap: 6px;
	}

	.lumina-orphan-confirm-row {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 6px;
	}

	.lumina-orphan-btn {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		gap: 5px;
		width: 100%;
		min-width: 0;
		padding: 6px 8px;
		font-size: 12px;
		border-radius: 6px;
		border: 1px solid var(--background-modifier-border);
		background: var(--background-secondary);
		color: var(--text-normal);
		cursor: pointer;
	}

	.lumina-orphan-btn:disabled {
		opacity: 0.55;
		cursor: not-allowed;
	}

	.lumina-orphan-icon {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		flex-shrink: 0;
		width: 14px;
		height: 14px;
	}

	.lumina-orphan-icon :global(svg) {
		width: 14px;
		height: 14px;
	}

	.lumina-orphan-btn__label {
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
		min-width: 0;
	}

	.lumina-orphan-btn__lock {
		flex-shrink: 0;
		font-size: 11px;
		line-height: 1;
	}

	.lumina-orphan-btn.is-locked {
		opacity: 0.78;
	}

	.lumina-orphan-btn.is-danger {
		color: var(--text-error);
	}

	.lumina-orphan-input {
		min-width: 0;
		padding: 5px 8px;
		font-size: 12px;
		border: 1px solid var(--background-modifier-border);
		border-radius: 6px;
		background: var(--background-primary);
		color: var(--text-normal);
	}

	/* Obsidian 네이티브 select.dropdown의 쉐브론 아이콘(background-image)을 유지하면서 드롭다운 외형을 명확히 표시 */
	select.lumina-orphan-select {
		box-sizing: border-box;
		min-width: 0;
		height: 32px;
		padding-block: 0;
		padding-inline: 10px 28px;
		font-size: 12px;
		line-height: 1.2;
		border: 1px solid var(--background-modifier-border);
		border-radius: 6px;
		background-color: var(--background-primary);
		color: var(--text-normal);
		box-shadow: none;
		text-overflow: ellipsis;
		cursor: pointer;
		transition: border-color 0.15s ease, background-color 0.15s ease;
	}

	select.lumina-orphan-select:hover:not(:disabled) {
		border-color: var(--background-modifier-border-hover);
		background-color: var(--background-primary-alt);
	}

	select.lumina-orphan-select:focus-visible {
		outline: none;
		border-color: var(--interactive-accent);
		box-shadow: 0 0 0 2px color-mix(in srgb, var(--interactive-accent) 20%, transparent);
	}

	select.lumina-orphan-select:disabled {
		opacity: 0.55;
		cursor: not-allowed;
	}

	.lumina-orphan-moc-form {
		display: flex;
		flex-direction: column;
		gap: 6px;
		padding-top: 6px;
		border-top: 1px dashed var(--background-modifier-border);
	}

	.lumina-orphan-moc-form .lumina-orphan-input {
		width: 100%;
	}

	.lumina-orphan-moc-form__row {
		display: flex;
		gap: 6px;
		justify-content: space-between;
	}

	.lumina-orphan-empty {
		display: flex;
		flex-direction: column;
		align-items: center;
		justify-content: center;
		text-align: center;
		padding: 28px 16px;
		color: var(--text-muted);
		gap: 8px;
	}

	.lumina-orphan-empty__icon {
		width: 24px;
		height: 24px;
	}

	:global(body.is-mobile) .lumina-orphan-input {
		height: auto;
		min-height: 28px;
		padding-top: 3px;
		padding-bottom: 3px;
	}

	:global(body.is-mobile) select.lumina-orphan-select {
		max-width: 100%;
		height: auto;
		min-height: 34px;
		padding-block: 3px;
		font-size: 14px;
	}

	:global(body.is-mobile) .lumina-orphan-btn {
		height: auto;
		min-height: 32px;
		padding: 5px 8px;
		line-height: 1.2;
		box-shadow: none;
	}
</style>
