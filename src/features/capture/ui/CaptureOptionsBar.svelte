<script lang="ts">
	import type LuminaPlugin from "../../../main";
	import { captureStore } from "../../../core/store/captureStore";
	import { sessionModelId, sessionProviderId } from "../../../core/store/chatStore";
	import { FREE_MAX_CAPTURE_SOURCES, hasProFeature } from "../../../core/store/entitlementStore";
	import { settingsStore } from "../../../core/store/settingsStore";
	import { debugLogger } from "../../../shared/debugLogger";
	import { tStore } from "../../../shared/locales/index";
	import BatchFolderSelect from "../../../shared/ui/BatchFolderSelect.svelte";
	import { normalizeError } from "../../../shared/utils/errorUtils";
	import { parseProviderModelValue, toProviderModelValue } from "../../../shared/utils/modelUtils";
	import { requestProUpgrade } from "../../../shared/utils/proUpgradeModal";
	import { listVaultFolders } from "../../../shared/utils/vaultQueryUtils";
	import type {
		CaptureOutputMode,
		CaptureTemplateId,
	} from "../../../shared/types/capture.types";
	import { PROVIDER_LABELS } from "../../../shared/types/settings.types";
	import type { CaptureController } from "../captureController";
	import {
		getCaptureEligibleLlmProviders,
		resolveCaptureLlmProviderAndModel,
		resolveSourceCapturePreferences,
		updateSourceCapturePreferences,
	} from "../capturePreferences";
	import { MAP_REDUCE_MAX_CHUNKS } from "../synthesis/mapReduceSummarizer";
	import { CAPTURE_TEMPLATES } from "../templates/captureTemplates";

	let {
		plugin,
		controller,
		mode,
		isMobile,
		showOptions,
		showRunBar,
		isGenerating,
		isBusy,
		onPickCustomTemplate,
		onBeforeGenerate,
	}: {
		plugin: LuminaPlugin;
		controller: CaptureController;
		mode: "modal" | "studio";
		isMobile: boolean;
		showOptions: boolean;
		showRunBar: boolean;
		isGenerating: boolean;
		isBusy: boolean;
		onPickCustomTemplate?: () => void;
		onBeforeGenerate?: () => void;
	} = $props();

	const state = $derived($captureStore);
	const isPro = hasProFeature("source-capture");

	const folders = $derived.by(() => {
		const list = listVaultFolders(plugin.app);
		return list.includes("") ? list : ["", ...list];
	});

	const hasAnyLockedSource = $derived(
		!$isPro && state.sources.some((s) => s.lockedByFreeTier),
	);

	const isPrefetching = $derived(state.sources.some((s) => s.status === "prefetching"));

	const canGenerate = $derived(
		!isBusy &&
			state.sources.length > 0 &&
			!isPrefetching,
	);

	const freeUnlockedSources = $derived(
		state.sources
			.slice(0, FREE_MAX_CAPTURE_SOURCES)
			.filter((s) => !s.lockedByFreeTier),
	);

	const canGenerateFreeOnly = $derived(
		!isBusy &&
			freeUnlockedSources.length > 0 &&
			freeUnlockedSources.every((s) => s.status !== "prefetching"),
	);

	const selectedTemplate = $derived(
		CAPTURE_TEMPLATES.find((tpl) => tpl.id === state.templateId) ?? CAPTURE_TEMPLATES[1],
	);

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

	/** Pro 대용량 PDF 사전 경고용 유효 페이지 수 산정 (페이지 범위를 좁힌 경우 반영) */
	const largePdfWarningPages = $derived.by(() => {
		if (!$isPro) return 0;
		let totalPages = 0;
		let maxSinglePages = 0;
		for (const src of state.sources) {
			if (src.type !== "pdf") continue;
			const rawPages = src.metadata.numPages ?? 0;
			if (rawPages <= 0) continue;
			const start = typeof src.startPage === "number" && src.startPage > 0 ? Math.min(rawPages, src.startPage) : 1;
			const end = typeof src.endPage === "number" && src.endPage >= start ? Math.min(rawPages, src.endPage) : rawPages;
			const effectivePages = Math.max(0, end - start + 1);
			totalPages += effectivePages;
			if (effectivePages > maxSinglePages) {
				maxSinglePages = effectivePages;
			}
		}
		if (maxSinglePages > 80 || totalPages > 100) {
			return totalPages;
		}
		return 0;
	});

	function handleTemplateChange(e: Event): void {
		const val = (e.currentTarget as HTMLSelectElement).value as CaptureTemplateId;
		const tpl = CAPTURE_TEMPLATES.find((item) => item.id === val);
		if (tpl?.isPro && !$isPro) {
			requestProUpgrade(plugin.app, {
				focusFeature: "source-capture",
				reasonMessage: $tStore("proUpgrade.contextCaptureTemplate"),
			});
			(e.currentTarget as HTMLSelectElement).value = state.templateId;
			return;
		}
		captureStore.update((prev) => ({ ...prev, templateId: val }));
	}

	function handleOutputModeChange(e: Event): void {
		const val = (e.currentTarget as HTMLSelectElement).value as CaptureOutputMode;
		captureStore.update((prev) => ({ ...prev, outputMode: val }));
	}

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

