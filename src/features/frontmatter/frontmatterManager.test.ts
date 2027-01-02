import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { Platform, TFile } from 'obsidian';
import {
	FrontmatterManager,
	sanitizeGeneratedFrontmatterData,
} from './frontmatterManager';
import { createProvider } from '../../core/llm-providers';
import { debugLogger } from '../../shared/debugLogger';
import { activeProjectId, projectList } from '../../core/store/projectStore';
import { StripFrontmatterModal } from './stripFrontmatterModal';
import type LuminaPlugin from '../../main';

vi.mock('../../core/llm-providers', () => ({
	createProvider: vi.fn(),
}));

describe('sanitizeGeneratedFrontmatterData', () => {
	it('tag1, tag2 같은 플레이스홀더 태그와 템플릿 설명을 제거한다', () => {
		const res = sanitizeGeneratedFrontmatterData({
			tags: ['tag1', 'tag2', '태그1', 'example', '<topic>'],
			description: "One-sentence summary of the document's core content",
		});

		expect(res).toBeNull();
	});

	it('유효한 태그의 선행 # 제거, 중복 제거, 최대 3개 제한을 적용한다', () => {
		const res = sanitizeGeneratedFrontmatterData({
			tags: ['#사과', '사과', 'tag1', ' 과수원 ', '품종', '여분태그'],
			description: '  사과와 과수원에 대한 짧은 메모입니다.  ',
		});

		expect(res).toEqual({
			tags: ['사과', '과수원', '품종'],
			description: '사과와 과수원에 대한 짧은 메모입니다.',
		});
	});

	it('태그가 모두 플레이스홀더여도 요약문이 유효하면 요약문만 보존한다', () => {
		const res = sanitizeGeneratedFrontmatterData({
			tags: ['tag1', 'tag2'],
			description: '사과를 먹은 일상을 기록한 짧은 노트입니다.',
		});

		expect(res).toEqual({
			tags: [],
			description: '사과를 먹은 일상을 기록한 짧은 노트입니다.',
		});
	});
});

