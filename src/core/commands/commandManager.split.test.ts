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

	it('Pro Voice-to-Note 비활성 시 미등록, 활성 시 5개 동적 등록(스튜디오·데일리·세션모드 분기 포함), 해제 시 모두 제거한다', async () => {
		const { patchVoiceState, resetVoiceStore } = await import('../store/voiceStore');
		resetVoiceStore();
		setReleasedFeatures([]);
		const { plugin, registeredCommands, removeCommand } = createMockPluginForCommands();
		const mockManager = {
			openStudioView: vi.fn().mockResolvedValue(undefined),
			toggleRecording: vi.fn().mockResolvedValue(undefined),
			startDailyJournalRecording: vi.fn().mockResolvedValue(undefined),
			openAudioFilePicker: vi.fn(),
			processAllPendingItems: vi.fn().mockResolvedValue(undefined),
		};
		const ensureSpy = vi.fn().mockResolvedValue(mockManager);
		(plugin as unknown as { ensureVoiceNoteManager: () => Promise<unknown> }).ensureVoiceNoteManager = ensureSpy;

		const cm = new CommandManager(plugin);
		cm.registerCommands();
		expect(registeredCommands.some((c) => c.id === 'open-voice-studio')).toBe(false);
		expect(registeredCommands.some((c) => c.id === 'toggle-voice-note-recording')).toBe(false);
		expect(registeredCommands.some((c) => c.id === 'voice-record-daily-journal')).toBe(false);
		expect(registeredCommands.some((c) => c.id === 'transcribe-audio-file')).toBe(false);
		expect(registeredCommands.some((c) => c.id === 'process-pending-voice-notes')).toBe(false);

		setEntitlementState({
			tier: 'pro',
			status: 'active',
			enabledFeatures: new Set(['voice-note']),
			releasedFeatures: new Set(),
		});
		cm.syncProCommands();

		const studioCmd = registeredCommands.find((c) => c.id === 'open-voice-studio');
		const toggleCmd = registeredCommands.find((c) => c.id === 'toggle-voice-note-recording');
		const dailyCmd = registeredCommands.find((c) => c.id === 'voice-record-daily-journal');
		const uploadCmd = registeredCommands.find((c) => c.id === 'transcribe-audio-file');
		const pendingCmd = registeredCommands.find((c) => c.id === 'process-pending-voice-notes');
		expect(studioCmd).toBeDefined();
		expect(toggleCmd).toBeDefined();
		expect(dailyCmd).toBeDefined();
		expect(uploadCmd).toBeDefined();
		expect(pendingCmd).toBeDefined();

		studioCmd?.callback?.();
		toggleCmd?.callback?.();
		dailyCmd?.callback?.();
		// 스튜디오 탭이 닫혀 있으면 quick-insert, 열려 있으면 studio-draft 모드로 전달
		patchVoiceState({ isStudioVisible: false });
		uploadCmd?.callback?.();
		patchVoiceState({ isStudioVisible: true });
		uploadCmd?.callback?.();
		pendingCmd?.callback?.();
		await new Promise((r) => setTimeout(r, 0));

		expect(ensureSpy).toHaveBeenCalledTimes(6);
		expect(mockManager.openStudioView).toHaveBeenCalledTimes(1);
		expect(mockManager.toggleRecording).toHaveBeenCalledTimes(1);
		expect(mockManager.startDailyJournalRecording).toHaveBeenCalledTimes(1);
		expect(mockManager.openAudioFilePicker).toHaveBeenNthCalledWith(1, { sessionMode: 'quick-insert' });
		expect(mockManager.openAudioFilePicker).toHaveBeenNthCalledWith(2, { sessionMode: 'studio-draft' });
		expect(mockManager.processAllPendingItems).toHaveBeenCalledTimes(1);

		resetEntitlementState();
		setReleasedFeatures([]);
		cm.syncProCommands();
		expect(removeCommand).toHaveBeenCalledWith('obsidian-lumina:open-voice-studio');
		expect(removeCommand).toHaveBeenCalledWith('obsidian-lumina:toggle-voice-note-recording');
		expect(removeCommand).toHaveBeenCalledWith('obsidian-lumina:voice-record-daily-journal');
		expect(removeCommand).toHaveBeenCalledWith('obsidian-lumina:transcribe-audio-file');
		expect(removeCommand).toHaveBeenCalledWith('obsidian-lumina:process-pending-voice-notes');
		resetVoiceStore();
	});

	it('toggle-voice-note-recording은 스튜디오 단독 활성 시 studio-draft, 분할 창에서 마크다운 뷰 활성 시 quick-insert를 전달한다', async () => {
		const { patchVoiceState, resetVoiceStore } = await import('../store/voiceStore');
		resetVoiceStore();
		setReleasedFeatures(['voice-note']);
		const { plugin, registeredCommands } = createMockPluginForCommands();
		const toggleRecording = vi.fn().mockResolvedValue(undefined);
		(plugin as unknown as { ensureVoiceNoteManager: () => Promise<unknown> }).ensureVoiceNoteManager =
			vi.fn().mockResolvedValue({ toggleRecording });
		let activeMdView: object | null = null;
		(plugin.app.workspace as unknown as { getActiveViewOfType: () => object | null }).getActiveViewOfType =
			vi.fn(() => activeMdView);

		const cm = new CommandManager(plugin);
		cm.registerCommands();
		const toggleCmd = registeredCommands.find((c) => c.id === 'toggle-voice-note-recording');
		expect(toggleCmd).toBeDefined();

		// 1) 스튜디오 표시 중 & 마크다운 뷰 비활성 -> studio-draft
		patchVoiceState({ isStudioVisible: true });
		activeMdView = null;
		toggleCmd?.callback?.();

		// 2) 분할 창: 스튜디오 표시 중이라도 마크다운 뷰 활성 -> quick-insert
		activeMdView = { file: { path: 'Notes/a.md' } };
		toggleCmd?.callback?.();

		// 3) 스튜디오 비표시 & 마크다운 뷰 비활성 -> quick-insert
		patchVoiceState({ isStudioVisible: false });
		activeMdView = null;
		toggleCmd?.callback?.();

		await new Promise((r) => setTimeout(r, 0));

		expect(toggleRecording).toHaveBeenNthCalledWith(1, { sessionMode: 'studio-draft' });
		expect(toggleRecording).toHaveBeenNthCalledWith(2, { sessionMode: 'quick-insert' });
		expect(toggleRecording).toHaveBeenNthCalledWith(3, { sessionMode: 'quick-insert' });
		resetVoiceStore();
	});

	it('Freemium(setReleasedFeatures) 모드에서는 릴리즈된 기능의 커맨드만 등록되고 비릴리즈 기능은 등록되지 않는다', () => {
		setReleasedFeatures(['split-chat', 'voice-note']);
		const { plugin, registeredCommands } = createMockPluginForCommands();
		const cm = new CommandManager(plugin);
		cm.registerCommands();

		expect(registeredCommands.some((c) => c.id === 'open-split-chat')).toBe(true);
		expect(registeredCommands.some((c) => c.id === 'open-voice-studio')).toBe(true);
		expect(registeredCommands.some((c) => c.id === 'toggle-voice-note-recording')).toBe(true);
		expect(registeredCommands.some((c) => c.id === 'process-pending-voice-notes')).toBe(true);
		expect(registeredCommands.some((c) => c.id === 'open-batch-studio')).toBe(false);
		expect(registeredCommands.some((c) => c.id === 'open-vault-health')).toBe(false);
		expect(registeredCommands.some((c) => c.id === 'open-orphan-notes')).toBe(false);
		expect(registeredCommands.some((c) => c.id === 'open-source-capture')).toBe(false);
	});

	it('source-capture 권한 활성 시 단일 open-source-capture 커맨드를 등록하고 실행 시 Studio 탭을 열며 해제 시 제거한다', async () => {
		setReleasedFeatures([]);
		const { plugin, registeredCommands, removeCommand } = createMockPluginForCommands();
		const openStudioView = vi.fn().mockResolvedValue(undefined);
		const ensureSpy = vi.fn().mockResolvedValue({ openStudioView });
		(plugin as unknown as { ensureSourceCaptureManager: () => Promise<unknown> }).ensureSourceCaptureManager = ensureSpy;

		const cm = new CommandManager(plugin);
		cm.registerCommands();
		expect(registeredCommands.some((c) => c.id === 'open-source-capture')).toBe(false);

		setReleasedFeatures(['source-capture']);
		cm.syncProCommands();

		const captureCmd = registeredCommands.find((c) => c.id === 'open-source-capture');
		expect(captureCmd).toBeDefined();
		expect(registeredCommands.some((c) => c.id === 'open-source-capture-studio')).toBe(false);

		captureCmd?.callback?.();
		await new Promise((r) => setTimeout(r, 0));
		expect(ensureSpy).toHaveBeenCalledTimes(1);
		expect(openStudioView).toHaveBeenCalledTimes(1);

		setReleasedFeatures([]);
		cm.syncProCommands();
		expect(removeCommand).toHaveBeenCalledWith('obsidian-lumina:open-source-capture');
	});

	it('refreshCommandLocales는 초기 커맨드 등록 전에는 아무 작업도 하지 않는다', () => {
		const { plugin, registeredCommands, removeCommand } = createMockPluginForCommands();
		const cm = new CommandManager(plugin);

		cm.refreshCommandLocales();

		expect(registeredCommands).toHaveLength(0);
		expect(removeCommand).not.toHaveBeenCalled();
	});

	it('언어 변경 후 refreshCommandLocales 호출 시 코어·Pro·퀵 액션 커맨드를 새 로케일로 재등록한다', async () => {
		const { setLanguage } = await import('../../shared/locales/helpers');
		await setLanguage('ko');
		setReleasedFeatures(['split-chat', 'deep-research']);

		const { plugin, registeredCommands, removeCommand } = createMockPluginForCommands();
		const cm = new CommandManager(plugin);
		cm.registerCommands();

		const initialOpenChat = registeredCommands.find((c) => c.id === 'open-chat');
		const initialSplit = registeredCommands.find((c) => c.id === 'open-split-chat');
		const initialResearch = registeredCommands.find((c) => c.id === 'open-deep-research');
		expect(initialOpenChat?.name).toBe('Chat 열기');
		expect(initialSplit).toBeDefined();
		expect(initialResearch).toBeDefined();

		registeredCommands.length = 0;
		removeCommand.mockClear();

		await setLanguage('en');
		plugin.settings.chat.quickActions = [
			{ id: 'qa-summarize', name: 'Summarize Note', prompt: 'Summarize', actionType: 'append' },
		];
		cm.refreshCommandLocales();

		expect(removeCommand).toHaveBeenCalledWith('obsidian-lumina:open-chat');
		expect(removeCommand).toHaveBeenCalledWith('obsidian-lumina:open-split-chat');
		expect(removeCommand).toHaveBeenCalledWith('obsidian-lumina:open-deep-research');

		const updatedOpenChat = registeredCommands.find((c) => c.id === 'open-chat');
		const updatedSplit = registeredCommands.find((c) => c.id === 'open-split-chat');
		const updatedResearch = registeredCommands.find((c) => c.id === 'open-deep-research');
		const updatedQuickAction = registeredCommands.find((c) => c.id === 'qa-summarize');

		expect(updatedOpenChat?.name).toBe('Open Chat');
		expect(updatedSplit?.name).not.toBe(initialSplit?.name);
		expect(updatedResearch?.name).not.toBe(initialResearch?.name);
		expect(updatedQuickAction?.name).toBe('Summarize Note');

		await setLanguage('en');
	});
});
