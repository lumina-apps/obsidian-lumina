<script lang="ts">
	import type LuminaPlugin from "../../../main";
	import { tStore } from "../../../shared/locales/index";
	import type { TranslationKeys } from "../../../shared/locales/locale.types";
	import type {
		VoiceStudioSaveMode,
		VoiceTemplateId,
	} from "../../../shared/types/voice.types";
	import TemplatePreviewEditorPane, {
		type TemplatePreviewChip,
		type TemplatePreviewLiveResult,
	} from "../../../shared/ui/TemplatePreviewEditorPane.svelte";
	import {
		type VoiceTemplatePreviewModel,
		VOICE_CUSTOM_TEMPLATE_VARIABLE_SPECS,
		buildBuiltinVoiceTemplatePreview,
		buildRenderedCustomTemplatePreview,
		resolveVoiceTemplatePreviewModel,
	} from "../llm/voiceCustomTemplate";

	let {
		plugin,
		templateId,
		saveMode,
		isPro,
		isLockedProPreview = false,
		customTemplatePath = "",
		isCreatingStarter = false,
		onUpgradePro,
		onSwitchToFreeTemplate,
		onPickCustomTemplate,
		onCreateStarterTemplate,
	}: {
		plugin: LuminaPlugin;
		templateId: VoiceTemplateId;
		saveMode: VoiceStudioSaveMode;
		isPro: boolean;
		isLockedProPreview?: boolean;
		customTemplatePath?: string;
		isCreatingStarter?: boolean;
		onUpgradePro?: () => void;
		onSwitchToFreeTemplate?: () => void;
		onPickCustomTemplate?: () => void;
		onCreateStarterTemplate?: () => void | Promise<void>;
	} = $props();

	let vaultRevision = $state(0);
	let previewModel = $state<VoiceTemplatePreviewModel | null>(null);

	// 볼트 내 커스텀 템플릿 파일 수정·생성·삭제·이름변경을 실시간 감지
	$effect(() => {
		if (templateId !== "custom" || !isPro) return;
		const vault = plugin.app?.vault;
		if (!vault || typeof vault.on !== "function" || typeof vault.offref !== "function") {
			return;
		}
		const bump = () => {
			vaultRevision += 1;
		};
		const refs = [
			vault.on("create", bump),
			vault.on("modify", bump),
			vault.on("delete", bump),
			vault.on("rename", bump),
		];
		return () => {
			for (const ref of refs) {
				vault.offref(ref);
			}
		};
	});

	const templateLabelKey = $derived.by((): TranslationKeys => {
		switch (templateId) {
			case "meeting":
				return "voiceNote.templates.meeting";
			case "daily-journal":
				return "voiceNote.templates.dailyJournal";
			case "verbatim":
				return "voiceNote.templates.verbatim";
			case "custom":
				return "voiceNote.templates.custom";
			case "clean":
			default:
				return "voiceNote.templates.clean";
		}
	});

	const syncFallbackModel = $derived.by(() => {
		void $tStore;
		return buildBuiltinVoiceTemplatePreview(templateId);
	});

	$effect(() => {
		void vaultRevision;
		void $tStore;
		const activeTpl = templateId;
		const activePro = isPro;
		if (activeTpl !== "custom" || !activePro) {
			previewModel = null;
			return;
		}
		const activePath = customTemplatePath;

		let cancelled = false;
		void resolveVoiceTemplatePreviewModel(plugin.app, {
			templateId: activeTpl,
			isPro: activePro,
			customTemplatePath: activePath,
		})
			.then((model) => {
				if (!cancelled) {
					previewModel = model;
				}
			})
			.catch(() => {
				if (!cancelled) {
					previewModel = null;
				}
			});
		return () => {
			cancelled = true;
		};
	});

	const effectiveModel = $derived(
		previewModel && previewModel.templateId === templateId ? previewModel : syncFallbackModel,
	);

	function buildVoiceChips(
		frontmatterChips: string[],
		suppressAudioEmbed: boolean,
		suppressRawTranscript: boolean,
	): TemplatePreviewChip[] {
		if (templateId !== "custom") return [];
		const chips: TemplatePreviewChip[] = frontmatterChips.map((text) => ({
			text,
			variant: "mono",
			title:
				saveMode !== "new-note"
					? $tStore("voiceNote.customTemplate.frontmatterNewNoteHint")
					: undefined,
		}));
		if (frontmatterChips.length > 0 && saveMode !== "new-note") {
			chips.push({
				text: $tStore("voiceNote.customTemplate.frontmatterNewNoteHint"),
				variant: "muted",
			});
		}
		if (suppressAudioEmbed) {
			chips.push({
				text: $tStore("voiceNote.customTemplate.suppressAudioBadge"),
				variant: "accent",
			});
		}
		if (suppressRawTranscript) {
			chips.push({
				text: $tStore("voiceNote.customTemplate.suppressTranscriptBadge"),
				variant: "accent",
			});
		}
		return chips;
	}

	const chips = $derived(
		buildVoiceChips(
			effectiveModel.frontmatterChips,
			effectiveModel.suppressAudioEmbed,
			effectiveModel.suppressRawTranscript,
		),
	);

	function buildLiveDraftPreview(draftRaw: string): TemplatePreviewLiveResult {
		void $tStore;
		const rendered = buildRenderedCustomTemplatePreview(draftRaw);
		return {
			markdownBody: rendered.markdownBody,
			chips: buildVoiceChips(
				rendered.frontmatterChips,
				rendered.suppressAudioEmbed,
				rendered.suppressRawTranscript,
			),
		};
	}

	const voiceCompat = {
		root: "lumina-vs-tpl-preview",
		proPill: "lumina-vs-tpl-preview__pro-pill",
		headerActions: "lumina-vs-tpl-preview__head-actions",
		modeBtn: "lumina-vs-tpl-preview__mode-btn",
		proBanner: "lumina-vs-tpl-preview__banner is-pro",
		starterBanner: "lumina-vs-tpl-preview__banner",
		varsToggle: "lumina-vs-tpl-preview__vars-toggle",
		varChip: "lumina-vs-tpl-preview__var-chip",
		editor: "lumina-vs-tpl-preview__editor",
		source: "lumina-vs-tpl-preview__source",
	};
