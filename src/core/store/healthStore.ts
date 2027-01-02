/**
 * healthStore.ts
 *
 * Lumina 볼트 건강검진(Vault Health) 독립 뷰의 전역 런타임 상태 스토어.
 * - 현재 활성 탭 및 최근 무료 진단 리포트 캐시 관리
 * - Smart Discovery 요약 바 · 중복 경고 딥링크 · 커맨드 팔레트 연동 지원
 */

import { get, writable } from 'svelte/store';
import {
	DEFAULT_DUPLICATE_ARCHIVE_FOLDER,
	DEFAULT_GARDENER_REPORT_FOLDER,
	getTotalDuplicatesCount,
	type BrokenLinkCandidate,
	type DuplicateMergeOptionsState,
	type DuplicateMergeSessionState,
	type GardenerReportProposal,
	type GardenerReportSessionState,
	type HealthScanReport,
	type VaultHealthTab,
} from '../../shared/types/health.types';
import type { OrphanNoteItem } from '../../shared/types/orphan.types';
import { calculateHealthScore } from '../../shared/utils/healthScoreUtils';

export type { VaultHealthTab };

/** 스캔 진행률 표시 정보 */
export interface HealthScanProgress {
	phase: string;
	percent: number;
}

/** 볼트 건강검진 뷰 런타임 상태 */
export interface VaultHealthState {
	activeTab: VaultHealthTab;
	report: HealthScanReport | null;
	/** 현재 메모리에 보관된 리포트의 소속 프로젝트 ID (미지정/레거시 호환 시 null) */
	reportProjectId: string | null;
	/** 현재 메모리에 보관된 리포트 생성 시점의 진단 필터 설정 서명 (레거시/미지정 시 null) */
	reportSettingsSignature: string | null;
	/** 깨진 링크 탭에서 RAG 매칭으로 찾은 대체 후보 캐시 (targetLink -> 후보 목록) */
	brokenLinkRagCandidates: Record<string, BrokenLinkCandidate[]>;
	/** 중복 노트 탭의 공통 병합 설정 (연속 병합·재스캔·탭 전환 시 유지) */
	duplicateMergeOptions: DuplicateMergeOptionsState;
	/** 중복 노트 탭의 현재 활성(열린) 지능형 통합 초안 세션 (탭 이동 시 유지) */
	duplicateMergeSession: DuplicateMergeSessionState | null;
	/** 중복 노트 쌍(pairId)별 인메모리 초안 세션 캐시 (패널 닫기/다른 쌍 전환 시에도 유지) */
	duplicateMergeDrafts: Record<string, DuplicateMergeSessionState>;
	/** 개요 탭의 AI 정리 리포트 세션 상태 (탭 이동 시 유지) */
	gardenerReportSession: GardenerReportSessionState;
	isScanning: boolean;
	scanProgress: HealthScanProgress | null;
	lastError: string | null;
	focusedDuplicatePath: string | null;
	/** 스마트 탐색에서 중복 노트로 이동할 때 열어둔 원본(활성) 노트 경로 */
	focusedDuplicateSourcePath: string | null;
	/** 스마트 탐색에서 감지된 유사도 (상위 100건 절단으로 리포트에 없을 때 폴백 카드 표시에 사용) */
	focusedDuplicateSimilarity: number | null;
	/** 동일 대상 재클릭 시 스크롤·강조를 다시 실행하기 위한 단조 증가 시퀀스 */
	focusedDuplicateSeq: number;
}

/** 다중 패널/지연 언마운트 경합을 방지하기 위한 전역 스캔 시퀀스 */
let activeScanSeq = 0;

/** 스토어 초기화 시 하위 런타임 컨트롤러(예: 진행 중 LLM 요청)를 정리하기 위한 훅 목록 */
const storeResetCleanups = new Set<() => void>();

/** `resetHealthStore()` 호출 시 실행할 정리 훅을 등록합니다. */
export function registerHealthStoreResetCleanup(cleanup: () => void): () => void {
	storeResetCleanups.add(cleanup);
	return () => {
		storeResetCleanups.delete(cleanup);
	};
}

