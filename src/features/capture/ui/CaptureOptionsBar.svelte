<script lang="ts">
	import type LuminaPlugin from "../../../main";
	import { captureStore } from "../../../core/store/captureStore";
	import { hasProFeature } from "../../../core/store/entitlementStore";
	import { settingsStore } from "../../../core/store/settingsStore";
	import {
		findDailyNoteFileForDate,
		getTodayIsoDate,
	} from "../../../core/vault/dailyNoteService";
	import { tStore } from "../../../shared/locales/index";
	import type {
		CaptureOutputMode,
		CaptureTemplateId,
	} from "../../../shared/types/capture.types";
	import BatchFolderSelect from "../../../shared/ui/BatchFolderSelect.svelte";
	import { requestProUpgrade } from "../../../shared/utils/proUpgradeModal";
	import { listVaultFolders } from "../../../shared/utils/vaultQueryUtils";
	import { subscribeVaultEvents } from "../../../shared/utils/vaultWatchHelper";
	import type { CaptureController } from "../captureController";
	import { resolveSourceCapturePreferences } from "../capturePreferences";
	import { CAPTURE_TEMPLATES } from "../templates/captureTemplates";
	import { validateVaultTemplatePath } from "../templates/customTemplateResolver";
	import CaptureRunBar from "./CaptureRunBar.svelte";
	import CaptureTemplatePreviewPane from "./CaptureTemplatePreviewPane.svelte";
	import CaptureTemplateSelector from "./CaptureTemplateSelector.svelte";

	let {
		plugin,
		controller,
		isMobile,
		isCompactLayout = undefined,
		showOptions,
		showRunBar,
		isGenerating,
		isBusy,
		previewTemplateId = null,
		onPreviewTemplateChange,
		onPickCustomTemplate,
		onBeforeGenerate,
		onFocusUnresolvedSource,
	}: {
		plugin: LuminaPlugin;
		controller: CaptureController;
		isMobile: boolean;
		isCompactLayout?: boolean;
		showOptions: boolean;
		showRunBar: boolean;
		isGenerating: boolean;
		isBusy: boolean;
		previewTemplateId?: CaptureTemplateId | null;
		onPreviewTemplateChange?: (id: CaptureTemplateId | null) => void;
		onPickCustomTemplate?: () => void;
		onBeforeGenerate?: () => void;
		onFocusUnresolvedSource?: (sourceId: string) => void;
	} = $props();

	let showCompactPreview = $state(false);
	const useCompactLayout = $derived(isCompactLayout ?? isMobile);

	const state = $derived($captureStore);
	const isPro = hasProFeature("source-capture");
	const liveSettings = $derived($settingsStore ?? plugin.settings);
	const capturePrefs = $derived(resolveSourceCapturePreferences(liveSettings));
	const isDailyOutput = $derived(state.outputMode === "daily-note");

	/** 볼트 파일·폴더 생성·삭제·이름변경 시 폴더 목록과 커스텀 템플릿 존재 여부를 즉시 재평가하기 위한 리비전 */
	let vaultRevision = $state(0);
	let resolvedDailyNotePath = $state(`${getTodayIsoDate()}.md`);

	const folders = $derived.by(() => {
		void vaultRevision;
		const list = listVaultFolders(plugin.app);
		return list.includes("") ? list : ["", ...list];
	});

	$effect(() =>
		subscribeVaultEvents(plugin.app, ["create", "delete", "rename"], () => {
			vaultRevision += 1;
		}),
	);

	// 데일리노트 추가 모드일 때 옵시디언 Daily Notes / Periodic Notes 설정 기준 실제 저장 경로를 해석해 표시합니다.
	$effect(() => {
		if (!isDailyOutput) return;
		void vaultRevision;
		void liveSettings;
		let cancelled = false;
		void findDailyNoteFileForDate(plugin.app, undefined, { matchMode: "unique" })
			.then((res) => {
				if (!cancelled && res.path) {
					resolvedDailyNotePath = res.path;
				}
			})
			.catch(() => {
				if (!cancelled) {
					resolvedDailyNotePath = `${getTodayIsoDate()}.md`;
				}
			});
		return () => {
			cancelled = true;
		};
	});

	const dailyNoteTargetDisplay = $derived(
		capturePrefs.dailyNoteHeading
			? `${resolvedDailyNotePath} · ${capturePrefs.dailyNoteHeading}`
			: resolvedDailyNotePath,
	);

	const showDailyBatchHint = $derived(
		isDailyOutput && state.batchMode === "batch" && state.sources.length > 1,
	);

	/** 커스텀 템플릿 선택 시 경로 미지정 또는 파일 미존재 경고 문구 */
	const customTemplateError = $derived.by(() => {
		void vaultRevision;
		if (state.templateId !== "custom") return null;
		const validation = validateVaultTemplatePath(plugin.app, state.customTemplatePath);
		if (validation.ok) return null;
		if (validation.reason === "missing") {
			return $tStore("sourceCapture.errors.customTemplateMissing");
		}
		return $tStore("sourceCapture.errors.customTemplateNotFound", {
			path: validation.normalizedPath,
		});
	});

	const displayedTemplateId = $derived(previewTemplateId ?? state.templateId);

	const selectedTemplate = $derived(
		CAPTURE_TEMPLATES.find((tpl) => tpl.id === displayedTemplateId) ?? CAPTURE_TEMPLATES[1],
	);

	const isLockedProPreview = $derived(!$isPro && selectedTemplate.isPro);

	const showComparisonSingleSourceWarn = $derived(
		displayedTemplateId === "comparison" && state.sources.length === 1,
	);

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
			<CaptureTemplateSelector
				{plugin}
				{controller}
				isPro={$isPro}
				{isBusy}
				{isMobile}
				{vaultRevision}
				{displayedTemplateId}
				selectedTemplateDescKey={selectedTemplate.descKey}
				{customTemplateError}
				{onPreviewTemplateChange}
				{onPickCustomTemplate}
			/>

			<div class="lumina-capture-option-field">
				{#if isDailyOutput}
					<label for="capture-daily-note-target">{$tStore("sourceCapture.options.dailyNoteTarget")}</label>
					<input
						id="capture-daily-note-target"
						type="text"
						class="lumina-capture-daily-target"
						value={dailyNoteTargetDisplay}
						title={dailyNoteTargetDisplay}
						readonly
						aria-readonly="true"
					/>
				{:else}
					<label for="capture-folder-input">{$tStore("sourceCapture.options.folder")}</label>
					<BatchFolderSelect
						id="capture-folder-input"
						folders={folders}
						value={state.targetFolder}
						placeholder={$tStore("sourceCapture.options.folderPlaceholder")}
						disabled={isBusy}
						onChange={(val) => captureStore.update((prev) => ({ ...prev, targetFolder: val }))}
					/>
				{/if}
			</div>

			<div class="lumina-capture-option-field">
				<label for="capture-output-mode">{$tStore("sourceCapture.options.outputMode")}</label>
				<select
					id="capture-output-mode"
					class="dropdown lumina-capture-select"
					value={state.outputMode === "daily-note" ? "daily-note" : "save-only"}
					onchange={handleOutputModeChange}
					disabled={isBusy}
				>
					<option value="save-only">{$tStore("sourceCapture.options.modeNewNote")}</option>
					<option value="daily-note">{$tStore("sourceCapture.options.modeDailyNote")}</option>
				</select>
			</div>

			<div class="lumina-capture-option-field lumina-capture-option-field--checkbox">
				<label class="lumina-capture-checkbox-row" class:is-disabled={isBusy}>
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
		</div>

		{#if useCompactLayout}
			<div class="lumina-capture-option-hint-row">
				<div class="lumina-capture-option-hint" title={$tStore(selectedTemplate.descKey)}>
					{$tStore(selectedTemplate.descKey)}
				</div>
				<button
					type="button"
					class="lumina-capture-preview-toggle-btn"
					aria-expanded={showCompactPreview}
					onclick={() => (showCompactPreview = !showCompactPreview)}
				>
					{$tStore("sourceCapture.preview.toggleStructureBtn")} {showCompactPreview ? "▴" : "▾"}
				</button>
			</div>

			{#if showCompactPreview}
				<CaptureTemplatePreviewPane
					{plugin}
					templateId={displayedTemplateId}
					isPro={$isPro}
					{isLockedProPreview}
					customTemplatePath={state.customTemplatePath}
					sampleSource={state.sources[0]}
					secondarySource={state.sources[1]}
					compact={true}
					onUpgradePro={() =>
						requestProUpgrade(plugin.app, {
							focusFeature: "source-capture",
							reasonMessage: $tStore("proUpgrade.contextCaptureTemplate"),
						})}
					onSwitchToFreeTemplate={() => onPreviewTemplateChange?.(null)}
					onSelectCustomTemplatePath={(path) => controller.setCustomTemplatePath(path)}
					{onPickCustomTemplate}
				/>
			{/if}
		{/if}

		{#if showDailyBatchHint}
			<div class="lumina-capture-daily-batch-hint" role="status">
				{$tStore("sourceCapture.options.dailyNoteBatchHint", { path: dailyNoteTargetDisplay })}
			</div>
		{/if}

		{#if showComparisonSingleSourceWarn}
			<div class="lumina-capture-comparison-warn" role="status">
				{$tStore("sourceCapture.options.comparisonSingleSourceWarn")}
			</div>
		{/if}
	{/if}

	<!-- 생성 버튼 & 진행 상태 (모바일 Studio 미리보기 탭에서는 생성 버튼 중복 노출 숨김) -->
	{#if showRunBar}
		<CaptureRunBar
			{plugin}
			{controller}
			isPro={$isPro}
			{isGenerating}
			{isBusy}
			{showOptions}
			{isLockedProPreview}
			{customTemplateError}
			{onPreviewTemplateChange}
			{onBeforeGenerate}
			{onFocusUnresolvedSource}
		/>
	{/if}
</div>
{/if}

<style>
	.lumina-capture-options-wrap {
		display: flex;
		flex-direction: column;
		gap: 10px;
		container-type: inline-size;
		container-name: capture-options;
	}

	/* 4개 옵션(템플릿·폴더·저장방식·자동위키링크)을 2×2 기본으로 배치해 3+1 고아 셀을 방지 */
	.lumina-capture-options {
		display: grid;
		grid-template-columns: repeat(2, minmax(0, 1fr));
		gap: 8px;
		align-items: start;
	}

	@container capture-options (min-width: 600px) {
		.lumina-capture-options {
			grid-template-columns: repeat(4, minmax(0, 1fr));
		}
	}

	@container capture-options (max-width: 280px) {
		.lumina-capture-options {
			grid-template-columns: 1fr;
		}

		.lumina-capture-option-field--checkbox {
			padding-top: 0;
		}
	}

	/* 형제 필드의 상단 라벨(line-height 1.3 + gap 4px) 높이와 맞춰 select 기준선에 정렬 */
	.lumina-capture-option-field--checkbox {
		padding-top: calc(1.3em + 4px);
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

	/* Obsidian 네이티브 select.dropdown의 쉐브론 아이콘(background-image)을 유지하면서 클릭 가능한 드롭다운 외형을 명확히 표시 */
	.lumina-capture-option-field select.lumina-capture-select {
		box-sizing: border-box;
		width: 100%;
		min-width: 0;
		height: var(--input-height, 30px);
		padding-inline: 8px 28px;
		border-radius: 6px;
		border: 1px solid var(--background-modifier-border);
		background-color: var(--interactive-normal);
		color: var(--text-normal);
		font-size: 12px;
		box-shadow: none;
		text-overflow: ellipsis;
		cursor: pointer;
		transition: border-color 0.15s ease, background-color 0.15s ease;
	}

	.lumina-capture-option-field select.lumina-capture-select:hover:not(:disabled) {
		border-color: var(--background-modifier-border-hover);
		background-color: var(--interactive-hover);
	}

	.lumina-capture-option-field select.lumina-capture-select:focus-visible {
		outline: none;
		border-color: var(--interactive-accent);
		box-shadow: 0 0 0 2px color-mix(in srgb, var(--interactive-accent) 20%, transparent);
	}

	.lumina-capture-option-field select.lumina-capture-select:disabled {
		opacity: 0.55;
		cursor: not-allowed;
	}

	/* 세로 flex-direction 컬럼에서 BatchFolderSelect의 flex: 1 1 0이 세로축으로 작용하지 않도록 보정 */
	.lumina-capture-option-field :global(.lumina-folder-select) {
		flex: 0 0 auto;
	}

	.lumina-capture-option-field input.lumina-capture-daily-target {
		box-sizing: border-box;
		width: 100%;
		min-width: 0;
		height: var(--input-height, 30px);
		padding-inline: 8px;
		border-radius: 6px;
		border: 1px dashed var(--background-modifier-border);
		background-color: var(--background-secondary);
		color: var(--text-muted);
		font-size: 12px;
		text-overflow: ellipsis;
		box-shadow: none;
		cursor: default;
	}

	.lumina-capture-daily-batch-hint {
		padding: 5px 8px;
		border-radius: 6px;
		font-size: 0.78em;
		line-height: 1.35;
		color: var(--text-muted);
		border: 1px solid color-mix(in srgb, var(--interactive-accent) 35%, transparent);
		background: color-mix(in srgb, var(--interactive-accent) 8%, var(--background-secondary));
	}

	.lumina-capture-comparison-warn {
		padding: 5px 8px;
		border-radius: 6px;
		font-size: 0.78em;
		line-height: 1.35;
		color: var(--text-warning);
		border: 1px solid color-mix(in srgb, var(--text-warning) 45%, transparent);
		background: color-mix(in srgb, var(--text-warning) 10%, transparent);
	}

	.lumina-capture-option-field .lumina-capture-checkbox-row {
		display: inline-flex;
		align-items: center;
		width: 100%;
		min-height: var(--input-height, 30px);
		box-sizing: border-box;
		gap: 6px;
		font-size: 0.96em;
		font-weight: 400;
		color: var(--text-normal);
		padding: 4px 8px;
		border-radius: 6px;
		background: var(--background-secondary);
		border: 1px solid var(--background-modifier-border);
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
		cursor: pointer;
	}

	.lumina-capture-option-field .lumina-capture-checkbox-row.is-disabled {
		opacity: 0.55;
		cursor: not-allowed;
	}

	.lumina-capture-option-field .lumina-capture-checkbox-row.is-disabled input {
		cursor: not-allowed;
	}

	.lumina-capture-options-wrap.is-mobile .lumina-capture-option-field select.lumina-capture-select {
		height: auto;
		min-height: 34px;
		padding-block: 5px;
		padding-inline: 8px 30px;
	}

	.lumina-capture-options-wrap.is-mobile .lumina-capture-option-field input.lumina-capture-daily-target {
		min-height: 34px;
	}

	.lumina-capture-options-wrap.is-mobile .lumina-capture-checkbox-row {
		min-height: 34px;
	}

	.lumina-capture-option-hint-row {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 8px;
		margin-top: -4px;
	}

	.lumina-capture-option-hint {
		flex: 1;
		min-width: 0;
		font-size: 0.78em;
		color: var(--text-muted);
		line-height: 1.3;
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
	}

	button.lumina-capture-preview-toggle-btn {
		height: auto;
		padding: 2px 4px;
		border: none;
		background: transparent;
		box-shadow: none;
		color: var(--interactive-accent);
		font-size: 0.76em;
		font-weight: 600;
		cursor: pointer;
		flex-shrink: 0;
	}
</style>
