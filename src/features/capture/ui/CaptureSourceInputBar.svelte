<script lang="ts">
	import { onMount } from "svelte";
	import type LuminaPlugin from "../../../main";
	import { captureStore } from "../../../core/store/captureStore";
	import { tStore } from "../../../shared/locales/index";
	import {
		buildCaptureBookmarklet,
		buildCaptureUriTemplate,
	} from "../../../shared/utils/captureUriUtils";
	import { copyToClipboard } from "../../../shared/utils/clipboardUtils";
	import { icon } from "../../../shared/utils/iconAction";
	import { isImeComposingEvent } from "../../../shared/utils/imeUtils";
	import type { CaptureController } from "../captureController";
	import { CAPTURE_FILE_INPUT_ACCEPT } from "../extractors/documentExtractor";
	import { normalizeSourceKey } from "../writer/duplicateSourceChecker";
	import { parseCaptureDropPayload } from "./captureDropUtils";

	let {
		plugin,
		controller,
		isBusy,
		isMobile,
		resetToken,
		showQuickConnect,
		onOpenVaultPdfPicker,
	}: {
		plugin: LuminaPlugin;
		controller: CaptureController;
		isBusy: boolean;
		isMobile: boolean;
		resetToken: number;
		showQuickConnect: boolean;
		onOpenVaultPdfPicker: () => void;
	} = $props();

	const state = $derived($captureStore);

	let urlInput = $state("");
	let clipboardUrl = $state<string | null>(null);
	let isDragOver = $state(false);
	let showQuickConnectGuide = $state(false);
	let fileInputEl = $state<HTMLInputElement | null>(null);

	// 상위 셸에서 "새 캡처" 리셋이 트리거되면 URL 입력창을 비웁니다.
	let lastResetToken = $state<number | null>(null);
	$effect(() => {
		if (lastResetToken === null) {
			lastResetToken = resetToken;
			return;
		}
		if (resetToken !== lastResetToken) {
			lastResetToken = resetToken;
			urlInput = "";
		}
	});

	onMount(() => {
		// iOS 16+ WKWebView에서는 사용자 제스처 없는 readText()가 매 오픈 시 "붙여넣기 허용" 팝업을 띄우므로 모바일에서는 생략
		if (!isMobile) {
			void detectClipboardUrl();
		}
	});

	async function detectClipboardUrl(): Promise<void> {
		if (typeof navigator === "undefined" || !navigator.clipboard?.readText) return;
		try {
			const clip = (await navigator.clipboard.readText()).trim();
			if (/^https?:\/\/[^\s]+$/i.test(clip)) {
				const clipKey = normalizeSourceKey(clip);
				const alreadyAdded = clipKey
					? state.sources.some((s) => normalizeSourceKey(s.input) === clipKey)
					: false;
				if (!alreadyAdded) {
					clipboardUrl = clip;
				}
			}
		} catch {
			// 클립보드 권한 미허용 환경에서는 조용히 무시
		}
	}

	async function handleAddUrls(): Promise<void> {
		const raw = urlInput.trim();
		if (!raw) return;
		urlInput = "";
		await controller.addUrlInput(raw);
	}

	async function handleUseClipboardUrl(): Promise<void> {
		if (!clipboardUrl) return;
		const url = clipboardUrl;
		clipboardUrl = null;
		await controller.addUrlInput(url);
	}

	function handleUrlKeydown(e: KeyboardEvent): void {
		if (e.key === "Enter" && !e.shiftKey) {
			if (isImeComposingEvent(e)) return;
			e.preventDefault();
			void handleAddUrls();
		}
	}

	function handleFileSelected(e: Event): void {
		const target = e.currentTarget as HTMLInputElement;
		const files = target.files;
		if (!files) return;
		for (const file of Array.from(files)) {
			void controller.addExternalFile(file);
		}
		target.value = "";
	}

	function handleDrop(e: DragEvent): void {
		e.preventDefault();
		e.stopPropagation();
		isDragOver = false;
		if (isBusy) return;

		const parsed = parseCaptureDropPayload(plugin.app, e.dataTransfer);
		for (const file of parsed.externalFiles) {
			void controller.addExternalFile(file);
		}
		for (const file of parsed.vaultFiles) {
			void controller.addVaultFile(file);
		}
		if (parsed.urlLines.length > 0) {
			void controller.addUrlInput(parsed.urlLines.join("\n"));
		}
	}
