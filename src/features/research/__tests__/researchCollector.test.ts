import { describe, it, expect, vi, beforeEach } from 'vitest';
import { TFile, type App } from 'obsidian';
import { fetchAndExtractWebPage } from '../../../core/web/webPageExtractor';
import type { VaultIndexer } from '../../rag/indexer';
import { searchVault } from '../../rag/search';
import { EvidenceStore } from '../engine/evidenceStore';
import {
	collectEvidenceForQuestions,
	resolveAllowedPathsForFolder,
} from '../engine/researchCollector';
import type { WebSearchSettings } from '../../../core/settings/settings.types';

vi.mock('../../../core/web/webPageExtractor', () => ({
	WebFetchAbortError: class WebFetchAbortError extends Error {},
	fetchAndExtractWebPage: vi.fn().mockResolvedValue({
		ok: true,
		needsManualInput: false,
		markdownText: 'X'.repeat(250),
		metadata: { title: 'Extracted Title' },
	}),
}));

vi.mock('../../rag/search', () => ({
	searchVault: vi.fn(),
}));

describe('researchCollector', () => {
	beforeEach(() => {
		vi.mocked(fetchAndExtractWebPage).mockClear();
		vi.mocked(searchVault).mockReset();
	});

	it('uses provider rawContent when available and skips network extraction', async () => {
		const store = new EvidenceStore();
		const wsSettings: WebSearchSettings = {
			enabled: true,
			activeProviderId: 'tavily',
			providers: [{ type: 'tavily', apiKey: 'tvly-test' }],
			maxResults: 5,
			maxContentLength: 2000,
		};
		const searchMock = vi.fn().mockResolvedValue([
			{
				title: 'Direct Full',
				url: 'https://a.example.com/1',
				content: 'short snippet',
				rawContent: 'F'.repeat(300),
			},
		]);

		const res = await collectEvidenceForQuestions({
			app: { vault: { getAbstractFileByPath: () => null, getFiles: () => [] } } as unknown as App,
			indexer: null,
			webSearchSettings: wsSettings,
			scope: 'web',
			questions: [{ id: 'q1', question: 'Q', vaultQuery: 'v', webQuery: 'w', enabled: true }],
			evidenceStore: store,
			maxVaultSources: 5,
			maxWebSources: 5,
			enableWebFullExtract: true,
			webProviderFactory: () => ({ search: searchMock }),
		});

		expect(res.webAdded).toBe(1);
		expect(searchMock).toHaveBeenCalledWith('w', expect.any(Number), expect.objectContaining({ includeRawContent: true }));
		expect(store.toArray()[0].extractStatus).toBe('full');
	});

	it('falls back to webPageExtractor when provider returns snippet only in Pro mode', async () => {
		const store = new EvidenceStore();
		const wsSettings: WebSearchSettings = {
			enabled: true,
			activeProviderId: 'tavily',
			providers: [{ type: 'tavily', apiKey: 'tvly-test' }],
			maxResults: 5,
			maxContentLength: 2000,
		};
		const res = await collectEvidenceForQuestions({
			app: { vault: { getAbstractFileByPath: () => new TFile(), getFiles: () => [] } } as unknown as App,
			indexer: null,
			webSearchSettings: wsSettings,
			scope: 'web',
			questions: [{ id: 'q1', question: 'Q', vaultQuery: 'v', webQuery: 'w', enabled: true }],
			evidenceStore: store,
			maxVaultSources: 5,
			maxWebSources: 5,
			enableWebFullExtract: true,
			webProviderFactory: () => ({
				search: vi.fn().mockResolvedValue([
					{ title: 'Snippet Only', url: 'https://b.example.com/1', content: 'short snippet' },
				]),
			}),
		});

		expect(res.webAdded).toBe(1);
		expect(store.toArray()[0].extractStatus).toBe('full');
		expect(store.toArray()[0].content.length).toBeGreaterThanOrEqual(250);
	});

	it('resolveAllowedPathsForFolder와 볼트 검색 수집을 수행한다', async () => {
		const noteA = new TFile();
		noteA.path = 'Research/NoteA.md';
		noteA.basename = 'NoteA';
		noteA.stat = { mtime: 123456, ctime: 0, size: 10 };
		const noteB = new TFile();
		noteB.path = 'Other/NoteB.md';
		noteB.basename = 'NoteB';

		const app = {
			vault: {
				getFiles: () => [noteA, noteB],
				getAbstractFileByPath: (p: string) => (p === noteA.path ? noteA : null),
			},
		} as unknown as App;

		expect(resolveAllowedPathsForFolder(app, 'Research')).toEqual(['Research/NoteA.md']);
		expect(resolveAllowedPathsForFolder(app, '  ')).toEqual([]);

		vi.mocked(searchVault).mockResolvedValueOnce([
			{
				chunk: { path: 'Research/NoteA.md', text: 'Vault evidence text' },
				rawVectorScore: 0.88,
				score: 0.88,
			},
		] as never);
		const indexer = {
			oramaDb: {},
			indexedParentChunks: [{ path: 'Research/NoteA.md', text: 'Vault evidence text' }],
			embed: vi.fn().mockResolvedValue([]),
			getCorpusTokenDf: vi.fn(() => undefined),
		} as unknown as VaultIndexer;

		const store = new EvidenceStore();
		const res = await collectEvidenceForQuestions({
			app,
			indexer,
			scope: 'vault',
			questions: [{ id: 'q1', question: 'Q', vaultQuery: 'v', webQuery: 'w', enabled: true }],
			evidenceStore: store,
			maxVaultSources: 5,
			maxWebSources: 0,
			enableWebFullExtract: false,
			allowedPaths: ['Research/NoteA.md'],
		});

		expect(res.vaultAdded).toBe(1);
		expect(store.toArray()[0]).toMatchObject({
			sourceType: 'vault',
			title: 'NoteA',
			score: 0.88,
			mtime: 123456,
		});
	});

	it('Free 스니펫 전용, blocked-fallback 마킹, 웹 미설정 사유, shouldStop 조기 중단을 처리한다', async () => {
		const wsSettings: WebSearchSettings = {
			enabled: true,
			activeProviderId: 'tavily',
			providers: [{ type: 'tavily', apiKey: 'tvly-test' }],
			maxResults: 5,
			maxContentLength: 2000,
		};

		// 1. Free 모드: fetchAndExtractWebPage 미호출 + snippet 유지
		const freeStore = new EvidenceStore();
		await collectEvidenceForQuestions({
			app: { vault: { getAbstractFileByPath: () => null, getFiles: () => [] } } as unknown as App,
			indexer: null,
			webSearchSettings: wsSettings,
			scope: 'web',
			questions: [{ id: 'q1', question: 'Q', vaultQuery: 'v', webQuery: 'w', enabled: true }],
			evidenceStore: freeStore,
			maxVaultSources: 5,
			maxWebSources: 5,
			enableWebFullExtract: false,
			webProviderFactory: () => ({
				search: vi.fn().mockResolvedValue([
					{ title: 'Free', url: 'https://free.example.com/1', content: 'snip' },
				]),
			}),
		});
		expect(fetchAndExtractWebPage).not.toHaveBeenCalled();
		expect(freeStore.toArray()[0].extractStatus).toBe('snippet');

		// 2. Pro 모드에서 차단/페이월 응답 시 blocked-fallback 마킹
		vi.mocked(fetchAndExtractWebPage).mockResolvedValueOnce({
			ok: false,
			needsManualInput: true,
			markdownText: '',
			metadata: { title: 'Paywall', fallbackReason: 'blocked-or-paywall' },
		});
		const blockedStore = new EvidenceStore();
		await collectEvidenceForQuestions({
			app: { vault: { getAbstractFileByPath: () => null, getFiles: () => [] } } as unknown as App,
			indexer: null,
			webSearchSettings: wsSettings,
			scope: 'web',
			questions: [{ id: 'q1', question: 'Q', vaultQuery: 'v', webQuery: 'w', enabled: true }],
			evidenceStore: blockedStore,
			maxVaultSources: 5,
			maxWebSources: 5,
			enableWebFullExtract: true,
			webProviderFactory: () => ({
				search: vi.fn().mockResolvedValue([
					{ title: 'Blocked', url: 'https://paywall.example.com/1', content: 'short' },
				]),
			}),
		});
		expect(blockedStore.toArray()[0].extractStatus).toBe('blocked-fallback');

		// 3. 웹 검색 미설정 시 webSkippedReason 반환
		const unconfRes = await collectEvidenceForQuestions({
			app: { vault: { getAbstractFileByPath: () => null, getFiles: () => [] } } as unknown as App,
			indexer: null,
			webSearchSettings: { ...wsSettings, enabled: false },
			scope: 'web',
			questions: [{ id: 'q1', question: 'Q', vaultQuery: 'v', webQuery: 'w', enabled: true }],
			evidenceStore: new EvidenceStore(),
			maxVaultSources: 5,
			maxWebSources: 5,
			enableWebFullExtract: false,
		});
		expect(unconfRes.webSkippedReason).toBe('web-not-configured');

		// 4. shouldStop() 즉시 true 시 조기 중단
		const stoppedRes = await collectEvidenceForQuestions({
			app: { vault: { getAbstractFileByPath: () => null, getFiles: () => [] } } as unknown as App,
			indexer: null,
			webSearchSettings: wsSettings,
			scope: 'web',
			questions: [{ id: 'q1', question: 'Q', vaultQuery: 'v', webQuery: 'w', enabled: true }],
			evidenceStore: new EvidenceStore(),
			maxVaultSources: 5,
			maxWebSources: 5,
			enableWebFullExtract: false,
			shouldStop: () => true,
		});
		expect(stoppedRes.stoppedEarly).toBe(true);
		expect(stoppedRes.webAdded).toBe(0);
	});
});