function createDefaultDuplicateMergeOptions(): DuplicateMergeOptionsState {
	return {
		cleanupMode: 'archive',
		archiveFolder: DEFAULT_DUPLICATE_ARCHIVE_FOLDER,
		preserveContextAlias: false,
		providerId: '',
		modelId: '',
	};
}

function createDefaultGardenerReportSession(): GardenerReportSessionState {
	return {
		isOpen: false,
		reportFolder: DEFAULT_GARDENER_REPORT_FOLDER,
		providerId: '',
		modelId: '',
		isGenerating: false,
		isSaving: false,
		proposal: null,
	};
}

/** 초안 생성 이후 저장 폴더가 변경될 때 기존 초안 본문은 유지하고 대상 경로만 갱신합니다. */
function applyFolderToGardenerProposal(
	proposal: GardenerReportProposal,
	rawFolder: string,
): GardenerReportProposal {
	const cleaned = rawFolder.trim().replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
	const nextFolder = cleaned || DEFAULT_GARDENER_REPORT_FOLDER;
	const fileName = proposal.targetPath.split('/').pop()?.trim() || 'Gardener_Report.md';
	return {
		...proposal,
		folder: nextFolder,
		targetPath: `${nextFolder}/${fileName}`,
	};
}

/** 중복 병합 세션의 초안에 최신 공통 병합 옵션을 동기화합니다. */
function syncDuplicateMergeSessionOptions(
	session: DuplicateMergeSessionState,
	options: DuplicateMergeOptionsState,
): DuplicateMergeSessionState {
	if (!session.proposal) return session;
	return {
		...session,
		proposal: {
			...session.proposal,
			cleanupMode: options.cleanupMode,
			archiveFolder: options.archiveFolder,
			preserveContextAlias: options.preserveContextAlias,
		},
	};
}

/** 새 건강검진 리포트 기준으로 단일 중복 병합 세션의 유효성(pair 존재 및 파일 mtime)을 검증합니다. */
function pruneDuplicateMergeSessionForReport(
	session: DuplicateMergeSessionState,
	report: HealthScanReport,
): DuplicateMergeSessionState | null {
	const matchedPair = report.duplicates.find((p) => p.id === session.pairId);
	if (!matchedPair) {
		return null;
	}
	if (!session.proposal) {
		return session;
	}
	const keepMtime = session.keepSide === 'A' ? matchedPair.mtimeA : matchedPair.mtimeB;
	const archiveMtime = session.keepSide === 'A' ? matchedPair.mtimeB : matchedPair.mtimeA;
	const baselineKeepMtime = session.proposal.baselineKeepMtime;
	const baselineArchiveMtime = session.proposal.baselineArchiveMtime;
	if (
		(baselineKeepMtime !== undefined && keepMtime !== baselineKeepMtime) ||
		(baselineArchiveMtime !== undefined && archiveMtime !== baselineArchiveMtime)
	) {
		return {
			...session,
			proposal: null,
			showFullDiff: false,
		};
	}
	return session;
}

function createInitialHealthState(): VaultHealthState {
	return {
		activeTab: 'overview',
		report: null,
		reportProjectId: null,
		reportSettingsSignature: null,
		brokenLinkRagCandidates: {},
		duplicateMergeOptions: createDefaultDuplicateMergeOptions(),
		duplicateMergeSession: null,
		duplicateMergeDrafts: {},
		gardenerReportSession: createDefaultGardenerReportSession(),
		isScanning: false,
		scanProgress: null,
		lastError: null,
		focusedDuplicatePath: null,
		focusedDuplicateSourcePath: null,
		focusedDuplicateSimilarity: null,
		focusedDuplicateSeq: 0,
	};
}

/** 전역 볼트 건강검진 상태 스토어 */
export const healthStore = writable<VaultHealthState>(createInitialHealthState());

/** 현재 볼트 건강검진 상태 스냅샷을 반환합니다. */
export function getHealthState(): VaultHealthState {
	return get(healthStore);
}

/** 볼트 건강검진 상태 일부를 부분 업데이트합니다. */
export function patchHealthState(patch: Partial<VaultHealthState>): void {
	healthStore.update((state) => ({
		...state,
		...patch,
	}));
}

