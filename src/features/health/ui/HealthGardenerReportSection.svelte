<script lang="ts">
	import type LuminaPlugin from "../../../main";
	import {
		healthStore,
		setGardenerReportFolder,
		setGardenerReportModel,
	} from "../../../core/store/healthStore";
	import { activeProject } from "../../../core/store/projectStore";
	import { settingsStore, verifiedProviders } from "../../../core/store/settingsStore";
	import {
		getBatchEligibleProviders,
		getResolvedBatchAutoLlmInfo,
	} from "../../../core/vault/vaultLlmHelper";
	import { tStore } from "../../../shared/locales/index";
	import {
		DEFAULT_GARDENER_REPORT_FOLDER,
		type HealthScanReport,
	} from "../../../shared/types/health.types";
	import { PROVIDER_LABELS } from "../../../shared/types/settings.types";
	import BatchDiffPreview from "../../../shared/ui/BatchDiffPreview.svelte";
	import BatchFolderSelect from "../../../shared/ui/BatchFolderSelect.svelte";
	import { icon } from "../../../shared/utils/iconAction";
	import { parseProviderModelValue, toProviderModelValue } from "../../../shared/utils/modelUtils";
	import { requestProUpgrade } from "../../../shared/utils/proUpgradeModal";
	import {
		cancelGardenerReportGeneration,
		closeGardenerReportPanel,
		saveCurrentGardenerReport,
		startGardenerReportGeneration,
	} from "../fixers/gardenerReportController";

	let {
		plugin,
		report,
		isProHealth,
		vaultFolders,
	}: {
		plugin: LuminaPlugin;
		report: HealthScanReport | null;
		isProHealth: boolean;
		vaultFolders: string[];
	} = $props();

	const session = $derived($healthStore.gardenerReportSession);
	const reportFolder = $derived(session.reportFolder);
	const isGeneratingReport = $derived(session.isGenerating);
	const isSavingReport = $derived(session.isSaving);
	const reportProposal = $derived(session.proposal);

	// 사용 가능한 프로바이더 및 모델 목록 (중복 노트 병합·Batch Studio와 동일한 자동 해석/선택 규칙 공유)
	const liveSettings = $derived($settingsStore ?? plugin.settings);
	const eligibleProviders = $derived.by(() => {
		const source =
			$verifiedProviders.length > 0
				? $verifiedProviders
				: (liveSettings?.connections?.providers ?? []);
		return getBatchEligibleProviders(source);
	});
	const autoResolvedLlmInfo = $derived.by(() => {
		const activeSettings = liveSettings;
		void $verifiedProviders;
		return getResolvedBatchAutoLlmInfo({ ...plugin, settings: activeSettings } as LuminaPlugin);
	});
	const autoModelOptionLabel = $derived(
		autoResolvedLlmInfo
			? `${$tStore("batchStudio.options.modelAutoTask")} · [${autoResolvedLlmInfo.providerName}] ${autoResolvedLlmInfo.modelId}`
			: $tStore("batchStudio.options.modelAutoTask"),
	);
	const modelOptions = $derived.by(() => {
		const opts: Array<{ value: string; label: string }> = [];
		for (const p of eligibleProviders) {
			const providerName = PROVIDER_LABELS[p.type] ?? p.type;
			for (const m of p.availableModels) {
				opts.push({
					value: toProviderModelValue(p.id, m),
					label: `${providerName} · ${m}`,
				});
			}
		}
		return opts;
	});
	const selectedModelValue = $derived.by(() => {
		if (!session.providerId || !session.modelId) return "";
		const candidate = toProviderModelValue(session.providerId, session.modelId);
		return modelOptions.some((opt) => opt.value === candidate) ? candidate : "";
	});

	function handleModelSelect(rawValue: string): void {
		if (!rawValue) {
			setGardenerReportModel("", "");
			return;
		}
		const parsed = parseProviderModelValue(rawValue);
		if (parsed) {
			setGardenerReportModel(parsed.providerId, parsed.modelId);
		}
	}

	async function handleGenerateReport(): Promise<void> {
		if (!isProHealth || isGeneratingReport || isSavingReport) return;
		await startGardenerReportGeneration(
			plugin,
			report,
			$activeProject?.ragExcludedPaths ?? [],
		);
	}

	async function handleSaveReport(): Promise<void> {
		if (!isProHealth) {
			requestProUpgrade(plugin.app, {
				focusFeature: "vault-health",
				reasonMessage: $tStore("vaultHealth.proLockedReason"),
			});
			return;
		}
		await saveCurrentGardenerReport(
			plugin,
			$activeProject?.ragExcludedPaths ?? [],
		);
	}
</script>

