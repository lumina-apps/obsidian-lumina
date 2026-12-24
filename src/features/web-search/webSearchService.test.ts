import { describe, it, expect, vi, beforeEach } from 'vitest';
import { createWebSearchProvider, testWebSearchConnection } from './webSearchService';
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

	describe('testWebSearchConnection', () => {
		it('미설정(빈 API 키 또는 잘못된 SearXNG URL)이면 search를 호출하지 않고 not_configured를 반환한다', async () => {
			const tavilyResult = await testWebSearchConnection({ type: 'tavily', apiKey: '   ' });
			const searxngResult = await testWebSearchConnection({ type: 'searxng', baseUrl: 'ftp://localhost:8080' });

			expect(tavilyResult).toMatchObject({ ok: false, durationMs: 0, errorCode: 'not_configured' });
			expect(searxngResult).toMatchObject({ ok: false, durationMs: 0, errorCode: 'not_configured' });
			expect(createTavilyProvider).not.toHaveBeenCalled();
			expect(createSearxngProvider).not.toHaveBeenCalled();
		});

		it('정상 응답 시 ok=true, resultCount, durationMs 및 signal 전달을 검증한다', async () => {
			const searchMock = vi.fn().mockResolvedValue([
				{ title: 'Obsidian', url: 'https://obsidian.md', content: 'Notes' },
			]);
			vi.mocked(createSearxngProvider).mockReturnValueOnce({ search: searchMock });

			const result = await testWebSearchConnection({ type: 'searxng', baseUrl: 'http://localhost:8080' });

			expect(result.ok).toBe(true);
			expect(result.resultCount).toBe(1);
			expect(result.durationMs).toBeGreaterThanOrEqual(0);
			expect(searchMock).toHaveBeenCalledTimes(1);
			expect(searchMock).toHaveBeenCalledWith(
				'obsidian',
				1,
				expect.objectContaining({ signal: expect.any(AbortSignal) }),
			);
		});

		it('프로바이더 에러 발생 시 ok=false와 에러 메시지를 반환한다', async () => {
			vi.mocked(createSearxngProvider).mockReturnValueOnce({
				search: vi.fn().mockRejectedValue(new Error('SearXNG search failed: status 403')),
			});

			const result = await testWebSearchConnection({ type: 'searxng', baseUrl: 'http://localhost:8080' });

			expect(result.ok).toBe(false);
			expect(result.errorCode).toBeUndefined();
			expect(result.error).toContain('403');
		});

		it('타임아웃 초과 시 AbortSignal을 중단하고 errorCode=timeout을 반환한다', async () => {
			let capturedSignal: AbortSignal | undefined;
			vi.mocked(createSearxngProvider).mockReturnValueOnce({
				search: vi.fn((_q: string, _max: number, opts?: { signal?: AbortSignal }) => {
					capturedSignal = opts?.signal;
					return new Promise<never>(() => {
						// 응답 없음 시뮬레이션
					});
				}),
			});

			const result = await testWebSearchConnection({ type: 'searxng', baseUrl: 'http://localhost:8080' }, 20);

			expect(result.ok).toBe(false);
			expect(result.errorCode).toBe('timeout');
			expect(capturedSignal?.aborted).toBe(true);
		});
	});
});
