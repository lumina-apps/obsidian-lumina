import { describe, it, expect, vi, beforeEach } from 'vitest';
import { TFile, type App } from 'obsidian';
import type LuminaPlugin from '../../../main';
import { createProvider } from '../../../core/llm-providers';
import { DEFAULT_SETTINGS } from '../../../core/settings/defaultSettings';
import type { BatchRecipeOptions } from '../../../shared/types/batch.types';
import { executeRecipeForFile } from '../recipes/batchRecipes';

vi.mock('../../../core/llm-providers', () => ({
	createProvider: vi.fn(),
}));

function makeFile(path: string, size = 400): TFile {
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

const BASE_OPTIONS: BatchRecipeOptions = {
	fmMergeMode: 'empty-only',
	generateTags: true,
	generateDescription: true,
	calloutTitle: '핵심 요약',
	customPrompt: '',
	customOutputMode: 'frontmatter-key',
	customFrontmatterKey: 'ai_summary',
	providerId: 'openai-1',
	modelId: 'gpt-4o-mini',
};

describe('batchRecipes Phase 1 보강 (FM·AL·SC·CP·EDGE)', () => {
	let filesContent: Record<string, string>;
	let fmCache: Record<string, Record<string, unknown>>;
	let allFiles: TFile[];
	let mockApp: App;
	let mockPlugin: LuminaPlugin;

	beforeEach(() => {
		vi.clearAllMocks();
		const noteA = makeFile('Notes/사과.md');
		const noteB = makeFile('Notes/옵시디언.md');
		allFiles = [noteA, noteB];
		filesContent = {
			'Notes/사과.md':
				'---\ntags:\n  - 기존태그\n---\n오늘 마당에서 옵시디언으로 정리하던 사과 노트를 다시 읽어보았다. 내용이 아주 유익했고 가을 수확 시기와 품종 비교 정보까지 잘 담겨 있었다.',
			'Notes/옵시디언.md': '옵시디언은 마크다운 기반의 지식 관리 도구이며 양방향 링크와 그래프 뷰 기능을 제공합니다.',
		};
		fmCache = {
			'Notes/사과.md': { tags: ['기존태그'] },
			'Notes/옵시디언.md': {},
		};

		mockApp = {
			vault: {
				getMarkdownFiles: () => allFiles,
				read: vi.fn(async (file: TFile) => filesContent[file.path] ?? ''),
			},
			metadataCache: {
				getFileCache: (file: TFile) => ({ frontmatter: fmCache[file.path] }),
			},
		} as unknown as App;

		const settings = JSON.parse(JSON.stringify(DEFAULT_SETTINGS)) as typeof DEFAULT_SETTINGS;
		settings.connections.providers = [
			{
				id: 'openai-1',
				type: 'openai',
				credential: 'sk-test',
				availableModels: ['gpt-4o-mini'],
				isVerified: true,
			},
		];

		mockPlugin = {
			app: mockApp,
			settings,
		} as unknown as LuminaPlugin;
	});

	it('FM-01/03/04/05/06: empty-only·overwrite·no-fields·too-short·already-filled 분기를 정확히 처리한다', async () => {
		const chatSpy = vi.fn().mockResolvedValue({
			content: '{"tags": ["신규태그", "추가태그"], "description": "새로 생성된 요약입니다."}',
			usage: { totalTokens: 60 },
		});
		vi.mocked(createProvider).mockReturnValue({
			chat: chatSpy,
		} as unknown as ReturnType<typeof createProvider>);

		const noFields = await executeRecipeForFile(mockApp, mockPlugin, allFiles[0], 'frontmatter', {
			...BASE_OPTIONS,
			generateTags: false,
			generateDescription: false,
		});
		expect(noFields).toEqual({ proposed: null, skipReason: 'no-fields-selected', tokensUsed: 0 });
		expect(chatSpy).not.toHaveBeenCalled();

		const shortFile = makeFile('Notes/short.md', 10);
		filesContent['Notes/short.md'] = '짧음';
		fmCache['Notes/short.md'] = {};
		const tooShort = await executeRecipeForFile(mockApp, mockPlugin, shortFile, 'frontmatter', BASE_OPTIONS, {
			minContentLength: 50,
		});
		expect(tooShort).toEqual({ proposed: null, skipReason: 'too-short', tokensUsed: 0 });
		expect(chatSpy).not.toHaveBeenCalled();

		// minContentLength=0이면 10자 미만(2자) 노트도 통과하고, 빈 본문만 too-short로 제외
		const allowShort = await executeRecipeForFile(mockApp, mockPlugin, shortFile, 'frontmatter', BASE_OPTIONS, {
			minContentLength: 0,
		});
		expect(allowShort.proposed).not.toBeNull();
		expect(chatSpy).toHaveBeenCalledTimes(1);
		chatSpy.mockClear();

		const emptyFile = makeFile('Notes/empty.md', 0);
		filesContent['Notes/empty.md'] = '---\ntitle: empty\n---\n   ';
		fmCache['Notes/empty.md'] = {};
		const emptySkip = await executeRecipeForFile(mockApp, mockPlugin, emptyFile, 'frontmatter', BASE_OPTIONS, {
			minContentLength: 0,
		});
		expect(emptySkip).toEqual({ proposed: null, skipReason: 'too-short', tokensUsed: 0 });
		expect(chatSpy).not.toHaveBeenCalled();

		fmCache['Notes/사과.md'] = { tags: ['기존태그'], description: '기존 설명' };
		const alreadyFilled = await executeRecipeForFile(mockApp, mockPlugin, allFiles[0], 'frontmatter', {
			...BASE_OPTIONS,
			fmMergeMode: 'empty-only',
		});
		expect(alreadyFilled).toEqual({ proposed: null, skipReason: 'already-filled', tokensUsed: 0 });
		expect(chatSpy).not.toHaveBeenCalled();

		fmCache['Notes/사과.md'] = { tags: ['기존태그'] };
		const emptyOnly = await executeRecipeForFile(mockApp, mockPlugin, allFiles[0], 'frontmatter', {
			...BASE_OPTIONS,
			fmMergeMode: 'empty-only',
		});
		expect(emptyOnly.proposed?.afterTags).toEqual(['기존태그']);
		expect(emptyOnly.proposed?.afterDescription).toBe('새로 생성된 요약입니다.');

		fmCache['Notes/사과.md'] = { tags: ['기존태그'], description: '기존 설명' };
		const overwrite = await executeRecipeForFile(mockApp, mockPlugin, allFiles[0], 'frontmatter', {
			...BASE_OPTIONS,
			fmMergeMode: 'overwrite',
		});
		expect(overwrite.proposed?.afterTags).toEqual(['신규태그', '추가태그']);
		expect(overwrite.proposed?.afterDescription).toBe('새로 생성된 요약입니다.');
	});

	it('FM-07/08/10: placeholder 반환 시 empty-generation 스킵, 비JSON 예외, 최대 3태그·3000자 절단을 검증한다', async () => {
		vi.mocked(createProvider).mockReturnValue({
			chat: vi.fn().mockResolvedValue({
				content: '{"tags": ["tag1", "tag2", "example"], "description": ""}',
				usage: { totalTokens: 30 },
			}),
		} as unknown as ReturnType<typeof createProvider>);

		const placeholderRes = await executeRecipeForFile(mockApp, mockPlugin, allFiles[1], 'frontmatter', BASE_OPTIONS);
		expect(placeholderRes.proposed).toBeNull();
		expect(placeholderRes.skipReason).toBe('empty-generation');

		vi.mocked(createProvider).mockReturnValue({
			chat: vi.fn().mockResolvedValue({
				content: 'plain text without json object',
				usage: { totalTokens: 15 },
			}),
		} as unknown as ReturnType<typeof createProvider>);
		await expect(
			executeRecipeForFile(mockApp, mockPlugin, allFiles[1], 'frontmatter', BASE_OPTIONS),
		).rejects.toThrow();

		const longNote = makeFile('Notes/long.md', 5000);
		filesContent['Notes/long.md'] = '가'.repeat(4500);
		fmCache['Notes/long.md'] = {};
		const chatSpy = vi.fn().mockResolvedValue({
			content: '{"tags": ["#하나", "#둘", "#셋", "#넷"], "description": "긴 노트 요약"}',
			usage: { totalTokens: 80 },
		});
		vi.mocked(createProvider).mockReturnValue({
			chat: chatSpy,
		} as unknown as ReturnType<typeof createProvider>);

		const longRes = await executeRecipeForFile(mockApp, mockPlugin, longNote, 'frontmatter', BASE_OPTIONS);
		expect(longRes.proposed?.afterTags).toEqual(['하나', '둘', '셋']);
		const sentPrompt = String(chatSpy.mock.calls[0]?.[0]?.[0]?.content ?? '');
		const contentSection = sentPrompt.split('Document Content:\n')[1] ?? '';
		expect(contentSection.length).toBeLessThanOrEqual(3000);
	});

	it('AL-02/03/04/05: 코드블록·인라인코드·기존 링크·URL 내부는 보호하고 별칭·자기 링크·대상 없음을 처리한다', async () => {
		const targetNote = makeFile('Notes/옵시디언.md');
		const aliasTarget = makeFile('Notes/지식관리.md');
		const sourceNote = makeFile('Notes/링크테스트.md');
		const emptyLinkNote = makeFile('Notes/무관노트.md');
		allFiles = [targetNote, aliasTarget, sourceNote, emptyLinkNote];

		fmCache['Notes/옵시디언.md'] = {};
		fmCache['Notes/지식관리.md'] = { aliases: ['세컨드브레인'] };
		fmCache['Notes/링크테스트.md'] = {};
		fmCache['Notes/무관노트.md'] = {};

		filesContent['Notes/링크테스트.md'] = [
			'링크테스트 자신의 제목은 링크되지 않아야 합니다.',
			'본문에서 세컨드브레인 개념을 활용합니다.',
			'기존 링크 [[옵시디언]] 은 중복 변환되지 않아야 합니다.',
			'인라인 코드 `옵시디언` 과 URL https://test.invalid/옵시디언 도 보호됩니다.',
			'```ts',
			'const appName = "옵시디언";',
			'```',
		].join('\n');
		filesContent['Notes/무관노트.md'] = '볼트 내 다른 노트 제목이 전혀 언급되지 않은 독립 메모입니다.';

		const res = await executeRecipeForFile(mockApp, mockPlugin, sourceNote, 'autolink', BASE_OPTIONS);
		expect(res.tokensUsed).toBe(0);
		expect(res.proposed?.kind).toBe('content');
		const after = res.proposed?.afterContent ?? '';
		expect(after).toContain('[[지식관리|세컨드브레인]]');
		expect(after).not.toContain('[[링크테스트]]');
		expect(after).toContain('기존 링크 [[옵시디언]] 은');
		expect(after).toContain('`옵시디언`');
		expect(after).toContain('https://test.invalid/옵시디언');
		expect(after).toContain('const appName = "옵시디언";');

		const noLinkRes = await executeRecipeForFile(mockApp, mockPlugin, emptyLinkNote, 'autolink', BASE_OPTIONS);
		expect(noLinkRes).toEqual({ proposed: null, skipReason: 'no-links', tokensUsed: 0 });
	});

	it('SC-03/EDGE-01: 기존 요약 콜아웃 보유 시 스킵하고, 손상된 YAML 헤더에서도 안전하게 본문을 보존한다', async () => {
		const chatSpy = vi.fn().mockResolvedValue({
			content: '요약 문장입니다.',
			usage: { totalTokens: 25 },
		});
		vi.mocked(createProvider).mockReturnValue({
			chat: chatSpy,
		} as unknown as ReturnType<typeof createProvider>);

		const hasCallout = makeFile('Notes/has-callout.md');
		filesContent['Notes/has-callout.md'] =
			'---\ntags:\n  - memo\n---\n> [!summary] 기존 요약\n> 이미 요약되어 있습니다.\n\n충분히 긴 본문 텍스트가 여기에 이어집니다. 최소 글자 수 기준을 넘깁니다.';
		const skipRes = await executeRecipeForFile(mockApp, mockPlugin, hasCallout, 'summary-callout', BASE_OPTIONS);
		expect(skipRes).toEqual({ proposed: null, skipReason: 'already-has-callout', tokensUsed: 0 });
		expect(chatSpy).not.toHaveBeenCalled();

		const malformed = makeFile('Notes/malformed.md');
		filesContent['Notes/malformed.md'] =
			'---\ntags: [unclosed\n본문이 이어지는 충분히 긴 마크다운 문서입니다. 최소 글자 수 기준을 여유 있게 초과합니다.';
		const malformedRes = await executeRecipeForFile(mockApp, mockPlugin, malformed, 'summary-callout', BASE_OPTIONS);
		expect(malformedRes.proposed?.kind).toBe('content');
		expect(malformedRes.proposed?.afterContent).toContain('> [!summary] 핵심 요약');
		expect(malformedRes.proposed?.afterContent).toContain('tags: [unclosed');
	});

	it('CP-01/03/04/06: 모든 변수 치환, append·replace(원본 보존) 및 빈 프롬프트 차단을 검증한다', async () => {
		await expect(
			executeRecipeForFile(mockApp, mockPlugin, allFiles[0], 'custom-prompt', {
				...BASE_OPTIONS,
				customPrompt: '   ',
			}),
		).rejects.toThrow('Custom prompt is empty.');

		const chatSpy = vi.fn().mockResolvedValue({
			content: '# 완전히 새로 작성된 본문\n핵심 정리입니다.',
			usage: { totalTokens: 90 },
		});
		vi.mocked(createProvider).mockReturnValue({
			chat: chatSpy,
		} as unknown as ReturnType<typeof createProvider>);

		const replaceRes = await executeRecipeForFile(mockApp, mockPlugin, allFiles[0], 'custom-prompt', {
			...BASE_OPTIONS,
			customPrompt: '제목={{title}}|폴더={{folder}}|FM={{frontmatter}}|본문={{content}}',
			customOutputMode: 'replace',
		});
		const sentPrompt = String(chatSpy.mock.calls[0]?.[0]?.[0]?.content ?? '');
		expect(sentPrompt).toContain('제목=사과');
		expect(sentPrompt).toContain('폴더=Notes');
		expect(sentPrompt).toContain('FM=---\ntags:\n  - 기존태그\n---');
		expect(sentPrompt).toContain('본문=오늘 마당에서');
		expect(replaceRes.proposed).toEqual({
			kind: 'content',
			beforeContent: filesContent['Notes/사과.md'],
			afterContent: '---\ntags:\n  - 기존태그\n---\n# 완전히 새로 작성된 본문\n핵심 정리입니다.\n',
			summaryText: 'replace',
		});

		const appendRes = await executeRecipeForFile(mockApp, mockPlugin, allFiles[0], 'custom-prompt', {
			...BASE_OPTIONS,
			customPrompt: '결론만 추가해줘',
			customOutputMode: 'append',
		});
		expect(appendRes.proposed?.kind).toBe('content');
		expect(appendRes.proposed?.afterContent?.startsWith(filesContent['Notes/사과.md'])).toBe(true);
		expect(appendRes.proposed?.afterContent).toContain('\n\n# 완전히 새로 작성된 본문');
	});

	it('CP-05: frontmatter-key 모드에서 customFrontmatterKey가 비어 있으면 기본 키 ai_summary로 안전하게 폴백한다', async () => {
		const chatSpy = vi.fn().mockResolvedValue({
			content: '자동 추출된 요약 값',
			usage: { totalTokens: 40 },
		});
		vi.mocked(createProvider).mockReturnValue({
			chat: chatSpy,
		} as unknown as ReturnType<typeof createProvider>);

		const res = await executeRecipeForFile(mockApp, mockPlugin, allFiles[0], 'custom-prompt', {
			...BASE_OPTIONS,
			customPrompt: '핵심만 요약해줘',
			customOutputMode: 'frontmatter-key',
			customFrontmatterKey: '   ',
		});

		expect(res.proposed).toEqual({
			kind: 'frontmatter',
			customFmKey: 'ai_summary',
			beforeCustomFmVal: '',
			afterCustomFmVal: '자동 추출된 요약 값',
			summaryText: 'ai_summary',
		});
	});

	it('EDGE-04: 유니코드 NFD/NFC 및 정규식 특수문자가 포함된 파일명에서도 autolink·custom-prompt가 안전하게 동작한다', async () => {
		const specialTarget = makeFile('Notes/C++ [2026] (가이드).md');
		const nfdName = '한글노트'.normalize('NFD');
		const sourceNote = makeFile(`Notes/${nfdName} (초안) & 메모.md`);
		allFiles = [specialTarget, sourceNote];
		fmCache[specialTarget.path] = {};
		fmCache[sourceNote.path] = {};
		filesContent[specialTarget.path] = 'C++ 가이드 본문입니다.';
		filesContent[sourceNote.path] =
			'이번 프로젝트에서는 C++ [2026] (가이드) 문서를 참고하여 아키텍처를 설계했습니다. 충분한 본문 길이를 유지합니다.';

		const autoLinkRes = await executeRecipeForFile(mockApp, mockPlugin, sourceNote, 'autolink', BASE_OPTIONS);
		expect(autoLinkRes.tokensUsed).toBe(0);
		if (autoLinkRes.proposed) {
			expect(autoLinkRes.proposed.kind).toBe('content');
		}

		const chatSpy = vi.fn().mockResolvedValue({
			content: '정리 완료',
			usage: { totalTokens: 25 },
		});
		vi.mocked(createProvider).mockReturnValue({
			chat: chatSpy,
		} as unknown as ReturnType<typeof createProvider>);

		const customRes = await executeRecipeForFile(mockApp, mockPlugin, sourceNote, 'custom-prompt', {
			...BASE_OPTIONS,
			customPrompt: '제목={{title}}, 폴더={{folder}}',
			customOutputMode: 'frontmatter-key',
			customFrontmatterKey: 'review_note',
		});
		const sentPrompt = String(chatSpy.mock.calls[0]?.[0]?.[0]?.content ?? '');
		expect(sentPrompt).toContain(`제목=${nfdName} (초안) & 메모`);
		expect(sentPrompt).toContain('폴더=Notes');
		expect(customRes.proposed?.afterCustomFmVal).toBe('정리 완료');
	});
});