describe('FrontmatterManager', () => {
	let mockApp: {
		vault: { read: ReturnType<typeof vi.fn> };
		metadataCache: { getFileCache: ReturnType<typeof vi.fn> };
		fileManager: { processFrontMatter: ReturnType<typeof vi.fn> };
	};
	let mockPlugin: LuminaPlugin;

	beforeEach(() => {
		vi.clearAllMocks();
		mockApp = {
			vault: {
				read: vi.fn().mockResolvedValue('오늘은 맛있는 사과를 먹었다. 마당에 사과나무도 있고 풋사과도 참 많다. 사과가 달콤하다.'),
			},
			metadataCache: {
				getFileCache: vi.fn().mockReturnValue({ frontmatter: { title: '사과' } }),
			},
			fileManager: {
				processFrontMatter: vi.fn().mockImplementation(async (_f: TFile, cb: (fm: Record<string, unknown>) => void) => {
					const fm: Record<string, unknown> = { title: '사과' };
					cb(fm);
					return fm;
				}),
			},
		};
		mockPlugin = {
			app: mockApp,
			settings: {
				misc: { autoFrontmatter: true },
				connections: {
					taskProviderId: 'google',
					taskModelId: 'gemini-2.5-flash',
					providers: [{ id: 'google', type: 'google', isVerified: true, availableModels: ['gemini-2.5-flash'] }],
				},
			},
		} as unknown as LuminaPlugin;
	});

	it('LLM이 tag1/tag2만 반환하면 tags를 기록하지 않고 유효한 description만 반영하며 lumina* 필드를 남기지 않는다', async () => {
		const writtenFm: Record<string, unknown> = { title: '사과' };
		mockApp.fileManager.processFrontMatter.mockImplementation(async (_f: TFile, cb: (fm: Record<string, unknown>) => void) => {
			cb(writtenFm);
		});
		vi.mocked(createProvider).mockReturnValue({
			chat: vi.fn().mockResolvedValue({
				content: '{"tags": ["tag1", "tag2"], "description": "사과에 관한 짧은 노트입니다."}',
			}),
		} as unknown as ReturnType<typeof createProvider>);

		const manager = new FrontmatterManager(mockPlugin);
		const file = Object.assign(new TFile(), { path: '사과.md', basename: '사과', extension: 'md' });
		await (manager as unknown as { generateFrontmatterData(f: TFile): Promise<void> }).generateFrontmatterData(file);

		expect(mockApp.fileManager.processFrontMatter).toHaveBeenCalledTimes(1);
		expect(writtenFm.tags).toBeUndefined();
		expect(writtenFm.description).toBe('사과에 관한 짧은 노트입니다.');
		expect(writtenFm.luminaCreated).toBeUndefined();
		expect(writtenFm.luminaModified).toBeUndefined();
		expect(writtenFm.luminaVersion).toBeUndefined();
	});

	it('LLM 프롬프트에 tag1/tag2 플레이스홀더 예시 대신 명시적 금지 규칙이 포함된다', async () => {
		const chatSpy = vi.fn().mockResolvedValue({
			content: '{"tags": ["과일", "사과"], "description": "사과를 다룬 노트입니다."}',
		});
		vi.mocked(createProvider).mockReturnValue({ chat: chatSpy } as unknown as ReturnType<typeof createProvider>);

		const manager = new FrontmatterManager(mockPlugin);
		const file = Object.assign(new TFile(), { path: '사과.md', basename: '사과', extension: 'md' });
		await (manager as unknown as { generateFrontmatterData(f: TFile): Promise<void> }).generateFrontmatterData(file);

		const promptArg = (chatSpy.mock.calls[0][0] as Array<{ content: string }>)[0].content;
		expect(promptArg).toContain('NEVER copy placeholder strings');
		expect(promptArg).not.toContain('["tag1", "tag2"]');
	});

	it('Windows CRLF 프론트매터를 제거한 본문만 LLM에 전달한다', async () => {
		const crlfNote =
			'---\r\ntitle: 사과\r\nsecret_meta: should_not_appear\r\n---\r\n오늘은 맛있는 사과를 먹었다. 마당에 사과나무도 있고 풋사과도 참 많다. 사과가 달콤하다.';
		mockApp.vault.read.mockResolvedValue(crlfNote);

		const chatSpy = vi.fn().mockResolvedValue({
			content: '{"tags": ["사과"], "description": "사과에 대한 짧은 메모입니다."}',
		});
		vi.mocked(createProvider).mockReturnValue({ chat: chatSpy } as unknown as ReturnType<typeof createProvider>);

		const manager = new FrontmatterManager(mockPlugin);
		const file = Object.assign(new TFile(), { path: '사과.md', basename: '사과', extension: 'md' });
		await (manager as unknown as { generateFrontmatterData(f: TFile): Promise<void> }).generateFrontmatterData(file);

		expect(chatSpy).toHaveBeenCalledTimes(1);
		const promptArg = (chatSpy.mock.calls[0][0] as Array<{ content: string }>)[0].content;
		expect(promptArg).not.toContain('secret_meta: should_not_appear');
		expect(promptArg).not.toContain('---\r\n');
		expect(promptArg).toContain('오늘은 맛있는 사과를 먹었다.');
	});

	it('maxOutputTokens 1000으로 요청하며 <think> 블록 안의 중괄호를 제거하고 JSON만 파싱한다', async () => {
		const writtenFm: Record<string, unknown> = {};
		mockApp.fileManager.processFrontMatter.mockImplementation(async (_f: TFile, cb: (fm: Record<string, unknown>) => void) => {
			cb(writtenFm);
		});

		const chatSpy = vi.fn().mockResolvedValue({
			content: '<think>스키마 예시 {invalid: json} 확인 완료</think>\n```json\n{"tags": ["과수원", "사과"], "description": "사과 메모입니다."}\n```',
		});
		vi.mocked(createProvider).mockReturnValue({ chat: chatSpy } as unknown as ReturnType<typeof createProvider>);

		const manager = new FrontmatterManager(mockPlugin);
		const file = Object.assign(new TFile(), { path: '사과.md', basename: '사과', extension: 'md' });
		await (manager as unknown as { generateFrontmatterData(f: TFile): Promise<void> }).generateFrontmatterData(file);

		expect(chatSpy).toHaveBeenCalledWith(
			expect.any(Array),
			expect.objectContaining({
				maxOutputTokens: 1000,
				responseFormat: expect.objectContaining({
					type: 'json_schema',
					jsonSchema: expect.objectContaining({ name: 'frontmatter_metadata' }),
				}),
				reasoning: { effort: 'off' },
			}),
		);
		expect(writtenFm.tags).toEqual(['과수원', '사과']);
		expect(writtenFm.description).toBe('사과 메모입니다.');
	});

	it('활성 편집 전용으로 동작하며 create 리스너를 등록하지 않고 folderWatchManager 관리 파일은 modify 이벤트에서 양보한다', async () => {
		vi.useFakeTimers();
		try {
			const vaultHandlers = new Map<string, (file: TFile) => void>();
			const managedFile = Object.assign(new TFile(), {
				path: '00_Inbox/note.md',
				basename: 'note',
				extension: 'md',
			});
			const unmanagedFile = Object.assign(new TFile(), {
				path: 'Notes/note.md',
				basename: 'note',
				extension: 'md',
			});

			let currentActive: TFile | null = managedFile;
			const extMockApp = {
				...mockApp,
				vault: {
					...mockApp.vault,
					on: vi.fn((event: string, cb: (file: TFile) => void) => {
						vaultHandlers.set(event, cb);
						return { event };
					}),
					offref: vi.fn(),
				},
				workspace: {
					getActiveFile: vi.fn(() => currentActive),
					on: vi.fn((event: string, cb: (file: TFile | null) => void) => {
						if (event === 'file-open') {
							vaultHandlers.set('file-open', cb as (file: TFile) => void);
						}
						return { event };
					}),
					offref: vi.fn(),
				},
			};
			const extPlugin = {
				...mockPlugin,
				app: extMockApp,
				registerEvent: vi.fn(),
				folderWatchManager: {
					isPathManagedForFrontmatter: vi.fn((path: string) => path.startsWith('00_Inbox/')),
				},
			} as unknown as LuminaPlugin;

			const manager = new FrontmatterManager(extPlugin);
			const generateSpy = vi.spyOn(
				manager as unknown as { generateFrontmatterData: (f: TFile) => Promise<void> },
				'generateFrontmatterData',
			).mockResolvedValue(undefined);

			manager.registerEvents();

			// create 이벤트는 등록하지 않음 (활성 편집 전용 정책)
			expect(vaultHandlers.has('create')).toBe(false);

			// folderWatchManager가 관리 중인 파일은 활성 상태여도 modify 시 LLM 생성 예약 스킵
			vaultHandlers.get('modify')?.(managedFile);
			await vi.advanceTimersByTimeAsync(8500);
			expect(generateSpy).not.toHaveBeenCalled();

			// 비활성 파일은 modify 시 스킵
			vaultHandlers.get('modify')?.(unmanagedFile);
			await vi.advanceTimersByTimeAsync(8500);
			expect(generateSpy).not.toHaveBeenCalled();

			// 관리되지 않는 활성 파일은 modify 후 8초 디바운스로 LLM 생성 예약됨
			currentActive = unmanagedFile;
			vaultHandlers.get('file-open')?.(unmanagedFile);
			vaultHandlers.get('modify')?.(unmanagedFile);
			await vi.advanceTimersByTimeAsync(8500);
			expect(generateSpy).toHaveBeenCalledTimes(1);
			expect(generateSpy).toHaveBeenCalledWith(unmanagedFile);

			manager.destroy();
		} finally {
			vi.useRealTimers();
		}
	});
});

