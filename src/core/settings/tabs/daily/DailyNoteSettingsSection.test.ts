/** @vitest-environment jsdom */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
	ALL_PRO_FEATURES,
	resetEntitlementState,
	setEntitlementState,
} from '../../../store/entitlementStore';
import type { LuminaSettingTab } from '../../settingTab';
import { renderDailyNoteSettingsSection } from './DailyNoteSettingsSection';

function createMockTab(isPro = false): { tab: LuminaSettingTab; container: HTMLElement } {
	const container = document.createElement('div');
	if (isPro) {
		setEntitlementState({
			tier: 'pro',
			status: 'active',
			enabledFeatures: new Set(ALL_PRO_FEATURES),
		});
	} else {
		resetEntitlementState();
	}

	const tab = {
		app: {},
		openSections: new Map<string, boolean>(),
		plugin: {
			settings: {
				connections: { providers: [] },
			},
			settingsManager: {
				saveSettings: vi.fn().mockResolvedValue(undefined),
			},
		},
		saveAndSync: vi.fn().mockResolvedValue(undefined),
	} as unknown as LuminaSettingTab;

	return { tab, container };
}

describe('DailyNoteSettingsSection', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		resetEntitlementState();
	});

	it('workflow-daily-note 및 workflow-daily-note-advanced 아코디언 ID를 렌더링한다', () => {
		const { tab, container } = createMockTab(false);
		renderDailyNoteSettingsSection(tab, container);

		expect(container.querySelector('[data-accordion-id="workflow-daily-note"]')).not.toBeNull();
		expect(container.querySelector('[data-accordion-id="workflow-daily-note-advanced"]')).not.toBeNull();
	});

	it('무료 티어에서는 PRO 배지가 표시되고 Pro 활성 시 숨겨진다', () => {
		const free = createMockTab(false);
		renderDailyNoteSettingsSection(free.tab, free.container);
		expect(free.container.querySelectorAll('.lumina-pro-badge-inline').length).toBeGreaterThanOrEqual(2);

		const pro = createMockTab(true);
		renderDailyNoteSettingsSection(pro.tab, pro.container);
		expect(pro.container.querySelectorAll('.lumina-pro-badge-inline').length).toBe(0);
	});
});
