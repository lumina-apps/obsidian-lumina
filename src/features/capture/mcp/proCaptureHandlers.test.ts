import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { TFile } from 'obsidian';
import {
	ALL_PRO_FEATURES,
	PRODUCTION_RELEASED_FEATURES,
	resetEntitlementState,
	setEntitlementState,
} from '../../../core/store/entitlementStore';
import { getCaptureState, resetCaptureStore } from '../../../core/store/captureStore';
import { initProjectStore } from '../../../core/store/projectStore';
import { DEFAULT_PROJECT_ID } from '../../../shared/types/project.types';
import { PathGuard } from '../../../core/mcp/server/pathGuard';
import type { ToolHandlerContext } from '../../../core/mcp/server/toolTypes';

const mockExtractYouTubeTranscript = vi.fn();
const mockFetchYouTubePlaylistVideos = vi.fn();
const mockFetchAndExtractWebPage = vi.fn();
const mockExtractDocumentSource = vi.fn();
const mockExtractPdfSourceWithMeta = vi.fn();
const mockCreateProvider = vi.fn();
const mockSaveCaptureNote = vi.fn();
const mockSuggestSemanticRelatedNotesPro = vi.fn();
const mockApplyDeterministicWikiLinks = vi.fn();

vi.mock('../extractors/youtubeExtractor', () => ({
	formatTimestampSec: (sec: number) => {
		const s = Math.max(0, Math.floor(sec));
		const mm = String(Math.floor(s / 60)).padStart(2, '0');
		const ss = String(s % 60).padStart(2, '0');
		return `${mm}:${ss}`;
	},
	extractYouTubeTranscript: (...args: unknown[]) => mockExtractYouTubeTranscript(...args),
	fetchYouTubePlaylistVideos: (...args: unknown[]) => mockFetchYouTubePlaylistVideos(...args),
}));

vi.mock('../extractors/webExtractor', () => ({
	fetchAndExtractWebPage: (...args: unknown[]) => mockFetchAndExtractWebPage(...args),
}));

vi.mock('../extractors/documentExtractor', () => ({
	ALL_CAPTURE_DOCUMENT_EXTENSIONS: new Set(['pdf', 'docx', 'epub', 'pptx']),
	extractDocumentSource: (...args: unknown[]) => mockExtractDocumentSource(...args),
	extractPdfSourceWithMeta: (...args: unknown[]) => mockExtractPdfSourceWithMeta(...args),
}));

vi.mock('../../../core/llm-providers', async (importOriginal) => {
	const actual = await importOriginal<typeof import('../../../core/llm-providers')>();
	return {
		...actual,
		createProvider: (...args: unknown[]) => mockCreateProvider(...args),
	};
});

vi.mock('../writer/captureNoteWriter', async (importOriginal) => {
	const actual = await importOriginal<typeof import('../writer/captureNoteWriter')>();
	return {
		...actual,
		saveCaptureNote: (...args: unknown[]) => mockSaveCaptureNote(...args),
	};
});

vi.mock('../linking/captureLinkSuggester', async (importOriginal) => {
	const actual = await importOriginal<typeof import('../linking/captureLinkSuggester')>();
	return {
		...actual,
		applyDeterministicWikiLinks: (...args: unknown[]) => mockApplyDeterministicWikiLinks(...args),
		suggestSemanticRelatedNotesPro: (...args: unknown[]) => mockSuggestSemanticRelatedNotesPro(...args),
	};
});

import { captureSourcesToNoteHandler, extractSourceContentHandler } from './proCaptureHandlers';

function getJson(res: { content: Array<{ type: string; text?: string }> }): Record<string, unknown> {
	const first = res.content[0];
	const text = first && 'text' in first && typeof first.text === 'string' ? first.text : '{}';
	return JSON.parse(text) as Record<string, unknown>;
}

