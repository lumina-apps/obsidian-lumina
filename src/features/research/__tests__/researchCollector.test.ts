import { describe, it, expect, vi } from 'vitest';
import { TFile, type App } from 'obsidian';
import { EvidenceStore } from '../engine/evidenceStore';
import { collectEvidenceForQuestions } from '../engine/researchCollector';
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

describe('researchCollector', () => {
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
});
