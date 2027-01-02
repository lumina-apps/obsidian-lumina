import { describe, it, expect, vi, beforeEach } from 'vitest';
import { requestUrl } from 'obsidian';
import { createTavilyProvider } from './tavilyProvider';
import { createBraveProvider } from './braveProvider';
import { createPerplexityProvider } from './perplexityProvider';
import { createSearxngProvider } from './searxngProvider';
import { createExaProvider } from './exaProvider';
import { createSerperProvider } from './serperProvider';
import { createGoogleSearchProvider } from './googleSearchProvider';
import { createSerpapiProvider } from './serpapiProvider';
import { extractHttpStatus, formatSearchError, redactSensitiveInfo } from './providerErrors';

const mockRequestUrl = vi.mocked(requestUrl);

function respond(json: unknown): void {
	mockRequestUrl.mockResolvedValueOnce({
		status: 200,
		headers: {},
		arrayBuffer: new ArrayBuffer(0),
		text: '',
		json,
	});
}

function lastCall(): { url: string; body?: string; headers?: Record<string, string>; method?: string } {
	return mockRequestUrl.mock.calls[mockRequestUrl.mock.calls.length - 1][0] as {
		url: string;
		body?: string;
		headers?: Record<string, string>;
		method?: string;
	};
}

describe('web search providers', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		mockRequestUrl.mockReset();
	});

	describe('tavily', () => {
		it('parses results and sends trimmed Bearer auth with max_results', async () => {
			respond({ results: [{ title: 'A', url: 'https://a.com', content: 'ca' }] });
			const results = await createTavilyProvider({ type: 'tavily', apiKey: '  k  ' }).search('q', 3);
			expect(results).toEqual([{ title: 'A', url: 'https://a.com', content: 'ca' }]);
			expect(lastCall().headers?.Authorization).toBe('Bearer k');
			expect(lastCall().body).toContain('"max_results":3');
		});

		it('throws when API key is blank', () => {
			expect(() => createTavilyProvider({ type: 'tavily', apiKey: '  ' })).toThrow('Tavily API key is missing.');
		});

		it('slices results to maxResults', async () => {
			respond({
				results: [
					{ title: 'A', url: 'https://a.com', content: 'ca' },
					{ title: 'B', url: 'https://b.com', content: 'cb' },
				],
			});
			const results = await createTavilyProvider({ type: 'tavily', apiKey: 'k' }).search('q', 1);
			expect(results).toEqual([{ title: 'A', url: 'https://a.com', content: 'ca' }]);
		});

		it('throws on invalid response shape', async () => {
			respond({});
			await expect(createTavilyProvider({ type: 'tavily', apiKey: 'k' }).search('q', 3)).rejects.toThrow(
				'Tavily search failed: Invalid response from Tavily API',
			);
		});

		it('requests and maps raw_content only when includeRawContent is true', async () => {
			respond({
				results: [{ title: 'A', url: 'https://a.com', content: 'snip', raw_content: 'Full body text' }],
			});
			const results = await createTavilyProvider({ type: 'tavily', apiKey: 'k' }).search('q', 2, {
				includeRawContent: true,
			});
			expect(lastCall().body).toContain('"include_raw_content":true');
			expect(results[0].rawContent).toBe('Full body text');
		});
	});

	describe('brave', () => {
		it('queries llm/context endpoint, joins snippets, passes token limits and slices to maxResults', async () => {
			respond({
				grounding: {
					generic: [
						{ title: 'A', url: 'https://a.com', snippets: ['chunk 1', 'chunk 2'] },
						{ title: 'B', url: 'https://b.com', snippets: ['chunk B'] },
					],
				},
			});
			const results = await createBraveProvider({ type: 'brave', apiKey: '  k  ' }).search('q', 1);
			expect(results).toEqual([{ title: 'A', url: 'https://a.com', content: 'chunk 1\nchunk 2' }]);
			const calledUrl = new URL(lastCall().url);
			expect(calledUrl.pathname).toBe('/res/v1/llm/context');
			expect(calledUrl.searchParams.get('count')).toBe('1');
			expect(calledUrl.searchParams.get('maximum_number_of_urls')).toBe('1');
			expect(calledUrl.searchParams.get('maximum_number_of_tokens')).toBe('8192');
			expect(lastCall().headers?.['X-Subscription-Token']).toBe('k');

			// count / maximum_number_of_urls 상한 50 클램프 확인
			respond({ grounding: { generic: [] } });
			await createBraveProvider({ type: 'brave', apiKey: 'k' }).search('q', 100);
			const clampedUrl = new URL(lastCall().url);
			expect(clampedUrl.searchParams.get('count')).toBe('50');
			expect(clampedUrl.searchParams.get('maximum_number_of_urls')).toBe('50');
		});

		it('returns [] when grounding key is missing', async () => {
			respond({ query: { original: 'q' } });
			await expect(createBraveProvider({ type: 'brave', apiKey: 'k' }).search('q', 3)).resolves.toEqual([]);
		});

		it('returns [] when grounding exists but generic is missing', async () => {
			respond({ grounding: { map: [] } });
			await expect(createBraveProvider({ type: 'brave', apiKey: 'k' }).search('q', 3)).resolves.toEqual([]);
		});

		it('throws on a non-object response', async () => {
			respond(null);
			await expect(createBraveProvider({ type: 'brave', apiKey: 'k' }).search('q', 3)).rejects.toThrow(
				'Brave search failed: Invalid response from Brave API',
			);
		});
	});

	describe('perplexity', () => {
		it('parses results, sends Bearer auth and max_results, slices to maxResults', async () => {
			respond({
				results: [
					{ title: 'A', url: 'https://a.com', snippet: 'sa' },
					{ title: 'B', url: 'https://b.com', snippet: 'sb' },
				],
			});
			const results = await createPerplexityProvider({ type: 'perplexity', apiKey: '  k  ' }).search('q', 1);
			expect(results).toEqual([{ title: 'A', url: 'https://a.com', content: 'sa' }]);
			expect(lastCall().url).toBe('https://api.perplexity.ai/search');
			expect(lastCall().headers?.Authorization).toBe('Bearer k');
			expect(JSON.parse(lastCall().body ?? '{}')).toEqual({ query: 'q', max_results: 1 });
		});

		it('returns [] when results are missing', async () => {
			respond({});
			await expect(createPerplexityProvider({ type: 'perplexity', apiKey: 'k' }).search('q', 3)).resolves.toEqual([]);
		});

		it('throws on a non-object response', async () => {
			respond(null);
			await expect(createPerplexityProvider({ type: 'perplexity', apiKey: 'k' }).search('q', 3)).rejects.toThrow(
				'Perplexity search failed: Invalid response from Perplexity API',
			);
		});

		it('throws synchronously when API key is blank', () => {
			expect(() => createPerplexityProvider({ type: 'perplexity', apiKey: '  ' })).toThrow(
				'Perplexity API key is missing.',
			);
		});
	});

	describe('searxng', () => {
		it('parses results, trims base URL, requests json format and respects maxResults', async () => {
			respond({
				results: [
					{ title: 'A', url: 'https://a.com', content: 'ca' },
					{ title: 'B', url: 'https://b.com', snippet: 'sb' },
				],
			});
			const results = await createSearxngProvider({ type: 'searxng', baseUrl: '  http://localhost:8080/  ' }).search('q', 2);
			expect(results).toHaveLength(2);
			expect(results[1].content).toBe('sb');
			expect(lastCall().url).toBe('http://localhost:8080/search?q=q&format=json');
		});

		it('adds a hint when the JSON format is disabled (403)', async () => {
			mockRequestUrl.mockRejectedValueOnce(new Error('Request failed, status 403'));
			await expect(
				createSearxngProvider({ type: 'searxng', baseUrl: 'http://localhost:8080' }).search('q', 2),
			).rejects.toThrow(/SearXNG search failed: Request failed, status 403 \(.*search\.formats.*\)/);
		});

		it('throws when base URL is missing', () => {
			expect(() => createSearxngProvider({ type: 'searxng', baseUrl: ' ' })).toThrow('SearXNG base URL is missing.');
		});

		it('throws when base URL scheme is not http or https', () => {
			expect(() => createSearxngProvider({ type: 'searxng', baseUrl: 'javascript:alert(1)' })).toThrow(
				'SearXNG base URL must use http:// or https://.',
			);
			expect(() => createSearxngProvider({ type: 'searxng', baseUrl: 'file:///etc/passwd' })).toThrow(
				'SearXNG base URL must use http:// or https://.',
			);
			expect(() => createSearxngProvider({ type: 'searxng', baseUrl: 'not-a-url' })).toThrow(
				'SearXNG base URL must use http:// or https://.',
			);
		});
	});

	describe('exa', () => {
		it('parses results (highlights, falling back to text/summary), trims key, slices to maxResults', async () => {
			respond({
				results: [
					{ title: 'A', url: 'https://a.com', highlights: ['ha 1', 'ha 2'] },
					{ title: 'B', url: 'https://b.com', summary: 'sb' },
					{ title: 'C', url: 'https://c.com', text: 'tc' },
				],
			});
			const results = await createExaProvider({ type: 'exa', apiKey: '  k  ' }).search('q', 2);
			expect(results.map((r) => r.content)).toEqual(['ha 1\nha 2', 'sb']);
			const body = JSON.parse(lastCall().body ?? '{}') as {
				type: string;
				numResults: number;
				contents: { highlights: { maxCharacters: number } };
			};
			expect(body.type).toBe('auto');
			expect(body.numResults).toBe(2);
			expect(body.contents.highlights.maxCharacters).toBe(2000);
			expect(lastCall().headers?.['x-api-key']).toBe('k');
		});

		it('throws on a non-object response', async () => {
			respond(null);
			await expect(createExaProvider({ type: 'exa', apiKey: 'k' }).search('q', 2)).rejects.toThrow(
				'Exa search failed: Invalid response from Exa API',
			);
		});

		it('throws synchronously when API key is blank', () => {
			expect(() => createExaProvider({ type: 'exa', apiKey: '   ' })).toThrow('Exa API key is not configured.');
		});
	});

	describe('serper', () => {
		it('parses organic results, sends X-API-KEY header and num, slices to maxResults', async () => {
			respond({
				organic: [
					{ title: 'A', link: 'https://a.com', snippet: 'sa' },
					{ title: 'B', link: 'https://b.com', snippet: 'sb' },
				],
			});
			const results = await createSerperProvider({ type: 'serper', apiKey: '  k  ' }).search('q', 1);
			expect(results).toEqual([{ title: 'A', url: 'https://a.com', content: 'sa' }]);
			expect(lastCall().url).toBe('https://google.serper.dev/search');
			expect(lastCall().headers?.['X-API-KEY']).toBe('k');
			expect(JSON.parse(lastCall().body ?? '{}')).toEqual({ q: 'q', num: 1 });
		});

		it('returns [] when organic is missing', async () => {
			respond({});
			await expect(createSerperProvider({ type: 'serper', apiKey: 'k' }).search('q', 3)).resolves.toEqual([]);
		});

		it('throws on a non-object response', async () => {
			respond(null);
			await expect(createSerperProvider({ type: 'serper', apiKey: 'k' }).search('q', 3)).rejects.toThrow(
				'Serper search failed: Invalid response from Serper API',
			);
		});

		it('throws synchronously when API key is blank', () => {
			expect(() => createSerperProvider({ type: 'serper', apiKey: '  ' })).toThrow('Serper API key is missing.');
		});
	});

	describe('google', () => {
		it('parses items, passes trimmed key/cx/num and slices to maxResults', async () => {
			respond({
				items: [
					{ title: 'A', link: 'https://a.com', snippet: 'sa' },
					{ title: 'B', link: 'https://b.com', snippet: 'sb' },
				],
			});
			const results = await createGoogleSearchProvider({
				type: 'google',
				apiKey: '  k  ',
				googleSearchEngineId: '  cx  ',
			}).search('q', 1);
			expect(results).toEqual([{ title: 'A', url: 'https://a.com', content: 'sa' }]);
			const url = new URL(lastCall().url);
			expect(url.searchParams.get('key')).toBe('k');
			expect(url.searchParams.get('cx')).toBe('cx');
			expect(url.searchParams.get('num')).toBe('1');
		});

		it('returns [] when items are missing', async () => {
			respond({});
			await expect(
				createGoogleSearchProvider({ type: 'google', apiKey: 'k', googleSearchEngineId: 'cx' }).search('q', 4),
			).resolves.toEqual([]);
		});

		it('throws on a non-object response', async () => {
			respond(null);
			await expect(
				createGoogleSearchProvider({ type: 'google', apiKey: 'k', googleSearchEngineId: 'cx' }).search('q', 4),
			).rejects.toThrow('Google Custom Search failed: Invalid response from Google Custom Search API');
		});

		it('requires non-blank key and CX synchronously', () => {
			expect(() =>
				createGoogleSearchProvider({ type: 'google', apiKey: 'k', googleSearchEngineId: '  ' }),
			).toThrow('Google Custom Search requires both an API Key and a Search Engine ID (CX).');
		});

		it('includes discontinuation hint on 403/410 and redacts query key/cx', async () => {
			mockRequestUrl.mockRejectedValueOnce(
				new Error('Request failed, status 410 at https://www.googleapis.com/customsearch/v1?key=secret12345&cx=cxsecret123&q=test'),
			);
			await expect(
				createGoogleSearchProvider({
					type: 'google',
					apiKey: 'secret12345',
					googleSearchEngineId: 'cxsecret123',
				}).search('test', 4),
			).rejects.toThrow(/key=\[REDACTED\]&cx=\[REDACTED\].*discontinued on 2027-01-01/);
		});
	});

	describe('serpapi', () => {
		it('parses organic_results, passes trimmed api_key/num and slices to maxResults', async () => {
			respond({
				organic_results: [
					{ title: 'A', link: 'https://a.com', snippet: 'sa' },
					{ title: 'B', link: 'https://b.com', snippet: 'sb' },
				],
			});
			const results = await createSerpapiProvider({ type: 'serpapi', apiKey: '  k  ' }).search('q', 1);
			expect(results).toEqual([{ title: 'A', url: 'https://a.com', content: 'sa' }]);
			const url = new URL(lastCall().url);
			expect(url.searchParams.get('api_key')).toBe('k');
			expect(url.searchParams.get('num')).toBe('1');
		});

		it('returns [] when organic_results are missing', async () => {
			respond({});
			await expect(createSerpapiProvider({ type: 'serpapi', apiKey: 'k' }).search('q', 6)).resolves.toEqual([]);
		});

		it('throws on a non-object response', async () => {
			respond(null);
			await expect(createSerpapiProvider({ type: 'serpapi', apiKey: 'k' }).search('q', 6)).rejects.toThrow(
				'SerpApi search failed: Invalid response from SerpApi',
			);
		});

		it('throws synchronously when API key is blank', () => {
			expect(() => createSerpapiProvider({ type: 'serpapi', apiKey: ' ' })).toThrow(
				'SerpApi key is not configured.',
			);
		});
	});

	describe('error hints', () => {
		it.each([
			['Tavily search', createTavilyProvider({ type: 'tavily', apiKey: 'k' })],
			['Brave search', createBraveProvider({ type: 'brave', apiKey: 'k' })],
			['Perplexity search', createPerplexityProvider({ type: 'perplexity', apiKey: 'k' })],
			['Exa search', createExaProvider({ type: 'exa', apiKey: 'k' })],
			['Serper search', createSerperProvider({ type: 'serper', apiKey: 'k' })],
			[
				'Google Custom Search',
				createGoogleSearchProvider({ type: 'google', apiKey: 'k', googleSearchEngineId: 'cx' }),
			],
			['SerpApi search', createSerpapiProvider({ type: 'serpapi', apiKey: 'k' })],
		])('%s: 401 and 429 produce actionable hints', async (label, provider) => {
			mockRequestUrl.mockRejectedValueOnce(new Error('Request failed, status 401'));
			await expect(provider.search('q', 2)).rejects.toThrow(
				new RegExp(`${label} failed: Request failed, status 401 \\(Authentication failed`),
			);
			mockRequestUrl.mockRejectedValueOnce(new Error('Request failed, status 429'));
			await expect(provider.search('q', 2)).rejects.toThrow(
				new RegExp(`${label} failed: Request failed, status 429 \\(Rate limit`),
			);
		});
	});
});