describe('FrontmatterManager - 미커버 분기 보강', () => {
	const origIsMobile = Platform.isMobile;
	const origVisibilityDescriptor = Object.getOwnPropertyDescriptor(document, 'visibilityState');

	afterEach(() => {
		(Platform as { isMobile: boolean }).isMobile = origIsMobile;
		if (origVisibilityDescriptor) {
			Object.defineProperty(document, 'visibilityState', origVisibilityDescriptor);
		} else {
			delete (document as { visibilityState?: DocumentVisibilityState }).visibilityState;
		}
		projectList.set([]);
		activeProjectId.set('default');
		vi.useRealTimers();
		vi.restoreAllMocks();
		vi.mocked(createProvider).mockClear();
	});

	function createFullHarness(options?: {
		autoFrontmatter?: boolean;
		historyPath?: string;
		activeFile?: TFile | null;
		files?: Record<string, TFile>;
		markdownFiles?: TFile[];
		frontmatters?: Record<string, Record<string, unknown>>;
		taskProviderId?: string;
		taskModelId?: string;
		isVerified?: boolean;
	}) {
		const vaultHandlers = new Map<string, (...args: unknown[]) => void>();
		const workspaceHandlers = new Map<string, (...args: unknown[]) => void>();
		const files = options?.files ?? {};
		const frontmatters = options?.frontmatters ?? {};
		let currentActive: TFile | null = options?.activeFile ?? null;

		const app = {
			vault: {
				read: vi.fn().mockResolvedValue('오늘은 맛있는 사과를 먹었다. 마당에 사과나무도 있고 풋사과도 참 많다. 사과가 달콤하다.'),
				getAbstractFileByPath: vi.fn((p: string) => files[p] ?? null),
				getMarkdownFiles: vi.fn(() => options?.markdownFiles ?? Object.values(files)),
				on: vi.fn((event: string, cb: (...args: unknown[]) => void) => {
					vaultHandlers.set(event, cb);
					return { event };
				}),
				offref: vi.fn(),
			},
			workspace: {
				getActiveFile: vi.fn(() => currentActive),
				on: vi.fn((event: string, cb: (...args: unknown[]) => void) => {
					workspaceHandlers.set(event, cb);
					return { event };
				}),
				offref: vi.fn(),
			},
			metadataCache: {
				getFileCache: vi.fn((f: TFile) =>
					frontmatters[f.path] ? { frontmatter: frontmatters[f.path] } : null,
				),
			},
			fileManager: {
				processFrontMatter: vi.fn().mockImplementation(async (f: TFile, cb: (fm: Record<string, unknown>) => void) => {
					const target = frontmatters[f.path] ?? {};
					cb(target);
					frontmatters[f.path] = target;
				}),
			},
		};

		const plugin = {
			app,
			registerEvent: vi.fn(),
			settings: {
				misc: { autoFrontmatter: options?.autoFrontmatter ?? true },
				chat: { historyPath: options?.historyPath ?? 'Lumina/History' },
				connections: {
					taskProviderId: options?.taskProviderId ?? 'google',
					taskModelId: options?.taskModelId ?? 'gemini-2.5-flash',
					providers: [
						{
							id: 'google',
							type: 'google',
							isVerified: options?.isVerified ?? true,
							availableModels: ['gemini-2.5-flash'],
						},
					],
				},
			},
		} as unknown as LuminaPlugin;

		return {
			manager: new FrontmatterManager(plugin),
			plugin,
			app,
			vaultHandlers,
			workspaceHandlers,
			setActiveFile: (f: TFile | null) => {
				currentActive = f;
			},
		};
	}

	function makeFile(path: string, ext = 'md'): TFile {
		const name = path.split('/').pop() ?? path;
		const basename = name.replace(/\.[^.]+$/, '');
		return Object.assign(new TFile(), { path, name, basename, extension: ext });
	}

	it('registerIfEnabled는 autoFrontmatter 값에 따라 이벤트 등록 여부를 결정한다', () => {
		const disabled = createFullHarness({ autoFrontmatter: false });
		disabled.manager.registerIfEnabled();
		expect(disabled.app.vault.on).not.toHaveBeenCalled();

		const enabled = createFullHarness({ autoFrontmatter: true });
		enabled.manager.registerIfEnabled();
		expect(enabled.app.vault.on).toHaveBeenCalled();
		enabled.manager.destroy();
	});

	it('modify 이벤트는 비-마크다운·제외 경로·1.5초 이내 재수정을 스킵하고 연속 modify 시 디바운스를 재예약한다', async () => {
		vi.useFakeTimers();
		vi.setSystemTime(new Date('2026-01-01T00:00:00.000Z'));

		projectList.set([
			{
				id: 'default',
				name: 'Default',
				ragIncludedPaths: [],
				ragExcludedPaths: ['Private'],
				historySubfolder: '',
				defaultProviderId: '',
				defaultModelId: '',
				systemPromptId: '',
				createdAt: 0,
			},
		]);
		activeProjectId.set('default');

		const note = makeFile('Notes/test.md');
		const excluded = makeFile('Private/secret.md');
		const history = makeFile('Lumina/History/chat.md');
		const img = makeFile('Notes/pic.png', 'png');
		const h = createFullHarness({ activeFile: note, files: { [note.path]: note } });
		const logErrorSpy = vi.spyOn(debugLogger, 'logError').mockImplementation(() => {});
		const genSpy = vi
			.spyOn(h.manager as unknown as { generateFrontmatterData: (f: TFile) => Promise<void> }, 'generateFrontmatterData')
			.mockRejectedValue(new Error('boom'));

		h.manager.registerEvents();

		h.vaultHandlers.get('modify')?.(img);
		h.vaultHandlers.get('modify')?.(excluded);
		h.vaultHandlers.get('modify')?.(history);
		await vi.advanceTimersByTimeAsync(9000);
		expect(genSpy).not.toHaveBeenCalled();

		// 1.5초 이내 self-modify 스킵
		const internal = h.manager as unknown as { lastUpdateMap: Map<string, number> };
		internal.lastUpdateMap.set(note.path, Date.now());
		h.vaultHandlers.get('modify')?.(note);
		await vi.advanceTimersByTimeAsync(9000);
		expect(genSpy).not.toHaveBeenCalled();

		// 1.5초 경과 후 연속 modify -> 기존 타이머 취소 후 마지막 입력으로부터 8초 뒤 1회 실행
		await vi.advanceTimersByTimeAsync(2000);
		h.vaultHandlers.get('modify')?.(note);
		await vi.advanceTimersByTimeAsync(5000);
		h.vaultHandlers.get('modify')?.(note);
		await vi.advanceTimersByTimeAsync(5000);
		expect(genSpy).not.toHaveBeenCalled();
		await vi.advanceTimersByTimeAsync(3100);
		expect(genSpy).toHaveBeenCalledTimes(1);
		expect(logErrorSpy).toHaveBeenCalledTimes(1);

		h.manager.destroy();
	});

	it('rename/delete 이벤트가 내부 맵·대기열·캐시·타이머를 이전 및 정리한다', async () => {
		vi.useFakeTimers();
		const note = makeFile('Notes/old.md');
		const renamed = makeFile('Notes/new.md');
		const h = createFullHarness({ activeFile: note });
		const genSpy = vi
			.spyOn(h.manager as unknown as { generateFrontmatterData: (f: TFile) => Promise<void> }, 'generateFrontmatterData')
			.mockResolvedValue(undefined);

		h.manager.registerEvents();

		const internal = h.manager as unknown as {
			lastUpdateMap: Map<string, number>;
			pendingUpdates: Set<string>;
			llmGeneratedCache: Map<string, { tags: string[]; description: string }>;
			llmDebounceTimers: Map<string, number>;
		};

		internal.lastUpdateMap.set(note.path, 12345);
		internal.pendingUpdates.add(note.path);
		h.vaultHandlers.get('rename')?.(renamed, note.path);
		expect(internal.lastUpdateMap.has(note.path)).toBe(false);
		expect(internal.lastUpdateMap.get(renamed.path)).toBe(12345);
		expect(internal.pendingUpdates.has(renamed.path)).toBe(true);

		// delete 정리 확인 (타이머 취소 포함)
		internal.llmGeneratedCache.set(renamed.path, { tags: ['a'], description: 'desc' });
		const timer = window.setTimeout(() => {
			void genSpy(renamed);
		}, 8000);
		internal.llmDebounceTimers.set(renamed.path, timer);
		h.vaultHandlers.get('delete')?.(renamed);

		expect(internal.lastUpdateMap.has(renamed.path)).toBe(false);
		expect(internal.pendingUpdates.has(renamed.path)).toBe(false);
		expect(internal.llmGeneratedCache.has(renamed.path)).toBe(false);
		expect(internal.llmDebounceTimers.has(renamed.path)).toBe(false);

		await vi.advanceTimersByTimeAsync(9000);
		expect(genSpy).not.toHaveBeenCalled();

		h.manager.destroy();
	});

	it('모바일 visibilitychange hidden 시 대기열을 플러시하고 destroy 시 리스너를 제거한다', async () => {
		(Platform as { isMobile: boolean }).isMobile = true;
		let state: DocumentVisibilityState = 'visible';
		Object.defineProperty(document, 'visibilityState', {
			configurable: true,
			get: () => state,
		});

		const h = createFullHarness();
		const flushSpy = vi.spyOn(
			h.manager as unknown as { processPendingUpdates: () => Promise<void> },
			'processPendingUpdates',
		);

		h.manager.registerEvents();

		state = 'visible';
		document.dispatchEvent(new Event('visibilitychange'));
		expect(flushSpy).not.toHaveBeenCalled();

		state = 'hidden';
		document.dispatchEvent(new Event('visibilitychange'));
		expect(flushSpy).toHaveBeenCalledTimes(1);
		expect(flushSpy).toHaveBeenCalledWith({ includeActive: true });

		h.manager.destroy();
		document.dispatchEvent(new Event('visibilitychange'));
		expect(flushSpy).toHaveBeenCalledTimes(1);
	});

	it('모바일 visibilitychange hidden 시 캐시된 활성 파일은 즉시 기록하고, 캐시 미생성 활성 파일은 대기열에 보존한다', async () => {
		(Platform as { isMobile: boolean }).isMobile = true;
		let state: DocumentVisibilityState = 'visible';
		Object.defineProperty(document, 'visibilityState', {
			configurable: true,
			get: () => state,
		});

		const active = makeFile('Notes/active.md');
		const h = createFullHarness({
			activeFile: active,
			files: { [active.path]: active },
			frontmatters: { [active.path]: { title: '활성 노트' } },
		});
		h.manager.registerEvents();

		const internal = h.manager as unknown as {
			pendingUpdates: Set<string>;
			llmGeneratedCache: Map<string, { tags: string[]; description: string }>;
		};

		// 1) 아직 LLM 캐시가 없을 때 hidden 전환 -> pendingUpdates 보존
		internal.pendingUpdates.add(active.path);
		state = 'hidden';
		document.dispatchEvent(new Event('visibilitychange'));
		await new Promise((resolve) => setTimeout(resolve, 0));

		expect(h.app.fileManager.processFrontMatter).not.toHaveBeenCalled();
		expect(internal.pendingUpdates.has(active.path)).toBe(true);

		// 2) 캐시가 채워진 뒤 hidden 전환 -> activeFilePath와 같아도 즉시 processFrontMatter 실행
		internal.llmGeneratedCache.set(active.path, { tags: ['모바일'], description: '백그라운드 저장' });
		document.dispatchEvent(new Event('visibilitychange'));
		await new Promise((resolve) => setTimeout(resolve, 0));

		expect(h.app.fileManager.processFrontMatter).toHaveBeenCalledTimes(1);
		expect(internal.pendingUpdates.has(active.path)).toBe(false);

		h.manager.destroy();
	});

	it('모바일 hidden 상태에서 generateFrontmatterData 완료 시 activeFilePath가 같아도 즉시 반영하고 대기열을 비운다', async () => {
		(Platform as { isMobile: boolean }).isMobile = true;
		Object.defineProperty(document, 'visibilityState', {
			configurable: true,
			get: () => 'hidden',
		});

		const active = makeFile('Notes/active-bg.md');
		const writtenFm: Record<string, unknown> = { title: '배경' };
		const h = createFullHarness({
			activeFile: active,
			files: { [active.path]: active },
			frontmatters: { [active.path]: writtenFm },
		});
		h.manager.registerEvents();

		const internal = h.manager as unknown as {
			pendingUpdates: Set<string>;
			generateFrontmatterData: (f: TFile) => Promise<void>;
		};
		internal.pendingUpdates.add(active.path);

		vi.mocked(createProvider).mockReturnValueOnce({
			chat: vi.fn().mockResolvedValue({
				content: '{"tags":["모바일"],"description":"백그라운드 완료 요약"}',
			}),
		} as unknown as ReturnType<typeof createProvider>);

		await internal.generateFrontmatterData(active);

		expect(h.app.fileManager.processFrontMatter).toHaveBeenCalledTimes(1);
		expect(writtenFm.tags).toEqual(['모바일']);
		expect(writtenFm.description).toBe('백그라운드 완료 요약');
		expect(internal.pendingUpdates.has(active.path)).toBe(false);

		h.manager.destroy();
	});

	it('processPendingUpdates는 현재 활성 파일은 유지하고 이전 대기 파일 처리 및 유효하지 않은 경로를 제거한다', async () => {
		const active = makeFile('Notes/active.md');
		const pending = makeFile('Notes/pending.md');
		const nextActive = makeFile('Notes/next.md');
		const nonMd = makeFile('Notes/image.png', 'png');
		const h = createFullHarness({
			activeFile: active,
			files: { [active.path]: active, [pending.path]: pending, [nonMd.path]: nonMd },
		});
		const autoSpy = vi
			.spyOn(h.manager as unknown as { autoGenerate: (f: TFile, isUpdate: boolean) => Promise<void> }, 'autoGenerate')
			.mockResolvedValue(undefined);

		h.manager.registerEvents();
		const internal = h.manager as unknown as { pendingUpdates: Set<string> };
		internal.pendingUpdates.add(active.path);
		internal.pendingUpdates.add(pending.path);
		internal.pendingUpdates.add('Notes/deleted.md');
		internal.pendingUpdates.add(nonMd.path);

		// active 유지 상태에서 file-open(active) 호출 시 active는 대기열에 남고 나머지 처리/정리
		h.workspaceHandlers.get('file-open')?.(active);
		await new Promise((resolve) => setTimeout(resolve, 0));

		expect(autoSpy).toHaveBeenCalledTimes(1);
		expect(autoSpy).toHaveBeenCalledWith(pending, true);
		expect(internal.pendingUpdates.has(active.path)).toBe(true);
		expect(internal.pendingUpdates.has(pending.path)).toBe(false);
		expect(internal.pendingUpdates.has('Notes/deleted.md')).toBe(false);
		expect(internal.pendingUpdates.has(nonMd.path)).toBe(false);

		// 탭 전환 시 이전 active 처리
		h.workspaceHandlers.get('file-open')?.(nextActive);
		await new Promise((resolve) => setTimeout(resolve, 0));
		expect(autoSpy).toHaveBeenCalledWith(active, true);

		h.manager.destroy();
	});

	it('autoGenerate는 태그 병합(배열/문자열), 무변경 스킵, 재진입 락 및 예외 후 락 해제를 처리한다', async () => {
		const noteArr = makeFile('Notes/arr.md');
		const noteStr = makeFile('Notes/str.md');
		const noteSame = makeFile('Notes/same.md');
		const h = createFullHarness({
			frontmatters: {
				[noteArr.path]: { tags: ['기존'], description: 'old' },
				[noteStr.path]: { tags: '하나, 둘 , ' },
				[noteSame.path]: { tags: ['사과'], description: '동일 요약' },
			},
		});
		const internal = h.manager as unknown as {
			autoGenerate: (f: TFile, isUpdate: boolean) => Promise<void>;
			llmGeneratedCache: Map<string, { tags: string[]; description: string }>;
			generatingFiles: Set<string>;
			lastUpdateMap: Map<string, number>;
		};

		// 캐시 없음 -> 조기 종료
		await internal.autoGenerate(noteArr, true);
		expect(h.app.fileManager.processFrontMatter).not.toHaveBeenCalled();

		// 재진입 락 중 -> 조기 종료
		internal.generatingFiles.add(noteArr.path);
		internal.llmGeneratedCache.set(noteArr.path, { tags: ['새태그'], description: 'new' });
		await internal.autoGenerate(noteArr, true);
		expect(h.app.fileManager.processFrontMatter).not.toHaveBeenCalled();
		internal.generatingFiles.delete(noteArr.path);

		// 배열 태그 병합
		await internal.autoGenerate(noteArr, true);
		expect(h.app.fileManager.processFrontMatter).toHaveBeenCalledTimes(1);

		// 쉼표 문자열 태그 병합
		internal.llmGeneratedCache.set(noteStr.path, { tags: ['둘', '셋'], description: 'str desc' });
		await internal.autoGenerate(noteStr, true);
		expect(h.app.fileManager.processFrontMatter).toHaveBeenCalledTimes(2);

		// 무변경(deepEqual) -> processFrontMatter 호출 스킵, lastUpdateMap만 갱신
		internal.llmGeneratedCache.set(noteSame.path, { tags: ['사과'], description: '동일 요약' });
		await internal.autoGenerate(noteSame, true);
		expect(h.app.fileManager.processFrontMatter).toHaveBeenCalledTimes(2);
		expect(internal.lastUpdateMap.has(noteSame.path)).toBe(true);

		// 예외 발생 시 에러 로깅 후 finally에서 락 해제
		const logSpy = vi.spyOn(debugLogger, 'logError').mockImplementation(() => {});
		h.app.fileManager.processFrontMatter.mockRejectedValueOnce(new Error('write failed'));
		internal.llmGeneratedCache.set(noteArr.path, { tags: ['추가'], description: 'err' });
		await internal.autoGenerate(noteArr, true);
		expect(logSpy).toHaveBeenCalledTimes(1);
		expect(internal.generatingFiles.has(noteArr.path)).toBe(false);

		// autoFrontmatter 비활성 시 조기 종료
		h.plugin.settings.misc.autoFrontmatter = false;
		internal.llmGeneratedCache.set(noteArr.path, { tags: ['스킵'], description: 'skip' });
		await internal.autoGenerate(noteArr, true);
		expect(h.app.fileManager.processFrontMatter).toHaveBeenCalledTimes(3);
	});

	it('generateFrontmatterData는 설정/인증/길이 미달 시 조기 종료하고 활성 파일은 캐시만 저장하며 오류를 처리한다', async () => {
		const note = makeFile('Notes/short.md');
		const gen = (m: FrontmatterManager) =>
			(m as unknown as { generateFrontmatterData: (f: TFile) => Promise<void> }).generateFrontmatterData(note);

		// taskModel 미설정
		const noModel = createFullHarness({ taskModelId: '' });
		await gen(noModel.manager);
		expect(createProvider).not.toHaveBeenCalled();

		// 미인증 프로바이더
		const unverified = createFullHarness({ isVerified: false });
		await gen(unverified.manager);
		expect(createProvider).not.toHaveBeenCalled();

		// 본문 50자 미만
		const tooShort = createFullHarness();
		tooShort.app.vault.read.mockResolvedValue('---\ntitle: a\n---\n짧은 글');
		await gen(tooShort.manager);
		expect(createProvider).not.toHaveBeenCalled();

		// JSON 미포함 응답
		const noJson = createFullHarness();
		vi.mocked(createProvider).mockReturnValueOnce({
			chat: vi.fn().mockResolvedValue({ content: 'not json at all' }),
		} as unknown as ReturnType<typeof createProvider>);
		await gen(noJson.manager);
		expect(noJson.app.fileManager.processFrontMatter).not.toHaveBeenCalled();

		// 활성 파일인 동안 생성 완료 시 즉시 반영하지 않고 캐시만 저장
		const activeStay = createFullHarness({ activeFile: note });
		activeStay.manager.registerEvents();
		vi.mocked(createProvider).mockReturnValueOnce({
			chat: vi.fn().mockResolvedValue({
				content: '{"tags":["메모"],"description":"활성 파일 요약입니다."}',
			}),
		} as unknown as ReturnType<typeof createProvider>);
		await gen(activeStay.manager);
		expect(activeStay.app.fileManager.processFrontMatter).not.toHaveBeenCalled();
		const cache = (activeStay.manager as unknown as { llmGeneratedCache: Map<string, unknown> }).llmGeneratedCache;
		expect(cache.has(note.path)).toBe(true);
		activeStay.manager.destroy();

		// provider.chat 오류 처리
		const logSpy = vi.spyOn(debugLogger, 'logError').mockImplementation(() => {});
		const chatErr = createFullHarness();
		vi.mocked(createProvider).mockReturnValueOnce({
			chat: vi.fn().mockRejectedValue(new Error('llm timeout')),
		} as unknown as ReturnType<typeof createProvider>);
		await gen(chatErr.manager);
		expect(logSpy).toHaveBeenCalledTimes(1);
	});

	it('countLuminaStampedFiles, openStripMetadataModal, stripLuminaMetadata가 정상 동작한다', async () => {
		const files = Array.from({ length: 12 }, (_, i) => makeFile(`Notes/n${i}.md`));
		const frontmatters: Record<string, Record<string, unknown>> = {};
		files.forEach((f, i) => {
			if (i === 0) frontmatters[f.path] = { luminaCreated: '2026-01-01', title: 'keep' };
			else if (i === 1) frontmatters[f.path] = { luminaModified: '2026-01-02' };
			else if (i === 2) frontmatters[f.path] = { luminaVersion: '1.0' };
			else if (i === 3) frontmatters[f.path] = { luminaVersion: '1.0' }; // 오류 발생 파일
			else frontmatters[f.path] = { title: 'clean' };
		});
		const h = createFullHarness({ markdownFiles: files, frontmatters });

		expect(h.manager.countLuminaStampedFiles()).toBe(4);

		// 모달 열기 확인
		const openSpy = vi.spyOn(StripFrontmatterModal.prototype, 'open').mockImplementation(() => {});
		h.manager.openStripMetadataModal(4, vi.fn());
		expect(openSpy).toHaveBeenCalledTimes(1);

		// 개별 오류 파일 무시 + 진행률 콜백(10개 단위 및 최종 12) + 키 제거 확인
		h.app.fileManager.processFrontMatter.mockImplementation(async (f: TFile, cb: (fm: Record<string, unknown>) => void) => {
			if (f.path === 'Notes/n3.md') throw new Error('parse error');
			cb(frontmatters[f.path]);
		});
		const progress: Array<[number, number]> = [];
		const stripped = await h.manager.stripLuminaMetadata((done, total) => progress.push([done, total]));

		expect(stripped).toBe(3);
		expect(frontmatters['Notes/n0.md']).toEqual({ title: 'keep' });
		expect(frontmatters['Notes/n1.md']).toEqual({});
		expect(frontmatters['Notes/n2.md']).toEqual({});
		expect(progress).toEqual([
			[10, 12],
			[12, 12],
		]);

		// isCancelled() true 시 즉시 중단
		h.app.fileManager.processFrontMatter.mockClear();
		const cancelledCount = await h.manager.stripLuminaMetadata(undefined, () => true);
		expect(cancelledCount).toBe(0);
		expect(h.app.fileManager.processFrontMatter).not.toHaveBeenCalled();
	});

	it('autoFrontmatterStrictTags 활성 시 볼트에 없는 환각 태그를 걸러내고 대표 표기로 기록한다', async () => {
		const sampleFile = Object.assign(new TFile(), { path: 'Notes/Sample.md', extension: 'md' });
		const writtenFm: Record<string, unknown> = { title: '사과' };
		const vaultApp = {
			vault: {
				read: vi.fn().mockResolvedValue('오늘은 맛있는 사과를 먹었다. 마당에 사과나무도 있고 풋사과도 참 많다. 사과가 달콤하다.'),
				getMarkdownFiles: vi.fn().mockReturnValue([sampleFile]),
			},
			metadataCache: {
				getFileCache: vi.fn().mockReturnValue({ frontmatter: { title: '사과', tags: ['과일'] } }),
			},
			fileManager: {
				processFrontMatter: vi.fn().mockImplementation(async (_f: TFile, cb: (fm: Record<string, unknown>) => void) => {
					cb(writtenFm);
				}),
			},
		};
		const plugin = {
			app: vaultApp,
			settings: {
				misc: { autoFrontmatter: true, autoFrontmatterStrictTags: true },
				connections: {
					taskProviderId: 'google',
					taskModelId: 'gemini-2.5-flash',
					providers: [{ id: 'google', type: 'google', isVerified: true, availableModels: ['gemini-2.5-flash'] }],
				},
			},
		} as unknown as LuminaPlugin;
		const chatSpy = vi.fn().mockResolvedValue({
			content: '{"tags": ["과일", "환각신규태그"], "description": "사과 노트 요약"}',
		});
		vi.mocked(createProvider).mockReturnValue({
			chat: chatSpy,
		} as unknown as ReturnType<typeof createProvider>);

		const manager = new FrontmatterManager(plugin);
		await (manager as unknown as { generateFrontmatterData: (f: TFile) => Promise<void> }).generateFrontmatterData(sampleFile);
		const sentPrompt = String(chatSpy.mock.calls[0]?.[0]?.[0]?.content ?? '');
		expect(sentPrompt).toContain('<allowed_vault_tags>과일</allowed_vault_tags>');

		await (manager as unknown as { autoGenerate: (f: TFile, u: boolean) => Promise<void> }).autoGenerate(sampleFile, true);
		expect(writtenFm.tags).toEqual(['과일']);
		expect(writtenFm.description).toBe('사과 노트 요약');
	});
});