{#if showOptions || showRunBar}
<div class="lumina-capture-options-wrap" class:is-mobile={isMobile}>
	{#if showOptions}
		<!-- 2. 출력 옵션 바 -->
		<div class="lumina-capture-options">
			<div class="lumina-capture-option-field">
				<label for="capture-template-select">{$tStore("sourceCapture.options.template")}</label>
				<select
					id="capture-template-select"
					value={state.templateId}
					onchange={handleTemplateChange}
					disabled={isBusy}
				>
					{#each CAPTURE_TEMPLATES as tpl (tpl.id)}
						<option value={tpl.id}>
							{$tStore(tpl.labelKey)}{tpl.isPro && !$isPro ? " 🔒 PRO" : ""}
						</option>
					{/each}
				</select>
				<div class="lumina-capture-option-hint">{$tStore(selectedTemplate.descKey)}</div>
			</div>

			{#if state.templateId === "custom"}
				<div class="lumina-capture-option-field">
					<label for="capture-custom-tpl-input">{$tStore("sourceCapture.options.customTemplatePath")}</label>
					<div class="lumina-capture-custom-tpl-row">
						<input
							id="capture-custom-tpl-input"
							type="text"
							value={state.customTemplatePath}
							disabled={isBusy}
							placeholder="Templates/Source Note.md"
							oninput={(e) =>
								controller.setCustomTemplatePath((e.currentTarget as HTMLInputElement).value)}
						/>
						{#if onPickCustomTemplate}
							<button
								type="button"
								class="lumina-capture-btn-sm"
								disabled={isBusy}
								onclick={onPickCustomTemplate}
							>
								{$tStore("sourceCapture.pickTemplateBtn")}
							</button>
						{/if}
					</div>
				</div>
			{/if}

			<div class="lumina-capture-option-field">
				<label for="capture-folder-input">{$tStore("sourceCapture.options.folder")}</label>
				<BatchFolderSelect
					id="capture-folder-input"
					folders={folders}
					value={state.targetFolder}
					placeholder={$tStore("sourceCapture.options.folderPlaceholder")}
					disabled={isBusy}
					onChange={(val) => captureStore.update((prev) => ({ ...prev, targetFolder: val }))}
				/>
			</div>

			<div class="lumina-capture-option-field">
				<label for="capture-output-mode">{$tStore("sourceCapture.options.outputMode")}</label>
				<select
					id="capture-output-mode"
					value={state.outputMode}
					onchange={handleOutputModeChange}
					disabled={isBusy}
				>
					<option value="new-note">{$tStore("sourceCapture.options.modeNewNote")}</option>
					{#if mode !== "studio"}
						<option value="cursor-insert">{$tStore("sourceCapture.options.modeCursorInsert")}</option>
					{/if}
					<option value="save-only">{$tStore("sourceCapture.options.modeSaveOnly")}</option>
				</select>
			</div>

			<label class="lumina-capture-checkbox-row">
				<input
					type="checkbox"
					checked={state.autoWikiLink}
					onchange={(e) =>
						captureStore.update((prev) => ({
							...prev,
							autoWikiLink: (e.currentTarget as HTMLInputElement).checked,
						}))}
					disabled={isBusy}
				/>
				<span>{$tStore("sourceCapture.options.autoWikiLink")}</span>
			</label>
		</div>

		<div
			class="lumina-capture-model-chip"
			class:is-missing={selectedTemplate.usesLlm && modelOptions.length === 0}
		>
			{#if !selectedTemplate.usesLlm}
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
	{/if}

	<!-- 생성 버튼 & 진행 상태 (모바일 Studio 미리보기 탭에서는 생성 버튼 중복 노출 숨김) -->
	{#if showRunBar}
		{#if !isGenerating && largePdfWarningPages > 0}
			<div class="lumina-capture-large-warn">
				{$tStore("sourceCapture.largeSourceWarn", {
					pages: largePdfWarningPages,
					maxChunks: MAP_REDUCE_MAX_CHUNKS,
				})}
			</div>
		{/if}
		<div class="lumina-capture-run-bar">
			{#if isGenerating}
				<div class="lumina-capture-progress-row">
					<span class="lumina-capture-progress-text">{state.progressMessage}</span>
					<button
						type="button"
						class="lumina-capture-btn-sm"
						onclick={() => controller.cancelActiveRun()}
					>
						{$tStore("common.cancel")}
					</button>
				</div>
			{:else}
				<div class="lumina-capture-run-actions">
					{#if isPrefetching}
						<span class="lumina-capture-prefetch-hint">
							{$tStore("sourceCapture.waitPrefetchHint")}
						</span>
					{/if}
					{#if hasAnyLockedSource && freeUnlockedSources.length > 0}
						<button
							type="button"
							class="lumina-capture-btn-sm"
							disabled={!canGenerateFreeOnly}
							onclick={() => {
								onBeforeGenerate?.();
								void controller.generateDraft({ freeLimitOnly: true });
							}}
						>
							{$tStore("sourceCapture.runFreeLimitOnlyBtn", { count: freeUnlockedSources.length })}
						</button>
					{/if}
					<button
						type="button"
						class="lumina-capture-generate-btn mod-cta"
						disabled={!canGenerate}
						title={isPrefetching ? $tStore("sourceCapture.waitPrefetchHint") : undefined}
						onclick={() => {
							onBeforeGenerate?.();
							void controller.generateDraft();
						}}
					>
						{$tStore("sourceCapture.generateBtn")}
					</button>
				</div>
			{/if}
		</div>
	{/if}
</div>
{/if}

<style>
	.lumina-capture-options-wrap {
		display: flex;
		flex-direction: column;
		gap: 10px;
	}

	.lumina-capture-options {
		display: grid;
		grid-template-columns: repeat(auto-fit, minmax(160px, 1fr));
		gap: 8px;
		align-items: start;
	}

	.lumina-capture-option-field {
		display: flex;
		flex-direction: column;
		gap: 4px;
		min-width: 0;
		font-size: 0.84em;
	}

	.lumina-capture-option-field label {
		color: var(--text-muted);
		font-weight: 500;
		line-height: 1.3;
	}

	.lumina-capture-option-field select {
		box-sizing: border-box;
		width: 100%;
		min-width: 0;
		font-size: 12px;
	}

	/* 세로 flex-direction 컬럼에서 BatchFolderSelect의 flex: 1 1 0이 세로축으로 작용하지 않도록 보정 */
	.lumina-capture-option-field :global(.lumina-folder-select) {
		flex: 0 0 auto;
	}

	.lumina-capture-custom-tpl-row {
		display: flex;
		gap: 6px;
		align-items: center;
	}

	.lumina-capture-custom-tpl-row input {
		box-sizing: border-box;
		flex: 1;
		min-width: 0;
		font-size: 12px;
	}

	.lumina-capture-checkbox-row {
		display: inline-flex;
		align-items: center;
		align-self: end;
		min-height: var(--input-height, 30px);
		gap: 6px;
		font-size: 0.85em;
		padding: 0;
		cursor: pointer;
	}

	.lumina-capture-options-wrap.is-mobile .lumina-capture-option-field select,
	.lumina-capture-options-wrap.is-mobile .lumina-capture-custom-tpl-row input,
	.lumina-capture-options-wrap.is-mobile .lumina-capture-model-chip__select {
		height: auto;
		min-height: 28px;
	}

	.lumina-capture-options-wrap.is-mobile .lumina-capture-checkbox-row {
		min-height: 28px;
	}

	.lumina-capture-option-hint {
		font-size: 0.88em;
		color: var(--text-muted);
		line-height: 1.35;
	}

	.lumina-capture-model-chip {
		display: flex;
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

	.lumina-capture-model-chip__value {
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}

	.lumina-capture-run-bar {
		display: flex;
		align-items: center;
		justify-content: flex-end;
	}

	.lumina-capture-run-actions {
		display: flex;
		align-items: center;
		gap: 8px;
		width: 100%;
		justify-content: flex-end;
	}

	.lumina-capture-generate-btn {
		padding: 6px 14px;
		font-weight: 600;
	}

	.lumina-capture-prefetch-hint {
		font-size: 0.8em;
		color: var(--text-muted);
		margin-right: auto;
	}
</style>
