import { derived, get, writable, type Readable } from 'svelte/store';
import type { EntitlementState, ProFeatureId } from '../../shared/types/entitlement.types';

/** 전체 Pro 기능 식별자 목록 */
export const ALL_PRO_FEATURES: readonly ProFeatureId[] = [
	'split-chat',
	'batch-studio',
	'voice-note',
	'vault-health',
	'source-capture',
	'deep-research',
	'daily-note',
];

/**
 * 프로덕션 빌드에서 무료(Freemium)로 기본 노출할 기능 목록.
 * Split Chat(2슬롯), Batch Studio(5노트), Voice-to-Note(5분), Vault Health(무료 진단), Source-to-Note(최대 2소스·15분·10p), Deep Research(Quick 볼트/웹 스니펫), Daily Note(브리핑·랩업·7일 주간 회고) 기본 체험 진입점을 오픈합니다.
 */
export const PRODUCTION_RELEASED_FEATURES: readonly ProFeatureId[] = [
	'split-chat',
	'batch-studio',
	'voice-note',
	'vault-health',
	'source-capture',
	'deep-research',
	'daily-note',
];

/** 무료 티어 모델 비교 최대 슬롯 수 */
export const FREE_MAX_SPLIT_SLOTS = 2;
/** Pro 티어 모델 비교 최대 슬롯 수 */
export const PRO_MAX_SPLIT_SLOTS = 4;
/** 무료 티어 배치 작업 1회 최대 처리 노트 수 */
export const FREE_MAX_BATCH_FILES = 5;
/** 무료 티어 Voice-to-Note 1회 최대 오디오 길이(초, 5분) */
export const FREE_MAX_VOICE_DURATION_SEC = 300;
/** 무료 티어 Source-to-Note 1회 최대 소스 개수 */
export const FREE_MAX_CAPTURE_SOURCES = 2;
/** Pro 티어 Source-to-Note 1회 최대 소스 개수 */
export const PRO_MAX_CAPTURE_SOURCES = 10;
/** 무료 티어 Source-to-Note YouTube 최대 길이(초, 15분) */
export const FREE_MAX_CAPTURE_YOUTUBE_SEC = 900;
/** 무료 티어 Source-to-Note PDF 최대 유효 페이지 수 */
export const FREE_MAX_CAPTURE_PDF_PAGES = 10;
/** 무료 티어 Deep Research 최대 하위 질문 수 (Quick) */
export const FREE_MAX_RESEARCH_SUBQUESTIONS = 3;
/** Pro 티어 Deep Research Standard 최대 하위 질문 수 */
export const PRO_MAX_RESEARCH_SUBQUESTIONS_STANDARD = 5;
/** Pro 티어 Deep Research Deep 최대 하위 질문 수 */
export const PRO_MAX_RESEARCH_SUBQUESTIONS_DEEP = 8;
/** 무료 티어 Deep Research 최대 볼트 출처 수 */
export const FREE_MAX_RESEARCH_VAULT_SOURCES = 8;
/** Pro 티어 Deep Research 최대 볼트 출처 수 */
export const PRO_MAX_RESEARCH_VAULT_SOURCES = 40;
/** 무료 티어 Deep Research 최대 웹 출처 수 */
export const FREE_MAX_RESEARCH_WEB_SOURCES = 5;
/** Pro 티어 Deep Research 최대 웹 출처 수 */
export const PRO_MAX_RESEARCH_WEB_SOURCES = 20;
/** 무료 티어 데일리노트 범위 조회 최대 일수 */
export const FREE_MAX_DAILY_RANGE_DAYS = 7;
/** Pro 티어 데일리노트 범위 조회 최대 일수 */
export const PRO_MAX_DAILY_RANGE_DAYS = 90;

/** 기본 무료(미인증) 권한 상태 */
export const FREE_ENTITLEMENT: EntitlementState = {
	tier: 'free',
	status: 'inactive',
	enabledFeatures: new Set<ProFeatureId>(),
	releasedFeatures: new Set<ProFeatureId>(PRODUCTION_RELEASED_FEATURES),
	expiresAt: null,
	verifiedAt: null,
	isOfflineGrace: false,
	graceDaysRemaining: null,
	activationsCount: null,
	limitActivations: null,
	maskedKey: null,
	lastErrorCode: null,
};