</script>

<div class="lumina-capture-input-bar" class:is-mobile={isMobile}>
	<!-- 클립보드 감지 칩 -->
	{#if clipboardUrl}
		<div class="lumina-capture-clipboard-bar">
			<span class="lumina-capture-clipboard-bar__text" title={clipboardUrl}>
				{$tStore("sourceCapture.clipboardDetected", { url: clipboardUrl })}
			</span>
			<button
				type="button"
				class="lumina-capture-btn-sm mod-cta"
				disabled={isBusy}
				onclick={() => void handleUseClipboardUrl()}
			>
				{$tStore("common.add")}
			</button>
			<button
				type="button"
				class="lumina-capture-remove-btn"
				aria-label={$tStore("sourceCapture.dismissBtn")}
				onclick={() => (clipboardUrl = null)}
			>
				<span use:icon={"x"}></span>
			</button>
		</div>
	{/if}

	<!-- 1. 소스 입력 영역 -->
	<div
		class="lumina-capture-dropzone"
		class:is-dragover={isDragOver}
		role="region"
		aria-label={$tStore("sourceCapture.inputZoneLabel")}
		ondragover={(e) => {
			e.preventDefault();
			isDragOver = true;
		}}
		ondragleave={() => {
			isDragOver = false;
		}}
		ondrop={handleDrop}
	>
		<div class="lumina-capture-url-row">
			<textarea
				class="lumina-capture-url-input"
				rows="2"
				bind:value={urlInput}
				placeholder={$tStore("sourceCapture.urlPlaceholder")}
				onkeydown={handleUrlKeydown}
				disabled={isBusy}
			></textarea>
			<button
				type="button"
				class="lumina-capture-add-btn mod-cta"
				onclick={() => void handleAddUrls()}
				disabled={isBusy || !urlInput.trim()}
			>
				{$tStore("common.add")}
			</button>
		</div>

		<div class="lumina-capture-source-actions">
			<button
				type="button"
				class="lumina-capture-btn-sm"
				onclick={onOpenVaultPdfPicker}
				disabled={isBusy}
			>
				<span class="lumina-capture-btn-icon" use:icon={"file-text"}></span>
				<span>{$tStore("sourceCapture.pickVaultPdfBtn")}</span>
			</button>
			<button
				type="button"
				class="lumina-capture-btn-sm"
				onclick={() => fileInputEl?.click()}
				disabled={isBusy}
			>
				<span class="lumina-capture-btn-icon" use:icon={"upload"}></span>
				<span>{$tStore("sourceCapture.pickExternalPdfBtn")}</span>
			</button>
			<input
				bind:this={fileInputEl}
				type="file"
				accept={CAPTURE_FILE_INPUT_ACCEPT}
				multiple
				class="lumina-capture-hidden-input"
				onchange={handleFileSelected}
			/>
		</div>
	</div>

	{#if showQuickConnect}
		{@const vaultName = plugin.app.vault?.getName?.()}
		<div class="lumina-capture-quick-connect">
			<button
				type="button"
				class="lumina-capture-quick-connect__toggle"
				aria-expanded={showQuickConnectGuide}
				onclick={() => {
					showQuickConnectGuide = !showQuickConnectGuide;
				}}
			>
				<span class="lumina-capture-btn-icon" use:icon={"link"}></span>
				<span>{$tStore("sourceCapture.quickConnect.hintToggle")}</span>
			</button>

			{#if showQuickConnectGuide}
				<div class="lumina-capture-quick-connect__card">
					<div class="lumina-capture-quick-connect__row">
						<span class="lumina-capture-quick-connect__desc">
							{$tStore("sourceCapture.quickConnect.desktopGuide")}
						</span>
						<button
							type="button"
							class="lumina-capture-btn-sm"
							onclick={() =>
								void copyToClipboard(
									buildCaptureBookmarklet(vaultName),
									$tStore("sourceCapture.quickConnect.bookmarkletCopied"),
								)}
						>
							{$tStore("sourceCapture.quickConnect.copyBookmarkletBtn")}
						</button>
					</div>
					<div class="lumina-capture-quick-connect__row">
						<span class="lumina-capture-quick-connect__desc">
							{$tStore("sourceCapture.quickConnect.mobileGuide")}
						</span>
						<button
							type="button"
							class="lumina-capture-btn-sm"
							onclick={() =>
								void copyToClipboard(
									buildCaptureUriTemplate(vaultName),
									$tStore("sourceCapture.quickConnect.uriCopied"),
								)}
						>
							{$tStore("sourceCapture.quickConnect.copyUriBtn")}
						</button>
					</div>
				</div>
			{/if}
		</div>
	{/if}
</div>

<style>
	.lumina-capture-input-bar {
		display: flex;
		flex-direction: column;
		gap: 10px;
	}

	.lumina-capture-clipboard-bar {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 8px;
		padding: 6px 10px;
		border-radius: 6px;
		background: var(--background-secondary);
		border: 1px solid var(--background-modifier-border);
		font-size: 0.84em;
	}

	.lumina-capture-clipboard-bar__text {
		flex: 1;
		min-width: 0;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}

	.lumina-capture-dropzone {
		display: flex;
		flex-direction: column;
		gap: 8px;
		padding: 10px;
		border-radius: 8px;
		border: 1px dashed var(--background-modifier-border);
		background: var(--background-secondary);
	}

	.lumina-capture-dropzone.is-dragover {
		border-color: var(--interactive-accent);
		background: color-mix(in srgb, var(--interactive-accent) 8%, var(--background-secondary));
	}

	.lumina-capture-url-row {
		display: flex;
		gap: 8px;
		align-items: stretch;
	}

	.lumina-capture-input-bar.is-mobile .lumina-capture-url-row {
		flex-direction: column;
	}

	.lumina-capture-url-input {
		flex: 1;
		min-width: 0;
		resize: vertical;
		font-size: 0.9em;
	}

	.lumina-capture-url-input:disabled {
		opacity: 0.55;
		cursor: not-allowed;
	}

	.lumina-capture-source-actions {
		display: flex;
		flex-wrap: wrap;
		gap: 8px;
	}

	.lumina-capture-hidden-input {
		display: none;
	}

	.lumina-capture-quick-connect {
		display: flex;
		flex-direction: column;
		gap: 6px;
	}

	button.lumina-capture-quick-connect__toggle {
		display: inline-flex;
		align-items: center;
		justify-content: flex-start;
		gap: 6px;
		align-self: flex-start;
		height: auto;
		margin: 0;
		padding: 2px 4px;
		border: none;
		background: transparent;
		box-shadow: none;
		color: var(--text-muted);
		font-size: 0.8em;
		cursor: pointer;
		transition: color 0.15s ease;
	}

	button.lumina-capture-quick-connect__toggle:hover {
		color: var(--text-normal);
		box-shadow: none;
	}

	.lumina-capture-quick-connect__card {
		display: flex;
		flex-direction: column;
		gap: 8px;
		padding: 8px 10px;
		border-radius: 6px;
		border: 1px solid var(--background-modifier-border);
		background: var(--background-secondary);
		font-size: 0.82em;
	}

	.lumina-capture-quick-connect__row {
		display: flex;
		align-items: center;
		justify-content: space-between;
		flex-wrap: wrap;
		gap: 8px;
	}

	.lumina-capture-quick-connect__desc {
		flex: 1;
		min-width: 0;
		color: var(--text-muted);
		line-height: 1.35;
	}
</style>