describe('providerErrors', () => {
	it('extractHttpStatus parses status codes', () => {
		expect(extractHttpStatus('Request failed, status 429')).toBe(429);
		expect(extractHttpStatus('Network error')).toBeUndefined();
	});

	it('formatSearchError leaves messages without a status untouched', () => {
		expect(formatSearchError('Tavily search', new Error('Network error'))).toBe('Tavily search failed: Network error');
		expect(formatSearchError('Tavily search', 'boom')).toBe('Tavily search failed: boom');
	});

	it('formatSearchError does not add hints for other statuses', () => {
		expect(formatSearchError('Brave search', new Error('Request failed, status 500'))).toBe(
			'Brave search failed: Request failed, status 500',
		);
	});

	it('formatSearchError prefers custom hints', () => {
		expect(formatSearchError('X', new Error('status 403'), { 403: 'custom' })).toBe(
			'X failed: status 403 (custom)',
		);
	});

	it('redactSensitiveInfo masks query params and long secrets without corrupting short words', () => {
		const raw = 'GET https://serpapi.com/search?engine=google&api_key=my_api_key_value&key=abc&cx=123&token=tok_xyz&q=Network';
		expect(redactSensitiveInfo(raw, ['k', 'cx', 'test', 'BearerLongSecret123'])).toBe(
			'GET https://serpapi.com/search?engine=google&api_key=[REDACTED]&key=[REDACTED]&cx=[REDACTED]&token=[REDACTED]&q=Network',
		);
		expect(redactSensitiveInfo('Header BearerLongSecret123 leaked', ['BearerLongSecret123'])).toBe(
			'Header [REDACTED] leaked',
		);
	});
});

