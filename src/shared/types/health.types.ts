/**
 * Lumina 볼트 건강검진(Vault Health & Gardener) 도메인 타입 정의.
 */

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
