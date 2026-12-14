<script lang="ts">
	import { tStore } from "../../../shared/locales/index";
	import { parseFrontmatterYaml, serializeFrontmatter } from "./captureFrontmatterUtils";

	let {
		visible,
		frontmatter,
		isStudioFull,
		resetToken,
		onUpdateFrontmatter,
		onErrorChange,
	}: {
		visible: boolean;
		frontmatter: Record<string, unknown> | undefined;
		isStudioFull: boolean;
		resetToken: number;
		onUpdateFrontmatter: (fm: Record<string, unknown>) => void;
		onErrorChange: (hasError: boolean) => void;
	} = $props();

	let frontmatterText = $state("");
	let frontmatterError = $state<string | null>(null);
	let lastSyncedFmSnapshot = $state("");

	// 상위 셸에서 "새 캡처" 리셋이 트리거되면 프론트매터 편집기 상태를 초기화합니다.
	let lastResetToken = $state<number | null>(null);
	$effect(() => {
		if (lastResetToken === null) {
			lastResetToken = resetToken;
			return;
		}
		if (resetToken !== lastResetToken) {
			lastResetToken = resetToken;
			frontmatterError = null;
			lastSyncedFmSnapshot = "";
		}
	});

	// 초안이 새로 생성되거나 배치 탭이 전환될 때 프론트매터 편집기 텍스트를 동기화
	$effect(() => {
		const fm = frontmatter;
		if (!fm) {
			frontmatterText = "";
			frontmatterError = null;
			lastSyncedFmSnapshot = "";
			return;
		}
		const serialized = serializeFrontmatter(fm);
		if (serialized !== lastSyncedFmSnapshot) {
			lastSyncedFmSnapshot = serialized;
			frontmatterText = serialized;
			frontmatterError = null;
		}
	});

	$effect(() => {
		onErrorChange(Boolean(frontmatterError));
	});

	function handleFrontmatterInput(e: Event): void {
		const val = (e.currentTarget as HTMLTextAreaElement).value;
		frontmatterText = val;
		const parsed = parseFrontmatterYaml(val);
		if (!parsed.ok) {
			frontmatterError = $tStore("sourceCapture.review.frontmatterInvalidYaml");
			return;
		}
		lastSyncedFmSnapshot = parsed.normalizedSnapshot;
		frontmatterError = null;
		onUpdateFrontmatter(parsed.frontmatter);
	}
</script>

{#if visible}
	<textarea
		class="lumina-capture-frontmatter-editor"
		class:is-studio-full={isStudioFull}
		rows="10"
		value={frontmatterText}
		oninput={handleFrontmatterInput}
	></textarea>
	{#if frontmatterError}
		<div class="lumina-capture-error-banner">{frontmatterError}</div>
	{/if}
{/if}

<style>
	.lumina-capture-frontmatter-editor {
		width: 100%;
		resize: vertical;
		font-family: var(--font-monospace);
		font-size: 0.82em;
		line-height: 1.45;
	}

	.lumina-capture-frontmatter-editor.is-studio-full {
		flex: 1;
		min-height: 240px;
		resize: none;
	}

	@container capture-studio (max-width: 720px) {
		.lumina-capture-frontmatter-editor.is-studio-full {
			flex: 0 0 auto;
			min-height: 260px;
			max-height: 520px;
		}
	}
</style>
