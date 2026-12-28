import { describe, it, expect, vi, beforeEach } from 'vitest';
import { TFile, type App } from 'obsidian';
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
	applyAiContextualLinkProposal,
	archiveOrphanFiles,
	createOrAppendOrphanMoc,
	insertOrphanWikiLink,
	proposeAiContextualLink,
	recordOrphanHistory,
	trashOrphanFiles,
} from '../orphanActionService';

vi.mock('../../../../core/llm-providers', () => ({
	createProvider: vi.fn(),
}));

function makeFile(path: string): TFile {
	const name = path.split('/').pop() ?? path;
	return Object.assign(new TFile(), {
		path,
		name,
		basename: name.replace(/\.md$/i, ''),
		extension: 'md',
		stat: { ctime: 0, mtime: 0, size: 100 },
	});
}

describe('orphanActionService', () => {
	let files: Record<string, TFile>;
	let contents: Record<string, string>;
	let mockApp: App;
	let mockPlugin: LuminaPlugin;

	beforeEach(() => {
		vi.clearAllMocks();
		resetBatchStore();
		resetEntitlementState();
		setEntitlementState({
			tier: 'pro',
			status: 'active',
			enabledFeatures: new Set(['vault-health']),
		});

		const f1 = makeFile('Inbox/idea.md');
		const f2 = makeFile('Projects/hub.md');
		files = {
			'Inbox/idea.md': f1,
			'Projects/hub.md': f2,
		};
		contents = {
			'Inbox/idea.md': '# Idea\n좋은 아이디어 메모입니다.\n',
			'Projects/hub.md': '# Hub\n프로젝트 허브 노트입니다.\n',
		};

		mockApp = {
			vault: {
				configDir: '.obsidian',
				getMarkdownFiles: () => Object.values(files),
				getAbstractFileByPath: (p: string) => files[p] ?? null,
				read: vi.fn(async (f: TFile) => contents[f.path] ?? ''),
				modify: vi.fn(async (f: TFile, next: string) => {
					contents[f.path] = next;
				}),
				create: vi.fn(async (p: string, next: string) => {
					const created = makeFile(p);
					files[p] = created;
					contents[p] = next;
					return created;
				}),
				createFolder: vi.fn(async () => undefined),
				trash: vi.fn(async (f: TFile) => {
					delete files[f.path];
					delete contents[f.path];
				}),
			},
			metadataCache: {
				getFileCache: () => ({ frontmatter: {} }),
			},
			fileManager: {
				renameFile: vi.fn(async (f: TFile, newPath: string) => {
					const old = f.path;
					contents[newPath] = contents[old];
					delete contents[old];
					delete files[old];
					f.path = newPath;
					f.name = newPath.split('/').pop() ?? newPath;
					f.basename = f.name.replace(/\.md$/i, '');
					files[newPath] = f;
				}),
				trashFile: vi.fn(async (f: TFile) => {
					delete files[f.path];
					delete contents[f.path];
				}),
			},
		} as unknown as App;

		const settings = JSON.parse(JSON.stringify(DEFAULT_SETTINGS)) as typeof DEFAULT_SETTINGS;
		settings.connections.providers = [
			{
				id: 'openai-1',
				type: 'openai',
				credential: 'key',
				availableModels: ['gpt-4o-mini'],
				isVerified: true,
			},
		];
		mockPlugin = { app: mockApp, settings } as unknown as LuminaPlugin;
	});

	it('insertOrphanWikiLink는 중복 없이 Related 섹션에 위키링크를 삽입하고 스냅샷을 반환한다', async () => {
		const res1 = await insertOrphanWikiLink(
			mockApp,
			files['Inbox/idea.md'],
			files['Projects/hub.md'],
			'from-orphan',
		);
		expect(res1.skipped).toBe(false);
		expect(contents['Inbox/idea.md']).toContain('## Related\n- [[hub]]');

		const res2 = await insertOrphanWikiLink(
			mockApp,
			files['Inbox/idea.md'],
			files['Projects/hub.md'],
			'from-orphan',
		);
		expect(res2.skipped).toBe(true);
	});

	it('archiveOrphanFiles와 trashOrphanFiles는 스냅샷과 함께 이동/휴지통 처리를 수행한다', async () => {
		const arc = await archiveOrphanFiles(
			mockApp,
			[files['Inbox/idea.md']],
			'Archive/Orphans',
		);
		expect(arc.movedCount).toBe(1);
		expect(files['Archive/Orphans/idea.md']).toBeDefined();
		expect(arc.snapshots[0].movedToPath).toBe('Archive/Orphans/idea.md');

		const trashedFile = files['Archive/Orphans/idea.md'];
		const trashed = await trashOrphanFiles(mockApp, [trashedFile]);
		expect(trashed.trashedCount).toBe(1);
		expect(trashed.snapshots[0].trashed).toBe(true);
		expect(mockApp.fileManager.trashFile).toHaveBeenCalledWith(trashedFile);
		expect(files['Archive/Orphans/idea.md']).toBeUndefined();

		recordOrphanHistory(trashed.snapshots, 'Trash 1 orphan');
		expect(getBatchState().history[0].source).toBe('orphan');
	});

	it('proposeAiContextualLink는 LLM의 anchorLine을 교체해 문맥 링크를 제안한다', async () => {
		const chatSpy = vi.fn().mockResolvedValue({
			content: JSON.stringify({
				anchorLine: '프로젝트 허브 노트입니다.',
				replacementLine: '프로젝트 허브 노트입니다. 세부 아이디어는 [[idea]]를 참고하세요.',
				reason: '관련 아이디어를 본문에 자연스럽게 연결',
			}),
			usage: { totalTokens: 42 },
		});
		vi.mocked(createProvider).mockReturnValue({
			chat: chatSpy,
		} as unknown as ReturnType<typeof createProvider>);

		const proposal = await proposeAiContextualLink(
			mockApp,
			mockPlugin,
			files['Inbox/idea.md'],
			files['Projects/hub.md'],
			'to-orphan',
		);
		expect(chatSpy).toHaveBeenCalledWith(
			expect.any(Array),
			expect.objectContaining({
				reasoning: { effort: 'off' },
				responseFormat: expect.objectContaining({
					type: 'json_schema',
					jsonSchema: expect.objectContaining({ name: 'orphan_contextual_link' }),
				}),
			}),
		);
		expect(proposal.modifiedFilePath).toBe('Projects/hub.md');
		expect(proposal.afterContent).toContain('[[idea]]');
		expect(proposal.tokensUsed).toBe(42);
	});

	it('createOrAppendOrphanMoc은 새 MOC 생성 후 재실행 시 누락 링크만 추가한다', async () => {
		const created = await createOrAppendOrphanMoc(
			mockApp,
			[files['Inbox/idea.md']],
			'MOCs/Orphans',
			'Orphan MOC',
			'folder',
		);
		expect(created.created).toBe(true);
		expect(created.addedCount).toBe(1);
		expect(created.snapshot).toEqual({
			path: 'MOCs/Orphans.md',
			originalRawContent: '',
			created: true,
		});
		expect(contents['MOCs/Orphans.md']).toContain('[[idea]]');

		const extra = makeFile('Inbox/second.md');
		files['Inbox/second.md'] = extra;
		contents['Inbox/second.md'] = '두 번째';

		const appended = await createOrAppendOrphanMoc(
			mockApp,
			[files['Inbox/idea.md'], extra],
			'MOCs/Orphans.md',
			'Orphan MOC',
			'folder',
		);
		expect(appended.created).toBe(false);
		expect(appended.addedCount).toBe(1);
		expect(contents['MOCs/Orphans.md']).toContain('[[second]]');

		// 신규 생성 스냅샷으로 롤백 시 새 MOC 파일이 휴지통으로 삭제되는지 검증
		const restored = await restoreBatchSnapshots(
			mockApp,
			[created.snapshot!],
			new Set(),
			vi.fn(),
		);
		expect(restored).toBe(1);
		expect(mockApp.fileManager.trashFile).toHaveBeenCalledTimes(1);
		expect(files['MOCs/Orphans.md']).toBeUndefined();
	});

	it('insertOrphanWikiLink는 to-orphan 방향, 기존 ## Related 섹션 삽입 및 중복 basename 경로 한정 링크를 지원한다', async () => {
		const dupIdea = makeFile('Archive/idea.md');
		files['Archive/idea.md'] = dupIdea;
		contents['Archive/idea.md'] = '# Duplicate Idea';
		contents['Projects/hub.md'] = '# Hub\n## Related\n- [[existing]]\n\n## Next Section\n내용';

		const res = await insertOrphanWikiLink(
			mockApp,
			files['Inbox/idea.md'],
			files['Projects/hub.md'],
			'to-orphan',
		);

		expect(res.skipped).toBe(false);
		expect(res.modifiedPath).toBe('Projects/hub.md');
		expect(contents['Projects/hub.md']).toContain('- [[existing]]\n- [[Inbox/idea|idea]]\n\n## Next Section');
	});

	it('proposeAiContextualLink는 이미 링크 시 0토큰 반환, 잘못된 LLM 응답 시 Related 폴백, applyAiContextualLinkProposal 예외·스냅샷을 검증한다', async () => {
		// 1) 이미 위키링크가 있는 경우 LLM 미호출
		contents['Inbox/idea.md'] = '이미 [[hub]]와 연결됨';
		const already = await proposeAiContextualLink(
			mockApp,
			mockPlugin,
			files['Inbox/idea.md'],
			files['Projects/hub.md'],
			'from-orphan',
		);
		expect(already.tokensUsed).toBe(0);
		expect(already.afterContent).toBe(already.beforeContent);
		expect(await applyAiContextualLinkProposal(mockApp, already)).toBeNull();

		// 2) LLM이 존재하지 않는 anchorLine 또는 링크 누락 응답 -> Related 폴백
		contents['Inbox/idea.md'] = '# Idea\n새 본문 줄입니다.';
		vi.mocked(createProvider).mockReturnValue({
			chat: vi.fn().mockResolvedValue({
				content: JSON.stringify({
					anchorLine: '존재하지 않는 줄',
					replacementLine: '링크가 빠진 줄',
					reason: '테스트',
				}),
				usage: { totalTokens: 12 },
			}),
		} as unknown as ReturnType<typeof createProvider>);

		const fallbackProp = await proposeAiContextualLink(
			mockApp,
			mockPlugin,
			files['Inbox/idea.md'],
			files['Projects/hub.md'],
			'from-orphan',
		);
		expect(fallbackProp.afterContent).toContain('## Related\n- [[hub]]');

		// 3) applyAiContextualLinkProposal 정상 반영 + 스냅샷 반환 + 파일 미존재 throw
		const snap = await applyAiContextualLinkProposal(mockApp, fallbackProp);
		expect(snap).toEqual({
			path: 'Inbox/idea.md',
			originalRawContent: '# Idea\n새 본문 줄입니다.',
		});
		expect(contents['Inbox/idea.md']).toContain('## Related\n- [[hub]]');

		await expect(
			applyAiContextualLinkProposal(mockApp, {
				...fallbackProp,
				modifiedFilePath: 'Missing/none.md',
			}),
		).rejects.toThrow('File not found: Missing/none.md');
	});

	it('applyAiContextualLinkProposal은 검수 중 파일이 외부에서 변경되면 HealthPreviewStaleError로 덮어쓰기를 차단한다', async () => {
		contents['Inbox/idea.md'] = '# Idea\n사용자가 검수 중 수정한 최신 본문';
		await expect(
			applyAiContextualLinkProposal(mockApp, {
				orphanPath: 'Inbox/idea.md',
				targetPath: 'Projects/hub.md',
				direction: 'from-orphan',
				modifiedFilePath: 'Inbox/idea.md',
				beforeContent: '# Idea\n원본 본문',
				afterContent: '# Idea\n원본 본문\n\n## Related\n- [[hub]]\n',
				reason: 'AI 제안',
				tokensUsed: 10,
			}),
		).rejects.toThrow(/External modification|외부/);
		expect(contents['Inbox/idea.md']).toBe('# Idea\n사용자가 검수 중 수정한 최신 본문');
		expect(mockApp.vault.modify).not.toHaveBeenCalled();
	});

	it('archiveOrphanFiles와 createOrAppendOrphanMoc은 잘못된 폴더·이미 위치한 파일·빈 입력을 안전하게 처리한다', async () => {
		// 잘못된 아카이브 경로 -> throw
		await expect(
			archiveOrphanFiles(mockApp, [files['Inbox/idea.md']], '.obsidian/secret'),
		).rejects.toThrow(/Invalid archive folder/);

		// 이미 같은 폴더에 있는 파일은 이동 스킵
		const sameFolder = await archiveOrphanFiles(mockApp, [files['Inbox/idea.md']], 'Inbox');
		expect(sameFolder.movedCount).toBe(0);

		// MOC 예외 입력들
		await expect(createOrAppendOrphanMoc(mockApp, [], 'MOC.md', 'Title')).rejects.toThrow(
			'At least one orphan note is required.',
		);
		await expect(
			createOrAppendOrphanMoc(mockApp, [files['Inbox/idea.md']], '   ', 'Title'),
		).rejects.toThrow('MOC path is required.');
		await expect(
			createOrAppendOrphanMoc(mockApp, [files['Inbox/idea.md']], '.obsidian/MOC.md', 'Title'),
		).rejects.toThrow(/Invalid MOC folder/);
	});

	it('무료(Free) 상태에서는 단일 노트 연결/아카이브/휴지통은 허용되고 다중 일괄 정리·AI 문맥 링크·MOC 편입은 차단된다', async () => {
		resetEntitlementState();

		// 1) 무료 단일 노트 위키링크 삽입, 단일 아카이브, 단일 휴지통은 허용
		const singleLink = await insertOrphanWikiLink(
			mockApp,
			files['Inbox/idea.md'],
			files['Projects/hub.md'],
			'from-orphan',
		);
		expect(singleLink.skipped).toBe(false);

		const singleArchive = await archiveOrphanFiles(
			mockApp,
			[files['Inbox/idea.md']],
			'Archive/Orphans',
		);
		expect(singleArchive.movedCount).toBe(1);

		const singleTrash = await trashOrphanFiles(mockApp, [files['Projects/hub.md']]);
		expect(singleTrash.trashedCount).toBe(1);

		// 2) 다중(>1) 일괄 아카이브/휴지통, AI 문맥 링크, MOC 편입은 차단
		await expect(
			archiveOrphanFiles(
				mockApp,
				[files['Inbox/idea.md'], files['Projects/hub.md']],
				'Archive/Orphans',
			),
		).rejects.toThrow(t('vaultHealth.proLockedReason'));

		await expect(
			trashOrphanFiles(mockApp, [files['Inbox/idea.md'], files['Projects/hub.md']]),
		).rejects.toThrow(t('vaultHealth.proLockedReason'));

		await expect(
			proposeAiContextualLink(
				mockApp,
				mockPlugin,
				files['Inbox/idea.md'],
				files['Projects/hub.md'],
				'from-orphan',
			),
		).rejects.toThrow(t('vaultHealth.proLockedReason'));

		await expect(
			applyAiContextualLinkProposal(mockApp, {
				orphanPath: 'Inbox/idea.md',
				targetPath: 'Projects/hub.md',
				direction: 'from-orphan',
				modifiedFilePath: 'Inbox/idea.md',
				beforeContent: 'a',
				afterContent: 'b',
				reason: 'r',
				tokensUsed: 0,
			}),
		).rejects.toThrow(t('vaultHealth.proLockedReason'));

		await expect(
			createOrAppendOrphanMoc(mockApp, [files['Inbox/idea.md']], 'MOCs/Orphan.md', 'Title'),
		).rejects.toThrow(t('vaultHealth.proLockedReason'));
	});
});
