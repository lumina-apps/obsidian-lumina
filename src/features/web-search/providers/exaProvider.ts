import { requestUrl } from 'obsidian';
import type { WebSearchProviderConfig } from '../../../shared/types/settings.types';
import type { IWebSearchProvider, SearchResult } from '../webSearchService';
import { formatSearchError } from './providerErrors';

/** 결과당 요청할 본문 최대 길이 (전문 수신으로 인한 응답/비용 낭비 방지) */
const EXA_MAX_CHARACTERS = 2000;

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
		search: async (query: string, maxResults: number): Promise<SearchResult[]> => {
			try {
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
						contents: {
							highlights: { maxCharacters: EXA_MAX_CHARACTERS },
						},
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
					.map((item: ExaResult) => {
						const highlightsText = Array.isArray(item.highlights)
							? item.highlights
									.filter((h): h is string => typeof h === 'string' && h.trim().length > 0)
									.join('\n')
							: '';
						return {
							title: item.title || '',
							url: item.url || '',
							content: highlightsText || item.text || item.summary || '',
						};
					})
					.slice(0, maxResults);
			} catch (error) {
				throw new Error(formatSearchError('Exa search', error, undefined, [apiKey]));
			}
		},
	};
}