describe('exa includeRawContent option', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		mockRequestUrl.mockReset();
	});

	it('requests full text and maps rawContent when includeRawContent is true', async () => {
		respond({
			results: [{ title: 'Exa', url: 'https://exa.ai/doc', highlights: ['hl'], text: 'Full Exa Text' }],
		});
		const results = await createExaProvider({ type: 'exa', apiKey: 'exa-k' }).search('q', 2, {
			includeRawContent: true,
		});
		expect(lastCall().body).toContain('"text"');
		expect(results[0].rawContent).toBe('Full Exa Text');
	});
});

describe('tavily & brave custom baseUrl override', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		mockRequestUrl.mockReset();
	});

	it('Tavily는 커스텀 baseUrl로 요청하고 잘못된 스킴을 거부한다', async () => {
		respond({
			results: [{ title: 'T', url: 'https://t.example', content: 'tc' }],
		});
		const results = await createTavilyProvider({
			type: 'tavily',
			apiKey: 'tav-k',
			baseUrl: ' http://127.0.0.1:4100/ ',
		}).search('q', 2);
		expect(results).toHaveLength(1);
		expect(lastCall().url).toBe('http://127.0.0.1:4100/search');
		expect(() => createTavilyProvider({ type: 'tavily', apiKey: 'tav-k', baseUrl: 'javascript:alert(1)' })).toThrow(
			'Tavily base URL must use http:// or https://.',
		);
	});

	it('Brave는 커스텀 baseUrl로 요청하고 잘못된 스킴을 거부한다', async () => {
		respond({
			grounding: {
				generic: [{ title: 'B', url: 'https://b.example', snippets: ['bc'] }],
			},
		});
		const results = await createBraveProvider({
			type: 'brave',
			apiKey: 'brv-k',
			baseUrl: ' http://127.0.0.1:4200/ ',
		}).search('q', 2);
		expect(results).toHaveLength(1);
		expect(lastCall().url).toContain('http://127.0.0.1:4200/res/v1/llm/context?q=q');
		expect(() => createBraveProvider({ type: 'brave', apiKey: 'brv-k', baseUrl: 'file:///etc/passwd' })).toThrow(
			'Brave base URL must use http:// or https://.',
		);
	});
});
