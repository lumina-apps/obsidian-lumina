/** Pro 기능 식별자 목록 */
export type ProFeatureId =
	| 'split-chat'
	| 'batch-studio'
	| 'voice-note'
	| 'vault-health'
	| 'source-capture'
	| 'deep-research'
	| 'daily-note';

/** 라이선스 티어 */
export type LicenseTier = 'free' | 'pro';

/** 라이선스 인증 상태 */
export type LicenseStatus = 'inactive' | 'active' | 'expired' | 'invalid';

/** 라이선스 검증·활성화 오류 코드 */
export type LicenseErrorCode =
	| 'empty_key'
	| 'invalid_key'
	| 'activation_limit'
	| 'revoked_or_expired'
	| 'network_error'
	| 'config_missing'
	| 'storage_error'
	| 'unknown';

/** 라이선스 액션(활성화·재검증·해제) 실행 결과 */
export interface LicenseActionResult {
	/** 성공 여부 */
	ok: boolean;
	/** 실패 시 원인 코드 */
	code?: LicenseErrorCode;
	/** 사용자 안내용 현지화 메시지 */
	message?: string;
}

/** UI 모달에서 코어 라이선스 매니저에 위임하는 핸들러 인터페이스 */
export interface ProLicenseUiHandlers {
	/** Polar.sh 결제(Checkout) 페이지 URL 반환 */
	getCheckoutUrl: () => string;
	/** Polar.sh 고객 포털(키·기기 관리) URL 반환 */
	getPortalUrl: () => string;
	/** 업그레이드 모달 CTA 표시 가격 반환 */
	getDisplayPrice?: () => string;
	/** 업그레이드 모달 CTA에 함께 표기할 추후 인상 예정 정가 반환 */
	getRegularPrice?: () => string;
	/** 라이선스 키 활성화 처리 */
	activateKey: (key: string) => Promise<LicenseActionResult>;
	/** 현재 Pro 활성 여부 확인 */
	isProActive: () => boolean;
	/** 설정 창의 라이선스 관리 섹션으로 이동 */
	openLicenseSettings?: () => void;
}

/** 런타임 기능 권한(Entitlement) 상태 */
export interface EntitlementState {
	/** 현재 라이선스 등급 */
	tier: LicenseTier;
	/** 라이선스 검증 상태 */
	status: LicenseStatus;
	/** 활성화된 Pro 기능 집합 */
	enabledFeatures: ReadonlySet<ProFeatureId>;
	/** 무료(Freemium) 기본 노출로 출시된 기능 집합 */
	releasedFeatures?: ReadonlySet<ProFeatureId>;
	/** 만료 시각 (Unix ms, 무기한이거나 미설정 시 null) */
	expiresAt?: number | null;
	/** 마지막 서버 검증 시각 (Unix ms) */
	verifiedAt?: number | null;
	/** 오프라인 유예 기간 동작 여부 */
	isOfflineGrace?: boolean;
	/** 오프라인 유예 남은 일수 */
	graceDaysRemaining?: number | null;
	/** 현재 라이선스 활성 기기 수 */
	activationsCount?: number | null;
	/** 최대 허용 기기 수 */
	limitActivations?: number | null;
	/** UI 표시용 마스킹된 라이선스 키 */
	maskedKey?: string | null;
	/** 마지막 검증 오류 코드 */
	lastErrorCode?: LicenseErrorCode | null;
}
