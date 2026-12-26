/**
 * rerank-fallback.ts
 * 네이티브 `/v1/rerank` 엔드포인트 미지원(HTTP 404/405/501) 프로바이더를
 * 최초 1회 감지 후 `baseUrl` 단위로 세션 메모리에 캐싱하는 경량 모듈.
 */

import { PROVIDER_BASE_URLS } from '../../shared/types/settings.types';
import type { LLMProviderConfig } from '../../shared/types/settings.types';

/** 네이티브 `/v1/rerank` 엔드포인트 자체가 미구현임을 나타내는 HTTP 상태 코드 */
export const NATIVE_RERANK_UNSUPPORTED_STATUSES: ReadonlySet<number> = new Set<number>([404, 405, 501]);

/** HTTP 상태 코드가 `/v1/rerank` 엔드포인트 미지원 응답(404/405/501)인지 판별합니다. */
export function isNativeRerankUnsupportedStatus(status: number | undefined): boolean {
	return status !== undefined && NATIVE_RERANK_UNSUPPORTED_STATUSES.has(status);
}

/**
 * 프로바이더 설정에서 정규화된 리랭크 엔드포인트 캐시 키를 추출합니다.
 * - `baseUrl` 미지정 고정 URL 프로바이더(xai, deepseek, groq, openrouter 등)는 `PROVIDER_BASE_URLS`를 사용합니다.
 * - 후행 슬래시 및 `/v1` 접미사, 프로토콜/호스트 대소문자 차이를 정규화합니다.
 * - URL을 특정할 수 없는 경우 `undefined`를 반환합니다.
 */
export function resolveRerankEndpointKey(
	providerConfig: Pick<LLMProviderConfig, 'type' | 'baseUrl'>,
): string | undefined {
	const rawUrl = providerConfig.baseUrl?.trim() || PROVIDER_BASE_URLS[providerConfig.type]?.trim() || '';
	if (!rawUrl) return undefined;

	const stripped = rawUrl.replace(/\/+$/, '').replace(/\/v1$/i, '').replace(/\/+$/, '');
	if (!stripped) return undefined;

	try {
		const parsed = new URL(stripped);
		const normalizedPath = parsed.pathname.replace(/\/+$/, '');
		return `${parsed.protocol}//${parsed.host}${normalizedPath}`;
	} catch {
		return stripped;
	}
}

/** 세션 동안 네이티브 `/v1/rerank` 미지원 엔드포인트(`baseUrl`)를 보관하는 메모리 캐시 */
export class NativeRerankFallbackCache {
	private readonly unsupportedEndpoints = new Set<string>();

	/** 해당 프로바이더 엔드포인트가 현재 세션에서 네이티브 rerank 미지원으로 기록됐는지 확인합니다. */
	isUnsupported(providerConfig: Pick<LLMProviderConfig, 'type' | 'baseUrl'>): boolean {
		const key = resolveRerankEndpointKey(providerConfig);
		return key !== undefined && this.unsupportedEndpoints.has(key);
	}

	/** 해당 프로바이더 엔드포인트를 현재 세션의 네이티브 rerank 미지원 목록에 기록합니다. */
	markUnsupported(providerConfig: Pick<LLMProviderConfig, 'type' | 'baseUrl'>): string | undefined {
		const key = resolveRerankEndpointKey(providerConfig);
		if (key) {
			this.unsupportedEndpoints.add(key);
		}
		return key;
	}

	/** 설정 변경·연결 테스트·플러그인 언로드·테스트 격리 시 세션 캐시를 초기화합니다. */
	clear(): void {
		this.unsupportedEndpoints.clear();
	}
}

/** 네이티브 `/v1/rerank` 미지원 엔드포인트 세션 캐시 싱글턴 */
export const nativeRerankFallbackCache = new NativeRerankFallbackCache();
