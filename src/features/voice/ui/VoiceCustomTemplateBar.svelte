<script lang="ts">
	import { tStore } from "../../../shared/locales/index";
	import CustomTemplatePathBar from "../../../shared/ui/CustomTemplatePathBar.svelte";

	let {
		customTemplatePath,
		customTemplateError,
		disabled = false,
		isCreatingStarter = false,
		onPathInput,
		onPathCommit,
		onPickCustomTemplate,
		onCreateStarterTemplate,
		onSwitchToClean,
	}: {
		customTemplatePath: string;
		customTemplateError: string | null;
		disabled?: boolean;
		isCreatingStarter?: boolean;
		onPathInput: (path: string) => void;
		onPathCommit: (path: string) => void;
		onPickCustomTemplate: () => void;
		onCreateStarterTemplate: () => void | Promise<void>;
		onSwitchToClean: () => void;
	} = $props();
</script>

<CustomTemplatePathBar
	inputId="lumina-vs-custom-tpl-input"
	label={$tStore("voiceNote.customTemplate.pathLabel")}
	placeholder={$tStore("voiceNote.customTemplate.pathPlaceholder")}
	value={customTemplatePath}
	error={customTemplateError}
	{disabled}
	{isCreatingStarter}
	pickBtnLabel={$tStore("voiceNote.customTemplate.pickBtn")}
	createStarterBtnLabel={$tStore("voiceNote.customTemplate.createStarterShortBtn")}
	switchFallbackBtnLabel={$tStore("voiceNote.customTemplate.switchToCleanBtn")}
	barClass="lumina-vs-custom-tpl-bar"
	inputClass="lumina-vs-custom-tpl-input"
	warnClass="lumina-vs-custom-tpl-warn"
	switchBtnClass="lumina-vs-custom-tpl-switch"
	onInput={onPathInput}
	onCommit={onPathCommit}
	onPick={onPickCustomTemplate}
	onCreateStarter={onCreateStarterTemplate}
	onSwitchFallback={onSwitchToClean}
/>