</script>

<TemplatePreviewEditorPane
	app={plugin.app}
	logDomain="voice"
	hoverSource="lumina-voice-studio"
	badgeText={$tStore("common.preview")}
	templateTitle={$tStore(templateLabelKey)}
	isPro={isPro}
	isProTemplate={effectiveModel.isPro}
	{isLockedProPreview}
	isCustomTemplate={templateId === "custom"}
	isCustomVaultFile={effectiveModel.isCustomVaultFile}
	customFilePath={effectiveModel.customFilePath}
	rawTemplateText={effectiveModel.rawTemplateText}
	markdownBody={effectiveModel.markdownBody}
	{chips}
	{buildLiveDraftPreview}
	defaultViewMode="rendered"
	openFileLabel={$tStore("common.openFile")}
	sourceViewLabel={$tStore("voiceNote.customTemplate.sourceViewBtn")}
	renderedViewLabel={$tStore("voiceNote.customTemplate.renderedViewBtn")}
	lockedProNotice={$tStore("voiceNote.customTemplate.lockedProNotice")}
	backToFreeLabel={$tStore("voiceNote.customTemplate.backToFreeBtn")}
	starterHint={effectiveModel.customFileError ?? $tStore("voiceNote.customTemplate.starterHint")}
	createStarterLabel={$tStore("voiceNote.customTemplate.createStarterBtn")}
	pickTemplateLabel={$tStore("voiceNote.customTemplate.pickBtn")}
	{isCreatingStarter}
	variableSpecs={VOICE_CUSTOM_TEMPLATE_VARIABLE_SPECS}
	supportedVarsLabel={$tStore("voiceNote.customTemplate.supportedVarsLabel")}
	copyVarTooltip={$tStore("voiceNote.customTemplate.copyVarTooltip")}
	formatVarCopied={(token) => $tStore("voiceNote.customTemplate.varCopied", { token })}
	{onUpgradePro}
	onSwitchToFree={onSwitchToFreeTemplate}
	onCreateStarter={onCreateStarterTemplate}
	{onPickCustomTemplate}
	compat={voiceCompat}
/>
