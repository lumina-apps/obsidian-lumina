<script lang="ts">
	import type LuminaPlugin from "../../../main";
	import { captureStore } from "../../../core/store/captureStore";
	import { settingsStore } from "../../../core/store/settingsStore";
	import { debugLogger } from "../../../shared/debugLogger";
	import { tStore } from "../../../shared/locales/index";
	import type { TranslationKeys } from "../../../shared/locales/locale.types";
	import type { CaptureTemplateId } from "../../../shared/types/capture.types";
	import { normalizeError } from "../../../shared/utils/errorUtils";
	import { requestProUpgrade } from "../../../shared/utils/proUpgradeModal";
	import {
		DEFAULT_DAILY_EVENING_STARTER_BASENAME,
		DEFAULT_DAILY_MORNING_STARTER_BASENAME,
		DEFAULT_DAILY_ROLLUP_STARTER_BASENAME,
		DEFAULT_DAILY_TEMPLATE_FOLDER,
		DEFAULT_RESEARCH_STARTER_BASENAME,
		DEFAULT_RESEARCH_TEMPLATE_FOLDER,
		DEFAULT_VOICE_STARTER_BASENAME,
		DEFAULT_VOICE_TEMPLATE_FOLDER,
	} from "../../../shared/utils/vaultTemplateUtils";
	import type { CaptureController } from "../captureController";
	import { resolveSourceCapturePreferences } from "../capturePreferences";
	import { CAPTURE_TEMPLATES } from "../templates/captureTemplates";
	import {
		createStarterCustomTemplateFile,
		listCustomTemplatesInFolder,
		resolveStarterCustomTemplatePath,
	} from "../templates/customTemplateResolver";

	let {
		plugin,
		controller,
		isPro,
		isBusy,
		isMobile,
		vaultRevision,
		displayedTemplateId,
		selectedTemplateDescKey,
		customTemplateError,
		onPreviewTemplateChange,
		onPickCustomTemplate,
	}: {
		plugin: LuminaPlugin;
		controller: CaptureController;
		isPro: boolean;
		isBusy: boolean;
		isMobile: boolean;
		vaultRevision: number;
		displayedTemplateId: CaptureTemplateId;
		selectedTemplateDescKey: TranslationKeys;
		customTemplateError: string | null;
		onPreviewTemplateChange?: (id: CaptureTemplateId | null) => void;
		onPickCustomTemplate?: () => void;
	} = $props();

	let isCreatingStarter = $state(false);

	const state = $derived($captureStore);
	const liveSettings = $derived($settingsStore ?? plugin.settings);
	const prefs = $derived(resolveSourceCapturePreferences(liveSettings));

	const folderTemplates = $derived.by(() => {
		void vaultRevision;
		if (!isPro || !prefs.customTemplateFolder) return [];
		return listCustomTemplatesInFolder(plugin.app, prefs.customTemplateFolder, {
			excludeFolders: [
				liveSettings.deepResearch?.customTemplateFolder,
				DEFAULT_RESEARCH_TEMPLATE_FOLDER,
				DEFAULT_DAILY_TEMPLATE_FOLDER,
				DEFAULT_VOICE_TEMPLATE_FOLDER,
			],
			excludePaths: [
				liveSettings.deepResearch?.customTemplatePath,
				liveSettings.voiceNote?.customTemplatePath,
				liveSettings.dailyNote?.customBriefingTemplatePath,
				liveSettings.dailyNote?.customWrapupTemplatePath,
				liveSettings.dailyNote?.customRollupTemplatePath,
			],
			excludeStarterBasenames: [
				DEFAULT_RESEARCH_STARTER_BASENAME,
				DEFAULT_DAILY_MORNING_STARTER_BASENAME,
				DEFAULT_DAILY_EVENING_STARTER_BASENAME,
				DEFAULT_DAILY_ROLLUP_STARTER_BASENAME,
				DEFAULT_VOICE_STARTER_BASENAME,
			],
			keepPaths: [prefs.customTemplatePath, state.customTemplatePath],
		});
	});

	const templateSelectValue = $derived.by(() => {
		if (
			isPro &&
			state.templateId === "custom" &&
			folderTemplates.some((f) => f.path === state.customTemplatePath)
		) {
			return `custom-file:${state.customTemplatePath}`;
		}
		return displayedTemplateId;
	});

	function handleTemplateChange(e: Event): void {
		const rawVal = (e.currentTarget as HTMLSelectElement).value;
		if (rawVal.startsWith("custom-file:")) {
			const filePath = rawVal.slice("custom-file:".length);
			if (!isPro) {
				(e.currentTarget as HTMLSelectElement).value = templateSelectValue;
				requestProUpgrade(plugin.app, {
					focusFeature: "source-capture",
					reasonMessage: $tStore("proUpgrade.contextCaptureTemplate"),
				});
				return;
			}
			onPreviewTemplateChange?.(null);
			captureStore.update((prev) => ({
				...prev,
				templateId: "custom",
				...(prev.phase === "error"
					? { phase: prev.draft ? "review" : "idle", errorMessage: null }
					: {}),
			}));
			controller.setCustomTemplatePath(filePath);
			return;
		}
		const val = rawVal as CaptureTemplateId;
		const tpl = CAPTURE_TEMPLATES.find((item) => item.id === val);
		if (tpl?.isPro && !isPro) {
			if (onPreviewTemplateChange) {
				onPreviewTemplateChange(val);
				return;
			}
			requestProUpgrade(plugin.app, {
				focusFeature: "source-capture",
				reasonMessage: $tStore("proUpgrade.contextCaptureTemplate"),
			});
			(e.currentTarget as HTMLSelectElement).value = state.templateId;
			return;
		}
		onPreviewTemplateChange?.(null);
		captureStore.update((prev) => ({
			...prev,
			templateId: val,
			...(prev.phase === "error"
				? { phase: prev.draft ? "review" : "idle", errorMessage: null }
				: {}),
		}));
	}

	async function handleCreateStarterTemplate(): Promise<void> {
		if (!isPro || isCreatingStarter || isBusy) return;
		isCreatingStarter = true;
		try {
			const preferredPath = resolveStarterCustomTemplatePath(
				prefs.customTemplateFolder,
				plugin.app,
			);
			const created = await createStarterCustomTemplateFile(plugin.app, preferredPath);
			controller.setCustomTemplatePath(created.path);
		} catch (err) {
			debugLogger.logError("capture", normalizeError(err, String(err)));
		} finally {
			isCreatingStarter = false;
		}
	}

	/** 커스텀 템플릿 경고 상태에서 기본 요약 템플릿으로 즉시 전환 */
	function handleSwitchToSummary(): void {
		onPreviewTemplateChange?.(null);
		captureStore.update((prev) => ({
			...prev,
			templateId: "summary",
			...(prev.phase === "error"
				? { phase: prev.draft ? "review" : "idle", errorMessage: null }
				: {}),
		}));
	}
