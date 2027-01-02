import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { get } from 'svelte/store';
import { TFile, type WorkspaceLeaf } from 'obsidian';
import { EventManager } from './eventManager';
import { DEFAULT_SETTINGS } from '../settings/defaultSettings';
import { discoveryState, resetDiscoveryState, updateDiscoveryState } from '../store/discoveryStore';
import type LuminaPlugin from '../../main';

function resetFullDiscoveryState(): void {
	resetDiscoveryState();
	updateDiscoveryState({ activeFile: null });
}

function createEventTestHarness(options?: {
	activeFile?: TFile | null;
	mostRecentLeaf?: unknown;
	markdownLeaves?: unknown[];
	getAbstractFileByPath?: (path: string) => unknown;
}) {
	const handlers = new Map<string, (...args: unknown[]) => void>();
	const vaultHandlers = new Map<string, (...args: unknown[]) => void>();
	const settings = JSON.parse(JSON.stringify(DEFAULT_SETTINGS)) as LuminaPlugin['settings'];

	const plugin = {
		settings,
		registerEvent: vi.fn(),
		app: {
			workspace: {
				on: vi.fn((eventName: string, cb: (...args: unknown[]) => void) => {
					handlers.set(eventName, cb);
					return {};
				}),
				getActiveFile: vi.fn(() => options?.activeFile ?? null),
				getMostRecentLeaf: vi.fn(() => options?.mostRecentLeaf ?? null),
				getLeavesOfType: vi.fn((type: string) =>
					type === 'markdown' ? (options?.markdownLeaves ?? []) : [],
				),
			},
			vault: {
				on: vi.fn((eventName: string, cb: (...args: unknown[]) => void) => {
					vaultHandlers.set(eventName, cb);
					return {};
				}),
				getAbstractFileByPath: vi.fn((p: string) => options?.getAbstractFileByPath?.(p) ?? null),
			},
		},
	} as unknown as LuminaPlugin;

	const eventManager = new EventManager(plugin);
	return { plugin, eventManager, handlers, vaultHandlers };
}

describe('EventManager 스마트 탐색 활성 문서 동기화', () => {
	const noteA = { path: 'Notes/A.md', extension: 'md' } as unknown as TFile;
	const noteB = { path: 'Notes/B.md', extension: 'md' } as unknown as TFile;
	const pdfFile = { path: 'Docs/paper.pdf', extension: 'pdf' } as unknown as TFile;

	beforeEach(() => {
		resetFullDiscoveryState();
	});

	afterEach(() => {
		resetFullDiscoveryState();
		vi.restoreAllMocks();
	});

	it('registerEvents() 호출 시 이미 열려 있는 마크다운 노트를 초기 1회 동기화한다', () => {
		const { eventManager } = createEventTestHarness({ activeFile: noteA });

		eventManager.registerEvents();

		expect(get(discoveryState).activeFile).toBe(noteA);
	});

	it('registerEvents() 호출 시 지연 복원된 마크다운 탭도 vault 조회로 초기 동기화한다', () => {
		const deferredLeaf = {
			view: {},
			getViewState: () => ({ type: 'markdown', state: { file: 'Notes/A.md' } }),
		};
		const { eventManager } = createEventTestHarness({
			activeFile: null,
			mostRecentLeaf: deferredLeaf,
			markdownLeaves: [deferredLeaf],
			getAbstractFileByPath: (p) => (p === 'Notes/A.md' ? noteA : null),
		});

		eventManager.registerEvents();

		expect(get(discoveryState).activeFile).toBe(noteA);
	});

	it('초기 조회 결과가 null이면 기존 discoveryState.activeFile을 덮어쓰지 않는다', () => {
		updateDiscoveryState({ activeFile: noteA });
		const { eventManager } = createEventTestHarness({ activeFile: null });

		eventManager.registerEvents();

		expect(get(discoveryState).activeFile).toBe(noteA);
	});

	it('active-leaf-change에서 마크다운 리프 전환 시 갱신하고 사이드바/비마크다운 클릭 시 기존 값을 유지한다', () => {
		const { eventManager, handlers } = createEventTestHarness({ activeFile: noteA });
		eventManager.registerEvents();

		const activeLeafCb = handlers.get('active-leaf-change');
		expect(activeLeafCb).toBeDefined();

		// 사이드바 리프 클릭 -> 기존 activeFile 유지
		activeLeafCb?.({
			view: { getViewType: () => 'lumina-chat-view' },
		} as unknown as WorkspaceLeaf);
		expect(get(discoveryState).activeFile).toBe(noteA);

		// 로컬 그래프 리프(내부에 .md 파일 참조 포함) 클릭 -> 기존 activeFile 유지
		activeLeafCb?.({
			view: { getViewType: () => 'localgraph', file: noteB },
		} as unknown as WorkspaceLeaf);
		expect(get(discoveryState).activeFile).toBe(noteA);

		// 동일 경로 마크다운 리프 재포커스 -> 불필요한 갱신 생략
		const emittedStates: Array<string | null> = [];
		const unsub = discoveryState.subscribe((s) => emittedStates.push(s.activeFile?.path ?? null));
		emittedStates.length = 0;

		activeLeafCb?.({
			view: { getViewType: () => 'markdown', file: noteA },
		} as unknown as WorkspaceLeaf);
		expect(emittedStates).toHaveLength(0);

		// 다른 마크다운 리프 전환 -> 갱신
		activeLeafCb?.({
			view: { getViewType: () => 'markdown', file: noteB },
		} as unknown as WorkspaceLeaf);
		expect(get(discoveryState).activeFile).toBe(noteB);
		expect(emittedStates).toEqual(['Notes/B.md']);
		unsub();
	});

	it('file-open에서 비마크다운 파일이나 null이 들어오면 activeFile을 null로 초기화한다', () => {
		const { eventManager, handlers } = createEventTestHarness({ activeFile: noteA });
		eventManager.registerEvents();

		const fileOpenCb = handlers.get('file-open');
		expect(fileOpenCb).toBeDefined();

		fileOpenCb?.(pdfFile);
		expect(get(discoveryState).activeFile).toBeNull();

		fileOpenCb?.(noteB);
		expect(get(discoveryState).activeFile).toBe(noteB);

		fileOpenCb?.(null);
		expect(get(discoveryState).activeFile).toBeNull();
	});

	it('활성 마크다운 파일 이름이 변경되면 discoveryState.activeFile을 갱신한다', () => {
		const { eventManager, vaultHandlers } = createEventTestHarness({ activeFile: noteA });
		eventManager.registerEvents();

		const renameCb = vaultHandlers.get('rename');
		expect(renameCb).toBeDefined();

		const renamedA = Object.assign(new TFile(), { path: 'Notes/AI MOC.md', extension: 'md' });
		const otherNote = Object.assign(new TFile(), { path: 'Notes/Other.md', extension: 'md' });

		// 비활성 파일 rename은 무시
		renameCb?.(otherNote, 'Notes/OldOther.md');
		expect(get(discoveryState).activeFile?.path).toBe('Notes/A.md');

		// 활성 파일 rename 시 즉시 갱신
		renameCb?.(renamedA, 'Notes/A.md');
		expect(get(discoveryState).activeFile).toBe(renamedA);
	});
});
