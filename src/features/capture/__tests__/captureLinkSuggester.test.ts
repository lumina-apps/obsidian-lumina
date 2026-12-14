import { describe, it, expect, vi, beforeEach } from 'vitest';
import { TFile, type App } from 'obsidian';
import type LuminaPlugin from '../../../main';
import {
	estimateRelatedNotesHintFree,
	selectPromptVaultNoteTitles,
	suggestSemanticRelatedNotesPro,
	syncRelatedNotesSection,
} from '../linking/captureLinkSuggester';
import {
	LUMINA_LINKS_END_MARKER,
	LUMINA_LINKS_START_MARKER,
} from '../templates/customTemplateResolver';

function makeMdFile(path: string, basename: string): TFile {
	const f = new TFile();
	f.path = path;
	f.basename = basename;
	f.name = `${basename}.md`;
	f.extension = 'md';
	return f;
}

describe('captureLinkSuggester (Free 힌트 BYOK 비용 0원 검증)', () => {
	beforeEach(() => {
		vi.restoreAllMocks();
	});

	it('Free 힌트 산출 시 indexer.embed를 절대 호출하지 않고 oramaDb.searchFulltext로 고유 노트 수를 계산한다', async () => {
		const noteA = makeMdFile('Notes/Transformer.md', 'Transformer');
		const noteB = makeMdFile('Notes/Attention.md', 'Attention');
		const historyFile = makeMdFile('chatHistory/2026/session.md', 'session');

		const embedSpy = vi.fn().mockRejectedValue(new Error('Must never call embed in Free hint!'));
		const searchFulltextSpy = vi.fn().mockResolvedValue([
			{ id: 'c1', parentId: 'p1' },
			{ id: 'c2', parentId: 'p2' }, // 같은 노트 다른 청크 -> 중복 제거
			{ id: 'c3', parentId: 'p3' },
		]);

		const app = {
			vault: {
				getMarkdownFiles: () => [noteA, noteB, historyFile],
			},
			metadataCache: {
				getFileCache: () => null,
			},
		} as unknown as App;

		const plugin = {
			settings: { chat: { historyPath: 'chatHistory' } },
			indexer: {
				isLoaded: true,
				indexing: false,
				embed: embedSpy,
				oramaDb: {
					searchFulltext: searchFulltextSpy,
				},
				indexedParentChunks: [
					{ id: 'p1', path: 'Notes/Transformer.md', text: '...' },
					{ id: 'p2', path: 'Notes/Transformer.md', text: '...' },
					{ id: 'p3', path: 'Notes/Attention.md', text: '...' },
				],
			},
		} as unknown as LuminaPlugin;

		const count = await estimateRelatedNotesHintFree(
			app,
			plugin,
			'Transformer Architecture',
			'Self-attention mechanism in Transformer models.',
		);

		expect(embedSpy).not.toHaveBeenCalled();
		expect(searchFulltextSpy).toHaveBeenCalledTimes(1);
		// chatHistory 제외 후 2개 고유 노트
		const allowedArg = searchFulltextSpy.mock.calls[0]?.[2] as string[];
		expect(allowedArg).toEqual(['Notes/Transformer.md', 'Notes/Attention.md']);
		expect(count).toBe(2);
	});

	it('indexer.isLoaded가 false이거나 indexing 중이면 searchFulltext 없이 제목/태그 토큰 매칭으로 안전 폴백한다', async () => {
		const noteA = makeMdFile('Notes/Transformer Guide.md', 'Transformer Guide');
		const noteB = makeMdFile('Notes/Cooking Recipe.md', 'Cooking Recipe');

		const embedSpy = vi.fn();
		const searchFulltextSpy = vi.fn();

		const app = {
			vault: {
				getMarkdownFiles: () => [noteA, noteB],
			},
			metadataCache: {
				getFileCache: (f: TFile) =>
					f.path === noteA.path ? { frontmatter: { tags: ['transformer'] } } : null,
			},
		} as unknown as App;

		const plugin = {
			settings: { chat: { historyPath: 'chatHistory' } },
			indexer: {
				isLoaded: false,
				indexing: false,
				embed: embedSpy,
				oramaDb: {
					searchFulltext: searchFulltextSpy,
				},
			},
		} as unknown as LuminaPlugin;

		const count = await estimateRelatedNotesHintFree(
			app,
			plugin,
			'Transformer Paper',
			'Detailed breakdown of transformer architecture.',
		);

		expect(embedSpy).not.toHaveBeenCalled();
		expect(searchFulltextSpy).not.toHaveBeenCalled();
		expect(count).toBe(1);
	});

	it('Pro suggestSemanticRelatedNotesPro는 !isLoaded일 때 loadExistingIndex() 가드 후 embed() 1회와 oramaDb.search()로 후보를 반환한다', async () => {
		const noteA = makeMdFile('Notes/Vector DB.md', 'Vector DB');
		const noteB = makeMdFile('Notes/Already Linked.md', 'Already Linked');

		const loadExistingIndexSpy = vi.fn().mockImplementation(async () => {
			(plugin.indexer as unknown as { isLoaded: boolean }).isLoaded = true;
		});
		const embedSpy = vi.fn().mockResolvedValue([[0.1, 0.2, 0.3]]);
		const searchSpy = vi.fn().mockResolvedValue([
			{
				id: 'c1',
				score: 0.87,
				activeDocument: { path: 'Notes/Vector DB.md', parentId: 'p1', text: 'chunk text' },
			},
			{
				id: 'c2',
				score: 0.91,
				activeDocument: { path: 'Notes/Already Linked.md', parentId: 'p2', text: 'ignored' },
			},
		]);

		const app = {
			vault: {
				getMarkdownFiles: () => [noteA, noteB],
			},
			metadataCache: {
				getFileCache: () => null,
			},
		} as unknown as App;

		const plugin = {
			settings: { chat: { historyPath: 'chatHistory' } },
			indexer: {
				isLoaded: false,
				indexing: false,
				loadExistingIndex: loadExistingIndexSpy,
				embed: embedSpy,
				oramaDb: {
					search: searchSpy,
				},
				indexedParentChunks: [
					{ id: 'p1', path: 'Notes/Vector DB.md', text: 'Semantic indexing details.' },
				],
			},
		} as unknown as LuminaPlugin;

		const suggestions = await suggestSemanticRelatedNotesPro(
			app,
			plugin,
			'RAG Note',
			'Discusses [[Already Linked]] in text.',
		);

		expect(loadExistingIndexSpy).toHaveBeenCalledTimes(1);
		expect(embedSpy).toHaveBeenCalledTimes(1);
		expect(searchSpy).toHaveBeenCalledTimes(1);
		expect(suggestions).toHaveLength(1);
		expect(suggestions[0]).toMatchObject({
			basename: 'Vector DB',
			source: 'rag',
			selected: true,
		});
		expect(suggestions[0].snippet).toContain('Semantic indexing details.');
	});

	it('syncRelatedNotesSection은 선택된 관련 노트 목록을 본문 하단 섹션에 동기화하고 비우면 섹션을 제거한다', () => {
		const added = syncRelatedNotesSection('# Note\n\nBody text.', ['Note A', 'Note B'], '관련 노트');
		expect(added).toBe('# Note\n\nBody text.\n\n## 관련 노트\n- [[Note A]]\n- [[Note B]]');

		const updated = syncRelatedNotesSection(added, ['Note C'], '관련 노트');
		expect(updated).toBe('# Note\n\nBody text.\n\n## 관련 노트\n- [[Note C]]');

		const removed = syncRelatedNotesSection(updated, [], '관련 노트');
		expect(removed).toBe('# Note\n\nBody text.');
	});

	it('selectPromptVaultNoteTitles는 chatHistory를 제외하고 키워드 겹침·최근 수정순으로 상위 N개를 선별한다', () => {
		const makeTimedFile = (path: string, basename: string, mtime: number): TFile => {
			const f = makeMdFile(path, basename);
			f.stat = { ctime: mtime, mtime, size: 100 };
			return f;
		};

		const oldUnrelated = makeTimedFile('Archive/Old Note.md', 'Old Note', 100);
		const recentUnrelated = makeTimedFile('Notes/Recent Update.md', 'Recent Update', 5000);
		const keywordMatch = makeTimedFile('Notes/Transformer Architecture.md', 'Transformer Architecture', 200);
		const historyFile = makeTimedFile('chatHistory/Transformer Chat.md', 'Transformer Chat', 9999);

		const app = {
			vault: {
				getMarkdownFiles: () => [oldUnrelated, recentUnrelated, keywordMatch, historyFile],
			},
		} as unknown as App;

		const plugin = {
			settings: { chat: { historyPath: 'chatHistory' } },
		} as unknown as LuminaPlugin;

		const picked = selectPromptVaultNoteTitles(
			app,
			plugin,
			[
				{
					sourceId: 's1',
					type: 'web',
					title: 'Attention and Transformer',
					sourceRef: 'https://example.com',
					text: 'Detailed transformer attention mechanisms.',
				},
			],
			2,
		);

		expect(picked).toEqual(['Transformer Architecture', 'Recent Update']);
	});

	it('syncRelatedNotesSection은 커스텀 {{links}} 마커가 있으면 하단 섹션을 중복 추가하지 않고 마커 내부만 교체한다', () => {
		const initial = [
			'# Custom Note',
			'',
			'## References',
			LUMINA_LINKS_START_MARKER,
			'- [[Old Note]]',
			LUMINA_LINKS_END_MARKER,
			'',
			'## Notes',
			'Body',
		].join('\n');

		const updated = syncRelatedNotesSection(initial, ['Note A', 'Note B'], '관련 노트');
		expect(updated).not.toContain('## 관련 노트');
		expect(updated).toContain(`${LUMINA_LINKS_START_MARKER}\n- [[Note A]]\n- [[Note B]]\n${LUMINA_LINKS_END_MARKER}`);
		expect(updated).toContain('## Notes\nBody');

		const cleared = syncRelatedNotesSection(updated, [], '관련 노트');
		expect(cleared).toContain(`${LUMINA_LINKS_START_MARKER}\n${LUMINA_LINKS_END_MARKER}`);
	});
});
