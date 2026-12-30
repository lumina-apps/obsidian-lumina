import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { TFile, type App, type EventRef } from 'obsidian';
import type LuminaPlugin from '../../../../main';
import { createProvider } from '../../../../core/llm-providers';
import { DEFAULT_SETTINGS } from '../../../../core/settings/defaultSettings';
import { getBatchState, resetBatchStore } from '../../../../core/store/batchStore';
import {
	getBatchWatchState,
	resetBatchWatchStore,
} from '../../../../core/store/batchWatchStore';
import {
	resetEntitlementState,
	setEntitlementState,
} from '../../../../core/store/entitlementStore';
import type { FolderWatchRule } from '../../../../shared/types/batchWatch.types';
import { FolderWatchManager } from '../folderWatchManager';

vi.mock('../../../../core/llm-providers', () => ({
	createProvider: vi.fn(),
}));

function makeFile(path: string, mtime = Date.now(), size = 300): TFile {
	const name = path.split('/').pop() ?? path;
	const basename = name.replace(/\.md$/i, '');
	return Object.assign(new TFile(), {
		path,
		name,
		basename,
		extension: 'md',
		stat: { ctime: mtime, mtime, size },
	});
}

function makeRule(overrides: Partial<FolderWatchRule> = {}): FolderWatchRule {
	return {
		id: 'rule-1',
		name: 'Inbox Auto',
		enabled: true,
		sourceFolder: '00_Inbox',
		includeSubfolders: false,
		tagFilter: '',
		minContentLength: 20,
		skipIfAlreadyHasTarget: true,
		triggerMode: 'on-create-or-modify',
		debounceSec: 0,
		intervalMin: 15,
		recipes: ['frontmatter'],
		recipeOptions: {
			fmMergeMode: 'empty-only',
			generateTags: true,
			generateDescription: true,
			calloutTitle: 'Summary',
			customPrompt: '',
			customOutputMode: 'frontmatter-key',
			customFrontmatterKey: 'ai_summary',
			providerId: '',
			modelId: '',
		},
		moveAction: {
			mode: 'fixed',
			fixedTargetFolder: '10_Processed',
			tagMappings: [],
			aiCandidateFolders: [],
			fallbackFolder: '',
			conflictPolicy: 'rename-suffix',
			createFolderIfMissing: true,
		},
		executionMode: 'auto-stage',
		...overrides,
	};
}

