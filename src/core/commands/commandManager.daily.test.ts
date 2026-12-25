import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type LuminaPlugin from '../../main';
import { DEFAULT_SETTINGS } from '../settings/defaultSettings';
import { CommandManager } from './commandManager';
import {
	resetEntitlementState,
	setReleasedFeatures,
} from '../store/entitlementStore';

function createMockPluginForDailyCommands() {
	const registeredCommands: Array<{ id: string; name: string; callback?: () => void }> = [];
	const removeCommand = vi.fn();
	const mockDailyManager = {
		openHub: vi.fn().mockResolvedValue(undefined),
		runBriefingCommand: vi.fn().mockResolvedValue(undefined),
	};
	const ensureDailyNoteManager = vi.fn().mockResolvedValue(mockDailyManager);

	const plugin = {
		manifest: { id: 'obsidian-lumina' },
		app: {
			vault: { getAbstractFileByPath: vi.fn() },
			workspace: { getActiveFile: vi.fn().mockReturnValue(null) },
			commands: { removeCommand },
		},
		settings: JSON.parse(JSON.stringify(DEFAULT_SETTINGS)) as typeof DEFAULT_SETTINGS,
		addCommand: vi.fn((cmd: { id: string; name: string; callback?: () => void }) => {
			registeredCommands.push(cmd);
		}),
		ensureDailyNoteManager,
	} as unknown as LuminaPlugin;

	return {
		plugin,
		registeredCommands,
		removeCommand,
		mockDailyManager,
		ensureDailyNoteManager,
	};
}

describe('CommandManager Daily Note 동적 커맨드 게이트', () => {
	const DAILY_CMD_IDS = [
		'open-daily-hub',
		'daily-morning-briefing',
		'daily-evening-wrapup',
		'daily-periodic-rollup',
	];

	beforeEach(() => {
		resetEntitlementState();
	});

	afterEach(() => {
		resetEntitlementState();
		vi.restoreAllMocks();
	});

	it('daily-note 권한이 없으면 데일리노트 커맨드 4종이 등록되지 않는다', () => {
		setReleasedFeatures([]);
		const { plugin, registeredCommands } = createMockPluginForDailyCommands();
		const cm = new CommandManager(plugin);
		cm.registerCommands();

		for (const id of DAILY_CMD_IDS) {
			expect(registeredCommands.some((c) => c.id === id)).toBe(false);
		}
	});

	it('daily-note 활성화 시 4종 커맨드를 등록하고 콜백 실행 후 비활성화 시 모두 제거한다', async () => {
		setReleasedFeatures([]);
		const {
			plugin,
			registeredCommands,
			removeCommand,
			mockDailyManager,
			ensureDailyNoteManager,
		} = createMockPluginForDailyCommands();

		const cm = new CommandManager(plugin);
		cm.registerCommands();

		setReleasedFeatures(['daily-note']);
		cm.syncProCommands();

		for (const id of DAILY_CMD_IDS) {
			expect(registeredCommands.some((c) => c.id === id)).toBe(true);
		}

		registeredCommands.find((c) => c.id === 'open-daily-hub')?.callback?.();
		registeredCommands.find((c) => c.id === 'daily-morning-briefing')?.callback?.();
		registeredCommands.find((c) => c.id === 'daily-evening-wrapup')?.callback?.();
		registeredCommands.find((c) => c.id === 'daily-periodic-rollup')?.callback?.();
		await Promise.resolve();
		await Promise.resolve();

		expect(ensureDailyNoteManager).toHaveBeenCalledTimes(4);
		expect(mockDailyManager.openHub).toHaveBeenCalledWith('briefing');
		expect(mockDailyManager.runBriefingCommand).toHaveBeenCalledWith('morning');
		expect(mockDailyManager.runBriefingCommand).toHaveBeenCalledWith('evening');
		expect(mockDailyManager.openHub).toHaveBeenCalledWith('rollup');

		setReleasedFeatures([]);
		cm.syncProCommands();

		for (const id of DAILY_CMD_IDS) {
			expect(removeCommand).toHaveBeenCalledWith(`obsidian-lumina:${id}`);
		}
	});
});
