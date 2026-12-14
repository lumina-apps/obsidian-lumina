import { describe, it, expect, vi, beforeEach } from 'vitest';
import type LuminaPlugin from '../../../main';
import { DEFAULT_SETTINGS } from '../../../core/settings/defaultSettings';
import type { ExtractedSourcePayload } from '../../../shared/types/capture.types';
import * as captureLinkSuggester from '../linking/captureLinkSuggester';
import {
	enrichAndAssembleCaptureDraft,
	resolveLoadedCustomTemplate,
} from '../services/captureDraftAssembler';

function createMockPlugin(): LuminaPlugin {
	const settings = JSON.parse(JSON.stringify(DEFAULT_SETTINGS)) as LuminaPlugin['settings'];
	return {
		app: {
			vault: {
				configDir: '.obsidian',
				getMarkdownFiles: () => [],
				getAbstractFileByPath: () => null,
			},
			metadataCache: {
				getFileCache: () => null,
			},
		},
		settings,
	} as unknown as LuminaPlugin;
}

const SAMPLE_PAYLOADS: ExtractedSourcePayload[] = [
	{
		sourceId: 'src-1',
		type: 'web',
		title: 'Original Web Title',
		sourceRef: 'https://example.com/article',
		author: 'Jane Doe',
		text: 'Line 1\nLine 2',
	},
];

