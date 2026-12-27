import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type LuminaPlugin from '../../main';
import { DEFAULT_SETTINGS } from '../settings/defaultSettings';
import { resetEntitlementState, setEntitlementState, setReleasedFeatures } from '../store/entitlementStore';
import { RibbonManager } from './ribbonManager';

describe('RibbonManager', () => {
	let mockPlugin: LuminaPlugin;
	let addRibbonIconMock: ReturnType<typeof vi.fn>;
	let removeRibbonActionMock: ReturnType<typeof vi.fn>;
	let onChangeMock: ReturnType<typeof vi.fn>;
	let leftRibbonItems: Array<{ id: string; buttonEl?: HTMLElement }>;
	let manager: RibbonManager;

	beforeEach(() => {
		resetEntitlementState();
		setReleasedFeatures(['split-chat', 'batch-studio', 'vault-health', 'voice-note']);
		setEntitlementState({
			tier: 'pro',
			status: 'active',
			enabledFeatures: new Set(['split-chat', 'batch-studio', 'vault-health', 'voice-note']),
		});

		leftRibbonItems = [];
		removeRibbonActionMock = vi.fn((id: string) => {
			const idx = leftRibbonItems.findIndex((item) => item.id === id);
			if (idx !== -1) leftRibbonItems.splice(idx, 1);
		});
		onChangeMock = vi.fn();

		addRibbonIconMock = vi.fn((icon: string, title: string, callback?: () => void) => {
			const el = document.createElement('div');
			el.setAttribute('data-icon', icon);
			el.setAttribute('aria-label', title);
			if (callback) {
				el.addEventListener('click', callback);
			}
			document.body.appendChild(el);
			leftRibbonItems.push({ id: `lumina:${icon}`, buttonEl: el });
			return el;
		});

		const settingsCopy = JSON.parse(JSON.stringify(DEFAULT_SETTINGS));
		settingsCopy.misc.showRibbonIcon = true;
		settingsCopy.misc.showGraphRibbonIcon = true;
		settingsCopy.misc.showBatchRibbonIcon = true;
		settingsCopy.voiceNote = {
			...(settingsCopy.voiceNote || {}),
			showRibbonIcon: true,
		};

		mockPlugin = {
			manifest: { id: 'lumina' },
			settings: settingsCopy,
			app: {
				workspace: {
					leftRibbon: {
						items: leftRibbonItems,
						removeRibbonAction: removeRibbonActionMock,
						onChange: onChangeMock,
					},
				},
			},
			addRibbonIcon: addRibbonIconMock,
			ensureVoiceNoteManager: vi.fn().mockResolvedValue(null),
		} as unknown as LuminaPlugin;

		manager = new RibbonManager(mockPlugin);
	});

	afterEach(() => {
		manager.destroy();
		document.body.innerHTML = '';
		resetEntitlementState();
		vi.restoreAllMocks();
	});

	it('활성화된 설정과 권한에 따라 리본 버튼을 생성하고 토글 OFF 시 제거한다', () => {
		manager.updateRibbonIcons();

		expect(addRibbonIconMock).toHaveBeenCalledTimes(4);
		expect(manager.ribbonEl).not.toBeNull();
		expect(manager.graphRibbonEl).not.toBeNull();
		expect(manager.batchRibbonEl).not.toBeNull();
		expect(manager.voiceRibbonEl).not.toBeNull();

		// 재호출 시 중복 생성하지 않고 aria-label만 유지·갱신
		manager.updateRibbonIcons();
		expect(addRibbonIconMock).toHaveBeenCalledTimes(4);

		// Batch와 Voice 토글 OFF
		mockPlugin.settings.misc.showBatchRibbonIcon = false;
		if (mockPlugin.settings.voiceNote) {
			mockPlugin.settings.voiceNote.showRibbonIcon = false;
		}
		manager.updateRibbonIcons();

		expect(manager.batchRibbonEl).toBeNull();
		expect(manager.voiceRibbonEl).toBeNull();
		expect(removeRibbonActionMock).toHaveBeenCalledWith('lumina:lumina-batch-studio');
		expect(removeRibbonActionMock).toHaveBeenCalledWith('lumina:lumina-voice-note');
	});

	it('미출시(비활성) 기능의 리본 버튼은 생성하지 않고 기존 버튼을 제거한다', () => {
		manager.updateRibbonIcons();
		expect(manager.batchRibbonEl).not.toBeNull();
		expect(manager.voiceRibbonEl).not.toBeNull();

		// 무료 출시 목록과 Pro 권한이 모두 비활성화되어 canUseFeature가 false가 된 경우
		resetEntitlementState();
		setReleasedFeatures([]);
		manager.updateRibbonIcons();

		expect(manager.batchRibbonEl).toBeNull();
		expect(manager.voiceRibbonEl).toBeNull();
	});

	it('cleanupLegacyRibbonItems()는 이전 세션의 고아 리본 항목과 DOM 엘리먼트를 정리한다', () => {
		const orphanRegEl = document.createElement('div');
		document.body.appendChild(orphanRegEl);
		leftRibbonItems.push({ id: 'lumina:legacy-chat', buttonEl: orphanRegEl });
		leftRibbonItems.push({ id: 'other-plugin:btn', buttonEl: document.createElement('div') });

		const orphanDom = document.createElement('div');
		orphanDom.className = 'side-dock-ribbon-action';
		orphanDom.setAttribute('aria-label', 'Open Lumina AI');
		document.body.appendChild(orphanDom);

		manager.cleanupLegacyRibbonItems();

		expect(orphanRegEl.isConnected).toBe(false);
		expect(orphanDom.isConnected).toBe(false);
		expect(leftRibbonItems.some((item) => item.id.startsWith('lumina:'))).toBe(false);
		expect(leftRibbonItems.some((item) => item.id === 'other-plugin:btn')).toBe(true);
		expect(onChangeMock).toHaveBeenCalledWith(false);
	});

	it('destroy()는 등록된 모든 리본 버튼을 제거하고 참조를 null로 초기화한다', () => {
		manager.updateRibbonIcons();
		const chatEl = manager.ribbonEl;
		const graphEl = manager.graphRibbonEl;

		manager.destroy();

		expect(manager.ribbonEl).toBeNull();
		expect(manager.graphRibbonEl).toBeNull();
		expect(manager.batchRibbonEl).toBeNull();
		expect(manager.voiceRibbonEl).toBeNull();
		expect(manager.captureRibbonEl).toBeNull();
		expect(manager.dailyNoteRibbonEl).toBeNull();
		expect(chatEl?.isConnected).toBe(false);
		expect(graphEl?.isConnected).toBe(false);
	});

	it('source-capture 리본 버튼은 기본 비활성화이며 showRibbonIcon=true일 때 생성·클릭 시 메인 탭을 열고 토글 OFF 시 제거된다', async () => {
		const openStudioView = vi.fn().mockResolvedValue(undefined);
		(mockPlugin as unknown as { ensureSourceCaptureManager: unknown }).ensureSourceCaptureManager = vi
			.fn()
			.mockResolvedValue({ openStudioView });

		setReleasedFeatures(['source-capture']);
		mockPlugin.settings.sourceCapture = { showRibbonIcon: true };
		manager.updateRibbonIcons();

		expect(manager.captureRibbonEl).not.toBeNull();
		manager.captureRibbonEl?.click();
		await Promise.resolve();
		await Promise.resolve();
		expect(openStudioView).toHaveBeenCalledTimes(1);

		mockPlugin.settings.sourceCapture.showRibbonIcon = false;
		manager.updateRibbonIcons();
		expect(manager.captureRibbonEl).toBeNull();
		expect(removeRibbonActionMock).toHaveBeenCalledWith('lumina:lumina-source-capture');
	});

	it('daily-note 리본 버튼은 기본 비활성화이며 showRibbonIcon=true일 때 생성·클릭 시 허브를 열고 토글 OFF 시 제거된다', async () => {
		const openHub = vi.fn().mockResolvedValue(undefined);
		(mockPlugin as unknown as { ensureDailyNoteManager: unknown }).ensureDailyNoteManager = vi
			.fn()
			.mockResolvedValue({ openHub });

		setReleasedFeatures(['daily-note']);
		manager.updateRibbonIcons();
		expect(manager.dailyNoteRibbonEl).toBeNull();

		mockPlugin.settings.dailyNote = { showRibbonIcon: true };
		manager.updateRibbonIcons();

		expect(manager.dailyNoteRibbonEl).not.toBeNull();
		manager.dailyNoteRibbonEl?.click();
		await Promise.resolve();
		await Promise.resolve();
		expect(openHub).toHaveBeenCalledWith('briefing');

		mockPlugin.settings.dailyNote.showRibbonIcon = false;
		manager.updateRibbonIcons();
		expect(manager.dailyNoteRibbonEl).toBeNull();
		expect(removeRibbonActionMock).toHaveBeenCalledWith('lumina:lumina-daily-note');
	});

	it('voice-note 리본 버튼은 기본 비활성화이며 showRibbonIcon=true일 때 클릭 시 Voice Studio 탭을 연다', async () => {
		const openStudioView = vi.fn().mockResolvedValue(undefined);
		(mockPlugin as unknown as { ensureVoiceNoteManager: unknown }).ensureVoiceNoteManager = vi
			.fn()
			.mockResolvedValue({ openStudioView });

		delete mockPlugin.settings.voiceNote;
		manager.updateRibbonIcons();
		expect(manager.voiceRibbonEl).toBeNull();

		mockPlugin.settings.voiceNote = { showRibbonIcon: true };
		manager.updateRibbonIcons();
		expect(manager.voiceRibbonEl).not.toBeNull();

		manager.voiceRibbonEl?.click();
		await Promise.resolve();
		await Promise.resolve();
		expect(openStudioView).toHaveBeenCalledTimes(1);
	});
});