describe('FolderWatchManager', () => {
	let fileObjs: Record<string, TFile>;
	let diskFiles: Record<string, string>;
	let fmStore: Record<string, Record<string, unknown>>;
	let vaultListeners: Map<string, Set<(...args: unknown[]) => void>>;
	let workspaceListeners: Map<string, Set<(...args: unknown[]) => void>>;
	let activeFile: TFile | null;
	let mockStatusBarEl: {
		addClass: ReturnType<typeof vi.fn>;
		addEventListener: ReturnType<typeof vi.fn>;
		setText: ReturnType<typeof vi.fn>;
		setCssStyles: ReturnType<typeof vi.fn>;
		detach: ReturnType<typeof vi.fn>;
		style: { display: string };
	};
	let mockApp: App;
	let mockPlugin: LuminaPlugin;
	let manager: FolderWatchManager | null;

	const emitVault = (event: string, ...args: unknown[]) => {
		for (const cb of vaultListeners.get(event) ?? []) {
			cb(...args);
		}
	};

	const emitWorkspace = (event: string, ...args: unknown[]) => {
		for (const cb of workspaceListeners.get(event) ?? []) {
			cb(...args);
		}
	};

	beforeEach(() => {
		vi.clearAllMocks();
		resetBatchStore();
		resetBatchWatchStore();
		setEntitlementState({
			tier: 'pro',
			status: 'active',
			enabledFeatures: new Set(['batch-studio']),
		});

		fileObjs = {};
		diskFiles = {};
		fmStore = {};
		vaultListeners = new Map();
		workspaceListeners = new Map();
		activeFile = null;
		manager = null;

		mockStatusBarEl = {
			addClass: vi.fn(),
			addEventListener: vi.fn(),
			setText: vi.fn(),
			setCssStyles: vi.fn((styles: Partial<CSSStyleDeclaration>) => {
				Object.assign(mockStatusBarEl.style, styles);
			}),
			detach: vi.fn(),
			style: { display: '' },
		};

		const localStore = new Map<string, unknown>();
		mockApp = {
			loadLocalStorage: vi.fn((key: string) => localStore.get(key) ?? null),
			saveLocalStorage: vi.fn((key: string, val: unknown | null) => {
				if (val === null) {
					localStore.delete(key);
				} else {
					localStore.set(key, val);
				}
			}),
			vault: {
				configDir: '.obsidian',
				on: vi.fn((event: string, cb: (...args: unknown[]) => void) => {
					let set = vaultListeners.get(event);
					if (!set) {
						set = new Set();
						vaultListeners.set(event, set);
					}
					set.add(cb);
					return { event, cb } as unknown as EventRef;
				}),
				offref: vi.fn((ref: unknown) => {
					const r = ref as { event?: string; cb?: (...args: unknown[]) => void };
					if (r.event && r.cb) {
						vaultListeners.get(r.event)?.delete(r.cb);
					}
				}),
				getMarkdownFiles: () => Object.values(fileObjs),
				getAbstractFileByPath: (path: string) => fileObjs[path] ?? null,
				read: vi.fn(async (file: TFile) => diskFiles[file.path] ?? ''),
				modify: vi.fn(async (file: TFile, content: string) => {
					diskFiles[file.path] = content;
				}),
				createFolder: vi.fn(async () => undefined),
			},
			workspace: {
				getActiveFile: () => activeFile,
				on: vi.fn((event: string, cb: (...args: unknown[]) => void) => {
					let set = workspaceListeners.get(event);
					if (!set) {
						set = new Set();
						workspaceListeners.set(event, set);
					}
					set.add(cb);
					return { event, cb } as unknown as EventRef;
				}),
				offref: vi.fn((ref: unknown) => {
					const r = ref as { event?: string; cb?: (...args: unknown[]) => void };
					if (r.event && r.cb) {
						workspaceListeners.get(r.event)?.delete(r.cb);
					}
				}),
			},
			metadataCache: {
				getFileCache: (file: TFile) => ({ frontmatter: fmStore[file.path] ?? {} }),
			},
			fileManager: {
				processFrontMatter: vi.fn(
					async (file: TFile, cb: (fm: Record<string, unknown>) => void) => {
						const fm = { ...(fmStore[file.path] ?? {}) };
						cb(fm);
						fmStore[file.path] = fm;
						const body = (diskFiles[file.path] ?? '').replace(/^---\n[\s\S]*?\n---\n/, '');
						diskFiles[file.path] = `---\ntags: ${JSON.stringify(fm.tags ?? [])}\ndescription: "${fm.description ?? ''}"\n---\n${body}`;
					},
				),
				renameFile: vi.fn(async (file: TFile, newPath: string) => {
					const oldPath = file.path;
					const content = diskFiles[oldPath];
					delete diskFiles[oldPath];
					delete fileObjs[oldPath];
					file.path = newPath;
					file.name = newPath.split('/').pop() ?? newPath;
					file.basename = file.name.replace(/\.md$/i, '');
					fileObjs[newPath] = file;
					diskFiles[newPath] = content;
				}),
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
		settings.batchWatch = {
			rules: [makeRule()],
			dailyMaxItems: 30,
			burstLimit: 8,
			showStatusBar: true,
		};

		mockPlugin = {
			app: mockApp,
			settings,
			addStatusBarItem: vi.fn(() => mockStatusBarEl),
		} as unknown as LuminaPlugin;
	});

	afterEach(() => {
		vi.useRealTimers();
		manager?.destroy();
		resetBatchStore();
		resetBatchWatchStore();
		resetEntitlementState();
	});

	async function flushAsync(ms = 30): Promise<void> {
		await new Promise((resolve) => setTimeout(resolve, ms));
	}

	it('Auto-Stage 모드에서 새 노트를 감지해 검토 대기열에 쌓고, 수락 시 내용 반영 + 폴더 이동 + 롤백 스냅샷을 기록한다', async () => {
		vi.mocked(createProvider).mockReturnValue({
			chat: vi.fn().mockResolvedValue({
				content: '{"tags": ["인박스", "정리"], "description": "자동감시 테스트 요약"}',
				usage: { inputTokens: 30, outputTokens: 15, totalTokens: 45 },
			}),
		} as unknown as ReturnType<typeof createProvider>);

		manager = new FolderWatchManager(mockPlugin, {
			startupGraceMs: 0,
			mtimeMaxAgeMs: 10000,
			selfCooldownMs: 3000,
			rateLimitRetryWaitMs: 0,
		});
		manager.init();

		const note = makeFile('00_Inbox/hello.md');
		fileObjs[note.path] = note;
		diskFiles[note.path] = '인박스에 방금 생성된 노트 본문입니다. 자동감시 동작을 검증합니다.';
		fmStore[note.path] = {};

		emitVault('create', note);
		await flushAsync();

		// auto-stage 단계에서는 디스크 수정·이동 없이 stagedItems에만 적재
		expect(mockApp.fileManager.processFrontMatter).not.toHaveBeenCalled();
		expect(mockApp.fileManager.renameFile).not.toHaveBeenCalled();

		const staged = getBatchWatchState().stagedItems;
		expect(staged).toHaveLength(1);
		expect(staged[0].path).toBe('00_Inbox/hello.md');
		expect(staged[0].steps).toHaveLength(1);
		expect(staged[0].moveProposal?.toPath).toBe('10_Processed/hello.md');

		// 수락 시 프론트매터 반영 + 이동 + 롤백 히스토리 기록
		const approved = await manager.approveStagedItem(staged[0].id);
		expect(approved).toBe(true);
		expect(getBatchWatchState().stagedItems).toHaveLength(0);
		expect(fileObjs['10_Processed/hello.md']).toBeDefined();
		expect(fmStore['00_Inbox/hello.md'].tags).toEqual(['인박스', '정리']);

		const history = getBatchState().history;
		expect(history).toHaveLength(1);
		expect(history[0].source).toBe('watch');
		expect(history[0].snapshots[0].movedFromPath).toBe('00_Inbox/hello.md');
		expect(history[0].snapshots[0].movedToPath).toBe('10_Processed/hello.md');
	});

	it('Auto-Apply 모드에서 즉시 수정·이동하며, 자가 수정 직후 modify 이벤트로 무한 루프가 발생하지 않는다', async () => {
		mockPlugin.settings.batchWatch!.rules = [
			makeRule({ executionMode: 'auto-apply', recipes: ['frontmatter'] }),
		];
		const chatSpy = vi.fn().mockResolvedValue({
			content: '{"tags": ["자동"], "description": "즉시 반영 요약"}',
		});
		vi.mocked(createProvider).mockReturnValue({
			chat: chatSpy,
		} as unknown as ReturnType<typeof createProvider>);

		manager = new FolderWatchManager(mockPlugin, {
			startupGraceMs: 0,
			selfCooldownMs: 5000,
			rateLimitRetryWaitMs: 0,
		});
		manager.init();

		const note = makeFile('00_Inbox/auto.md');
		fileObjs[note.path] = note;
		diskFiles[note.path] = '즉시 적용 모드 테스트를 위한 충분히 긴 노트 내용입니다.';
		fmStore[note.path] = {};

		emitVault('create', note);
		await flushAsync();

		expect(chatSpy).toHaveBeenCalledTimes(1);
		expect(fileObjs['10_Processed/auto.md']).toBeDefined();

		// 자가 수정·이동 직후 발생하는 modify 이벤트는 쿨다운으로 무시되어야 함
		emitVault('modify', note);
		await flushAsync();
		expect(chatSpy).toHaveBeenCalledTimes(1);
	});

	it('시작 유예 기간과 과거 mtime(Obsidian Sync 유입) 파일은 create 트리거를 무시한다', async () => {
		const chatSpy = vi.fn().mockResolvedValue({
			content: '{"tags": ["테스트"], "description": "요약"}',
		});
		vi.mocked(createProvider).mockReturnValue({
			chat: chatSpy,
		} as unknown as ReturnType<typeof createProvider>);

		manager = new FolderWatchManager(mockPlugin, {
			startupGraceMs: 5000,
			mtimeMaxAgeMs: 3000,
		});
		manager.init();

		// 1. 시작 유예 기간 중 create 무시
		const duringGrace = makeFile('00_Inbox/grace.md', Date.now());
		fileObjs[duringGrace.path] = duringGrace;
		diskFiles[duringGrace.path] = '유예 기간 테스트용 충분히 긴 마크다운 문서입니다.';
		emitVault('create', duringGrace);
		await flushAsync();
		expect(chatSpy).not.toHaveBeenCalled();

		// 2. 유예 종료 후에도 과거 mtime(Sync 다운로드) 파일 무시
		manager.destroy();
		manager = new FolderWatchManager(mockPlugin, {
			startupGraceMs: 0,
			mtimeMaxAgeMs: 3000,
		});
		manager.init();

		const syncedOld = makeFile('00_Inbox/synced.md', Date.now() - 60_000);
		fileObjs[syncedOld.path] = syncedOld;
		diskFiles[syncedOld.path] = '다른 기기에서 동기화되어 내려온 오래된 노트입니다.';
		emitVault('create', syncedOld);
		await flushAsync();
		expect(chatSpy).not.toHaveBeenCalled();
	});

	it('현재 활성 편집 중인 노트는 보류되었다가 다른 노트로 이동(file-open)하면 실행된다', async () => {
		const note = makeFile('00_Inbox/editing.md');
		const other = makeFile('Notes/other.md');
		fileObjs[note.path] = note;
		fileObjs[other.path] = other;
		diskFiles[note.path] = '사용자가 현재 편집 중인 충분히 긴 노트 본문입니다.';
		fmStore[note.path] = {};
		activeFile = note;

		const chatSpy = vi.fn().mockResolvedValue({
			content: '{"tags": ["편집후"], "description": "지연 실행 요약"}',
		});
		vi.mocked(createProvider).mockReturnValue({
			chat: chatSpy,
		} as unknown as ReturnType<typeof createProvider>);

		manager = new FolderWatchManager(mockPlugin, {
			startupGraceMs: 0,
			rateLimitRetryWaitMs: 0,
		});
		manager.init();

		emitVault('modify', note);
		await flushAsync();
		expect(chatSpy).not.toHaveBeenCalled();

		// 다른 노트로 포커스 이동
		emitWorkspace('file-open', other);
		await flushAsync();
		expect(chatSpy).toHaveBeenCalledTimes(1);
		expect(getBatchWatchState().stagedItems).toHaveLength(1);
	});

	it('단시간 대량 유입 시 버스트 차단(Circuit Breaker)이 동작하고, 일일 상한 및 destroy() 정리를 준수한다', async () => {
		mockPlugin.settings.batchWatch!.burstLimit = 3;
		mockPlugin.settings.batchWatch!.rules = [
			makeRule({ debounceSec: 1 }), // 버스트 취소 검증을 위해 1초 디바운스
		];
		const chatSpy = vi.fn().mockResolvedValue({
			content: '{"tags": ["t"], "description": "d"}',
		});
		vi.mocked(createProvider).mockReturnValue({
			chat: chatSpy,
		} as unknown as ReturnType<typeof createProvider>);

		manager = new FolderWatchManager(mockPlugin, {
			startupGraceMs: 0,
			burstWindowMs: 10000,
		});
		manager.init();

		expect(manager.isPathManagedForFrontmatter('00_Inbox/a.md')).toBe(true);
		expect(manager.isPathManagedForFrontmatter('Other/a.md')).toBe(false);

		for (const name of ['1.md', '2.md', '3.md']) {
			const f = makeFile(`00_Inbox/${name}`);
			fileObjs[f.path] = f;
			diskFiles[f.path] = '대량 유입 테스트 노트 본문입니다. 충분히 긴 내용입니다.';
			emitVault('create', f);
		}

		expect(
			getBatchWatchState().activityLog.some((l) => l.status === 'burst-paused'),
		).toBe(true);
		expect(chatSpy).not.toHaveBeenCalled();

		manager.destroy();
		expect(mockStatusBarEl.detach).toHaveBeenCalledTimes(1);
		for (const set of vaultListeners.values()) {
			expect(set.size).toBe(0);
		}
		for (const set of workspaceListeners.values()) {
			expect(set.size).toBe(0);
		}
	});

	it('일일 상한(dailyMaxItems) 도달 시 추가 자동감시 작업을 차단하고 daily-cap 로그를 기록한다', async () => {
		const { incrementDailyProcessed } = await import('../../../../core/store/batchWatchStore');
		mockPlugin.settings.batchWatch!.dailyMaxItems = 2;
		incrementDailyProcessed();
		incrementDailyProcessed();

		const chatSpy = vi.fn().mockResolvedValue({
			content: '{"tags": ["x"], "description": "y"}',
		});
		vi.mocked(createProvider).mockReturnValue({
			chat: chatSpy,
		} as unknown as ReturnType<typeof createProvider>);

		manager = new FolderWatchManager(mockPlugin, {
			startupGraceMs: 0,
			mtimeMaxAgeMs: 0,
		});
		manager.init();

		const f3 = makeFile('00_Inbox/third.md');
		fileObjs[f3.path] = f3;
		diskFiles[f3.path] = '일일 상한 초과 테스트 노트 본문입니다. 충분히 긴 내용입니다.';
		emitVault('create', f3);
		await flushAsync();

		expect(chatSpy).not.toHaveBeenCalled();
		expect(getBatchWatchState().stagedItems).toHaveLength(0);
		expect(
			getBatchWatchState().activityLog.some(
				(l) => l.status === 'daily-cap' && l.path === '00_Inbox/third.md',
			),
		).toBe(true);
	});

	it('runRuleNow 수동 실행, rejectStagedItem, approveAllStaged, setDeviceEnabled(false/true)가 정상 동작한다', async () => {
		vi.mocked(createProvider).mockReturnValue({
			chat: vi.fn().mockResolvedValue({
				content: '{"tags": ["수동"], "description": "요약"}',
			}),
		} as unknown as ReturnType<typeof createProvider>);

		const f1 = makeFile('00_Inbox/p1.md');
		const f2 = makeFile('00_Inbox/p2.md');
		fileObjs[f1.path] = f1;
		fileObjs[f2.path] = f2;
		diskFiles[f1.path] = '첫 번째 수동 스캔 테스트 본문입니다. 충분한 길이를 확보합니다.';
		diskFiles[f2.path] = '두 번째 수동 스캔 테스트 본문입니다. 충분한 길이를 확보합니다.';
		fmStore[f1.path] = {};
		fmStore[f2.path] = {};

		manager = new FolderWatchManager(mockPlugin, {
			startupGraceMs: 0,
			rateLimitRetryWaitMs: 0,
		});
		manager.init();

		// 1) runRuleNow 수동 스캔 -> 2건 staged
		const queuedCount = await manager.runRuleNow('rule-1');
		expect(queuedCount).toBe(2);
		await flushAsync(50);
		expect(getBatchWatchState().stagedItems).toHaveLength(2);

		// 2) rejectStagedItem 1건 거절 -> approveAllStaged 나머지 1건 일괄 수락
		const staged = getBatchWatchState().stagedItems;
		manager.rejectStagedItem(staged[0].id);
		expect(getBatchWatchState().stagedItems).toHaveLength(1);

		const approved = await manager.approveAllStaged();
		expect(approved).toBe(1);
		expect(getBatchWatchState().stagedItems).toHaveLength(0);

		// 3) setDeviceEnabled(false) 시 감시 리스너 중단, 다시 true로 켜면 재활성화
		manager.setDeviceEnabled(false);
		expect(getBatchWatchState().deviceWatchEnabled).toBe(false);
		expect(manager.isPathManagedForFrontmatter('00_Inbox/new.md')).toBe(false);
		const f3 = makeFile('00_Inbox/ignored-while-off.md');
		fileObjs[f3.path] = f3;
		diskFiles[f3.path] = '기기 감시 꺼짐 상태 테스트 본문입니다. 충분히 긴 내용입니다.';
		emitVault('create', f3);
		await flushAsync();
		expect(getBatchWatchState().stagedItems).toHaveLength(0);

		manager.setDeviceEnabled(true);
		expect(getBatchWatchState().deviceWatchEnabled).toBe(true);
		emitVault('create', f3);
		await flushAsync(50);
		expect(getBatchWatchState().stagedItems).toHaveLength(1);
	});

	it('interval 주기 스캔 타이머, 429 재시도, rename 시 기존 디바운스 취소가 동작한다', async () => {
		vi.useFakeTimers();

		const chatSpy = vi
			.fn()
			.mockRejectedValueOnce(new Error('HTTP 429 rate limit'))
			.mockResolvedValue({
				content: '{"tags": ["주기"], "description": "주기 스캔 요약"}',
			});
		vi.mocked(createProvider).mockReturnValue({
			chat: chatSpy,
		} as unknown as ReturnType<typeof createProvider>);

		mockPlugin.settings.batchWatch!.rules = [
			makeRule({ triggerMode: 'interval', intervalMin: 1, debounceSec: 2 }),
		];

		const periodicFile = makeFile('00_Inbox/periodic.md');
		fileObjs[periodicFile.path] = periodicFile;
		diskFiles[periodicFile.path] = '주기 스캔 타이머 테스트용 충분히 긴 본문 내용입니다.';
		fmStore[periodicFile.path] = {};

		manager = new FolderWatchManager(mockPlugin, {
			startupGraceMs: 0,
			rateLimitRetryWaitMs: 0,
		});
		manager.init();

		// 1분 주기 타이머 도달 시 스캔 + 429 1회 재시도 후 staged 생성
		await vi.advanceTimersByTimeAsync(60_000);
		await vi.advanceTimersByTimeAsync(0);
		expect(chatSpy).toHaveBeenCalledTimes(2);
		expect(getBatchWatchState().stagedItems).toHaveLength(1);

		// rename 시 기존 debounce 타이머 취소 검증
		mockPlugin.settings.batchWatch!.rules = [
			makeRule({ triggerMode: 'on-create', debounceSec: 5 }),
		];
		manager.syncWatchers();
		const moving = makeFile('00_Inbox/before-move.md', Date.now());
		fileObjs[moving.path] = moving;
		diskFiles[moving.path] = '이름 변경 디바운스 취소 테스트용 본문입니다.';
		emitVault('create', moving);

		moving.path = 'Notes/after-move.md';
		emitVault('rename', moving, '00_Inbox/before-move.md');
		await vi.advanceTimersByTimeAsync(6000);
		// on-create 규칙의 5초 타이머가 취소되어 추가 chat 호출이 없어야 함
		expect(chatSpy).toHaveBeenCalledTimes(2);
	});

	it('sourceFolder가 루트("/") 또는 빈 값인 규칙(WCH-02)은 활성화하지 않고 이벤트를 무시한다', async () => {
		mockPlugin.settings.batchWatch!.rules = [
			makeRule({ id: 'root-rule', sourceFolder: '/' }),
			makeRule({ id: 'empty-rule', sourceFolder: '   ' }),
		];
		const chatSpy = vi.fn();
		vi.mocked(createProvider).mockReturnValue({
			chat: chatSpy,
		} as unknown as ReturnType<typeof createProvider>);

		manager = new FolderWatchManager(mockPlugin, { startupGraceMs: 0, mtimeMaxAgeMs: 0 });
		manager.init();

		// 유효한 규칙이 없으므로 vault 리스너 자체가 등록되지 않아야 함
		expect(vaultListeners.size).toBe(0);
		expect(manager.isPathManagedForFrontmatter('root-note.md')).toBe(false);
		expect(chatSpy).not.toHaveBeenCalled();
	});

	it('Pro 권한 해제 시(ENT-04) 감시 리스너를 즉시 해제하되 규칙 설정은 그대로 보존한다', () => {
		manager = new FolderWatchManager(mockPlugin, { startupGraceMs: 0 });
		manager.init();
		expect((vaultListeners.get('create')?.size ?? 0)).toBeGreaterThan(0);

		// Pro 만료/해제 시뮬레이션
		resetEntitlementState();
		manager.syncWatchers();

		for (const set of vaultListeners.values()) {
			expect(set.size).toBe(0);
		}
		expect(mockStatusBarEl.style.display).toBe('none');
		expect(mockPlugin.settings.batchWatch?.rules).toHaveLength(1);
	});

	it('연속 modify 디바운스 병합(WCH-04), includeSubfolders(WCH-07), recipes 빈 배열 이동(WCH-12), 파일 삭제 대기 정리(WCH-17)를 처리한다', async () => {
		vi.useFakeTimers();

		const chatSpy = vi.fn().mockResolvedValue({
			content: '{"tags": ["병합"], "description": "디바운스 요약"}',
		});
		vi.mocked(createProvider).mockReturnValue({
			chat: chatSpy,
		} as unknown as ReturnType<typeof createProvider>);

		// WCH-04 + WCH-07: includeSubfolders=false, debounceSec=3
		mockPlugin.settings.batchWatch!.rules = [
			makeRule({ triggerMode: 'on-create-or-modify', debounceSec: 3, includeSubfolders: false }),
		];
		manager = new FolderWatchManager(mockPlugin, {
			startupGraceMs: 0,
			mtimeMaxAgeMs: 0,
			rateLimitRetryWaitMs: 0,
		});
		manager.init();

		const topNote = makeFile('00_Inbox/burst-edit.md');
		const subNote = makeFile('00_Inbox/sub/nested.md');
		fileObjs[topNote.path] = topNote;
		fileObjs[subNote.path] = subNote;
		diskFiles[topNote.path] = '연속 수정 디바운스 테스트용 충분히 긴 노트 본문입니다.';
		diskFiles[subNote.path] = '하위 폴더 무시 테스트용 충분히 긴 노트 본문입니다.';
		fmStore[topNote.path] = {};
		fmStore[subNote.path] = {};

		// 하위 폴더 파일은 includeSubfolders=false에서 무시
		emitVault('modify', subNote);
		// 동일 파일 연속 3회 수정 -> 1회만 호출되어야 함
		emitVault('modify', topNote);
		await vi.advanceTimersByTimeAsync(1000);
		emitVault('modify', topNote);
		await vi.advanceTimersByTimeAsync(1000);
		emitVault('modify', topNote);
		await vi.advanceTimersByTimeAsync(3100);

		expect(chatSpy).toHaveBeenCalledTimes(1);
		expect(getBatchWatchState().stagedItems).toHaveLength(1);

		// WCH-17: 대기 항목 수락 전 원본 파일이 삭제되면 오류 없이 정리되고 failed 로그 기록
		const stagedId = getBatchWatchState().stagedItems[0].id;
		delete fileObjs[topNote.path];
		const approveMissing = await manager.approveStagedItem(stagedId);
		expect(approveMissing).toBe(false);
		expect(getBatchWatchState().stagedItems).toHaveLength(0);
		expect(getBatchWatchState().activityLog.some((l) => l.status === 'failed' && l.path === topNote.path)).toBe(true);

		// WCH-12: recipes=[] 빈 배열이면 LLM 호출 없이 폴더 이동만 수행
		mockPlugin.settings.batchWatch!.rules = [
			makeRule({
				id: 'move-only',
				recipes: [],
				debounceSec: 0,
				includeSubfolders: true,
				executionMode: 'auto-apply',
			}),
		];
		manager.syncWatchers();
		emitVault('modify', subNote);
		await vi.advanceTimersByTimeAsync(50);

		expect(chatSpy).toHaveBeenCalledTimes(1); // 추가 LLM 호출 없음
		expect(fileObjs['10_Processed/nested.md']).toBeDefined();
	});

	it('다중 레시피 중간 단계 LLM 실패(EDGE-02) 시 오류 로그를 남기고 파일을 이동하지 않는다', async () => {
		mockPlugin.settings.batchWatch!.rules = [
			makeRule({
				recipes: ['autolink', 'frontmatter'],
				executionMode: 'auto-stage',
				debounceSec: 0,
			}),
		];
		vi.mocked(createProvider).mockReturnValue({
			chat: vi.fn().mockRejectedValue(new Error('HTTP 500 Upstream Failed')),
		} as unknown as ReturnType<typeof createProvider>);

		manager = new FolderWatchManager(mockPlugin, {
			startupGraceMs: 0,
			mtimeMaxAgeMs: 0,
			rateLimitRetryWaitMs: 0,
		});
		manager.init();

		const f = makeFile('00_Inbox/multi-fail.md');
		fileObjs[f.path] = f;
		diskFiles[f.path] = '다중 레시피 중간 실패 테스트를 위한 충분히 긴 노트 본문입니다.';
		fmStore[f.path] = {};

		emitVault('create', f);
		await flushAsync(40);

		expect(getBatchWatchState().stagedItems).toHaveLength(0);
		expect(fileObjs['00_Inbox/multi-fail.md']).toBeDefined();
		expect(fileObjs['10_Processed/multi-fail.md']).toBeUndefined();
		expect(
			getBatchWatchState().activityLog.some(
				(l) => l.status === 'failed' && l.path === '00_Inbox/multi-fail.md',
			),
		).toBe(true);
	});

	it('Watch 자동감시(Auto-Apply)와 수동 Batch가 동일 파일에 경합(EDGE-03)할 때 수동 적용이 Watch 수정본을 덮어쓰지 않고 충돌을 감지한다', async () => {
		const { BatchStudioController } = await import('../../batchController');
		mockPlugin.settings.batchWatch!.rules = [
			makeRule({
				recipes: ['frontmatter'],
				executionMode: 'auto-apply',
				debounceSec: 0,
				moveAction: {
					...makeRule().moveAction,
					mode: 'none',
					fixedTargetFolder: '',
				},
			}),
		];
		vi.mocked(createProvider).mockReturnValue({
			chat: vi.fn().mockResolvedValue({
				content: '{"tags": ["경합테스트"], "description": "자동 반영 요약"}',
				usage: { inputTokens: 10, outputTokens: 10, totalTokens: 20 },
			}),
		} as unknown as ReturnType<typeof createProvider>);

		const sharedFile = makeFile('00_Inbox/shared.md');
		fileObjs[sharedFile.path] = sharedFile;
		diskFiles[sharedFile.path] = 'Watch와 수동 배치가 동시에 접근하는 충분히 긴 마크다운 문서입니다. 최소 글자 수 기준인 50자를 여유 있게 초과하도록 작성합니다.';
		fmStore[sharedFile.path] = {};

		// 1) 수동 Batch가 먼저 스테이징 완료
		const manualController = new BatchStudioController(mockPlugin, { rateLimitRetryWaitMs: 0 });
		await manualController.startBatch();
		expect(getBatchState().queue.find((q) => q.path === '00_Inbox/shared.md')?.status).toBe('staged');

		// 2) 수동 수락 전, Watch Auto-Apply가 먼저 디스크를 갱신
		manager = new FolderWatchManager(mockPlugin, {
			startupGraceMs: 0,
			mtimeMaxAgeMs: 0,
			rateLimitRetryWaitMs: 0,
		});
		manager.init();
		emitVault('create', sharedFile);
		await flushAsync(40);
		const watchUpdatedContent = diskFiles['00_Inbox/shared.md'];
		expect(watchUpdatedContent).toContain('경합테스트');

		// 3) 수동 Batch 단건 수락 시도 -> 외부 변경 충돌 감지 후 덮어쓰기 차단
		const applied = await manualController.applySingleItem('00_Inbox/shared.md');
		expect(applied).toBe(false);
		expect(diskFiles['00_Inbox/shared.md']).toBe(watchUpdatedContent);
		expect(getBatchState().queue.find((q) => q.path === '00_Inbox/shared.md')?.status).toBe('failed');
	});

	it('auto-stage 다중 레시피(frontmatter + summary-callout) 승인 시 양쪽 변경이 모두 보존되고 외부 수정 시 승인이 차단된다', async () => {
		mockPlugin.settings.batchWatch!.rules = [
			makeRule({
				recipes: ['frontmatter', 'summary-callout'],
				executionMode: 'auto-stage',
				debounceSec: 0,
				moveAction: {
					...makeRule().moveAction,
					mode: 'none',
					fixedTargetFolder: '',
				},
			}),
		];

		let callIdx = 0;
		vi.mocked(createProvider).mockReturnValue({
			chat: vi.fn().mockImplementation(async () => {
				callIdx++;
				if (callIdx === 1) {
					return { content: '{"tags": ["합성태그"], "description": "합성 설명"}' };
				}
				return { content: '콜아웃 요약 문장입니다.' };
			}),
		} as unknown as ReturnType<typeof createProvider>);

		const multiFile = makeFile('00_Inbox/multi.md');
		fileObjs[multiFile.path] = multiFile;
		diskFiles[multiFile.path] = '다중 레시피 합성 테스트용 충분히 긴 마크다운 본문입니다. 최소 길이를 넘깁니다.';
		fmStore[multiFile.path] = {};

		manager = new FolderWatchManager(mockPlugin, {
			startupGraceMs: 0,
			mtimeMaxAgeMs: 0,
			rateLimitRetryWaitMs: 0,
		});
		manager.init();

		const queued = await manager.runRuleNow('rule-1');
		expect(queued).toBe(1);
		await flushAsync(50);

		const staged = getBatchWatchState().stagedItems;
		expect(staged).toHaveLength(1);
		expect(staged[0].stagedRawContent).toBe(diskFiles[multiFile.path]);

		// 승인 시 content 먼저 반영 후 frontmatter 반영 -> 콜아웃과 태그/설명 모두 보존
		const approved = await manager.approveStagedItem(staged[0].id);
		expect(approved).toBe(true);
		expect(diskFiles[multiFile.path]).toContain('> [!summary]');
		expect(diskFiles[multiFile.path]).toContain('콜아웃 요약 문장입니다.');
		expect(fmStore[multiFile.path].tags).toEqual(['합성태그']);
		expect(fmStore[multiFile.path].description).toBe('합성 설명');
	});

	it('auto-stage 후 외부 편집 충돌 시 승인을 차단하고 동시 중복 approveStagedItem 호출을 1회만 실행한다', async () => {
		mockPlugin.settings.batchWatch!.rules = [
			makeRule({
				recipes: ['summary-callout'],
				executionMode: 'auto-stage',
				debounceSec: 0,
				moveAction: {
					...makeRule().moveAction,
					mode: 'none',
					fixedTargetFolder: '',
				},
			}),
		];
		vi.mocked(createProvider).mockReturnValue({
			chat: vi.fn().mockResolvedValue({ content: '요약 문장' }),
		} as unknown as ReturnType<typeof createProvider>);

		const conflictFile = makeFile('00_Inbox/conflict.md');
		const dupFile = makeFile('00_Inbox/dup.md');
		fileObjs[conflictFile.path] = conflictFile;
		fileObjs[dupFile.path] = dupFile;
		diskFiles[conflictFile.path] = '충돌 감지 테스트용 충분히 긴 마크다운 문서입니다. 최소 길이 기준 초과.';
		diskFiles[dupFile.path] = '중복 승인 방지 테스트용 충분히 긴 마크다운 문서입니다. 최소 길이 기준 초과.';
		fmStore[conflictFile.path] = {};
		fmStore[dupFile.path] = {};

		manager = new FolderWatchManager(mockPlugin, {
			startupGraceMs: 0,
			mtimeMaxAgeMs: 0,
			rateLimitRetryWaitMs: 0,
		});
		manager.init();
		await manager.runRuleNow('rule-1');
		await flushAsync(50);

		const conflictItem = getBatchWatchState().stagedItems.find((s) => s.path === conflictFile.path)!;
		const dupItem = getBatchWatchState().stagedItems.find((s) => s.path === dupFile.path)!;

		// 1) 외부 수정 후 승인 -> false, 원본 보존, staged 유지
		diskFiles[conflictFile.path] = '사용자가 직접 수정한 소중한 내용입니다.';
		const conflictRes = await manager.approveStagedItem(conflictItem.id);
		expect(conflictRes).toBe(false);
		expect(diskFiles[conflictFile.path]).toBe('사용자가 직접 수정한 소중한 내용입니다.');
		expect(getBatchWatchState().stagedItems.some((s) => s.id === conflictItem.id)).toBe(true);

		// 2) 동일 staged 항목 동시 2회 승인 -> modify 1회만 수행
		const modifySpy = mockApp.vault.modify as ReturnType<typeof vi.fn>;
		let releaseModify!: () => void;
		modifySpy.mockImplementationOnce(async (f: TFile, content: string) => {
			await new Promise<void>((resolve) => {
				releaseModify = resolve;
			});
			diskFiles[f.path] = content;
		});

		const p1 = manager.approveStagedItem(dupItem.id);
		const p2 = manager.approveStagedItem(dupItem.id);
		await vi.waitFor(() => {
			expect(modifySpy).toHaveBeenCalledTimes(1);
		});
		releaseModify();
		const [r1, r2] = await Promise.all([p1, p2]);
		expect(r1).toBe(true);
		expect(r2).toBe(false);
		expect(modifySpy).toHaveBeenCalledTimes(1);
	});

	it('기기 토글 OFF 및 비활성 규칙 상태에서도 runRuleNow 수동 실행은 동작하고 비수동 잡은 큐에 잔류하지 않는다', async () => {
		mockPlugin.settings.batchWatch!.rules = [
			makeRule({
				id: 'disabled-rule',
				enabled: false,
				recipes: ['frontmatter'],
				executionMode: 'auto-stage',
				moveAction: {
					...makeRule().moveAction,
					mode: 'none',
					fixedTargetFolder: '',
				},
			}),
		];
		vi.mocked(createProvider).mockReturnValue({
			chat: vi.fn().mockResolvedValue({
				content: '{"tags": ["수동실행"], "description": "오프 상태 실행"}',
			}),
		} as unknown as ReturnType<typeof createProvider>);

		const manualFile = makeFile('00_Inbox/manual-off.md');
		fileObjs[manualFile.path] = manualFile;
		diskFiles[manualFile.path] = '기기 감시 OFF 및 규칙 비활성 상태에서 수동 실행할 충분히 긴 노트입니다.';
		fmStore[manualFile.path] = {};

		manager = new FolderWatchManager(mockPlugin, {
			startupGraceMs: 0,
			mtimeMaxAgeMs: 0,
			rateLimitRetryWaitMs: 0,
		});
		manager.init();
		manager.setDeviceEnabled(false);
		expect(getBatchWatchState().deviceWatchEnabled).toBe(false);

		const queued = await manager.runRuleNow('disabled-rule');
		expect(queued).toBe(1);
		await flushAsync(50);

		expect(getBatchWatchState().stagedItems).toHaveLength(1);
		expect(getBatchWatchState().stagedItems[0].path).toBe('00_Inbox/manual-off.md');
	});

	it('수동 실행(runRuleNow)은 일일 상한을 우회하고 dailyProcessedCount를 증가시키지 않는다', async () => {
		const { incrementDailyProcessed } = await import('../../../../core/store/batchWatchStore');
		mockPlugin.settings.batchWatch!.dailyMaxItems = 1;
		incrementDailyProcessed();
		expect(getBatchWatchState().dailyProcessedCount).toBe(1);

		vi.mocked(createProvider).mockReturnValue({
			chat: vi.fn().mockResolvedValue({
				content: '{"tags": ["수동"], "description": "우회"}',
			}),
		} as unknown as ReturnType<typeof createProvider>);

		const manualFile = makeFile('00_Inbox/manual-bypass.md');
		fileObjs[manualFile.path] = manualFile;
		diskFiles[manualFile.path] = '일일 상한 도달 상태에서 수동 실행할 충분히 긴 테스트 문서입니다.';
		fmStore[manualFile.path] = {};

		manager = new FolderWatchManager(mockPlugin, {
			startupGraceMs: 0,
			mtimeMaxAgeMs: 0,
			rateLimitRetryWaitMs: 0,
		});
		manager.init();
		await manager.runRuleNow('rule-1');
		await flushAsync(50);

		expect(getBatchWatchState().stagedItems.some((s) => s.path === manualFile.path)).toBe(true);
		expect(getBatchWatchState().dailyProcessedCount).toBe(1);
	});

	it('같은 파일 1개를 반복 수정해도 버스트 차단이 걸리지 않고, 서로 다른 파일 버스트 시 이미 큐에 들어간 비수동 잡을 취소한다', async () => {
		vi.useFakeTimers();
		mockPlugin.settings.batchWatch!.burstLimit = 3;
		mockPlugin.settings.batchWatch!.rules = [
			makeRule({
				triggerMode: 'on-create-or-modify',
				debounceSec: 1,
				executionMode: 'auto-stage',
			}),
		];

		let releaseFirst!: () => void;
		const chatSpy = vi.fn().mockImplementation(async () => {
			await new Promise<void>((resolve) => {
				releaseFirst = resolve;
			});
			return { content: '{"tags": ["t"], "description": "d"}' };
		});
		vi.mocked(createProvider).mockReturnValue({
			chat: chatSpy,
		} as unknown as ReturnType<typeof createProvider>);

		manager = new FolderWatchManager(mockPlugin, {
			startupGraceMs: 0,
			mtimeMaxAgeMs: 0,
			burstWindowMs: 10000,
		});
		manager.init();

		// 1) 동일 파일 1개 10회 연속 modify -> 고유 파일 수는 1이므로 버스트 차단 미발동
		const single = makeFile('00_Inbox/same.md');
		fileObjs[single.path] = single;
		diskFiles[single.path] = '동일 파일 반복 저장 테스트용 충분히 긴 마크다운 문서입니다.';
		fmStore[single.path] = {};
		for (let i = 0; i < 10; i++) {
			emitVault('modify', single);
		}
		expect(getBatchWatchState().activityLog.some((l) => l.status === 'burst-paused')).toBe(false);

		// 2) single.md가 큐에 적재된 후 실행을 붙잡아 둔 상태에서, 서로 다른 2개 파일 유입(총 고유 3개) -> 버스트 발동 & 대기 중 비수동 잡 취소
		await vi.advanceTimersByTimeAsync(1100);
		expect(chatSpy).toHaveBeenCalledTimes(1);

		const f2 = makeFile('00_Inbox/other-2.md');
		const f3 = makeFile('00_Inbox/other-3.md');
		fileObjs[f2.path] = f2;
		fileObjs[f3.path] = f3;
		diskFiles[f2.path] = '서로 다른 두 번째 파일의 충분히 긴 본문입니다.';
		diskFiles[f3.path] = '서로 다른 세 번째 파일의 충분히 긴 본문입니다.';
		fmStore[f2.path] = {};
		fmStore[f3.path] = {};

		// 먼저 f2가 디바운스 끝나 큐에 적재되도록 대기 (f1이 아직 진행 중이므로 jobQueue에 대기)
		emitVault('create', f2);
		await vi.advanceTimersByTimeAsync(1100);
		expect(getBatchWatchState().queuedCount).toBe(1);

		// f3 유입 -> 고유 파일 3개(same, other-2, other-3)로 버스트 발동 -> 대기 중인 f2 잡까지 취소
		emitVault('create', f3);
		expect(getBatchWatchState().activityLog.some((l) => l.status === 'burst-paused')).toBe(true);
		expect(getBatchWatchState().queuedCount).toBe(0);

		releaseFirst();
		await vi.advanceTimersByTimeAsync(100);
		expect(chatSpy).toHaveBeenCalledTimes(1);
		vi.useRealTimers();
	});

	it('감시 토글 OFF 상태에서도 stagedItems가 있으면 rename/delete를 동기화하고 대기열 0건 시 리스너를 해제한다', async () => {
		const { upsertWatchStagedItem } = await import('../../../../core/store/batchWatchStore');
		manager = new FolderWatchManager(mockPlugin, {
			startupGraceMs: 0,
			mtimeMaxAgeMs: 0,
		});
		manager.init();
		manager.setDeviceEnabled(false);

		const aFile = makeFile('00_Inbox/alpha.md');
		fileObjs[aFile.path] = aFile;
		upsertWatchStagedItem({
			id: 'st-rename',
			ruleId: 'rule-1',
			ruleName: 'Inbox Rule',
			path: '00_Inbox/alpha.md',
			basename: 'alpha',
			createdAt: Date.now(),
			steps: [],
			moveProposal: {
				fromPath: '00_Inbox/alpha.md',
				toPath: '10_Archive/alpha.md',
			},
			stagedRawContent: 'hello',
			tokensUsed: 10,
		});

		// 대기열이 생겼으므로 경량 rename/delete 리스너 부착
		expect((vaultListeners.get('rename')?.size ?? 0)).toBe(1);
		expect((vaultListeners.get('delete')?.size ?? 0)).toBe(1);
		expect((vaultListeners.get('create')?.size ?? 0)).toBe(0);

		// 같은 폴더 내 파일명 변경 -> path, basename, moveProposal.toPath 파일명 동기화
		const renamed = makeFile('00_Inbox/beta.md');
		delete fileObjs[aFile.path];
		fileObjs[renamed.path] = renamed;
		emitVault('rename', renamed, '00_Inbox/alpha.md');
		const afterRename = getBatchWatchState().stagedItems[0];
		expect(afterRename.path).toBe('00_Inbox/beta.md');
		expect(afterRename.basename).toBe('beta');
		expect(afterRename.moveProposal).toEqual({
			fromPath: '00_Inbox/beta.md',
			toPath: '10_Archive/beta.md',
		});

		// 삭제 시 대기열에서 즉시 제거되고 리스너도 0개로 해제
		delete fileObjs[renamed.path];
		emitVault('delete', renamed);
		expect(getBatchWatchState().stagedItems).toHaveLength(0);
		expect((vaultListeners.get('rename')?.size ?? 0)).toBe(0);
		expect((vaultListeners.get('delete')?.size ?? 0)).toBe(0);
	});

	it('충돌 마킹·restageStagedItem 재실행·approveAllStagedDetailed 요약·stopProcessing·minContentLength 스킵 로그가 동작한다', async () => {
		mockPlugin.settings.batchWatch!.rules = [
			makeRule({
				id: 'rule-1',
				recipes: ['summary-callout'],
				minContentLength: 30,
				debounceSec: 0,
				executionMode: 'auto-stage',
				moveAction: {
					...makeRule().moveAction,
					mode: 'none',
					fixedTargetFolder: '',
				},
			}),
		];
		vi.mocked(createProvider).mockReturnValue({
			chat: vi.fn().mockResolvedValue({ content: '요약 결과' }),
		} as unknown as ReturnType<typeof createProvider>);

		const shortFile = makeFile('00_Inbox/short.md');
		const conflictFile = makeFile('00_Inbox/conflict2.md');
		const okFile = makeFile('00_Inbox/ok2.md');
		fileObjs[shortFile.path] = shortFile;
		fileObjs[conflictFile.path] = conflictFile;
		fileObjs[okFile.path] = okFile;
		diskFiles[shortFile.path] = '짧음';
		diskFiles[conflictFile.path] = '충돌 복구 테스트용 충분히 긴 마크다운 문서입니다. 최소 길이 초과.';
		diskFiles[okFile.path] = '정상 적용 테스트용 충분히 긴 마크다운 문서입니다. 최소 길이 초과.';
		fmStore[shortFile.path] = {};
		fmStore[conflictFile.path] = {};
		fmStore[okFile.path] = {};

		manager = new FolderWatchManager(mockPlugin, {
			startupGraceMs: 0,
			mtimeMaxAgeMs: 0,
			rateLimitRetryWaitMs: 0,
		});
		manager.init();
		await manager.runRuleNow('rule-1');
		await flushAsync(50);

		// 1) minContentLength 미만 스킵 로그 + detail 기록 확인
		const skipLog = getBatchWatchState().activityLog.find(
			(l) => l.path === shortFile.path && l.status === 'skipped',
		);
		expect(skipLog?.detail).toContain('Below min length');

		// 2) 외부 수정 후 전체 수락 요약 확인 및 conflictDetected 마킹 확인
		diskFiles[conflictFile.path] = '외부에서 변경된 충분히 긴 새로운 문서 내용입니다. 최소 길이 초과.';
		const summary = await manager.approveAllStagedDetailed();
		expect(summary).toEqual({ total: 2, applied: 1, conflict: 1, failed: 0 });
		const remaining = getBatchWatchState().stagedItems;
		expect(remaining).toHaveLength(1);
		expect(remaining[0].conflictDetected).toBe(true);

		// 3) restageStagedItem 재실행 시 최신 본문으로 덮어쓰며 conflictDetected 해제
		const restageRes = await manager.restageStagedItem(remaining[0].id);
		expect(restageRes).toBe('queued');
		await flushAsync(50);
		const restaged = getBatchWatchState().stagedItems[0];
		expect(restaged.conflictDetected).toBeUndefined();
		expect(restaged.stagedRawContent).toBe(diskFiles[conflictFile.path]);

		// 4) stopProcessing으로 큐 정리 및 상태 리셋
		const cleared = manager.stopProcessing();
		expect(cleared).toBe(0);
		expect(getBatchWatchState().isProcessing).toBe(false);
		expect(getBatchWatchState().queuedCount).toBe(0);
	});

	it('stopProcessing 직후 이전 잡이 끝나기 전에 runRuleNow를 호출해도 후속 잡이 영구 정지하지 않고 실행된다', async () => {
		mockPlugin.settings.batchWatch!.rules = [
			makeRule({
				id: 'rule-a',
				sourceFolder: 'FolderA',
				recipes: ['summary-callout'],
				minContentLength: 5,
				debounceSec: 0,
				executionMode: 'auto-stage',
				moveAction: { ...makeRule().moveAction, mode: 'none', fixedTargetFolder: '' },
			}),
			makeRule({
				id: 'rule-b',
				sourceFolder: 'FolderB',
				recipes: ['summary-callout'],
				minContentLength: 5,
				debounceSec: 0,
				executionMode: 'auto-stage',
				moveAction: { ...makeRule().moveAction, mode: 'none', fixedTargetFolder: '' },
			}),
		];

		let releaseFirst!: () => void;
		const firstGate = new Promise<void>((resolve) => {
			releaseFirst = resolve;
		});
		const calls: string[] = [];
		vi.mocked(createProvider).mockReturnValue({
			chat: vi
				.fn()
				.mockImplementation(
					async (msgs: Array<{ content: string }>, opts?: { signal?: AbortSignal }) => {
						const text = msgs.map((m) => m.content).join('\n');
						if (text.includes('first-note')) {
							calls.push('a');
							await firstGate;
							if (opts?.signal?.aborted) {
								throw new Error('Aborted');
							}
							return { content: 'A 요약' };
						}
						calls.push('b');
						return { content: 'B 요약' };
					},
				),
		} as unknown as ReturnType<typeof createProvider>);

		const fileA = makeFile('FolderA/first.md');
		const fileB = makeFile('FolderB/second.md');
		fileObjs[fileA.path] = fileA;
		fileObjs[fileB.path] = fileB;
		diskFiles[fileA.path] = 'first-note 내용입니다.';
		diskFiles[fileB.path] = 'second-note 내용입니다.';
		fmStore[fileA.path] = {};
		fmStore[fileB.path] = {};

		manager = new FolderWatchManager(mockPlugin, {
			startupGraceMs: 0,
			mtimeMaxAgeMs: 0,
			rateLimitRetryWaitMs: 0,
		});
		manager.init();

		await manager.runRuleNow('rule-a');
		await vi.waitFor(() => expect(calls).toEqual(['a']));

		// 이전 잡(a)이 아직 끝나지 않은 상태에서 중단 후 즉시 다른 규칙(b) 실행
		manager.stopProcessing();
		await manager.runRuleNow('rule-b');
		releaseFirst();

		await vi.waitFor(() => expect(calls).toEqual(['a', 'b']));
		await flushAsync(30);
		expect(getBatchWatchState().isProcessing).toBe(false);
		expect(getBatchWatchState().queuedCount).toBe(0);
		expect(getBatchWatchState().stagedItems.map((s) => s.path)).toEqual([fileB.path]);
	});

	it('drainQueue 중 Pro 권한이 해제되면 잔여 큐를 비우고 무한 재진입하지 않는다', async () => {
		mockPlugin.settings.batchWatch!.rules = [
			makeRule({
				id: 'rule-pro',
				sourceFolder: '00_Inbox',
				recipes: ['summary-callout'],
				minContentLength: 5,
				debounceSec: 0,
				executionMode: 'auto-stage',
				moveAction: { ...makeRule().moveAction, mode: 'none', fixedTargetFolder: '' },
			}),
		];

		let releaseFirst!: () => void;
		const gate = new Promise<void>((resolve) => {
			releaseFirst = resolve;
		});
		const chatSpy = vi.fn().mockImplementation(async () => {
			await gate;
			return { content: '요약' };
		});
		vi.mocked(createProvider).mockReturnValue({
			chat: chatSpy,
		} as unknown as ReturnType<typeof createProvider>);

		const f1 = makeFile('00_Inbox/a1.md');
		const f2 = makeFile('00_Inbox/a2.md');
		fileObjs[f1.path] = f1;
		fileObjs[f2.path] = f2;
		diskFiles[f1.path] = '충분한 길이의 첫 번째 노트';
		diskFiles[f2.path] = '충분한 길이의 두 번째 노트';
		fmStore[f1.path] = {};
		fmStore[f2.path] = {};

		manager = new FolderWatchManager(mockPlugin, {
			startupGraceMs: 0,
			mtimeMaxAgeMs: 0,
			rateLimitRetryWaitMs: 0,
		});
		manager.init();

		await manager.runRuleNow('rule-pro');
		await vi.waitFor(() => expect(chatSpy).toHaveBeenCalledTimes(1));

		// 두 번째 잡이 대기 중인 상태에서 Pro 권한 해제
		resetEntitlementState();
		releaseFirst();
		await flushAsync(40);

		expect(chatSpy).toHaveBeenCalledTimes(1);
		expect(getBatchWatchState().queuedCount).toBe(0);
		expect(getBatchWatchState().isProcessing).toBe(false);
	});

	it('minContentLength=5 규칙에서 7자 본문은 10자 하한에 걸리지 않고 정상 실행된다', async () => {
		mockPlugin.settings.batchWatch!.rules = [
			makeRule({
				id: 'rule-short',
				sourceFolder: '00_Inbox',
				recipes: ['summary-callout'],
				minContentLength: 5,
				debounceSec: 0,
				executionMode: 'auto-stage',
				moveAction: { ...makeRule().moveAction, mode: 'none', fixedTargetFolder: '' },
			}),
		];

		const chatSpy = vi.fn().mockResolvedValue({ content: '짧은 노트 요약' });
		vi.mocked(createProvider).mockReturnValue({
			chat: chatSpy,
		} as unknown as ReturnType<typeof createProvider>);

		const shortFile = makeFile('00_Inbox/seven.md');
		fileObjs[shortFile.path] = shortFile;
		diskFiles[shortFile.path] = '일이삼사오육칠'; // 7자 (5 이상, 10 미만)
		fmStore[shortFile.path] = {};

		manager = new FolderWatchManager(mockPlugin, {
			startupGraceMs: 0,
			mtimeMaxAgeMs: 0,
			rateLimitRetryWaitMs: 0,
		});
		manager.init();

		await manager.runRuleNow('rule-short');
		await flushAsync(50);

		expect(chatSpy).toHaveBeenCalledTimes(1);
		expect(getBatchWatchState().stagedItems.map((s) => s.path)).toEqual([shortFile.path]);
		const skipLog = getBatchWatchState().activityLog.find(
			(l) => l.path === shortFile.path && l.status === 'skipped',
		);
		expect(skipLog).toBeUndefined();
	});
});
