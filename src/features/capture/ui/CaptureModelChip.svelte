<script lang="ts">
	import type LuminaPlugin from "../../../main";
	import { sessionModelId, sessionProviderId } from "../../../core/store/chatStore";
	import { settingsStore } from "../../../core/store/settingsStore";
	import { debugLogger } from "../../../shared/debugLogger";
	import { tStore } from "../../../shared/locales/index";
	import { PROVIDER_LABELS } from "../../../shared/types/settings.types";
	import { normalizeError } from "../../../shared/utils/errorUtils";
	import { parseProviderModelValue, toProviderModelValue } from "../../../shared/utils/modelUtils";
	import {
		getCaptureEligibleLlmProviders,
		resolveCaptureLlmProviderAndModel,
		resolveSourceCapturePreferences,
		updateSourceCapturePreferences,
	} from "../capturePreferences";

	let {
		plugin,
		usesLlm,
		isBusy,
		isMobile,
	}: {
		plugin: LuminaPlugin;
		usesLlm: boolean;
		isBusy: boolean;
		isMobile: boolean;
	} = $props();

	const liveSettings = $derived($settingsStore ?? plugin.settings);
	const prefs = $derived(resolveSourceCapturePreferences(liveSettings));
	const eligibleProviders = $derived(
		getCaptureEligibleLlmProviders(liveSettings.connections.providers),
	);
	const modelOptions = $derived(
		eligibleProviders.flatMap((prov) =>
			prov.availableModels.map((model) => ({
				value: toProviderModelValue(prov.id, model),
				label: `[${PROVIDER_LABELS[prov.type] ?? prov.type}] ${model}`,
			})),
		),
	);

	/** 자동 선택 시 실제 해석되는 프로바이더·모델 표시 문자열 */
	const autoResolvedDisplay = $derived.by(() => {
		void $sessionProviderId;
		void $sessionModelId;
		const resolved = resolveCaptureLlmProviderAndModel(plugin, {
			...prefs,
			llmProviderId: "",
			llmModelId: "",
		});
		if (!resolved) return null;
		const provLabel =
			PROVIDER_LABELS[resolved.providerConfig.type] ?? resolved.providerConfig.type;
		return `[${provLabel}] ${resolved.modelId}`;
	});

	const autoOptionLabel = $derived(
		autoResolvedDisplay
			? `${$tStore("sourceCapture.settings.llmModel.autoOption")} · ${autoResolvedDisplay}`
			: $tStore("sourceCapture.settings.llmModel.autoOption"),
	);

	const selectedModelValue = $derived.by(() => {
		if (!prefs.llmProviderId || !prefs.llmModelId) return "";
		const candidate = toProviderModelValue(prefs.llmProviderId, prefs.llmModelId);
		return modelOptions.some((opt) => opt.value === candidate) ? candidate : "";
	});

	const selectedModelTooltip = $derived(
		modelOptions.find((opt) => opt.value === selectedModelValue)?.label ?? autoOptionLabel,
	);

	/** 화면 내 모델 변경을 설정과 동기화 저장 */
	async function handleModelChange(e: Event): Promise<void> {
		const val = (e.currentTarget as HTMLSelectElement).value;
		try {
			if (!val) {
				await updateSourceCapturePreferences(plugin, {
					llmProviderId: "",
					llmModelId: "",
				});
				return;
			}
			const parsed = parseProviderModelValue(val);
			if (parsed) {
				await updateSourceCapturePreferences(plugin, {
					llmProviderId: parsed.providerId,
					llmModelId: parsed.modelId,
				});
			}
		} catch (err) {
			debugLogger.logError("capture", normalizeError(err, String(err)));
		}
	}
</script>

<div class="lumina-capture-meta-bar" class:is-mobile={isMobile}>
	<div
		class="lumina-capture-model-chip"
		class:is-missing={usesLlm && modelOptions.length === 0}
	>
		{#if !usesLlm}
			<span class="lumina-capture-model-chip__label">{$tStore("sourceCapture.modelLabel")}:</span>
			<span class="lumina-capture-model-chip__value">{$tStore("sourceCapture.modelNoLlm")}</span>
		{:else if modelOptions.length === 0}
			<span class="lumina-capture-model-chip__label">{$tStore("sourceCapture.modelLabel")}:</span>
			<span class="lumina-capture-model-chip__value">{$tStore("sourceCapture.modelNotConfigured")}</span>
		{:else}
			<label class="lumina-capture-model-chip__label" for="capture-model-select">
				{$tStore("sourceCapture.modelLabel")}:
			</label>
			<select
				id="capture-model-select"
				class="lumina-capture-model-chip__select"
				value={selectedModelValue}
				title={selectedModelTooltip}
				onchange={(e) => void handleModelChange(e)}
				disabled={isBusy}
			>
				<option value="">{autoOptionLabel}</option>
				{#each modelOptions as opt (opt.value)}
					<option value={opt.value}>{opt.label}</option>
				{/each}
			</select>
		{/if}
	</div>
</div>

<style>
	.lumina-capture-meta-bar {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 8px;
	}

	.lumina-capture-model-chip {
		display: flex;
		flex: 1 1 100%;
		width: 100%;
		min-width: 0;
		align-items: center;
		gap: 6px;
		padding: 5px 8px;
		border-radius: 6px;
		background: var(--background-secondary);
		border: 1px solid var(--background-modifier-border);
		font-size: 0.8em;
		color: var(--text-muted);
	}

	.lumina-capture-model-chip.is-missing {
		border-color: var(--text-warning);
		color: var(--text-warning);
	}

	.lumina-capture-model-chip__label {
		font-weight: 600;
		flex-shrink: 0;
	}

	.lumina-capture-model-chip__select {
		flex: 1;
		min-width: 0;
		max-width: 100%;
		font-size: 12px;
	}

	.lumina-capture-meta-bar.is-mobile .lumina-capture-model-chip__select {
		height: auto;
		min-height: 28px;
	}

	.lumina-capture-model-chip__value {
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
</style>
