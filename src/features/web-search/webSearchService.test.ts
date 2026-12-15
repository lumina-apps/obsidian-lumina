import { describe, it, expect, vi, beforeEach } from 'vitest';
import { createWebSearchProvider } from './webSearchService';
import { createTavilyProvider } from './providers/tavilyProvider';
import { createBraveProvider } from './providers/braveProvider';
import { createPerplexityProvider } from './providers/perplexityProvider';
import { createSearxngProvider } from './providers/searxngProvider';
import { createExaProvider } from './providers/exaProvider';
import { createSerperProvider } from './providers/serperProvider';
import { createGoogleSearchProvider } from './providers/googleSearchProvider';
import { createSerpapiProvider } from './providers/serpapiProvider';
import type { WebSearchProviderConfig } from '../../shared/types/settings.types';

vi.mock('./providers/tavilyProvider', () => ({ createTavilyProvider: vi.fn(() => ({ search: vi.fn() })) }));
vi.mock('./providers/braveProvider', () => ({ createBraveProvider: vi.fn(() => ({ search: vi.fn() })) }));
vi.mock('./providers/perplexityProvider', () => ({ createPerplexityProvider: vi.fn(() => ({ search: vi.fn() })) }));
vi.mock('./providers/searxngProvider', () => ({ createSearxngProvider: vi.fn(() => ({ search: vi.fn() })) }));
vi.mock('./providers/exaProvider', () => ({ createExaProvider: vi.fn(() => ({ search: vi.fn() })) }));
vi.mock('./providers/serperProvider', () => ({ createSerperProvider: vi.fn(() => ({ search: vi.fn() })) }));
vi.mock('./providers/googleSearchProvider', () => ({ createGoogleSearchProvider: vi.fn(() => ({ search: vi.fn() })) }));
vi.mock('./providers/serpapiProvider', () => ({ createSerpapiProvider: vi.fn(() => ({ search: vi.fn() })) }));

describe('webSearchService', () => {
	beforeEach(() => {
		vi.clearAllMocks();
	});

	const cases: Array<{
		type: WebSearchProviderConfig['type'];
		factory: ReturnType<typeof vi.fn>;
		config: WebSearchProviderConfig;
	}> = [
		{ type: 'tavily', factory: vi.mocked(createTavilyProvider), config: { type: 'tavily', apiKey: 'k' } },
		{ type: 'brave', factory: vi.mocked(createBraveProvider), config: { type: 'brave', apiKey: 'k' } },
		{ type: 'perplexity', factory: vi.mocked(createPerplexityProvider), config: { type: 'perplexity', apiKey: 'k' } },
		{ type: 'searxng', factory: vi.mocked(createSearxngProvider), config: { type: 'searxng', baseUrl: 'https://searx.example' } },
		{ type: 'exa', factory: vi.mocked(createExaProvider), config: { type: 'exa', apiKey: 'k' } },
		{ type: 'serper', factory: vi.mocked(createSerperProvider), config: { type: 'serper', apiKey: 'k' } },
		{ type: 'google', factory: vi.mocked(createGoogleSearchProvider), config: { type: 'google', apiKey: 'k', googleSearchEngineId: 'cx-id' } },
		{ type: 'serpapi', factory: vi.mocked(createSerpapiProvider), config: { type: 'serpapi', apiKey: 'k' } },
	];

	it.each(cases)('$type 설정 전달 시 대응 프로바이더 팩토리를 호출한다', ({ factory, config }) => {
		const provider = createWebSearchProvider(config);

		expect(factory).toHaveBeenCalledTimes(1);
		expect(factory).toHaveBeenCalledWith(config);
		expect(typeof provider.search).toBe('function');
	});

	it('지원하지 않는 프로바이더 타입이면 명시적 오류를 던진다', () => {
		const invalidConfig = {
			id: 'bad',
			type: 'unknown-engine',
			name: 'Unknown',
			enabled: true,
		} as unknown as WebSearchProviderConfig;

		expect(() => createWebSearchProvider(invalidConfig)).toThrow('Unsupported search provider: unknown-engine');
	});
});
