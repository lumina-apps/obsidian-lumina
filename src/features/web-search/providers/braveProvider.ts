import { requestUrl } from 'obsidian';
import type { WebSearchProviderConfig } from '../../../shared/types/settings.types';
import type { IWebSearchProvider, SearchResult } from '../webSearchService';
import { formatSearchError } from './providerErrors';
import { isValidHttpUrl } from '../../../shared/utils/webSearchConfig';

/** Brave 기본 API 엔드포인트 */
const DEFAULT_BRAVE_BASE_URL = 'https://api.search.brave.com';

/** LLM Context 엔드포인트 요청당 최대 컨텍스트 토큰 상한 (공식 권장 기본값) */
const BRAVE_LLM_CONTEXT_MAX_TOKENS = 8192;

interface BraveLlmContextItem {
	title?: string;
	url?: string;
	snippets?: string[];
}

interface BraveLlmContextResponse {
	grounding?: {
		generic?: BraveLlmContextItem[];
	};
}

export function createBraveProvider(config: WebSearchProviderConfig): IWebSearchProvider {
	const apiKey = config.apiKey?.trim();
	if (!apiKey) {
		throw new Error('Brave API key is missing.');
	}
	const rawBaseUrl = config.baseUrl?.trim();
	let baseUrl = DEFAULT_BRAVE_BASE_URL;
	if (rawBaseUrl) {
		if (!isValidHttpUrl(rawBaseUrl)) {
			throw new Error('Brave base URL must use http:// or https://.');
		}
		baseUrl = rawBaseUrl.replace(/\/+$/, '');
	}

	return {
		async search(query: string, maxResults: number): Promise<SearchResult[]> {
			try {
				const clampedCount = Math.min(Math.max(maxResults, 1), 50).toString();
				const url = new URL(`${baseUrl}/res/v1/llm/context`);
				url.searchParams.append('q', query);
				url.searchParams.append('count', clampedCount);
				url.searchParams.append('maximum_number_of_urls', clampedCount);
				url.searchParams.append('maximum_number_of_tokens', BRAVE_LLM_CONTEXT_MAX_TOKENS.toString());

				const response = await requestUrl({
					url: url.toString(),
					method: 'GET',
					headers: {
						'Accept': 'application/json',
						'X-Subscription-Token': apiKey,
					},
				});

				const data = response.json as unknown as BraveLlmContextResponse;
				if (!data || typeof data !== 'object') {
					throw new Error('Invalid response from Brave API');
				}

				// 결과가 없으면 grounding 또는 generic 키가 생략될 수 있음
				const results = data.grounding?.generic;
				if (!Array.isArray(results)) return [];

				return results
					.map((r: BraveLlmContextItem) => ({
						title: r.title || '',
						url: r.url || '',
						content: Array.isArray(r.snippets)
							? r.snippets
									.filter((s): s is string => typeof s === 'string' && s.trim().length > 0)
									.join('\n')
							: '',
					}))
					.slice(0, maxResults);
			} catch (error) {
				throw new Error(formatSearchError('Brave search', error, undefined, [apiKey]));
			}
		}
	};
}
