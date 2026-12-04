import { requestUrl } from 'obsidian';
import type { WebSearchProviderConfig } from '../../../shared/types/settings.types';
import type { IWebSearchProvider, SearchResult } from '../webSearchService';
import { formatSearchError } from './providerErrors';

interface PerplexityResultItem {
	title?: string;
	url?: string;
	snippet?: string;
}

interface PerplexitySearchResponse {
	results?: PerplexityResultItem[];
}

/** Perplexity Search API (`POST /search`) 검색 프로바이더를 생성합니다. */
export function createPerplexityProvider(config: WebSearchProviderConfig): IWebSearchProvider {
	const apiKey = config.apiKey?.trim();
	if (!apiKey) {
		throw new Error('Perplexity API key is missing.');
	}

	return {
		async search(query: string, maxResults: number): Promise<SearchResult[]> {
			try {
				const response = await requestUrl({
					url: 'https://api.perplexity.ai/search',
					method: 'POST',
					headers: {
						'Content-Type': 'application/json',
						Authorization: `Bearer ${apiKey}`,
					},
					body: JSON.stringify({
						query,
						max_results: Math.min(Math.max(maxResults, 1), 20),
					}),
				});

				const json = response.json as unknown as PerplexitySearchResponse;
				if (!json || typeof json !== 'object') {
					throw new Error('Invalid response from Perplexity API');
				}
				if (!Array.isArray(json.results)) {
					return [];
				}

				return json.results
					.map((item: PerplexityResultItem) => ({
						title: item.title || '',
						url: item.url || '',
						content: item.snippet || '',
					}))
					.slice(0, maxResults);
			} catch (error) {
				throw new Error(formatSearchError('Perplexity search', error, undefined, [apiKey]));
			}
		},
	};
}
