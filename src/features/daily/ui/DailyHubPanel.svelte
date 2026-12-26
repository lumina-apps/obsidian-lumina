<script lang="ts">
	import { Notice, Platform, TFile } from "obsidian";
	import type LuminaPlugin from "../../../main";
	import { sessionModelId, sessionProviderId } from "../../../core/store/chatStore";
	import {
		dailyStore,
		setDailyActiveTab,
		syncDailyStoreForToday,
	} from "../../../core/store/dailyStore";
	import { hasProFeature } from "../../../core/store/entitlementStore";
	import { settingsStore } from "../../../core/store/settingsStore";
	import { getTodayIsoDate } from "../../../core/vault/dailyNoteService";
	import { debugLogger } from "../../../shared/debugLogger";
	import { tStore } from "../../../shared/locales/index";
	import { iconAction } from "../../../shared/utils/domUtils";
	import { normalizeError } from "../../../shared/utils/errorUtils";
	import { openSettingsTab } from "../../../shared/utils/openSettingsTab";
	import type { DailyTemplateKind } from "../../../shared/types/daily.types";
	import { requestProUpgrade } from "../../../shared/utils/proUpgradeModal";
	import { VaultMarkdownSuggestModal } from "../../../shared/utils/vaultMarkdownSuggestModal";
	import { revealLeafOnMobile } from "../../../shared/utils/workspaceNavUtils";
	import { getResolvedDailyLlmInfo } from "../dailyLlmClient";
	import type { DailyNoteManager } from "../dailyNoteManager";
	import {
		resolveDailyNotePreferences,
		updateDailyNotePreferences,
	} from "../dailyPreferences";
	import {
		createStarterDailyTemplateFile,
		getDailyTemplatePrefKey,
		validateDailyTemplatePath,
		type DailyTemplateValidationResult,
	} from "../dailyTemplates";
	import DailyBriefingTab from "./DailyBriefingTab.svelte";
	import DailyRollupTab from "./DailyRollupTab.svelte";

	let {
		plugin,
		manager,
	}: {
		plugin: LuminaPlugin;
		manager: DailyNoteManager;
	} = $props();

	const isPro = hasProFeature("daily-note");
	const isMobile = typeof Platform !== "undefined" && Boolean(Platform?.isMobile);

	let vaultRevision = $state(0);
	let todayDate = $state(getTodayIsoDate());
	let creatingStarterKind = $state<DailyTemplateKind | null>(null);

	/** 자정 경과 등 날짜 변경을 감지해 스토어 주간·월간 범위와 브리핑 타깃 날짜를 갱신합니다. */
	function refreshTodayDate(): void {
		syncDailyStoreForToday();
		const latest = getTodayIsoDate();
		if (todayDate !== latest) {
			todayDate = latest;
		}
	}

	const activeTab = $derived($dailyStore.activeTab);
	const liveSettings = $derived($settingsStore ?? plugin.settings);
	const dailyPrefs = $derived(resolveDailyNotePreferences(liveSettings));
	const resolvedLlmInfo = $derived.by(() => {
		const activeSettings = liveSettings;
		void $sessionProviderId;
		void $sessionModelId;
		return getResolvedDailyLlmInfo(
			{ ...plugin, settings: activeSettings } as LuminaPlugin,
			dailyPrefs,
		);
	});

	/** 데일리노트 또는 연결 설정 탭으로 바로 이동합니다. */
	function openDailySettings(target: "workflows" | "connections"): void {
		if (target === "workflows") {
			plugin.settingTab?.navigateTo?.("workflows", ".lumina-daily-accordion");
		} else {
			plugin.settingTab?.navigateTo?.("connections");
		}
		openSettingsTab(plugin.app, plugin.manifest?.id ?? "lumina");
	}

	/** Pro 권한과 볼트 리비전을 반영해 커스텀 템플릿 경로 검증 결과를 반환합니다. */
	function validateTemplateForUi(
		proActive: boolean,
		rawPath: string,
	): DailyTemplateValidationResult {
		if (!proActive) {
			return { status: "empty", normalizedPath: "" };
		}
		return validateDailyTemplatePath(plugin.app, rawPath);
	}

	const morningTemplateValidation = $derived.by(() => {
		void vaultRevision;
		return validateTemplateForUi($isPro, dailyPrefs.customBriefingTemplatePath);
	});

	const eveningTemplateValidation = $derived.by(() => {
		void vaultRevision;
		return validateTemplateForUi($isPro, dailyPrefs.customWrapupTemplatePath);
	});

	const rollupTemplateValidation = $derived.by(() => {
		void vaultRevision;
		return validateTemplateForUi($isPro, dailyPrefs.customRollupTemplatePath);
	});

	$effect(() => {
		// 탭 전환 시 자정 경과 여부 확인
		void activeTab;
		refreshTodayDate();
	});

	$effect(() => {
		// 창 포커스·가시성 복귀·워크스페이스 탭 전환 시 자정 경과 여부 확인
		const onFocus = () => refreshTodayDate();
		const onVisibilityChange = () => {
			if (document.visibilityState === "visible") {
				refreshTodayDate();
			}
		};
		window.addEventListener("focus", onFocus);
		document.addEventListener("visibilitychange", onVisibilityChange);
		const workspace = plugin.app.workspace;
		const leafRef =
			typeof workspace?.on === "function"
				? workspace.on("active-leaf-change", onFocus)
				: null;
		return () => {
			window.removeEventListener("focus", onFocus);
			document.removeEventListener("visibilitychange", onVisibilityChange);
			if (leafRef) {
				workspace?.offref?.(leafRef);
			}
		};
	});

	$effect(() => {
		// 볼트 파일·폴더 생성·삭제·이름변경 시 하위 탭(폴더 목록, 오늘 노트 타깃, 템플릿 검증) 갱신
		const vault = plugin.app.vault;
		if (typeof vault?.on !== "function") return;
		const bump = () => {
			vaultRevision += 1;
		};
		const refs = [
			vault.on("create", bump),
			vault.on("delete", bump),
			vault.on("rename", bump),
		].filter((ref): ref is NonNullable<typeof ref> => Boolean(ref));
		return () => {
			for (const ref of refs) {
				vault.offref?.(ref);
			}
		};
	});

	async function openNoteFile(file: TFile): Promise<void> {
		// 현재 데일리노트 AI 탭을 덮어쓰지 않고 새 탭으로 노트를 엽니다.
		const leaf = plugin.app.workspace.getLeaf("tab");
		await leaf?.openFile?.(file);
		await revealLeafOnMobile(plugin.app.workspace, leaf);
	}

	async function openNoteByPath(path: string): Promise<void> {
		const abs = plugin.app.vault.getAbstractFileByPath(path);
		if (abs instanceof TFile) {
			await openNoteFile(abs);
		}
	}

	function handlePickTemplate(kind: DailyTemplateKind): void {
		if (!$isPro) {
			requestProUpgrade(plugin.app, {
				focusFeature: "daily-note",
				reasonMessage: $tStore("dailyNote.settings.proTemplateLocked"),
			});
			return;
		}
		const prefKey = getDailyTemplatePrefKey(kind);
		new VaultMarkdownSuggestModal(
			plugin.app,
			$tStore("dailyNote.templates.pickPlaceholder"),
			(file) => {
				void updateDailyNotePreferences(plugin, { [prefKey]: file.path });
			},
		).open();
	}

	/** 샘플 커스텀 템플릿 파일을 생성하고 해당 슬롯에 적용한 뒤 새 탭으로 엽니다. */
	async function handleCreateStarterTemplate(kind: DailyTemplateKind): Promise<void> {
		if (!$isPro) {
			requestProUpgrade(plugin.app, {
				focusFeature: "daily-note",
				reasonMessage: $tStore("dailyNote.settings.proTemplateLocked"),
			});
			return;
		}
		if (creatingStarterKind !== null) return;
		creatingStarterKind = kind;
		try {
			const file = await createStarterDailyTemplateFile(plugin.app, kind);
			const prefKey = getDailyTemplatePrefKey(kind);
			await updateDailyNotePreferences(plugin, { [prefKey]: file.path });
			vaultRevision += 1;
			new Notice($tStore("dailyNote.settings.starterCreatedNotice", { path: file.path }));
			await openNoteFile(file);
		} catch (err) {
			const norm = normalizeError(err, String(err));
			debugLogger.logError("daily-note", norm);
			new Notice(norm.message);
		} finally {
			if (creatingStarterKind === kind) {
				creatingStarterKind = null;
			}
		}
	}

	function handleResetTemplate(kind: DailyTemplateKind): void {
		const prefKey = getDailyTemplatePrefKey(kind);
		void updateDailyNotePreferences(plugin, { [prefKey]: "" });
	}
