import { describe, it, expect } from 'vitest';
import { TFile, type App } from 'obsidian';
import {
	computeLineDiff,
	estimateBatchResources,
	filterByMinBodyLength,
	filterOutExistingSummaryCallouts,
	listVaultFolders,
	listVaultTags,
	resolveTargetFiles,
} from '../batchTargetResolver';
import type { BatchRecipeOptions, BatchScopeConfig } from '../../../shared/types/batch.types';

function makeFile(path: string, size = 200): TFile {
	const name = path.split('/').pop() ?? path;
	const basename = name.replace(/\.md$/i, '');
	return Object.assign(new TFile(), {
		path,
		name,
		basename,
		extension: 'md',
		stat: { ctime: 0, mtime: 0, size },
	});
}

function makeMockApp(
	files: TFile[],
	cacheMap: Record<string, { frontmatter?: Record<string, unknown>; tags?: { tag: string }[] }>,
): App {
	return {
		vault: {
			getMarkdownFiles: () => files,
			getAllLoadedFiles: () => files,
		},
		metadataCache: {
			getFileCache: (file: TFile) => cacheMap[file.path] ?? null,
		},
	} as unknown as App;
}

const DEFAULT_SCOPE: BatchScopeConfig = {
	scopeMode: 'vault',
	folderPath: '',
	tagFilter: '',
	skipIfAlreadyHasTarget: true,
	minContentLength: 50,
};

const DEFAULT_OPTIONS: BatchRecipeOptions = {
	fmMergeMode: 'empty-only',
	generateTags: true,
	generateDescription: true,
	calloutTitle: 'Summary',
	customPrompt: '',
	customOutputMode: 'frontmatter-key',
	customFrontmatterKey: 'ai_summary',
	providerId: '',
	modelId: '',
};

