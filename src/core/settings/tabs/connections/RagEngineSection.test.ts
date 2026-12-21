import { describe, it, expect, vi, beforeEach } from 'vitest';
import { DEFAULT_SETTINGS } from '../../defaultSettings';
import type { LuminaSettingTab } from '../../settingTab';

const {
	mockInitEmbeddingWorker,
	mockShutdownRagRuntime,
	mockToggleCallbacks,
} = vi.hoisted(() => ({
	mockInitEmbeddingWorker: vi.fn().mockResolvedValue(undefined),
	mockShutdownRagRuntime: vi.fn(),
	mockToggleCallbacks: [] as Array<(val: boolean) => Promise<void>>,
}));

vi.mock('obsidian', async (importOriginal) => {
	const actual = await importOriginal<typeof import('obsidian')>();
	return {
		...actual,
		Notice: class MockNotice {},
		Platform: { isMobile: false, isDesktop: true },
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
					setValue() { return toggle; },
					onChange(fn: (v: boolean) => Promise<void>) {
						mockToggleCallbacks.push(fn);
						return toggle;
					},
					setDisabled() { return toggle; },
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
	renderAdvancedDetails: vi.fn(),
}));

import { renderRagEngineSection } from './RagEngineSection';

describe('RagEngineSection', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		mockToggleCallbacks.length = 0;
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
});