describe('captureDraftAssembler', () => {
	beforeEach(() => {
		vi.restoreAllMocks();
	});

	it('resolveLoadedCustomTemplate는 제어 키(lumina_folder/lumina_filename)와 슬롯 플래그를 추출한다', () => {
		const plugin = createMockPlugin();
		const rawTemplate = [
			'---',
			'type: custom-review',
			'lumina_folder: Notes/Archive',
			'lumina_filename: "{{year}} - {{title}}"',
			'---',
			'# {{title}}',
			'## Summary',
			'{{summary}}',
			'## Related',
			'{{links}}',
			'> {{content}}',
		].join('\n');

		const resolved = resolveLoadedCustomTemplate(
			plugin.app,
			rawTemplate,
			'Original Web Title',
			SAMPLE_PAYLOADS,
		);

		expect(resolved.templateFolderOverride).toBe('Notes/Archive');
		expect(resolved.templateFilenamePatternOverride).toBe('{{year}} - Original Web Title');
		expect(resolved.customTemplateFrontmatter).not.toBeNull();
		expect(resolved.customTemplateFrontmatter?.lumina_folder).toBeUndefined();
		expect(resolved.customTemplateFrontmatter?.lumina_filename).toBeUndefined();
		expect(resolved.customTemplateFrontmatter?.type).toBe('custom-review');
		expect(resolved.hasContentSlot).toBe(true);
		expect(resolved.hasLinksSlot).toBe(true);
		expect(resolved.rawContent).toBe('Line 1\nLine 2');
	});

	it('filterSuggestionPath는 허용되지 않은 시맨틱 추천 경로를 필터링한다', async () => {
		const plugin = createMockPlugin();
		vi.spyOn(captureLinkSuggester, 'applyDeterministicWikiLinks').mockReturnValue({
			newContent: '# Title\n\nBody\n\n## Related\n{{links}}',
			linksAdded: 0,
		});
		vi.spyOn(captureLinkSuggester, 'suggestSemanticRelatedNotesPro').mockResolvedValue([
			{
				path: 'Notes/Allowed.md',
				basename: 'Allowed',
				score: 0.9,
				snippet: '',
				selected: true,
				source: 'rag',
			},
			{
				path: 'Private/Secret.md',
				basename: 'Secret',
				score: 0.95,
				snippet: '',
				selected: true,
				source: 'rag',
			},
		]);

		const assembled = await enrichAndAssembleCaptureDraft({
			app: plugin.app,
			plugin,
			isPro: true,
			templateId: 'custom',
			autoWikiLink: true,
			primaryTitle: 'Original Web Title',
			payloads: SAMPLE_PAYLOADS,
			bodyMarkdown: '# Title\n\nBody\n\n## Related\n{{links}}',
			customTemplateFrontmatter: null,
			hasContentSlot: false,
			hasLinksSlot: true,
			filterSuggestionPath: (path) => !path.startsWith('Private/'),
		});

		expect(assembled.relatedLinksCount).toBe(1);
		expect(assembled.semanticSuggestions?.map((s) => s.path)).toEqual(['Notes/Allowed.md']);
		expect(assembled.bodyMarkdown).toContain('- [[Allowed]]');
		expect(assembled.bodyMarkdown).not.toContain('[[Secret]]');
	});

	it('autoWikiLink가 꺼져 있을 때 suggestSemanticWhenAutoWikiLinkDisabled 옵션에 따라 동작이 분기된다', async () => {
		const plugin = createMockPlugin();
		const semanticSpy = vi
			.spyOn(captureLinkSuggester, 'suggestSemanticRelatedNotesPro')
			.mockResolvedValue([
				{
					path: 'Notes/Candidate.md',
					basename: 'Candidate',
					score: 0.85,
					snippet: '',
					selected: true,
					source: 'rag',
				},
			]);

		const headless = await enrichAndAssembleCaptureDraft({
			app: plugin.app,
			plugin,
			isPro: true,
			templateId: 'custom',
			autoWikiLink: false,
			primaryTitle: 'Original Web Title',
			payloads: SAMPLE_PAYLOADS,
			bodyMarkdown: '# Title\n\n{{links}}',
			customTemplateFrontmatter: null,
			hasContentSlot: false,
			hasLinksSlot: true,
			suggestSemanticWhenAutoWikiLinkDisabled: false,
		});

		expect(semanticSpy).not.toHaveBeenCalled();
		expect(headless.semanticSuggestions).toBeUndefined();
		expect(headless.bodyMarkdown).not.toContain('{{links}}');

		const uiReview = await enrichAndAssembleCaptureDraft({
			app: plugin.app,
			plugin,
			isPro: true,
			templateId: 'summary',
			autoWikiLink: false,
			primaryTitle: 'Original Web Title',
			payloads: SAMPLE_PAYLOADS,
			bodyMarkdown: '# Title\n\nSummary.',
			customTemplateFrontmatter: null,
			hasContentSlot: false,
			hasLinksSlot: false,
			suggestSemanticWhenAutoWikiLinkDisabled: true,
		});

		expect(semanticSpy).toHaveBeenCalledTimes(1);
		expect(uiReview.semanticSuggestions).toHaveLength(1);
		expect(uiReview.semanticSuggestions?.[0]?.selected).toBe(false);
	});

	it('titleOverride가 있으면 atomic H1 자동 승격보다 우선하며, 없으면 H1 제목을 승격한다', async () => {
		const plugin = createMockPlugin();

		const promoted = await enrichAndAssembleCaptureDraft({
			app: plugin.app,
			plugin,
			isPro: true,
			templateId: 'atomic',
			autoWikiLink: false,
			primaryTitle: 'Original Web Title',
			payloads: SAMPLE_PAYLOADS,
			bodyMarkdown: '# Promoted Atomic Claim\n\nEvidence.',
			customTemplateFrontmatter: null,
			hasContentSlot: false,
			hasLinksSlot: false,
		});
		expect(promoted.title).toBe('Promoted Atomic Claim');

		const overridden = await enrichAndAssembleCaptureDraft({
			app: plugin.app,
			plugin,
			isPro: true,
			templateId: 'atomic',
			autoWikiLink: false,
			primaryTitle: 'Forced Title',
			titleOverride: 'Forced Title',
			payloads: SAMPLE_PAYLOADS,
			bodyMarkdown: '# Promoted Atomic Claim\n\nEvidence.',
			customTemplateFrontmatter: null,
			hasContentSlot: false,
			hasLinksSlot: false,
		});
		expect(overridden.title).toBe('Forced Title');
	});
});
