/** @vitest-environment jsdom */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { flushSync } from 'svelte';
import type { WorkspaceLeaf } from 'obsidian';
import type LuminaPlugin from '../../../main';
import {
	resetEntitlementState,
	setEntitlementState,
	setReleasedFeatures,
} from '../../../core/store/entitlementStore';
import { settingsStore } from '../../../core/store/settingsStore';
import { getVoiceState, patchVoiceState, resetVoiceStore } from '../../../core/store/voiceStore';
import { DEFAULT_SETTINGS } from '../../../core/settings/defaultSettings';
import { VOICE_STUDIO_VIEW_TYPE } from '../../../shared/constants/viewTypes';
import { t } from '../../../shared/locales/helpers';
import { VoiceStudioView } from '../ui/VoiceStudioView';

function createMockLeaf(): { leaf: WorkspaceLeaf; detach: ReturnType<typeof vi.fn> } {
	const detach = vi.fn();
	const leaf = {
		detach,
		containerEl: document.createElement('div'),
	} as unknown as WorkspaceLeaf;
	return { leaf, detach };
}

function createView(leaf: WorkspaceLeaf, plugin: LuminaPlugin): VoiceStudioView {
	const view = new VoiceStudioView(leaf, plugin);
	const mutable = view as unknown as { leaf: WorkspaceLeaf; contentEl: HTMLDivElement };
	mutable.leaf = leaf;
	mutable.contentEl = document.createElement('div');
	return view;
}

