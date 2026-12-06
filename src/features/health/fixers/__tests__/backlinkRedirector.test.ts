import { describe, it, expect, vi } from 'vitest';
import { TFile, type App, type CachedMetadata } from 'obsidian';
import {
	extractHeadingsAndBlockIds,
	findCanvasBacklinkFiles,
	planCanvasBacklinkRedirect,
	planMarkdownBacklinkRedirect,
	stripSelfLinksInMergedNote,
} from '../backlinkRedirector';

function makeFile(path: string, ext = 'md'): TFile {
	const name = path.split('/').pop() ?? path;
	return Object.assign(new TFile(), {
		path,
		name,
		basename: name.replace(/\.[^.]+$/, ''),
		extension: ext,
		stat: { ctime: 1000, mtime: 1000, size: 100 },
	});
}

function makeRange(text: string, needle: string, fromIndex = 0) {
	const start = text.indexOf(needle, fromIndex);
	if (start < 0) throw new Error(`Needle not found: ${needle}`);
	const end = start + needle.length;
	return {
		start: { line: 0, col: 0, offset: start },
		end: { line: 0, col: 0, offset: end },
	};
}

describe('backlinkRedirector', () => {
	it('metadataCache 오프셋을 기반으로 [[B]], [[B|별칭]], ![[B]], [라벨](B.md)를 정확히 리다이렉트하고 코드블록과 동명 파일을 보호한다', () => {
		const keepFile = makeFile('Notes/Primary.md');
		const secondaryFile = makeFile('Folder1/Topic.md');
		const otherSameNameFile = makeFile('Folder2/Topic.md');
		const sourceFile = makeFile('Notes/Source.md');

		const rawContent = [
			'참고: [[Topic]] 그리고 [[Topic|표시명]].',
			'임베드: ![[Topic]]',
			'마크다운: [상세보기](Folder1/Topic.md)',
			'다른폴더 동명: [[Folder2/Topic]]',
			'```ts',
			'const x = "[[Topic]]";',
			'```',
			'인라인 `[[Topic]]` 유지',
		].join('\n');

		const cache: CachedMetadata = {
			links: [
				{
					link: 'Topic',
					original: '[[Topic]]',
					displayText: 'Topic',
					position: makeRange(rawContent, '[[Topic]]'),
				},
				{
					link: 'Topic',
					original: '[[Topic|표시명]]',
					displayText: '표시명',
					position: makeRange(rawContent, '[[Topic|표시명]]'),
				},
				{
					link: 'Folder1/Topic.md',
					original: '[상세보기](Folder1/Topic.md)',
					displayText: '상세보기',
					position: makeRange(rawContent, '[상세보기](Folder1/Topic.md)'),
				},
				{
					link: 'Folder2/Topic',
					original: '[[Folder2/Topic]]',
					displayText: 'Folder2/Topic',
					position: makeRange(rawContent, '[[Folder2/Topic]]'),
				},
			],
			embeds: [
				{
					link: 'Topic',
					original: '![[Topic]]',
					displayText: 'Topic',
					position: makeRange(rawContent, '![[Topic]]'),
				},
			],
		};

		const app = {
			vault: {
				getMarkdownFiles: () => [keepFile, secondaryFile, otherSameNameFile, sourceFile],
			},
			metadataCache: {
				getFileCache: (f: TFile) => (f.path === sourceFile.path ? cache : null),
				getFirstLinkpathDest: (linkpath: string) => {
					if (linkpath === 'Topic' || linkpath === 'Folder1/Topic.md') return secondaryFile;
					if (linkpath === 'Folder2/Topic') return otherSameNameFile;
					return null;
				},
			},
			fileManager: {
				generateMarkdownLink: vi.fn((file: TFile, _src: string, subpath?: string, alias?: string) => {
					const sub = subpath ?? '';
					return alias ? `[[${file.basename}${sub}|${alias}]]` : `[[${file.basename}${sub}]]`;
				}),
			},
		} as unknown as App;

		// 기본 모드: [[Topic]] -> [[Primary]], 별칭 [[Topic|표시명]] -> [[Primary|표시명]], 임베드 ! 유지
		const plan = planMarkdownBacklinkRedirect(app, sourceFile, rawContent, secondaryFile, keepFile, {
			targetHeadings: new Set(),
			targetBlockIds: new Set(),
			preserveContextAlias: false,
		});

		expect(plan.staleCacheSkipped).toBe(false);
		expect(plan.hasEmbed).toBe(true);
		expect(plan.replacedCount).toBe(4);
		expect(plan.updatedContent).toBe(
			[
				'참고: [[Primary]] 그리고 [[Primary|표시명]].',
				'임베드: ![[Primary]]',
				'마크다운: [[Primary|상세보기]]',
				'다른폴더 동명: [[Folder2/Topic]]',
				'```ts',
				'const x = "[[Topic]]";',
				'```',
				'인라인 `[[Topic]]` 유지',
			].join('\n'),
		);

		// preserveContextAlias: true 이면 bare [[Topic]]만 [[Primary|Topic]]으로 문맥 유지
		const aliasPlan = planMarkdownBacklinkRedirect(
			app,
			sourceFile,
			rawContent,
			secondaryFile,
			keepFile,
			{
				targetHeadings: new Set(),
				targetBlockIds: new Set(),
				preserveContextAlias: true,
			},
		);
		expect(aliasPlan.updatedContent).toContain('참고: [[Primary|Topic]] 그리고 [[Primary|표시명]].');
		expect(aliasPlan.updatedContent).toContain('임베드: ![[Primary]]');
	});

	it('#섹션과 #^블록ID가 병합본에 존재하면 유지하고, 소실된 경우 [[A]]로 폴백 후 경고를 기록한다', () => {
		const keepFile = makeFile('Notes/Primary.md');
		const secondaryFile = makeFile('Notes/Secondary.md');
		const sourceFile = makeFile('Notes/Ref.md');

		const anchors = extractHeadingsAndBlockIds(
			'# Primary\n## 살아있는 섹션\n본문 ^valid-id\n```\n## 코드안헤딩\n^code-id\n```',
		);
		expect(anchors.headings.has('살아있는 섹션')).toBe(true);
		expect(anchors.headings.has('코드안헤딩')).toBe(false);
		expect(anchors.blockIds.has('valid-id')).toBe(true);
		expect(anchors.blockIds.has('code-id')).toBe(false);

		const rawContent = [
			'유지헤딩: [[Secondary#살아있는 섹션]]',
			'소실헤딩: [[Secondary#사라진 섹션]]',
			'유지블록: [[Secondary#^valid-id]]',
			'소실블록: [[Secondary#^gone-id]]',
		].join('\n');

		const cache: CachedMetadata = {
			links: [
				{
					link: 'Secondary#살아있는 섹션',
					original: '[[Secondary#살아있는 섹션]]',
					position: makeRange(rawContent, '[[Secondary#살아있는 섹션]]'),
				},
				{
					link: 'Secondary#사라진 섹션',
					original: '[[Secondary#사라진 섹션]]',
					position: makeRange(rawContent, '[[Secondary#사라진 섹션]]'),
				},
				{
					link: 'Secondary#^valid-id',
					original: '[[Secondary#^valid-id]]',
					position: makeRange(rawContent, '[[Secondary#^valid-id]]'),
				},
				{
					link: 'Secondary#^gone-id',
					original: '[[Secondary#^gone-id]]',
					position: makeRange(rawContent, '[[Secondary#^gone-id]]'),
				},
			],
		};

		const app = {
			vault: { getMarkdownFiles: () => [keepFile, secondaryFile, sourceFile] },
			metadataCache: {
				getFileCache: () => cache,
				getFirstLinkpathDest: () => secondaryFile,
			},
			fileManager: {
				generateMarkdownLink: (file: TFile, _src: string, subpath?: string) =>
					`[[${file.basename}${subpath ?? ''}]]`,
			},
		} as unknown as App;

		const plan = planMarkdownBacklinkRedirect(app, sourceFile, rawContent, secondaryFile, keepFile, {
			targetHeadings: anchors.headings,
			targetBlockIds: anchors.blockIds,
		});

		expect(plan.lostSubpaths).toEqual(['#사라진 섹션', '#^gone-id']);
		expect(plan.updatedContent).toBe(
			[
				'유지헤딩: [[Primary#살아있는 섹션]]',
				'소실헤딩: [[Primary]]',
				'유지블록: [[Primary#^valid-id]]',
				'소실블록: [[Primary]]',
			].join('\n'),
		);
	});

	it('frontmatterLinks를 YAML 따옴표·구조를 유지하며 치환하고 본문 오프셋과 동시 적용해도 밀리지 않는다', () => {
		const keepFile = makeFile('Notes/Primary.md');
		const secondaryFile = makeFile('Notes/Secondary.md');
		const sourceFile = makeFile('Notes/MetaRef.md');

		const rawContent = [
			'---',
			'ref: "[[Secondary]]"',
			'related:',
			'  - "[[Secondary|참고]]"',
			'---',
			'본문 링크 [[Secondary]] 끝.',
		].join('\n');

		const cache: CachedMetadata = {
			links: [
				{
					link: 'Secondary',
					original: '[[Secondary]]',
					position: makeRange(rawContent, '[[Secondary]]', rawContent.indexOf('본문 링크')),
				},
			],
			frontmatterLinks: [
				{ key: 'ref', link: 'Secondary', original: '[[Secondary]]' },
				{ key: 'related.0', link: 'Secondary', original: '[[Secondary|참고]]', displayText: '참고' },
			],
		};

		const app = {
			vault: { getMarkdownFiles: () => [keepFile, secondaryFile, sourceFile] },
			metadataCache: {
				getFileCache: () => cache,
				getFirstLinkpathDest: () => secondaryFile,
			},
			fileManager: {
				generateMarkdownLink: (file: TFile, _src: string, subpath?: string, alias?: string) =>
					alias ? `[[${file.basename}${subpath ?? ''}|${alias}]]` : `[[${file.basename}${subpath ?? ''}]]`,
			},
		} as unknown as App;

		const plan = planMarkdownBacklinkRedirect(app, sourceFile, rawContent, secondaryFile, keepFile, {
			targetHeadings: new Set(),
			targetBlockIds: new Set(),
		});

		expect(plan.replacedCount).toBe(3);
		expect(plan.updatedContent).toBe(
			[
				'---',
				'ref: "[[Primary]]"',
				'related:',
				'  - "[[Primary|참고]]"',
				'---',
				'본문 링크 [[Primary]] 끝.',
			].join('\n'),
		);
	});

	it('metadataCache 오프셋과 실제 디스크 원문이 불일치하면 치환을 중단하고 staleCacheSkipped를 반환한다', () => {
		const keepFile = makeFile('Notes/Primary.md');
		const secondaryFile = makeFile('Notes/Secondary.md');
		const sourceFile = makeFile('Notes/Stale.md');

		const rawContent = '앞에 추가된 텍스트 [[Secondary]]';
		const cache: CachedMetadata = {
			links: [
				{
					link: 'Secondary',
					original: '[[Secondary]]',
					position: { start: { line: 0, col: 0, offset: 0 }, end: { line: 0, col: 13, offset: 13 } },
				},
			],
		};

		const app = {
			vault: { getMarkdownFiles: () => [keepFile, secondaryFile, sourceFile] },
			metadataCache: {
				getFileCache: () => cache,
				getFirstLinkpathDest: () => secondaryFile,
			},
		} as unknown as App;

		const plan = planMarkdownBacklinkRedirect(app, sourceFile, rawContent, secondaryFile, keepFile, {
			targetHeadings: new Set(),
			targetBlockIds: new Set(),
		});

		expect(plan.staleCacheSkipped).toBe(true);
		expect(plan.replacedCount).toBe(0);
		expect(plan.updatedContent).toBe(rawContent);
	});

	it('.canvas 파일 내 file 노드를 탐색·리다이렉트하고 소실된 subpath를 정리한다', async () => {
		const canvasFile = makeFile('Boards/Project.canvas', 'canvas');
		const otherCanvas = makeFile('Boards/Other.canvas', 'canvas');
		const canvasJson = JSON.stringify(
			{
				nodes: [
					{ id: 'n1', type: 'file', file: 'Notes/Secondary.md', subpath: '#Missing' },
					{ id: 'n2', type: 'file', file: 'Notes/KeepMe.md' },
				],
				edges: [],
			},
			null,
			'\t',
		);

		const app = {
			vault: {
				getFiles: () => [canvasFile, otherCanvas],
				read: vi.fn(async (f: TFile) => (f === canvasFile ? canvasJson : '{"nodes":[]}')),
			},
		} as unknown as App;

		const found = await findCanvasBacklinkFiles(app, 'Notes/Secondary.md');
		expect(found).toHaveLength(1);
		expect(found[0].file.path).toBe('Boards/Project.canvas');

		const plan = planCanvasBacklinkRedirect(
			canvasFile.path,
			canvasJson,
			'Notes/Secondary.md',
			'Notes/Primary.md',
			{ targetHeadings: new Set(), targetBlockIds: new Set() },
		);

		expect(plan.isCanvas).toBe(true);
		expect(plan.replacedCount).toBe(1);
		expect(plan.lostSubpaths).toEqual(['#Missing']);
		const parsed = JSON.parse(plan.updatedContent) as { nodes: Array<Record<string, unknown>> };
		expect(parsed.nodes[0].file).toBe('Notes/Primary.md');
		expect(parsed.nodes[0].subpath).toBeUndefined();
		expect(parsed.nodes[1].file).toBe('Notes/KeepMe.md');
	});

	it('stripSelfLinksInMergedNote는 코드블록을 보존하면서 A/B 자기 링크를 일반 텍스트로 정리한다', () => {
		const keepFile = makeFile('Notes/Primary.md');
		const secondaryFile = makeFile('Notes/Secondary.md');

		const body = [
			'자세한 내용은 [[Secondary]] 및 [[Primary|기본 노트]] 참고.',
			'외부 [[Other]] 링크와 [문서](Notes/Secondary.md)도 확인.',
			'```md',
			'[[Secondary]] [[Primary]]',
			'```',
		].join('\n');

		const cleaned = stripSelfLinksInMergedNote(body, keepFile, secondaryFile);
		expect(cleaned).toBe(
			[
				'자세한 내용은 Secondary 및 기본 노트 참고.',
				'외부 [[Other]] 링크와 문서도 확인.',
				'```md',
				'[[Secondary]] [[Primary]]',
				'```',
			].join('\n'),
		);
	});
});