describe('batchTargetResolver', () => {
	it('폴더, 태그, 최소 글자 수, 시스템 제외 경로 및 스마트 스킵을 모두 정확히 필터링한다', () => {
		const files = [
			makeFile('Projects/a.md', 300),
			makeFile('Projects/b.md', 300),
			makeFile('Projects/short.md', 20),
			makeFile('Other/c.md', 300),
			makeFile('backups/old.md', 300),
		];
		const app = makeMockApp(files, {
			'Projects/a.md': { frontmatter: { tags: ['work'] } }, // description 없음 -> 대상 포함
			'Projects/b.md': {
				frontmatter: { tags: ['work'], description: '이미 요약 있음' },
			}, // empty-only 스마트 스킵으로 제외
			'Projects/short.md': { frontmatter: {} },
			'Other/c.md': { frontmatter: {} },
		});

		const res = resolveTargetFiles(
			app,
			{
				...DEFAULT_SCOPE,
				scopeMode: 'folder',
				folderPath: 'Projects',
				tagFilter: '#work',
			},
			'frontmatter',
			DEFAULT_OPTIONS,
		);

		expect(res.totalScanned).toBe(5);
		expect(res.matched.map((f) => f.path)).toEqual(['Projects/a.md']);
		expect(res.skippedCount).toBe(4);
	});

	it('overwrite 모드에서는 이미 속성이 채워진 노트도 건너뛰지 않는다', () => {
		const files = [makeFile('note.md', 250)];
		const app = makeMockApp(files, {
			'note.md': {
				frontmatter: { tags: ['existing'], description: 'existing desc' },
			},
		});

		const res = resolveTargetFiles(app, DEFAULT_SCOPE, 'frontmatter', {
			...DEFAULT_OPTIONS,
			fmMergeMode: 'overwrite',
		});

		expect(res.matched).toHaveLength(1);
		expect(res.skippedCount).toBe(0);
	});

	it('autolink 레시피는 예상 토큰을 0으로, LLM 레시피는 파일 크기 기반으로 추산한다', () => {
		const files = [makeFile('a.md', 600), makeFile('b.md', 1200)];

		const localEst = estimateBatchResources(files, 'autolink');
		expect(localEst.estimatedTokens).toBe(0);
		expect(localEst.estimatedSeconds).toBeGreaterThanOrEqual(1);

		const llmEst = estimateBatchResources(files, 'frontmatter', 'openai');
		expect(llmEst.estimatedTokens).toBeGreaterThan(500);
		expect(llmEst.estimatedSeconds).toBeGreaterThanOrEqual(2);
	});

	it('computeLineDiff는 추가·삭제·동일 라인을 정확히 분류한다', () => {
		const diff = computeLineDiff('line1\nline2\nline3\n', 'line1\nline2-edited\nline3\nline4\n');
		expect(diff).toEqual([
			{ type: 'same', text: 'line1' },
			{ type: 'removed', text: 'line2' },
			{ type: 'added', text: 'line2-edited' },
			{ type: 'same', text: 'line3' },
			{ type: 'added', text: 'line4' },
		]);
	});

	it('orphanFilter가 지정되면 해당 조건을 만족하는 고아노트만 필터링한다', () => {
		const files = [
			makeFile('orphan.md', 200),
			makeFile('outOnly.md', 200),
			makeFile('linked.md', 200),
		];
		const app = {
			vault: {
				getMarkdownFiles: () => files,
				getAllLoadedFiles: () => files,
			},
			metadataCache: {
				resolvedLinks: {
					'outOnly.md': { 'linked.md': 1 },
				},
				getFileCache: () => null,
			},
		} as unknown as App;

		const isolated = resolveTargetFiles(
			app,
			{ ...DEFAULT_SCOPE, orphanFilter: 'isolated' },
			'autolink',
			DEFAULT_OPTIONS,
		);
		expect(isolated.matched.map((f) => f.path)).toEqual(['orphan.md']);

		const noBacklinks = resolveTargetFiles(
			app,
			{ ...DEFAULT_SCOPE, orphanFilter: 'no-backlinks' },
			'autolink',
			DEFAULT_OPTIONS,
		);
		expect(noBacklinks.matched.map((f) => f.path)).toEqual(['orphan.md', 'outOnly.md']);
	});

	it('접두사가 유사한 폴더(Proj vs Projects)는 오매칭 없이 정확히 분리한다(TGT-03)', () => {
		const files = [
			makeFile('Proj/a.md', 200),
			makeFile('Proj/sub/b.md', 200),
			makeFile('Projects/c.md', 200),
			makeFile('Projects2/d.md', 200),
		];
		const app = makeMockApp(files, {});

		const res = resolveTargetFiles(
			app,
			{ ...DEFAULT_SCOPE, scopeMode: 'folder', folderPath: 'Proj', skipIfAlreadyHasTarget: false },
			'autolink',
			DEFAULT_OPTIONS,
		);

		expect(res.matched.map((f) => f.path)).toEqual(['Proj/a.md', 'Proj/sub/b.md']);
		expect(res.skippedCount).toBe(2);
	});

	it('tagFilter는 # 유무와 무관하게 프론트매터·인라인·하위 태그를 동일하게 매칭한다(TGT-04)', () => {
		const files = [
			makeFile('fm.md', 200),
			makeFile('inline.md', 200),
			makeFile('nested.md', 200),
			makeFile('other.md', 200),
		];
		const app = makeMockApp(files, {
			'fm.md': { frontmatter: { tags: ['meeting'] } },
			'inline.md': { tags: [{ tag: '#meeting' }] },
			'nested.md': { frontmatter: { tags: ['meeting/weekly'] } },
			'other.md': { frontmatter: { tags: ['project'] } },
		});

		const withHash = resolveTargetFiles(
			app,
			{ ...DEFAULT_SCOPE, tagFilter: '#meeting', skipIfAlreadyHasTarget: false },
			'autolink',
			DEFAULT_OPTIONS,
		);
		const withoutHash = resolveTargetFiles(
			app,
			{ ...DEFAULT_SCOPE, tagFilter: 'meeting', skipIfAlreadyHasTarget: false },
			'autolink',
			DEFAULT_OPTIONS,
		);

		const expected = ['fm.md', 'inline.md', 'nested.md'];
		expect(withHash.matched.map((f) => f.path)).toEqual(expected);
		expect(withoutHash.matched.map((f) => f.path)).toEqual(expected);
	});

	it('minContentLength=100 경계값 필터링이 정확히 동작한다(TGT-05)', () => {
		const files = [
			makeFile('below.md', 99),
			makeFile('exact.md', 100),
			makeFile('above.md', 250),
		];
		const app = makeMockApp(files, {});

		const res = resolveTargetFiles(
			app,
			{ ...DEFAULT_SCOPE, minContentLength: 100, skipIfAlreadyHasTarget: false },
			'autolink',
			DEFAULT_OPTIONS,
		);

		expect(res.matched.map((f) => f.path)).toEqual(['above.md', 'exact.md']);
		expect(res.skippedCount).toBe(1);
	});

	it('estimateBatchResources는 빈 배열·로컬 이동·1000건 이상 대량 배치의 토큰/시간을 정확히 추산한다(TGT-10)', () => {
		expect(estimateBatchResources([], 'frontmatter')).toEqual({
			estimatedTokens: 0,
			estimatedSeconds: 0,
		});

		const twoFiles = [makeFile('a.md', 500), makeFile('b.md', 500)];
		expect(estimateBatchResources(twoFiles, 'folder-move', 'openai', 'fixed').estimatedTokens).toBe(0);
		expect(estimateBatchResources(twoFiles, 'folder-move', 'openai', 'ai-route').estimatedTokens).toBeGreaterThan(0);

		const bulkFiles = Array.from({ length: 1050 }, (_, i) => makeFile(`bulk/note-${i}.md`, 1000));
		const bulkEst = estimateBatchResources(bulkFiles, 'frontmatter', 'openai');
		expect(Number.isFinite(bulkEst.estimatedTokens)).toBe(true);
		expect(bulkEst.estimatedTokens).toBeGreaterThan(100_000);
		expect(bulkEst.estimatedSeconds).toBe(Math.ceil(1050 * 1.2));
	});

	it('listVaultTags는 metadataCache.getTags() 및 파일 캐시 폴백에서 중복 없이 정렬된 태그를 수집한다', () => {
		const appWithGetTags = {
			vault: { getMarkdownFiles: () => [] },
			metadataCache: {
				getTags: () => ({ '#moc': 3, '#MOC': 1, '#project/alpha': 2, '#': 1 }),
			},
		} as unknown as App;

		expect(listVaultTags(appWithGetTags)).toEqual(['moc', 'project/alpha']);

		const files = [makeFile('a.md'), makeFile('b.md')];
		const appFallback = makeMockApp(files, {
			'a.md': { frontmatter: { tags: ['evergreen', '#Daily'] } },
			'b.md': { tags: [{ tag: '#daily' }, { tag: '#zettelkasten/idea' }] },
		});

		expect(listVaultTags(appFallback)).toEqual(['Daily', 'evergreen', 'zettelkasten/idea']);
	});

	it('resolveTargetFiles는 orphanFilter 지정 시에만 orphanPreferences의 제외 폴더·태그·무시 경로를 반영한다', () => {
		const files = [
			makeFile('Notes/keep.md', 200),
			makeFile('Drafts/tpl.md', 200),
			makeFile('Notes/tagged.md', 200),
			makeFile('Notes/ignored.md', 200),
			makeFile('Notes/sub/nested.md', 200),
		];
		const cacheMap: Record<string, { frontmatter?: Record<string, unknown>; tags?: { tag: string }[] }> = {
			'Notes/tagged.md': { frontmatter: { tags: ['moc'] } },
			'Notes/sub/nested.md': { tags: [{ tag: '#moc/sub' }] },
		};
		const app = {
			vault: {
				getMarkdownFiles: () => files,
				getAllLoadedFiles: () => files,
			},
			metadataCache: {
				resolvedLinks: {},
				getFileCache: (file: TFile) => cacheMap[file.path] ?? null,
			},
		} as unknown as App;

		const orphanPrefs = {
			ignoredPaths: ['Notes/ignored.md'],
			ignoredFolders: ['Drafts'],
			ignoredTags: ['moc'],
		};

		const orphanFiltered = resolveTargetFiles(
			app,
			{ ...DEFAULT_SCOPE, orphanFilter: 'isolated', skipIfAlreadyHasTarget: false },
			'autolink',
			DEFAULT_OPTIONS,
			[],
			orphanPrefs,
		);
		expect(orphanFiltered.matched.map((f) => f.path)).toEqual(['Notes/keep.md']);
		expect(orphanFiltered.skippedCount).toBe(4);

		const allNotes = resolveTargetFiles(
			app,
			{ ...DEFAULT_SCOPE, orphanFilter: 'all', skipIfAlreadyHasTarget: false },
			'autolink',
			DEFAULT_OPTIONS,
			[],
			orphanPrefs,
		);
		expect(allNotes.matched).toHaveLength(5);
	});

	it('listVaultFolders는 getAllLoadedFiles 폴백 시 중첩 경로의 모든 상위 폴더를 추출한다', () => {
		const files = [makeFile('A/B/note.md'), makeFile('Projects/sub/doc.md')];
		const app = makeMockApp(files, {});
		expect(listVaultFolders(app)).toEqual(['A', 'A/B', 'Projects', 'Projects/sub']);
	});

	it('scopeMode=folder일 때 folderPath가 비어 있거나 루트(/)이면 0건을 반환한다', () => {
		const files = [makeFile('Notes/a.md', 200), makeFile('root.md', 200)];
		const app = makeMockApp(files, {});

		const emptyRes = resolveTargetFiles(
			app,
			{ ...DEFAULT_SCOPE, scopeMode: 'folder', folderPath: '' },
			'autolink',
			DEFAULT_OPTIONS,
		);
		expect(emptyRes.matched).toHaveLength(0);
		expect(emptyRes.skippedCount).toBe(2);

		const rootRes = resolveTargetFiles(
			app,
			{ ...DEFAULT_SCOPE, scopeMode: 'folder', folderPath: '/' },
			'autolink',
			DEFAULT_OPTIONS,
		);
		expect(rootRes.matched).toHaveLength(0);
		expect(rootRes.skippedCount).toBe(2);
	});

	it('filterOutExistingSummaryCallouts는 mtime 캐시 히트 시 재읽기를 생략하고 mtime 변경 시 다시 읽는다', async () => {
		const f1 = Object.assign(makeFile('a.md', 100), { stat: { ctime: 0, mtime: 1000, size: 100 } });
		const f2 = Object.assign(makeFile('b.md', 100), { stat: { ctime: 0, mtime: 1000, size: 100 } });
		const contents: Record<string, string> = {
			'a.md': '> [!summary] 요약\n> 내용',
			'b.md': '일반 본문입니다.',
		};
		let readCount = 0;
		const app = {
			vault: {
				cachedRead: async (f: TFile) => {
					readCount++;
					return contents[f.path] ?? '';
				},
			},
		} as unknown as App;

		const cache = new Map<string, { mtime: number; hasCallout: boolean }>();
		const first = await filterOutExistingSummaryCallouts(app, [f1, f2], cache);
		expect(first.map((f) => f.path)).toEqual(['b.md']);
		expect(readCount).toBe(2);

		const second = await filterOutExistingSummaryCallouts(app, [f1, f2], cache);
		expect(second.map((f) => f.path)).toEqual(['b.md']);
		expect(readCount).toBe(2);

		// mtime이 변경되면 해당 파일만 다시 읽음
		f2.stat.mtime = 2000;
		contents['b.md'] = '> [!summary] 추가됨\n> 요약';
		const third = await filterOutExistingSummaryCallouts(app, [f1, f2], cache);
		expect(third).toHaveLength(0);
		expect(readCount).toBe(3);
	});

	it('frontmatter empty-only 스마트 스킵은 단수 tag 키와 본문 인라인 #태그를 건강검진과 동일하게 보유로 간주한다', () => {
		const files = [
			makeFile('Notes/missing.md', 10),
			makeFile('Notes/singular-tag.md', 10),
			makeFile('Notes/inline-tag.md', 10),
		];
		const app = makeMockApp(files, {
			'Notes/missing.md': { frontmatter: {} },
			'Notes/singular-tag.md': { frontmatter: { tag: 'solo' } },
			'Notes/inline-tag.md': { tags: [{ tag: '#inline' }] },
		});

		const res = resolveTargetFiles(
			app,
			{ ...DEFAULT_SCOPE, minContentLength: 0, skipIfAlreadyHasTarget: true },
			'frontmatter',
			{
				...DEFAULT_OPTIONS,
				fmMergeMode: 'empty-only',
				generateTags: true,
				generateDescription: false,
			},
		);

		expect(res.matched.map((f) => f.path)).toEqual(['Notes/missing.md']);
		expect(res.skippedCount).toBe(2);
	});

	it('applyHealthIgnoreRules가 true이면 orphanFilter=all에서도 건강검진 제외 폴더·태그를 필터링한다', () => {
		const files = [
			makeFile('Notes/keep.md', 100),
			makeFile('Drafts/ignored-folder.md', 100),
			makeFile('Notes/ignored-tag.md', 100),
		];
		const app = makeMockApp(files, {
			'Notes/keep.md': { frontmatter: {} },
			'Drafts/ignored-folder.md': { frontmatter: {} },
			'Notes/ignored-tag.md': { frontmatter: { tags: ['moc'] } },
		});
		const orphanPrefs = {
			ignoredPaths: [],
			ignoredFolders: ['Drafts'],
			ignoredTags: ['moc'],
		};

		const withIgnore = resolveTargetFiles(
			app,
			{
				...DEFAULT_SCOPE,
				orphanFilter: 'all',
				skipIfAlreadyHasTarget: false,
				applyHealthIgnoreRules: true,
			},
			'frontmatter',
			DEFAULT_OPTIONS,
			[],
			orphanPrefs,
		);
		expect(withIgnore.matched.map((f) => f.path)).toEqual(['Notes/keep.md']);
		expect(withIgnore.skippedCount).toBe(2);

		const withoutIgnore = resolveTargetFiles(
			app,
			{
				...DEFAULT_SCOPE,
				orphanFilter: 'all',
				skipIfAlreadyHasTarget: false,
				applyHealthIgnoreRules: false,
			},
			'frontmatter',
			DEFAULT_OPTIONS,
			[],
			orphanPrefs,
		);
		expect(withoutIgnore.matched).toHaveLength(3);

		// orphanFilter가 켜져 있어도 applyHealthIgnoreRules=false면 제외 폴더·태그 노트도 포함된다
		const orphanWithoutIgnore = resolveTargetFiles(
			app,
			{
				...DEFAULT_SCOPE,
				orphanFilter: 'isolated',
				skipIfAlreadyHasTarget: false,
				applyHealthIgnoreRules: false,
			},
			'frontmatter',
			DEFAULT_OPTIONS,
			[],
			orphanPrefs,
		);
		expect(orphanWithoutIgnore.matched).toHaveLength(3);
	});

	it('filterByMinBodyLength는 한글 3바이트 및 프론트매터를 제외한 본문 글자 수로 판정하고 mtime 캐시를 활용한다', async () => {
		const shortKoreanWithFm = Object.assign(makeFile('short-ko.md', 200), {
			stat: { ctime: 0, mtime: 1000, size: 200 },
		});
		const exactValid = Object.assign(makeFile('valid.md', 200), {
			stat: { ctime: 0, mtime: 1000, size: 200 },
		});
		const contents: Record<string, string> = {
			'short-ko.md': '---\ntitle: 테스트\ndescription: 아주 긴 프론트매터 메타데이터\n---\n한글 짧은 본문입니다.',
			'valid.md': '가'.repeat(50),
		};
		let readCount = 0;
		const app = {
			vault: {
				cachedRead: async (f: TFile) => {
					readCount++;
					return contents[f.path] ?? '';
				},
			},
		} as unknown as App;

		// minContentLength <= 0이면 읽지 않고 전체 반환
		const disabled = await filterByMinBodyLength(app, [shortKoreanWithFm, exactValid], 0);
		expect(disabled).toHaveLength(2);
		expect(readCount).toBe(0);

		const cache = new Map<string, { mtime: number; bodyLength: number }>();
		const first = await filterByMinBodyLength(app, [shortKoreanWithFm, exactValid], 50, cache);
		expect(first.map((f) => f.path)).toEqual(['valid.md']);
		expect(readCount).toBe(2);

		// 동일 mtime은 캐시 적중으로 재읽기 생략
		const second = await filterByMinBodyLength(app, [shortKoreanWithFm, exactValid], 50, cache);
		expect(second.map((f) => f.path)).toEqual(['valid.md']);
		expect(readCount).toBe(2);

		// mtime 변경 시 해당 파일만 재읽기
		shortKoreanWithFm.stat.mtime = 2000;
		contents['short-ko.md'] = `---\ntitle: 테스트\n---\n${'나'.repeat(55)}`;
		const third = await filterByMinBodyLength(app, [shortKoreanWithFm, exactValid], 50, cache);
		expect(third.map((f) => f.path)).toEqual(['short-ko.md', 'valid.md']);
		expect(readCount).toBe(3);
	});
});
