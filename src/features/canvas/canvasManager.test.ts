import { describe, it, expect, vi, beforeEach } from 'vitest';
import { TFile, TFolder, type EventRef } from 'obsidian';
import { CanvasManager } from './canvasManager';
import {
	generateCanvasForFile,
	generateCanvasForFolder,
	generateCanvasForRagGraph,
} from './canvasGenerator';
import type LuminaPlugin from '../../main';
import type { GraphData } from '../../shared/types/graph.types';

vi.mock('./canvasGenerator', () => ({
	generateCanvasForFile: vi.fn().mockResolvedValue(undefined),
	generateCanvasForFolder: vi.fn().mockResolvedValue(undefined),
	generateCanvasForRagGraph: vi.fn().mockResolvedValue(undefined),
}));

interface MockMenuItem {
	setTitle: ReturnType<typeof vi.fn>;
	setIcon: ReturnType<typeof vi.fn>;
	setSection: ReturnType<typeof vi.fn>;
	onClick: ReturnType<typeof vi.fn>;
	triggerClick: () => Promise<void>;
}

/** 모의 컨텍스트 메뉴 객체 생성 */
function createMockMenu(): {
	items: MockMenuItem[];
	menu: { addItem: (cb: (item: MockMenuItem) => void) => void };
} {
	const items: MockMenuItem[] = [];
	const menu = {
		addItem: (cb: (item: MockMenuItem) => void) => {
			let clickHandler: (() => Promise<void>) | undefined;
			const item: MockMenuItem = {
				setTitle: vi.fn().mockImplementation(() => item),
				setIcon: vi.fn().mockImplementation(() => item),
				setSection: vi.fn().mockImplementation(() => item),
				onClick: vi.fn().mockImplementation((fn: () => Promise<void>) => {
					clickHandler = fn;
					return item;
				}),
				triggerClick: async () => {
					if (clickHandler) await clickHandler();
				},
			};
			cb(item);
			items.push(item);
		},
	};
	return { items, menu };
}

describe('CanvasManager', () => {
	let fileMenuHandler: ((menu: unknown, abstractFile: unknown) => void) | null = null;
	const eventRef = { id: 'canvas-file-menu-ref' } as unknown as EventRef;
	let mockOn: ReturnType<typeof vi.fn>;
	let mockOffref: ReturnType<typeof vi.fn>;
	let mockRegisterEvent: ReturnType<typeof vi.fn>;
	let mockPlugin: LuminaPlugin;

	beforeEach(() => {
		vi.clearAllMocks();
		fileMenuHandler = null;
		mockOn = vi.fn((eventName: string, cb: (menu: unknown, abstractFile: unknown) => void) => {
			if (eventName === 'file-menu') {
				fileMenuHandler = cb;
			}
			return eventRef;
		});
		mockOffref = vi.fn();
		mockRegisterEvent = vi.fn();

		mockPlugin = {
			app: {
				workspace: {
					on: mockOn,
					offref: mockOffref,
				},
			},
			settings: {
				misc: { contextMenuEnabled: true },
				canvas: {
					depth: 2,
					layout: 'tree',
					bidirectional: false,
					includeAttachments: true,
					maxNodes: 30,
					folderDepth: 2,
					outputPath: 'Lumina/Canvas',
					showFolderGroups: true,
				},
			},
			registerEvent: mockRegisterEvent,
		} as unknown as LuminaPlugin;
	});

	it('getCanvasOptions는 설정의 canvas 옵션을 변환해 반환한다', () => {
		const manager = new CanvasManager(mockPlugin);
		expect(manager.getCanvasOptions()).toEqual({
			depth: 2,
			layout: 'tree',
			bidirectional: false,
			includeAttachments: true,
			maxNodes: 30,
			folderDepth: 2,
		});
	});

	it('generateForFile, generateForFolder, exportRagGraph는 설정 값을 전달해 generator를 호출한다', async () => {
		const manager = new CanvasManager(mockPlugin);
		const file = Object.assign(new TFile(), { path: 'a.md', extension: 'md' });
		const folder = Object.assign(new TFolder(), { path: 'Sub', name: 'Sub', children: [] });
		const graphData: GraphData = { nodes: [], links: [] };

		await manager.generateForFile(file);
		expect(generateCanvasForFile).toHaveBeenCalledWith(
			mockPlugin.app,
			file,
			manager.getCanvasOptions(),
			'Lumina/Canvas',
			true,
		);

		await manager.generateForFolder(folder);
		expect(generateCanvasForFolder).toHaveBeenCalledWith(
			mockPlugin.app,
			folder,
			manager.getCanvasOptions(),
			'Lumina/Canvas',
			true,
		);

		await manager.exportRagGraph(graphData, { showSimilarityLabel: true });
		expect(generateCanvasForRagGraph).toHaveBeenCalledWith(
			mockPlugin.app,
			graphData,
			{ showSimilarityLabel: true, showGroups: true },
			'Lumina/Canvas',
		);
	});

	it('registerEvents는 file-menu에서 마크다운 파일과 폴더에 메뉴를 추가하고 비마크다운 파일은 무시한다', async () => {
		const manager = new CanvasManager(mockPlugin);
		manager.registerEvents();
		expect(mockRegisterEvent).toHaveBeenCalledWith(eventRef);
		expect(fileMenuHandler).not.toBeNull();

		const mdFile = Object.assign(new TFile(), { path: 'a.md', extension: 'md' });
		const pngFile = Object.assign(new TFile(), { path: 'a.png', extension: 'png' });
		const folder = Object.assign(new TFolder(), { path: 'Folder', name: 'Folder', children: [] });

		const m1 = createMockMenu();
		fileMenuHandler?.(m1.menu, mdFile);
		expect(m1.items).toHaveLength(1);
		await m1.items[0].triggerClick();
		expect(generateCanvasForFile).toHaveBeenCalledTimes(1);

		const m2 = createMockMenu();
		fileMenuHandler?.(m2.menu, folder);
		expect(m2.items).toHaveLength(1);
		await m2.items[0].triggerClick();
		expect(generateCanvasForFolder).toHaveBeenCalledTimes(1);

		const m3 = createMockMenu();
		fileMenuHandler?.(m3.menu, pngFile);
		expect(m3.items).toHaveLength(0);

		mockPlugin.settings.misc.contextMenuEnabled = false;
		const m4 = createMockMenu();
		fileMenuHandler?.(m4.menu, mdFile);
		expect(m4.items).toHaveLength(0);
	});

	it('destroy는 등록한 file-menu 이벤트 참조를 해제한다', () => {
		const manager = new CanvasManager(mockPlugin);
		manager.registerEvents();
		manager.destroy();
		expect(mockOffref).toHaveBeenCalledWith(eventRef);

		// 중복 호출 시 이미 비워진 참조를 다시 해제하지 않음
		manager.destroy();
		expect(mockOffref).toHaveBeenCalledTimes(1);
	});
});
