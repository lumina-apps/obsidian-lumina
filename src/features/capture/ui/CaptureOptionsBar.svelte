<script lang="ts">
	import type LuminaPlugin from "../../../main";
	import { captureStore } from "../../../core/store/captureStore";
	import { hasProFeature } from "../../../core/store/entitlementStore";
	import { tStore } from "../../../shared/locales/index";
	import type {
		CaptureOutputMode,
		CaptureTemplateId,
	} from "../../../shared/types/capture.types";
	import BatchFolderSelect from "../../../shared/ui/BatchFolderSelect.svelte";
	import { requestProUpgrade } from "../../../shared/utils/proUpgradeModal";
	import { listVaultFolders } from "../../../shared/utils/vaultQueryUtils";
	import type { CaptureController } from "../captureController";
	import { CAPTURE_TEMPLATES } from "../templates/captureTemplates";
	import { validateVaultTemplatePath } from "../templates/customTemplateResolver";
	import CaptureModelChip from "./CaptureModelChip.svelte";
	import CaptureRunBar from "./CaptureRunBar.svelte";
	import CaptureTemplatePreviewPane from "./CaptureTemplatePreviewPane.svelte";
	import CaptureTemplateSelector from "./CaptureTemplateSelector.svelte";

	let {
		plugin,
		controller,
		mode,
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
		mode: "modal" | "studio";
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

	const folders = $derived.by(() => {
		const list = listVaultFolders(plugin.app);
		return list.includes("") ? list : ["", ...list];
	});

	/** 볼트 파일 생성·삭제·이름변경 시 커스텀 템플릿 존재 여부를 즉시 재평가하기 위한 리비전 */
	let vaultRevision = $state(0);

	$effect(() => {
		const vault = plugin.app?.vault;
		if (!vault || typeof vault.on !== "function" || typeof vault.offref !== "function") {
			return;
		}
		const bump = () => {
			vaultRevision += 1;
		};
		const refs = [
			vault.on("create", bump),
			vault.on("delete", bump),
			vault.on("rename", bump),
		];
		return () => {
			for (const ref of refs) {
				vault.offref(ref);
			}
		};
	});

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
					<option value="daily-note">{$tStore("sourceCapture.options.modeDailyNote")}</option>
					<option value="save-only">{$tStore("sourceCapture.options.modeSaveOnly")}</option>
				</select>
			</div>

			<div class="lumina-capture-option-field lumina-capture-option-field--checkbox">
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
		</div>

		{#if mode === "modal" || useCompactLayout}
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

		{#if showComparisonSingleSourceWarn}
			<div class="lumina-capture-comparison-warn" role="status">
				{$tStore("sourceCapture.options.comparisonSingleSourceWarn")}
			</div>
		{/if}

		<CaptureModelChip
			{plugin}
			usesLlm={selectedTemplate.usesLlm}
			{isBusy}
			{isMobile}
		/>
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

	.lumina-capture-options-wrap.is-mobile .lumina-capture-option-field select {
		height: auto;
		min-height: 28px;
	}

	.lumina-capture-options-wrap.is-mobile .lumina-capture-checkbox-row {
		min-height: 28px;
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
