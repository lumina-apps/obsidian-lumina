<script lang="ts">
	import type LuminaPlugin from "../../../main";
	import { tStore } from "../../../shared/locales/index";
	import type {
		ResearchDepth,
		ResearchScope,
		ResearchTemplateId,
	} from "../../../shared/types/research.types";
	import TemplatePreviewEditorPane, {
		type TemplatePreviewChip,
		type TemplatePreviewLiveResult,
	} from "../../../shared/ui/TemplatePreviewEditorPane.svelte";
	import { getResearchTemplateDefinition } from "../templates/researchTemplates";
	import {
		type ResearchTemplatePreviewModel,
		buildBuiltinResearchTemplatePreview,
		buildRenderedResearchCustomTemplatePreview,
		resolveResearchTemplatePreviewModel,
	} from "../templates/researchTemplatePreviewBuilder";
	import { subscribeVaultEvents } from "../../../shared/utils/vaultWatchHelper";

	let {
		plugin,
		templateId,
		scope,
		depth,
		isPro,
		isLockedProPreview = false,
		customTemplatePath = "",
		responseLanguage,
		isCreatingStarter = false,
		onUpgradePro,
		onSwitchToBriefing,
		onCreateStarterTemplate,
		onPickCustomTemplate,
	}: {
		plugin: LuminaPlugin;
		templateId: ResearchTemplateId;
		scope: ResearchScope;
		depth: ResearchDepth;
		isPro: boolean;
		isLockedProPreview?: boolean;
		customTemplatePath?: string;
		responseLanguage?: string;
		isCreatingStarter?: boolean;
		onUpgradePro?: () => void;
		onSwitchToBriefing?: () => void;
		onCreateStarterTemplate?: () => void | Promise<void>;
		onPickCustomTemplate?: () => void;
	} = $props();

	const templateDef = $derived(getResearchTemplateDefinition(templateId));

	let vaultRevision = $state(0);
	let previewModel = $state<ResearchTemplatePreviewModel | null>(null);

	// 볼트 내 커스텀 템플릿 파일 수정·생성·삭제·이름변경을 실시간 감지
	$effect(() => {
		if (templateId !== "custom" || !isPro) return;
		return subscribeVaultEvents(
			plugin.app,
			["create", "modify", "delete", "rename"],
			() => {
				vaultRevision += 1;
			},
		);
	});

	const syncFallbackModel = $derived.by(() => {
		// 언어 설정 변경 시 미리보기 본문·스타터 템플릿도 즉시 재계산
		void $tStore;
		return buildBuiltinResearchTemplatePreview(templateId, {
			scope,
			depth,
			isPro,
			responseLanguage,
		});
	});

	$effect(() => {
		void vaultRevision;
		void $tStore;
		const activeTpl = templateId;
		const activePro = isPro;
		const activeScope = scope;
		const activeDepth = depth;
		const activeLang = responseLanguage;
		if (activeTpl !== "custom" || !activePro) {
			previewModel = null;
			return;
		}
		const activePath = customTemplatePath;

		let cancelled = false;
		void resolveResearchTemplatePreviewModel(plugin.app, {
			templateId: activeTpl,
			isPro: activePro,
			customTemplatePath: activePath,
			scope: activeScope,
			depth: activeDepth,
			responseLanguage: activeLang,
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

	function toPreviewChips(list: string[]): TemplatePreviewChip[] {
		return list.map((text) => ({ text, variant: "mono" }));
	}

	const chips = $derived(toPreviewChips(effectiveModel.frontmatterChips));

	function buildLiveDraftPreview(draftRaw: string): TemplatePreviewLiveResult {
		const rendered = buildRenderedResearchCustomTemplatePreview(draftRaw, {
			baseFrontmatterChips: syncFallbackModel.frontmatterChips,
			scope,
			depth,
		});
		return {
			markdownBody: rendered.markdownBody,
			chips: toPreviewChips(rendered.frontmatterChips),
		};
	}

	const researchCompat = {
		root: "lumina-research-tpl-preview",
		badge: "lumina-research-tpl-preview__badge",
		title: "lumina-research-tpl-preview__name",
		proPill: "lumina-research-tpl-preview__pill is-pro",
		filePath: "lumina-research-tpl-preview__file-path",
		headerActions: "lumina-research-tpl-preview__header-actions",
		modeBtn: "lumina-research-tpl-preview__mode-btn",
		proBanner: "lumina-research-tpl-preview__pro-banner",
		proActions: "lumina-research-tpl-preview__pro-actions",
		starterBanner: "lumina-research-tpl-preview__starter-bar",
		starterActions: "lumina-research-tpl-preview__starter-actions",
		chip: "lumina-research-tpl-preview__fm-chip",
		editor: "lumina-research-tpl-preview__editor",
		source: "lumina-research-tpl-preview__source",
		rendered: "lumina-research-tpl-preview__rendered",
		footer: "lumina-research-tpl-preview__footer-note",
	};
</script>

<TemplatePreviewEditorPane
	app={plugin.app}
	logDomain="research"
	hoverSource="lumina-research-studio"
	badgeText={$tStore("deepResearch.preview.structureBadge")}
	templateTitle={$tStore(templateDef.labelKey)}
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
	openFileLabel={$tStore("common.openFile")}
	sourceViewLabel={$tStore("deepResearch.preview.sourceViewBtn")}
	renderedViewLabel={$tStore("deepResearch.preview.renderedViewBtn")}
	lockedProNotice={$tStore("deepResearch.preview.lockedProNotice")}
	backToFreeLabel={$tStore("deepResearch.preview.backToFreeBtn")}
	starterHint={effectiveModel.customFileError ?? $tStore("deepResearch.preview.starterHint")}
	createStarterLabel={$tStore("deepResearch.templates.createStarterBtn")}
	pickTemplateLabel={$tStore("deepResearch.templates.pickTemplateBtn")}
	{isCreatingStarter}
	footerNote={$tStore("deepResearch.preview.autoMetaNotice")}
	{onUpgradePro}
	onSwitchToFree={onSwitchToBriefing}
	onCreateStarter={onCreateStarterTemplate}
	{onPickCustomTemplate}
	compat={researchCompat}
/>
