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

	it('workflow-daily-note 및 workflow-daily-note-advanced 아코디언 ID를 렌더링하고 삽입 헤딩은 고급 설정에 배치한다', () => {
		const { tab, container } = createMockTab(false);
		renderDailyNoteSettingsSection(tab, container);

		const mainAccordion = container.querySelector('[data-accordion-id="workflow-daily-note"]');
		const advAccordion = container.querySelector('[data-accordion-id="workflow-daily-note-advanced"]');
		expect(mainAccordion).not.toBeNull();
		expect(advAccordion).not.toBeNull();

		const advText = advAccordion?.textContent ?? '';
		expect(advText).toContain('Briefing');
		expect(advText).toContain('Wrap-up');
	});

	it('무료 티어에서는 PRO 배지가 표시되고 Pro 활성 시 숨겨진다', () => {
		const free = createMockTab(false);
		renderDailyNoteSettingsSection(free.tab, free.container);
		expect(free.container.querySelectorAll('.lumina-pro-badge-inline').length).toBeGreaterThanOrEqual(2);

		const pro = createMockTab(true);
		renderDailyNoteSettingsSection(pro.tab, pro.container);
		expect(pro.container.querySelectorAll('.lumina-pro-badge-inline').length).toBe(0);
	});

	it('Periodic Notes 설정이 감지되면 상단에 읽기 전용 출처와 경로를 표시한다', async () => {
		const configs: Record<string, string> = {
			'.obsidian/core-plugins.json': JSON.stringify({ 'daily-notes': false }),
			'.obsidian/community-plugins.json': JSON.stringify(['periodic-notes']),
			'.obsidian/plugins/periodic-notes/data.json': JSON.stringify({
				daily: { enabled: true, folder: 'Journal/Daily', format: 'YYYY-MM-DD' },
			}),
		};
		const { tab, container } = createMockTab(false);
		(tab as unknown as { app: unknown }).app = {
			vault: {
				configDir: '.obsidian',
				adapter: {
					exists: vi.fn(async (p: string) => Object.prototype.hasOwnProperty.call(configs, p)),
					read: vi.fn(async (p: string) => configs[p] ?? ''),
				},
			},
		};
		document.body.appendChild(container);
		try {
			renderDailyNoteSettingsSection(tab, container);
			await new Promise((resolve) => setTimeout(resolve, 0));
			const statusEl = container.querySelector('.lumina-daily-detected-path') as HTMLElement | null;
			expect(statusEl).not.toBeNull();
			expect(statusEl?.style.display).toBe('');
			expect(statusEl?.textContent).toContain('Periodic Notes');
			expect(statusEl?.querySelector('code')?.textContent).toMatch(/^Journal\/Daily\/\d{4}-\d{2}-\d{2}\.md$/);
		} finally {
			container.remove();
		}
	});
});
