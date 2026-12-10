import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type LuminaPlugin from '../../main';
import { DEFAULT_SETTINGS } from '../settings/defaultSettings';
import { CommandManager } from './commandManager';
import {
	resetEntitlementState,
	setEntitlementState,
	setReleasedFeatures,
} from '../store/entitlementStore';
import * as viewHelper from '../views/viewHelper';
import {
	BATCH_STUDIO_VIEW_TYPE,
	SPLIT_CHAT_VIEW_TYPE,
	VAULT_HEALTH_VIEW_TYPE,
} from '../../shared/constants/viewTypes';

function createMockPluginForCommands() {
	const registeredCommands: Array<{ id: string; name: string; callback?: () => void }> = [];
	const removeCommand = vi.fn();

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
	} as unknown as LuminaPlugin;

	return { plugin, registeredCommands, removeCommand };
}

describe('CommandManager Pro Split 동적 커맨드 게이트', () => {
	beforeEach(() => {
		resetEntitlementState();
	});

	afterEach(() => {
		resetEntitlementState();
		vi.restoreAllMocks();
	});

	it('Pro 비활성 상태에서는 open-split-chat 커맨드가 아예 등록되지 않아야 한다', () => {
		setReleasedFeatures([]);
		const { plugin, registeredCommands } = createMockPluginForCommands();
		const cm = new CommandManager(plugin);
		cm.registerCommands();

		expect(registeredCommands.some((c) => c.id === 'open-split-chat')).toBe(false);
	});

	it('Pro 활성화 시 open-split-chat을 동적 등록하고 비활성화 시 removeCommand로 제거한다', () => {
		setReleasedFeatures([]);
		const { plugin, registeredCommands, removeCommand } = createMockPluginForCommands();
		const activateSpy = vi.spyOn(viewHelper, 'activateMainView').mockResolvedValue(undefined);

		const cm = new CommandManager(plugin);
		cm.registerCommands();
		expect(registeredCommands.some((c) => c.id === 'open-split-chat')).toBe(false);

		setEntitlementState({
			tier: 'pro',
			status: 'active',
			enabledFeatures: new Set(['split-chat']),
			releasedFeatures: new Set(),
		});
		cm.syncProCommands();

		const splitCmd = registeredCommands.find((c) => c.id === 'open-split-chat');
		expect(splitCmd).toBeDefined();
		splitCmd?.callback?.();
		expect(activateSpy).toHaveBeenCalledWith(plugin.app.workspace, SPLIT_CHAT_VIEW_TYPE);

		resetEntitlementState();
		setReleasedFeatures([]);
		cm.syncProCommands();
		expect(removeCommand).toHaveBeenCalledWith('obsidian-lumina:open-split-chat');
	});

	it('Pro Batch Studio와 Vault Health 활성화 시 커맨드를 동적 등록하고 비활성화 시 제거한다', async () => {
		const { getHealthState, resetHealthStore, setHealthActiveTab } = await import('../store/healthStore');
		resetHealthStore();
		setReleasedFeatures([]);

		const { plugin, registeredCommands, removeCommand } = createMockPluginForCommands();
		const activateSpy = vi.spyOn(viewHelper, 'activateMainView').mockResolvedValue(undefined);

		const cm = new CommandManager(plugin);
		cm.registerCommands();
		expect(registeredCommands.some((c) => c.id === 'open-batch-studio')).toBe(false);
		expect(registeredCommands.some((c) => c.id === 'open-vault-health')).toBe(false);
		expect(registeredCommands.some((c) => c.id === 'open-orphan-notes')).toBe(false);

		setEntitlementState({
			tier: 'pro',
			status: 'active',
			enabledFeatures: new Set(['batch-studio', 'vault-health']),
			releasedFeatures: new Set(),
		});
		cm.syncProCommands();

		const batchCmd = registeredCommands.find((c) => c.id === 'open-batch-studio');
		const healthCmd = registeredCommands.find((c) => c.id === 'open-vault-health');
		const orphanCmd = registeredCommands.find((c) => c.id === 'open-orphan-notes');
		expect(batchCmd).toBeDefined();
		expect(healthCmd).toBeDefined();
		expect(orphanCmd).toBeDefined();

		batchCmd?.callback?.();
		expect(activateSpy).toHaveBeenCalledWith(plugin.app.workspace, BATCH_STUDIO_VIEW_TYPE);

		setHealthActiveTab('history');
		orphanCmd?.callback?.();
		expect(getHealthState().activeTab).toBe('orphans');
		expect(activateSpy).toHaveBeenCalledWith(plugin.app.workspace, VAULT_HEALTH_VIEW_TYPE);

		healthCmd?.callback?.();
		expect(activateSpy).toHaveBeenCalledWith(plugin.app.workspace, VAULT_HEALTH_VIEW_TYPE);

		resetEntitlementState();
		setReleasedFeatures([]);
		cm.syncProCommands();
		expect(removeCommand).toHaveBeenCalledWith('obsidian-lumina:open-batch-studio');
		expect(removeCommand).toHaveBeenCalledWith('obsidian-lumina:open-vault-health');
		expect(removeCommand).toHaveBeenCalledWith('obsidian-lumina:open-orphan-notes');
		resetHealthStore();
	});

	it('Pro Voice-to-Note 비활성 시 미등록, 활성 시 3개 동적 등록(process-pending-voice-notes 포함), 해제 시 모두 제거한다', async () => {
		setReleasedFeatures([]);
		const { plugin, registeredCommands, removeCommand } = createMockPluginForCommands();
		const mockManager = {
			toggleRecording: vi.fn().mockResolvedValue(undefined),
			openAudioFilePicker: vi.fn(),
			processAllPendingItems: vi.fn().mockResolvedValue(undefined),
		};
		const ensureSpy = vi.fn().mockResolvedValue(mockManager);
		(plugin as unknown as { ensureVoiceNoteManager: () => Promise<unknown> }).ensureVoiceNoteManager = ensureSpy;

		const cm = new CommandManager(plugin);
		cm.registerCommands();
		expect(registeredCommands.some((c) => c.id === 'toggle-voice-note-recording')).toBe(false);
		expect(registeredCommands.some((c) => c.id === 'transcribe-audio-file')).toBe(false);
		expect(registeredCommands.some((c) => c.id === 'process-pending-voice-notes')).toBe(false);

		setEntitlementState({
			tier: 'pro',
			status: 'active',
			enabledFeatures: new Set(['voice-note']),
			releasedFeatures: new Set(),
		});
		cm.syncProCommands();

		const toggleCmd = registeredCommands.find((c) => c.id === 'toggle-voice-note-recording');
		const uploadCmd = registeredCommands.find((c) => c.id === 'transcribe-audio-file');
		const pendingCmd = registeredCommands.find((c) => c.id === 'process-pending-voice-notes');
		expect(toggleCmd).toBeDefined();
		expect(uploadCmd).toBeDefined();
		expect(pendingCmd).toBeDefined();

		toggleCmd?.callback?.();
		uploadCmd?.callback?.();
		pendingCmd?.callback?.();
		await new Promise((r) => setTimeout(r, 0));

		expect(ensureSpy).toHaveBeenCalledTimes(3);
		expect(mockManager.toggleRecording).toHaveBeenCalledTimes(1);
		expect(mockManager.openAudioFilePicker).toHaveBeenCalledTimes(1);
		expect(mockManager.processAllPendingItems).toHaveBeenCalledTimes(1);

		resetEntitlementState();
		setReleasedFeatures([]);
		cm.syncProCommands();
		expect(removeCommand).toHaveBeenCalledWith('obsidian-lumina:toggle-voice-note-recording');
		expect(removeCommand).toHaveBeenCalledWith('obsidian-lumina:transcribe-audio-file');
		expect(removeCommand).toHaveBeenCalledWith('obsidian-lumina:process-pending-voice-notes');
	});

	it('Freemium(setReleasedFeatures) 모드에서는 릴리즈된 기능의 커맨드만 등록되고 비릴리즈 기능은 등록되지 않는다', () => {
		setReleasedFeatures(['split-chat', 'voice-note']);
		const { plugin, registeredCommands } = createMockPluginForCommands();
		const cm = new CommandManager(plugin);
		cm.registerCommands();

		expect(registeredCommands.some((c) => c.id === 'open-split-chat')).toBe(true);
		expect(registeredCommands.some((c) => c.id === 'toggle-voice-note-recording')).toBe(true);
		expect(registeredCommands.some((c) => c.id === 'process-pending-voice-notes')).toBe(true);
		expect(registeredCommands.some((c) => c.id === 'open-batch-studio')).toBe(false);
		expect(registeredCommands.some((c) => c.id === 'open-vault-health')).toBe(false);
		expect(registeredCommands.some((c) => c.id === 'open-orphan-notes')).toBe(false);
		expect(registeredCommands.some((c) => c.id === 'open-source-capture')).toBe(false);
	});

	it('source-capture 권한 활성 시 open-source-capture와 open-source-capture-studio 커맨드를 등록하고 해제 시 제거한다', async () => {
		setReleasedFeatures([]);
		const { plugin, registeredCommands, removeCommand } = createMockPluginForCommands();
		const openCaptureModal = vi.fn();
		const openStudioView = vi.fn().mockResolvedValue(undefined);
		const ensureSpy = vi.fn().mockResolvedValue({ openCaptureModal, openStudioView });
		(plugin as unknown as { ensureSourceCaptureManager: () => Promise<unknown> }).ensureSourceCaptureManager = ensureSpy;

		const cm = new CommandManager(plugin);
		cm.registerCommands();
		expect(registeredCommands.some((c) => c.id === 'open-source-capture')).toBe(false);
		expect(registeredCommands.some((c) => c.id === 'open-source-capture-studio')).toBe(false);

		setReleasedFeatures(['source-capture']);
		cm.syncProCommands();

		const captureCmd = registeredCommands.find((c) => c.id === 'open-source-capture');
		const studioCmd = registeredCommands.find((c) => c.id === 'open-source-capture-studio');
		expect(captureCmd).toBeDefined();
		expect(studioCmd).toBeDefined();

		captureCmd?.callback?.();
		studioCmd?.callback?.();
		await new Promise((r) => setTimeout(r, 0));
		expect(ensureSpy).toHaveBeenCalledTimes(2);
		expect(openCaptureModal).toHaveBeenCalledTimes(1);
		expect(openStudioView).toHaveBeenCalledTimes(1);

		setReleasedFeatures([]);
		cm.syncProCommands();
		expect(removeCommand).toHaveBeenCalledWith('obsidian-lumina:open-source-capture');
		expect(removeCommand).toHaveBeenCalledWith('obsidian-lumina:open-source-capture-studio');
	});
});
