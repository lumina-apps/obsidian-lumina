import { describe, it, expect, vi, beforeEach } from 'vitest';
import { DEFAULT_SETTINGS } from '../../defaultSettings';
import type { LuminaSettingTab } from '../../settingTab';

const {
	mockInitEmbeddingWorker,
	mockShutdownRagRuntime,
	mockToggleCallbacks,
	mockToggleDisabled,
	mockToggleValues,
	mockPlatform,
	mockRenderAdvancedDetails,
} = vi.hoisted(() => ({
	mockInitEmbeddingWorker: vi.fn().mockResolvedValue(undefined),
	mockShutdownRagRuntime: vi.fn(),
	mockToggleCallbacks: [] as Array<(val: boolean) => Promise<void>>,
	mockToggleDisabled: [] as boolean[],
	mockToggleValues: [] as boolean[],
	mockPlatform: { isMobile: false, isDesktop: true },
	mockRenderAdvancedDetails: vi.fn(),
}));

vi.mock('obsidian', async (importOriginal) => {
	const actual = await importOriginal<typeof import('obsidian')>();
	return {
		...actual,
		Notice: class MockNotice {},
		Platform: mockPlatform,
		FuzzySuggestModal: class MockFuzzySuggestModal {},
		Setting: class MockSetting {
			settingEl = document.createElement('div');
			constructor(el: HTMLElement) {
				el.appendChild(this.settingEl);
			}
			setName() { return this; }
			setDesc() { return this; }
			addToggle(cb: (t: { setValue: (v: boolean) => unknown; onChange: (fn: (v: boolean) => Promise<void>) => unknown; setDisabled: (d: boolean) => unknown }) => void) {
				const toggle = {
					setValue(v: boolean) {
						mockToggleValues.push(v);
						return toggle;
					},
					onChange(fn: (v: boolean) => Promise<void>) {
						mockToggleCallbacks.push(fn);
						return toggle;
					},
					setDisabled(d: boolean) {
						mockToggleDisabled.push(d);
						return toggle;
					},
				};
				cb(toggle);
				return this;
			}
		},
	};
});

vi.mock('../../../../features/rag/ragInitializer', () => ({
	initEmbeddingWorker: mockInitEmbeddingWorker,
	shutdownRagRuntime: mockShutdownRagRuntime,
}));

vi.mock('../accordionHelper', () => ({
	renderAdvancedDetails: mockRenderAdvancedDetails,
}));

import { renderRagEngineSection } from './RagEngineSection';

describe('RagEngineSection', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		mockToggleCallbacks.length = 0;
		mockToggleDisabled.length = 0;
		mockToggleValues.length = 0;
		mockPlatform.isMobile = false;
		mockPlatform.isDesktop = true;
	});

	it('RAG 토글 비활성화 시 shutdownRagRuntime을 호출해 캐시/감시기/인덱서/워커를 일괄 정리한다', async () => {
		const settings = JSON.parse(JSON.stringify(DEFAULT_SETTINGS)) as typeof DEFAULT_SETTINGS;
		settings.connections.ragEnabled = true;

		const tab = {
			plugin: {
				settings,
				indexer: { destroy: vi.fn() },
				embeddingWorker: { terminate: vi.fn() },
				watchManager: { clearWatchEvents: vi.fn() },
			},
			sectionHeading: vi.fn(),
			infoBox: vi.fn(),
			saveAndSync: vi.fn().mockResolvedValue(undefined),
			refreshDisplay: vi.fn(),
		} as unknown as LuminaSettingTab;

		const el = document.createElement('div');
		renderRagEngineSection(tab, el);

		expect(mockToggleCallbacks).toHaveLength(1);
		await mockToggleCallbacks[0](false);

		expect(mockShutdownRagRuntime).toHaveBeenCalledTimes(1);
		expect(mockShutdownRagRuntime).toHaveBeenCalledWith(tab.plugin);
	});

	it('모바일에서 custom 임베딩이 미지정 또는 삭제된 프로바이더일 때 토글을 잠그고 데스크탑 전용 라벨을 노출한다', () => {
		mockPlatform.isMobile = true;
		mockPlatform.isDesktop = false;

		const settings = JSON.parse(JSON.stringify(DEFAULT_SETTINGS)) as typeof DEFAULT_SETTINGS;
		settings.connections.ragEnabled = true;
		settings.connections.embedding = { mode: 'custom', providerId: '', modelId: '' };

		const addModelSelector = vi.fn();
		const tab = {
			plugin: { settings },
			sectionHeading: vi.fn(),
			infoBox: vi.fn(),
			saveAndSync: vi.fn().mockResolvedValue(undefined),
			refreshDisplay: vi.fn(),
			addModelSelector,
		} as unknown as LuminaSettingTab;

		const el = document.createElement('div');
		renderRagEngineSection(tab, el);
		expect(mockToggleValues[0]).toBe(false);
		expect(mockToggleDisabled[0]).toBe(true);

		// 데스크탑 전용 로컬 임베딩 프로바이더가 선택된 경우 원시 ID 대신 데스크탑 전용 라벨을 전달해야 함
		mockToggleValues.length = 0;
		mockToggleDisabled.length = 0;
		mockRenderAdvancedDetails.mockImplementation((_t: unknown, _el: unknown, _id: string, cb: (body: HTMLElement) => void) => {
			cb(document.createElement('div'));
		});
		settings.connections.providers = [{
			id: 'ollama-uuid-1',
			type: 'ollama',
			baseUrl: 'http://localhost:11434',
			credential: '',
			isVerified: true,
			availableModels: ['nomic-embed-text'],
		}];
		settings.connections.embedding = { mode: 'custom', providerId: 'ollama-uuid-1', modelId: 'nomic-embed-text' };

		renderRagEngineSection(tab, document.createElement('div'));
		expect(mockToggleDisabled[0]).toBe(true);
		const passedOptions = addModelSelector.mock.calls[0]?.[1] as Array<{ value: string; label: string }>;
		const passedLabel = addModelSelector.mock.calls[0]?.[3] as string;
		expect(passedLabel).not.toContain('ollama-uuid-1::');
		expect(passedLabel).toContain('nomic-embed-text');
		expect(passedOptions.some((o) => o.value === 'ollama-uuid-1::nomic-embed-text')).toBe(true);
	});
});
