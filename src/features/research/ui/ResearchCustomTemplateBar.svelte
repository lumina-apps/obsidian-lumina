<script lang="ts">
	import { tStore } from "../../../shared/locales/index";
	import CustomTemplatePathBar from "../../../shared/ui/CustomTemplatePathBar.svelte";

	let {
		customTemplatePath,
		customTemplateError,
		isPlanning,
		isCreatingStarter,
		onPathInput,
		onPickCustomTemplate,
		onCreateStarterTemplate,
		onSwitchToBriefing,
	}: {
		customTemplatePath: string;
		customTemplateError: string | null;
		isPlanning: boolean;
		isCreatingStarter: boolean;
		onPathInput: (path: string) => void;
		onPickCustomTemplate?: () => void;
		onCreateStarterTemplate: () => void | Promise<void>;
		onSwitchToBriefing: () => void;
	} = $props();
</script>

<CustomTemplatePathBar
	label={$tStore("deepResearch.templates.customPathLabel")}
	placeholder={$tStore("deepResearch.templates.customPathPlaceholder")}
	value={customTemplatePath}
	error={customTemplateError}
	disabled={isPlanning}
	{isCreatingStarter}
	pickBtnLabel={$tStore("deepResearch.templates.pickTemplateBtn")}
	createStarterBtnLabel={$tStore("deepResearch.templates.createStarterShortBtn")}
	switchFallbackBtnLabel={$tStore("deepResearch.templates.switchToBriefingBtn")}
	barClass="lumina-custom-tpl-bar"
	actionBtnClass="lumina-tpl-action-btn"
	inputClass="lumina-custom-tpl-input"
	warnClass="lumina-custom-tpl-warn"
	switchBtnClass="lumina-custom-tpl-switch"
	onInput={onPathInput}
	onPick={onPickCustomTemplate}
	onCreateStarter={onCreateStarterTemplate}
	onSwitchFallback={onSwitchToBriefing}
/>
