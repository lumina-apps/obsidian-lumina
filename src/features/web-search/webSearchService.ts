import type { WebSearchConnectionTestResult, WebSearchProviderConfig } from '../../shared/types/settings.types';
import { normalizeError } from '../../shared/utils/errorUtils';
import { isWebSearchProviderConfigured } from '../../shared/utils/webSearchConfig';
import { createTavilyProvider } from './providers/tavilyProvider';
import { createBraveProvider } from './providers/braveProvider';
import { createPerplexityProvider } from './providers/perplexityProvider';
import { createSearxngProvider } from './providers/searxngProvider';
import { createExaProvider } from './providers/exaProvider';
import { createSerperProvider } from './providers/serperProvider';
import { createGoogleSearchProvider } from './providers/googleSearchProvider';
import { createSerpapiProvider } from './providers/serpapiProvider';

export interface SearchResult {
	title: string;
	url: string;
	content: string;
	/** 프로바이더가 본문 전문을 반환할 때 채워지는 선택적 필드 */
	rawContent?: string;
}

/** 웹 검색 호출 시 전달할 수 있는 선택적 확장 옵션 */
export interface WebSearchCallOptions {
	/** 지원 프로바이더(Tavily/Exa 등)에서 페이지 본문 전문을 함께 요청할지 여부 */
	includeRawContent?: boolean;
	/** 요청 중단 신호 (지원 시 취소 판정에 사용) */
	signal?: AbortSignal;
}

export interface IWebSearchProvider {
	search(query: string, maxResults: number, options?: WebSearchCallOptions): Promise<SearchResult[]>;
}

export function createWebSearchProvider(config: WebSearchProviderConfig): IWebSearchProvider {
	switch (config.type) {
		case 'tavily':
			return createTavilyProvider(config);
		case 'brave':
			return createBraveProvider(config);
		case 'perplexity':
			return createPerplexityProvider(config);
		case 'searxng':
			return createSearxngProvider(config);
		case 'exa':
			return createExaProvider(config);
		case 'serper':
			return createSerperProvider(config);
		case 'google':
			return createGoogleSearchProvider(config);
		case 'serpapi':
			return createSerpapiProvider(config);
		default:
			throw new Error(`Unsupported search provider: ${config.type}`);
	}
}

/** 웹 검색 연결 테스트 기본 타임아웃(ms) */
export const WEB_SEARCH_TEST_TIMEOUT_MS = 10_000;

class WebSearchTestTimeoutError extends Error {
	constructor(timeoutMs: number) {
		super(`Timed out after ${Math.round(timeoutMs / 1000)}s`);
		this.name = 'WebSearchTestTimeoutError';
	}
}

/**
 * 설정된 웹 검색 프로바이더에 단발성 테스트 쿼리를 보내 연결 상태를 점검합니다.
 * 타임아웃 시 AbortSignal을 중단하고 후속 rejection을 무시하여 unhandled rejection을 방지합니다.
 */
export async function testWebSearchConnection(
	config: WebSearchProviderConfig,
	timeoutMs: number = WEB_SEARCH_TEST_TIMEOUT_MS,
): Promise<WebSearchConnectionTestResult> {
	if (!isWebSearchProviderConfigured(config)) {
		return {
			ok: false,
			durationMs: 0,
			errorCode: 'not_configured',
			error: 'Search provider is not configured.',
		};
	}

	const start = Date.now();
	const controller = new AbortController();
	let timeoutId: number | null = null;

	try {
		const provider = createWebSearchProvider(config);
		const searchPromise = provider.search('obsidian', 1, { signal: controller.signal });
		void searchPromise.catch(() => {
			// 타임아웃 경합 이후 뒤늦게 발생하는 rejection으로 인한 unhandled rejection 방지
		});

		const timeoutPromise = new Promise<never>((_, reject) => {
			timeoutId = window.setTimeout(() => {
				controller.abort();
				reject(new WebSearchTestTimeoutError(timeoutMs));
			}, timeoutMs);
		});

		const results = await Promise.race([searchPromise, timeoutPromise]);
		return {
			ok: true,
			resultCount: results.length,
			durationMs: Date.now() - start,
		};
	} catch (err) {
		const durationMs = Date.now() - start;
		if (err instanceof WebSearchTestTimeoutError) {
			return {
				ok: false,
				durationMs,
				errorCode: 'timeout',
				error: err.message,
			};
		}
		return {
			ok: false,
			durationMs,
			error: normalizeError(err).message,
		};
	} finally {
		if (timeoutId !== null) {
			window.clearTimeout(timeoutId);
		}
	}
}
