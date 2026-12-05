import { describe, it, expect, vi, beforeEach } from 'vitest';
import { TFile, type App } from 'obsidian';
import type LuminaPlugin from '../../../../main';
import { createProvider } from '../../../../core/llm-providers';
import { DEFAULT_SETTINGS } from '../../../../core/settings/defaultSettings';
import { getBatchState, resetBatchStore } from '../../../../core/store/batchStore';
import { restoreBatchSnapshots } from '../../../../core/vault/snapshotRollback';
import {
	applyDuplicateMerge,
	proposeDuplicateMerge,
} from '../duplicateMergeFixer';

vi.mock('../../../../core/llm-providers', () => ({
	createProvider: vi.fn(),
}));

function makeFile(path: string, mtime = 1000): TFile {
	const name = path.split('/').pop() ?? path;
	return Object.assign(new TFile(), {
		path,
		name,
		basename: name.replace(/\.md$/i, ''),
		extension: 'md',
		stat: { ctime: mtime, mtime, size: 200 },
	});
}

describe('duplicateMergeFixer', () => {
	beforeEach(() => {
		resetBatchStore();
		vi.clearAllMocks();
	});

	it('LLM으로 중복 노트 통합 초안을 생성하고 백링크 대상을 수집한다', async () => {
		const keepFile = makeFile('Notes/Primary.md');
		const archiveFile = makeFile('Notes/Copy.md');
		const refFile = makeFile('Notes/Index.md');

		const contents: Record<string, string> = {
			[keepFile.path]: '# Primary\nFact 1',
			[archiveFile.path]: '# Copy\nFact 1\nFact 2',
		};
		const fileMap: Record<string, TFile> = {
			[keepFile.path]: keepFile,
			[archiveFile.path]: archiveFile,
			[refFile.path]: refFile,
		};

		const app = {
			vault: {
				getAbstractFileByPath: (p: string) => fileMap[p] ?? null,
				read: vi.fn(async (f: TFile) => contents[f.path] ?? ''),
			},
			metadataCache: {
				resolvedLinks: {
					[refFile.path]: { [archiveFile.path]: 1 },
					[keepFile.path]: { [archiveFile.path]: 1 },
				},
			},
		} as unknown as App;

		const settings = JSON.parse(JSON.stringify(DEFAULT_SETTINGS)) as typeof DEFAULT_SETTINGS;
		settings.connections.providers = [
			{
				id: 'p1',
				type: 'openai',
				credential: 'sk-test',
				baseUrl: '',
				isVerified: true,
				availableModels: ['gpt-4o-mini'],
			},
		];
		settings.connections.taskProviderId = 'p1';
		settings.connections.taskModelId = 'gpt-4o-mini';

		const mockChat = vi.fn().mockResolvedValue({
			content: '```markdown\n# Primary\nFact 1\nFact 2\n```',
			usage: { totalTokens: 120 },
		});
		vi.mocked(createProvider).mockReturnValue({ chat: mockChat } as never);

		const plugin = { app, settings } as unknown as LuminaPlugin;
		const proposal = await proposeDuplicateMerge(
			app,
			plugin,
			{
				id: 'pair-1',
				pathA: keepFile.path,
				pathB: archiveFile.path,
				basenameA: 'Primary',
				basenameB: 'Copy',
				similarity: 0.94,
				sizeA: 200,
				sizeB: 200,
				mtimeA: 1000,
				mtimeB: 1000,
			},
			{ keepSide: 'A' },
		);

		expect(proposal.mergedContent).toBe('# Primary\nFact 1\nFact 2\n');
		expect(proposal.backlinkPaths).toEqual(['Notes/Index.md']);
		expect(proposal.tokensUsed).toBe(120);
	});

	it('위험한 아카이브 폴더(.obsidian 등)를 차단하고, 정상 적용 시 [유지본 수정→백링크 이전→아카이브 이동] 순서와 역순 복합 롤백을 보장한다', async () => {
		const keepFile = makeFile('Notes/Primary.md');
		const archiveFile = makeFile('Notes/Copy.md');
		const refFile = makeFile('Notes/Index.md');

		const fileMap: Record<string, TFile> = {
			[keepFile.path]: keepFile,
			[archiveFile.path]: archiveFile,
			[refFile.path]: refFile,
		};
		const origKeep = '# Primary\nOld';
		const origArchive = '# Copy\nExtra';
		const origRef = 'See [[Copy]] and [[Copy#Part]].\n';
		const contents: Record<string, string> = {
			[keepFile.path]: origKeep,
			[archiveFile.path]: origArchive,
			[refFile.path]: origRef,
		};
		const opOrder: string[] = [];

		const app = {
			vault: {
				configDir: '.obsidian',
				getMarkdownFiles: () => Object.values(fileMap),
				getAbstractFileByPath: (p: string) => fileMap[p] ?? null,
				getFolderByPath: () => ({}),
				createFolder: vi.fn(async () => undefined),
				read: vi.fn(async (f: TFile) => contents[f.path] ?? ''),
				modify: vi.fn(async (f: TFile, next: string) => {
					opOrder.push(`modify:${f.path}`);
					contents[f.path] = next;
				}),
			},
			fileManager: {
				renameFile: vi.fn(async (f: TFile, nextPath: string) => {
					opOrder.push(`rename:${f.path}->${nextPath}`);
					const oldPath = f.path;
					const oldContent = contents[oldPath];
					delete fileMap[oldPath];
					delete contents[oldPath];
					f.path = nextPath;
					fileMap[nextPath] = f;
					contents[nextPath] = oldContent;
				}),
				trashFile: vi.fn(),
			},
		} as unknown as App;

		await expect(
			applyDuplicateMerge(
				app,
				{
					pairId: 'pair-1',
					keepPath: keepFile.path,
					archivePath: archiveFile.path,
					archiveFolder: '.obsidian/bad',
					originalKeepContent: origKeep,
					mergedContent: '# Primary\nMerged',
					diffLines: [],
					backlinkPaths: [refFile.path],
					tokensUsed: 100,
				},
				{ actionLabel: 'Merge' },
			),
		).rejects.toThrow(/Invalid archive folder/);

		const res = await applyDuplicateMerge(
			app,
			{
				pairId: 'pair-1',
				keepPath: keepFile.path,
				archivePath: archiveFile.path,
				archiveFolder: 'Archive/Duplicates',
				originalKeepContent: origKeep,
				mergedContent: '# Primary\nMerged',
				diffLines: [],
				backlinkPaths: [refFile.path],
				tokensUsed: 100,
			},
			{ actionLabel: 'Merge Primary & Copy' },
		);

		expect(res.migratedBacklinks).toBe(1);
		expect(res.movedToPath).toBe('Archive/Duplicates/Copy.md');
		expect(contents[keepFile.path]).toBe('# Primary\nMerged');
		expect(contents[refFile.path]).toBe('See [[Primary]] and [[Primary#Part]].\n');
		// 아카이브 이동은 반드시 유지본 수정 및 백링크 이전 이후에 실행되어야 함
		expect(opOrder).toEqual([
			'modify:Notes/Primary.md',
			'modify:Notes/Index.md',
			'rename:Notes/Copy.md->Archive/Duplicates/Copy.md',
		]);

		// 역순 복합 롤백 검증: 3개 파일 모두 원본 상태·경로로 복원되어야 함
		const hist = getBatchState().history;
		expect(hist).toHaveLength(1);
		const restored = await restoreBatchSnapshots(app, hist[0].snapshots, new Set(), vi.fn());
		expect(restored).toBe(3);
		expect(fileMap['Notes/Copy.md']).toBeDefined();
		expect(fileMap['Archive/Duplicates/Copy.md']).toBeUndefined();
		expect(contents['Notes/Primary.md']).toBe(origKeep);
		expect(contents['Notes/Index.md']).toBe(origRef);
		expect(contents['Notes/Copy.md']).toBe(origArchive);
	});
});
