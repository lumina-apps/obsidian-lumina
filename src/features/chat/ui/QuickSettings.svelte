<script lang="ts">
	import { settingsStore } from "../../../core/store/settingsStore";
	import { tStore } from "../../../shared/locales/index";
	import { iconAction, clickOutside } from "../../../shared/utils/domUtils";
	import { openSettingsTab } from "../../../shared/utils/openSettingsTab";
	import type LuminaPlugin from "../../../main";
	import QuickSettingsGroup from "./lib/quickSettings/QuickSettingsGroup.svelte";
	import { TEMPERATURE_PRESETS, TOKEN_PRESETS } from "./lib/quickSettings/constants";
	import type { PresetItem } from "./lib/quickSettings/QuickSettingsGroup.svelte";
	import { isCliProvider, type ProviderType } from "../../../shared/types/settings.types";
	import { isTemperatureOmittedForModel } from "../../../core/llm-providers/reasoning-config";
	import { resolveActiveSystemPrompt } from "../promptBuilder";
	import { setLongTermMemoryEnabled } from "../../../core/memory/memorySettings";
	import { isWebSearchProviderConfigured } from "../../../shared/utils/webSearchConfig";

	let {
		plugin,
		isOpen = $bindable(false),
		providerType,
		modelId,
	} = $props<{
		plugin: LuminaPlugin;
		isOpen: boolean;
		providerType?: ProviderType;
		modelId?: string;
	}>();

	// ── Store derived 값 직접 참조 (local state 복사 제거) ──────────
	let systemPrompts = $derived($settingsStore?.chat.systemPrompts ?? []);
	let activeProjectId = $derived($settingsStore?.projects.activeProjectId ?? "default");
	let activeProject = $derived($settingsStore?.projects.list.find(p => p.id === activeProjectId));
	let activePromptId = $derived(
		resolveActiveSystemPrompt(systemPrompts, activeProject?.systemPromptId)?.id ?? ""
	);
	let temperature = $derived($settingsStore?.chat.temperature ?? 0.7);
	let maxTokens = $derived($settingsStore?.chat.maxOutputTokens ?? 8192);
	let reasoningEffort = $derived($settingsStore?.chat.reasoningEffort ?? "auto");
	let reasoningBudgetTokens = $derived($settingsStore?.chat.reasoningBudgetTokens ?? 0);
	let isCli = $derived(Boolean(providerType && isCliProvider(providerType)));
	let isTemperatureOmitted = $derived(
		isTemperatureOmittedForModel(providerType, modelId, reasoningEffort, reasoningBudgetTokens)
	);
	let memoryEnabled = $derived(Boolean($settingsStore?.memory?.enabled));
	let webSearchSettings = $derived($settingsStore?.webSearch);
	let activeWebSearchConfig = $derived(
		webSearchSettings?.providers.find((p) => p.type === webSearchSettings.activeProviderId)
	);
	let isWebSearchConfigured = $derived(isWebSearchProviderConfigured(activeWebSearchConfig));
	let webSearchEnabled = $derived(Boolean(webSearchSettings?.enabled));

	// ── Preset → 번역된 레이블 주입 ──────────────────────────────────
	function buildPresets(presets: typeof TEMPERATURE_PRESETS): PresetItem[] {
		return presets.map((p) => ({
			value: p.value,
			label: $tStore(`settings.chat.quickSettings.${p.i18nKey}` as Parameters<typeof $tStore>[0]),
			...(p.subLabel ? { subLabel: p.subLabel } : {}),
		}));
	}

	// ── 설정 저장 ────────────────────────────────────────────────────
	async function saveSettings(updates: Partial<{
		temperature: number;
		maxOutputTokens: number;
	}>) {
		Object.assign(plugin.settings.chat, updates);
		await plugin.saveSettings();
	}

	async function handlePromptChange(e: Event) {
		const target = e.target as HTMLSelectElement;
		const projectId = $settingsStore?.projects.activeProjectId ?? "default";
		const pIndex = plugin.settings.projects.list.findIndex(p => p.id === projectId);
		if (pIndex !== -1) {
			plugin.settings.projects.list[pIndex].systemPromptId = target.value;
			await plugin.saveSettings();
		}
	}

	async function handleToggleMemory(e: Event) {
		const target = e.target as HTMLInputElement;
		await setLongTermMemoryEnabled(plugin, target.checked);
	}

	async function handleToggleWebSearch(e: Event) {
		const target = e.target as HTMLInputElement;
		plugin.settings.webSearch.enabled = target.checked;
		await plugin.saveSettings();
	}

	function closePopup() {
		isOpen = false;
	}
</script>

