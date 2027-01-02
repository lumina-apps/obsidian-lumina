<script lang="ts">
	import { tStore } from "../../../shared/locales/index";
	import type {
		OrphanDetectionMode,
		OrphanNotesPreferences,
		OrphanSortKey,
	} from "../../../shared/types/orphan.types";
	import { icon } from "../../../shared/utils/iconAction";
	import BatchFolderSelect from "../../../shared/ui/BatchFolderSelect.svelte";
	import BatchTagSelect from "../../../shared/ui/BatchTagSelect.svelte";

	let {
		prefs,
		emptyOnly = $bindable(),
		showIgnored = $bindable(),
		folderFilter = $bindable(),
		searchQuery = $bindable(),
		sortBy = $bindable(),
		excludePanelOpen = $bindable(),
		excludeFolderInput = $bindable(),
		excludeTagInput = $bindable(),
		mobileFiltersOpen = $bindable(),
		isCompactMobile,
		activeMobileFilterCount,
		excludeRuleCount,
		ignoredCount,
		isScanning,
		vaultFolders,
		availableExcludeFolders,
		availableExcludeTags,
		normalizeExcludeTag,
		onModeChange,
		onGraceDaysChange,
		onCanvasToggle,
		onScan,
		onAddIgnoredFolder,
		onRemoveIgnoredFolder,
		onAddIgnoredTag,
		onRemoveIgnoredTag,
		onSendToWorkspace,
	}: {
		prefs: OrphanNotesPreferences;
		emptyOnly: boolean;
		showIgnored: boolean;
		folderFilter: string;
		searchQuery: string;
		sortBy: OrphanSortKey;
		excludePanelOpen: boolean;
		excludeFolderInput: string;
		excludeTagInput: string;
		mobileFiltersOpen: boolean;
		isCompactMobile: boolean;
		activeMobileFilterCount: number;
		excludeRuleCount: number;
		ignoredCount: number;
		isScanning: boolean;
		vaultFolders: string[];
		availableExcludeFolders: string[];
		availableExcludeTags: string[];
		normalizeExcludeTag: (raw: string) => string;
		onModeChange: (mode: OrphanDetectionMode) => void;
		onGraceDaysChange: (val: number) => void;
		onCanvasToggle: (checked: boolean) => void;
		onScan: () => Promise<void>;
		onAddIgnoredFolder: (raw?: string) => Promise<void>;
		onRemoveIgnoredFolder: (folder: string) => Promise<void>;
		onAddIgnoredTag: (raw?: string) => Promise<void>;
		onRemoveIgnoredTag: (tag: string) => Promise<void>;
		onSendToWorkspace: () => void;
	} = $props();

	// 숫자 배지를 별도 pill로 강조하기 위해 라벨 끝의 "(숫자)" 접미사를 제거합니다.
	const showIgnoredBaseLabel = $derived(
		$tStore("batchStudio.orphans.showIgnoredLabel", { count: "" }).replace(/\s*\(\s*\)\s*$/, ""),
	);
</script>

