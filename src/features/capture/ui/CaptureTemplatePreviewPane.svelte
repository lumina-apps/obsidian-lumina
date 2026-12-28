<script lang="ts">
	import type LuminaPlugin from "../../../main";
	import { settingsStore } from "../../../core/store/settingsStore";
	import { tStore } from "../../../shared/locales/index";
	import type { CaptureSourceItem, CaptureTemplateId } from "../../../shared/types/capture.types";
	import TemplatePreviewEditorPane, {
		type TemplatePreviewChip,
		type TemplatePreviewLiveResult,
	} from "../../../shared/ui/TemplatePreviewEditorPane.svelte";
	import { resolveSourceCapturePreferences } from "../capturePreferences";
	import { getCaptureTemplateDefinition } from "../templates/captureTemplates";
	import {
		CUSTOM_TEMPLATE_VARIABLE_SPECS,
		createStarterCustomTemplateFile,
		resolveStarterCustomTemplatePath,
	} from "../templates/customTemplateResolver";
	import {
		type TemplatePreviewModel,
		buildBuiltinTemplatePreview,
		buildRenderedCaptureCustomTemplatePreview,
		resolveTemplatePreviewModel,
	} from "../templates/templatePreviewBuilder";

	let {
		plugin,
		templateId,
		isPro,
		isLockedProPreview = false,
		customTemplatePath = "",
		sampleSource,
		secondarySource,
		compact = false,
		isStudioFull = false,
		showEmptyHint = false,
		onUpgradePro,
		onSwitchToFreeTemplate,
		onSelectCustomTemplatePath,
		onPickCustomTemplate,
	}: {
		plugin: LuminaPlugin;
		templateId: CaptureTemplateId;
		isPro: boolean;
		isLockedProPreview?: boolean;
		customTemplatePath?: string;
		sampleSource?: CaptureSourceItem;
		secondarySource?: CaptureSourceItem;
		compact?: boolean;
		isStudioFull?: boolean;
		showEmptyHint?: boolean;
		onUpgradePro?: () => void;
		onSwitchToFreeTemplate?: () => void;
		onSelectCustomTemplatePath?: (path: string) => void;
		onPickCustomTemplate?: () => void;
	} = $props();

	const templateDef = $derived(getCaptureTemplateDefinition(templateId));

	let vaultRevision = $state(0);
	let isCreatingStarter = $state(false);
	let previewModel = $state<TemplatePreviewModel | null>(null);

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

	const syncFallbackModel = $derived(
		buildBuiltinTemplatePreview(templateId, {
			sampleSource,
			secondarySource,
		}),
	);

	$effect(() => {
		void vaultRevision;
		const activeTpl = templateId;
		const activePro = isPro;
		if (activeTpl !== "custom" || !activePro) {
			previewModel = null;
			return;
		}
		const activePath = customTemplatePath;
		const firstSrc = sampleSource;
		const secondSrc = secondarySource;

		let cancelled = false;
		void resolveTemplatePreviewModel(plugin.app, {
			templateId: activeTpl,
			isPro: activePro,
			customTemplatePath: activePath,
			sampleSource: firstSrc,
			secondarySource: secondSrc,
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

	function buildCaptureChips(fm: Record<string, unknown>): TemplatePreviewChip[] {
		const chips: TemplatePreviewChip[] = [];
		if (typeof fm.type === "string" && fm.type) {
			chips.push({ text: `type: ${fm.type}`, variant: "mono" });
		} else if (typeof fm.source_type === "string" && fm.source_type) {
			chips.push({ text: `source_type: ${fm.source_type}`, variant: "mono" });
		}
		if (Array.isArray(fm.tags) && fm.tags.length > 0) {
			chips.push({
				text: `tags: ${fm.tags.slice(0, 3).map((x) => `#${String(x)}`).join(" ")}`,
				variant: "mono",
			});
		}
		return chips;
	}

	const chips = $derived(buildCaptureChips(effectiveModel.frontmatterPreview));

	function buildLiveDraftPreview(draftRaw: string): TemplatePreviewLiveResult {
		const rendered = buildRenderedCaptureCustomTemplatePreview(draftRaw, {
			sampleSource,
			secondarySource,
			fallbackFrontmatter: effectiveModel.frontmatterPreview,
		});
		return {
			markdownBody: rendered.markdownBody,
			chips: buildCaptureChips(rendered.frontmatterPreview),
		};
	}

	const liveSettings = $derived($settingsStore ?? plugin.settings);
	const capturePrefs = $derived(resolveSourceCapturePreferences(liveSettings));

	async function handleCreateStarter(): Promise<void> {
		if (!isPro || isCreatingStarter) return;
		isCreatingStarter = true;
		try {
			const preferredPath = resolveStarterCustomTemplatePath(
				capturePrefs.customTemplateFolder,
				plugin.app,
			);
			const created = await createStarterCustomTemplateFile(plugin.app, preferredPath);
			onSelectCustomTemplatePath?.(created.path);
		} finally {
			isCreatingStarter = false;
		}
	}

	const captureCompat = {
		root: "lumina-capture-tpl-preview",
		openBtn: "lumina-capture-tpl-preview__open-btn",
		modeToggle: "lumina-capture-tpl-preview__mode-toggle",
		modeBtn: "lumina-capture-tpl-preview__mode-btn",
		varsToggle: "lumina-capture-tpl-preview__vars-toggle",
		varChip: "lumina-capture-tpl-preview__var-chip",
		editor: "lumina-capture-tpl-preview__editor",
		source: "lumina-capture-tpl-preview__source",
		rendered: "lumina-capture-tpl-preview__rendered",
	};
</script>

<TemplatePreviewEditorPane
	app={plugin.app}
	logDomain="capture"
	hoverSource="lumina-capture-studio"
	badgeText={$tStore("sourceCapture.preview.structureBadge")}
	templateTitle={$tStore(templateDef.labelKey)}
	description={$tStore(templateDef.descKey)}
	secondaryBadgeText={!templateDef.usesLlm ? $tStore("sourceCapture.preview.noLlmBadge") : undefined}
	{isPro}
	isProTemplate={templateDef.isPro}
	{isLockedProPreview}
	isCustomTemplate={templateId === "custom"}
	isCustomVaultFile={effectiveModel.isCustomVaultFile}
	customFilePath={effectiveModel.customFilePath}
	rawTemplateText={effectiveModel.rawTemplateText}
	markdownBody={effectiveModel.markdownBody}
	{chips}
	{buildLiveDraftPreview}
	defaultViewMode="rendered"
	{compact}
	studioFull={isStudioFull}
	openFileLabel={$tStore("sourceCapture.preview.openTemplateBtn")}
	sourceViewLabel={$tStore("sourceCapture.preview.sourceViewBtn")}
	renderedViewLabel={$tStore("sourceCapture.preview.renderedViewBtn")}
	lockedProNotice={$tStore("sourceCapture.preview.lockedProPreviewNotice")}
	backToFreeLabel={$tStore("sourceCapture.preview.backToFreeBtn")}
	starterHint={effectiveModel.customFileError ?? $tStore("sourceCapture.preview.starterHint")}
	createStarterLabel={$tStore("sourceCapture.preview.createStarterBtn")}
	pickTemplateLabel={$tStore("sourceCapture.pickTemplateBtn")}
	{isCreatingStarter}
	variableSpecs={CUSTOM_TEMPLATE_VARIABLE_SPECS}
	supportedVarsLabel={$tStore("sourceCapture.preview.supportedVarsLabel")}
	copyVarTooltip={$tStore("sourceCapture.preview.copyVarTooltip")}
	formatVarCopied={(token) => $tStore("sourceCapture.preview.varCopied", { token })}
	footerNote={showEmptyHint ? $tStore("sourceCapture.emptyPreviewHint") : undefined}
	{onUpgradePro}
	onSwitchToFree={onSwitchToFreeTemplate}
	onCreateStarter={handleCreateStarter}
	{onPickCustomTemplate}
	compat={captureCompat}
/>