/** 볼트 건강검진 활성 탭을 전환합니다. (일반 탭 전환 시 이전 중복 노트 강조 경로 초기화) */
export function setHealthActiveTab(tab: VaultHealthTab): void {
	healthStore.update((state) => ({
		...state,
		activeTab: tab,
		focusedDuplicatePath: null,
		focusedDuplicateSourcePath: null,
		focusedDuplicateSimilarity: null,
	}));
}

/** 무료 건강검진 스캔 리포트를 저장합니다. (여전히 존재하는 깨진 링크의 RAG 후보 캐시는 유지) */
export function setHealthReport(
	report: HealthScanReport | null,
	projectId?: string | null,
	settingsSignature?: string | null,
): void {
	healthStore.update((state) => {
		if (!report) {
			return {
				...state,
				report: null,
				reportProjectId: null,
				reportSettingsSignature: null,
				brokenLinkRagCandidates: {},
				duplicateMergeSession: null,
				duplicateMergeDrafts: {},
				gardenerReportSession: {
					...state.gardenerReportSession,
					proposal: null,
				},
				lastError: null,
			};
		}
		const activeBrokenLinks = new Set(report.brokenLinks.map((b) => b.targetLink));
		const prunedCandidates: Record<string, BrokenLinkCandidate[]> = {};
		for (const [targetLink, cands] of Object.entries(state.brokenLinkRagCandidates)) {
			if (activeBrokenLinks.has(targetLink)) {
				prunedCandidates[targetLink] = cands;
			}
		}
		const prunedDrafts: Record<string, DuplicateMergeSessionState> = {};
		for (const [pairId, draft] of Object.entries(state.duplicateMergeDrafts)) {
			const pruned = pruneDuplicateMergeSessionForReport(draft, report);
			if (pruned) {
				prunedDrafts[pairId] = pruned;
			}
		}
		let nextMergeSession: DuplicateMergeSessionState | null = null;
		if (state.duplicateMergeSession) {
			const activePairId = state.duplicateMergeSession.pairId;
			if (prunedDrafts[activePairId]) {
				nextMergeSession = prunedDrafts[activePairId];
			} else {
				const prunedActive = pruneDuplicateMergeSessionForReport(
					state.duplicateMergeSession,
					report,
				);
				if (prunedActive) {
					nextMergeSession = prunedActive;
					prunedDrafts[activePairId] = prunedActive;
				}
			}
		}
		return {
			...state,
			report,
			reportProjectId: projectId !== undefined ? projectId : state.reportProjectId,
			reportSettingsSignature:
				settingsSignature !== undefined ? settingsSignature : state.reportSettingsSignature,
			brokenLinkRagCandidates: prunedCandidates,
			duplicateMergeSession: nextMergeSession,
			duplicateMergeDrafts: prunedDrafts,
			lastError: null,
		};
	});
}

/** 디스크 캐시에서 볼트 건강검진 리포트와 깨진 링크 RAG 후보를 일괄 복원합니다. */
export function hydrateHealthReport(
	report: HealthScanReport,
	brokenLinkRagCandidates: Record<string, BrokenLinkCandidate[]> = {},
	projectId?: string | null,
	settingsSignature?: string | null,
): void {
	healthStore.update((state) => ({
		...state,
		report,
		reportProjectId: projectId !== undefined ? projectId : state.reportProjectId,
		reportSettingsSignature:
			settingsSignature !== undefined ? settingsSignature : state.reportSettingsSignature,
		brokenLinkRagCandidates: { ...brokenLinkRagCandidates },
		duplicateMergeSession: null,
		duplicateMergeDrafts: {},
		lastError: null,
	}));
}

/** 중복 노트 지능형 통합의 탭 공통 설정을 갱신하고, 열린·캐시된 초안의 적용 옵션을 동기화합니다. */
export function patchDuplicateMergeOptions(
	patch: Partial<DuplicateMergeOptionsState>,
): void {
	healthStore.update((state) => {
		const nextOptions: DuplicateMergeOptionsState = {
			...state.duplicateMergeOptions,
			...patch,
		};
		const nextDrafts: Record<string, DuplicateMergeSessionState> = {};
		for (const [pairId, draft] of Object.entries(state.duplicateMergeDrafts)) {
			nextDrafts[pairId] = syncDuplicateMergeSessionOptions(draft, nextOptions);
		}
		const nextSession = state.duplicateMergeSession
			? (nextDrafts[state.duplicateMergeSession.pairId] ??
				syncDuplicateMergeSessionOptions(state.duplicateMergeSession, nextOptions))
			: null;
		return {
			...state,
			duplicateMergeOptions: nextOptions,
			duplicateMergeSession: nextSession,
			duplicateMergeDrafts: nextDrafts,
		};
	});
}

