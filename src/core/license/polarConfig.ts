/**
 * Polar.sh 라이선스 연동 설정 및 정책 상수.
 *
 * - 일회성 라이선스 기준 오프라인 유예 기간: 30일
 * - 온라인 백그라운드 재검증 쿨다운: 24시간
 * - 개발 빌드에서는 .env의 LUMINA_POLAR_SANDBOX=true로 샌드박스 환경으로 전환 가능하며,
 *   프로덕션 빌드(npm run build)에서는 컴파일 타임에 항상 false로 고정됩니다.
 */

/** 오프라인 유예 기간 (30일, ms) */
export const OFFLINE_GRACE_MS = 30 * 24 * 60 * 60 * 1000;

/** 온라인 백그라운드 재검증 쿨다운 (24시간, ms) */
export const REVALIDATE_COOLDOWN_MS = 24 * 60 * 60 * 1000;

/** 백그라운드 주기 체크 인터벌 (6시간, ms) */
export const BACKGROUND_CHECK_TICK_MS = 6 * 60 * 60 * 1000;

/** 시스템 시계 미래 오차 허용치 (5분, ms) */
export const CLOCK_SKEW_TOLERANCE_MS = 5 * 60 * 1000;

/** Obsidian SecretStorage에 라이선스 키를 저장할 고유 키 */
export const LICENSE_SECRET_KEY = 'lumina-pro-license-key';

/** 기기 전역 window.localStorage에 활성화·검증 캐시를 저장할 고유 키 (레거시 볼트별 app.loadLocalStorage에서 자동 이관) */
export const LICENSE_STORAGE_KEY = 'lumina-license-state';

/** 모달 구매 CTA에 표시할 Lumina Pro 현재 판매 가격 */
export const PRO_DISPLAY_PRICE = '$19';

/** 모달 구매 CTA에 함께 표기할 추후 인상 예정 정가 (정가 전환 완료 시 빈 문자열로 설정) */
export const PRO_REGULAR_PRICE = '$29';

/** Polar.sh 런타임 연동 설정 */
export interface PolarLicenseConfig {
	/** API 기본 URL (프로덕션 또는 샌드박스) */
	apiBaseUrl: string;
	/** Polar Organization UUID (공개 식별자) */
	organizationId: string;
	/** Lumina Pro 결제 페이지 URL */
	checkoutUrl: string;
	/** Polar 고객 포털(키·기기 관리) URL */
	portalUrl: string;
	/** 샌드박스 모드 여부 */
	isSandbox: boolean;
}

/**
 * 프로덕션 Polar.sh 연동 설정 (공개 organizationId 및 결제·포털 URL).
 */
export const POLAR_PROD_CONFIG: PolarLicenseConfig = {
	apiBaseUrl: 'https://api.polar.sh',
	organizationId: 'cf7789c7-8bde-4d24-8f44-206fe808f8a3',
	checkoutUrl: 'https://buy.polar.sh/polar_cl_sItwiVKWVsHP1zSy5TCMLFbrf6XN7tY7IpogO15xW2n',
	portalUrl: 'https://polar.sh/lumina-apps/portal',
	isSandbox: false,
};

/**
 * 현재 빌드 환경(프로덕션 또는 개발 샌드박스)에 맞는 Polar 설정을 반환합니다.
 */
export function getPolarConfig(): PolarLicenseConfig {
	if (typeof __LUMINA_POLAR_SANDBOX__ !== 'undefined' && __LUMINA_POLAR_SANDBOX__) {
		const sandboxOrgId =
			typeof __LUMINA_POLAR_SANDBOX_ORG_ID__ !== 'undefined'
				? __LUMINA_POLAR_SANDBOX_ORG_ID__
				: '';
		const sandboxCheckout =
			typeof __LUMINA_POLAR_SANDBOX_CHECKOUT_URL__ !== 'undefined' &&
			__LUMINA_POLAR_SANDBOX_CHECKOUT_URL__
				? __LUMINA_POLAR_SANDBOX_CHECKOUT_URL__
				: 'https://sandbox.polar.sh';
		const sandboxPortal =
			typeof __LUMINA_POLAR_SANDBOX_PORTAL_URL__ !== 'undefined' &&
			__LUMINA_POLAR_SANDBOX_PORTAL_URL__
				? __LUMINA_POLAR_SANDBOX_PORTAL_URL__
				: 'https://sandbox.polar.sh';

		return {
			apiBaseUrl: 'https://sandbox-api.polar.sh',
			organizationId: sandboxOrgId,
			checkoutUrl: sandboxCheckout,
			portalUrl: sandboxPortal,
			isSandbox: true,
		};
	}

	return POLAR_PROD_CONFIG;
}