describe('proCaptureHandlers', () => {
	let ctx: ToolHandlerContext;
	let pathGuard: PathGuard;
	let vaultFiles: Map<string, TFile>;

	beforeEach(() => {
		vi.clearAllMocks();
		resetEntitlementState();
		resetCaptureStore();
		mockExtractDocumentSource.mockResolvedValue('');
		mockExtractPdfSourceWithMeta.mockResolvedValue({ text: '', numPages: 0 });
		mockApplyDeterministicWikiLinks.mockImplementation((_app, _plugin, body: string) => ({
			newContent: body,
			linksAdded: 0,
		}));
		mockSuggestSemanticRelatedNotesPro.mockResolvedValue([]);
		mockSaveCaptureNote.mockResolvedValue({
			filePath: 'Captured/Test Note.md',
			outputMode: 'save-only',
			createdNewFile: true,
		});

		initProjectStore(
			[
				{
					id: DEFAULT_PROJECT_ID,
					name: 'Default',
					ragIncludedPaths: [],
					ragExcludedPaths: ['Private/**'],
					historySubfolder: '',
					defaultProviderId: '',
					defaultModelId: '',
					systemPromptId: '',
					createdAt: 0,
				},
			],
			DEFAULT_PROJECT_ID,
		);

		vaultFiles = new Map();
		const pdfFile = new TFile();
		pdfFile.path = 'Attachments/paper.pdf';
		pdfFile.name = 'paper.pdf';
		pdfFile.extension = 'pdf';
		vaultFiles.set(pdfFile.path, pdfFile);

		const mdFile = new TFile();
		mdFile.path = 'Notes/plain.md';
		mdFile.name = 'plain.md';
		mdFile.extension = 'md';
		vaultFiles.set(mdFile.path, mdFile);

		const secretPdf = new TFile();
		secretPdf.path = 'Private/secret.pdf';
		secretPdf.name = 'secret.pdf';
		secretPdf.extension = 'pdf';
		vaultFiles.set(secretPdf.path, secretPdf);

		ctx = {
			plugin: {
				app: {
					vault: {
						configDir: '.obsidian',
						getAbstractFileByPath: vi.fn((p: string) => vaultFiles.get(p) ?? null),
					},
				},
				settings: {
					mcp: {
						agentRespectRagExclusions: true,
					},
					connections: {
						providers: [
							{
								id: 'openai-1',
								name: 'OpenAI',
								type: 'openai',
								isVerified: true,
								apiKey: 'sk-test',
								availableModels: ['gpt-4o-mini'],
								selectedModel: 'gpt-4o-mini',
							},
						],
						language: 'en',
					},
					chat: {
						responseLanguage: 'auto',
						maxOutputTokens: 4000,
					},
				},
			} as unknown as ToolHandlerContext['plugin'],
			limitRead: 20000,
			limitAppend: 10000,
			snippetLen: 300,
			maxResults: 10,
		};

		pathGuard = new PathGuard();
		setEntitlementState({
			tier: 'pro',
			status: 'active',
			enabledFeatures: new Set(ALL_PRO_FEATURES),
			releasedFeatures: new Set(PRODUCTION_RELEASED_FEATURES),
		});
	});

	afterEach(() => {
		resetEntitlementState();
		resetCaptureStore();
	});

	it('blocks direct handler call when user is Free (3rd-line defense)', async () => {
		resetEntitlementState();
		const res = await extractSourceContentHandler(
			{ source: 'https://example.com' },
			ctx,
			pathGuard,
		);
		expect(res.isError).toBe(true);
	});

	it('extracts YouTube transcript without touching captureStore', async () => {
		mockExtractYouTubeTranscript.mockResolvedValueOnce({
			meta: { title: 'Test Video', author: 'Channel', durationSec: 120, tracks: [{ code: 'en' }] },
			segments: [
				{ startSec: 0, endSec: 5, text: 'Hello world' },
				{ startSec: 5, endSec: 10, text: 'Second line' },
			],
			formattedText: '[00:00] Hello world\n[00:05] Second line',
			effectiveDurationSec: 120,
		});

		const res = await extractSourceContentHandler(
			{ source: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ', includeTimestamps: false },
			ctx,
			pathGuard,
		);
		expect(res.isError).toBeUndefined();
		const data = getJson(res);
		expect(data.sourceType).toBe('youtube');
		expect(data.content).toBe('Hello world\nSecond line');
		expect(getCaptureState().sources).toHaveLength(0);
	});

	it('extracts YouTube playlist items', async () => {
		mockFetchYouTubePlaylistVideos.mockResolvedValueOnce([
			{ videoId: 'aaaaaaaaaaa', url: 'https://www.youtube.com/watch?v=aaaaaaaaaaa', title: 'Part 1' },
		]);

		const res = await extractSourceContentHandler(
			{ source: 'https://www.youtube.com/playlist?list=PL1234567890' },
			ctx,
			pathGuard,
		);
		expect(res.isError).toBeUndefined();
		const data = getJson(res);
		expect(data.sourceType).toBe('youtube-playlist');
		expect(data.videoCount).toBe(1);
	});

	it('extracts web page markdown and truncates at maxChars', async () => {
		mockFetchAndExtractWebPage.mockResolvedValueOnce({
			ok: true,
			needsManualInput: false,
			metadata: { title: 'Example Article' },
			markdownText: 'A'.repeat(500),
		});

		const res = await extractSourceContentHandler(
			{ source: 'https://example.com/article', maxChars: 150 },
			ctx,
			pathGuard,
		);
		expect(res.isError).toBeUndefined();
		const data = getJson(res);
		expect(data.sourceType).toBe('web');
		expect(data.truncated).toBe(true);
		expect(data.originalLength).toBe(500);
		expect((data.content as string).length).toBe(150);
	});

	it('extracts vault PDF documents and rejects unsupported markdown files', async () => {
		mockExtractDocumentSource.mockResolvedValueOnce('Extracted PDF text');

		const pdfRes = await extractSourceContentHandler(
			{ source: 'Attachments/paper.pdf', startPage: 1, endPage: 3 },
			ctx,
			pathGuard,
		);
		expect(pdfRes.isError).toBeUndefined();
		const data = getJson(pdfRes);
		expect(data.sourceType).toBe('pdf');
		expect(data.content).toBe('Extracted PDF text');
		expect(getCaptureState().sources).toHaveLength(0);

		const mdRes = await extractSourceContentHandler(
			{ source: 'Notes/plain.md' },
			ctx,
			pathGuard,
		);
		expect(mdRes.isError).toBe(true);
	});

	it('blocks SSRF private/loopback URLs, non-http protocols, hidden config paths, and excluded vault paths', async () => {
		for (const badUrl of [
			'http://127.0.0.1:8080/secret',
			'http://localhost:3000',
			'http://192.168.1.10/admin',
			'file:///etc/passwd',
			'.obsidian/plugins/lumina/secret.pdf',
			'Private/secret.pdf',
		]) {
			const res = await extractSourceContentHandler({ source: badUrl }, ctx, pathGuard);
			expect(res.isError).toBe(true);
		}
		expect(mockFetchAndExtractWebPage).not.toHaveBeenCalled();
		expect(mockExtractDocumentSource).not.toHaveBeenCalled();
	});

	it('captureSourcesToNoteHandler blocks Free users, supports clipping dryRun, and synthesizes multi-source notes without touching captureStore', async () => {
		resetEntitlementState();
		const blocked = await captureSourcesToNoteHandler(
			{ sources: ['https://example.com'] },
			ctx,
			pathGuard,
		);
		expect(blocked.isError).toBe(true);

		setEntitlementState({
			tier: 'pro',
			status: 'active',
			enabledFeatures: new Set(ALL_PRO_FEATURES),
			releasedFeatures: new Set(PRODUCTION_RELEASED_FEATURES),
		});

		mockFetchAndExtractWebPage.mockResolvedValueOnce({
			ok: true,
			needsManualInput: false,
			metadata: { title: 'Web Doc' },
			markdownText: 'Clean web article content.',
		});
		const dryRes = await captureSourcesToNoteHandler(
			{
				sources: ['https://example.com/post'],
				templateId: 'clipping',
				autoWikiLink: false,
				dryRun: true,
			},
			ctx,
			pathGuard,
		);
		expect(dryRes.isError).toBeUndefined();
		const dryData = getJson(dryRes);
		expect(dryData.dryRun).toBe(true);
		expect(dryData.usedLlm).toBe(false);
		expect(mockSaveCaptureNote).not.toHaveBeenCalled();

		// 멀티소스(YouTube + PDF) LLM 합성 + 관련 노트(제외 경로 필터링) + 볼트 저장
		mockExtractYouTubeTranscript.mockResolvedValueOnce({
			meta: { title: 'Video Title', author: 'Author', durationSec: 90, tracks: [{ code: 'en' }] },
			segments: [{ startSec: 0, endSec: 5, text: 'Transcript body' }],
			formattedText: '[00:00] Transcript body',
			effectiveDurationSec: 90,
		});
		mockExtractPdfSourceWithMeta.mockResolvedValueOnce({
			text: 'PDF body text',
			numPages: 4,
		});
		mockCreateProvider.mockReturnValueOnce({
			stream: vi.fn(async (_msgs, _opts, onChunk: (c: string) => void) => {
				onChunk('## Summary\nSynthesized note body');
			}),
		});
		mockApplyDeterministicWikiLinks.mockReturnValueOnce({
			newContent: '## Summary\nSynthesized [[Hub]] body',
			linksAdded: 1,
		});
		mockSuggestSemanticRelatedNotesPro.mockResolvedValueOnce([
			{ path: 'Private/Secret.md', basename: 'Secret', score: 0.95, snippet: '', selected: true, source: 'rag' },
			{ path: 'Notes/Related.md', basename: 'Related', score: 0.85, snippet: '', selected: true, source: 'rag' },
		]);

		const synthRes = await captureSourcesToNoteHandler(
			{
				sources: ['https://www.youtube.com/watch?v=dQw4w9WgXcQ', 'Attachments/paper.pdf'],
				templateId: 'summary',
				targetFolder: 'Research',
				autoWikiLink: true,
				dryRun: false,
			},
			ctx,
			pathGuard,
		);
		expect(synthRes.isError).toBeUndefined();
		const synthData = getJson(synthRes);
		expect(synthData.dryRun).toBe(false);
		expect(synthData.usedLlm).toBe(true);
		expect(synthData.sourceCount).toBe(2);
		expect(synthData.autoLinkedCount).toBe(1);
		expect(synthData.relatedLinksCount).toBe(1);
		expect(mockSaveCaptureNote).toHaveBeenCalledTimes(1);
		const savedArg = mockSaveCaptureNote.mock.calls[0][0] as { bodyMarkdown: string };
		expect(savedArg.bodyMarkdown).toContain('[[Related]]');
		expect(savedArg.bodyMarkdown).not.toContain('[[Secret]]');
		expect(getCaptureState().sources).toHaveLength(0);
	});

	it('captureSourcesToNoteHandler returns error before extracting sources when customTemplatePath file does not exist', async () => {
		setEntitlementState({
			tier: 'pro',
			status: 'active',
			enabledFeatures: new Set(ALL_PRO_FEATURES),
			releasedFeatures: new Set(PRODUCTION_RELEASED_FEATURES),
		});

		const res = await captureSourcesToNoteHandler(
			{
				sources: ['https://example.com/article'],
				templateId: 'custom',
				customTemplatePath: 'Notes/Missing.md',
			},
			ctx,
			pathGuard,
		);

		expect(res.isError).toBe(true);
		const first = res.content[0];
		expect(first?.type).toBe('text');
		expect(first && 'text' in first ? first.text : '').toContain(
			'Custom template file not found: Notes/Missing.md',
		);
		expect(mockFetchAndExtractWebPage).not.toHaveBeenCalled();
	});

	it('captureSourcesToNoteHandler supports atomic H1 promotion and custom template {{content}}/{{links}}/lumina_folder with pathGuard', async () => {
		setEntitlementState({
			tier: 'pro',
			status: 'active',
			enabledFeatures: new Set(ALL_PRO_FEATURES),
			releasedFeatures: new Set(PRODUCTION_RELEASED_FEATURES),
		});

		// 1) atomic 템플릿 H1 제목 승격 및 type: atomic-note 프론트매터
		mockFetchAndExtractWebPage.mockResolvedValueOnce({
			ok: true,
			needsManualInput: false,
			metadata: { title: 'Original Long Article Title' },
			markdownText: 'Article content for atomic note.',
		});
		mockCreateProvider.mockReturnValueOnce({
			stream: vi.fn(async (_msgs, _opts, onChunk: (c: string) => void) => {
				onChunk('# Evergreen Concept Claim\n\n## Core Claim\nConcise claim.');
			}),
		});

		const atomicRes = await captureSourcesToNoteHandler(
			{
				sources: ['https://example.com/atomic'],
				templateId: 'atomic',
				autoWikiLink: false,
				dryRun: true,
			},
			ctx,
			pathGuard,
		);
		expect(atomicRes.isError).toBeUndefined();
		const atomicData = getJson(atomicRes);
		expect(atomicData.title).toBe('Evergreen Concept Claim');
		expect((atomicData.frontmatter as Record<string, unknown>).type).toBe('atomic-note');

		// 2) 커스텀 템플릿 {{content}} / {{links}} 후처리 + lumina_folder 스트립 및 허용 경로 적용
		const customTpl = new TFile();
		customTpl.path = 'Notes/Custom.md';
		customTpl.name = 'Custom.md';
		customTpl.extension = 'md';
		vaultFiles.set(customTpl.path, customTpl);

		const vaultObj = ctx.plugin.app.vault as unknown as { read?: (f: TFile) => Promise<string> };
		vaultObj.read = vi.fn(async () => [
			'---',
			'type: custom-review',
			'lumina_folder: Notes/Allowed',
			'lumina_filename: "{{year}} - {{title}}"',
			'---',
			'# {{title}}',
			'## Summary',
			'{{summary}}',
			'## Related',
			'{{links}}',
			'> [!quote]- Raw',
			'> {{content}}',
		].join('\n'));

		mockFetchAndExtractWebPage.mockResolvedValueOnce({
			ok: true,
			needsManualInput: false,
			metadata: { title: 'Custom Web Doc' },
			markdownText: 'Raw Line 1\nRaw Line 2',
		});
		mockCreateProvider.mockReturnValueOnce({
			stream: vi.fn(async (_msgs, _opts, onChunk: (c: string) => void) => {
				onChunk('# Custom Web Doc\n\n## Summary\nShort summary.\n\n## Related\n{{links}}\n\n> [!quote]- Raw\n> {{content}}');
			}),
		});
		mockSuggestSemanticRelatedNotesPro.mockResolvedValueOnce([
			{ path: 'Notes/Linked.md', basename: 'Linked', score: 0.9, snippet: '', selected: true, source: 'rag' },
		]);

		const customRes = await captureSourcesToNoteHandler(
			{
				sources: ['https://example.com/custom'],
				templateId: 'custom',
				customTemplatePath: 'Notes/Custom.md',
				autoWikiLink: true,
				dryRun: true,
			},
			ctx,
			pathGuard,
		);
		expect(customRes.isError).toBeUndefined();
		const customData = getJson(customRes);
		expect(customData.targetFolder).toBe('Notes/Allowed');
		const fm = customData.frontmatter as Record<string, unknown>;
		expect(fm.lumina_folder).toBeUndefined();
		expect(fm.lumina_filename).toBeUndefined();
		expect(customData.content as string).toContain('> Raw Line 1\n> Raw Line 2');
		expect(customData.content as string).toContain('- [[Linked]]');

		// 3) lumina_folder가 Private(제외 경로)일 때 dryRun=false 저장 차단 확인
		vaultObj.read = vi.fn(async () => '---\nlumina_folder: Private/Blocked\n---\n# {{title}}\n{{summary}}');
		mockFetchAndExtractWebPage.mockResolvedValueOnce({
			ok: true,
			needsManualInput: false,
			metadata: { title: 'Blocked Folder' },
			markdownText: 'Body text.',
		});
		const blockedRes = await captureSourcesToNoteHandler(
			{
				sources: ['https://example.com/blocked'],
				templateId: 'custom',
				customTemplatePath: 'Notes/Custom.md',
				dryRun: false,
			},
			ctx,
			pathGuard,
		);
		expect(blockedRes.isError).toBe(true);
	});

	it('captureSourcesToNoteHandler returns error when no LLM provider/model is configured for LLM template', async () => {
		setEntitlementState({
			tier: 'pro',
			status: 'active',
			enabledFeatures: new Set(ALL_PRO_FEATURES),
			releasedFeatures: new Set(PRODUCTION_RELEASED_FEATURES),
		});
		(ctx.plugin.settings.connections as { providers: unknown[] }).providers = [];
		mockFetchAndExtractWebPage.mockResolvedValueOnce({
			ok: true,
			needsManualInput: false,
			metadata: { title: 'No LLM Doc' },
			markdownText: 'Some extracted content.',
		});

		const res = await captureSourcesToNoteHandler(
			{
				sources: ['https://example.com/no-llm'],
				templateId: 'summary',
				dryRun: true,
			},
			ctx,
			pathGuard,
		);

		expect(res.isError).toBe(true);
		const first = res.content[0];
		expect(first && 'text' in first ? first.text : '').toContain('No LLM provider/model configured');
	});

	it('captureSourcesToNoteHandler triggers MapReduce on large sources and strips {{links}} when autoWikiLink is false', async () => {
		setEntitlementState({
			tier: 'pro',
			status: 'active',
			enabledFeatures: new Set(ALL_PRO_FEATURES),
			releasedFeatures: new Set(PRODUCTION_RELEASED_FEATURES),
		});

		// 1) 35,000자 초과 입력으로 MapReduce 파이프라인 분기 실행 확인
		const largeBody = Array.from({ length: 12 }, (_, idx) => `Paragraph ${idx + 1}: ${'X'.repeat(3200)}`).join('\n\n');
		mockFetchAndExtractWebPage.mockResolvedValueOnce({
			ok: true,
			needsManualInput: false,
			metadata: { title: 'Long Document' },
			markdownText: largeBody,
		});
		mockCreateProvider.mockReturnValueOnce({
			chat: vi.fn().mockResolvedValue({ content: 'Chunk summary item.' }),
			stream: vi.fn(async (_msgs, _opts, onChunk: (c: string) => void) => {
				onChunk('# MapReduce Result\n\nSynthesized from chunks.');
			}),
		});

		const mrRes = await captureSourcesToNoteHandler(
			{
				sources: ['https://example.com/long'],
				templateId: 'summary',
				autoWikiLink: false,
				dryRun: true,
			},
			ctx,
			pathGuard,
		);
		expect(mrRes.isError).toBeUndefined();
		const mrData = getJson(mrRes);
		expect(mrData.usedMapReduce).toBe(true);
		expect(Number(mrData.mapReduceChunks)).toBeGreaterThanOrEqual(3);

		// 2) autoWikiLink=false + 커스텀 템플릿 {{links}} 슬롯 포함 시 빈 슬롯 정리
		const customTpl = new TFile();
		customTpl.path = 'Notes/LinksSlot.md';
		customTpl.name = 'LinksSlot.md';
		customTpl.extension = 'md';
		vaultFiles.set(customTpl.path, customTpl);
		(ctx.plugin.app.vault as unknown as { read: (f: TFile) => Promise<string> }).read = vi.fn(
			async () => '# {{title}}\n\n{{summary}}\n\n## Related\n{{links}}',
		);

		mockFetchAndExtractWebPage.mockResolvedValueOnce({
			ok: true,
			needsManualInput: false,
			metadata: { title: 'Slot Cleanup Doc' },
			markdownText: 'Short body.',
		});
		mockCreateProvider.mockReturnValueOnce({
			stream: vi.fn(async (_msgs, _opts, onChunk: (c: string) => void) => {
				onChunk('# Slot Cleanup Doc\n\nSummary.\n\n## Related\n{{links}}');
			}),
		});

		const slotRes = await captureSourcesToNoteHandler(
			{
				sources: ['https://example.com/slot'],
				templateId: 'custom',
				customTemplatePath: 'Notes/LinksSlot.md',
				autoWikiLink: false,
				dryRun: true,
			},
			ctx,
			pathGuard,
		);
		expect(slotRes.isError).toBeUndefined();
		const slotData = getJson(slotRes);
		expect(String(slotData.content)).not.toContain('{{links}}');
	});
});