{#if isOpen}
	<!--
		role="presentation" + stopPropagation 유지.
		clickOutside action이 외부 클릭 감지 → closePopup 호출.
	-->
	<div
		class="lumina-qs"
		role="presentation"
		onclick={(e) => e.stopPropagation()}
		onkeydown={(e) => e.stopPropagation()}
		use:clickOutside={closePopup}
	>
		<!-- 시스템 프롬프트 선택 -->
		<div class="lumina-qs__section">
			<label class="lumina-qs__label" for="qs-system-prompt">
				{$tStore("settings.chat.quickSettings.systemPrompt" as Parameters<typeof $tStore>[0])}
			</label>
			<select
				id="qs-system-prompt"
				class="lumina-qs__select"
				value={activePromptId}
				onchange={handlePromptChange}
			>
				{#each systemPrompts as prompt}
					<option value={prompt.id}>{prompt.name}</option>
				{/each}
			</select>
		</div>

		<!-- 온도 버튼 그룹 -->
		<QuickSettingsGroup
			label={$tStore("settings.chat.quickSettings.temperature" as Parameters<typeof $tStore>[0])}
			labelId="qs-temp-label"
			presets={buildPresets(TEMPERATURE_PRESETS)}
			currentValue={temperature}
			disabled={isCli || isTemperatureOmitted}
			hint={isCli
				? $tStore("settings.chat.quickSettings.cliParamIgnoredHint" as Parameters<typeof $tStore>[0])
				: isTemperatureOmitted
					? $tStore("settings.chat.quickSettings.temperatureIgnoredHint" as Parameters<typeof $tStore>[0])
					: undefined}
			onSelect={(val) => saveSettings({ temperature: val })}
		/>

		<!-- 최대 토큰 버튼 그룹 -->
		<QuickSettingsGroup
			label={$tStore("settings.chat.quickSettings.maxLength" as Parameters<typeof $tStore>[0])}
			labelId="qs-max-label"
			presets={buildPresets(TOKEN_PRESETS)}
			currentValue={maxTokens}
			disabled={isCli}
			hint={isCli
				? $tStore("settings.chat.quickSettings.cliParamIgnoredHint" as Parameters<typeof $tStore>[0])
				: undefined}
			onSelect={(val) => saveSettings({ maxOutputTokens: val })}
		/>

		<!-- 부가 기능 빠른 토글 -->
		<div class="lumina-qs__toggles">
			<div
				class="lumina-qs__toggle-row"
				title={$tStore("settings.chat.longTermMemory.enableDesc")}
			>
				<div class="lumina-qs__toggle-left">
					<span class="lumina-qs__status-dot" class:is-active={memoryEnabled}></span>
					<span class="lumina-qs__toggle-name">
						{$tStore("chat.memory.title")}
					</span>
				</div>
				<label class="lumina-qs__switch">
					<input
						type="checkbox"
						checked={memoryEnabled}
						aria-label={$tStore("chat.memory.title")}
						onchange={handleToggleMemory}
					/>
					<span class="lumina-qs__slider"></span>
				</label>
			</div>

			{#if isWebSearchConfigured}
				<div
					class="lumina-qs__toggle-row"
					title={$tStore("settings.webSearch.enable.desc")}
				>
					<div class="lumina-qs__toggle-left">
						<span class="lumina-qs__status-dot" class:is-active={webSearchEnabled}></span>
						<span class="lumina-qs__toggle-name">
							{$tStore("settings.webSearch.title")}
						</span>
					</div>
					<label class="lumina-qs__switch">
						<input
							type="checkbox"
							checked={webSearchEnabled}
							aria-label={$tStore("settings.webSearch.title")}
							onchange={handleToggleWebSearch}
						/>
						<span class="lumina-qs__slider"></span>
					</label>
				</div>
			{/if}
		</div>

		<!-- 전체 설정 열기 -->
		<div class="lumina-qs__footer">
			<button
				class="lumina-qs__full-settings"
				onclick={() => {
					closePopup();
					plugin.settingTab?.navigateTo("connections");
					openSettingsTab(plugin.app, "lumina");
				}}
			>
				<span class="lumina-qs__icon" use:iconAction={"settings"}></span>
				{$tStore("settings.chat.quickSettings.allSettings" as Parameters<typeof $tStore>[0])}
			</button>
		</div>
	</div>
{/if}

<style>
	.lumina-qs {
		position: absolute;
		top: calc(100% + 8px);
		right: 16px;
		width: 260px;
		max-height: min(480px, calc(100dvh - 120px));
		overflow-y: auto;
		overscroll-behavior: contain;
		background: var(--background-primary);
		border: 1px solid var(--background-modifier-border);
		border-radius: 10px;
		box-shadow: 0 8px 24px rgba(0, 0, 0, 0.15);
		z-index: 1000;
		display: flex;
		flex-direction: column;
		animation: popover-fade-in 0.15s cubic-bezier(0.4, 0, 0.2, 1);
		padding: 12px;
		gap: 12px;
	}

	@keyframes popover-fade-in {
		from {
			opacity: 0;
			transform: translateY(-8px) scale(0.98);
		}
		to {
			opacity: 1;
			transform: translateY(0) scale(1);
		}
	}

	:global(.lumina-qs__section) {
		display: flex;
		flex-direction: column;
		gap: 6px;
	}

	:global(.lumina-qs__label) {
		font-size: 11px;
		font-weight: 600;
		color: var(--text-muted);
		text-transform: uppercase;
		letter-spacing: 0.05em;
	}

	.lumina-qs__select {
		width: 100%;
		font-size: 12px;
		padding: 6px 8px;
		border-radius: 6px;
		border: 1px solid var(--background-modifier-border);
		background: var(--background-secondary);
		color: var(--text-normal);
		outline: none;
		cursor: pointer;
	}

	.lumina-qs__select:focus {
		border-color: var(--interactive-accent);
	}

	.lumina-qs__toggles {
		display: flex;
		flex-direction: column;
		gap: 6px;
		padding-top: 10px;
		border-top: 1px solid var(--background-modifier-border);
	}

	.lumina-qs__toggle-row {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 8px;
		padding: 4px 6px;
		border-radius: 6px;
		transition: background-color 0.15s ease;
	}

	.lumina-qs__toggle-row:hover {
		background: var(--background-modifier-hover);
	}

	.lumina-qs__toggle-left {
		display: flex;
		align-items: center;
		gap: 7px;
		min-width: 0;
	}

	.lumina-qs__status-dot {
		width: 7px;
		height: 7px;
		border-radius: 50%;
		flex-shrink: 0;
		background-color: var(--text-muted);
		opacity: 0.55;
		transition: background-color 0.15s ease, opacity 0.15s ease;
	}

	.lumina-qs__status-dot.is-active {
		background-color: var(--interactive-accent);
		opacity: 1;
	}

	.lumina-qs__toggle-name {
		font-size: 12px;
		font-weight: 500;
		color: var(--text-normal);
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
	}

	.lumina-qs__switch {
		position: relative;
		display: inline-block;
		width: 28px;
		height: 16px;
		flex-shrink: 0;
	}

	.lumina-qs__switch input {
		position: absolute;
		top: 0;
		left: 0;
		width: 100%;
		height: 100%;
		opacity: 0;
		cursor: pointer;
		z-index: 2;
		margin: 0;
	}

	.lumina-qs__slider {
		position: absolute;
		cursor: pointer;
		top: 0;
		left: 0;
		right: 0;
		bottom: 0;
		background-color: var(--background-modifier-border);
		transition: 0.2s;
		border-radius: 16px;
	}

	.lumina-qs__slider::before {
		position: absolute;
		content: "";
		height: 12px;
		width: 12px;
		left: 2px;
		bottom: 2px;
		background-color: var(--text-on-accent);
		transition: 0.2s;
		border-radius: 50%;
	}

	.lumina-qs__switch input:checked + .lumina-qs__slider {
		background-color: var(--interactive-accent);
	}

	.lumina-qs__switch input:checked + .lumina-qs__slider::before {
		transform: translateX(12px);
	}

	.lumina-qs__footer {
		padding-top: 10px;
		border-top: 1px solid var(--background-modifier-border);
	}

	.lumina-qs__full-settings {
		width: 100%;
		display: flex;
		align-items: center;
		justify-content: center;
		gap: 6px;
		padding: 6px 0;
		background: transparent;
		border: 1px solid var(--background-modifier-border);
		border-radius: 6px;
		color: var(--text-normal);
		font-size: 12px;
		font-weight: 600;
		cursor: pointer;
		transition: all 0.2s ease;
	}

	.lumina-qs__full-settings:hover {
		background: var(--background-modifier-hover);
	}

	.lumina-qs__icon {
		display: flex;
		align-items: center;
		color: var(--text-muted);
	}

	.lumina-qs__icon :global(svg) {
		width: 14px;
		height: 14px;
	}

	/* 모바일(폰+태블릿) 퀵 설정 팝오버 폭 안전 제한 및 좁은 컨테이너 전체 폭 배치 */
	:global(body.is-mobile) .lumina-qs {
		max-width: calc(100% - 16px);
		box-sizing: border-box;
	}

	:global(body.is-mobile) .lumina-qs__select {
		font-size: 16px;
	}

	:global(body.is-mobile) .lumina-qs__toggle-row {
		min-height: 36px;
		padding: 6px 8px;
	}

	@container (max-width: 520px) {
		:global(body.is-mobile) .lumina-qs {
			left: 8px;
			right: 8px;
			width: auto;
		}
	}
</style>