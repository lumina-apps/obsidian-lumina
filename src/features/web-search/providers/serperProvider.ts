import { requestUrl } from 'obsidian';
import type { WebSearchProviderConfig } from '../../../shared/types/settings.types';
import type { IWebSearchProvider, SearchResult } from '../webSearchService';
import { formatSearchError } from './providerErrors';

interface SerperOrganicResult {
	title?: string;
	link?: string;
	snippet?: string;
}

interface SerperSearchResponse {
	organic?: SerperOrganicResult[];
}

/** Serper (`POST https://google.serper.dev/search`) 검색 프로바이더를 생성합니다. */
export function createSerperProvider(config: WebSearchProviderConfig): IWebSearchProvider {
	const apiKey = config.apiKey?.trim();
	if (!apiKey) {
		throw new Error('Serper API key is missing.');
	}

	return {
		async search(query: string, maxResults: number): Promise<SearchResult[]> {
			try {
				const response = await requestUrl({
					url: 'https://google.serper.dev/search',
					method: 'POST',
					headers: {
						'Content-Type': 'application/json',
						'X-API-KEY': apiKey,
					},
					body: JSON.stringify({
						q: query,
						num: Math.min(Math.max(maxResults, 1), 20),
					}),
				});

				const json = response.json as unknown as SerperSearchResponse;
				if (!json || typeof json !== 'object') {
					throw new Error('Invalid response from Serper API');
				}
				if (!Array.isArray(json.organic)) {
					return [];
				}

				return json.organic
					.map((item: SerperOrganicResult) => ({
						title: item.title || '',
						url: item.link || '',
						content: item.snippet || '',
					}))
					.slice(0, maxResults);
			} catch (error) {
				throw new Error(formatSearchError('Serper search', error, undefined, [apiKey]));
			}
		},
	};
}