<section class="lumina-health-action-box">
	<div class="lumina-health-action-controls">
		<div class="lumina-health-field">
			<span>{$tStore("vaultHealth.gardenerFolderLabel")}</span>
			<BatchFolderSelect
				folders={vaultFolders}
				value={reportFolder}
				disabled={isGeneratingReport || isSavingReport}
				placeholder={DEFAULT_GARDENER_REPORT_FOLDER}
				onChange={(val) => setGardenerReportFolder(val)}
			/>
		</div>

		<label class="lumina-health-field">
			<span>{$tStore("batchStudio.options.modelLabel")}</span>
			<select
				class="dropdown lumina-health-select"
				data-gardener-model-select="true"
				disabled={isGeneratingReport || isSavingReport}
				value={selectedModelValue}
				onchange={(e) => handleModelSelect(e.currentTarget.value)}
			>
				<option value="">{autoModelOptionLabel}</option>
				{#each modelOptions as opt (opt.value)}
					<option value={opt.value}>{opt.label}</option>
				{/each}
			</select>
		</label>

		<div class="lumina-health-action-btns">
			<button
				type="button"
				class="mod-cta lumina-health-btn lumina-health-generate-btn"
				disabled={isGeneratingReport || isSavingReport}
				onclick={() => void handleGenerateReport()}
			>
				<span class="lumina-health-btn-icon" use:icon={"sparkles"}></span>
				<span>
					{isGeneratingReport
						? $tStore("vaultHealth.gardenerGenerating")
						: $tStore("vaultHealth.gardenerDraftBtn")}
				</span>
			</button>
			{#if isGeneratingReport}
				<button
					type="button"
					class="lumina-health-btn lumina-health-generate-btn"
					onclick={() => cancelGardenerReportGeneration(false)}
				>
					{$tStore("common.cancel")}
				</button>
			{/if}
		</div>
	</div>

	{#if reportProposal}
		<div class="lumina-health-preview-wrap">
			<div class="lumina-health-preview-header">
				<div
					class="lumina-health-muted lumina-health-preview-path"
					title={reportProposal.targetPath}
				>
					{reportProposal.targetPath}
				</div>
				<div class="lumina-health-action-footer">
					<button
						type="button"
						class="mod-cta lumina-health-btn"
						disabled={isSavingReport}
						onclick={() => void handleSaveReport()}
					>
						<span class="lumina-health-btn-icon" use:icon={"check"}></span>
						<span>{$tStore("vaultHealth.gardenerSaveBtn")}</span>
					</button>
					<button
						type="button"
						class="lumina-health-btn"
						disabled={isSavingReport}
						onclick={() => closeGardenerReportPanel({ discardProposal: true })}
					>
						<span>{$tStore("common.cancel")}</span>
					</button>
				</div>
			</div>
			<BatchDiffPreview lines={reportProposal.diffLines} maxLines={50} compact />
		</div>
	{/if}
</section>

<style>
	.lumina-health-action-box {
		width: 100%;
		box-sizing: border-box;
		padding: 12px 14px;
		border-radius: 8px;
		border: 1px solid var(--background-modifier-border);
		background: var(--background-secondary);
		display: flex;
		flex-direction: column;
		gap: 10px;
	}

	.lumina-health-action-controls {
		display: flex;
		flex-wrap: wrap;
		align-items: flex-end;
		gap: 10px;
	}

	.lumina-health-field {
		flex: 1 1 200px;
		min-width: 0;
		display: flex;
		flex-direction: column;
		gap: 4px;
		font-size: 11.5px;
		color: var(--text-muted);
	}

	/* 세로 flex 필드 안에서 BatchFolderSelect의 높이를 select와 동일하게 정렬 */
	.lumina-health-field :global(.lumina-folder-select) {
		flex: 0 0 auto;
	}

	.lumina-health-field :global(.lumina-folder-select__input) {
		height: 32px;
		padding-top: 0;
		padding-bottom: 0;
	}

	select.lumina-health-select {
		box-sizing: border-box;
		width: 100%;
		min-width: 0;
		height: 32px;
		padding-block: 0;
		padding-inline: 10px 28px;
		border-radius: 6px;
		border: 1px solid var(--background-modifier-border);
		background-color: var(--background-primary);
		color: var(--text-normal);
		font-size: 12px;
		line-height: 1.2;
		box-shadow: none;
		text-overflow: ellipsis;
		cursor: pointer;
		transition: border-color 0.15s ease, background-color 0.15s ease;
	}

	select.lumina-health-select:hover:not(:disabled) {
		border-color: var(--background-modifier-border-hover);
		background-color: var(--background-primary-alt);
	}

	select.lumina-health-select:focus-visible {
		outline: none;
		border-color: var(--interactive-accent);
		box-shadow: 0 0 0 2px color-mix(in srgb, var(--interactive-accent) 20%, transparent);
	}

	select.lumina-health-select:disabled {
		opacity: 0.55;
		cursor: not-allowed;
	}

	.lumina-health-action-btns {
		display: inline-flex;
		align-items: center;
		gap: 8px;
		flex-shrink: 0;
	}

	.lumina-health-generate-btn {
		height: 32px;
		padding: 0 12px;
	}

	.lumina-health-preview-wrap {
		display: flex;
		flex-direction: column;
		gap: 8px;
	}

	.lumina-health-preview-header {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		justify-content: space-between;
		gap: 8px;
	}

	.lumina-health-preview-path {
		min-width: 0;
		flex: 1 1 200px;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}

	.lumina-health-action-footer {
		display: flex;
		align-items: center;
		gap: 8px;
		flex-shrink: 0;
	}

	.lumina-health-muted {
		font-size: 11.5px;
		color: var(--text-muted);
	}

	.lumina-health-btn {
		display: inline-flex;
		align-items: center;
		gap: 5px;
		padding: 4px 10px;
		border-radius: 6px;
		font-size: 12px;
		cursor: pointer;
	}

	.lumina-health-btn:disabled {
		opacity: 0.55;
		cursor: not-allowed;
	}

	.lumina-health-btn-icon {
		display: inline-flex;
		align-items: center;
		width: 13px;
		height: 13px;
	}

	.lumina-health-btn-icon :global(svg) {
		width: 13px;
		height: 13px;
	}

	:global(body.is-mobile) select.lumina-health-select {
		height: auto;
		min-height: 34px;
		font-size: 14px;
	}
</style>