<section class="lumina-orphan-toolbar" class:is-compact={isCompactMobile}>
	{#if !isCompactMobile || mobileFiltersOpen}
		<div class="lumina-orphan-toolbar__row">
			<div class="lumina-orphan-segmented">
				<button
					type="button"
					class:is-active={prefs.mode === "isolated"}
					title={$tStore("batchStudio.orphans.modeIsolatedTooltip")}
					onclick={() => onModeChange("isolated")}
				>
					{$tStore("batchStudio.orphans.modeIsolated")}
				</button>
				<button
					type="button"
					class:is-active={prefs.mode === "no-backlinks"}
					title={$tStore("batchStudio.orphans.modeNoBacklinksTooltip")}
					onclick={() => onModeChange("no-backlinks")}
				>
					{$tStore("batchStudio.orphans.modeNoBacklinks")}
				</button>
			</div>

			<label
				class="lumina-orphan-inline-field"
				title={$tStore("batchStudio.orphans.graceDaysTooltip")}
			>
				<span>{$tStore("batchStudio.orphans.graceDaysLabel")}</span>
				<input
					type="number"
					min="0"
					step="1"
					class="lumina-orphan-num-input"
					value={prefs.gracePeriodDays}
					onchange={(e) =>
						onGraceDaysChange(Number((e.currentTarget as HTMLInputElement).value))}
				/>
			</label>

			<label
				class="lumina-orphan-check-pill"
				title={$tStore("batchStudio.orphans.excludeCanvasTooltip")}
			>
				<input
					type="checkbox"
					checked={prefs.includeCanvasRefs}
					onchange={(e) => onCanvasToggle((e.currentTarget as HTMLInputElement).checked)}
				/>
				<span>{$tStore("batchStudio.orphans.excludeCanvasLabel")}</span>
			</label>

			<label class="lumina-orphan-check-pill">
				<input
					type="checkbox"
					checked={emptyOnly}
					onchange={(e) => {
						emptyOnly = (e.currentTarget as HTMLInputElement).checked;
						void onScan();
					}}
				/>
				<span>{$tStore("batchStudio.orphans.emptyOnlyLabel")}</span>
			</label>

			<label class="lumina-orphan-check-pill lumina-orphan-ignored-toggle">
				<input
					type="checkbox"
					checked={showIgnored}
					onchange={(e) => {
						showIgnored = (e.currentTarget as HTMLInputElement).checked;
						void onScan();
					}}
				/>
				<span>{showIgnoredBaseLabel}</span>
				<span class="lumina-orphan-pill" class:is-accent={ignoredCount > 0}>
					{ignoredCount}
				</span>
			</label>
		</div>
	{/if}

	<div class="lumina-orphan-toolbar__row">
		<input
			type="text"
			class="lumina-orphan-input"
			placeholder={$tStore("batchStudio.orphans.searchPlaceholder")}
			value={searchQuery}
			oninput={(e) => {
				searchQuery = (e.currentTarget as HTMLInputElement).value;
				void onScan();
			}}
		/>

		<div class="lumina-orphan-folder-wrap">
			<BatchFolderSelect
				folders={vaultFolders}
				inputClass="lumina-orphan-input"
				placeholder={$tStore("batchStudio.orphans.folderPlaceholder")}
				value={folderFilter}
				onChange={(val) => {
					folderFilter = val;
					void onScan();
				}}
			/>
		</div>

		<select
			class="dropdown lumina-orphan-select"
			value={sortBy}
			onchange={(e) => {
				sortBy = (e.currentTarget as HTMLSelectElement).value as OrphanSortKey;
				void onScan();
			}}
		>
			<option value="mtime-desc">{$tStore("batchStudio.orphans.sortMtimeDesc")}</option>
			<option value="mtime-asc">{$tStore("batchStudio.orphans.sortMtimeAsc")}</option>
			<option value="name-asc">{$tStore("batchStudio.orphans.sortNameAsc")}</option>
			<option value="size-asc">{$tStore("batchStudio.orphans.sortSizeAsc")}</option>
		</select>

		<button type="button" class="lumina-orphan-btn" onclick={() => void onScan()} disabled={isScanning}>
			<span class="lumina-orphan-icon" use:icon={"refresh-cw"}></span>
			<span>{$tStore("common.rescan")}</span>
		</button>

		{#if isCompactMobile}
			<button
				type="button"
				class="lumina-orphan-btn lumina-orphan-mobile-filter-toggle"
				class:is-active={mobileFiltersOpen}
				aria-expanded={mobileFiltersOpen}
				onclick={() => (mobileFiltersOpen = !mobileFiltersOpen)}
			>
				<span class="lumina-orphan-icon" use:icon={"sliders-horizontal"}></span>
				<span>{$tStore("batchStudio.mobile.filtersToggleBtn")}</span>
				{#if activeMobileFilterCount > 0}
					<span class="lumina-orphan-pill is-accent">{activeMobileFilterCount}</span>
				{/if}
			</button>
		{/if}

		<button
			type="button"
			class="lumina-orphan-btn lumina-orphan-exclude-toggle"
			class:is-active={excludePanelOpen}
			aria-expanded={excludePanelOpen}
			onclick={() => (excludePanelOpen = !excludePanelOpen)}
		>
			<span class="lumina-orphan-icon" use:icon={"filter"}></span>
			<span>{$tStore("batchStudio.orphans.excludeRulesBtn")}</span>
			{#if excludeRuleCount > 0}
				<span class="lumina-orphan-pill is-accent">{excludeRuleCount}</span>
			{/if}
		</button>

		<button type="button" class="lumina-orphan-btn" onclick={onSendToWorkspace}>
			<span class="lumina-orphan-icon" use:icon={"send"}></span>
			<span>{$tStore("batchStudio.orphans.sendToWorkspaceBtn")}</span>
		</button>
	</div>

	{#if excludePanelOpen}
		<div class="lumina-orphan-exclude-panel">
			<div class="lumina-orphan-exclude-grid">
				<div class="lumina-orphan-exclude-group">
					<span class="lumina-orphan-exclude-label">
						{$tStore("batchStudio.orphans.excludeFoldersLabel")}
					</span>
					<div class="lumina-orphan-exclude-input-row">
						<BatchFolderSelect
							folders={availableExcludeFolders}
							inputClass="lumina-orphan-input"
							placeholder={$tStore("batchStudio.orphans.excludeFolderPlaceholder")}
							value={excludeFolderInput}
							onChange={(val) => (excludeFolderInput = val)}
							onSelect={(folder) => void onAddIgnoredFolder(folder)}
							onEnter={() => void onAddIgnoredFolder()}
						/>
						{#if excludeFolderInput.trim()}
							<button
								type="button"
								class="lumina-orphan-btn lumina-orphan-exclude-add-btn"
								disabled={isScanning}
								onclick={() => void onAddIgnoredFolder()}
							>
								{$tStore("common.add")}
							</button>
						{/if}
					</div>
					{#if prefs.ignoredFolders.length > 0}
						<div class="lumina-orphan-chip-list">
							{#each prefs.ignoredFolders as folder (folder)}
								<span class="lumina-orphan-chip" data-exclude-folder={folder}>
									<span class="lumina-orphan-chip__icon" use:icon={"folder"}></span>
									<span class="lumina-orphan-chip__text">{folder}</span>
									<button
										type="button"
										class="lumina-orphan-chip__remove"
										aria-label={`${$tStore("common.delete")} ${folder}`}
										onclick={() => void onRemoveIgnoredFolder(folder)}
									>
										<span use:icon={"x"}></span>
									</button>
								</span>
							{/each}
						</div>
					{/if}
				</div>

				<div class="lumina-orphan-exclude-group">
					<span class="lumina-orphan-exclude-label">
						{$tStore("batchStudio.orphans.excludeTagsLabel")}
					</span>
					<div class="lumina-orphan-exclude-input-row">
						<BatchTagSelect
							tags={availableExcludeTags}
							inputClass="lumina-orphan-input"
							placeholder={$tStore("batchStudio.orphans.excludeTagPlaceholder")}
							value={excludeTagInput}
							onChange={(val) => (excludeTagInput = val)}
							onSelect={(tag) => void onAddIgnoredTag(tag)}
							onEnter={() => void onAddIgnoredTag()}
						/>
						{#if normalizeExcludeTag(excludeTagInput)}
							<button
								type="button"
								class="lumina-orphan-btn lumina-orphan-exclude-add-btn"
								disabled={isScanning}
								onclick={() => void onAddIgnoredTag()}
							>
								{$tStore("common.add")}
							</button>
						{/if}
					</div>
					{#if prefs.ignoredTags.length > 0}
						<div class="lumina-orphan-chip-list">
							{#each prefs.ignoredTags as tag (tag)}
								<span class="lumina-orphan-chip" data-exclude-tag={tag}>
									<span class="lumina-orphan-chip__icon" use:icon={"tag"}></span>
									<span class="lumina-orphan-chip__text">#{tag}</span>
									<button
										type="button"
										class="lumina-orphan-chip__remove"
										aria-label={`${$tStore("common.delete")} #${tag}`}
										onclick={() => void onRemoveIgnoredTag(tag)}
									>
										<span use:icon={"x"}></span>
									</button>
								</span>
							{/each}
						</div>
					{/if}
				</div>
			</div>

			{#if excludeRuleCount === 0}
				<p class="lumina-orphan-muted">{$tStore("batchStudio.orphans.excludeEmptyHint")}</p>
			{/if}
		</div>
	{/if}
</section>

<style>
	.lumina-orphan-toolbar {
		display: flex;
		flex-direction: column;
		gap: 8px;
		padding: 10px 16px;
		border-bottom: 1px solid var(--background-modifier-border);
		background: var(--background-primary);
		flex-shrink: 0;
	}

	.lumina-orphan-toolbar__row {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 8px;
	}

	.lumina-orphan-segmented {
		display: inline-flex;
		border: 1px solid var(--background-modifier-border);
		border-radius: 6px;
		overflow: hidden;
	}

	.lumina-orphan-segmented button {
		border: none;
		border-radius: 0;
		background: var(--background-primary);
		color: var(--text-muted);
		font-size: 12px;
		padding: 4px 10px;
		cursor: pointer;
	}

	.lumina-orphan-segmented button.is-active {
		background: var(--interactive-accent);
		color: var(--text-on-accent);
		font-weight: 600;
	}

	.lumina-orphan-inline-field,
	.lumina-orphan-check-pill {
		display: inline-flex;
		align-items: center;
		gap: 5px;
		font-size: 12px;
		color: var(--text-muted);
	}

	.lumina-orphan-num-input {
		width: 56px;
		padding: 3px 6px;
		font-size: 12px;
		border: 1px solid var(--background-modifier-border);
		border-radius: 4px;
		background: var(--background-primary);
		color: var(--text-normal);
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

	.lumina-orphan-toolbar__row > .lumina-orphan-input {
		flex: 1 1 150px;
		min-width: min(150px, 100%);
	}

	.lumina-orphan-folder-wrap {
		display: flex;
		flex: 1 1 150px;
		min-width: min(150px, 100%);
		max-width: 190px;
	}

	.lumina-orphan-btn {
		display: inline-flex;
		align-items: center;
		gap: 5px;
		padding: 5px 10px;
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

	.lumina-orphan-btn.is-active {
		border-color: var(--interactive-accent);
		color: var(--text-accent);
	}

	.lumina-orphan-pill {
		font-size: 10px;
		padding: 1px 6px;
		border-radius: 999px;
		background: var(--background-modifier-border);
		color: var(--text-muted);
	}

	.lumina-orphan-pill.is-accent {
		background: var(--interactive-accent);
		color: var(--text-on-accent);
		font-weight: 600;
	}

	.lumina-orphan-exclude-panel {
		display: flex;
		flex-direction: column;
		gap: 8px;
		padding: 10px 12px;
		border: 1px solid var(--background-modifier-border);
		border-radius: 8px;
		background: var(--background-secondary);
	}

	.lumina-orphan-exclude-grid {
		display: grid;
		grid-template-columns: repeat(2, minmax(0, 1fr));
		gap: 10px 14px;
	}

	.lumina-orphan-exclude-group {
		display: flex;
		flex-direction: column;
		gap: 6px;
		min-width: 0;
	}

	.lumina-orphan-exclude-label {
		font-size: 11px;
		font-weight: 600;
		color: var(--text-muted);
	}

	.lumina-orphan-exclude-input-row {
		display: flex;
		align-items: center;
		gap: 6px;
		min-width: 0;
	}

	.lumina-orphan-exclude-add-btn {
		flex-shrink: 0;
		white-space: nowrap;
	}

	.lumina-orphan-chip-list {
		display: flex;
		flex-wrap: wrap;
		gap: 5px;
	}

	.lumina-orphan-chip {
		display: inline-flex;
		align-items: center;
		gap: 4px;
		max-width: 100%;
		padding: 2px 6px;
		border-radius: 999px;
		border: 1px solid var(--background-modifier-border);
		background: var(--background-primary);
		color: var(--text-normal);
		font-size: 11px;
	}

	.lumina-orphan-chip__icon {
		display: inline-flex;
		flex-shrink: 0;
		color: var(--text-muted);
	}

	.lumina-orphan-chip__icon :global(svg) {
		width: 11px;
		height: 11px;
	}

	.lumina-orphan-chip__text {
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}

	.lumina-orphan-chip__remove {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		width: 16px;
		height: 16px;
		padding: 0;
		border: none;
		border-radius: 50%;
		background: transparent;
		box-shadow: none;
		color: var(--text-muted);
		cursor: pointer;
	}

	.lumina-orphan-chip__remove:hover {
		background: var(--background-modifier-hover);
		color: var(--text-normal);
	}

	.lumina-orphan-chip__remove :global(svg) {
		width: 11px;
		height: 11px;
	}

	.lumina-orphan-icon {
		display: inline-flex;
		width: 14px;
		height: 14px;
	}

	.lumina-orphan-icon :global(svg) {
		width: 14px;
		height: 14px;
	}

	.lumina-orphan-muted {
		font-size: 12px;
		color: var(--text-muted);
		margin: 0;
	}

	.lumina-orphan-toolbar.is-compact {
		max-height: 45vh;
		overflow-y: auto;
	}

	.lumina-orphan-toolbar.is-compact .lumina-orphan-exclude-grid {
		grid-template-columns: 1fr;
	}

	.lumina-orphan-toolbar.is-compact .lumina-orphan-folder-wrap {
		max-width: 100%;
	}

	:global(body.is-mobile) .lumina-orphan-toolbar {
		max-height: 45vh;
		overflow-y: auto;
		padding: 8px 10px;
	}

	:global(body.is-mobile) .lumina-orphan-exclude-grid {
		grid-template-columns: 1fr;
	}

	:global(body.is-mobile) .lumina-orphan-chip__remove {
		width: 22px;
		height: 22px;
	}

	/* 모바일 flex-wrap 행에서 검색·폴더 필터가 0px로 찌그러져 인접 요소와 겹치지 않도록 최소 너비와 flex-basis 보장 */
	:global(body.is-mobile) .lumina-orphan-toolbar__row > .lumina-orphan-input {
		flex: 1 1 140px;
		min-width: min(140px, 100%);
		max-width: 100%;
	}

	:global(body.is-mobile) .lumina-orphan-folder-wrap {
		flex: 1 1 150px;
		min-width: min(150px, 100%);
		max-width: 100%;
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
		min-height: 28px;
		padding: 4px 10px;
		line-height: 1.2;
		box-shadow: none;
	}
</style>
