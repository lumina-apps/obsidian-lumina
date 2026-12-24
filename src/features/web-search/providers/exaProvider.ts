import { requestUrl } from 'obsidian';
import type { WebSearchProviderConfig } from '../../../shared/types/settings.types';
import type { IWebSearchProvider, SearchResult, WebSearchCallOptions } from '../webSearchService';
import { formatSearchError } from './providerErrors';

/** 결과당 요청할 본문 최대 길이 (전문 수신으로 인한 응답/비용 낭비 방지) */
const EXA_MAX_CHARACTERS = 2000;
/** 딥리서치 전문 추출 모드 시 페이지당 최대 문자 수 */
const EXA_FULL_TEXT_MAX_CHARACTERS = 12_000;

interface ExaResult {
	title?: string;
	url?: string;
	highlights?: string[];
	text?: string;
	summary?: string;
}

interface ExaSearchResponse {
	results?: ExaResult[];
}

export function createExaProvider(config: WebSearchProviderConfig): IWebSearchProvider {
	const apiKey = config.apiKey?.trim();
	if (!apiKey) {
		throw new Error('Exa API key is not configured.');
	}

	return {
		search: async (
			query: string,
			maxResults: number,
			options?: WebSearchCallOptions,
		): Promise<SearchResult[]> => {
			const includeRawContent = options?.includeRawContent === true;
			try {
				if (options?.signal?.aborted) {
					throw new Error('Search aborted');
				}
				const contentsPayload = includeRawContent
					? {
							text: { maxCharacters: EXA_FULL_TEXT_MAX_CHARACTERS },
							highlights: { maxCharacters: EXA_MAX_CHARACTERS },
						}
					: {
							highlights: { maxCharacters: EXA_MAX_CHARACTERS },
						};
				const response = await requestUrl({
					url: 'https://api.exa.ai/search',
					method: 'POST',
					headers: {
						'Content-Type': 'application/json',
						'x-api-key': apiKey,
					},
					body: JSON.stringify({
						query,
						type: 'auto',
						numResults: maxResults,
						contents: contentsPayload,
					}),
				});

				const json = response.json as unknown as ExaSearchResponse;
				if (!json || typeof json !== 'object') {
					throw new Error('Invalid response from Exa API');
				}
				if (!json.results || !Array.isArray(json.results)) {
					return [];
				}

				return json.results
					.map((item: ExaResult): SearchResult => {
						const highlightsText = Array.isArray(item.highlights)
							? item.highlights
									.filter((h): h is string => typeof h === 'string' && h.trim().length > 0)
									.join('\n')
							: '';
						const result: SearchResult = {
							title: item.title || '',
							url: item.url || '',
							content: highlightsText || item.text || item.summary || '',
						};
						if (includeRawContent && typeof item.text === 'string' && item.text.trim().length > 0) {
							result.rawContent = item.text.slice(0, EXA_FULL_TEXT_MAX_CHARACTERS);
						}
						return result;
					})
					.slice(0, maxResults);
			} catch (error) {
				throw new Error(formatSearchError('Exa search', error, undefined, [apiKey]));
			}
		},
	};
}
