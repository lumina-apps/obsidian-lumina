<script lang="ts">
	import { Notice } from "obsidian";
	import { onDestroy } from "svelte";
	import type LuminaPlugin from "../../../main";
	import { activeProject, activeProjectId } from "../../../core/store/projectStore";
	import { debugLogger } from "../../../shared/debugLogger";
	import { tStore } from "../../../shared/locales/index";
	import type { HealthScanReport } from "../../../shared/types/health.types";
	import BatchDiffPreview from "../../../shared/ui/BatchDiffPreview.svelte";
	import BatchFolderSelect from "../../../shared/ui/BatchFolderSelect.svelte";
	import { normalizeError } from "../../../shared/utils/errorUtils";
	import { icon } from "../../../shared/utils/iconAction";
	import { formatLlmError } from "../../../shared/utils/llmErrorFormatter";
	import { requestProUpgrade } from "../../../shared/utils/proUpgradeModal";
	import { openLinkTextSafely } from "../../../shared/utils/workspaceNavUtils";
	import {
		DEFAULT_GARDENER_REPORT_FOLDER,
		proposeWeeklyGardenerReport,
		saveWeeklyGardenerReport,
		type GardenerReportProposal,
	} from "../fixers/gardenerReportService";

	let {
		plugin,
		report,
		isProHealth,
		vaultFolders,
		reportFolder = $bindable(),
		onClose,
	}: {
		plugin: LuminaPlugin;
		report: HealthScanReport | null;
		isProHealth: boolean;
		vaultFolders: string[];
		reportFolder: string;
		onClose: () => void;
	} = $props();

	let isGeneratingReport = $state(false);
	let isSavingReport = $state(false);
	let reportProposal = $state<GardenerReportProposal | null>(null);
	let reportAbortController: AbortController | null = null;
	let isDestroyed = false;
	let silentReportAbort = false;

	function cancelReportGeneration(silent = false): void {
		silentReportAbort = silent;
		reportAbortController?.abort();
	}

	onDestroy(() => {
		isDestroyed = true;
		cancelReportGeneration(true);
	});

	// 프로젝트 전환 시 진행 중인 리포트 생성 요청과 미리보기 제안을 초기화
	let lastProjectId: string | null = null;
	$effect(() => {
		const nextPid = $activeProjectId ?? "";
		if (lastProjectId === null) {
			lastProjectId = nextPid;
			return;
		}
		if (nextPid === lastProjectId) return;
		lastProjectId = nextPid;
		cancelReportGeneration(true);
		reportProposal = null;
	});

	async function handleGenerateReport(): Promise<void> {
		if (!isProHealth || isGeneratingReport || isSavingReport) return;

		cancelReportGeneration(true);
		const controller = new AbortController();
		reportAbortController = controller;
		silentReportAbort = false;
		isGeneratingReport = true;
		reportProposal = null;
		try {
			const nextProposal = await proposeWeeklyGardenerReport(plugin.app, plugin, {
				report,
				reportFolder,
				excludedPaths: $activeProject?.ragExcludedPaths ?? [],
				signal: controller.signal,
			});
			if (controller.signal.aborted || isDestroyed) {
				return;
			}
			reportProposal = nextProposal;
		} catch (err) {
			const isAbort =
				controller.signal.aborted ||
				((err instanceof DOMException || err instanceof Error) && err.name === "AbortError");
			if (isAbort) {
				if (!isDestroyed && !silentReportAbort) {
					new Notice($tStore("vaultHealth.llmRequestCancelled"));
				}
				return;
			}
			const msg = formatLlmError(err);
			debugLogger.logError("health", normalizeError(err, `Weekly gardener report failed: ${msg}`));
			new Notice(msg);
		} finally {
			if (reportAbortController === controller) {
				isGeneratingReport = false;
				reportAbortController = null;
			}
		}
	}

	async function handleSaveReport(): Promise<void> {
		if (!isProHealth) {
			requestProUpgrade(plugin.app, {
				focusFeature: "vault-health",
				reasonMessage: $tStore("vaultHealth.proLockedReason"),
			});
			return;
		}
		if (!reportProposal || isSavingReport) return;
		isSavingReport = true;
		try {
			const saved = await saveWeeklyGardenerReport(plugin.app, reportProposal, {
				excludedPaths: $activeProject?.ragExcludedPaths ?? [],
				actionLabel: (savedPath) =>
					$tStore("vaultHealth.historyGardenerReportAction", {
						path: savedPath,
					}),
			});
			new Notice(
				$tStore("vaultHealth.gardenerSavedNotice", {
					path: saved.savedPath,
				}),
			);
			reportProposal = null;
			onClose();
			void openLinkTextSafely(plugin.app, saved.savedPath, "", false);
		} catch (err) {
			const msg = formatLlmError(err);
			debugLogger.logError("health", normalizeError(err, `Save gardener report failed: ${msg}`));
			new Notice(msg);
		} finally {
			isSavingReport = false;
		}
	}
</script>

<section class="lumina-health-action-box">
	<div class="lumina-health-action-controls">
		<div class="lumina-health-field">
			<span>{$tStore("vaultHealth.gardenerFolderLabel")}</span>
			<BatchFolderSelect
				folders={vaultFolders}
				value={reportFolder}
				placeholder={DEFAULT_GARDENER_REPORT_FOLDER}
				onChange={(val) => {
					cancelReportGeneration(true);
					reportFolder = val;
					if (reportProposal) {
						reportProposal = null;
					}
				}}
			/>
		</div>

		<button
			type="button"
			class="mod-cta lumina-health-btn"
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
				class="lumina-health-btn"
				onclick={() => cancelReportGeneration(false)}
			>
				{$tStore("common.cancel")}
			</button>
		{/if}
	</div>

	{#if reportProposal}
		<div class="lumina-health-preview-wrap">
			<div class="lumina-health-muted">{reportProposal.targetPath}</div>
			<BatchDiffPreview lines={reportProposal.diffLines} maxLines={50} compact />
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
					onclick={() => {
						reportProposal = null;
						onClose();
					}}
				>
					<span>{$tStore("common.cancel")}</span>
				</button>
			</div>
		</div>
	{/if}
</section>

<style>
	.lumina-health-action-box {
		max-width: 960px;
		width: 100%;
		margin: 0 auto;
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
		flex: 1 1 220px;
		display: flex;
		flex-direction: column;
		gap: 4px;
		font-size: 11.5px;
		color: var(--text-muted);
	}

	.lumina-health-preview-wrap {
		display: flex;
		flex-direction: column;
		gap: 8px;
	}

	.lumina-health-action-footer {
		display: flex;
		align-items: center;
		gap: 8px;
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
</style>