describe('VoiceStudioView', () => {
	beforeEach(() => {
		settingsStore.set(null);
		resetEntitlementState();
		resetVoiceStore();
		setReleasedFeatures(['voice-note']);
		setEntitlementState({
			tier: 'pro',
			status: 'active',
			enabledFeatures: new Set(['voice-note']),
			releasedFeatures: new Set(['voice-note']),
		});
	});

	afterEach(() => {
		vi.restoreAllMocks();
		settingsStore.set(null);
		resetEntitlementState();
		resetVoiceStore();
	});

	it('getViewType, getDisplayText, getIcon을 올바르게 반환한다', () => {
		const { leaf } = createMockLeaf();
		const plugin = { settings: JSON.parse(JSON.stringify(DEFAULT_SETTINGS)) } as LuminaPlugin;
		const view = createView(leaf, plugin);

		expect(view.getViewType()).toBe(VOICE_STUDIO_VIEW_TYPE);
		expect(view.getDisplayText()).toBe(t('voiceNote.studioTitle'));
		expect(view.getIcon()).toBe('lumina-voice-note');
	});

	it('voice-note 권한이 없으면 onOpen 시 즉시 탭을 닫는다', async () => {
		resetEntitlementState();
		setReleasedFeatures([]);
		const { leaf, detach } = createMockLeaf();
		const ensureVoiceNoteManager = vi.fn();
		const plugin = {
			settings: JSON.parse(JSON.stringify(DEFAULT_SETTINGS)),
			ensureVoiceNoteManager,
		} as unknown as LuminaPlugin;

		const view = createView(leaf, plugin);
		await view.onOpen();

		expect(detach).toHaveBeenCalledTimes(1);
		expect(ensureVoiceNoteManager).not.toHaveBeenCalled();
	});

	it('onClose 시 진행 중인 녹음을 취소하지 않고 syncStudioVisibility만 호출한다', async () => {
		const { leaf } = createMockLeaf();
		const cancelRecording = vi.fn();
		const syncStudioVisibility = vi.fn();
		const mockManager = {
			cancelRecording,
			syncStudioVisibility,
			setStudioMemo: vi.fn(),
			setCaptionsEnabled: vi.fn(),
			setTemplateId: vi.fn(),
			startRecording: vi.fn(),
			pauseRecording: vi.fn(),
			resumeRecording: vi.fn(),
			stopAndProcess: vi.fn(),
			openAudioFilePicker: vi.fn(),
			transcribeVaultFile: vi.fn(),
			transcribeUploadedFile: vi.fn(),
			saveStudioDraft: vi.fn(),
			discardStudioDraft: vi.fn(),
			dismissError: vi.fn(),
			dismissPendingBanner: vi.fn(),
			recoverUnfinishedSession: vi.fn(),
			saveUnfinishedSessionOnly: vi.fn(),
			discardUnfinishedSession: vi.fn(),
			processAllPendingItems: vi.fn(),
			processPendingItem: vi.fn(),
		};

		const plugin = {
			manifest: { id: 'lumina' },
			settings: JSON.parse(JSON.stringify(DEFAULT_SETTINGS)),
			app: {
				vault: {
					configDir: '',
					getFiles: () => [],
					getMarkdownFiles: () => [],
					getAbstractFileByPath: () => null,
					adapter: { exists: vi.fn().mockResolvedValue(false), read: vi.fn().mockResolvedValue('') },
				},
				workspace: {
					getLeavesOfType: vi.fn(() => [leaf]),
				},
			},
			voiceNoteManager: mockManager,
			ensureVoiceNoteManager: vi.fn().mockResolvedValue(mockManager),
		} as unknown as LuminaPlugin;

		patchVoiceState({ status: 'recording', sessionMode: 'studio-draft' });
		const view = createView(leaf, plugin);
		await view.onOpen();
		expect(syncStudioVisibility).toHaveBeenCalledTimes(1);

		await view.onClose();
		expect(cancelRecording).not.toHaveBeenCalled();
		expect(syncStudioVisibility).toHaveBeenCalledTimes(2);
		expect(getVoiceState().status).toBe('recording');
	});

	it('저장 경로 미리보기가 노트 경로와 오디오 경로를 별도 행으로 모두 표시한다', async () => {
		const { leaf } = createMockLeaf();
		const mockManager = {
			cancelRecording: vi.fn(),
			syncStudioVisibility: vi.fn(),
			setStudioMemo: vi.fn(),
			setCaptionsEnabled: vi.fn(),
			setTemplateId: vi.fn(),
			startRecording: vi.fn(),
			pauseRecording: vi.fn(),
			resumeRecording: vi.fn(),
			stopAndProcess: vi.fn(),
			openAudioFilePicker: vi.fn(),
			transcribeVaultFile: vi.fn(),
			transcribeUploadedFile: vi.fn(),
			saveStudioDraft: vi.fn(),
			discardStudioDraft: vi.fn(),
			dismissError: vi.fn(),
			dismissPendingBanner: vi.fn(),
			recoverUnfinishedSession: vi.fn(),
			saveUnfinishedSessionOnly: vi.fn(),
			discardUnfinishedSession: vi.fn(),
			processAllPendingItems: vi.fn(),
			processPendingItem: vi.fn(),
		};

		const settings = JSON.parse(JSON.stringify(DEFAULT_SETTINGS)) as LuminaPlugin['settings'];
		settings.voiceNote = {
			...settings.voiceNote,
			noteFolder: 'Projects/2026/WeeklyMeetings',
			audioStorageMode: 'vault',
			audioFolder: 'Attachments/Voice/Archive',
		};

		const plugin = {
			manifest: { id: 'lumina' },
			settings,
			app: {
				vault: {
					configDir: '',
					getFiles: () => [],
					getMarkdownFiles: () => [],
					getAllLoadedFiles: () => [],
					getAbstractFileByPath: () => null,
					adapter: { exists: vi.fn().mockResolvedValue(false), read: vi.fn().mockResolvedValue('') },
				},
				workspace: {
					getLeavesOfType: vi.fn(() => [leaf]),
				},
			},
			voiceNoteManager: mockManager,
			ensureVoiceNoteManager: vi.fn().mockResolvedValue(mockManager),
		} as unknown as LuminaPlugin;

		patchVoiceState({
			status: 'idle',
			studioSaveMode: 'new-note',
			studioNoteTitle: '아주 긴 주간 제품 기획 회의록 요약 노트',
		});

		const view = createView(leaf, plugin);
		await view.onOpen();

		const rows = view.contentEl.querySelectorAll('.lumina-vs-path-row');
		expect(rows).toHaveLength(2);
		expect(rows[0].textContent).toContain('Projects/2026/WeeklyMeetings/아주 긴 주간 제품 기획 회의록 요약 노트.md');
		expect(rows[1].textContent).toContain('Attachments/Voice/Archive');

		await view.onClose();
	});

	it('미저장 초안 검토 화면의 삭제 버튼은 삭제 -> 정말 삭제 2단계 확인 후 discardStudioDraft를 호출한다', async () => {
		const { leaf } = createMockLeaf();
		const discardStudioDraft = vi.fn().mockResolvedValue(undefined);
		const mockManager = {
			cancelRecording: vi.fn(),
			syncStudioVisibility: vi.fn(),
			setStudioMemo: vi.fn(),
			setCaptionsEnabled: vi.fn(),
			setTemplateId: vi.fn(),
			startRecording: vi.fn(),
			pauseRecording: vi.fn(),
			resumeRecording: vi.fn(),
			stopAndProcess: vi.fn(),
			openAudioFilePicker: vi.fn(),
			transcribeVaultFile: vi.fn(),
			transcribeUploadedFile: vi.fn(),
			saveStudioDraft: vi.fn(),
			discardStudioDraft,
			dismissError: vi.fn(),
			dismissPendingBanner: vi.fn(),
			recoverUnfinishedSession: vi.fn(),
			saveUnfinishedSessionOnly: vi.fn(),
			discardUnfinishedSession: vi.fn(),
			processAllPendingItems: vi.fn(),
			processPendingItem: vi.fn(),
		};

		const plugin = {
			manifest: { id: 'lumina' },
			settings: JSON.parse(JSON.stringify(DEFAULT_SETTINGS)),
			app: {
				vault: {
					configDir: '',
					getFiles: () => [],
					getMarkdownFiles: () => [],
					getAllLoadedFiles: () => [],
					getAbstractFileByPath: () => null,
					adapter: { exists: vi.fn().mockResolvedValue(false), read: vi.fn().mockResolvedValue('') },
				},
				workspace: {
					getLeavesOfType: vi.fn(() => [leaf]),
				},
			},
			voiceNoteManager: mockManager,
			ensureVoiceNoteManager: vi.fn().mockResolvedValue(mockManager),
		} as unknown as LuminaPlugin;

		patchVoiceState({
			status: 'review',
			sessionMode: 'studio-draft',
			draft: {
				rawTranscript: '테스트 원문',
				segments: [{ startSec: 0, endSec: 2, text: '테스트 원문' }],
				formattedBody: '## 요약\n- 테스트',
				frontmatter: null,
				templateId: 'clean',
				userMemoSnapshot: '',
				pendingAudioBlob: null,
				pendingAudioFilename: null,
				existingAudioVaultPath: null,
				potentialWikiLinkCount: 0,
			},
		});

		const view = createView(leaf, plugin);
		await view.onOpen();

		const deleteBtn = view.contentEl.querySelector<HTMLButtonElement>('.lumina-vs-act-btn.is-danger');
		expect(deleteBtn).not.toBeNull();
		expect(deleteBtn?.textContent?.trim()).toBe(t('common.delete'));

		// 1차 클릭: 확인 상태로 전환 (아직 폐기 미호출)
		deleteBtn?.click();
		await Promise.resolve();
		expect(discardStudioDraft).not.toHaveBeenCalled();
		expect(deleteBtn?.textContent?.trim()).toBe(t('voiceNote.studio.confirmDiscardBtn'));
		expect(deleteBtn?.classList.contains('is-confirming')).toBe(true);

		// 2차 클릭: 실제 초안 삭제 실행
		deleteBtn?.click();
		await Promise.resolve();
		expect(discardStudioDraft).toHaveBeenCalledTimes(1);

		await view.onClose();
	});

	it('녹음 중 실시간 자막 토글은 우측 자막 카드 헤더에 배치되며 토글 시 manager.setCaptionsEnabled를 호출한다', async () => {
		const { leaf } = createMockLeaf();
		const setCaptionsEnabled = vi.fn();
		const mockManager = {
			cancelRecording: vi.fn(),
			syncStudioVisibility: vi.fn(),
			setStudioMemo: vi.fn(),
			setCaptionsEnabled,
			setTemplateId: vi.fn(),
			startRecording: vi.fn(),
			pauseRecording: vi.fn(),
			resumeRecording: vi.fn(),
			stopAndProcess: vi.fn(),
			openAudioFilePicker: vi.fn(),
			transcribeVaultFile: vi.fn(),
			transcribeUploadedFile: vi.fn(),
			saveStudioDraft: vi.fn(),
			discardStudioDraft: vi.fn(),
			dismissError: vi.fn(),
			dismissPendingBanner: vi.fn(),
			recoverUnfinishedSession: vi.fn(),
			saveUnfinishedSessionOnly: vi.fn(),
			discardUnfinishedSession: vi.fn(),
			processAllPendingItems: vi.fn(),
			processPendingItem: vi.fn(),
		};

		const plugin = {
			manifest: { id: 'lumina' },
			settings: JSON.parse(JSON.stringify(DEFAULT_SETTINGS)),
			app: {
				vault: {
					configDir: '',
					getFiles: () => [],
					getMarkdownFiles: () => [],
					getAllLoadedFiles: () => [],
					getAbstractFileByPath: () => null,
					adapter: { exists: vi.fn().mockResolvedValue(false), read: vi.fn().mockResolvedValue('') },
				},
				workspace: {
					getLeavesOfType: vi.fn(() => [leaf]),
				},
			},
			voiceNoteManager: mockManager,
			ensureVoiceNoteManager: vi.fn().mockResolvedValue(mockManager),
		} as unknown as LuminaPlugin;

		patchVoiceState({
			status: 'recording',
			sessionMode: 'studio-draft',
			captionsEnabled: false,
		});

		const view = createView(leaf, plugin);
		await view.onOpen();

		// 좌측 카드에는 원본 전사 토글 1개만 존재
		const leftToggles = view.contentEl.querySelectorAll('.lumina-vs-left .lumina-vs-toggle');
		expect(leftToggles).toHaveLength(1);
		expect(leftToggles[0].textContent?.trim()).toBe(t('voiceNote.studio.toggleRawTranscript'));
		expect(leftToggles[0].getAttribute('title')).toBe(t('voiceNote.settings.includeRawTranscript.desc'));

		// 우측 자막 카드 헤더에 실시간 자막 토글이 존재
		const captionCheckbox = view.contentEl.querySelector<HTMLInputElement>(
			'.lumina-vs-ws-head .lumina-vs-caption-toggle input[type="checkbox"]',
		);
		expect(captionCheckbox).not.toBeNull();
		expect(captionCheckbox?.checked).toBe(false);

		if (captionCheckbox) {
			captionCheckbox.checked = true;
			captionCheckbox.dispatchEvent(new Event('change', { bubbles: true }));
		}
		expect(setCaptionsEnabled).toHaveBeenCalledWith(true);

		await view.onClose();
	});

	it('새 노트 저장 폴더는 BatchFolderSelect로 볼트 폴더를 선택·초기화·직접입력할 수 있고 설정과 경로 미리보기에 반영된다', async () => {
		const { leaf } = createMockLeaf();
		const saveSettings = vi.fn().mockResolvedValue(undefined);
		const mockManager = {
			cancelRecording: vi.fn(),
			syncStudioVisibility: vi.fn(),
			setStudioMemo: vi.fn(),
			setCaptionsEnabled: vi.fn(),
			setTemplateId: vi.fn(),
			startRecording: vi.fn(),
			pauseRecording: vi.fn(),
			resumeRecording: vi.fn(),
			stopAndProcess: vi.fn(),
			openAudioFilePicker: vi.fn(),
			transcribeVaultFile: vi.fn(),
			transcribeUploadedFile: vi.fn(),
			saveStudioDraft: vi.fn(),
			discardStudioDraft: vi.fn(),
			dismissError: vi.fn(),
			dismissPendingBanner: vi.fn(),
			recoverUnfinishedSession: vi.fn(),
			saveUnfinishedSessionOnly: vi.fn(),
			discardUnfinishedSession: vi.fn(),
			processAllPendingItems: vi.fn(),
			processPendingItem: vi.fn(),
		};

		const settings = JSON.parse(JSON.stringify(DEFAULT_SETTINGS)) as LuminaPlugin['settings'];
		const plugin = {
			manifest: { id: 'lumina' },
			settings,
			saveSettings,
			app: {
				vault: {
					configDir: '',
					getFiles: () => [],
					getMarkdownFiles: () => [],
					getAllLoadedFiles: () => [
						{ path: 'Inbox/Voice', children: [] },
						{ path: 'Projects/Meetings', children: [] },
					],
					getAbstractFileByPath: () => null,
					adapter: { exists: vi.fn().mockResolvedValue(false), read: vi.fn().mockResolvedValue('') },
				},
				workspace: {
					getLeavesOfType: vi.fn(() => [leaf]),
				},
			},
			voiceNoteManager: mockManager,
			ensureVoiceNoteManager: vi.fn().mockResolvedValue(mockManager),
		} as unknown as LuminaPlugin;

		patchVoiceState({
			status: 'idle',
			studioSaveMode: 'new-note',
			studioNoteTitle: '테스트 메모',
		});

		const view = createView(leaf, plugin);
		document.body.appendChild(view.contentEl);
		try {
			await view.onOpen();

			const folderRoot = view.contentEl.querySelector('.lumina-folder-select');
			expect(folderRoot).not.toBeNull();
			const folderInput = folderRoot?.querySelector<HTMLInputElement>('input#lumina-vs-folder');
			expect(folderInput).not.toBeNull();

			// 1) 드롭다운을 열어 볼트 폴더 선택 -> 설정 저장 & 경로 미리보기 갱신
			folderInput?.click();
			flushSync();
			const options = Array.from(document.body.querySelectorAll<HTMLButtonElement>('[role="option"]'));
			expect(options.map((el) => el.textContent?.trim())).toEqual([
				'Inbox/Voice',
				'Projects/Meetings',
			]);

			options[1]?.click();
			flushSync();
			expect(plugin.settings.voiceNote?.noteFolder).toBe('Projects/Meetings');
			expect(saveSettings).toHaveBeenCalledTimes(1);
			expect(view.contentEl.querySelector('.lumina-vs-path-row')?.textContent).toContain(
				'Projects/Meetings/테스트 메모.md',
			);

			// 2) Clear 버튼 클릭 -> 볼트 루트('')로 초기화 저장
			const clearBtn = folderRoot?.querySelector<HTMLButtonElement>('button[aria-label="Clear"]');
			expect(clearBtn).not.toBeNull();
			clearBtn?.click();
			flushSync();
			expect(plugin.settings.voiceNote?.noteFolder).toBe('');
			expect(saveSettings).toHaveBeenCalledTimes(2);

			// 3) 새 폴더 경로 직접 입력 후 blur -> 설정 저장
			if (folderInput) {
				folderInput.value = 'Archive/AudioNotes';
				folderInput.dispatchEvent(new Event('input', { bubbles: true }));
				folderInput.dispatchEvent(new FocusEvent('blur'));
			}
			flushSync();
			expect(plugin.settings.voiceNote?.noteFolder).toBe('Archive/AudioNotes');
			expect(saveSettings).toHaveBeenCalledTimes(3);
		} finally {
			await view.onClose();
			view.contentEl.remove();
		}
	});
});
