import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderRagTab } from './RagTab';
import { DEFAULT_SETTINGS } from '../defaultSettings';
import { createDefaultProject } from '../../../shared/types/project.types';
import type { LuminaSettingTab } from '../settingTab';

const { mockConfirmHandlers, mockCacheDelete, mockSwitchProjectIndex } = vi.hoisted(() => ({
	mockConfirmHandlers: [] as Array<() => void>,
	mockCacheDelete: vi.fn(),
	mockSwitchProjectIndex: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('../../../shared/utils/modal', () => ({
	ConfirmModal: class MockConfirmModal {
		constructor(_app: unknown, _title: string, _desc: string, onConfirm: () => void) {
			mockConfirmHandlers.push(onConfirm);
		}
		open() {}
	},
}));

vi.mock('../../../features/rag/projectIndexCache', () => ({
	projectIndexCache: {
		delete: mockCacheDelete,
	},
}));

vi.mock('../../../features/rag/ragInitializer', () => ({
	switchProjectIndex: mockSwitchProjectIndex,
}));

describe('RagTab project history path display', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		mockConfirmHandlers.length = 0;
	});

	function createMockTab(historyPath: string, activeProjectId = 'default') {
		const settings = JSON.parse(JSON.stringify(DEFAULT_SETTINGS));
		settings.chat.historyPath = historyPath;
		settings.connections.ragEnabled = true;
		const defaultProj = createDefaultProject();
		const workProj = { ...createDefaultProject(), id: 'work', name: 'Work', historySubfolder: 'Work' };
		settings.projects = { list: [defaultProj, workProj], activeProjectId };

		return {
			plugin: {
				settings,
				app: { vault: { configDir: '.obsidian' } },
				indexer: { indexedFileCount: 5, destroy: vi.fn() },
				watchManager: { clearWatchEvents: vi.fn(), registerWatchEvents: vi.fn() },
				refreshSettingTab: vi.fn(),
			},
			app: { vault: { configDir: '.obsidian' } },
			infoBox: vi.fn(),
			sectionHeading: vi.fn(),
			saveAndSync: vi.fn().mockResolvedValue(undefined),
			refreshDisplay: vi.fn(),
		} as unknown as LuminaSettingTab;
	}

	it('전역 historyPath가 공백이거나 비어 있을 때 Chat History가 아닌 chatHistory 기준으로 표시한다', () => {
		const el = document.createElement('div');
		renderRagTab(createMockTab('   '), el);

		const descs = Array.from(el.querySelectorAll('.lumina-feature-card .setting-item-description'))
			.map(node => node.textContent ?? '');
		expect(descs[1]).toContain('chatHistory/Work');
		expect(descs[1]).not.toContain('Chat History');
	});

	it('전역 historyPath 앞뒤 슬래시가 있어도 이중 슬래시 없이 정규화해 표시한다', () => {
		const el = document.createElement('div');
		renderRagTab(createMockTab('/MyChats/'), el);

		const descs = Array.from(el.querySelectorAll('.lumina-feature-card .setting-item-description'))
			.map(node => node.textContent ?? '');
		expect(descs[1]).toContain('MyChats/Work');
		expect(descs[1]).not.toContain('//');
		expect(descs[1]).not.toContain(': /MyChats');
	});

	it('활성 프로젝트 삭제 시 indexer를 비우고 default 프로젝트 인덱스로 전환한다', async () => {
		const tab = createMockTab('chatHistory', 'work');
		const el = document.createElement('div');
		renderRagTab(tab, el);

		const cards = el.querySelectorAll('.lumina-feature-card');
		const workButtons = cards[1]?.querySelectorAll('button');
		// 활성 프로젝트에는 설정 버튼(0), 삭제 버튼(1)
		const deleteBtn = workButtons?.[workButtons.length - 1];
		deleteBtn?.click();

		expect(mockConfirmHandlers).toHaveLength(1);
		mockConfirmHandlers[0]();
		await new Promise(resolve => setTimeout(resolve, 20));

		expect(tab.plugin.watchManager.clearWatchEvents).toHaveBeenCalledTimes(1);
		expect(tab.plugin.indexer).toBeNull();
		expect(mockCacheDelete).toHaveBeenCalledWith('work');
		expect(mockSwitchProjectIndex).toHaveBeenCalledWith(tab.plugin, 'default');
	});

	it('비활성 프로젝트 삭제 시 현재 indexer와 switchProjectIndex는 건드리지 않는다', async () => {
		const tab = createMockTab('chatHistory', 'default');
		const initialIndexer = tab.plugin.indexer;
		const el = document.createElement('div');
		renderRagTab(tab, el);

		const cards = el.querySelectorAll('.lumina-feature-card');
		const workButtons = cards[1]?.querySelectorAll('button');
		const deleteBtn = workButtons?.[workButtons.length - 1];
		deleteBtn?.click();

		expect(mockConfirmHandlers).toHaveLength(1);
		mockConfirmHandlers[0]();
		await new Promise(resolve => setTimeout(resolve, 20));

		expect(tab.plugin.indexer).toBe(initialIndexer);
		expect(tab.plugin.watchManager.clearWatchEvents).not.toHaveBeenCalled();
		expect(mockCacheDelete).toHaveBeenCalledWith('work');
		expect(mockSwitchProjectIndex).not.toHaveBeenCalled();
	});

	it('ready 상태에서 부분 실패/청킹 불일치/manual 경로 변경 배너와 버튼을 렌더링한다', async () => {
		const { setIndexingStatus, resetIndexing } = await import('../../store/ragStore');
		resetIndexing();

		const updateIndex = vi.fn().mockResolvedValue(undefined);
		const resetIndex = vi.fn().mockResolvedValue(undefined);
		const indexVault = vi.fn().mockResolvedValue(undefined);
		const tab = createMockTab('chatHistory', 'default');
		tab.plugin.settings.rag.syncMode = 'manual';
		tab.plugin.indexer = {
			indexedFileCount: 5,
			failedFilesCount: 0,
			destroy: vi.fn(),
			updateIndex,
			resetIndex,
			indexVault,
			isChunkConfigOutdated: () => true,
		} as unknown as LuminaSettingTab['plugin']['indexer'];

		const el = document.createElement('div');
		renderRagTab(tab, el);
		setIndexingStatus('ready', {
			totalFiles: 5,
			processedFiles: 5,
			failedFilesCount: 2,
			needsReindexReason: 'paths-changed',
		});

		const banners = el.querySelectorAll('.lumina-rag-notice-banner');
		expect(banners.length).toBe(3);

		const buttons = Array.from(el.querySelectorAll('.lumina-rag-notice-banner button')) as HTMLButtonElement[];
		expect(buttons).toHaveLength(3);

		// 부분 실패 재시도 -> updateIndex()
		buttons[0].click();
		await new Promise(resolve => setTimeout(resolve, 10));
		expect(updateIndex).toHaveBeenCalledTimes(1);

		// 청킹 설정 변경 -> resetIndex() + indexVault()
		buttons[1].click();
		await new Promise(resolve => setTimeout(resolve, 10));
		expect(resetIndex).toHaveBeenCalledTimes(1);
		expect(indexVault).toHaveBeenCalledTimes(1);

		// manual 모드 경로 변경 -> updateIndex()
		buttons[2].click();
		await new Promise(resolve => setTimeout(resolve, 10));
		expect(updateIndex).toHaveBeenCalledTimes(2);

		resetIndexing();
	});
});