/**
 * 지정한 중복 쌍의 병합 패널을 엽니다.
 * 이전에 작성해 둔 인메모리 초안 세션이 있으면 복원하고, 없으면 기본 `fallbackKeepSide`로 새 세션을 생성합니다.
 */
export function openDuplicateMergeSession(
	pairId: string,
	fallbackKeepSide: 'A' | 'B',
): void {
	healthStore.update((state) => {
		const existing = state.duplicateMergeDrafts[pairId];
		const nextSession = existing
			? syncDuplicateMergeSessionOptions(existing, state.duplicateMergeOptions)
			: {
					pairId,
					keepSide: fallbackKeepSide,
					showFullDiff: false,
					proposal: null,
				};
		return {
			...state,
			duplicateMergeSession: nextSession,
			duplicateMergeDrafts: {
				...state.duplicateMergeDrafts,
				[pairId]: nextSession,
			},
		};
	});
}

/** 현재 열린 중복 병합 패널만 닫고, 작성된 쌍별 초안 캐시는 유지합니다. */
export function closeDuplicateMergeSession(): void {
	healthStore.update((state) => ({
		...state,
		duplicateMergeSession: null,
	}));
}

/** 특정 중복 쌍의 초안 캐시를 제거하고, 해당 쌍이 열려 있으면 패널도 함께 닫습니다. */
export function clearDuplicateMergeDraft(pairId: string): void {
	healthStore.update((state) => {
		const nextDrafts = { ...state.duplicateMergeDrafts };
		delete nextDrafts[pairId];
		const nextSession =
			state.duplicateMergeSession?.pairId === pairId ? null : state.duplicateMergeSession;
		return {
			...state,
			duplicateMergeSession: nextSession,
			duplicateMergeDrafts: nextDrafts,
		};
	});
}

/** 열린 병합 세션과 모든 쌍별 초안 캐시를 일괄 초기화합니다. */
export function clearAllDuplicateMergeSessions(): void {
	healthStore.update((state) => ({
		...state,
		duplicateMergeSession: null,
		duplicateMergeDrafts: {},
	}));
}

/** 중복 노트 지능형 통합 세션 상태를 설정하거나 닫습니다. (null 전달 시 패널만 닫고 초안 캐시는 유지) */
export function setDuplicateMergeSession(session: DuplicateMergeSessionState | null): void {
	healthStore.update((state) => {
		if (!session) {
			return {
				...state,
				duplicateMergeSession: null,
			};
		}
		return {
			...state,
			duplicateMergeSession: session,
			duplicateMergeDrafts: {
				...state.duplicateMergeDrafts,
				[session.pairId]: session,
			},
		};
	});
}

/** 현재 열려 있는 중복 노트 지능형 통합 세션 상태를 부분 갱신하고 쌍별 캐시에도 반영합니다. */
export function patchDuplicateMergeSession(
	patch: Partial<DuplicateMergeSessionState>,
): void {
	healthStore.update((state) => {
		if (!state.duplicateMergeSession) return state;
		const nextSession: DuplicateMergeSessionState = {
			...state.duplicateMergeSession,
			...patch,
		};
		return {
			...state,
			duplicateMergeSession: nextSession,
			duplicateMergeDrafts: {
				...state.duplicateMergeDrafts,
				[nextSession.pairId]: nextSession,
			},
		};
	});
}

/**
 * 지정한 `pairId`의 중복 병합 초안 캐시를 부분 갱신합니다.
 * 해당 쌍이 현재 열려 있으면 활성 세션(`duplicateMergeSession`)에도 함께 반영하므로,
 * 패널을 닫거나 다른 쌍을 보는 중 완료된 백그라운드 초안 저장에 안전하게 사용할 수 있습니다.
 */
