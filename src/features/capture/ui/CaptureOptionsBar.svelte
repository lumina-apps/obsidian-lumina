<script lang="ts">
	import type LuminaPlugin from "../../../main";
	import { captureStore } from "../../../core/store/captureStore";
	import { sessionModelId, sessionProviderId } from "../../../core/store/chatStore";
	import { hasProFeature } from "../../../core/store/entitlementStore";
	import { settingsStore } from "../../../core/store/settingsStore";
	import { tStore } from "../../../shared/locales/index";
	import BatchFolderSelect from "../../../shared/ui/BatchFolderSelect.svelte";
	import { requestProUpgrade } from "../../../shared/utils/proUpgradeModal";
	import { listVaultFolders } from "../../../shared/utils/vaultQueryUtils";
	import type {
		CaptureOutputMode,
		CaptureTemplateId,
	} from "../../../shared/types/capture.types";
	import { PROVIDER_LABELS } from "../../../shared/types/settings.types";
	import type { CaptureController } from "../captureController";
	import {
		resolveCaptureLlmProviderAndModel,
		resolveSourceCapturePreferences,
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

	const canGenerateFirstOnly = $derived(
		!isBusy &&
			state.sources.length > 0 &&
			state.sources[0]?.status !== "prefetching" &&
			!state.sources[0]?.lockedByFreeTier,
	);

	const selectedTemplate = $derived(
		CAPTURE_TEMPLATES.find((tpl) => tpl.id === state.templateId) ?? CAPTURE_TEMPLATES[1],
	);

	const activeModelDisplay = $derived.by(() => {
		const liveSettings = $settingsStore ?? plugin.settings;
		void $sessionProviderId;
		void $sessionModelId;
		if (!selectedTemplate.usesLlm) {
			return { status: "none" as const, text: $tStore("sourceCapture.modelNoLlm") };
		}
		const prefs = resolveSourceCapturePreferences(liveSettings);
		const resolved = resolveCaptureLlmProviderAndModel(plugin, prefs);
		if (!resolved) {
			return { status: "missing" as const, text: $tStore("sourceCapture.modelNotConfigured") };
		}
		const provLabel = PROVIDER_LABELS[resolved.providerConfig.type] ?? resolved.providerConfig.type;
		return { status: "ready" as const, text: `[${provLabel}] ${resolved.modelId}` };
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
			class:is-missing={activeModelDisplay.status === "missing"}
		>
			<span class="lumina-capture-model-chip__label">{$tStore("sourceCapture.modelLabel")}:</span>
			<span class="lumina-capture-model-chip__value">{activeModelDisplay.text}</span>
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
					{#if hasAnyLockedSource && state.sources.length > 1 && !state.sources[0]?.lockedByFreeTier}
						<button
							type="button"
							class="lumina-capture-btn-sm"
							disabled={!canGenerateFirstOnly}
							onclick={() => {
								onBeforeGenerate?.();
								void controller.generateDraft({ firstSourceOnly: true });
							}}
						>
							{$tStore("sourceCapture.runFirstOnlyBtn")}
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
		align-items: end;
	}

	.lumina-capture-option-field {
		display: flex;
		flex-direction: column;
		gap: 4px;
		font-size: 0.84em;
	}

	.lumina-capture-option-field label {
		color: var(--text-muted);
		font-weight: 500;
	}

	.lumina-capture-custom-tpl-row {
		display: flex;
		gap: 6px;
		align-items: center;
	}

	.lumina-capture-custom-tpl-row input {
		flex: 1;
		min-width: 0;
	}

	.lumina-capture-checkbox-row {
		display: inline-flex;
		align-items: center;
		gap: 6px;
		font-size: 0.85em;
		padding: 6px 0;
		cursor: pointer;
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
