<script lang="ts">
	import { tStore } from "../../../shared/locales/index";
	import StudioModelWarningBanner from "../../../shared/ui/StudioModelWarningBanner.svelte";

	let {
		onOpenConnectionsSettings,
	}: {
		onOpenConnectionsSettings: () => void;
	} = $props();
</script>

<StudioModelWarningBanner
	message={$tStore("deepResearch.errors.noLlmProvider")}
	actionLabel={$tStore("common.openSettings")}
	onAction={onOpenConnectionsSettings}
	bannerClass="lumina-research-model-warning"
	iconClass="lumina-research-model-warning__icon"
	msgClass="lumina-research-model-warning__msg"
	btnClass="lumina-research-model-warning__btn"
/>
