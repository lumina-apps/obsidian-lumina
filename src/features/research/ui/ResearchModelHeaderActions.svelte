<script lang="ts">
	import { tStore } from "../../../shared/locales/index";
	import StudioModelActions, {
		type StudioHeaderChip,
	} from "../../../shared/ui/StudioModelActions.svelte";
	import type { ResolvedResearchLlmInfo } from "../researchPreferences";

	let {
		resolvedLlmInfo,
		onOpenSettings,
	}: {
		resolvedLlmInfo: ResolvedResearchLlmInfo | null;
		onOpenSettings: () => void;
	} = $props();

	const chips = $derived<StudioHeaderChip[]>(
		resolvedLlmInfo
			? [
					{
						text: resolvedLlmInfo.modelId,
						title: `${$tStore("common.model")}: ${resolvedLlmInfo.providerName} · ${resolvedLlmInfo.modelId}`,
						icon: "sparkles",
						accentIcon: true,
					},
				]
			: [],
	);
</script>

<StudioModelActions
	{chips}
	settingsTitle={$tStore("common.openSettings")}
	{onOpenSettings}
	containerClass="lumina-research-llm-actions"
	chipClass="lumina-research-model-chip"
	chipIconClass="lumina-research-model-chip__icon"
	chipTextClass="lumina-research-model-chip__text"
	settingsBtnClass="lumina-research-settings-btn"
	settingsBtnIconClass="lumina-research-settings-btn__icon"
/>