</script>

<!-- 래퍼 없이 렌더링해 부모 `.lumina-capture-options` CSS Grid 직계 자식 계약을 유지 -->
<div class="lumina-capture-option-field" class:is-mobile={isMobile}>
	<label for="capture-template-select">{$tStore("sourceCapture.options.template")}</label>
	<select
		id="capture-template-select"
		class="dropdown lumina-capture-select"
		value={templateSelectValue}
		title={$tStore(selectedTemplateDescKey)}
		onchange={handleTemplateChange}
		disabled={isBusy}
	>
		{#if folderTemplates.length > 0}
			<optgroup label={$tStore("sourceCapture.options.builtinTemplatesGroup")}>
				{#each CAPTURE_TEMPLATES as tpl (tpl.id)}
					<option value={tpl.id}>
						{$tStore(tpl.labelKey)}{tpl.isPro && !isPro ? " 🔒 PRO" : ""}
					</option>
				{/each}
			</optgroup>
			<optgroup label={$tStore("sourceCapture.options.customTemplatesFolderGroup")}>
				{#each folderTemplates as file (file.path)}
					<option value={`custom-file:${file.path}`}>{file.basename}</option>
				{/each}
			</optgroup>
		{:else}
			{#each CAPTURE_TEMPLATES as tpl (tpl.id)}
				<option value={tpl.id}>
					{$tStore(tpl.labelKey)}{tpl.isPro && !isPro ? " 🔒 PRO" : ""}
				</option>
			{/each}
		{/if}
	</select>
</div>

{#if state.templateId === "custom"}
	<div
		class="lumina-capture-option-field lumina-capture-option-field--full"
		class:is-mobile={isMobile}
	>
		<label for="capture-custom-tpl-input">{$tStore("sourceCapture.options.customTemplatePath")}</label>
		<div class="lumina-capture-custom-tpl-row">
			<input
				id="capture-custom-tpl-input"
				type="text"
				class:is-invalid={Boolean(customTemplateError)}
				aria-invalid={Boolean(customTemplateError)}
				value={state.customTemplatePath}
				disabled={isBusy}
				placeholder="Templates/SourceCapture/Lumina Source Template.md"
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
			<button
				type="button"
				class="lumina-capture-btn-sm"
				disabled={isBusy || isCreatingStarter}
				onclick={() => void handleCreateStarterTemplate()}
			>
				{$tStore("sourceCapture.preview.createStarterShortBtn")}
			</button>
		</div>
		{#if customTemplateError}
			<div class="lumina-capture-custom-tpl-warn" role="alert">
				<span>{customTemplateError}</span>
				<button
					type="button"
					class="lumina-capture-custom-tpl-switch"
					disabled={isBusy}
					onclick={handleSwitchToSummary}
				>
					{$tStore("sourceCapture.options.switchToSummaryBtn")}
				</button>
			</div>
		{/if}
	</div>
{/if}

<style>
	.lumina-capture-option-field {
		display: flex;
		flex-direction: column;
		gap: 4px;
		min-width: 0;
		font-size: 0.84em;
	}

	.lumina-capture-option-field--full {
		grid-column: 1 / -1;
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

	.lumina-capture-option-field.is-mobile select.lumina-capture-select {
		height: auto;
		min-height: 34px;
		padding-block: 5px;
		padding-inline: 8px 30px;
	}

	.lumina-capture-option-field.is-mobile .lumina-capture-custom-tpl-row input {
		height: auto;
		min-height: 28px;
	}

	.lumina-capture-custom-tpl-row {
		display: flex;
		flex-wrap: wrap;
		gap: 6px;
		align-items: center;
	}

	.lumina-capture-custom-tpl-row input {
		box-sizing: border-box;
		flex: 1 1 120px;
		min-width: 0;
		font-size: 12px;
	}

	.lumina-capture-custom-tpl-row input.is-invalid {
		border-color: var(--text-warning);
	}

	.lumina-capture-custom-tpl-warn {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 6px;
		margin-top: 2px;
		padding: 5px 8px;
		border-radius: 6px;
		font-size: 0.9em;
		line-height: 1.35;
		color: var(--text-warning);
		border: 1px solid color-mix(in srgb, var(--text-warning) 45%, transparent);
		background: color-mix(in srgb, var(--text-warning) 10%, transparent);
	}

	.lumina-capture-custom-tpl-switch {
		padding: 0;
		border: none;
		background: transparent;
		box-shadow: none;
		color: var(--interactive-accent);
		font-size: inherit;
		font-weight: 600;
		text-decoration: underline;
		cursor: pointer;
	}

	.lumina-capture-custom-tpl-switch:disabled {
		opacity: 0.5;
		cursor: not-allowed;
	}
</style>
