<script lang="ts">
	import { Platform } from "obsidian";
	import type LuminaPlugin from "../../../main";
	import { hasProFeature } from "../../../core/store/entitlementStore";
	import { patchResearchState, researchStore } from "../../../core/store/researchStore";
	import { settingsStore } from "../../../core/store/settingsStore";
	import { tStore } from "../../../shared/locales/index";
	import { icon } from "../../../shared/utils/iconAction";
	import { isWebSearchProviderConfigured } from "../../../shared/utils/webSearchConfig";
	import type {
		ResearchDepth,
		ResearchScope,
		ResearchTemplateId,
	} from "../../../shared/types/research.types";
	import { WEB_SEARCH_PROVIDER_LABELS } from "../../../shared/types/settings.types";
	import type { ResearchController } from "../researchController";
	import { RESEARCH_TEMPLATES } from "../templates/researchTemplates";

	let {
		plugin,
		controller,
		onPickFolder,
		onOpenWebSettings,
	}: {
		plugin: LuminaPlugin;
		controller: ResearchController;
		onPickFolder: () => void;
		onOpenWebSettings: () => void;
	} = $props();

	const state = $derived($researchStore);
	const isPro = hasProFeature("deep-research");
	const isMobile = typeof Platform !== "undefined" && Boolean(Platform?.isMobile);

	const webSearchConfig = $derived($settingsStore?.webSearch ?? plugin.settings.webSearch);
	const activeWebProvider = $derived(
		webSearchConfig?.enabled
			? webSearchConfig.providers.find((p) => p.type === webSearchConfig.activeProviderId)
			: undefined,
	);
	const isWebConfigured = $derived(
		Boolean(webSearchConfig?.enabled && isWebSearchProviderConfigured(activeWebProvider)),
	);
	const activeWebProviderLabel = $derived(
		activeWebProvider
			? (WEB_SEARCH_PROVIDER_LABELS[activeWebProvider.type] ?? activeWebProvider.type)
			: "",
	);

	const isPlanning = $derived(state.phase === "planning");
	const isWebOnlyBlocked = $derived(state.scope === "web" && !isWebConfigured);

	function handleScopeSelect(scope: ResearchScope) {
		controller.setScope(scope);
	}

	function handleKeydown(e: KeyboardEvent) {
		if ((e.metaKey || e.ctrlKey) && e.key === "Enter" && state.topic.trim() && !isPlanning && !isWebOnlyBlocked) {
			e.preventDefault();
			void controller.startPlanning();
		}
	}
</script>

