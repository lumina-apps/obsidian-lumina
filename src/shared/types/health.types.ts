/**
 * Lumina 볼트 건강검진(Vault Health & Gardener) 도메인 타입 정의.
 */

import type { BatchDiffLine } from './batch.types';
import type { OrphanNoteItem } from './orphan.types';

/** 볼트 건강검진 뷰 메인 탭 식별자 */
export type VaultHealthTab =
	| 'overview'
	| 'duplicates'
	| 'orphans'
	| 'broken-links'
	| 'tags'
	| 'stale-tasks'
	| 'history';

/** 설정(data.json)에 선택적으로 저장되는 볼트 건강검진 환경설정 */
export interface VaultHealthPreferences {
	/** 방치된 할 일/인박스 노트 판정 기준 일수 (기본 30일) */
	staleTaskDays: number;
	/** 사용자가 지정한 인박스 폴더 목록 */
	inboxFolders: string[];
	/** 누락 검사 대상 필수 프론트매터 키 목록 (기본 ['tags']) */
	requiredFrontmatterKeys: string[];
}

/** 중복 노트 병합 시 흡수 노트가 이동하는 기본 아카이브 폴더 */
export const DEFAULT_DUPLICATE_ARCHIVE_FOLDER = 'Archive/Duplicates';

/** 방치된 인박스 노트 일괄 이관 시 사용하는 기본 아카이브 폴더 */
export const DEFAULT_INBOX_ARCHIVE_FOLDER = 'Archive/Processed';

/** AI 정리 리포트(주간 정원사 리포트) 기본 저장 폴더 */
export const DEFAULT_GARDENER_REPORT_FOLDER = 'Reports/Gardener';

/** 기본 볼트 건강검진 환경설정 */
export const DEFAULT_VAULT_HEALTH_PREFERENCES: VaultHealthPreferences = {
	staleTaskDays: 30,
	inboxFolders: [],
	requiredFrontmatterKeys: ['tags'],
};

/**
 * 볼트 건강검진 환경설정의 누락·비정상 값을 안전한 기본값으로 정규화합니다.
 * (`requiredFrontmatterKeys`의 명시적 빈 배열 `[]`은 누락 검사 비활성화로 보존합니다.)
 */
export function resolveVaultHealthPreferences(
	prefs?: Partial<VaultHealthPreferences> | null,
): VaultHealthPreferences {
	const staleTaskDays =
		typeof prefs?.staleTaskDays === 'number' && Number.isFinite(prefs.staleTaskDays)
			? Math.max(1, Math.min(3650, Math.floor(prefs.staleTaskDays)))
			: DEFAULT_VAULT_HEALTH_PREFERENCES.staleTaskDays;

	const seenFolders = new Set<string>();
	const inboxFolders: string[] = [];
	if (Array.isArray(prefs?.inboxFolders)) {
		for (const raw of prefs.inboxFolders) {
			if (typeof raw !== 'string') continue;
			const cleaned = raw.trim().replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
			if (!cleaned || seenFolders.has(cleaned)) continue;
			seenFolders.add(cleaned);
			inboxFolders.push(cleaned);
		}
	}

	let requiredFrontmatterKeys: string[];
	if (Array.isArray(prefs?.requiredFrontmatterKeys)) {
		const seenKeys = new Set<string>();
		requiredFrontmatterKeys = [];
		for (const raw of prefs.requiredFrontmatterKeys) {
			if (typeof raw !== 'string') continue;
			const cleaned = raw.trim();
			if (!cleaned || seenKeys.has(cleaned)) continue;
			seenKeys.add(cleaned);
			requiredFrontmatterKeys.push(cleaned);
		}
	} else {
		requiredFrontmatterKeys = [...DEFAULT_VAULT_HEALTH_PREFERENCES.requiredFrontmatterKeys];
	}

	return {
		staleTaskDays,
		inboxFolders,
		requiredFrontmatterKeys,
	};
}

/** 의미 기반 중복 노트 의심 쌍 */
export interface DuplicateNotePair {
	id: string;
	pathA: string;
	pathB: string;
	basenameA: string;
	basenameB: string;
	similarity: number;
	sizeA: number;
	sizeB: number;
	mtimeA: number;
	mtimeB: number;
}

/** 중복 노트 병합 시 흡수 노트 정리 방식 */
export type DuplicateCleanupMode = 'archive' | 'trash';

/** 영향받는 백링크 파일별 사전 분석 요약 */
export interface AffectedBacklinkSummary {
	path: string;
	isCanvas: boolean;
	replacedCount: number;
	hasEmbed: boolean;
	lostSubpaths: string[];
	staleCacheSkipped: boolean;
}

