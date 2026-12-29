<script lang="ts">
	import type { ResearchDepth, ResearchScope } from "../../../shared/types/research.types";
	import { tStore } from "../../../shared/locales/index";
	import type { ResearchTemplateDefinition } from "../templates/researchTemplates";
	import type { TFile } from "obsidian";

	let {
		scope,
		depth,
		depthOptions,
		isPro,
		isPlanning,
		vaultFilterSelectValue,
		vaultFolderPath,
		isCustomProject,
		activeProjectName,
		templateSelectValue,
		selectedTemplate,
		researchTemplates,
		folderTemplates,
		topicTrimmed,
		isLockedProAction,
		hasConfiguredModel,
		isWebOnlyBlocked,
		isVaultOnlyBlocked,
		hasCustomTemplateError,
		ctaDisabledReason = "",
		onScopeSelect,
		onVaultFilterChange,
		onPickFolder,
		onSelectDepth,
		onHoverDepth,
		onTemplateChange,
		onCancel,
		onPrimaryAction,
	}: {
		scope: ResearchScope;
		depth: ResearchDepth;
		depthOptions: readonly ResearchDepth[];
		isPro: boolean;
		isPlanning: boolean;
		vaultFilterSelectValue: string;
		vaultFolderPath: string;
		isCustomProject: boolean;
		activeProjectName: string;
		templateSelectValue: string;
		selectedTemplate: ResearchTemplateDefinition;
		researchTemplates: readonly ResearchTemplateDefinition[];
		folderTemplates: readonly TFile[];
		topicTrimmed: string;
		isLockedProAction: boolean;
		hasConfiguredModel: boolean;
		isWebOnlyBlocked: boolean;
		isVaultOnlyBlocked: boolean;
		hasCustomTemplateError: boolean;
		ctaDisabledReason?: string;
		onScopeSelect: (scope: ResearchScope) => void;
		onVaultFilterChange: (filter: "all") => void;
		onPickFolder: () => void;
		onSelectDepth: (depth: ResearchDepth) => void;
		onHoverDepth: (depth: ResearchDepth | null) => void;
		onTemplateChange: (e: Event) => void;
		onCancel: () => void;
		onPrimaryAction: () => void;
	} = $props();
</script>