/** 전역 Pro 권한 상태 스토어 */
export const entitlementStore = writable<EntitlementState>({
	...FREE_ENTITLEMENT,
	enabledFeatures: new Set<ProFeatureId>(),
	releasedFeatures: new Set<ProFeatureId>(PRODUCTION_RELEASED_FEATURES),
});

/** Pro 라이선스 활성 여부를 구독하는 파생 스토어 */
export const isProActive: Readable<boolean> = derived(
	entitlementStore,
	($e) => $e.tier === 'pro' && $e.status === 'active',
);

function isProFeatureUnlockedInState(state: EntitlementState, feature: ProFeatureId): boolean {
	return (
		state.tier === 'pro' &&
		state.status === 'active' &&
		state.enabledFeatures.has(feature)
	);
}

/**
 * 주어진 권한 상태에서 특정 기능 진입점에 접근 가능한지 판별합니다.
 */
export function isFeatureAccessibleInState(state: EntitlementState, feature: ProFeatureId): boolean {
	return Boolean(state.releasedFeatures?.has(feature)) || isProFeatureUnlockedInState(state, feature);
}

/**
 * 특정 기능의 Pro 유료 등급(무제한/고급 옵션) 활성화 여부를 반응형으로 구독합니다.
 */
export function hasProFeature(feature: ProFeatureId): Readable<boolean> {
	return derived(
		entitlementStore,
		($e) => isProFeatureUnlockedInState($e, feature),
	);
}

/**
 * 특정 기능의 Pro 유료 등급 활성화 여부를 동기적으로 판별합니다.
 */
export function canUseProFeature(feature: ProFeatureId): boolean {
	return isProFeatureUnlockedInState(get(entitlementStore), feature);
}

/**
 * 특정 기능 진입점(무료 제한 체험 또는 Pro 전체)에 접근 가능한지 반응형으로 구독합니다.
 */
export function hasFeatureAccess(feature: ProFeatureId): Readable<boolean> {
	return derived(
		entitlementStore,
		($e) => isFeatureAccessibleInState($e, feature),
	);
}

/**
 * 특정 기능(무료 제한 체험 또는 Pro 전체)을 사용할 수 있는지 동기적으로 판별합니다.
 */
export function canUseFeature(feature: ProFeatureId): boolean {
	return isFeatureAccessibleInState(get(entitlementStore), feature);
}

/**
 * 무료(Freemium) 모드로 노출할 기능 집합을 런타임에 설정합니다.
 */
export function setReleasedFeatures(features: Iterable<ProFeatureId>): void {
	entitlementStore.update((current) => ({
		...current,
		releasedFeatures: new Set<ProFeatureId>(features),
	}));
}

/**
 * 런타임 권한 상태를 갱신합니다.
 * Polar.sh 라이선스 검증 모듈(LicenseManager)에서 유일하게 호출하는 연동 지점입니다.
 */
export function setEntitlementState(next: EntitlementState): void {
	entitlementStore.set({
		tier: next.tier,
		status: next.status,
		enabledFeatures: new Set<ProFeatureId>(next.enabledFeatures),
		releasedFeatures: new Set<ProFeatureId>(
			next.releasedFeatures ?? PRODUCTION_RELEASED_FEATURES,
		),
		expiresAt: next.expiresAt ?? null,
		verifiedAt: next.verifiedAt ?? null,
		isOfflineGrace: next.isOfflineGrace ?? false,
		graceDaysRemaining: next.graceDaysRemaining ?? null,
		activationsCount: next.activationsCount ?? null,
		limitActivations: next.limitActivations ?? null,
		maskedKey: next.maskedKey ?? null,
		lastErrorCode: next.lastErrorCode ?? null,
	});
}

/**
 * 권한 상태를 기본 무료(Freemium) 상태로 초기화합니다.
 */
export function resetEntitlementState(): void {
	entitlementStore.set({
		...FREE_ENTITLEMENT,
		enabledFeatures: new Set<ProFeatureId>(),
		releasedFeatures: new Set<ProFeatureId>(PRODUCTION_RELEASED_FEATURES),
	});
}

/**
 * 플러그인 시작 시 권한 스토어를 기본 무료 상태로 초기화합니다.
 */
export function initEntitlementStore(): void {
	resetEntitlementState();
}