/** 중복 병합 AI 초안 및 영향 범위 제안 */
export interface DuplicateMergeProposal {
	pairId: string;
	keepPath: string;
	archivePath: string;
	archiveFolder: string;
	originalKeepContent: string;
	mergedContent: string;
	diffLines: BatchDiffLine[];
	backlinkPaths: string[];
	tokensUsed: number;
	cleanupMode?: DuplicateCleanupMode;
	preserveContextAlias?: boolean;
	baselineKeepRaw?: string;
	baselineArchiveRaw?: string;
	baselineKeepMtime?: number;
	baselineArchiveMtime?: number;
	affectedBacklinks?: AffectedBacklinkSummary[];
	mergedAliasesAdded?: string[];
}

/** 중복 노트 지능형 통합의 탭 공통 설정 (연속 병합 및 탭 전환 시 유지) */
export interface DuplicateMergeOptionsState {
	cleanupMode: DuplicateCleanupMode;
	archiveFolder: string;
	preserveContextAlias: boolean;
	providerId: string;
	modelId: string;
}

/** 중복 노트 지능형 통합 패널의 활성 쌍 런타임 세션 상태 */
export interface DuplicateMergeSessionState {
	pairId: string;
	keepSide: 'A' | 'B';
	showFullDiff: boolean;
	proposal: DuplicateMergeProposal | null;
}

/** LLM이 생성한 AI 정리 리포트(주간 정원사 리포트) 초안 및 미리보기 Diff */
export interface GardenerReportProposal {
	targetPath: string;
	folder: string;
	content: string;
	diffLines: BatchDiffLine[];
	tokensUsed: number;
	taskSummaryCount: number;
	inboxSummaryCount: number;
}

/** 볼트 건강검진 AI 정리 리포트 패널의 런타임 세션 상태 (탭 전환 시 유지) */
export interface GardenerReportSessionState {
	isOpen: boolean;
	reportFolder: string;
	providerId: string;
	modelId: string;
	isGenerating: boolean;
	isSaving: boolean;
	proposal: GardenerReportProposal | null;
}

/** 깨진 링크 1차 로컬·RAG 대체 후보 */
export interface BrokenLinkCandidate {
	path: string;
	basename: string;
	score: number;
	reason: 'exact-alias' | 'fuzzy-name' | 'rag';
}

/** 깨진·미생성 위키링크 항목 */
export interface BrokenLinkIssue {
	targetLink: string;
	sourcePaths: string[];
	count: number;
	candidates: BrokenLinkCandidate[];
}

/** 파편화 그룹 내 개별 태그 표기 정보 */
export interface TagVariantInfo {
	tag: string;
	count: number;
	files: string[];
}

/** 대소문자·구분자·단복수 파편화 태그 그룹 */
export interface TagFragmentGroup {
	canonicalKey: string;
	variants: TagVariantInfo[];
	recommendedTag: string;
	totalOccurrences: number;
	affectedFiles: string[];
}

/** 필수 프론트매터 키 누락 노트 항목 */
export interface MissingFrontmatterItem {
	path: string;
	basename: string;
	folder: string;
	missingKeys: string[];
	mtime: number;
}

/** 장기 방치된 할 일·인박스 노트 항목 */
export interface StaleTaskFileItem {
	path: string;
	basename: string;
	folder: string;
	mtime: number;
	ageDays: number;
	pendingTaskCount: number;
	taskLines: number[];
	isInboxNote: boolean;
}

/** 카테고리별 감점 및 이슈 수 요약 */
export interface HealthCategoryScore {
	count: number;
	penalty: number;
	maxPenalty: number;
	skipped?: boolean;
}

/** 볼트 건강검진 전체 스캔 결과 리포트 */
export interface HealthScanReport {
	scannedAt: number;
	totalMarkdown: number;
	score: number;
	totalIssues: number;
	ragAvailable: boolean;
	duplicates: DuplicateNotePair[];
	/** 실제 탐지된 전체 중복 쌍 수 (`duplicates`는 상위 100건만 보관, 레거시 캐시 호환용 선택 필드) */
	totalDuplicates?: number;
	orphans: OrphanNoteItem[];
	brokenLinks: BrokenLinkIssue[];
	tagFragments: TagFragmentGroup[];
	tagFragmentSuggestions?: TagFragmentGroup[];
	missingFrontmatter: MissingFrontmatterItem[];
	staleTasks: StaleTaskFileItem[];
	breakdown: {
		duplicates: HealthCategoryScore;
		orphans: HealthCategoryScore;
		brokenLinks: HealthCategoryScore;
		tagHygiene: HealthCategoryScore;
		staleTasks: HealthCategoryScore;
	};
}

/**
 * 리포트에서 실제 탐지된 전체 중복 쌍 수를 안전하게 반환합니다.
 * 레거시 캐시처럼 `totalDuplicates`가 없으면 `duplicates.length`로 폴백합니다.
 */
export function getTotalDuplicatesCount(
	report: Pick<HealthScanReport, 'duplicates' | 'totalDuplicates'>,
): number {
	if (typeof report.totalDuplicates === 'number' && Number.isFinite(report.totalDuplicates)) {
		return Math.max(report.duplicates.length, Math.floor(report.totalDuplicates));
	}
	return report.duplicates.length;
}