export function patchDuplicateMergeDraft(
	pairId: string,
	patch: Partial<DuplicateMergeSessionState>,
): void {
	healthStore.update((state) => {
		const target =
			state.duplicateMergeDrafts[pairId] ??
			(state.duplicateMergeSession?.pairId === pairId ? state.duplicateMergeSession : null);
		if (!target) return state;
		const nextDraft: DuplicateMergeSessionState = {
			...target,
			...patch,
		};
		return {
			...state,
			duplicateMergeSession:
				state.duplicateMergeSession?.pairId === pairId
					? nextDraft
					: state.duplicateMergeSession,
			duplicateMergeDrafts: {
				...state.duplicateMergeDrafts,
				[pairId]: nextDraft,
			},
		};
	});
}

/** AI 정리 리포트 세션 상태를 부분 갱신합니다. */
export function patchGardenerReportSession(
	patch: Partial<GardenerReportSessionState>,
): void {
	healthStore.update((state) => ({
		...state,
		gardenerReportSession: {
			...state.gardenerReportSession,
			...patch,
		},
	}));
}

/**
 * AI 정리 리포트 저장 폴더를 변경합니다.
 * 생성/저장 진행 중에는 변경을 무시하며, 이미 생성된 초안이 있으면 본문은 유지한 채 저장 대상 경로만 갱신합니다.
 */
export function setGardenerReportFolder(rawFolder: string): void {
	healthStore.update((state) => {
		const session = state.gardenerReportSession;
		if (session.isGenerating || session.isSaving) {
			return state;
		}
		return {
			...state,
			gardenerReportSession: {
				...session,
				reportFolder: rawFolder,
				proposal: session.proposal
					? applyFolderToGardenerProposal(session.proposal, rawFolder)
					: null,
			},
		};
	});
}

/**
 * AI 정리 리포트 생성에 사용할 LLM 프로바이더·모델을 변경합니다.
 * 생성/저장 진행 중에는 변경을 무시합니다.
 */
export function setGardenerReportModel(providerId: string, modelId: string): void {
	healthStore.update((state) => {
		const session = state.gardenerReportSession;
		if (session.isGenerating || session.isSaving) {
			return state;
		}
		return {
			...state,
			gardenerReportSession: {
				...session,
				providerId,
				modelId,
			},
		};
	});
}

/** AI 정리 리포트 세션 상태를 초기화합니다. */
export function resetGardenerReportSession(opts?: { keepFolder?: boolean }): void {
	healthStore.update((state) => ({
		...state,
		gardenerReportSession: {
			...createDefaultGardenerReportSession(),
			reportFolder: opts?.keepFolder
				? state.gardenerReportSession.reportFolder
				: DEFAULT_GARDENER_REPORT_FOLDER,
		},
	}));
}

/** 깨진 링크 RAG 매칭 후보 캐시를 갱신합니다. */
export function setBrokenLinkRagCandidates(
	brokenLinkRagCandidates: Record<string, BrokenLinkCandidate[]>,
): void {
	healthStore.update((state) => ({
		...state,
		brokenLinkRagCandidates: { ...brokenLinkRagCandidates },
	}));
}

/**
 * 고아 노트 탭의 실시간 스캔 결과를 현재 리포트의 `orphans` 항목과 점수에만 부분 동기화합니다.
 * 리포트가 아직 없는 경우에는 아무 작업도 수행하지 않습니다.
 */
export function syncHealthReportOrphans(
	orphans: OrphanNoteItem[],
	totalMarkdown?: number,
): void {
	healthStore.update((state) => {
		const report = state.report;
		if (!report) return state;

		const nextTotalMarkdown =
			typeof totalMarkdown === 'number' && Number.isFinite(totalMarkdown)
				? totalMarkdown
				: report.totalMarkdown;
		const duplicateCount = getTotalDuplicatesCount(report);
		const tagHygieneCount = report.tagFragments.length + report.missingFrontmatter.length;
		const { score, breakdown } = calculateHealthScore(
			nextTotalMarkdown,
			{
				duplicates: duplicateCount,
				orphans: orphans.length,
				brokenLinks: report.brokenLinks.length,
				tagHygiene: tagHygieneCount,
				staleTasks: report.staleTasks.length,
			},
			report.ragAvailable,
		);
		const totalIssues =
			duplicateCount +
			orphans.length +
			report.brokenLinks.length +
			tagHygieneCount +
			report.staleTasks.length;

		return {
			...state,
			report: {
				...report,
				totalMarkdown: nextTotalMarkdown,
				orphans: [...orphans],
				score,
				totalIssues,
				breakdown,
			},
		};
	});
}

