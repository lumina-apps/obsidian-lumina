import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { TFile, type App, type CachedMetadata } from 'obsidian';
import type LuminaPlugin from '../../../../main';
import { createProvider } from '../../../../core/llm-providers';
import { DEFAULT_SETTINGS } from '../../../../core/settings/defaultSettings';
import { getBatchState, resetBatchStore } from '../../../../core/store/batchStore';
import {
	resetEntitlementState,
	setEntitlementState,
} from '../../../../core/store/entitlementStore';
import { restoreBatchSnapshots } from '../../../../core/vault/snapshotRollback';
import { t } from '../../../../shared/locales/helpers';
import {
	MAX_SAFE_MERGE_INPUT_CHARS,
	applyDuplicateMerge,
	proposeDuplicateMerge,
	recommendKeepSide,
} from '../duplicateMergeFixer';

vi.mock('../../../../core/llm-providers', () => ({
	createProvider: vi.fn(),
}));

function makeFile(path: string, mtime = 1000, ext = 'md', size = 200): TFile {
	const name = path.split('/').pop() ?? path;
	return Object.assign(new TFile(), {
		path,
		name,
		basename: name.replace(/\.[^.]+$/, ''),
		extension: ext,
		stat: { ctime: mtime, mtime, size },
	});
}

function makeRange(text: string, needle: string) {
	const start = text.indexOf(needle);
	if (start < 0) throw new Error(`Needle not found: ${needle}`);
	return {
		start: { line: 0, col: 0, offset: start },
		end: { line: 0, col: 0, offset: start + needle.length },
	};
}

function makePluginWithLlm(app: App): LuminaPlugin {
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
	return { app, settings } as unknown as LuminaPlugin;
}

