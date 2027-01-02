import { requestUrl } from 'obsidian';
import type { WebSearchProviderConfig } from '../../../shared/types/settings.types';
import type { IWebSearchProvider, SearchResult, WebSearchCallOptions } from '../webSearchService';
import { formatSearchError } from './providerErrors';
import { isValidHttpUrl } from '../../../shared/utils/webSearchConfig';

/** Tavily 기본 API 엔드포인트 */
const DEFAULT_TAVILY_BASE_URL = 'https://api.tavily.com';

/** Tavily 전문 응답 최대 허용 문자 수 */
const TAVILY_MAX_RAW_CONTENT_CHARS = 40_000;

interface TavilyResult {
	title?: string;
	url?: string;
	content?: string;
	raw_content?: string | null;
}

interface TavilySearchResponse {
	results?: TavilyResult[];
}

export function createTavilyProvider(config: WebSearchProviderConfig): IWebSearchProvider {
	const apiKey = config.apiKey?.trim();
	if (!apiKey) {
		throw new Error('Tavily API key is missing.');
	}
	const rawBaseUrl = config.baseUrl?.trim();
	let baseUrl = DEFAULT_TAVILY_BASE_URL;
	if (rawBaseUrl) {
		if (!isValidHttpUrl(rawBaseUrl)) {
			throw new Error('Tavily base URL must use http:// or https://.');
		}
		baseUrl = rawBaseUrl.replace(/\/+$/, '');
	}

	return {
		async search(
			query: string,
			maxResults: number,
			options?: WebSearchCallOptions,
		): Promise<SearchResult[]> {
			const includeRawContent = options?.includeRawContent === true;
			try {
				if (options?.signal?.aborted) {
					throw new Error('Search aborted');
				}
				const response = await requestUrl({
					url: `${baseUrl}/search`,
					method: 'POST',
					headers: {
						'Content-Type': 'application/json',
						// API 키를 Authorization 헤더로 전송 (body 노출 방지)
						'Authorization': `Bearer ${apiKey}`,
					},
					body: JSON.stringify({
						query: query,
						search_depth: 'basic',
						include_answer: false,
						include_images: false,
						include_raw_content: includeRawContent,
						max_results: maxResults,
					}),
				});

				const data = response.json as unknown as TavilySearchResponse;
				if (!data || !data.results || !Array.isArray(data.results)) {
					throw new Error('Invalid response from Tavily API');
				}

				return data.results
					.map((r: TavilyResult): SearchResult => {
						const item: SearchResult = {
							title: r.title || '',
							url: r.url || '',
							content: r.content || '',
						};
						if (includeRawContent && typeof r.raw_content === 'string' && r.raw_content.trim().length > 0) {
							item.rawContent = r.raw_content.slice(0, TAVILY_MAX_RAW_CONTENT_CHARS);
						}
						return item;
					})
					.slice(0, maxResults);
			} catch (error) {
				throw new Error(formatSearchError('Tavily search', error, undefined, [apiKey]));
			}
		}
	};
}
