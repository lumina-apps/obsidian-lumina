import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { TFile, type App } from 'obsidian';
import type LuminaPlugin from '../../../main';
import { createProvider } from '../../../core/llm-providers';
import { DEFAULT_SETTINGS } from '../../../core/settings/defaultSettings';
import {
	addBatchHistoryEntry,
	batchQueueCounts,
	clearBatchQueue,
	getBatchState,
	patchBatchState,
	resetBatchStore,
	setBatchQueue,
	setBatchRecipeOptions,
	setBatchTargetFolder,
} from '../../../core/store/batchStore';
import { t } from '../../../shared/locales/helpers';
import {
	resetEntitlementState,
	setEntitlementState,
	setReleasedFeatures,
} from '../../../core/store/entitlementStore';
import { get } from 'svelte/store';
import { BatchStudioController, handleBatchProDowngrade } from '../batchController';

vi.mock('../../../core/llm-providers', () => ({
	createProvider: vi.fn(),
}));

function makeFile(path: string, size = 300): TFile {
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

describe('BatchStudioController', () => {
	let diskFiles: Record<string, string>;
	let fmStore: Record<string, Record<string, unknown>>;
	let fileObjs: Record<string, TFile>;
	let mockApp: App;
	let mockPlugin: LuminaPlugin;
	let controller: BatchStudioController;

	beforeEach(() => {
		vi.clearAllMocks();
		resetBatchStore();
		setEntitlementState({
			tier: 'pro',
			status: 'active',
			enabledFeatures: new Set(['batch-studio']),
		});

		const f1 = makeFile('a.md');
		const f2 = makeFile('b.md');
		fileObjs = { 'a.md': f1, 'b.md': f2 };
		diskFiles = {
			'a.md': '첫 번째 노트의 충분한 본문 텍스트입니다. 마크다운 테스트용 문서이며 최소 글자 수 기준을 여유 있게 넘깁니다.',
			'b.md': '두 번째 노트의 충분한 본문 텍스트입니다. 배치 테스트용 문서이며 프론트매터 일괄 생성 동작을 검증합니다.',
		};
		fmStore = {
			'a.md': {},
			'b.md': {},
		};

		mockApp = {
			vault: {
				configDir: '.obsidian',
				getMarkdownFiles: () => Object.values(fileObjs),
				getAbstractFileByPath: (path: string) => fileObjs[path] ?? null,
				read: vi.fn(async (file: TFile) => diskFiles[file.path] ?? ''),
				modify: vi.fn(async (file: TFile, content: string) => {
					diskFiles[file.path] = content;
				}),
				createFolder: vi.fn(async () => undefined),
			},
			metadataCache: {
				getFileCache: (file: TFile) => ({ frontmatter: fmStore[file.path] }),
			},
			fileManager: {
				renameFile: vi.fn(async (file: TFile, newPath: string) => {
					const oldPath = file.path;
					const content = diskFiles[oldPath];
					const fm = fmStore[oldPath];
					delete diskFiles[oldPath];
					delete fileObjs[oldPath];
					delete fmStore[oldPath];
					file.path = newPath;
					file.name = newPath.split('/').pop() ?? newPath;
					file.basename = file.name.replace(/\.md$/i, '');
					fileObjs[newPath] = file;
					diskFiles[newPath] = content;
					fmStore[newPath] = fm;
				}),
				processFrontMatter: vi.fn(
					async (file: TFile, cb: (fm: Record<string, unknown>) => void) => {
						const fm = { ...(fmStore[file.path] ?? {}) };
						cb(fm);
						fmStore[file.path] = fm;
						// 스냅샷 복원 테스트를 위해 파일 텍스트에도 YAML 반영 시뮬레이션
						const body = diskFiles[file.path].replace(/^---\n[\s\S]*?\n---\n/, '');
						diskFiles[file.path] = `---\ntags: ${JSON.stringify(fm.tags ?? [])}\ndescription: "${fm.description ?? ''}"\n---\n${body}`;
					},
				),
			},
		} as unknown as App;

		const settings = JSON.parse(JSON.stringify(DEFAULT_SETTINGS)) as typeof DEFAULT_SETTINGS;
		settings.connections.providers = [
			{
				id: 'google-1',
				type: 'google',
				credential: 'key',
				availableModels: ['gemini-2.5-flash'],
				isVerified: true,
			},
		];

		mockPlugin = {
			app: mockApp,
			settings,
		} as unknown as LuminaPlugin;

		controller = new BatchStudioController(mockPlugin, { rateLimitRetryWaitMs: 0 });
	});

	afterEach(() => {
		resetBatchStore();
		resetEntitlementState();
	});

	it('배치 실행 후 단건 수락(Auto-advance), 인라인 수정, 일괄 수락, 스냅샷 롤백이 순서대로 동작한다', async () => {
		vi.mocked(createProvider).mockReturnValue({
			chat: vi.fn().mockResolvedValue({
				content: '{"tags": ["노트", "자동화"], "description": "테스트 요약"}',
				usage: { inputTokens: 50, outputTokens: 20, totalTokens: 70 },
			}),
		} as unknown as ReturnType<typeof createProvider>);

		await controller.startBatch();

		let state = getBatchState();
		expect(state.runState).toBe('completed');
		expect(state.isConfigCollapsed).toBe(true);
		expect(state.queue).toHaveLength(2);
		expect(state.queue.every((q) => q.status === 'staged')).toBe(true);
		expect(state.selectedPath).toBe('a.md');

		// 1. 인라인 편집: a.md의 태그 수정 및 요약 수정
		controller.updateProposedFrontmatter('a.md', {
			afterTags: ['커스텀태그'],
			afterDescription: '수정된 요약',
		});

		// 2. 단건 수락 -> 파일 반영 후 다음 staged 항목(b.md)으로 자동 이동(Auto-advance)
		const appliedSingle = await controller.applySingleItem('a.md');
		expect(appliedSingle).toBe(true);
		expect(fmStore['a.md'].tags).toEqual(['커스텀태그']);
		expect(fmStore['a.md'].description).toBe('수정된 요약');

		state = getBatchState();
		expect(state.queue[0].status).toBe('applied');
		expect(state.selectedPath).toBe('b.md');

		// 3. 나머지 체크된 항목(b.md) 일괄 수락
		const appliedBatchCount = await controller.applyAllSelectedStaged();
		expect(appliedBatchCount).toBe(1);
		expect(fmStore['b.md'].tags).toEqual(['노트', '자동화']);

		state = getBatchState();
		expect(state.history).toHaveLength(1);
		expect(state.history[0].appliedCount).toBe(2);
		expect(state.history[0].snapshots).toHaveLength(2);

		// 4. 원클릭 배치 롤백으로 두 파일의 본문을 원래 상태로 복원
		const restoredCount = await controller.rollbackHistoryEntry(state.history[0].id);
		expect(restoredCount).toBe(2);
		expect(diskFiles['a.md']).toBe('첫 번째 노트의 충분한 본문 텍스트입니다. 마크다운 테스트용 문서이며 최소 글자 수 기준을 여유 있게 넘깁니다.');
		expect(diskFiles['b.md']).toBe('두 번째 노트의 충분한 본문 텍스트입니다. 배치 테스트용 문서이며 프론트매터 일괄 생성 동작을 검증합니다.');
		expect(getBatchState().history[0].rolledBack).toBe(true);
	});

	it('단건 거절(rejectSingleItem) 시 다음 staged 항목으로 포커스가 이동한다', async () => {
		vi.mocked(createProvider).mockReturnValue({
			chat: vi.fn().mockResolvedValue({
				content: '{"tags": ["테스트"], "description": "요약"}',
			}),
		} as unknown as ReturnType<typeof createProvider>);

		await controller.startBatch();
		expect(getBatchState().selectedPath).toBe('a.md');

		controller.rejectSingleItem('a.md');
		expect(getBatchState().queue[0].status).toBe('rejected');
		expect(getBatchState().selectedPath).toBe('b.md');
	});

	it('HTTP 429 Rate Limit 발생 시 자동 재시도하여 성공시킨다', async () => {
		const chatMock = vi
			.fn()
			.mockRejectedValueOnce(new Error('HTTP 429 Too Many Requests'))
			.mockResolvedValue({
				content: '{"tags": ["복구"], "description": "재시도 성공"}',
			});

		vi.mocked(createProvider).mockReturnValue({
			chat: chatMock,
		} as unknown as ReturnType<typeof createProvider>);

		await controller.startBatch();
		expect(chatMock).toHaveBeenCalledTimes(3); // a.md(429->성공) + b.md(성공)
		expect(getBatchState().queue.every((q) => q.status === 'staged')).toBe(true);
	});

	it('샘플 1개 테스트(runSampleTest)는 파일을 수정하지 않고 제안만 미리보기에 저장한다', async () => {
		vi.mocked(createProvider).mockReturnValue({
			chat: vi.fn().mockResolvedValue({
				content: '{"tags": ["샘플"], "description": "미리보기 요약"}',
			}),
		} as unknown as ReturnType<typeof createProvider>);

		patchBatchState({ sampleFilePath: 'a.md' });
		await controller.runSampleTest();

		const state = getBatchState();
		expect(state.sampleRunning).toBe(false);
		expect(state.sampleResult?.afterTags).toEqual(['샘플']);
		expect(mockApp.fileManager.processFrontMatter).not.toHaveBeenCalled();
	});

	it('배치 실행 중(running/paused)에는 setBatchTargetFolder가 기존 대상 폴더와 접힘 상태를 덮어쓰지 않는다', () => {
		patchBatchState({
			runState: 'running',
			isConfigCollapsed: true,
			scopeConfig: {
				scopeMode: 'folder',
				folderPath: 'ActiveFolder',
				tagFilter: '',
				skipIfAlreadyHasTarget: true,
				minContentLength: 50,
			},
		});

		const appliedWhileRunning = setBatchTargetFolder('OtherFolder');
		expect(appliedWhileRunning).toBe(false);
		expect(getBatchState().scopeConfig.folderPath).toBe('ActiveFolder');
		expect(getBatchState().isConfigCollapsed).toBe(true);

		patchBatchState({ runState: 'completed' });
		const appliedAfterDone = setBatchTargetFolder('OtherFolder');
		expect(appliedAfterDone).toBe(true);
		expect(getBatchState().scopeConfig.folderPath).toBe('OtherFolder');
		expect(getBatchState().isConfigCollapsed).toBe(false);
	});

	it('Freemium(무료 노출) 상태에서는 상위 5개만 처리되고 나머지는 locked, 커스텀 프롬프트는 차단되며 5개 한도 내 일괄 수락은 허용된다', async () => {
		resetEntitlementState();
		setReleasedFeatures(['batch-studio']);

		for (let i = 1; i <= 7; i++) {
			const p = `note-${i}.md`;
			fileObjs[p] = makeFile(p);
			diskFiles[p] = `${i}번째 노트의 충분한 본문 텍스트입니다. 무료 제한 테스트를 위한 마크다운 문서이며 최소 글자 수 기준을 여유 있게 넘깁니다.`;
			fmStore[p] = {};
		}
		delete fileObjs['a.md'];
		delete fileObjs['b.md'];

		const chatMock = vi.fn().mockResolvedValue({
			content: '{"tags": ["무료"], "description": "요약"}',
			usage: { inputTokens: 20, outputTokens: 10, totalTokens: 30 },
		});
		vi.mocked(createProvider).mockReturnValue({
			chat: chatMock,
		} as unknown as ReturnType<typeof createProvider>);

		// custom-prompt 레시피는 무료에서 차단되어야 함
		patchBatchState({ activeRecipeId: 'custom-prompt', recipeOptions: { ...getBatchState().recipeOptions, customPrompt: '요약해줘' } });
		await controller.startBatch();
		expect(chatMock).not.toHaveBeenCalled();

		// frontmatter 레시피로 시작하면 7개 중 상위 5개만 staged, 나머지 2개는 locked
		patchBatchState({ activeRecipeId: 'frontmatter' });
		await controller.startBatch();

		const state = getBatchState();
		expect(chatMock).toHaveBeenCalledTimes(5);
		expect(state.queue).toHaveLength(7);
		expect(state.queue.slice(0, 5).every((q) => q.status === 'staged')).toBe(true);
		expect(state.queue.slice(5).every((q) => q.status === 'locked' && !q.selected)).toBe(true);

		const counts = get(batchQueueCounts);
		expect(counts.total).toBe(5);
		expect(counts.done).toBe(5);
		expect(counts.locked).toBe(2);

		// 개별 수락 및 무료 한도(5건) 내 원클릭 일괄 수락은 모두 허용
		expect(await controller.applySingleItem('note-1.md')).toBe(true);
		expect(fmStore['note-1.md'].tags).toEqual(['무료']);
		expect(await controller.applyAllSelectedStaged()).toBe(4);
		expect(fmStore['note-2.md'].tags).toEqual(['무료']);
		expect(fmStore['note-5.md'].tags).toEqual(['무료']);
		expect(getBatchState().history).toHaveLength(1);
		expect(getBatchState().history[0].snapshots).toHaveLength(5);

		// 방어 검증: 무료 상태에서 staged 선택 항목이 5건을 초과하면 일괄 수락 차단
		setBatchQueue(
			Array.from({ length: 6 }, (_, idx) => ({
				path: `note-${idx + 1}.md`,
				basename: `note-${idx + 1}`,
				status: 'staged' as const,
				selected: true,
				proposed: {
					kind: 'frontmatter' as const,
					beforeTags: [],
					afterTags: ['무료'],
					beforeDescription: '',
					afterDescription: '요약',
				},
			})),
		);
		expect(await controller.applyAllSelectedStaged()).toBe(0);
	});

	it('수동 folder-move 레시피 실행, 이동 수락, 및 원래 경로로의 스냅샷 롤백이 정상 동작한다', async () => {
		patchBatchState({
			activeRecipeId: 'folder-move',
			recipeOptions: {
				...getBatchState().recipeOptions,
				moveConfig: {
					mode: 'fixed',
					fixedTargetFolder: 'Archive',
					tagMappings: [],
					aiCandidateFolders: [],
					fallbackFolder: '',
					conflictPolicy: 'rename-suffix',
					createFolderIfMissing: true,
				},
			},
		});

		await controller.startBatch();

		let state = getBatchState();
		expect(state.runState).toBe('completed');
		expect(state.queue).toHaveLength(2);
		expect(state.queue[0].proposed?.kind).toBe('move');
		expect(state.queue[0].proposed?.moveToPath).toBe('Archive/a.md');

		// a.md 단건 수락 -> Archive/a.md로 이동 및 이동 스냅샷 기록
		const applied = await controller.applySingleItem('a.md');
		expect(applied).toBe(true);
		expect(fileObjs['Archive/a.md']).toBeDefined();
		expect(fileObjs['a.md']).toBeUndefined();

		state = getBatchState();
		expect(state.history).toHaveLength(1);
		expect(state.history[0].snapshots[0].movedFromPath).toBe('a.md');
		expect(state.history[0].snapshots[0].movedToPath).toBe('Archive/a.md');

		// 롤백 시 Archive/a.md를 다시 원래 경로(a.md)로 복원
		const restored = await controller.rollbackHistoryEntry(state.history[0].id);
		expect(restored).toBe(1);
		expect(fileObjs['a.md']).toBeDefined();
		expect(fileObjs['Archive/a.md']).toBeUndefined();
	});

	it('휴지통(trashed) 스냅샷이 기록된 고아노트 히스토리를 롤백하면 원본 파일을 재생성한다', async () => {
		const { addBatchHistoryEntry } = await import('../../../core/store/batchStore');
		(mockApp.vault as unknown as { create: ReturnType<typeof vi.fn> }).create = vi.fn(
			async (p: string, content: string) => {
				const f = makeFile(p);
				fileObjs[p] = f;
				diskFiles[p] = content;
				return f;
			},
		);

		const originalText = diskFiles['a.md'];
		delete fileObjs['a.md'];
		delete diskFiles['a.md'];

		addBatchHistoryEntry({
			id: 'trash-1',
			timestamp: Date.now(),
			recipeId: 'autolink',
			appliedCount: 1,
			rolledBack: false,
			source: 'orphan',
			actionLabel: 'Trash 1 orphan',
			snapshots: [
				{
					path: 'a.md',
					originalRawContent: originalText,
					trashed: true,
				},
			],
		});

		const restored = await controller.rollbackHistoryEntry('trash-1');
		expect(restored).toBe(1);
		expect(fileObjs['a.md']).toBeDefined();
		expect(diskFiles['a.md']).toBe(originalText);
	});

	it('일시정지(pauseBatch)·재개(resumeBatch)·중단(cancelBatch) 시 대기 항목을 skipped로 처리하고 상태를 전이한다', async () => {
		let releaseFirstItem!: () => void;
		const firstItemGate = new Promise<void>((resolve) => {
			releaseFirstItem = resolve;
		});

		let callIdx = 0;
		vi.mocked(createProvider).mockReturnValue({
			chat: vi.fn().mockImplementation(async () => {
				callIdx++;
				if (callIdx === 1) {
					await firstItemGate;
				}
				return {
					content: '{"tags": ["진행"], "description": "요약"}',
					usage: { inputTokens: 10, outputTokens: 10, totalTokens: 20 },
				};
			}),
		} as unknown as ReturnType<typeof createProvider>);

		const batchPromise = controller.startBatch();
		await new Promise((r) => setTimeout(r, 15));
		expect(getBatchState().runState).toBe('running');

		// 일시정지 -> 재개
		controller.pauseBatch();
		expect(getBatchState().runState).toBe('paused');
		controller.resumeBatch();
		expect(getBatchState().runState).toBe('running');

		// 첫 항목 완료 전에 전체 중단 -> b.md는 queued/running에서 skipped로 전이
		controller.cancelBatch();
		releaseFirstItem();
		await batchPromise;

		const state = getBatchState();
		expect(state.runState).toBe('completed');
		const cancelledItem = state.queue.find((q) => q.path === 'b.md');
		expect(cancelledItem?.status).toBe('skipped');
		expect(cancelledItem?.cancelledByUser).toBe(true);
		// 중단된 미실행 항목은 done(처리됨) 수에 포함되지 않아야 함
		expect(get(batchQueueCounts).done).toBe(0);
	});

	it('retryFailedItems는 실패한 항목만 다시 대기열로 올려 재실행한다', async () => {
		const chatMock = vi
			.fn()
			.mockRejectedValueOnce(new Error('HTTP 500 Internal Error'))
			.mockResolvedValueOnce({
				content: '{"tags": ["ok"], "description": "성공"}',
			})
			.mockResolvedValueOnce({
				content: '{"tags": ["retry-ok"], "description": "재시도 성공"}',
			});

		vi.mocked(createProvider).mockReturnValue({
			chat: chatMock,
		} as unknown as ReturnType<typeof createProvider>);

		await controller.startBatch();
		expect(chatMock).toHaveBeenCalledTimes(2);
		expect(getBatchState().queue.find((q) => q.path === 'a.md')?.status).toBe('failed');
		expect(getBatchState().queue.find((q) => q.path === 'b.md')?.status).toBe('staged');

		await controller.retryFailedItems();
		expect(chatMock).toHaveBeenCalledTimes(3); // 실패했던 a.md 1건만 재호출
		expect(getBatchState().queue.find((q) => q.path === 'a.md')?.status).toBe('staged');
	});

	it('summary-callout, custom-prompt, autolink 레시피 적용·스냅샷 롤백 및 이중 롤백 방지를 검증한다', async () => {
		// 1) summary-callout 실행 및 적용
		vi.mocked(createProvider).mockReturnValue({
			chat: vi.fn().mockResolvedValue({
				content: '핵심 내용 한 줄 요약입니다.',
				usage: { inputTokens: 20, outputTokens: 15, totalTokens: 35 },
			}),
		} as unknown as ReturnType<typeof createProvider>);

		patchBatchState({ activeRecipeId: 'summary-callout' });
		await controller.startBatch();
		expect(getBatchState().queue[0].status).toBe('staged');
		expect(await controller.applySingleItem('a.md')).toBe(true);
		expect(diskFiles['a.md']).toContain('> [!summary] Summary');

		const summaryHistoryId = getBatchState().history[0].id;
		expect(await controller.rollbackHistoryEntry(summaryHistoryId)).toBe(1);
		// 이미 롤백된 히스토리 재호출 시 0 반환 (이중 롤백 방지)
		expect(await controller.rollbackHistoryEntry(summaryHistoryId)).toBe(0);

		// 2) custom-prompt (prepend 모드) 실행 및 적용
		resetBatchStore();
		diskFiles['a.md'] = '첫 번째 노트의 충분한 본문 텍스트입니다. 마크다운 테스트용 문서이며 최소 글자 수 기준을 여유 있게 넘깁니다.';
		patchBatchState({
			activeRecipeId: 'custom-prompt',
			recipeOptions: {
				...getBatchState().recipeOptions,
				customPrompt: '핵심만 적으세요',
				customOutputMode: 'prepend',
			},
		});
		await controller.startBatch();
		expect(await controller.applySingleItem('a.md')).toBe(true);
		expect(diskFiles['a.md']).toContain('핵심 내용 한 줄 요약입니다.');

		// 대상 파일 삭제 후 롤백 시 에러 없이 0건 복원
		delete fileObjs['a.md'];
		const customHistoryId = getBatchState().history[0].id;
		expect(await controller.rollbackHistoryEntry(customHistoryId)).toBe(0);

		// 3) autolink 실행 (LLM 없이 로컬 볼트 노트명 링크)
		resetBatchStore();
		const targetNote = makeFile('Lumina Guide.md');
		fileObjs[targetNote.path] = targetNote;
		diskFiles[targetNote.path] = 'Lumina Guide 문서 본문입니다.';
		const srcNote = makeFile('source.md');
		fileObjs[srcNote.path] = srcNote;
		diskFiles[srcNote.path] = '오늘은 Lumina Guide 문서와 관련된 충분한 분량의 내용을 정리하고 링크를 검증하는 테스트 노트입니다.';
		delete fileObjs['b.md'];
		fmStore[targetNote.path] = {};
		fmStore[srcNote.path] = {};

		patchBatchState({ activeRecipeId: 'autolink' });
		await controller.startBatch();
		const srcItem = getBatchState().queue.find((q) => q.path === 'source.md');
		expect(srcItem?.status).toBe('staged');
		expect(srcItem?.proposed?.afterContent).toContain('[[Lumina Guide]]');
	});

	it('매칭 대상 파일이 0건이면 LLM을 호출하지 않고 runState를 idle로 유지한다', async () => {
		fileObjs = {};
		const chatMock = vi.fn();
		vi.mocked(createProvider).mockReturnValue({
			chat: chatMock,
		} as unknown as ReturnType<typeof createProvider>);

		await controller.startBatch();
		expect(chatMock).not.toHaveBeenCalled();
		expect(getBatchState().runState).toBe('idle');
		expect(getBatchState().queue).toHaveLength(0);
	});

	it('롤백 후 동일 세션에서 다시 적용해도 새 고유 히스토리 ID를 발급해 중복 키 오류가 발생하지 않는다', async () => {
		vi.mocked(createProvider).mockReturnValue({
			chat: vi.fn().mockResolvedValue({
				content: '{"tags": ["롤백테스트"], "description": "설명"}',
				usage: { inputTokens: 10, outputTokens: 10, totalTokens: 20 },
			}),
		} as unknown as ReturnType<typeof createProvider>);

		await controller.startBatch();
		expect(await controller.applySingleItem('a.md')).toBe(true);
		const firstId = getBatchState().history[0].id;

		expect(await controller.rollbackHistoryEntry(firstId)).toBe(1);
		expect(getBatchState().activeRunHistoryId).toBeNull();

		// 롤백 후 다시 반영 시 이전 ID와 다른 새 히스토리 ID가 생성되어야 함
		expect(await controller.applySingleItem('a.md')).toBe(true);
		const history = getBatchState().history;
		expect(history).toHaveLength(2);
		expect(history[0].id).not.toBe(history[1].id);
		expect(new Set(history.map((h) => h.id)).size).toBe(2);
	});

	it('거절한 항목을 restoreRejectedItem으로 다시 검수 대기(staged) 상태로 되돌릴 수 있다', async () => {
		vi.mocked(createProvider).mockReturnValue({
			chat: vi.fn().mockResolvedValue({
				content: '{"tags": ["복구"], "description": "설명"}',
				usage: { inputTokens: 10, outputTokens: 10, totalTokens: 20 },
			}),
		} as unknown as ReturnType<typeof createProvider>);

		await controller.startBatch();
		controller.rejectSingleItem('a.md');
		expect(getBatchState().queue.find((q) => q.path === 'a.md')?.status).toBe('rejected');

		controller.restoreRejectedItem('a.md');
		const restored = getBatchState().queue.find((q) => q.path === 'a.md');
		expect(restored?.status).toBe('staged');
		expect(restored?.selected).toBe(true);
	});

	it('resumeCancelledItems는 기존 staged 결과를 유지하고 중단된 미실행 항목만 이어서 실행한다', async () => {
		let releaseSecondItem!: () => void;
		const secondItemGate = new Promise<void>((resolve) => {
			releaseSecondItem = resolve;
		});

		const chatMock = vi.fn().mockImplementation(async () => {
			if (chatMock.mock.calls.length === 2) {
				await secondItemGate;
			}
			return {
				content: '{"tags": ["이어하기"], "description": "설명"}',
				usage: { inputTokens: 10, outputTokens: 10, totalTokens: 20 },
			};
		});
		vi.mocked(createProvider).mockReturnValue({
			chat: chatMock,
		} as unknown as ReturnType<typeof createProvider>);

		const firstRun = controller.startBatch();
		await vi.waitFor(() =>
			expect(getBatchState().queue.find((q) => q.path === 'a.md')?.status).toBe('staged'),
		);

		// 1건 완료 후 2번째 항목 처리 중 중단
		controller.cancelBatch();
		releaseSecondItem();
		await firstRun;

		expect(get(batchQueueCounts).done).toBe(1);
		expect(get(batchQueueCounts).cancelled).toBe(1);

		const callsBeforeResume = chatMock.mock.calls.length;
		await controller.resumeCancelledItems();

		// 기존 a.md는 재호출하지 않고 중단됐던 b.md 1건만 추가 호출되어야 함
		expect(chatMock.mock.calls.length).toBe(callsBeforeResume + 1);
		expect(get(batchQueueCounts).done).toBe(2);
		expect(get(batchQueueCounts).cancelled).toBe(0);
		expect(getBatchState().queue.find((q) => q.path === 'a.md')?.status).toBe('staged');
		expect(getBatchState().queue.find((q) => q.path === 'b.md')?.status).toBe('staged');
	});

	it('Freemium 요약 콜아웃에서 앞 5개 반영 후 재실행하면 이미 요약된 5개를 건너뛰고 6~7번째 노트를 처리한다', async () => {
		resetEntitlementState();
		setReleasedFeatures(['batch-studio']);
		fileObjs = {};
		diskFiles = {};
		fmStore = {};
		for (let i = 1; i <= 7; i++) {
			const p = `note-${i}.md`;
			fileObjs[p] = makeFile(p, 300);
			diskFiles[p] = `${i}번째 노트의 본문입니다. 요약 콜아웃 배치를 위한 충분한 길이의 텍스트를 담고 있습니다.`;
			fmStore[p] = {};
		}

		const chatMock = vi.fn().mockResolvedValue({
			content: '핵심 요약 문장입니다.',
			usage: { inputTokens: 10, outputTokens: 10, totalTokens: 20 },
		});
		vi.mocked(createProvider).mockReturnValue({
			chat: chatMock,
		} as unknown as ReturnType<typeof createProvider>);

		patchBatchState({ activeRecipeId: 'summary-callout' });

		// 1차 실행: 상위 5개 처리, 2개 locked
		await controller.startBatch();
		expect(get(batchQueueCounts).staged).toBe(5);
		expect(get(batchQueueCounts).locked).toBe(2);

		// 1~5번 노트 개별 수락 -> 디스크 본문에 > [!summary] 반영됨
		for (let i = 1; i <= 5; i++) {
			expect(await controller.applySingleItem(`note-${i}.md`)).toBe(true);
			expect(diskFiles[`note-${i}.md`]).toContain('> [!summary]');
		}

		// 2차 실행: 이미 요약된 1~5번은 사전 제외되고 6~7번 2개만 정상 실행되어야 함
		await controller.startBatch();
		const queue2 = getBatchState().queue;
		expect(queue2.map((q) => q.path)).toEqual(['note-6.md', 'note-7.md']);
		expect(get(batchQueueCounts).staged).toBe(2);
		expect(get(batchQueueCounts).locked).toBe(0);
	});

	it('프로바이더 미설정(RUN-07) 또는 빈 커스텀 프롬프트(CP-06) 시 LLM을 호출하지 않고 시작을 차단한다', async () => {
		const chatSpy = vi.fn();
		vi.mocked(createProvider).mockReturnValue({
			chat: chatSpy,
		} as unknown as ReturnType<typeof createProvider>);

		// RUN-07: 프로바이더 미설정
		mockPlugin.settings.connections.providers = [];
		await controller.startBatch();
		expect(chatSpy).not.toHaveBeenCalled();
		expect(getBatchState().runState).toBe('idle');
		expect(getBatchState().queue).toHaveLength(0);

		// CP-06: 프로바이더는 있지만 custom-prompt가 비어 있음
		mockPlugin.settings.connections.providers = [
			{
				id: 'google-1',
				type: 'google',
				credential: 'key',
				availableModels: ['gemini-2.5-flash'],
				isVerified: true,
			},
		];
		patchBatchState({
			activeRecipeId: 'custom-prompt',
			recipeOptions: { ...getBatchState().recipeOptions, customPrompt: '   ' },
		});
		await controller.startBatch();
		expect(chatSpy).not.toHaveBeenCalled();
		expect(getBatchState().runState).toBe('idle');
	});

	it('플러그인 unload 시 abortActiveBatchRun(RUN-11)이 일시정지·실행 중인 배치를 즉시 중단하고 정리한다', async () => {
		const { abortActiveBatchRun } = await import('../batchController');

		let releaseFirst!: () => void;
		const gate = new Promise<void>((resolve) => {
			releaseFirst = resolve;
		});
		let capturedSignal: AbortSignal | undefined;

		vi.mocked(createProvider).mockReturnValue({
			chat: vi.fn().mockImplementation(async (_msgs, opts?: { signal?: AbortSignal }) => {
				capturedSignal = opts?.signal;
				await gate;
				return { content: '{"tags":["t"],"description":"d"}' };
			}),
		} as unknown as ReturnType<typeof createProvider>);

		const runPromise = controller.startBatch();
		await vi.waitFor(() => expect(capturedSignal).toBeDefined());
		controller.pauseBatch();
		expect(getBatchState().runState).toBe('paused');

		// unload 훅 호출 시 AbortSignal 즉시 abort + pause 해제
		abortActiveBatchRun();
		expect(capturedSignal?.aborted).toBe(true);
		releaseFirst();
		await runPromise;

		expect(getBatchState().runState).toBe('completed');
		expect(getBatchState().rateLimitCountdownSec).toBeNull();
	});

	it('429 Rate Limit 카운트다운 대기 중 취소(RUN-08)하면 전체 대기를 끝내지 않고 즉시 중단된다', async () => {
		const slowWaitController = new BatchStudioController(mockPlugin, { rateLimitRetryWaitMs: 5000 });
		vi.mocked(createProvider).mockReturnValue({
			chat: vi.fn().mockRejectedValue(new Error('HTTP 429 Too Many Requests')),
		} as unknown as ReturnType<typeof createProvider>);

		const startedAt = Date.now();
		const runPromise = slowWaitController.startBatch();
		await vi.waitFor(() => expect(getBatchState().rateLimitCountdownSec).toBeGreaterThan(0));

		slowWaitController.cancelBatch();
		await runPromise;

		expect(Date.now() - startedAt).toBeLessThan(1500);
		expect(getBatchState().runState).toBe('completed');
		expect(getBatchState().rateLimitCountdownSec).toBeNull();
	});

	it('실행 중 startBatch를 중복 호출(RUN-12)해도 두 번째 실행은 무시된다', async () => {
		let releaseFirst!: () => void;
		const gate = new Promise<void>((resolve) => {
			releaseFirst = resolve;
		});
		const chatSpy = vi.fn().mockImplementation(async () => {
			await gate;
			return { content: '{"tags":["once"],"description":"ok"}' };
		});
		vi.mocked(createProvider).mockReturnValue({
			chat: chatSpy,
		} as unknown as ReturnType<typeof createProvider>);

		const firstRun = controller.startBatch();
		await vi.waitFor(() => expect(getBatchState().runState).toBe('running'));

		// 중복 시작 시도 -> 즉시 반환되어 추가 LLM 호출 없음
		await controller.startBatch();
		releaseFirst();
		await firstRun;

		expect(chatSpy).toHaveBeenCalledTimes(2); // a.md, b.md 각 1회만
	});

	it('적용 시점에 파일이 외부에서 변경된 경우(APP-04) 덮어쓰기를 차단하고 failed로 표시한다', async () => {
		vi.mocked(createProvider).mockReturnValue({
			chat: vi.fn().mockResolvedValue({
				content: '{"tags": ["충돌테스트"], "description": "요약"}',
				usage: { inputTokens: 10, outputTokens: 10, totalTokens: 20 },
			}),
		} as unknown as ReturnType<typeof createProvider>);

		await controller.startBatch();
		expect(getBatchState().queue.every((q) => q.status === 'staged')).toBe(true);

		// 스테이징 이후 사용자가 외부 에디터에서 a.md를 직접 수정한 상황 시뮬레이션
		const externallyEdited = '사용자가 스테이징 이후 직접 수정한 최신 본문입니다.';
		diskFiles['a.md'] = externallyEdited;

		// 1) 단건 적용 시 충돌 감지 -> 덮어쓰기 방지, failed 상태 전이, 히스토리 미기록
		const singleApplied = await controller.applySingleItem('a.md');
		expect(singleApplied).toBe(false);
		expect(diskFiles['a.md']).toBe(externallyEdited);
		expect(mockApp.fileManager.processFrontMatter).not.toHaveBeenCalled();

		const failedItem = getBatchState().queue.find((q) => q.path === 'a.md');
		expect(failedItem?.status).toBe('failed');
		expect(failedItem?.selected).toBe(false);
		expect(failedItem?.errorMessage).toContain('modified after staging');
		expect(getBatchState().history).toHaveLength(0);

		// 2) 일괄 적용 시 변경되지 않은 b.md만 정상 반영되고, 외부 수정된 항목은 건너뛴다
		const appliedCount = await controller.applyAllSelectedStaged();
		expect(appliedCount).toBe(1);
		expect(fmStore['b.md'].tags).toEqual(['충돌테스트']);
		expect(diskFiles['a.md']).toBe(externallyEdited);
	});

	it('content 레시피(summary-callout) 일괄 적용 중 일부 파일이 외부 수정되면 해당 파일만 차단하고 나머지는 반영한다(APP-04)', async () => {
		vi.mocked(createProvider).mockReturnValue({
			chat: vi.fn().mockResolvedValue({
				content: '핵심 요약입니다.',
				usage: { inputTokens: 10, outputTokens: 10, totalTokens: 20 },
			}),
		} as unknown as ReturnType<typeof createProvider>);

		patchBatchState({ activeRecipeId: 'summary-callout' });
		await controller.startBatch();

		const externalEdit = '외부에서 수정된 a.md 내용';
		diskFiles['a.md'] = externalEdit;

		const appliedCount = await controller.applyAllSelectedStaged();
		expect(appliedCount).toBe(1);
		expect(diskFiles['a.md']).toBe(externalEdit);
		expect(getBatchState().queue.find((q) => q.path === 'a.md')?.status).toBe('failed');
		expect(diskFiles['b.md']).toContain('> [!summary]');
		expect(getBatchState().queue.find((q) => q.path === 'b.md')?.status).toBe('applied');
	});

	it('runLockedItems는 Pro 활성화 후 기존 staged 항목은 유지하고 locked 항목만 이어서 실행한다', async () => {
		resetEntitlementState();
		setReleasedFeatures(['batch-studio']);
		fileObjs = {};
		diskFiles = {};
		fmStore = {};
		for (let i = 1; i <= 7; i++) {
			const p = `note-${i}.md`;
			fileObjs[p] = makeFile(p, 300);
			diskFiles[p] = `${i}번째 노트의 충분한 본문 텍스트입니다. Pro 활성화 후 잠겨있던 항목을 이어서 실행하는 테스트용 마크다운 문서입니다.`;
			fmStore[p] = {};
		}

		const chatMock = vi.fn().mockResolvedValue({
			content: '{"tags": ["잠금해제"], "description": "요약"}',
			usage: { inputTokens: 10, outputTokens: 10, totalTokens: 20 },
		});
		vi.mocked(createProvider).mockReturnValue({
			chat: chatMock,
		} as unknown as ReturnType<typeof createProvider>);

		await controller.startBatch();
		expect(chatMock).toHaveBeenCalledTimes(5);
		expect(get(batchQueueCounts).staged).toBe(5);
		expect(get(batchQueueCounts).locked).toBe(2);

		// 무료 상태에서는 runLockedItems가 아무 동작도 하지 않아야 함
		await controller.runLockedItems();
		expect(chatMock).toHaveBeenCalledTimes(5);
		expect(get(batchQueueCounts).locked).toBe(2);

		// Pro 활성화 후 runLockedItems 실행 -> 기존 5개는 재호출하지 않고 잠겨있던 2개만 처리
		setEntitlementState({
			tier: 'pro',
			status: 'active',
			enabledFeatures: new Set(['batch-studio']),
		});
		await controller.runLockedItems();

		expect(chatMock).toHaveBeenCalledTimes(7);
		expect(get(batchQueueCounts).staged).toBe(7);
		expect(get(batchQueueCounts).locked).toBe(0);
		expect(getBatchState().queue.every((q) => q.status === 'staged')).toBe(true);
	});

	it('runLockedItems는 프로바이더 미설정 시 locked 상태를 유지한 채 차단되고, 레시피가 변경되어도 원래 큐 레시피로 실행한다', async () => {
		resetEntitlementState();
		setReleasedFeatures(['batch-studio']);
		fileObjs = {};
		diskFiles = {};
		fmStore = {};
		for (let i = 1; i <= 7; i++) {
			const p = `note-${i}.md`;
			fileObjs[p] = makeFile(p, 300);
			diskFiles[p] = `${i}번째 노트의 본문입니다. 사전 검증 및 레시피 고정 동작을 검증하는 충분한 길이의 테스트 문서입니다.`;
			fmStore[p] = {};
		}

		const chatMock = vi.fn().mockResolvedValue({
			content: '{"tags": ["원본레시피"], "description": "설명"}',
			usage: { inputTokens: 10, outputTokens: 10, totalTokens: 20 },
		});
		vi.mocked(createProvider).mockReturnValue({
			chat: chatMock,
		} as unknown as ReturnType<typeof createProvider>);

		patchBatchState({ activeRecipeId: 'frontmatter' });
		await controller.startBatch();
		expect(chatMock).toHaveBeenCalledTimes(5);
		expect(getBatchState().activeRunRecipeId).toBe('frontmatter');
		expect(get(batchQueueCounts).locked).toBe(2);

		// Pro 활성화 후 설정 탭에서 레시피를 summary-callout으로 바꾸고 프로바이더를 비운 상태에서 runLockedItems 호출 -> 차단
		setEntitlementState({
			tier: 'pro',
			status: 'active',
			enabledFeatures: new Set(['batch-studio']),
		});
		const savedProviders = [...mockPlugin.settings.connections.providers];
		mockPlugin.settings.connections.providers = [];
		patchBatchState({ activeRecipeId: 'summary-callout' });

		await controller.runLockedItems();
		expect(chatMock).toHaveBeenCalledTimes(5);
		expect(get(batchQueueCounts).locked).toBe(2);
		expect(getBatchState().runState).toBe('completed');

		// 프로바이더 복구 후 runLockedItems 실행 -> 바뀐 activeRecipeId(summary-callout)가 아니라 원래 큐 레시피(frontmatter)로 실행
		mockPlugin.settings.connections.providers = savedProviders;
		await controller.runLockedItems();

		expect(chatMock).toHaveBeenCalledTimes(7);
		expect(get(batchQueueCounts).locked).toBe(0);
		expect(getBatchState().queue[5].proposed?.kind).toBe('frontmatter');
		expect(getBatchState().queue[6].proposed?.kind).toBe('frontmatter');
	});

	it('세션 중 Pro→Free 다운그레이드 시 실행 중인 custom-prompt 배치를 즉시 중단하고 잔여 항목을 locked로 전환한다', async () => {
		fileObjs = {};
		diskFiles = {};
		fmStore = {};
		for (let i = 1; i <= 4; i++) {
			const p = `custom-${i}.md`;
			fileObjs[p] = makeFile(p, 300);
			diskFiles[p] = `${i}번째 커스텀 프롬프트 대상 문서입니다. 최소 본문 길이 기준 50자를 충분히 넘기기 위한 테스트용 마크다운 본문입니다.`;
			fmStore[p] = {};
		}

		let callCount = 0;
		const chatMock = vi.fn(async (_messages: unknown, opts?: { signal?: AbortSignal }) => {
			callCount++;
			if (callCount === 2) {
				// 2번째 항목 처리 중 Pro 라이선스 만료/비활성화 및 syncSplitEntitlement() 경로 시뮬레이션
				resetEntitlementState();
				setReleasedFeatures(['batch-studio']);
				handleBatchProDowngrade();
				if (opts?.signal?.aborted) {
					throw new DOMException('Aborted', 'AbortError');
				}
			}
			return {
				content: `커스텀 결과 ${callCount}`,
				usage: { inputTokens: 10, outputTokens: 10, totalTokens: 20 },
			};
		});
		vi.mocked(createProvider).mockReturnValue({
			chat: chatMock,
		} as unknown as ReturnType<typeof createProvider>);

		patchBatchState({
			activeRecipeId: 'custom-prompt',
			recipeOptions: {
				...getBatchState().recipeOptions,
				customPrompt: '핵심 요약 작성',
			},
		});

		await controller.startBatch();

		expect(chatMock).toHaveBeenCalledTimes(2);
		expect(getBatchState().runState).toBe('completed');
		expect(getBatchState().queue[0].status).toBe('staged');
		expect(getBatchState().queue.slice(1).every((q) => q.status === 'locked')).toBe(true);
	});

	it('세션 중 Pro→Free 다운그레이드 시 일반 레시피는 5개 초과 항목만 locked로 잠그고 handleBatchProDowngrade 미호출 시에도 루프 재검사로 중단한다', async () => {
		fileObjs = {};
		diskFiles = {};
		fmStore = {};
		for (let i = 1; i <= 7; i++) {
			const p = `note-${i}.md`;
			fileObjs[p] = makeFile(p, 300);
			diskFiles[p] = `${i}번째 노트의 본문입니다. 다운그레이드 시 무료 한도 5건을 초과하는 잔여 항목 중단을 검증합니다.`;
			fmStore[p] = {};
		}

		// 시나리오 1: 2번째 항목 처리 중 다운그레이드 + handleBatchProDowngrade 호출 -> 1~5번까지만 처리되고 6~7번은 즉시 locked
		let callCount = 0;
		const chatMock = vi.fn(async () => {
			callCount++;
			if (callCount === 2) {
				resetEntitlementState();
				setReleasedFeatures(['batch-studio']);
				handleBatchProDowngrade();
			}
			return {
				content: '{"tags": ["태그"], "description": "설명"}',
				usage: { inputTokens: 10, outputTokens: 10, totalTokens: 20 },
			};
		});
		vi.mocked(createProvider).mockReturnValue({
			chat: chatMock,
		} as unknown as ReturnType<typeof createProvider>);

		await controller.startBatch();

		expect(chatMock).toHaveBeenCalledTimes(5);
		expect(get(batchQueueCounts).staged).toBe(5);
		expect(get(batchQueueCounts).locked).toBe(2);
		expect(getBatchState().queue.slice(5).every((q) => q.status === 'locked')).toBe(true);

		// 시나리오 2: handleBatchProDowngrade를 거치지 않고 store만 변경된 상태에서 6번째 실행 직전 다운그레이드돼도 processQueueItems가 차단
		resetBatchStore();
		setEntitlementState({
			tier: 'pro',
			status: 'active',
			enabledFeatures: new Set(['batch-studio']),
		});
		callCount = 0;
		const loopGuardMock = vi.fn(async () => {
			callCount++;
			if (callCount === 5) {
				resetEntitlementState();
				setReleasedFeatures(['batch-studio']);
			}
			return {
				content: '{"tags": ["가드"], "description": "설명"}',
				usage: { inputTokens: 10, outputTokens: 10, totalTokens: 20 },
			};
		});
		vi.mocked(createProvider).mockReturnValue({
			chat: loopGuardMock,
		} as unknown as ReturnType<typeof createProvider>);

		await controller.startBatch();

		expect(loopGuardMock).toHaveBeenCalledTimes(5);
		expect(get(batchQueueCounts).staged).toBe(5);
		expect(get(batchQueueCounts).locked).toBe(2);
	});

	it('Free 다운그레이드 후 retryFailedItems와 resumeCancelledItems는 무료 한도(5건) 초과 항목을 locked로 전환하고 실행하지 않는다', async () => {
		fileObjs = {};
		diskFiles = {};
		fmStore = {};
		for (let i = 1; i <= 7; i++) {
			const p = `note-${i}.md`;
			fileObjs[p] = makeFile(p, 300);
			diskFiles[p] = `${i}번째 노트의 본문입니다. 실패·중단 항목 재시도 시 무료 상한 검증을 위한 테스트 문서입니다.`;
			fmStore[p] = {};
		}

		const chatMock = vi.fn().mockResolvedValue({
			content: '{"tags": ["복구"], "description": "설명"}',
			usage: { inputTokens: 10, outputTokens: 10, totalTokens: 20 },
		});
		vi.mocked(createProvider).mockReturnValue({
			chat: chatMock,
		} as unknown as ReturnType<typeof createProvider>);

		// Pro 상태에서 생성된 7개 큐 중 6~7번째만 failed 상태이고 다운그레이드된 경우 -> locked 처리 후 호출 0회
		resetEntitlementState();
		setReleasedFeatures(['batch-studio']);
		setBatchQueue(
			Object.values(fileObjs).map((f, idx) => ({
				path: f.path,
				basename: f.basename,
				status: idx < 5 ? 'staged' : 'failed',
				selected: idx >= 5,
				errorMessage: idx >= 5 ? 'Transient error' : undefined,
			})),
		);
		patchBatchState({ activeRunRecipeId: 'frontmatter', runState: 'completed' });

		await controller.retryFailedItems();
		expect(chatMock).not.toHaveBeenCalled();
		expect(getBatchState().queue[5].status).toBe('locked');
		expect(getBatchState().queue[6].status).toBe('locked');

		// Pro 상태에서 사용자 중단(cancelledByUser)된 6~7번째 항목도 다운그레이드 후 resumeCancelledItems에서 locked 처리
		setBatchQueue(
			Object.values(fileObjs).map((f, idx) => ({
				path: f.path,
				basename: f.basename,
				status: idx < 5 ? 'staged' : 'skipped',
				selected: false,
				cancelledByUser: idx >= 5,
			})),
		);
		await controller.resumeCancelledItems();
		expect(chatMock).not.toHaveBeenCalled();
		expect(getBatchState().queue[5].status).toBe('locked');
		expect(getBatchState().queue[6].status).toBe('locked');
	});

	it('탭 재오픈 시 새 BatchStudioController 인스턴스로도 실행 중인 배치를 일시정지·재개·중단할 수 있다', async () => {
		let resolveFirst!: () => void;
		let callCount = 0;
		const chatMock = vi.fn().mockImplementation(async () => {
			callCount++;
			if (callCount === 1) {
				await new Promise<void>((resolve) => {
					resolveFirst = resolve;
				});
			}
			return {
				content: '{"tags": ["공유"], "description": "설명"}',
				usage: { inputTokens: 10, outputTokens: 10, totalTokens: 20 },
			};
		});
		vi.mocked(createProvider).mockReturnValue({
			chat: chatMock,
		} as unknown as ReturnType<typeof createProvider>);

		const runPromise = controller.startBatch();
		await vi.waitFor(() => {
			expect(chatMock).toHaveBeenCalledTimes(1);
		});

		// 탭을 닫았다 다시 연 것처럼 새 컨트롤러 인스턴스 생성
		const reopenedController = new BatchStudioController(mockPlugin, { rateLimitRetryWaitMs: 0 });
		reopenedController.pauseBatch();
		expect(getBatchState().runState).toBe('paused');

		resolveFirst();
		await new Promise((r) => setTimeout(r, 30));
		// 일시정지가 실제 루프에 적용되어 두 번째 노트 호출이 멈춰 있어야 함
		expect(chatMock).toHaveBeenCalledTimes(1);

		reopenedController.resumeBatch();
		await vi.waitFor(() => {
			expect(chatMock).toHaveBeenCalledTimes(2);
		});
		await runPromise;
		expect(getBatchState().runState).toBe('completed');
	});

	it('새 BatchStudioController 인스턴스의 cancelBatch는 실제 실행 중인 AbortController를 중단한다', async () => {
		let capturedSignal: AbortSignal | undefined;
		const chatMock = vi.fn().mockImplementation(async (_msgs: unknown, opts?: { signal?: AbortSignal }) => {
			capturedSignal = opts?.signal;
			await new Promise<void>((resolve) => {
				const timer = setTimeout(resolve, 5000);
				opts?.signal?.addEventListener('abort', () => {
					clearTimeout(timer);
					resolve();
				});
			});
			return {
				content: '{"tags": ["중단"], "description": "설명"}',
			};
		});
		vi.mocked(createProvider).mockReturnValue({
			chat: chatMock,
		} as unknown as ReturnType<typeof createProvider>);

		const runPromise = controller.startBatch();
		await vi.waitFor(() => {
			expect(capturedSignal).toBeDefined();
		});

		const reopenedController = new BatchStudioController(mockPlugin, { rateLimitRetryWaitMs: 0 });
		reopenedController.cancelBatch();
		await runPromise;

		expect(capturedSignal?.aborted).toBe(true);
		expect(getBatchState().runState).toBe('completed');
		expect(getBatchState().queue.every((q) => q.status === 'skipped' && q.cancelledByUser)).toBe(true);
	});

	it('applySingleItem과 applyAllSelectedStaged의 동시 중복 호출 시 파일 수정이 1회만 수행된다', async () => {
		const fmSpy = mockApp.fileManager.processFrontMatter as ReturnType<typeof vi.fn>;
		let releaseWrite!: () => void;
		fmSpy.mockImplementationOnce(
			async (file: TFile, cb: (fm: Record<string, unknown>) => void) => {
				await new Promise<void>((resolve) => {
					releaseWrite = resolve;
				});
				const fm = { ...(fmStore[file.path] ?? {}) };
				cb(fm);
				fmStore[file.path] = fm;
			},
		);

		setBatchQueue([
			{
				path: 'a.md',
				basename: 'a',
				status: 'staged',
				selected: true,
				proposed: {
					kind: 'frontmatter',
					beforeTags: [],
					afterTags: ['중복방지'],
					beforeDescription: '',
					afterDescription: '요약',
				},
			},
		]);

		const p1 = controller.applySingleItem('a.md');
		const p2 = controller.applySingleItem('a.md');
		const pBulk = controller.applyAllSelectedStaged();

		await vi.waitFor(() => {
			expect(fmSpy).toHaveBeenCalledTimes(1);
		});
		releaseWrite();

		const [r1, r2, rBulk] = await Promise.all([p1, p2, pBulk]);
		expect(r1).toBe(true);
		expect(r2).toBe(false);
		expect(rBulk).toBe(0);
		expect(fmSpy).toHaveBeenCalledTimes(1);
		expect(getBatchState().isApplying).toBe(false);
		expect(getBatchState().applyingPaths).toEqual([]);
	});

	it('폴더 이동 rename-suffix 충돌 시 appliedMoveToPath에 실제 경로를 기록하고 skip 충돌 시 skipped 처리한다', async () => {
		// 1) rename-suffix 충돌: 스테이징 후 같은 이름 파일이 생겨 (1).md로 이동된 경우
		const existingDest = makeFile('Archive/a.md');
		fileObjs['Archive/a.md'] = existingDest;
		diskFiles['Archive/a.md'] = '기존 파일';

		setBatchQueue([
			{
				path: 'a.md',
				basename: 'a',
				status: 'staged',
				selected: true,
				proposed: {
					kind: 'move',
					moveFromPath: 'a.md',
					moveToPath: 'Archive/a.md',
				},
			},
		]);
		patchBatchState({
			activeRunRecipeId: 'folder-move',
			recipeOptions: {
				...getBatchState().recipeOptions,
				moveConfig: {
					mode: 'fixed',
					fixedTargetFolder: 'Archive',
					tagMappings: [],
					aiCandidateFolders: [],
					fallbackFolder: '',
					conflictPolicy: 'rename-suffix',
					createFolderIfMissing: true,
				},
			},
		});

		const okSuffix = await controller.applySingleItem('a.md');
		expect(okSuffix).toBe(true);
		expect(getBatchState().queue[0].appliedMoveToPath).toBe('Archive/a (1).md');

		// 2) skip 충돌: 스테이징 후 대상 경로가 점유되어 이동이 생략되면 skipped 처리 및 스냅샷 미기록
		const histCountBefore = getBatchState().history.length;
		const existingB = makeFile('Archive/b.md');
		fileObjs['Archive/b.md'] = existingB;
		diskFiles['Archive/b.md'] = '기존 파일 B';
		setBatchQueue([
			{
				path: 'b.md',
				basename: 'b',
				status: 'staged',
				selected: true,
				proposed: {
					kind: 'move',
					moveFromPath: 'b.md',
					moveToPath: 'Archive/b.md',
				},
			},
		]);
		patchBatchState({
			recipeOptions: {
				...getBatchState().recipeOptions,
				moveConfig: {
					...getBatchState().recipeOptions.moveConfig!,
					conflictPolicy: 'skip',
				},
			},
		});

		const okSkip = await controller.applySingleItem('b.md');
		expect(okSkip).toBe(false);
		expect(getBatchState().queue[0].status).toBe('skipped');
		expect(getBatchState().queue[0].appliedMoveToPath).toBeUndefined();
		expect(getBatchState().history.length).toBe(histCountBefore);
	});

	it('frontmatter 레시피에서 태그와 설명 생성이 모두 해제되면 시작 및 샘플 테스트를 조기 차단한다', async () => {
		const chatMock = vi.fn();
		vi.mocked(createProvider).mockReturnValue({
			chat: chatMock,
		} as unknown as ReturnType<typeof createProvider>);

		patchBatchState({
			activeRecipeId: 'frontmatter',
			recipeOptions: {
				...getBatchState().recipeOptions,
				generateTags: false,
				generateDescription: false,
			},
		});

		await controller.startBatch();
		expect(chatMock).not.toHaveBeenCalled();
		expect(getBatchState().runState).toBe('idle');

		await controller.runSampleTest();
		expect(chatMock).not.toHaveBeenCalled();
		expect(getBatchState().sampleError).toBeTruthy();
	});

	it('runQueuedItems는 MCP 핸드오프 대기 큐를 덮어쓰지 않고 그대로 실행하며 새 히스토리 ID를 발급한다', async () => {
		const chatMock = vi.fn().mockResolvedValue({
			content: '{"tags": ["mcp"], "description": "요약"}',
			usage: { inputTokens: 10, outputTokens: 10, totalTokens: 20 },
		});
		vi.mocked(createProvider).mockReturnValue({
			chat: chatMock,
		} as unknown as ReturnType<typeof createProvider>);

		patchBatchState({
			activeRecipeId: 'frontmatter',
			activeRunRecipeId: 'frontmatter',
			activeRunHistoryId: 'old-history-id',
			runState: 'idle',
			scopeConfig: {
				...getBatchState().scopeConfig,
				scopeMode: 'folder',
				folderPath: 'NonExistentFolder',
			},
		});
		setBatchQueue([
			{
				path: 'a.md',
				basename: 'a',
				status: 'queued',
				selected: true,
			},
		]);

		await controller.runQueuedItems();

		expect(chatMock).toHaveBeenCalledTimes(1);
		const state = getBatchState();
		expect(state.runState).toBe('completed');
		expect(state.activeRunHistoryId).not.toBe('old-history-id');
		expect(state.activeRunHistoryId).toBeTruthy();
		expect(state.queue).toHaveLength(1);
		expect(state.queue[0].path).toBe('a.md');
		expect(state.queue[0].status).toBe('staged');
	});

	it('folder-move 일괄 수락 중 선행 파일 이동이 후속 파일 위키링크를 자동 수정해도 충돌 실패 없이 이동하고 역순 롤백된다', async () => {
		diskFiles['a.md'] = '노트 A 본문입니다.';
		diskFiles['b.md'] = '[[a]]를 참조하는 노트 B 본문입니다.';

		vi.mocked(mockApp.fileManager.renameFile).mockImplementation(async (abstractFile, newPath: string) => {
			const file = abstractFile as TFile;
			const oldPath = file.path;
			const content = diskFiles[oldPath];
			delete diskFiles[oldPath];
			delete fileObjs[oldPath];
			file.path = newPath;
			file.name = newPath.split('/').pop() ?? newPath;
			file.basename = file.name.replace(/\.md$/i, '');
			fileObjs[newPath] = file;
			diskFiles[newPath] = content;
			// Obsidian의 자동 위키링크 갱신 시뮬레이션: a.md 이동 시 b.md의 링크가 바뀜
			if (oldPath === 'a.md' && diskFiles['b.md']) {
				diskFiles['b.md'] = '[[Archive/a]]를 참조하는 노트 B 본문입니다.';
			}
		});

		setBatchQueue([
			{
				path: 'a.md',
				basename: 'a',
				status: 'staged',
				selected: true,
				stagedRawContent: diskFiles['a.md'],
				proposed: { kind: 'move', moveFromPath: 'a.md', moveToPath: 'Archive/a.md' },
			},
			{
				path: 'b.md',
				basename: 'b',
				status: 'staged',
				selected: true,
				stagedRawContent: diskFiles['b.md'],
				proposed: { kind: 'move', moveFromPath: 'b.md', moveToPath: 'Archive/b.md' },
			},
		]);
		patchBatchState({
			activeRecipeId: 'folder-move',
			activeRunRecipeId: 'folder-move',
			recipeOptions: {
				...getBatchState().recipeOptions,
				moveConfig: {
					mode: 'fixed',
					fixedTargetFolder: 'Archive',
					tagMappings: [],
					aiCandidateFolders: [],
					fallbackFolder: '',
					conflictPolicy: 'rename-suffix',
					createFolderIfMissing: true,
				},
			},
		});

		const appliedCount = await controller.applyAllSelectedStaged();
		expect(appliedCount).toBe(2);
		expect(getBatchState().queue.every((q) => q.status === 'applied')).toBe(true);
		expect(fileObjs['Archive/a.md']).toBeDefined();
		expect(fileObjs['Archive/b.md']).toBeDefined();

		const historyId = getBatchState().history[0].id;
		const restored = await controller.rollbackHistoryEntry(historyId);
		expect(restored).toBe(2);
		expect(fileObjs['a.md']).toBeDefined();
		expect(fileObjs['b.md']).toBeDefined();
	});

	it('applyAllSelectedStaged와 단건 이동 스킵 시 충돌·건너뜀·실패 요약 Notice를 출력한다', async () => {
		const capturedMessages: string[] = [];
		const obsidian = await import('obsidian');
		const nSpy = vi.spyOn(obsidian, 'Notice').mockImplementation(function (
			this: unknown,
			msg: string | DocumentFragment,
		) {
			capturedMessages.push(String(msg));
			return this as InstanceType<typeof obsidian.Notice>;
		} as unknown as typeof obsidian.Notice);

		try {
			const existingA = makeFile('Archive/a.md');
			fileObjs['Archive/a.md'] = existingA;
			diskFiles['Archive/a.md'] = '기존 A';

			setBatchQueue([
				{
					path: 'a.md',
					basename: 'a',
					status: 'staged',
					selected: true,
					proposed: { kind: 'move', moveFromPath: 'a.md', moveToPath: 'Archive/a.md' },
				},
				{
					path: 'missing.md',
					basename: 'missing',
					status: 'staged',
					selected: true,
					proposed: { kind: 'content', beforeContent: 'x', afterContent: 'y' },
				},
			]);
			patchBatchState({
				activeRecipeId: 'folder-move',
				recipeOptions: {
					...getBatchState().recipeOptions,
					moveConfig: {
						mode: 'fixed',
						fixedTargetFolder: 'Archive',
						tagMappings: [],
						aiCandidateFolders: [],
						fallbackFolder: '',
						conflictPolicy: 'skip',
						createFolderIfMissing: true,
					},
				},
			});

			// 1) 전부 미반영(스킵 1 + 실패 1)
			const appliedNone = await controller.applyAllSelectedStaged();
			expect(appliedNone).toBe(0);
			expect(capturedMessages[capturedMessages.length - 1]).toBe(
				t('batchStudio.inspector.applyBatchNoneApplied', {
					conflict: 0,
					skipped: 1,
					failed: 1,
				}),
			);

			// 2) 일부 성공 + 실패(적용 1 + 실패 1)
			setBatchQueue([
				{
					path: 'b.md',
					basename: 'b',
					status: 'staged',
					selected: true,
					stagedRawContent: diskFiles['b.md'],
					proposed: {
						kind: 'frontmatter',
						beforeTags: [],
						afterTags: ['ok'],
					},
				},
				{
					path: 'missing2.md',
					basename: 'missing2',
					status: 'staged',
					selected: true,
					proposed: { kind: 'content', beforeContent: 'x', afterContent: 'y' },
				},
			]);
			const appliedPartial = await controller.applyAllSelectedStaged();
			expect(appliedPartial).toBe(1);
			expect(capturedMessages[capturedMessages.length - 1]).toBe(
				t('batchStudio.inspector.applyBatchSummaryWithIssues', {
					applied: 1,
					conflict: 0,
					skipped: 0,
					failed: 1,
				}),
			);

			// 3) 단건 이동 스킵 Notice
			setBatchQueue([
				{
					path: 'a.md',
					basename: 'a',
					status: 'staged',
					selected: true,
					proposed: { kind: 'move', moveFromPath: 'a.md', moveToPath: 'Archive/a.md' },
				},
			]);
			const singleSkip = await controller.applySingleItem('a.md');
			expect(singleSkip).toBe(false);
			expect(capturedMessages[capturedMessages.length - 1]).toBe(
				t('batchStudio.inspector.applySingleSkippedNotice', { name: 'a' }),
			);
			expect(getBatchState().queue[0].skipReason).toBe('target-exists');
		} finally {
			nSpy.mockRestore();
		}
	});

	it('setBatchRecipeOptions 호출 시 이전 샘플 결과는 초기화되고 sampleFilePath 선택은 유지된다', () => {
		patchBatchState({
			sampleFilePath: 'b.md',
			sampleResult: { kind: 'frontmatter', beforeTags: [], afterTags: ['old'] },
			sampleNoChanges: true,
			sampleError: 'old error',
		});

		setBatchRecipeOptions({ calloutTitle: 'New Title' });

		const state = getBatchState();
		expect(state.sampleFilePath).toBe('b.md');
		expect(state.sampleResult).toBeNull();
		expect(state.sampleNoChanges).toBe(false);
		expect(state.sampleError).toBeNull();
	});

	it('clearBatchQueue / clearCompletedQueue는 실행·일시정지·반영 중에는 차단되고 완료 상태에서는 하단 큐만 정리한다', () => {
		const controller = new BatchStudioController(mockPlugin);
		addBatchHistoryEntry({
			id: 'hist-keep',
			timestamp: Date.now(),
			recipeId: 'frontmatter',
			appliedCount: 1,
			rolledBack: false,
			snapshots: [{ path: 'a.md', originalRawContent: 'orig' }],
		});
		patchBatchState({
			activeRecipeId: 'autolink',
			activeRunRecipeId: 'frontmatter',
			activeRunHistoryId: 'hist-keep',
			isConfigCollapsed: true,
			queueFilter: 'staged',
			selectedPath: 'a.md',
			scopeConfig: {
				scopeMode: 'folder',
				folderPath: 'Notes',
				tagFilter: '#work',
				skipIfAlreadyHasTarget: false,
				minContentLength: 120,
				orphanFilter: 'isolated',
			},
			queue: [
				{
					path: 'a.md',
					basename: 'a',
					status: 'staged',
					selected: true,
				},
			],
		});

		// running / paused / isApplying 중에는 차단됨
		patchBatchState({ runState: 'running' });
		expect(clearBatchQueue()).toBe(false);
		expect(getBatchState().queue).toHaveLength(1);

		patchBatchState({ runState: 'paused' });
		expect(controller.clearCompletedQueue()).toBe(false);
		expect(getBatchState().queue).toHaveLength(1);

		patchBatchState({ runState: 'completed', isApplying: true });
		expect(controller.clearCompletedQueue()).toBe(false);
		expect(getBatchState().queue).toHaveLength(1);

		// 완료 & 비반영 상태에서는 하단 큐만 정리하고 히스토리·상단 설정·선택 레시피는 보존
		patchBatchState({ runState: 'completed', isApplying: false });
		expect(controller.clearCompletedQueue()).toBe(true);

		const cleared = getBatchState();
		expect(cleared.queue).toEqual([]);
		expect(cleared.runState).toBe('idle');
		expect(cleared.activeRunRecipeId).toBeNull();
		expect(cleared.selectedPath).toBeNull();
		expect(cleared.queueFilter).toBe('all');
		expect(cleared.activeRunHistoryId).toBeNull();
		expect(cleared.isConfigCollapsed).toBe(false);
		expect(cleared.activeRecipeId).toBe('autolink');
		expect(cleared.scopeConfig.folderPath).toBe('Notes');
		expect(cleared.history).toHaveLength(1);

		// 이미 비어 있으면 false 반환
		expect(controller.clearCompletedQueue()).toBe(false);
	});

	it('cancelBatch 직후 재실행(startBatch/resumeCancelledItems)해도 이전 finally가 새 실행 상태를 completed로 덮어쓰지 않는다', async () => {
		let releaseFirst!: () => void;
		const firstGate = new Promise<void>((resolve) => {
			releaseFirst = resolve;
		});
		let releaseSecond!: () => void;
		const secondGate = new Promise<void>((resolve) => {
			releaseSecond = resolve;
		});
		let callCount = 0;

		vi.mocked(createProvider).mockReturnValue({
			chat: vi.fn().mockImplementation(async () => {
				callCount++;
				if (callCount === 1) {
					await firstGate;
					return { content: '{"tags":["first"],"description":"first"}' };
				}
				await secondGate;
				return { content: '{"tags":["second"],"description":"second"}' };
			}),
		} as unknown as ReturnType<typeof createProvider>);

		// 1) cancelBatch 직후 startBatch
		const run1 = controller.startBatch();
		await vi.waitFor(() => expect(callCount).toBe(1));
		controller.cancelBatch();
		expect(getBatchState().runState).toBe('completed');

		const run2 = controller.startBatch();
		await vi.waitFor(() => expect(callCount).toBe(2));
		expect(getBatchState().runState).toBe('running');

		// 이전 run1의 비동기 정리가 완료되어도 run2의 running 상태 유지
		releaseFirst();
		await run1;
		expect(getBatchState().runState).toBe('running');

		releaseSecond();
		await run2;
		expect(getBatchState().runState).toBe('completed');

		// 2) cancelBatch 직후 resumeCancelledItems
		let releaseThird!: () => void;
		const thirdGate = new Promise<void>((resolve) => {
			releaseThird = resolve;
		});
		let releaseFourth!: () => void;
		const fourthGate = new Promise<void>((resolve) => {
			releaseFourth = resolve;
		});
		callCount = 0;
		vi.mocked(createProvider).mockReturnValue({
			chat: vi.fn().mockImplementation(async () => {
				callCount++;
				if (callCount === 1) {
					await thirdGate;
					return { content: '{"tags":["third"],"description":"third"}' };
				}
				await fourthGate;
				return { content: '{"tags":["fourth"],"description":"fourth"}' };
			}),
		} as unknown as ReturnType<typeof createProvider>);

		const run3 = controller.startBatch();
		await vi.waitFor(() => expect(callCount).toBe(1));
		controller.cancelBatch();

		const run4 = controller.resumeCancelledItems();
		await vi.waitFor(() => expect(callCount).toBe(2));
		expect(getBatchState().runState).toBe('running');

		releaseThird();
		await run3;
		expect(getBatchState().runState).toBe('running');

		releaseFourth();
		await run4;
		expect(getBatchState().runState).toBe('completed');
	});

	it('runSampleTest는 빈 커스텀 프롬프트·폴더 이동 미설정·LLM 미설정을 sampleError로 사전 차단한다', async () => {
		const chatMock = vi.fn();
		vi.mocked(createProvider).mockReturnValue({
			chat: chatMock,
		} as unknown as ReturnType<typeof createProvider>);

		// 1) 빈 커스텀 프롬프트 -> 다국어 안내를 sampleError로 표시 (영문 원시 에러 방지)
		patchBatchState({
			activeRecipeId: 'custom-prompt',
			recipeOptions: {
				...getBatchState().recipeOptions,
				customPrompt: '   ',
			},
		});
		await controller.runSampleTest();
		expect(chatMock).not.toHaveBeenCalled();
		expect(getBatchState().sampleError).toBe(t('batchStudio.options.customPromptPlaceholder'));
		expect(getBatchState().sampleNoChanges).toBe(false);

		// 2) 폴더 이동 - fixed 대상 폴더 누락
		patchBatchState({
			activeRecipeId: 'folder-move',
			recipeOptions: {
				...getBatchState().recipeOptions,
				moveConfig: {
					mode: 'fixed',
					fixedTargetFolder: '',
					tagMappings: [],
					aiCandidateFolders: [],
					fallbackFolder: '',
					conflictPolicy: 'rename-suffix',
					createFolderIfMissing: true,
				},
			},
		});
		await controller.runSampleTest();
		expect(getBatchState().sampleError).toBe(t('batchStudio.options.moveNoTargetNotice'));
		expect(getBatchState().sampleNoChanges).toBe(false);

		// 3) 폴더 이동 - by-tag 규칙/대체 폴더 누락
		patchBatchState({
			recipeOptions: {
				...getBatchState().recipeOptions,
				moveConfig: {
					...getBatchState().recipeOptions.moveConfig!,
					mode: 'by-tag',
					tagMappings: [],
					fallbackFolder: '',
				},
			},
		});
		await controller.runSampleTest();
		expect(getBatchState().sampleError).toBe(t('batchStudio.options.moveNoRulesNotice'));

		// 4) 폴더 이동 - ai-route 후보 폴더 누락
		patchBatchState({
			recipeOptions: {
				...getBatchState().recipeOptions,
				moveConfig: {
					...getBatchState().recipeOptions.moveConfig!,
					mode: 'ai-route',
					aiCandidateFolders: [],
				},
			},
		});
		await controller.runSampleTest();
		expect(getBatchState().sampleError).toBe(t('batchStudio.options.moveNoCandidatesNotice'));

		// 5) LLM 미설정 상태
		mockPlugin.settings.connections.providers = [];
		patchBatchState({
			activeRecipeId: 'frontmatter',
			recipeOptions: {
				...getBatchState().recipeOptions,
				generateTags: true,
				generateDescription: true,
				providerId: '',
				modelId: '',
			},
		});
		await controller.runSampleTest();
		expect(chatMock).not.toHaveBeenCalled();
		expect(getBatchState().sampleError).toBeTruthy();
	});

	it('무료 티어 startBatch는 바이트만 큰 짧은 한글/프론트매터 노트를 5건 슬라이싱 전에 제외해 유효 5건을 큐에 올린다', async () => {
		resetEntitlementState();
		setReleasedFeatures(['batch-studio']);
		fileObjs = {};
		diskFiles = {};
		fmStore = {};

		// UTF-8 바이트 크기(size=200)는 50 이상이지만 프론트매터 제외 본문이 50자 미만인 노트 5건
		for (let i = 1; i <= 5; i++) {
			const p = `0-short-${i}.md`;
			fileObjs[p] = makeFile(p, 200);
			diskFiles[p] = `---\ntitle: 짧은 노트 ${i}\ndescription: 프론트매터가 길지만 본문은 짧은 문서입니다.\n---\n한글 본문 스무자 미만입니다.`;
			fmStore[p] = {};
		}
		// 유효한 본문 50자 이상 노트 5건
		for (let i = 1; i <= 5; i++) {
			const p = `1-valid-${i}.md`;
			fileObjs[p] = makeFile(p, 300);
			diskFiles[p] = `유효한 ${i}번째 마크다운 문서입니다. 프론트매터를 제외한 본문 글자 수가 최소 기준인 50자를 여유 있게 초과합니다.`;
			fmStore[p] = {};
		}

		vi.mocked(createProvider).mockReturnValue({
			chat: vi.fn().mockResolvedValue({
				content: '{"tags": ["유효"], "description": "요약"}',
			}),
		} as unknown as ReturnType<typeof createProvider>);

		patchBatchState({
			activeRecipeId: 'frontmatter',
			scopeConfig: {
				...getBatchState().scopeConfig,
				minContentLength: 50,
				skipIfAlreadyHasTarget: false,
			},
		});

		await controller.startBatch();
		const queue = getBatchState().queue;
		expect(queue).toHaveLength(5);
		expect(queue.every((q) => q.path.startsWith('1-valid-'))).toBe(true);
		expect(queue.every((q) => q.status === 'staged')).toBe(true);
	});
});