/** 스캔 진행 여부 및 진행률을 갱신합니다. */
export function setHealthScanning(
	isScanning: boolean,
	scanProgress: HealthScanProgress | null = null,
): void {
	healthStore.update((state) => ({
		...state,
		isScanning,
		scanProgress,
	}));
}

/** 새 건강검진 스캔 세션을 시작하고 경합 방지를 위한 고유 스캔 ID를 반환합니다. */
export function beginHealthScan(scanProgress: HealthScanProgress | null = null): number {
	const scanId = ++activeScanSeq;
	healthStore.update((state) => ({
		...state,
		isScanning: true,
		scanProgress,
	}));
	return scanId;
}

/** 지정한 스캔 ID가 여전히 최신 스캔일 때만 진행률을 갱신합니다. */
export function updateHealthScanProgress(
	scanId: number,
	scanProgress: HealthScanProgress | null,
): void {
	if (scanId !== activeScanSeq) return;
	healthStore.update((state) => ({
		...state,
		isScanning: true,
		scanProgress,
	}));
}

/** 지정한 스캔 ID가 여전히 최신 스캔일 때만 스캔 진행 상태를 해제합니다. */
export function finishHealthScan(scanId: number): void {
	if (scanId !== activeScanSeq) return;
	healthStore.update((state) => ({
		...state,
		isScanning: false,
		scanProgress: null,
	}));
}

/** 전달한 스캔 ID가 현재 활성 스캔과 일치하는지 확인합니다. */
export function isCurrentHealthScan(scanId: number): boolean {
	return scanId === activeScanSeq;
}

/** 스캔 중 발생한 오류 메시지를 기록합니다. */
export function setHealthError(lastError: string | null): void {
	healthStore.update((state) => ({
		...state,
		lastError,
		isScanning: false,
		scanProgress: null,
	}));
}

/** 중복 노트 딥링크 포커스 대상 경로를 초기화합니다. */
export function clearFocusedDuplicate(): void {
	healthStore.update((state) => ({
		...state,
		focusedDuplicatePath: null,
		focusedDuplicateSourcePath: null,
		focusedDuplicateSimilarity: null,
	}));
}

/** 특정 탭(및 선택적 중복 대상 파일 경로·원본 노트 경로·유사도)으로 건강검진 상태를 전환합니다. */
export function openVaultHealthAt(
	tab: VaultHealthTab,
	focusedDuplicatePath: string | null = null,
	focusedDuplicateSourcePath: string | null = null,
	focusedDuplicateSimilarity: number | null = null,
): void {
	const normalizedSim =
		focusedDuplicatePath &&
		typeof focusedDuplicateSimilarity === 'number' &&
		Number.isFinite(focusedDuplicateSimilarity)
			? Math.min(1, Math.max(0, focusedDuplicateSimilarity))
			: null;
	healthStore.update((state) => ({
		...state,
		activeTab: tab,
		focusedDuplicatePath,
		focusedDuplicateSourcePath: focusedDuplicatePath ? focusedDuplicateSourcePath : null,
		focusedDuplicateSimilarity: normalizedSim,
		focusedDuplicateSeq: focusedDuplicatePath
			? state.focusedDuplicateSeq + 1
			: state.focusedDuplicateSeq,
	}));
}

/** 볼트 건강검진 상태를 초기 상태로 재설정합니다. */
export function resetHealthStore(): void {
	activeScanSeq = 0;
	for (const cleanup of storeResetCleanups) {
		try {
			cleanup();
		} catch {
			// 개별 정리 훅 오류로 스토어 리셋이 중단되지 않도록 무시
		}
	}
	healthStore.set(createInitialHealthState());
}