describe('duplicateMergeFixer', () => {
	beforeEach(() => {
		resetBatchStore();
		resetEntitlementState();
		setEntitlementState({
			tier: 'pro',
			status: 'active',
			enabledFeatures: new Set(['vault-health']),
		});
		vi.clearAllMocks();
	});

	afterEach(() => {
		resetEntitlementState();
	});

	it('recommendKeepSide는 백링크 수 → 크기 → 수정일 순으로 유지 노트를 추천한다', () => {
		const app = {
			metadataCache: {
				resolvedLinks: {
					'Notes/Ref1.md': { 'Notes/B.md': 1 },
					'Notes/Ref2.md': { 'Notes/B.md': 1 },
					'Notes/Ref3.md': { 'Notes/A.md': 1 },
				},
			},
		} as unknown as App;

		const rec = recommendKeepSide(app, {
			id: 'pair',
			pathA: 'Notes/A.md',
			pathB: 'Notes/B.md',
			basenameA: 'A',
			basenameB: 'B',
			similarity: 0.92,
			sizeA: 5000,
			sizeB: 100,
			mtimeA: 2000,
			mtimeB: 1000,
		});

		expect(rec.recommendedSide).toBe('B');
		expect(rec.metricsA.backlinks).toBe(1);
		expect(rec.metricsB.backlinks).toBe(2);
	});

	it('LLM에는 순수 본문만 전달하고 프론트매터는 결정론적으로 병합하며 백링크·캔버스 영향 범위를 계산한다', async () => {
		const keepFile = makeFile('Notes/Primary.md');
		const archiveFile = makeFile('Notes/Copy.md');
		const refFile = makeFile('Notes/Index.md');

		const rawKeep = '---\ntags: [PKM]\ncreated: 2025-01-01\n---\n# Primary\nFact 1\nSee [[Copy]]';
		const rawArchive = '---\ntags: [pkm, Note]\nauthor: haein\n---\n# Copy\nFact 1\nFact 2\nSee [[Primary]]';
		const rawRef = 'Link: ![[Copy]]';

		const contents: Record<string, string> = {
			[keepFile.path]: rawKeep,
			[archiveFile.path]: rawArchive,
			[refFile.path]: rawRef,
		};
		const fileMap: Record<string, TFile> = {
			[keepFile.path]: keepFile,
			[archiveFile.path]: archiveFile,
			[refFile.path]: refFile,
		};

		const refCache: CachedMetadata = {
			embeds: [
				{
					link: 'Copy',
					original: '![[Copy]]',
					position: makeRange(rawRef, '![[Copy]]'),
				},
			],
		};

		const app = {
			vault: {
				getAbstractFileByPath: (p: string) => fileMap[p] ?? null,
				getFiles: () => [keepFile, archiveFile, refFile],
				getMarkdownFiles: () => [keepFile, archiveFile, refFile],
				read: vi.fn(async (f: TFile) => contents[f.path] ?? ''),
			},
			metadataCache: {
				resolvedLinks: {
					[refFile.path]: { [archiveFile.path]: 1 },
					[keepFile.path]: { [archiveFile.path]: 1 },
				},
				getFileCache: (f: TFile) => (f.path === refFile.path ? refCache : null),
				getFirstLinkpathDest: () => archiveFile,
			},
			fileManager: {
				generateMarkdownLink: (f: TFile) => `[[${f.basename}]]`,
			},
		} as unknown as App;

		const mockChat = vi.fn().mockResolvedValue({
			content: '```markdown\n---\ntags: [hallucinated]\n---\n# Primary\nFact 1\nFact 2\nSee [[Copy]]\n```',
			usage: { totalTokens: 120 },
			finishReason: 'stop',
		});
		vi.mocked(createProvider).mockReturnValue({ chat: mockChat } as never);

		const plugin = makePluginWithLlm(app);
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

		// 프롬프트에는 YAML 프론트매터가 제외된 순수 본문만 전달되어야 함
		const sentPrompt = String(mockChat.mock.calls[0][0][0].content);
		expect(sentPrompt).not.toContain('created: 2025-01-01');
		expect(sentPrompt).not.toContain('author: haein');

		// 최종 병합본에는 결정론적 프론트매터(tags 합집합 + Copy alias + B의 author)와 자기 링크 제거된 본문이 결합됨
		expect(proposal.mergedContent).toContain('created: 2025-01-01');
		expect(proposal.mergedContent).toContain('author: haein');
		expect(proposal.mergedContent).toContain('  - PKM');
		expect(proposal.mergedContent).toContain('  - Note');
		expect(proposal.mergedContent).toContain('  - Copy');
		expect(proposal.mergedContent).not.toContain('hallucinated');
		expect(proposal.mergedContent).toContain('See Copy');
		expect(proposal.mergedContent).not.toContain('[[Copy]]');

		expect(proposal.backlinkPaths).toEqual(['Notes/Index.md']);
		expect(proposal.affectedBacklinks).toEqual([
			{
				path: 'Notes/Index.md',
				isCanvas: false,
				replacedCount: 1,
				hasEmbed: true,
				lostSubpaths: [],
				staleCacheSkipped: false,
			},
		]);
		expect(proposal.baselineKeepRaw).toBe(rawKeep);
		expect(proposal.baselineArchiveRaw).toBe(rawArchive);
		expect(proposal.tokensUsed).toBe(120);
	});

	it('합산 본문이 안전 한도를 초과하거나 LLM 응답이 토큰 한도로 잘리면 초안 생성을 차단한다', async () => {
		const keepFile = makeFile('Notes/BigA.md');
		const archiveFile = makeFile('Notes/BigB.md');
		const huge = 'a'.repeat(MAX_SAFE_MERGE_INPUT_CHARS);

		const app = {
			vault: {
				getAbstractFileByPath: (p: string) =>
					p === keepFile.path ? keepFile : p === archiveFile.path ? archiveFile : null,
				read: vi.fn(async (f: TFile) => (f === keepFile ? huge : 'short')),
			},
		} as unknown as App;

		const plugin = makePluginWithLlm(app);
		const pair = {
			id: 'pair-big',
			pathA: keepFile.path,
			pathB: archiveFile.path,
			basenameA: 'BigA',
			basenameB: 'BigB',
			similarity: 0.9,
			sizeA: huge.length,
			sizeB: 5,
			mtimeA: 100,
			mtimeB: 100,
		};

		await expect(proposeDuplicateMerge(app, plugin, pair, { keepSide: 'A' })).rejects.toThrow();

		// 6,000자 초과 정상 크기(8,000자) 노트에서도 잘라내지 않고 전송하되 finishReason=length이면 거부
		const medium = 'b'.repeat(8000);
		(app.vault.read as ReturnType<typeof vi.fn>).mockImplementation(async (f: TFile) =>
			f === keepFile ? medium : 'part2',
		);
		const mockChat = vi.fn().mockResolvedValue({
			content: '# Truncated',
			usage: { totalTokens: 50 },
			finishReason: 'length',
		});
		vi.mocked(createProvider).mockReturnValue({ chat: mockChat } as never);

		await expect(proposeDuplicateMerge(app, plugin, pair, { keepSide: 'A' })).rejects.toThrow();
		const sentPrompt = String(mockChat.mock.calls[0][0][0].content);
		expect(sentPrompt).toContain(medium);
	});

	it('위험한 아카이브 폴더(.obsidian 등)를 차단하고, 정상 적용 시 [유지본 수정→백링크 이전→아카이브 이동(vault.rename)] 순서와 역순 복합 롤백을 보장한다', async () => {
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

		const vaultRename = vi.fn(async (f: TFile, nextPath: string) => {
			opOrder.push(`vault.rename:${f.path}->${nextPath}`);
			const oldPath = f.path;
			const oldContent = contents[oldPath];
			delete fileMap[oldPath];
			delete contents[oldPath];
			f.path = nextPath;
			fileMap[nextPath] = f;
			contents[nextPath] = oldContent;
		});

		const app = {
			vault: {
				configDir: '.obsidian',
				getFiles: () => Object.values(fileMap),
				getMarkdownFiles: () => Object.values(fileMap),
				getAbstractFileByPath: (p: string) => fileMap[p] ?? null,
				getFolderByPath: () => ({}),
				createFolder: vi.fn(async () => undefined),
				read: vi.fn(async (f: TFile) => contents[f.path] ?? ''),
				modify: vi.fn(async (f: TFile, next: string) => {
					opOrder.push(`modify:${f.path}`);
					contents[f.path] = next;
				}),
				rename: vaultRename,
			},
			fileManager: {
				renameFile: vi.fn(),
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
				baselineArchiveRaw: origArchive,
				mergedContent: '# Primary\nMerged',
				diffLines: [],
				backlinkPaths: [refFile.path],
				tokensUsed: 100,
			},
			{ actionLabel: 'Merge Primary & Copy' },
		);

		expect(res.migratedBacklinks).toBe(1);
		expect(res.movedToPath).toBe('Archive/Duplicates/Copy.md');
		expect(res.trashed).toBe(false);
		expect(contents[keepFile.path]).toBe('# Primary\nMerged');
		expect(contents[refFile.path]).toBe('See [[Primary]] and [[Primary#Part]].\n');
		// 아카이브 이동은 반드시 유지본 수정 및 백링크 이전 이후에 vault.rename으로 실행되어야 함
		expect(opOrder).toEqual([
			'modify:Notes/Primary.md',
			'modify:Notes/Index.md',
			'vault.rename:Notes/Copy.md->Archive/Duplicates/Copy.md',
		]);
		expect(app.fileManager.renameFile).not.toHaveBeenCalled();

		// 역순 복합 롤백 검증: 3개 파일 모두 원본 상태·경로로 복원되고 skipLinkUpdateOnRollback으로 vault.rename 사용
		const hist = getBatchState().history;
		expect(hist).toHaveLength(1);
		expect(hist[0].snapshots[2].skipLinkUpdateOnRollback).toBe(true);
		const restored = await restoreBatchSnapshots(app, hist[0].snapshots, new Set(), vi.fn());
		expect(restored).toBe(3);
		expect(app.fileManager.renameFile).not.toHaveBeenCalled();
		expect(fileMap['Notes/Copy.md']).toBeDefined();
		expect(fileMap['Archive/Duplicates/Copy.md']).toBeUndefined();
		expect(contents['Notes/Primary.md']).toBe(origKeep);
		expect(contents['Notes/Index.md']).toBe(origRef);
		expect(contents['Notes/Copy.md']).toBe(origArchive);
	});

	it('검수 중 A 또는 B가 외부 수정되면 Stale Check가 파일 수정 0건으로 즉시 중단한다', async () => {
		const keepFile = makeFile('Notes/Primary.md');
		const archiveFile = makeFile('Notes/Copy.md');
		const contents: Record<string, string> = {
			[keepFile.path]: 'edited externally',
			[archiveFile.path]: 'original copy',
		};
		const modifySpy = vi.fn();

		const app = {
			vault: {
				configDir: '.obsidian',
				getAbstractFileByPath: (p: string) =>
					p === keepFile.path ? keepFile : p === archiveFile.path ? archiveFile : null,
				read: vi.fn(async (f: TFile) => contents[f.path] ?? ''),
				modify: modifySpy,
			},
		} as unknown as App;

		await expect(
			applyDuplicateMerge(
				app,
				{
					pairId: 'pair-stale',
					keepPath: keepFile.path,
					archivePath: archiveFile.path,
					archiveFolder: 'Archive/Duplicates',
					originalKeepContent: 'original primary',
					baselineKeepRaw: 'original primary',
					baselineArchiveRaw: 'original copy',
					mergedContent: 'merged',
					diffLines: [],
					backlinkPaths: [],
					tokensUsed: 10,
				},
				{ actionLabel: 'Merge' },
			),
		).rejects.toThrow();

		expect(modifySpy).not.toHaveBeenCalled();
		expect(getBatchState().history).toHaveLength(0);
	});

	it('Step 2 또는 Step 3 도중 예외가 발생하면 그 시점까지 쌓인 스냅샷만 즉시 보상 롤백하고 히스토리를 남기지 않는다', async () => {
		const keepFile = makeFile('Notes/Primary.md');
		const archiveFile = makeFile('Notes/Copy.md');
		const refFile = makeFile('Notes/Index.md');

		const fileMap: Record<string, TFile> = {
			[keepFile.path]: keepFile,
			[archiveFile.path]: archiveFile,
			[refFile.path]: refFile,
		};
		const contents: Record<string, string> = {
			[keepFile.path]: 'orig keep',
			[archiveFile.path]: 'orig copy',
			[refFile.path]: 'See [[Copy]]',
		};

		const app = {
			vault: {
				configDir: '.obsidian',
				getFiles: () => Object.values(fileMap),
				getMarkdownFiles: () => Object.values(fileMap),
				getAbstractFileByPath: (p: string) => fileMap[p] ?? null,
				getFolderByPath: () => ({}),
				createFolder: vi.fn(async () => undefined),
				read: vi.fn(async (f: TFile) => contents[f.path] ?? ''),
				modify: vi.fn(async (f: TFile, next: string) => {
					contents[f.path] = next;
				}),
				rename: vi.fn(async () => {
					throw new Error('Disk locked during archive move');
				}),
			},
			fileManager: {
				renameFile: vi.fn(),
				trashFile: vi.fn(),
			},
		} as unknown as App;

		await expect(
			applyDuplicateMerge(
				app,
				{
					pairId: 'pair-fail-step3',
					keepPath: keepFile.path,
					archivePath: archiveFile.path,
					archiveFolder: 'Archive/Duplicates',
					originalKeepContent: 'orig keep',
					baselineKeepRaw: 'orig keep',
					baselineArchiveRaw: 'orig copy',
					mergedContent: 'merged keep',
					diffLines: [],
					backlinkPaths: [refFile.path],
					tokensUsed: 10,
				},
				{ actionLabel: 'Merge' },
			),
		).rejects.toThrow(/Disk locked/);

		// Step 1, Step 2 변경이 모두 원상 복구되고 히스토리는 비어 있어야 함
		expect(contents[keepFile.path]).toBe('orig keep');
		expect(contents[refFile.path]).toBe('See [[Copy]]');
		expect(getBatchState().history).toHaveLength(0);
	});

	it('cleanupMode=trash 및 .canvas 백링크 리다이렉트를 적용하고 역순 롤백으로 캔버스와 휴지통 파일을 원복한다', async () => {
		const keepFile = makeFile('Notes/Primary.md');
		const archiveFile = makeFile('Notes/Copy.md');
		const canvasFile = makeFile('Boards/Map.canvas', 1000, 'canvas');

		const origKeep = '# Primary';
		const origArchive = '# Copy';
		const origCanvas = JSON.stringify({
			nodes: [{ id: 'n1', type: 'file', file: 'Notes/Copy.md' }],
		});

		const fileMap: Record<string, TFile> = {
			[keepFile.path]: keepFile,
			[archiveFile.path]: archiveFile,
			[canvasFile.path]: canvasFile,
		};
		const contents: Record<string, string> = {
			[keepFile.path]: origKeep,
			[archiveFile.path]: origArchive,
			[canvasFile.path]: origCanvas,
		};

		const app = {
			vault: {
				configDir: '.obsidian',
				getFiles: () => Object.values(fileMap),
				getMarkdownFiles: () => [keepFile, archiveFile],
				getAbstractFileByPath: (p: string) => fileMap[p] ?? null,
				getFolderByPath: () => ({}),
				createFolder: vi.fn(async () => undefined),
				read: vi.fn(async (f: TFile) => contents[f.path] ?? ''),
				modify: vi.fn(async (f: TFile, next: string) => {
					contents[f.path] = next;
				}),
				create: vi.fn(async (p: string, body: string) => {
					const created = makeFile(p);
					fileMap[p] = created;
					contents[p] = body;
					return created;
				}),
			},
			fileManager: {
				trashFile: vi.fn(async (f: TFile) => {
					delete fileMap[f.path];
					delete contents[f.path];
				}),
			},
		} as unknown as App;

		const res = await applyDuplicateMerge(
			app,
			{
				pairId: 'pair-trash-canvas',
				keepPath: keepFile.path,
				archivePath: archiveFile.path,
				archiveFolder: 'Archive/Duplicates',
				cleanupMode: 'trash',
				originalKeepContent: origKeep,
				baselineKeepRaw: origKeep,
				baselineArchiveRaw: origArchive,
				mergedContent: '# Primary\nMerged',
				diffLines: [],
				backlinkPaths: [canvasFile.path],
				tokensUsed: 50,
			},
			{ actionLabel: 'Merge & Trash' },
		);

		expect(res.trashed).toBe(true);
		expect(res.migratedBacklinks).toBe(1);
		expect(res.preservedBacklinks).toBe(0);
		expect(fileMap[archiveFile.path]).toBeUndefined();
		expect(JSON.parse(contents[canvasFile.path]).nodes[0].file).toBe('Notes/Primary.md');

		// 역순 롤백: Copy.md 재생성 → Map.canvas 복원 → Primary.md 복원
		const hist = getBatchState().history;
		expect(hist).toHaveLength(1);
		const restored = await restoreBatchSnapshots(app, hist[0].snapshots, new Set(), vi.fn());
		expect(restored).toBe(3);
		expect(fileMap[archiveFile.path]).toBeDefined();
		expect(contents[archiveFile.path]).toBe(origArchive);
		expect(contents[canvasFile.path]).toBe(origCanvas);
		expect(contents[keepFile.path]).toBe(origKeep);
	});

	it('파일명이 동일한 중복 노트를 아카이브 병합할 때는 아카이브 파일명에 _archived 접미사를 붙여 충돌을 막고 자동 유지 백링크 건수를 반환한다', async () => {
		const keepFile = makeFile('SharedNote.md');
		const archiveFile = makeFile('Sub/SharedNote.md');
		const refFile = makeFile('Sub/Index.md');

		const origKeep = '# SharedNote\nKeep body';
		const origArchive = '# SharedNote\nExtra body';
		const origRef = 'See [[SharedNote]] for details.\n';

		const fileMap: Record<string, TFile> = {
			[keepFile.path]: keepFile,
			[archiveFile.path]: archiveFile,
			[refFile.path]: refFile,
		};
		const contents: Record<string, string> = {
			[keepFile.path]: origKeep,
			[archiveFile.path]: origArchive,
			[refFile.path]: origRef,
		};

		const refCache: CachedMetadata = {
			links: [
				{
					link: 'SharedNote',
					original: '[[SharedNote]]',
					position: makeRange(origRef, '[[SharedNote]]'),
				},
			],
		};

		const vaultRename = vi.fn(async (f: TFile, nextPath: string) => {
			const oldPath = f.path;
			const oldContent = contents[oldPath];
			delete fileMap[oldPath];
			delete contents[oldPath];
			f.path = nextPath;
			f.name = nextPath.split('/').pop() ?? nextPath;
			f.basename = f.name.replace(/\.[^.]+$/, '');
			fileMap[nextPath] = f;
			contents[nextPath] = oldContent;
		});

		const app = {
			vault: {
				configDir: '.obsidian',
				getFiles: () => Object.values(fileMap),
				getMarkdownFiles: () => Object.values(fileMap),
				getAbstractFileByPath: (p: string) => fileMap[p] ?? null,
				getFolderByPath: () => ({}),
				createFolder: vi.fn(async () => undefined),
				read: vi.fn(async (f: TFile) => contents[f.path] ?? ''),
				modify: vi.fn(async (f: TFile, next: string) => {
					contents[f.path] = next;
				}),
				rename: vaultRename,
			},
			metadataCache: {
				resolvedLinks: {
					[refFile.path]: { [archiveFile.path]: 1 },
				},
				getFileCache: (f: TFile) => (f.path === refFile.path ? refCache : null),
				getFirstLinkpathDest: () => archiveFile,
			},
			fileManager: {
				generateMarkdownLink: (f: TFile) => `[[${f.basename}]]`,
				renameFile: vi.fn(),
				trashFile: vi.fn(),
			},
		} as unknown as App;

		const res = await applyDuplicateMerge(
			app,
			{
				pairId: 'pair-same-name',
				keepPath: keepFile.path,
				archivePath: archiveFile.path,
				archiveFolder: 'Archive/Duplicates',
				cleanupMode: 'archive',
				originalKeepContent: origKeep,
				baselineKeepRaw: origKeep,
				baselineArchiveRaw: origArchive,
				mergedContent: '# SharedNote\nMerged body',
				diffLines: [],
				backlinkPaths: [refFile.path],
				tokensUsed: 30,
			},
			{ actionLabel: 'Same-name merge' },
		);

		// 아카이브 파일명에 _archived 접미사가 붙어 볼트 내 동명 파일 충돌을 방지함
		expect(res.movedToPath).toBe('Archive/Duplicates/SharedNote_archived.md');
		expect(res.migratedBacklinks).toBe(0);
		expect(res.preservedBacklinks).toBe(1);
		expect(contents[refFile.path]).toBe(origRef);
		expect(fileMap['Archive/Duplicates/SharedNote_archived.md']).toBeDefined();

		// 롤백 시 _archived 경로에서 원래 경로(Sub/SharedNote.md)로 복구되어야 함
		const hist = getBatchState().history;
		expect(hist).toHaveLength(1);
		const restored = await restoreBatchSnapshots(app, hist[0].snapshots, new Set(), vi.fn());
		expect(restored).toBe(2);
		expect(fileMap['Sub/SharedNote.md']).toBeDefined();
		expect(fileMap['Archive/Duplicates/SharedNote_archived.md']).toBeUndefined();
		expect(contents['SharedNote.md']).toBe(origKeep);
	});

	it('무료(Free) 상태에서는 recommendKeepSide만 허용되고 proposeDuplicateMerge/applyDuplicateMerge는 차단된다', async () => {
		resetEntitlementState();
		const app = {
			metadataCache: { resolvedLinks: {} },
		} as unknown as App;
		const pair = {
			id: 'pair-free',
			pathA: 'Notes/A.md',
			pathB: 'Notes/B.md',
			basenameA: 'A',
			basenameB: 'B',
			similarity: 0.9,
			sizeA: 100,
			sizeB: 100,
			mtimeA: 1000,
			mtimeB: 1000,
		};

		// 무료 추천 지표 계산은 허용
		expect(recommendKeepSide(app, pair).recommendedSide).toBe('A');

		// Pro 치유 함수는 차단
		await expect(
			proposeDuplicateMerge(app, makePluginWithLlm(app), pair, { keepSide: 'A' }),
		).rejects.toThrow(t('vaultHealth.proLockedReason'));

		await expect(
			applyDuplicateMerge(
				app,
				{
					pairId: 'pair-free',
					keepPath: 'Notes/A.md',
					archivePath: 'Notes/B.md',
					archiveFolder: 'Archive/Duplicates',
					originalKeepContent: '',
					mergedContent: '',
					diffLines: [],
					backlinkPaths: [],
					tokensUsed: 0,
				},
				{ actionLabel: 'Merge' },
			),
		).rejects.toThrow(t('vaultHealth.proLockedReason'));
	});
});