</script>

<div
	class="lumina-daily-hub"
	class:is-mobile={isMobile}
	class:is-briefing-fill={!isMobile && activeTab === "briefing"}
>
	<div class="lumina-daily-hub__header">
		<div class="lumina-daily-hub__header-main">
			<div class="lumina-daily-hub__title-row">
				<span
					class="lumina-daily-hub__title-icon"
					use:iconAction={"lumina-daily-note"}
					aria-hidden="true"
				></span>
				<h2 class="lumina-daily-hub__title">{$tStore("dailyNote.hub.title")}</h2>
			</div>
			<p class="lumina-daily-hub__subtitle">{$tStore("dailyNote.hub.subtitle")}</p>
		</div>
		<div class="lumina-daily-hub__header-actions">
			{#if resolvedLlmInfo}
				<span
					class="lumina-daily-model-chip"
					title={`${$tStore("dailyNote.hub.modelLabel")}: ${resolvedLlmInfo.providerName} · ${resolvedLlmInfo.modelId}`}
				>
					<span
						class="lumina-daily-model-chip__icon"
						use:iconAction={"sparkles"}
						aria-hidden="true"
					></span>
					<span class="lumina-daily-model-chip__text">{resolvedLlmInfo.modelId}</span>
				</span>
			{/if}
			<button
				type="button"
				class="lumina-daily-settings-btn"
				title={$tStore("dailyNote.hub.openSettingsBtn")}
				aria-label={$tStore("dailyNote.hub.openSettingsBtn")}
				onclick={() => openDailySettings("workflows")}
			>
				<span
					class="lumina-daily-settings-btn__icon"
					use:iconAction={"settings"}
					aria-hidden="true"
				></span>
			</button>
		</div>
	</div>

	{#if resolvedLlmInfo === null}
		<div class="lumina-daily-model-warning" role="alert">
			<span
				class="lumina-daily-model-warning__icon"
				use:iconAction={"alert-triangle"}
				aria-hidden="true"
			></span>
			<span class="lumina-daily-model-warning__msg">
				{$tStore("dailyNote.hub.noModelBanner")}
			</span>
			<button
				type="button"
				class="lumina-daily-model-warning__btn"
				onclick={() => openDailySettings("connections")}
			>
				{$tStore("dailyNote.hub.openSettingsBtn")}
			</button>
		</div>
	{/if}

	<div class="lumina-daily-hub__tabs" role="tablist">
		<button
			type="button"
			role="tab"
			aria-selected={activeTab === "briefing"}
			class="lumina-daily-hub__tab"
			class:is-active={activeTab === "briefing"}
			onclick={() => setDailyActiveTab("briefing")}
		>
			<span class="lumina-daily-hub__tab-icon" use:iconAction={"sunrise"}></span>
			<span class="lumina-daily-hub__tab-label">{$tStore("dailyNote.hub.tabBriefing")}</span>
		</button>
		<button
			type="button"
			role="tab"
			aria-selected={activeTab === "rollup"}
			class="lumina-daily-hub__tab"
			class:is-active={activeTab === "rollup"}
			onclick={() => setDailyActiveTab("rollup")}
		>
			<span class="lumina-daily-hub__tab-icon" use:iconAction={"calendar-range"}></span>
			<span class="lumina-daily-hub__tab-label">{$tStore("dailyNote.hub.tabRollup")}</span>
		</button>
	</div>

	{#if activeTab === "briefing"}
		<DailyBriefingTab
			{plugin}
			{manager}
			isPro={$isPro}
			{isMobile}
			{vaultRevision}
			{todayDate}
			hasConfiguredModel={resolvedLlmInfo !== null}
			{creatingStarterKind}
			{morningTemplateValidation}
			{eveningTemplateValidation}
			onPickTemplate={handlePickTemplate}
			onCreateStarterTemplate={(kind) => void handleCreateStarterTemplate(kind)}
			onResetTemplate={handleResetTemplate}
			onOpenNote={(path) => void openNoteByPath(path)}
		/>
	{:else}
		<DailyRollupTab
			{plugin}
			{manager}
			isPro={$isPro}
			{isMobile}
			{vaultRevision}
			hasConfiguredModel={resolvedLlmInfo !== null}
			configuredOutputFolder={dailyPrefs.rollupOutputFolder}
			{creatingStarterKind}
			{rollupTemplateValidation}
			onPickTemplate={handlePickTemplate}
			onCreateStarterTemplate={(kind) => void handleCreateStarterTemplate(kind)}
			onResetTemplate={handleResetTemplate}
			onOpenNote={(path) => void openNoteByPath(path)}
		/>
	{/if}
</div>

<style>
	.lumina-daily-hub {
		display: flex;
		flex-direction: column;
		gap: 10px;
		max-width: 840px;
		width: 100%;
		margin: 0 auto;
		padding: 14px 24px 16px;
		box-sizing: border-box;
	}

	.lumina-daily-hub.is-briefing-fill {
		height: 100%;
	}

	.lumina-daily-hub.is-briefing-fill > .lumina-daily-hub__header,
	.lumina-daily-hub.is-briefing-fill > .lumina-daily-hub__tabs {
		flex-shrink: 0;
	}

	.lumina-daily-hub.is-mobile {
		gap: 14px;
		padding: 14px 12px 24px;
	}

	.lumina-daily-hub__header {
		display: flex;
		align-items: flex-start;
		justify-content: space-between;
		gap: 12px;
		flex-wrap: wrap;
	}

	.lumina-daily-hub__header-main {
		min-width: 0;
		flex: 1 1 220px;
	}

	.lumina-daily-hub__header-actions {
		display: flex;
		align-items: center;
		gap: 6px;
		max-width: 100%;
		flex-shrink: 0;
	}

	.lumina-daily-model-chip {
		display: inline-flex;
		align-items: center;
		gap: 4px;
		max-width: 220px;
		padding: 3px 8px;
		border-radius: 999px;
		border: 1px solid var(--background-modifier-border);
		background: var(--background-secondary);
		color: var(--text-muted);
		font-size: 0.78em;
		font-family: var(--font-monospace);
	}

	.lumina-daily-model-chip__icon,
	.lumina-daily-settings-btn__icon,
	.lumina-daily-model-warning__icon {
		display: inline-flex;
		align-items: center;
		flex-shrink: 0;
	}

	.lumina-daily-model-chip__icon :global(svg) {
		width: 12px;
		height: 12px;
		color: var(--text-accent);
	}

	.lumina-daily-model-chip__text {
		min-width: 0;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}

	button.lumina-daily-settings-btn {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		width: 28px;
		height: 28px;
		padding: 0;
		border-radius: 6px;
		border: 1px solid var(--background-modifier-border);
		background: var(--background-secondary);
		color: var(--text-muted);
		box-shadow: none;
		cursor: pointer;
	}

	button.lumina-daily-settings-btn:hover {
		color: var(--text-normal);
		background: var(--background-modifier-hover);
		box-shadow: none;
	}

	.lumina-daily-settings-btn__icon :global(svg) {
		width: 14px;
		height: 14px;
	}

	.lumina-daily-model-warning {
		display: flex;
		align-items: center;
		flex-wrap: wrap;
		gap: 8px;
		padding: 8px 12px;
		border-radius: 8px;
		border: 1px solid color-mix(in srgb, var(--text-warning) 45%, transparent);
		background: color-mix(in srgb, var(--text-warning) 10%, var(--background-secondary));
		font-size: 0.83em;
		flex-shrink: 0;
	}

	.lumina-daily-model-warning__icon {
		color: var(--text-warning);
	}

	.lumina-daily-model-warning__icon :global(svg) {
		width: 15px;
		height: 15px;
	}

	.lumina-daily-model-warning__msg {
		flex: 1 1 200px;
		color: var(--text-normal);
	}

	button.lumina-daily-model-warning__btn {
		flex-shrink: 0;
		cursor: pointer;
	}

	.lumina-daily-hub__title-row {
		display: flex;
		align-items: center;
		gap: 8px;
	}

	.lumina-daily-hub__title-icon {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		width: 20px;
		height: 20px;
		color: var(--interactive-accent);
		flex-shrink: 0;
	}

	.lumina-daily-hub__title-icon :global(svg) {
		width: 20px;
		height: 20px;
	}

	.lumina-daily-hub__title {
		margin: 0;
		font-size: 1.25em;
		line-height: 1.25;
	}

	.lumina-daily-hub__subtitle {
		margin: 2px 0 0;
		font-size: 0.85em;
		color: var(--text-muted);
	}

	.lumina-daily-hub__tabs {
		display: flex;
		align-items: stretch;
		gap: 4px;
		border-bottom: 1px solid var(--background-modifier-border);
		padding: 0;
		margin: 0;
	}

	button.lumina-daily-hub__tab {
		flex: 1;
		min-width: 0;
		overflow: hidden;
		display: inline-flex;
		align-items: center;
		justify-content: center;
		gap: 6px;
		height: auto;
		min-height: 32px;
		margin: 0 0 -1px 0;
		padding: 6px 14px;
		border: none;
		border-bottom: 2px solid transparent;
		border-radius: 6px 6px 0 0;
		background: transparent;
		box-shadow: none;
		color: var(--text-muted);
		font-size: var(--font-ui-small, 13px);
		font-weight: 500;
		white-space: nowrap;
		cursor: pointer;
		transition: color 0.15s ease, background-color 0.15s ease, border-color 0.15s ease;
	}

	.is-mobile button.lumina-daily-hub__tab {
		padding: 9px 8px;
	}

	.lumina-daily-hub__tab-label {
		min-width: 0;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}

	button.lumina-daily-hub__tab:hover {
		color: var(--text-normal);
		background: var(--background-modifier-hover);
		box-shadow: none;
	}

	button.lumina-daily-hub__tab:focus-visible {
		outline: 2px solid var(--interactive-accent);
		outline-offset: -2px;
	}

	button.lumina-daily-hub__tab.is-active {
		color: var(--text-accent);
		border-bottom-color: var(--interactive-accent);
		background: transparent;
		box-shadow: none;
		font-weight: 600;
	}

	.lumina-daily-hub__tab-icon {
		display: inline-flex;
		align-items: center;
	}

	.lumina-daily-hub__tab-icon :global(svg) {
		width: 14px;
		height: 14px;
	}
</style>