<div class="lumina-research-option-bar">
	<div class="lumina-research-option-controls">
		<div class="lumina-option-cluster">
			<div class="lumina-option-group" role="group" aria-label={$tStore("deepResearch.start.scopeLabel")}>
				<button
					type="button"
					class="lumina-pill-btn"
					class:is-active={scope === "vault"}
					disabled={isPlanning}
					onclick={() => onScopeSelect("vault")}
				>
					{$tStore("deepResearch.scope.vault")}
				</button>
				<button
					type="button"
					class="lumina-pill-btn"
					class:is-active={scope === "vault-web"}
					disabled={isPlanning}
					onclick={() => onScopeSelect("vault-web")}
				>
					{$tStore("deepResearch.scope.vaultWeb")}
				</button>
				<button
					type="button"
					class="lumina-pill-btn"
					class:is-active={scope === "web"}
					disabled={isPlanning}
					onclick={() => onScopeSelect("web")}
				>
					{$tStore("deepResearch.scope.web")}
				</button>
			</div>

			{#if scope !== "web"}
				<select
					class="dropdown lumina-compact-select lumina-vault-filter-select"
					value={vaultFilterSelectValue}
					disabled={isPlanning}
					onchange={(e) => {
						const selectEl = e.currentTarget as HTMLSelectElement;
						const val = selectEl.value;
						if (val === "folder" || val === "__change_folder__") {
							// 모달 취소 시 이전 필터를 유지하도록 즉시 스토어를 바꾸지 않고 DOM 선택값만 복원
							selectEl.value = vaultFilterSelectValue;
							onPickFolder();
						} else {
							onVaultFilterChange("all");
						}
					}}
				>
					<option value="all">
						{isCustomProject
							? $tStore("deepResearch.vaultFilter.activeProject", { name: activeProjectName })
							: $tStore("deepResearch.vaultFilter.all")}
					</option>
					<option value="folder">
						{vaultFolderPath ? `📁 ${vaultFolderPath}` : $tStore("deepResearch.vaultFilter.folder")}
					</option>
					{#if vaultFilterSelectValue === "folder"}
						<option value="__change_folder__">{$tStore("deepResearch.vaultFilter.changeFolder")}</option>
					{/if}
				</select>
			{/if}
		</div>

		<div class="lumina-option-cluster">
			<div class="lumina-option-group">
				{#each depthOptions as depthOpt (depthOpt)}
					<button
						type="button"
						class="lumina-pill-btn"
						class:is-active={depth === depthOpt}
						disabled={isPlanning}
						title={$tStore(`deepResearch.depthDesc.${depthOpt}`)}
						onclick={() => onSelectDepth(depthOpt)}
						onmouseenter={() => onHoverDepth(depthOpt)}
						onmouseleave={() => onHoverDepth(null)}
						onfocus={() => onHoverDepth(depthOpt)}
						onblur={() => onHoverDepth(null)}
					>
						{$tStore(`deepResearch.depth.${depthOpt}`)}{depthOpt !== "quick" && !isPro ? " 🔒" : ""}
					</button>
				{/each}
			</div>

			<select
				class="dropdown lumina-compact-select lumina-template-select"
				value={templateSelectValue}
				title={$tStore(selectedTemplate.descKey)}
				onchange={onTemplateChange}
				disabled={isPlanning}
			>
				{#if folderTemplates.length > 0}
					<optgroup label={$tStore("deepResearch.templates.builtinGroup")}>
						{#each researchTemplates as tpl (tpl.id)}
							<option value={tpl.id}>
								{$tStore(tpl.labelKey)}{tpl.isPro && !isPro ? " 🔒 PRO" : ""}
							</option>
						{/each}
					</optgroup>
					<optgroup label={$tStore("deepResearch.templates.customFolderGroup")}>
						{#each folderTemplates as file (file.path)}
							<option value={`custom-file:${file.path}`}>{file.basename}</option>
						{/each}
					</optgroup>
				{:else}
					{#each researchTemplates as tpl (tpl.id)}
						<option value={tpl.id}>
							{$tStore(tpl.labelKey)}{tpl.isPro && !isPro ? " 🔒 PRO" : ""}
						</option>
					{/each}
				{/if}
			</select>
		</div>
	</div>

	<div class="lumina-start-cta-group" title={ctaDisabledReason || undefined}>
		{#if isPlanning}
			<button
				type="button"
				class="lumina-start-cancel-btn"
				onclick={onCancel}
			>
				{$tStore("common.cancel")}
			</button>
		{/if}
		<button
			type="button"
			class="mod-cta lumina-start-cta"
			disabled={isPlanning || (!isLockedProAction && (!hasConfiguredModel || isWebOnlyBlocked || isVaultOnlyBlocked || hasCustomTemplateError))}
			aria-disabled={!isPlanning && !topicTrimmed ? "true" : undefined}
			title={ctaDisabledReason || undefined}
			onclick={onPrimaryAction}
		>
			{isPlanning
				? $tStore("deepResearch.start.planningBtn")
				: isLockedProAction
					? `${$tStore("deepResearch.start.createPlanBtn")} 🔒`
					: $tStore("deepResearch.start.createPlanBtn")}
		</button>
	</div>
</div>

<style>
	.lumina-research-option-bar {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 6px;
	}
	.lumina-research-option-controls {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 6px;
		flex: 1 1 auto;
		min-width: 0;
	}
	.lumina-option-cluster {
		display: inline-flex;
		flex-wrap: nowrap;
		flex: 0 1 auto;
		align-items: center;
		gap: 6px;
		min-width: 0;
		max-width: 100%;
	}
	.lumina-option-group {
		display: inline-flex;
		flex-shrink: 0;
		gap: 4px;
		background: var(--background-primary);
		padding: 2px;
		border-radius: 8px;
		border: 1px solid var(--background-modifier-border);
	}
	.lumina-option-group .lumina-pill-btn {
		padding: 3px 8px;
		font-size: 0.78em;
		white-space: nowrap;
	}
	.lumina-option-group .lumina-pill-btn:disabled,
	.lumina-compact-select:disabled {
		opacity: 0.55;
		cursor: not-allowed;
	}
	:global(body.is-mobile) .lumina-option-group .lumina-pill-btn {
		min-height: 32px;
		padding: 5px 10px;
	}
	.lumina-compact-select {
		font-size: 0.8em;
		min-width: 0;
		text-overflow: ellipsis;
	}
	.lumina-vault-filter-select {
		flex: 0 1 auto;
		width: auto;
		min-width: 78px;
		max-width: 150px;
	}
	.lumina-template-select {
		flex: 0 1 auto;
		width: auto;
		min-width: 92px;
		max-width: 185px;
	}
	.lumina-start-cta-group {
		margin-left: auto;
		display: inline-flex;
		align-items: center;
		gap: 6px;
		flex-shrink: 0;
	}
	.lumina-start-cancel-btn {
		white-space: nowrap;
		cursor: pointer;
	}
	.lumina-start-cta {
		flex-shrink: 0;
		white-space: nowrap;
		cursor: pointer;
	}
	.lumina-start-cta:disabled {
		cursor: not-allowed;
	}
	.lumina-start-cta[aria-disabled="true"]:not(:disabled) {
		opacity: 0.6;
	}
	.lumina-start-cta[aria-disabled="true"]:not(:disabled):hover {
		opacity: 0.8;
	}
	@container research-composer (max-width: 800px) {
		.lumina-research-option-bar {
			flex-direction: column;
			align-items: stretch;
			gap: 8px;
		}
		.lumina-research-option-controls {
			width: 100%;
		}
		.lumina-start-cta-group {
			align-self: flex-end;
			margin-left: 0;
		}
	}
	@container research-composer (max-width: 560px) {
		.lumina-research-option-controls {
			flex-direction: column;
			align-items: stretch;
			gap: 6px;
		}
		.lumina-option-cluster {
			display: flex;
			width: 100%;
		}
		.lumina-vault-filter-select,
		.lumina-template-select {
			flex: 1 1 120px;
			max-width: none;
		}
		.lumina-start-cta-group {
			width: 100%;
			align-self: stretch;
		}
		.lumina-start-cta {
			flex: 1;
		}
	}
	@container research-composer (max-width: 360px) {
		.lumina-option-cluster {
			flex-wrap: wrap;
		}
	}
</style>
