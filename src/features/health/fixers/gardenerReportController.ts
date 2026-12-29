/**
 * gardenerReportController.ts
 *
 * 볼트 건강검진 AI 정리 리포트의 생성·취소·저장 수명주기를 컴포넌트 언마운트와 분리해 관리합니다.
 * 탭을 전환하더라도 진행 중인 LLM 요청과 생성된 초안이 `healthStore`에 그대로 유지되며,
 * 명시적 취소·패널 닫기·프로젝트 전환·뷰 종료 시에만 안전하게 중단/정리됩니다.
 */

import { Notice } from 'obsidian';
import type LuminaPlugin from '../../../main';
import {
	getHealthState,
	patchGardenerReportSession,
	registerHealthStoreResetCleanup,
	resetGardenerReportSession,
} from '../../../core/store/healthStore';
import { debugLogger } from '../../../shared/debugLogger';
import { t } from '../../../shared/locales/helpers';
import type { HealthScanReport } from '../../../shared/types/health.types';
import { normalizeError } from '../../../shared/utils/errorUtils';
import { formatLlmError } from '../../../shared/utils/llmErrorFormatter';
import { openLinkTextSafely } from '../../../shared/utils/workspaceNavUtils';
import {
	proposeWeeklyGardenerReport,
	saveWeeklyGardenerReport,
} from './gardenerReportService';

interface ActiveGardenerRun {
	seq: number;
	controller: AbortController;
	silent: boolean;
}

let runSeqCounter = 0;
let activeRun: ActiveGardenerRun | null = null;

registerHealthStoreResetCleanup(() => {
	const current = activeRun;
	if (!current) return;
	current.silent = true;
	activeRun = null;
	current.controller.abort();
});

/** 현재 진행 중인 AI 정리 리포트 생성 요청을 중단합니다. */
export function cancelGardenerReportGeneration(silent = false): void {
	const current = activeRun;
	if (!current) {
		if (getHealthState().gardenerReportSession.isGenerating) {
			patchGardenerReportSession({ isGenerating: false });
		}
		return;
	}
	current.silent = silent;
	activeRun = null;
	current.controller.abort();
	patchGardenerReportSession({ isGenerating: false });
}

/** AI 정리 리포트 초안 생성을 시작하고 결과를 `healthStore`에 반영합니다. */
export async function startGardenerReportGeneration(
	plugin: LuminaPlugin,
	report: HealthScanReport | null,
	excludedPaths: readonly string[] = [],
): Promise<void> {
	const currentSession = getHealthState().gardenerReportSession;
	if (currentSession.isGenerating || currentSession.isSaving) {
		return;
	}

	cancelGardenerReportGeneration(true);
	const controller = new AbortController();
	const run: ActiveGardenerRun = {
		seq: ++runSeqCounter,
		controller,
		silent: false,
	};
	activeRun = run;

	patchGardenerReportSession({
		isOpen: true,
		isGenerating: true,
		proposal: null,
	});

	try {
		const nextProposal = await proposeWeeklyGardenerReport(plugin.app, plugin, {
			report,
			reportFolder: currentSession.reportFolder,
			providerId: currentSession.providerId,
			modelId: currentSession.modelId,
			excludedPaths,
			signal: controller.signal,
		});
		if (controller.signal.aborted || activeRun?.seq !== run.seq) {
			return;
		}
		patchGardenerReportSession({
			proposal: nextProposal,
		});
	} catch (err) {
		const isAbort =
			controller.signal.aborted ||
			((err instanceof DOMException || err instanceof Error) && err.name === 'AbortError');
		if (isAbort) {
			if (!run.silent) {
				new Notice(t('vaultHealth.llmRequestCancelled'));
			}
			return;
		}
		const msg = formatLlmError(err);
		debugLogger.logError(
			'health',
			normalizeError(err, `Weekly gardener report failed: ${msg}`),
		);
		new Notice(msg);
	} finally {
		if (activeRun?.seq === run.seq) {
			activeRun = null;
			patchGardenerReportSession({ isGenerating: false });
		}
	}
}

/** `healthStore`에 보관된 AI 정리 리포트 초안을 볼트 노트로 저장합니다. */
export async function saveCurrentGardenerReport(
	plugin: LuminaPlugin,
	excludedPaths: readonly string[] = [],
): Promise<boolean> {
	const { proposal, isSaving } = getHealthState().gardenerReportSession;
	if (!proposal || isSaving) {
		return false;
	}

	patchGardenerReportSession({ isSaving: true });
	try {
		const saved = await saveWeeklyGardenerReport(plugin.app, proposal, {
			excludedPaths,
			actionLabel: (savedPath) =>
				t('vaultHealth.historyGardenerReportAction', {
					path: savedPath,
				}),
		});
		new Notice(
			t('vaultHealth.gardenerSavedNotice', {
				path: saved.savedPath,
			}),
		);
		patchGardenerReportSession({
			proposal: null,
			isOpen: false,
		});
		void openLinkTextSafely(plugin.app, saved.savedPath, '', false);
		return true;
	} catch (err) {
		const msg = formatLlmError(err);
		debugLogger.logError(
			'health',
			normalizeError(err, `Save gardener report failed: ${msg}`),
		);
		new Notice(msg);
		return false;
	} finally {
		patchGardenerReportSession({ isSaving: false });
	}
}

/**
 * AI 정리 리포트 패널을 닫습니다.
 * 일반 접기 동작에서는 진행 중인 생성 요청을 유지하며,
 * 권한 해제 등 명시적으로 요청된 경우에만(`cancelGeneration: true`) 중단합니다.
 */
export function closeGardenerReportPanel(opts?: {
	discardProposal?: boolean;
	cancelGeneration?: boolean;
}): void {
	if (opts?.cancelGeneration) {
		cancelGardenerReportGeneration(true);
	}
	patchGardenerReportSession({
		isOpen: false,
		...(opts?.discardProposal ? { proposal: null } : {}),
	});
}

/** 진행 중 요청을 중단하고 AI 정리 리포트 세션을 초기화합니다. */
export function resetGardenerReportController(opts?: { keepFolder?: boolean }): void {
	cancelGardenerReportGeneration(true);
	resetGardenerReportSession(opts);
}