<div class="lumina-research-start">
	<div class="lumina-research-hero">
		<div class="lumina-research-hero-icon" use:icon={"lumina-deep-research"}></div>
		<h2 class="lumina-research-hero-title">{$tStore("deepResearch.start.heading")}</h2>
		<p class="lumina-research-hero-sub">{$tStore("deepResearch.start.subheading")}</p>
	</div>

	<div class="lumina-research-input-box">
		<textarea
			class="lumina-research-topic-input"
			rows="3"
			placeholder={$tStore("deepResearch.start.topicPlaceholder")}
			value={state.topic}
			oninput={(e) => patchResearchState({ topic: (e.currentTarget as HTMLTextAreaElement).value })}
			onkeydown={handleKeydown}
			disabled={isPlanning}
		></textarea>

		<div class="lumina-research-option-bar">
			<div class="lumina-option-group" role="group" aria-label={$tStore("deepResearch.start.scopeLabel")}>
				<button
					type="button"
					class="lumina-pill-btn"
					class:is-active={state.scope === "vault"}
					onclick={() => handleScopeSelect("vault")}
				>
					{$tStore("deepResearch.scope.vault")}
				</button>
				<button
					type="button"
					class="lumina-pill-btn"
					class:is-active={state.scope === "vault-web"}
					onclick={() => handleScopeSelect("vault-web")}
				>
					{$tStore("deepResearch.scope.vaultWeb")}
				</button>
				<button
					type="button"
					class="lumina-pill-btn"
					class:is-active={state.scope === "web"}
					onclick={() => handleScopeSelect("web")}
				>
					{$tStore("deepResearch.scope.web")}
				</button>
			</div>

			{#if state.scope !== "web"}
				<select
					class="dropdown lumina-compact-select"
					value={state.vaultFilter}
					onchange={(e) => {
						const val = (e.currentTarget as HTMLSelectElement).value as "all" | "folder" | "project";
						if (val === "folder") {
							controller.setVaultFilter("folder");
							onPickFolder();
						} else {
							controller.setVaultFilter(val);
						}
					}}
				>
					<option value="all">{$tStore("deepResearch.vaultFilter.all")}</option>
					<option value="project">{$tStore("deepResearch.vaultFilter.project")}</option>
					<option value="folder">
						{state.vaultFolderPath ? `📁 ${state.vaultFolderPath}` : $tStore("deepResearch.vaultFilter.folder")}
					</option>
				</select>
			{/if}

			<div class="lumina-option-group">
				{#each (["quick", "standard", "deep"] as ResearchDepth[]) as depthOpt}
					<button
						type="button"
						class="lumina-pill-btn"
						class:is-active={state.depth === depthOpt}
						onclick={() => controller.setDepth(depthOpt)}
					>
						{$tStore(`deepResearch.depth.${depthOpt}`)}{depthOpt !== "quick" && !$isPro ? " 🔒" : ""}
					</button>
				{/each}
			</div>

			<select
				class="dropdown lumina-compact-select"
				value={state.templateId}
				onchange={(e) => controller.setTemplate((e.currentTarget as HTMLSelectElement).value as ResearchTemplateId)}
			>
				{#each RESEARCH_TEMPLATES as tpl}
					<option value={tpl.id}>
						{$tStore(tpl.labelKey)}{tpl.isPro && !$isPro ? " 🔒 PRO" : ""}
					</option>
				{/each}
			</select>

			<button
				type="button"
				class="mod-cta lumina-start-cta"
				disabled={isPlanning || !state.topic.trim() || isWebOnlyBlocked}
				onclick={() => void controller.startPlanning()}
			>
				{isPlanning ? $tStore("deepResearch.start.planningBtn") : $tStore("deepResearch.start.createPlanBtn")}
			</button>
		</div>
	</div>

	{#if state.scope !== "vault"}
		{#if !isWebConfigured}
			<div class="lumina-web-status-bar" class:is-blocked={isWebOnlyBlocked}>
				<span class="lumina-web-status-text">
					{isWebOnlyBlocked
						? $tStore("deepResearch.webStatus.webOnlyBlocked")
						: $tStore("deepResearch.webStatus.vaultWebFallback")}
				</span>
				<div class="lumina-web-status-actions">
					{#if isWebOnlyBlocked}
						<button type="button" class="lumina-pill-btn" onclick={() => handleScopeSelect("vault")}>
							{$tStore("deepResearch.webStatus.switchToVaultBtn")}
						</button>
					{/if}
					<button type="button" class="mod-cta" onclick={onOpenWebSettings}>
						{$tStore("deepResearch.webStatus.openWebSettingsBtn")}
					</button>
				</div>
			</div>
		{:else if activeWebProviderLabel}
			<div class="lumina-web-connected-row">
				<span>{$tStore("deepResearch.webStatus.connectedBadge", { provider: activeWebProviderLabel })}</span>
				<button type="button" class="lumina-link-btn" onclick={onOpenWebSettings}>
					{$tStore("deepResearch.webStatus.openWebSettingsBtn")}
				</button>
			</div>
		{/if}
	{/if}

	{#if isMobile && state.depth === "deep"}
		<div class="lumina-research-warn">{$tStore("deepResearch.start.mobileDeepWarning")}</div>
	{/if}

	{#if state.recentSessions.length > 0}
		<div class="lumina-research-recent">
			<div class="lumina-recent-label">{$tStore("deepResearch.start.recentHeading")}</div>
			<div class="lumina-recent-chips">
				{#each state.recentSessions.slice(0, 5) as session (session.id)}
					<div class="lumina-recent-chip">
						<button
							type="button"
							class="lumina-recent-chip-btn"
							onclick={() => void controller.loadPersistedSession(session.id)}
						>
							<span class="lumina-recent-topic">{session.topic}</span>
							<span class="lumina-recent-meta">{session.evidenceCount}</span>
						</button>
						<button
							type="button"
							class="lumina-recent-del"
							onclick={() => void controller.deletePersistedSession(session.id)}
							aria-label={$tStore("common.delete")}
						>
							×
						</button>
					</div>
				{/each}
			</div>
		</div>
	{/if}
</div>

<style>
	.lumina-research-start {
		max-width: 780px;
		margin: 24px auto;
		padding: 0 16px;
		display: flex;
		flex-direction: column;
		gap: 14px;
		width: 100%;
	}
	.lumina-research-hero {
		text-align: center;
		display: flex;
		flex-direction: column;
		align-items: center;
		gap: 6px;
	}
	.lumina-research-hero-icon {
		color: var(--interactive-accent);
		width: 28px;
		height: 28px;
	}
	.lumina-research-hero-title {
		margin: 0;
		font-size: 1.35em;
	}
	.lumina-research-hero-sub {
		margin: 0;
		color: var(--text-muted);
		font-size: 0.9em;
	}
	.lumina-research-input-box {
		border: 1px solid var(--background-modifier-border);
		border-radius: 12px;
		padding: 12px;
		background: var(--background-secondary);
		display: flex;
		flex-direction: column;
		gap: 10px;
	}
	.lumina-research-topic-input {
		width: 100%;
		resize: vertical;
		border: none;
		background: transparent;
		font-size: 0.98em;
		line-height: 1.45;
		color: var(--text-normal);
		box-shadow: none;
	}
	.lumina-research-option-bar {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 8px;
	}
	.lumina-option-group {
		display: inline-flex;
		gap: 4px;
		background: var(--background-primary);
		padding: 2px;
		border-radius: 8px;
		border: 1px solid var(--background-modifier-border);
	}
	.lumina-compact-select {
		max-width: 170px;
		font-size: 0.82em;
	}
	.lumina-start-cta {
		margin-left: auto;
	}
	.lumina-web-status-bar {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 10px;
		flex-wrap: wrap;
		padding: 10px 12px;
		border-radius: 10px;
		font-size: 0.84em;
		background: var(--background-secondary);
		border: 1px solid var(--background-modifier-border);
	}
	.lumina-web-status-bar.is-blocked {
		border-color: color-mix(in srgb, var(--text-warning) 50%, transparent);
		background: color-mix(in srgb, var(--text-warning) 10%, transparent);
	}
	.lumina-web-status-text {
		color: var(--text-normal);
		flex: 1;
		min-width: 200px;
	}
	.lumina-web-status-actions {
		display: inline-flex;
		align-items: center;
		gap: 6px;
		flex-wrap: wrap;
	}
	.lumina-web-connected-row {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 8px;
		font-size: 0.8em;
		color: var(--text-muted);
		padding: 0 4px;
	}
	.lumina-link-btn {
		background: transparent;
		border: none;
		box-shadow: none;
		cursor: pointer;
		color: var(--text-muted);
		font-size: 0.95em;
		padding: 2px 4px;
	}
	.lumina-link-btn:hover {
		color: var(--text-normal);
	}
	.lumina-research-warn {
		padding: 8px 10px;
		border-radius: 8px;
		font-size: 0.82em;
		color: var(--text-warning);
		border: 1px solid color-mix(in srgb, var(--text-warning) 45%, transparent);
		background: color-mix(in srgb, var(--text-warning) 10%, transparent);
	}
	.lumina-research-recent {
		display: flex;
		flex-direction: column;
		gap: 6px;
		margin-top: 4px;
	}
	.lumina-recent-label {
		font-size: 0.78em;
		color: var(--text-muted);
		font-weight: 600;
	}
	.lumina-recent-chips {
		display: flex;
		flex-wrap: wrap;
		gap: 6px;
	}
	.lumina-recent-chip {
		display: inline-flex;
		align-items: center;
		border: 1px solid var(--background-modifier-border);
		border-radius: 999px;
		background: var(--background-secondary);
		padding: 2px 6px 2px 10px;
		gap: 4px;
		max-width: 260px;
	}
	.lumina-recent-chip-btn {
		background: transparent;
		border: none;
		box-shadow: none;
		padding: 2px 0;
		cursor: pointer;
		display: inline-flex;
		align-items: center;
		gap: 6px;
		min-width: 0;
		font-size: 0.8em;
	}
	.lumina-recent-topic {
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.lumina-recent-meta {
		color: var(--text-muted);
		font-size: 0.88em;
	}
	.lumina-recent-del {
		background: transparent;
		border: none;
		box-shadow: none;
		padding: 0 2px;
		cursor: pointer;
		color: var(--text-muted);
	}
</style>
