/** @vitest-environment jsdom */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';
import { MarkdownRenderer, Platform, TFile, type App, type WorkspaceLeaf } from 'obsidian';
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
import * as clipboardUtils from '../../../shared/utils/clipboardUtils';
import { VaultMarkdownSuggestModal } from '../../../shared/utils/vaultMarkdownSuggestModal';
import VoicePostActionBar from '../ui/VoicePostActionBar.svelte';
import VoiceRecorderPill from '../ui/VoiceRecorderPill.svelte';
import { VoiceStudioView } from '../ui/VoiceStudioView';
import { VoiceOverlayController } from '../voiceOverlayController';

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
		expect(rows[0].textContent).toContain('Projects/2026/WeeklyMeetings/아주_긴_주간_제품_기획_회의록_요약_노트.md');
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
				'Projects/Meetings/테스트_메모.md',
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

	it('Pro에서 커스텀 템플릿 선택 시 경로 미지정 경고를 표시하고 스타터 생성 후 원문·렌더링 전환 및 파일 열기 버튼을 노출한다', async () => {
		const { leaf } = createMockLeaf();
		const saveSettings = vi.fn().mockResolvedValue(undefined);
		const setTemplateId = vi.fn((tpl: 'clean' | 'meeting' | 'verbatim' | 'daily-journal' | 'custom') => {
			patchVoiceState({ templateId: tpl });
		});
		const mockManager = {
			cancelRecording: vi.fn(),
			syncStudioVisibility: vi.fn(),
			setStudioMemo: vi.fn(),
			setCaptionsEnabled: vi.fn(),
			setTemplateId,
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

		const files = new Map<string, { file: TFile; content: string }>();
		const openFile = vi.fn().mockResolvedValue(undefined);
		const getLeaf = vi.fn(() => ({ openFile }));
		const plugin = {
			manifest: { id: 'lumina' },
			settings: JSON.parse(JSON.stringify(DEFAULT_SETTINGS)),
			saveSettings,
			app: {
				vault: {
					configDir: '.obsidian',
					getFiles: () => Array.from(files.values()).map((x) => x.file),
					getMarkdownFiles: () => Array.from(files.values()).map((x) => x.file),
					getAllLoadedFiles: () => [],
					getAbstractFileByPath: (p: string) => files.get(p)?.file ?? null,
					read: vi.fn(async (f: TFile) => files.get(f.path)?.content ?? ''),
					createFolder: vi.fn().mockResolvedValue(undefined),
					create: vi.fn(async (p: string, content: string) => {
						const f = new TFile();
						f.path = p;
						f.extension = 'md';
						files.set(p, { file: f, content });
						return f;
					}),
					adapter: { exists: vi.fn().mockResolvedValue(false), read: vi.fn().mockResolvedValue('') },
				},
				workspace: {
					getLeavesOfType: vi.fn(() => [leaf]),
					getLeaf,
				},
			},
			voiceNoteManager: mockManager,
			ensureVoiceNoteManager: vi.fn().mockResolvedValue(mockManager),
		} as unknown as LuminaPlugin;

		patchVoiceState({ status: 'idle', templateId: 'custom' });

		const view = createView(leaf, plugin);
		document.body.appendChild(view.contentEl);
		try {
			await view.onOpen();
			await Promise.resolve();
			await Promise.resolve();
			flushSync();

			// 좌측 커스텀 바 + 경로 미지정 경고 배너 표시
			const warn = view.contentEl.querySelector('.lumina-vs-custom-tpl-warn');
			expect(warn?.textContent).toContain(t('voiceNote.customTemplate.errorMissing'));

			// 우측 스타터 생성 버튼 클릭 -> 파일 생성 + customTemplatePath 저장
			const starterBtn = Array.from(
				view.contentEl.querySelectorAll<HTMLButtonElement>('.lumina-vs-tpl-preview__banner button'),
			).find((btn) => btn.textContent?.includes(t('voiceNote.customTemplate.createStarterBtn')));
			expect(starterBtn).toBeDefined();
			starterBtn?.click();

			// 비동기 파일 생성·저장·미리보기 모델 로드 완료 대기
			await vi.waitFor(() => {
				expect(plugin.settings.voiceNote?.customTemplatePath).toBe(
					'Templates/VoiceNote/lumina_voice.md',
				);
			});
			await vi.waitFor(() => {
				flushSync();
				expect(
					Array.from(
						view.contentEl.querySelectorAll<HTMLButtonElement>(
							'.lumina-vs-tpl-preview__head-actions button',
						),
					).some((btn) => btn.textContent?.includes(t('common.openFile'))),
				).toBe(true);
			});
			expect(view.contentEl.querySelector('.lumina-vs-custom-tpl-warn')).toBeNull();

			// 원문 보기 전환 시 인라인 편집기(textarea)에 실제 템플릿 원문 표시
			const sourceBtn = Array.from(
				view.contentEl.querySelectorAll<HTMLButtonElement>('.lumina-vs-tpl-preview__mode-btn'),
			).find((btn) => btn.textContent?.trim() === t('voiceNote.customTemplate.sourceViewBtn'));
			expect(sourceBtn).toBeDefined();
			sourceBtn?.click();
			flushSync();
			const editorEl = view.contentEl.querySelector<HTMLTextAreaElement>(
				'.lumina-vs-tpl-preview__editor',
			);
			expect(editorEl).not.toBeNull();
			expect(editorEl?.value).toContain('{{summary}}');

			// 파일 열기 버튼 클릭 시 새 탭(tab)으로 해당 .md 파일 오픈
			const openBtn = Array.from(
				view.contentEl.querySelectorAll<HTMLButtonElement>('.lumina-vs-tpl-preview__head-actions button'),
			).find((btn) => btn.textContent?.includes(t('common.openFile')));
			expect(openBtn).toBeDefined();
			openBtn?.click();
			await Promise.resolve();
			expect(getLeaf).toHaveBeenCalledWith('tab');
			expect(openFile).toHaveBeenCalledTimes(1);

			// 경로 입력칸은 전체 경로 title을 제공해 긴 경로도 확인 가능
			const pathInput = view.contentEl.querySelector<HTMLInputElement>('#lumina-vs-custom-tpl-input');
			expect(pathInput?.title).toBe('Templates/VoiceNote/lumina_voice.md');
		} finally {
			await view.onClose();
			view.contentEl.remove();
		}
	});

	it('무료 사용자가 커스텀 칩을 클릭하면 voiceStore.templateId를 유지한 채 우측에 Pro 잠금 미리보기 배너를 표시한다', async () => {
		resetEntitlementState();
		setReleasedFeatures(['voice-note']);
		const { leaf } = createMockLeaf();
		const setTemplateId = vi.fn();
		const mockManager = {
			cancelRecording: vi.fn(),
			syncStudioVisibility: vi.fn(),
			setStudioMemo: vi.fn(),
			setCaptionsEnabled: vi.fn(),
			setTemplateId,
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
					configDir: '.obsidian',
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

		patchVoiceState({ status: 'idle', templateId: 'clean' });

		const view = createView(leaf, plugin);
		document.body.appendChild(view.contentEl);
		try {
			await view.onOpen();
			const customChip = Array.from(
				view.contentEl.querySelectorAll<HTMLButtonElement>('.lumina-vs-tpl-chip'),
			).find((btn) => btn.textContent?.includes(t('voiceNote.templates.custom')));
			expect(customChip).toBeDefined();

			customChip?.click();
			flushSync();

			// 실제 녹음 템플릿 스토어는 변경되지 않고 우측에 Pro 잠금 미리보기 배너 노출
			expect(setTemplateId).not.toHaveBeenCalled();
			expect(getVoiceState().templateId).toBe('clean');
			expect(view.contentEl.querySelector('.lumina-vs-custom-tpl-bar')).toBeNull();
			expect(view.contentEl.querySelector('.lumina-vs-tpl-preview__banner.is-pro')?.textContent).toContain(
				t('voiceNote.customTemplate.lockedProNotice'),
			);
		} finally {
			await view.onClose();
			view.contentEl.remove();
		}
	});

	it('초안 검토 중 커스텀 템플릿 경로가 비어 있을 때 드롭다운에서 커스텀을 고르면 파일 선택 모달을 열고 선택 후 재정리한다', async () => {
		const { leaf } = createMockLeaf();
		const saveSettings = vi.fn().mockResolvedValue(undefined);
		const reprocessWithTemplate = vi.fn().mockResolvedValue(undefined);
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
			reprocessWithTemplate,
			dismissError: vi.fn(),
			dismissPendingBanner: vi.fn(),
			recoverUnfinishedSession: vi.fn(),
			saveUnfinishedSessionOnly: vi.fn(),
			discardUnfinishedSession: vi.fn(),
			processAllPendingItems: vi.fn(),
			processPendingItem: vi.fn(),
		};

		const pickedFile = new TFile();
		pickedFile.path = 'Templates/VoiceNote/Picked.md';
		pickedFile.extension = 'md';

		let openedModal: VaultMarkdownSuggestModal | null = null;
		vi.spyOn(VaultMarkdownSuggestModal.prototype, 'open').mockImplementation(function (
			this: VaultMarkdownSuggestModal,
		) {
			openedModal = this;
		});

		const plugin = {
			manifest: { id: 'lumina' },
			settings: JSON.parse(JSON.stringify(DEFAULT_SETTINGS)),
			saveSettings,
			app: {
				vault: {
					configDir: '.obsidian',
					getFiles: () => [pickedFile],
					getMarkdownFiles: () => [pickedFile],
					getAllLoadedFiles: () => [],
					getAbstractFileByPath: (p: string) => (p === pickedFile.path ? pickedFile : null),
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
		document.body.appendChild(view.contentEl);
		try {
			await view.onOpen();
			const selectEl = view.contentEl.querySelector<HTMLSelectElement>('.lumina-vs-act-select');
			expect(selectEl).not.toBeNull();
			if (selectEl) {
				selectEl.value = 'custom';
				selectEl.dispatchEvent(new Event('change', { bubbles: true }));
			}

			// 모달이 열리고 선택 전에는 재정리가 실행되지 않음 + 드롭다운은 직전 값(clean) 유지
			expect(openedModal).not.toBeNull();
			expect(reprocessWithTemplate).not.toHaveBeenCalled();
			expect(selectEl?.value).toBe('clean');

			// 모달에서 파일 선택 시 설정 저장 후 custom으로 재정리 호출
			(openedModal as unknown as VaultMarkdownSuggestModal).onChooseItem(pickedFile);
			await Promise.resolve();
			await Promise.resolve();

			expect(plugin.settings.voiceNote?.customTemplatePath).toBe('Templates/VoiceNote/Picked.md');
			expect(reprocessWithTemplate).toHaveBeenCalledWith('custom');
		} finally {
			await view.onClose();
			view.contentEl.remove();
		}
	});

	it('내장 Local Whisper 활성 시 스튜디오에 음성 언어 선택기를 노출하고 프리셋·직접입력은 localWhisperLanguage만 저장하며 클라우드 STT에서는 숨긴다', async () => {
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

		// 1) Local Whisper 활성(클라우드 STT 없음) -> 드롭다운 노출 및 프리셋/직접입력 저장 확인
		const localSettings = JSON.parse(JSON.stringify(DEFAULT_SETTINGS)) as LuminaPlugin['settings'];
		const localPlugin = {
			manifest: { id: 'lumina' },
			settings: localSettings,
			saveSettings,
			app: {
				vault: {
					configDir: '.obsidian',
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

		const view = createView(leaf, localPlugin);
		document.body.appendChild(view.contentEl);
		try {
			await view.onOpen();
			const dropHintEl = view.contentEl.querySelector<HTMLElement>('.lumina-vs-drop-hint');
			expect(dropHintEl?.textContent?.trim()).toBe(t('voiceNote.studio.dropHint'));
			expect(dropHintEl?.getAttribute('title')).toContain('.m4a');
			expect(dropHintEl?.getAttribute('title')).toContain('.mp3');

			const localLangHintEl = view.contentEl.querySelector<HTMLElement>('.lumina-vs-local-lang__hint');
			expect(localLangHintEl?.textContent?.trim()).toBe(t('voiceNote.studio.localLangHint'));
			expect(localLangHintEl?.getAttribute('title')).toBe(t('voiceNote.studio.localLangHint'));

			const langSelect = view.contentEl.querySelector<HTMLSelectElement>(
				'#lumina-vs-local-lang-select',
			);
			expect(langSelect).not.toBeNull();

			// 유럽권 프리셋(nl) 선택 -> localWhisperLanguage만 저장, 클라우드 language 미변경
			if (langSelect) {
				langSelect.value = 'nl';
				langSelect.dispatchEvent(new Event('change', { bubbles: true }));
			}
			await Promise.resolve();
			flushSync();
			expect(localPlugin.settings.voiceNote?.localWhisperLanguage).toBe('nl');
			expect(localPlugin.settings.voiceNote?.language).toBeUndefined();
			expect(view.contentEl.querySelector('.lumina-voice-chip__text')?.textContent).toContain('nl');

			// 직접 입력 선택 후 소수 언어 ISO 코드(sl) 입력 및 blur 저장
			if (langSelect) {
				langSelect.value = '__custom__';
				langSelect.dispatchEvent(new Event('change', { bubbles: true }));
			}
			flushSync();
			const customInput = view.contentEl.querySelector<HTMLInputElement>(
				'#lumina-vs-local-lang-custom',
			);
			expect(customInput).not.toBeNull();
			if (customInput) {
				customInput.value = 'SL';
				customInput.dispatchEvent(new Event('input', { bubbles: true }));
				customInput.dispatchEvent(new FocusEvent('blur'));
			}
			await Promise.resolve();
			flushSync();
			expect(localPlugin.settings.voiceNote?.localWhisperLanguage).toBe('sl');
		} finally {
			await view.onClose();
			view.contentEl.remove();
		}

		// 2) 클라우드 STT(Groq) 활성 -> 로컬 언어 선택기 숨김
		settingsStore.set(null);
		const cloudSettings = JSON.parse(JSON.stringify(DEFAULT_SETTINGS)) as LuminaPlugin['settings'];
		cloudSettings.connections.providers = [
			{
				id: 'groq-1',
				type: 'groq',
				credential: 'gsk-test',
				availableModels: ['llama-3.3-70b-versatile'],
				isVerified: true,
			},
		];
		const cloudPlugin = {
			...localPlugin,
			settings: cloudSettings,
		} as unknown as LuminaPlugin;
		const cloudView = createView(leaf, cloudPlugin);
		document.body.appendChild(cloudView.contentEl);
		try {
			await cloudView.onOpen();
			expect(cloudView.contentEl.querySelector('#lumina-vs-local-lang-select')).toBeNull();
		} finally {
			await cloudView.onClose();
			cloudView.contentEl.remove();
		}
	});

	it('세션 상태(recording/paused/processing/review)에 따라 로컬 언어·템플릿·저장 위치 잠금 정책을 정확히 적용한다', async () => {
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

		const plugin = {
			manifest: { id: 'lumina' },
			settings: JSON.parse(JSON.stringify(DEFAULT_SETTINGS)),
			app: {
				vault: {
					configDir: '.obsidian',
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

		const view = createView(leaf, plugin);
		document.body.appendChild(view.contentEl);
		try {
			patchVoiceState({ status: 'recording', sessionMode: 'studio-draft', templateId: 'custom' });
			await view.onOpen();

			const getControls = () => ({
				localLang: view.contentEl.querySelector<HTMLSelectElement>('#lumina-vs-local-lang-select'),
				tplChip: view.contentEl.querySelector<HTMLButtonElement>('.lumina-vs-tpl-chip'),
				customPathInput: view.contentEl.querySelector<HTMLInputElement>('#lumina-vs-custom-tpl-input'),
				saveTab: view.contentEl.querySelector<HTMLButtonElement>('.lumina-vs-segment__btn'),
				folderInput: view.contentEl.querySelector<HTMLInputElement>('#lumina-vs-folder'),
				titleInput: view.contentEl.querySelector<HTMLInputElement>('#lumina-vs-title'),
				rawToggle: view.contentEl.querySelector<HTMLInputElement>('.lumina-vs-toggle input'),
			});

			// 1) recording / paused: 로컬 언어만 잠금, 템플릿·저장 위치는 허용
			for (const st of ['recording', 'paused'] as const) {
				patchVoiceState({ status: st });
				flushSync();
				const c = getControls();
				expect(c.localLang?.disabled).toBe(true);
				expect(c.tplChip?.disabled).toBe(false);
				expect(c.customPathInput?.disabled).toBe(false);
				expect(c.saveTab?.disabled).toBe(false);
				expect(c.folderInput?.disabled).toBe(false);
				expect(c.titleInput?.disabled).toBe(false);
				expect(c.rawToggle?.disabled).toBe(false);
			}

			// 2) transcribing / processing: 좌측 설정 전체 잠금
			for (const st of ['transcribing', 'processing'] as const) {
				patchVoiceState({ status: st });
				flushSync();
				const c = getControls();
				expect(c.localLang?.disabled).toBe(true);
				expect(c.tplChip?.disabled).toBe(true);
				expect(c.customPathInput?.disabled).toBe(true);
				expect(c.saveTab?.disabled).toBe(true);
				expect(c.folderInput?.disabled).toBe(true);
				expect(c.titleInput?.disabled).toBe(true);
				expect(c.rawToggle?.disabled).toBe(true);
			}

			// 3) review(초안 검토): 로컬 언어·좌측 템플릿/커스텀 경로 잠금, 저장 위치·제목·원본 토글은 허용
			patchVoiceState({
				status: 'review',
				draft: {
					rawTranscript: '원문',
					segments: [],
					formattedBody: '## 요약',
					frontmatter: null,
					templateId: 'custom',
					userMemoSnapshot: '',
					pendingAudioBlob: null,
					pendingAudioFilename: null,
					existingAudioVaultPath: null,
					potentialWikiLinkCount: 0,
				},
			});
			flushSync();
			const reviewControls = getControls();
			expect(reviewControls.localLang?.disabled).toBe(true);
			expect(reviewControls.tplChip?.disabled).toBe(true);
			expect(reviewControls.customPathInput?.disabled).toBe(true);
			expect(reviewControls.saveTab?.disabled).toBe(false);
			expect(reviewControls.folderInput?.disabled).toBe(false);
			expect(reviewControls.titleInput?.disabled).toBe(false);
			expect(reviewControls.rawToggle?.disabled).toBe(false);
		} finally {
			await view.onClose();
			view.contentEl.remove();
		}
	});

	it('볼트 탐색기에서 드래그한 .webm 파일과 패널 전체 드롭·외부 OS 드롭을 모두 스튜디오 초안으로 변환한다', async () => {
		const { leaf } = createMockLeaf();
		const webmFile = new TFile();
		webmFile.path = 'Attachments/Voice/recording_2026.webm';
		webmFile.name = 'recording_2026.webm';
		webmFile.basename = 'recording_2026';
		webmFile.extension = 'webm';

		const mdFile = new TFile();
		mdFile.path = 'Notes/memo.md';
		mdFile.name = 'memo.md';
		mdFile.basename = 'memo';
		mdFile.extension = 'md';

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

		const dragManager: { draggable?: unknown } = {
			draggable: { type: 'file', file: webmFile },
		};
		const byPath = new Map<string, TFile>([
			[webmFile.path, webmFile],
			[mdFile.path, mdFile],
		]);
		const plugin = {
			manifest: { id: 'lumina' },
			settings: JSON.parse(JSON.stringify(DEFAULT_SETTINGS)),
			app: {
				dragManager,
				vault: {
					configDir: '.obsidian',
					getFiles: () => [webmFile, mdFile],
					getMarkdownFiles: () => [mdFile],
					getAllLoadedFiles: () => [webmFile, mdFile],
					getAbstractFileByPath: (p: string) => byPath.get(p) ?? null,
					adapter: { exists: vi.fn().mockResolvedValue(false), read: vi.fn().mockResolvedValue('') },
				},
				metadataCache: {
					getFirstLinkpathDest: () => null,
				},
				workspace: {
					getLeavesOfType: vi.fn(() => [leaf]),
				},
			},
			voiceNoteManager: mockManager,
			ensureVoiceNoteManager: vi.fn().mockResolvedValue(mockManager),
		} as unknown as LuminaPlugin;

		const view = createView(leaf, plugin);
		document.body.appendChild(view.contentEl);
		try {
			await view.onOpen();

			const inputCard = view.contentEl.querySelector<HTMLElement>('section.lumina-vs-card');
			const studioRoot = view.contentEl.querySelector<HTMLElement>('.lumina-voice-studio');
			expect(inputCard).not.toBeNull();
			expect(studioRoot).not.toBeNull();

			// 1) 볼트 탐색기 dragManager.draggable을 통한 .webm 드롭 -> transcribeVaultFile 1회 호출
			const vaultDropEvent = new Event('drop', { bubbles: true, cancelable: true });
			Object.defineProperty(vaultDropEvent, 'dataTransfer', {
				value: { files: [], types: ['text/plain'], getData: () => '' },
			});
			inputCard?.dispatchEvent(vaultDropEvent);
			expect(mockManager.transcribeVaultFile).toHaveBeenCalledTimes(1);
			expect(mockManager.transcribeVaultFile).toHaveBeenCalledWith(webmFile, {
				sessionMode: 'studio-draft',
			});

			// 2) dragManager가 비어 있어도 obsidian:// URI로 패널 어디에나 드롭 -> transcribeVaultFile 호출
			dragManager.draggable = null;
			const uriDropEvent = new Event('drop', { bubbles: true, cancelable: true });
			Object.defineProperty(uriDropEvent, 'dataTransfer', {
				value: {
					files: [],
					types: ['text/plain'],
					getData: (type: string) =>
						type === 'text/plain'
							? 'obsidian://open?vault=Test&file=Attachments%2FVoice%2Frecording_2026.webm'
							: '',
				},
			});
			studioRoot?.dispatchEvent(uriDropEvent);
			expect(mockManager.transcribeVaultFile).toHaveBeenCalledTimes(2);

			// 3) OS 외부 .webm 파일(video/webm MIME) 드롭 -> transcribeUploadedFile 호출
			const externalWebm = new File(['audio'], 'external.webm', { type: 'video/webm' });
			const externalDropEvent = new Event('drop', { bubbles: true, cancelable: true });
			Object.defineProperty(externalDropEvent, 'dataTransfer', {
				value: { files: [externalWebm], types: ['Files'], getData: () => '' },
			});
			inputCard?.dispatchEvent(externalDropEvent);
			expect(mockManager.transcribeUploadedFile).toHaveBeenCalledTimes(1);
			expect(mockManager.transcribeUploadedFile).toHaveBeenCalledWith(externalWebm, {
				sessionMode: 'studio-draft',
			});

			// 4) 미지원(.md) 볼트 파일 드롭 -> 변환 호출 안 함
			dragManager.draggable = { type: 'file', file: mdFile };
			const mdDropEvent = new Event('drop', { bubbles: true, cancelable: true });
			Object.defineProperty(mdDropEvent, 'dataTransfer', {
				value: { files: [], types: ['text/plain'], getData: () => '' },
			});
			inputCard?.dispatchEvent(mdDropEvent);
			expect(mockManager.transcribeVaultFile).toHaveBeenCalledTimes(2);
			expect(mockManager.transcribeUploadedFile).toHaveBeenCalledTimes(1);
		} finally {
			await view.onClose();
			view.contentEl.remove();
		}
	});

	it('onOpen의 ensureVoiceNoteManager 대기 중 onClose가 먼저 호출되면 컴포넌트를 마운트하지 않고 리스너를 누수하지 않는다', async () => {
		const { leaf } = createMockLeaf();
		const syncStudioVisibility = vi.fn();
		const mockManager = {
			cancelRecording: vi.fn(),
			syncStudioVisibility,
		};
		const deferredManager: { resolve?: (m: unknown) => void } = {};
		const ensureVoiceNoteManager = vi.fn(
			() =>
				new Promise((resolve) => {
					deferredManager.resolve = resolve;
				}),
		);
		const onSpy = vi.fn();
		const offrefSpy = vi.fn();
		const plugin = {
			manifest: { id: 'lumina' },
			settings: JSON.parse(JSON.stringify(DEFAULT_SETTINGS)),
			app: {
				vault: {
					configDir: '.obsidian',
					on: onSpy,
					offref: offrefSpy,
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
			voiceNoteManager: null,
			ensureVoiceNoteManager,
		} as unknown as LuminaPlugin;

		const view = createView(leaf, plugin);
		const openPromise = view.onOpen();
		await view.onClose();
		deferredManager.resolve?.(mockManager);
		await openPromise;

		expect(view.contentEl.querySelector('.lumina-voice-studio')).toBeNull();
		expect(onSpy).not.toHaveBeenCalled();
		expect(syncStudioVisibility).not.toHaveBeenCalled();
	});

	it('스튜디오 탭 이탈(isStudioVisible=false) 상태에서 미저장 draft가 있으면 VoiceRecorderPill에 복귀 배너를 노출하고 클릭 시 openStudioView를 호출한다', async () => {
		const openStudioView = vi.fn().mockResolvedValue(undefined);
		const mockManager = {
			openStudioView,
		} as unknown as import('../voiceManager').VoiceNoteManager;

		const target = document.createElement('div');
		document.body.appendChild(target);
		patchVoiceState({
			status: 'review',
			sessionMode: 'studio-draft',
			isStudioVisible: false,
			draft: {
				rawTranscript: '미저장 원문',
				segments: [],
				formattedBody: '## 요약',
				frontmatter: null,
				templateId: 'clean',
				userMemoSnapshot: '',
				pendingAudioBlob: null,
				pendingAudioFilename: null,
				existingAudioVaultPath: null,
				potentialWikiLinkCount: 0,
			},
		});

		const comp = mount(VoiceRecorderPill, {
			target,
			props: { manager: mockManager },
		});
		try {
			flushSync();
			const banner = target.querySelector('.lumina-voice-pill--recovery');
			expect(banner).not.toBeNull();
			expect(banner?.textContent).toContain(t('voiceNote.studio.unsavedDraftFloatingPrompt'));

			const returnBtn = target.querySelector<HTMLButtonElement>(
				'button[data-voice-action="return-to-studio"]',
			);
			expect(returnBtn).not.toBeNull();
			returnBtn?.click();
			expect(openStudioView).toHaveBeenCalledTimes(1);
		} finally {
			await unmount(comp);
			target.remove();
		}
	});

	it('onOpen은 syncInitialStudioPreferences를 마운트 전에 호출하고, 볼트 오디오 초안 중복 플레이어 및 무료 verbatim 원문만 남기기 버튼을 숨긴다', async () => {
		const { leaf } = createMockLeaf();
		const syncInitialStudioPreferences = vi.fn();
		const mockManager = {
			cancelRecording: vi.fn(),
			syncStudioVisibility: vi.fn(),
			syncInitialStudioPreferences,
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
			replaceWithRawTranscriptOnly: vi.fn(),
			applyReview: vi.fn(),
			undoReview: vi.fn(),
			reprocessWithTemplate: vi.fn(),
		};

		const plugin = {
			manifest: { id: 'lumina' },
			settings: JSON.parse(JSON.stringify(DEFAULT_SETTINGS)),
			app: {
				vault: {
					configDir: '.obsidian',
					getFiles: () => [],
					getMarkdownFiles: () => [],
					getAllLoadedFiles: () => [],
					getAbstractFileByPath: () => null,
					adapter: {
						exists: vi.fn().mockResolvedValue(false),
						read: vi.fn().mockResolvedValue(''),
						getResourcePath: vi.fn((p: string) => `app://vault/${p}`),
					},
				},
				workspace: {
					getLeavesOfType: vi.fn(() => [leaf]),
				},
			},
			voiceNoteManager: mockManager,
			ensureVoiceNoteManager: vi.fn().mockResolvedValue(mockManager),
		} as unknown as LuminaPlugin;

		const view = createView(leaf, plugin);
		document.body.appendChild(view.contentEl);
		try {
			// 1) 일반 볼트 오디오 초안: 상단 미니 <audio>는 표시하고 본문 미리보기 내 중복 임베드 링크는 제외
			patchVoiceState({
				status: 'review',
				sessionMode: 'studio-draft',
				draft: {
					rawTranscript: '볼트 오디오 테스트',
					segments: [{ startSec: 0, endSec: 2, text: '볼트 오디오 테스트' }],
					formattedBody: '## 요약\n- 테스트',
					frontmatter: null,
					templateId: 'clean',
					userMemoSnapshot: '',
					pendingAudioBlob: null,
					pendingAudioFilename: null,
					existingAudioVaultPath: 'Recordings/sample.wav',
					potentialWikiLinkCount: 0,
				},
			});
			await view.onOpen();
			flushSync();

			expect(syncInitialStudioPreferences).toHaveBeenCalledTimes(1);
			expect(view.contentEl.querySelectorAll('.lumina-vs-audio-wrap audio')).toHaveLength(1);
			expect(view.contentEl.querySelector('.lumina-vs-preview-scroll')?.textContent ?? '').not.toContain(
				'![[Recordings/sample.wav]]',
			);

			// 2) 커스텀 템플릿 본문에 이미 ![[path]]가 포함된 경우 상단 미니 <audio>를 숨김
			patchVoiceState({
				draft: {
					rawTranscript: '커스텀 오디오 테스트',
					segments: [],
					formattedBody: '![[Recordings/sample.wav]]\n\n## 요약',
					frontmatter: null,
					templateId: 'custom',
					userMemoSnapshot: '',
					pendingAudioBlob: null,
					pendingAudioFilename: null,
					existingAudioVaultPath: 'Recordings/sample.wav',
					potentialWikiLinkCount: 0,
					suppressAudioEmbed: true,
				},
			});
			flushSync();
			expect(view.contentEl.querySelectorAll('.lumina-vs-audio-wrap audio')).toHaveLength(0);

			// 3) 무료 티어 + verbatim reviewResult 화면에서는 원문만 남기기 버튼 숨김
			resetEntitlementState();
			setReleasedFeatures(['voice-note']);
			patchVoiceState({
				status: 'review',
				sessionMode: 'quick-insert',
				draft: null,
				reviewResult: {
					targetFilePath: 'Notes/verbatim.md',
					rawTranscript: '받아쓰기 원문',
					segments: [],
					formattedMarkdown: '받아쓰기 원문',
					audioVaultPath: null,
					templateId: 'verbatim',
					userMemoSnapshot: '',
					createdNewFile: false,
				},
			});
			flushSync();
			const rawOnlyLabel = t('voiceNote.review.rawOnlyBtn');
			const actionTexts = Array.from(
				view.contentEl.querySelectorAll('.lumina-vs-action-bar button'),
			).map((b) => b.textContent?.trim());
			expect(actionTexts).not.toContain(rawOnlyLabel);
		} finally {
			await view.onClose();
			view.contentEl.remove();
		}
	});

	it('quick-insert 녹음 중 좌측 저장 대상 UI를 잠그고 실제 대상 경로를 표시하며 일반 텍스트 dragover 하이라이트를 막는다', async () => {
		const { leaf } = createMockLeaf();
		const saveUnfinishedSessionOnly = vi.fn().mockResolvedValue(undefined);
		const mockManager = {
			cancelRecording: vi.fn(),
			syncStudioVisibility: vi.fn(),
			syncInitialStudioPreferences: vi.fn(),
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
			saveUnfinishedSessionOnly,
			discardUnfinishedSession: vi.fn(),
			processAllPendingItems: vi.fn(),
			processPendingItem: vi.fn(),
			replaceWithRawTranscriptOnly: vi.fn(),
			applyReview: vi.fn(),
			undoReview: vi.fn(),
			reprocessWithTemplate: vi.fn(),
		};

		const plugin = {
			manifest: { id: 'lumina' },
			settings: JSON.parse(JSON.stringify(DEFAULT_SETTINGS)),
			app: {
				dragManager: { draggable: null },
				vault: {
					configDir: '.obsidian',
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

		const view = createView(leaf, plugin);
		document.body.appendChild(view.contentEl);
		try {
			// 1) quick-insert 녹음 중: 저장 대상 탭/제목 잠금, 실제 대상 표시, 원본 토글은 활성 유지
			patchVoiceState({
				status: 'recording',
				sessionMode: 'quick-insert',
				quickInsertTargetPath: 'Notes/Active.md',
				quickInsertOutputTarget: 'auto',
				studioSaveMode: 'new-note',
			});
			await view.onOpen();
			flushSync();

			const tabs = Array.from(
				view.contentEl.querySelectorAll<HTMLButtonElement>('.lumina-vs-segment__btn'),
			);
			expect(tabs.length).toBe(3);
			expect(tabs.every((btn) => btn.disabled)).toBe(true);
			// 마크다운 노트 대상 빠른 삽입 중에는 studioSaveMode='new-note'여도 '기존 노트 추가' 탭이 활성 표시되어야 함
			expect(tabs[0]?.classList.contains('is-active')).toBe(false);
			expect(tabs[1]?.classList.contains('is-active')).toBe(false);
			expect(tabs[2]?.classList.contains('is-active')).toBe(true);
			expect(tabs[2]?.getAttribute('aria-selected')).toBe('true');
			expect(view.contentEl.querySelector('.lumina-vs-target-picker__text')?.textContent?.trim()).toBe(
				'Notes/Active.md',
			);
			expect(view.contentEl.querySelector('.lumina-vs-quick-insert-hint')?.textContent).toContain(
				t('voiceNote.studio.quickInsertLockedHint'),
			);
			expect(view.contentEl.querySelector('.lumina-vs-path-preview')?.textContent).toContain(
				'Notes/Active.md',
			);
			const rawToggle = view.contentEl.querySelector<HTMLInputElement>(
				'.lumina-vs-toggles input[type="checkbox"]',
			);
			expect(rawToggle?.disabled).toBe(false);

			// 1-1) 데일리노트 대상 빠른 삽입 중에는 '데일리 노트' 탭이 활성 표시되어야 함
			patchVoiceState({
				quickInsertOutputTarget: 'daily-note',
				quickInsertTargetPath: null,
			});
			flushSync();
			expect(tabs[1]?.classList.contains('is-active')).toBe(true);
			expect(tabs[2]?.classList.contains('is-active')).toBe(false);

			// 1-2) 대상 노트 없는 자동 빠른 삽입 중에는 '새 노트' 탭이 활성 표시되어야 함
			patchVoiceState({
				quickInsertOutputTarget: 'auto',
				quickInsertTargetPath: null,
			});
			flushSync();
			expect(tabs[0]?.classList.contains('is-active')).toBe(true);
			expect(tabs[2]?.classList.contains('is-active')).toBe(false);

			// 2) status='error' + draft !== null + hasRecoverableSession=true -> 오류 배너에 재시도/오디오만 저장 비노출
			const draft = {
				rawTranscript: '보존할 초안',
				segments: [],
				formattedBody: '## 요약',
				frontmatter: null,
				templateId: 'clean' as const,
				userMemoSnapshot: '',
				pendingAudioBlob: null,
				pendingAudioFilename: null,
				existingAudioVaultPath: null,
				potentialWikiLinkCount: 0,
			};
			patchVoiceState({
				status: 'error',
				sessionMode: 'studio-draft',
				errorMessage: '429 Rate Limit',
				hasRecoverableSession: true,
				draft,
				isStudioVisible: true,
			});
			flushSync();
			const errorBannerBtns = Array.from(
				view.contentEl.querySelectorAll('.lumina-voice-banner.is-error button'),
			).map((b) => b.textContent?.trim());
			expect(errorBannerBtns).toEqual([t('common.close')]);

			// 2-1) 오류 + 초안 보존 상태: 우측 초안 카드 유지 & 좌측 템플릿 칩 잠금 유지
			expect(view.contentEl.querySelector('.lumina-vs-ws-badge')?.textContent).toContain(
				t('voiceNote.studio.unsavedBadge'),
			);
			const draftLockedTplChips = Array.from(
				view.contentEl.querySelectorAll<HTMLButtonElement>('.lumina-vs-tpl-chip'),
			);
			expect(draftLockedTplChips.length).toBeGreaterThan(0);
			expect(draftLockedTplChips.every((btn) => btn.disabled)).toBe(true);

			// 2-2) 오류 + 빠른 삽입 검토 결과 보존 상태: 우측 적용 완료 검토 카드 유지 & 좌측 템플릿·저장 대상 잠금 유지
			patchVoiceState({
				status: 'error',
				sessionMode: 'quick-insert',
				errorMessage: '429 Rate Limit',
				draft: null,
				reviewResult: {
					targetFilePath: 'Notes/Applied.md',
					rawTranscript: '적용된 검토 결과',
					segments: [],
					formattedMarkdown: '적용된 검토 결과',
					audioVaultPath: null,
					templateId: 'clean' as const,
					userMemoSnapshot: '',
					createdNewFile: false,
				},
				isStudioVisible: true,
			});
			flushSync();
			expect(view.contentEl.querySelector('.lumina-vs-applied-path')?.textContent).toContain(
				'Notes/Applied.md',
			);
			const reviewLockedTabs = Array.from(
				view.contentEl.querySelectorAll<HTMLButtonElement>('.lumina-vs-segment__btn'),
			);
			expect(reviewLockedTabs.every((btn) => btn.disabled)).toBe(true);
			// 기존 노트에 적용된 빠른 삽입 검토 중에는 '기존 노트 추가' 탭과 실제 반영 경로가 표시되어야 함
			expect(reviewLockedTabs[2]?.classList.contains('is-active')).toBe(true);
			expect(view.contentEl.querySelector('.lumina-vs-target-picker__text')?.textContent?.trim()).toBe(
				'Notes/Applied.md',
			);
			const reviewLockedTplChips = Array.from(
				view.contentEl.querySelectorAll<HTMLButtonElement>('.lumina-vs-tpl-chip'),
			);
			expect(reviewLockedTplChips.every((btn) => btn.disabled)).toBe(true);

			// 2-3) 일반 오류(draft/reviewResult 없음): 템플릿 미리보기 복귀 & 좌측 템플릿 칩 활성
			patchVoiceState({
				status: 'error',
				sessionMode: 'studio-draft',
				errorMessage: 'Mic error',
				draft: null,
				reviewResult: null,
				isStudioVisible: true,
			});
			flushSync();
			expect(view.contentEl.querySelector('.lumina-vs-ws-badge')).toBeNull();
			expect(view.contentEl.querySelector('.lumina-vs-applied-path')).toBeNull();
			const unlockedTplChips = Array.from(
				view.contentEl.querySelectorAll<HTMLButtonElement>('.lumina-vs-tpl-chip'),
			);
			expect(unlockedTplChips.some((btn) => !btn.disabled)).toBe(true);

			// VoiceRecorderPill 오류 배너에서도 재시도/오디오만 저장 비노출
			patchVoiceState({
				status: 'error',
				sessionMode: 'studio-draft',
				errorMessage: '429 Rate Limit',
				hasRecoverableSession: true,
				draft,
				isStudioVisible: false,
			});
			const pillHost = document.createElement('div');
			document.body.appendChild(pillHost);
			const pillComp = mount(VoiceRecorderPill, {
				target: pillHost,
				props: { manager: mockManager as unknown as import('../voiceManager').VoiceNoteManager },
			});
			try {
				flushSync();
				const pillErrorBtns = Array.from(
					pillHost.querySelectorAll('.lumina-voice-pill--error button'),
				).map((b) => b.textContent?.trim());
				expect(pillErrorBtns).toEqual([t('common.close')]);
			} finally {
				await unmount(pillComp);
				pillHost.remove();
			}

			// 3) 스튜디오 복구 배너의 '오디오만 저장' 클릭 시 sessionMode: 'studio-draft' 전달
			patchVoiceState({
				status: 'idle',
				draft: null,
				errorMessage: null,
				hasRecoverableSession: true,
				isStudioVisible: true,
			});
			flushSync();
			const saveAudioBtn = Array.from(
				view.contentEl.querySelectorAll<HTMLButtonElement>('.lumina-voice-banner.is-recovery button'),
			).find((b) => b.textContent?.trim() === t('voiceNote.recorder.saveAudioOnlyBtn'));
			expect(saveAudioBtn).toBeDefined();
			saveAudioBtn?.click();
			expect(saveUnfinishedSessionOnly).toHaveBeenCalledWith({ sessionMode: 'studio-draft' });

			// 4) 일반 텍스트 dragover 시 좌측 입력 카드 하이라이트(is-drop-active) 미적용
			const inputCard = view.contentEl.querySelector<HTMLElement>('section.lumina-vs-card');
			expect(inputCard).not.toBeNull();
			const textDragOver = new Event('dragover', { bubbles: true, cancelable: true });
			Object.defineProperty(textDragOver, 'dataTransfer', {
				value: { files: [], types: ['text/plain'], dropEffect: 'none' },
			});
			inputCard?.dispatchEvent(textDragOver);
			flushSync();
			expect(inputCard?.classList.contains('is-drop-active')).toBe(false);
		} finally {
			await view.onClose();
			view.contentEl.remove();
		}
	});

	it('VoicePostActionBar는 대상 노트가 화면에 없을 때만 대상 노트 칩을 표시하고 클릭 시 openReviewTargetNote를 호출한다', () => {
		const openReviewTargetNote = vi.fn().mockResolvedValue(undefined);
		const host = document.createElement('div');
		document.body.appendChild(host);
		patchVoiceState({
			status: 'review',
			isStudioVisible: false,
			isReviewTargetVisible: true,
			reviewResult: {
				targetFilePath: 'Projects/Meeting Note.md',
				rawTranscript: '회의 내용',
				segments: [],
				formattedMarkdown: '## 요약\n- 회의 내용',
				audioVaultPath: null,
				templateId: 'clean',
				userMemoSnapshot: '',
				createdNewFile: false,
			},
		});

		const mounted = mount(VoicePostActionBar, {
			target: host,
			props: {
				manager: {
					applyReview: vi.fn(),
					undoReview: vi.fn(),
					reprocessWithTemplate: vi.fn(),
					replaceWithRawTranscriptOnly: vi.fn(),
					openReviewTargetNote,
					openProUpgradeForFreeLimit: vi.fn(),
					dismissFreeLimitHint: vi.fn(),
					openProUpgradeForWikiLinkHint: vi.fn(),
					dismissWikiLinkHint: vi.fn(),
				} as never,
			},
		});
		try {
			flushSync();
			// 대상 노트를 보고 있는 중에는 칩 숨김
			expect(host.querySelector('[data-voice-action="open-review-target"]')).toBeNull();

			// 다른 노트로 이동 시(isReviewTargetVisible=false) 칩 표시 및 클릭 이동
			patchVoiceState({ isReviewTargetVisible: false });
			flushSync();

			const targetBtn = host.querySelector<HTMLButtonElement>(
				'[data-voice-action="open-review-target"]',
			);
			expect(targetBtn).not.toBeNull();
			expect(targetBtn?.textContent?.trim()).toBe('Meeting Note');
			expect(targetBtn?.getAttribute('title')).toContain('Projects/Meeting Note.md');

			targetBtn?.click();
			expect(openReviewTargetNote).toHaveBeenCalledTimes(1);
		} finally {
			void unmount(mounted);
			host.remove();
		}
	});

	it('커스텀 템플릿 선택 후 기존 노트 추가를 눌러도 커스텀 템플릿 파일 자체가 저장 대상 노트로 자동 선택되지 않는다', async () => {
		setEntitlementState({
			tier: 'pro',
			status: 'active',
			enabledFeatures: new Set(['voice-note']),
		});
		const tplPath = 'Templates/VoiceNote/MyVoice.md';
		const tplFile = new TFile();
		tplFile.path = tplPath;
		tplFile.extension = 'md';

		const settings = JSON.parse(JSON.stringify(DEFAULT_SETTINGS)) as LuminaPlugin['settings'];
		settings.voiceNote = {
			...(settings.voiceNote ?? {}),
			customTemplatePath: tplPath,
		};
		settingsStore.set(settings);

		const leaf = { view: { containerEl: document.createElement('div') } } as unknown as WorkspaceLeaf;
		const mockManager = {
			syncStudioVisibility: vi.fn(),
			syncInitialStudioPreferences: vi.fn(),
			setTemplateId: vi.fn((templateId) => patchVoiceState({ templateId })),
			setCaptionsEnabled: vi.fn(),
			setStudioMemo: vi.fn(),
			startRecording: vi.fn(),
			stopAndProcess: vi.fn(),
			pauseRecording: vi.fn(),
			resumeRecording: vi.fn(),
			cancelRecording: vi.fn(),
			openAudioFilePicker: vi.fn(),
			transcribeVaultFile: vi.fn(),
			transcribeUploadedFile: vi.fn(),
			saveStudioDraft: vi.fn(),
			discardStudioDraft: vi.fn(),
			reprocessWithTemplate: vi.fn(),
			replaceWithRawTranscriptOnly: vi.fn(),
			applyReview: vi.fn(),
			undoReview: vi.fn(),
			dismissError: vi.fn(),
			dismissPendingBanner: vi.fn(),
			recoverUnfinishedSession: vi.fn(),
			saveUnfinishedSessionOnly: vi.fn(),
			discardUnfinishedSession: vi.fn(),
			processAllPendingItems: vi.fn(),
			processPendingItem: vi.fn(),
			openProUpgradeForFreeLimit: vi.fn(),
			openProUpgradeForWikiLinkHint: vi.fn(),
			dismissWikiLinkHint: vi.fn(),
		};

		const plugin = {
			settings,
			saveSettings: vi.fn().mockResolvedValue(undefined),
			manifest: { id: 'lumina' },
			app: {
				vault: {
					configDir: '.obsidian',
					getAllLoadedFiles: vi.fn(() => [tplFile]),
					getMarkdownFiles: vi.fn(() => [tplFile]),
					getAbstractFileByPath: vi.fn((p: string) => (p === tplPath ? tplFile : null)),
					read: vi.fn().mockResolvedValue('{{audio}}\n## 요약\n{{summary}}'),
					adapter: { exists: vi.fn().mockResolvedValue(false), read: vi.fn().mockResolvedValue('') },
				},
				workspace: {
					getLeavesOfType: vi.fn(() => [leaf]),
				},
			},
			ensureVoiceNoteManager: vi.fn().mockResolvedValue(mockManager),
			voiceNoteManager: mockManager,
		} as unknown as LuminaPlugin;

		// 직전에 커스텀 템플릿 파일이 열려있던 상황 시뮬레이션
		patchVoiceState({
			status: 'idle',
			templateId: 'clean',
			studioSaveMode: 'new-note',
			studioTargetNotePath: tplPath,
			lastActiveMarkdownPath: tplPath,
		});

		const view = createView(leaf, plugin);
		document.body.appendChild(view.contentEl);
		try {
			await view.onOpen();
			flushSync();

			// 1. 커스텀 템플릿 칩 클릭
			const tplChips = Array.from(
				view.contentEl.querySelectorAll<HTMLButtonElement>('.lumina-vs-tpl-chip'),
			);
			const customChip = tplChips.find(
				(btn) => btn.textContent?.trim() === t('voiceNote.templates.custom'),
			);
			expect(customChip).toBeDefined();
			customChip?.click();
			flushSync();

			// 2. '기존 노트 추가' 세그먼트 탭 클릭
			const saveTabs = Array.from(
				view.contentEl.querySelectorAll<HTMLButtonElement>('.lumina-vs-segment__btn'),
			);
			expect(saveTabs).toHaveLength(3);
			saveTabs[2]?.click();
			flushSync();

			// 커스텀 템플릿 파일이 저장 대상 노트로 선택되지 않아야 함
			expect(getVoiceState().studioTargetNotePath).toBeNull();
			expect(view.contentEl.querySelector('.lumina-vs-target-picker__text')?.textContent?.trim()).toBe(
				t('voiceNote.studio.pickExistingNotePlaceholder'),
			);
			expect(view.contentEl.querySelector('.lumina-vs-path-preview')?.textContent).not.toContain(
				tplPath,
			);
		} finally {
			await view.onClose();
			view.contentEl.remove();
		}
	});

	it('Pro 커스텀 템플릿 미리보기에서 렌더링 모드 변수 클릭 시 클립보드에 복사하고, 원문 편집 모드에서는 커서 삽입 후 저장 버튼으로 볼트 파일에 저장한다', async () => {
		const copySpy = vi.spyOn(clipboardUtils, 'copyToClipboard').mockResolvedValue(undefined);
		const tplPath = 'Templates/VoiceNote/InlineEdit.md';
		const tplFile = new TFile();
		tplFile.path = tplPath;
		tplFile.extension = 'md';
		let diskContent = '## 요약\n여기에 삽입';

		const settings = JSON.parse(JSON.stringify(DEFAULT_SETTINGS)) as LuminaPlugin['settings'];
		settings.voiceNote = {
			...(settings.voiceNote ?? {}),
			customTemplatePath: tplPath,
		};
		settingsStore.set(settings);

		const leaf = { view: { containerEl: document.createElement('div') } } as unknown as WorkspaceLeaf;
		const modifySpy = vi.fn(async (_f: TFile, next: string) => {
			diskContent = next;
		});
		const mockManager = {
			syncStudioVisibility: vi.fn(),
			syncInitialStudioPreferences: vi.fn(),
			setTemplateId: vi.fn((templateId) => patchVoiceState({ templateId })),
			setCaptionsEnabled: vi.fn(),
			setStudioMemo: vi.fn(),
			startRecording: vi.fn(),
			stopAndProcess: vi.fn(),
			pauseRecording: vi.fn(),
			resumeRecording: vi.fn(),
			cancelRecording: vi.fn(),
			openAudioFilePicker: vi.fn(),
			transcribeVaultFile: vi.fn(),
			transcribeUploadedFile: vi.fn(),
			saveStudioDraft: vi.fn(),
			discardStudioDraft: vi.fn(),
			reprocessWithTemplate: vi.fn(),
			replaceWithRawTranscriptOnly: vi.fn(),
			applyReview: vi.fn(),
			undoReview: vi.fn(),
			dismissError: vi.fn(),
			dismissPendingBanner: vi.fn(),
			recoverUnfinishedSession: vi.fn(),
			saveUnfinishedSessionOnly: vi.fn(),
			discardUnfinishedSession: vi.fn(),
			processAllPendingItems: vi.fn(),
			processPendingItem: vi.fn(),
			openProUpgradeForFreeLimit: vi.fn(),
			openProUpgradeForWikiLinkHint: vi.fn(),
			dismissWikiLinkHint: vi.fn(),
		};

		const plugin = {
			settings,
			saveSettings: vi.fn().mockResolvedValue(undefined),
			manifest: { id: 'lumina' },
			app: {
				vault: {
					configDir: '.obsidian',
					getAllLoadedFiles: vi.fn(() => [tplFile]),
					getMarkdownFiles: vi.fn(() => [tplFile]),
					getAbstractFileByPath: vi.fn((p: string) => (p === tplPath ? tplFile : null)),
					read: vi.fn(async () => diskContent),
					modify: modifySpy,
					adapter: { exists: vi.fn().mockResolvedValue(false), read: vi.fn().mockResolvedValue('') },
				},
				workspace: {
					getLeavesOfType: vi.fn(() => [leaf]),
				},
			},
			ensureVoiceNoteManager: vi.fn().mockResolvedValue(mockManager),
			voiceNoteManager: mockManager,
		} as unknown as LuminaPlugin;

		patchVoiceState({
			status: 'idle',
			templateId: 'custom',
			studioSaveMode: 'new-note',
		});

		const view = createView(leaf, plugin);
		document.body.appendChild(view.contentEl);
		try {
			await view.onOpen();
			flushSync();

			// 파일 로드 완료 및 초기 저장 버튼 비활성 상태 확인
			await vi.waitFor(() => {
				flushSync();
				const saveBtn = view.contentEl.querySelector<HTMLButtonElement>(
					'[data-template-action="save"]',
				);
				expect(saveBtn).not.toBeNull();
				expect(saveBtn?.disabled).toBe(true);
			});

			// 지원 변수 패널 열기 후 렌더링 상태에서 {{summary}} 클릭 -> 원문 전환 없이 클립보드 복사만 수행
			const varsToggle = view.contentEl.querySelector<HTMLButtonElement>(
				'.lumina-vs-tpl-preview__vars-toggle',
			);
			varsToggle?.click();
			flushSync();

			const summaryChip = Array.from(
				view.contentEl.querySelectorAll<HTMLButtonElement>('.lumina-vs-tpl-preview__var-chip'),
			).find((btn) => btn.textContent?.trim() === '{{summary}}');
			expect(summaryChip).toBeDefined();
			expect(summaryChip?.title).toContain(t('voiceNote.customTemplate.copyVarTooltip'));

			summaryChip?.click();
			await Promise.resolve();
			flushSync();

			expect(copySpy).toHaveBeenCalledWith(
				'{{summary}}',
				t('voiceNote.customTemplate.varCopied', { token: '{{summary}}' }),
			);
			expect(view.contentEl.querySelector('.lumina-vs-tpl-preview__editor')).toBeNull();
			const saveBtn = view.contentEl.querySelector<HTMLButtonElement>(
				'[data-template-action="save"]',
			);
			expect(saveBtn?.disabled).toBe(true);

			// 원문 탭으로 전환 후 툴팁이 삽입 안내로 바뀌며 클릭 시 편집기에 삽입
			const sourceBtn = Array.from(
				view.contentEl.querySelectorAll<HTMLButtonElement>('.lumina-vs-tpl-preview__mode-btn'),
			).find((btn) => btn.textContent?.trim() === t('voiceNote.customTemplate.sourceViewBtn'));
			sourceBtn?.click();
			flushSync();

			expect(summaryChip?.title).toContain(t('common.insertVarTooltip'));

			summaryChip?.click();
			await Promise.resolve();
			flushSync();

			const editorEl = view.contentEl.querySelector<HTMLTextAreaElement>(
				'.lumina-vs-tpl-preview__editor',
			);
			expect(editorEl).not.toBeNull();
			expect(editorEl?.value).toBe('## 요약\n여기에 삽입\n{{summary}}');

			// 커서를 맨 앞(0)으로 옮긴 뒤 {{audio}} 클릭 시 해당 커서 위치에 삽입
			editorEl?.setSelectionRange(0, 0);
			editorEl?.dispatchEvent(new Event('select'));
			const audioChip = Array.from(
				view.contentEl.querySelectorAll<HTMLButtonElement>('.lumina-vs-tpl-preview__var-chip'),
			).find((btn) => btn.textContent?.trim() === '{{audio}}');
			audioChip?.click();
			await Promise.resolve();
			flushSync();
			expect(editorEl?.value).toBe('{{audio}}## 요약\n여기에 삽입\n{{summary}}');

			// 저장 버튼이 활성화되고 클릭 시 vault.modify로 저장 후 다시 비활성화
			expect(saveBtn?.disabled).toBe(false);
			saveBtn?.click();
			await vi.waitFor(() => {
				expect(modifySpy).toHaveBeenCalledWith(tplFile, '{{audio}}## 요약\n여기에 삽입\n{{summary}}');
			});
			flushSync();
			expect(saveBtn?.disabled).toBe(true);
		} finally {
			await view.onClose();
			view.contentEl.remove();
		}
	});

	it('기존 노트에 추가 모드에서 대상 노트 미선택 시 좌측 선택기를 시각적으로 구분하고, 저장 클릭 시 빨간 에러 강조 및 포커스로 안내한다', async () => {
		const { leaf } = createMockLeaf();
		const saveStudioDraft = vi.fn().mockResolvedValue(true);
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
			saveStudioDraft,
			discardStudioDraft: vi.fn(),
			dismissError: vi.fn(),
			dismissPendingBanner: vi.fn(),
			recoverUnfinishedSession: vi.fn(),
			saveUnfinishedSessionOnly: vi.fn(),
			discardUnfinishedSession: vi.fn(),
			processAllPendingItems: vi.fn(),
			processPendingItem: vi.fn(),
		};

		const existingFile = new TFile();
		existingFile.path = 'Notes/Meeting.md';
		existingFile.extension = 'md';

		let openedModal: VaultMarkdownSuggestModal | null = null;
		vi.spyOn(VaultMarkdownSuggestModal.prototype, 'open').mockImplementation(function (
			this: VaultMarkdownSuggestModal,
		) {
			openedModal = this;
		});

		const plugin = {
			manifest: { id: 'lumina' },
			settings: JSON.parse(JSON.stringify(DEFAULT_SETTINGS)),
			app: {
				vault: {
					configDir: '.obsidian',
					getFiles: () => [existingFile],
					getMarkdownFiles: () => [existingFile],
					getAllLoadedFiles: () => [existingFile],
					getAbstractFileByPath: (p: string) => (p === existingFile.path ? existingFile : null),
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
			studioSaveMode: 'existing-note',
			studioTargetNotePath: null,
			lastActiveMarkdownPath: null,
			draft: {
				rawTranscript: '기존 노트 추가 테스트',
				segments: [{ startSec: 0, endSec: 2, text: '기존 노트 추가 테스트' }],
				formattedBody: '## 요약\n- 테스트 내용',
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
		document.body.appendChild(view.contentEl);
		try {
			await view.onOpen();
			flushSync();

			// 1) 미선택 상태: 중복 경고 배너 없이 좌측 선택기와 경로 미리보기만 미선택 표시
			const pickerBtn = view.contentEl.querySelector<HTMLButtonElement>('.lumina-vs-target-picker');
			const notePathValue = view.contentEl.querySelector('.lumina-vs-path-row__value');
			const saveBtn = view.contentEl.querySelector<HTMLButtonElement>('.lumina-vs-act-btn.is-primary');

			expect(pickerBtn?.classList.contains('is-missing')).toBe(true);
			expect(pickerBtn?.classList.contains('is-error')).toBe(false);
			expect(notePathValue?.classList.contains('is-missing')).toBe(true);
			expect(view.contentEl.querySelector('.lumina-vs-target-warn')).toBeNull();
			expect(view.contentEl.querySelector('.lumina-vs-target-alert')).toBeNull();

			// 2) 미선택 상태에서 저장 클릭 -> saveStudioDraft 미호출 + 좌측 선택기·경로 미리보기 에러 강조(.is-error) + 포커스
			const scrollIntoViewSpy = vi.fn();
			if (pickerBtn) {
				pickerBtn.scrollIntoView = scrollIntoViewSpy;
			}
			saveBtn?.click();
			flushSync();
			expect(saveStudioDraft).not.toHaveBeenCalled();
			expect(pickerBtn?.classList.contains('is-error')).toBe(true);
			expect(notePathValue?.classList.contains('is-error')).toBe(true);
			expect(scrollIntoViewSpy).toHaveBeenCalledTimes(1);
			expect(document.activeElement).toBe(pickerBtn);

			// 3) 좌측 선택기 클릭 -> 마크다운 노트 선택 모달 오픈 후 선택 시 강조 해제
			pickerBtn?.click();
			expect(openedModal).not.toBeNull();

			(openedModal as unknown as VaultMarkdownSuggestModal).onChooseItem(existingFile);
			flushSync();

			expect(getVoiceState().studioTargetNotePath).toBe('Notes/Meeting.md');
			expect(pickerBtn?.classList.contains('is-missing')).toBe(false);
			expect(pickerBtn?.classList.contains('is-error')).toBe(false);
			expect(notePathValue?.classList.contains('is-missing')).toBe(false);

			// 4) 유효한 노트 선택 후 저장 클릭 -> saveStudioDraft 호출
			saveBtn?.click();
			await Promise.resolve();
			expect(saveStudioDraft).toHaveBeenCalledTimes(1);

			// 5) 선택된 대상 경로가 볼트에서 삭제된 경우 다시 미선택(is-missing) 상태로 표시
			patchVoiceState({ studioTargetNotePath: 'Notes/Deleted.md' });
			flushSync();
			expect(pickerBtn?.classList.contains('is-missing')).toBe(true);
		} finally {
			await view.onClose();
			view.contentEl.remove();
		}
	});

	it('초안 검토에서 미리보기/편집 모드를 전환해 본문을 직접 수정할 수 있고, 편집 중에도 오디오 URL이 재생성되지 않는다', async () => {
		const { leaf } = createMockLeaf();
		const createObjectUrlSpy = vi
			.spyOn(URL, 'createObjectURL')
			.mockReturnValue('blob:voice-draft-edit-test');
		const revokeObjectUrlSpy = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});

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
			saveStudioDraft: vi.fn().mockResolvedValue(true),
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
					configDir: '.obsidian',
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

		const audioBlob = new Blob([new Uint8Array([1, 2, 3])], { type: 'audio/webm' });
		patchVoiceState({
			status: 'review',
			sessionMode: 'studio-draft',
			draft: {
				rawTranscript: '원본 발화 내용',
				segments: [{ startSec: 0, endSec: 2, text: '원본 발화 내용' }],
				formattedBody: '## 요약\n- 기존 내용',
				frontmatter: null,
				templateId: 'clean',
				userMemoSnapshot: '',
				pendingAudioBlob: audioBlob,
				pendingAudioFilename: 'sample.webm',
				existingAudioVaultPath: null,
				potentialWikiLinkCount: 0,
			},
		});

		const view = createView(leaf, plugin);
		document.body.appendChild(view.contentEl);
		try {
			await view.onOpen();
			flushSync();

			// 기본은 미리보기(rendered) 모드
			expect(view.contentEl.querySelector('.lumina-vs-preview-scroll')).not.toBeNull();
			expect(view.contentEl.querySelector('.lumina-vs-draft-editor')).toBeNull();
			expect(createObjectUrlSpy).toHaveBeenCalledTimes(1);

			// 편집 탭 클릭 -> textarea 노출 및 본문 수정
			const editBtn = view.contentEl.querySelector<HTMLButtonElement>('[data-draft-view="edit"]');
			editBtn?.click();
			flushSync();

			const editorEl = view.contentEl.querySelector<HTMLTextAreaElement>('.lumina-vs-draft-editor');
			expect(editorEl).not.toBeNull();
			expect(editorEl?.value).toBe('## 요약\n- 기존 내용');

			if (editorEl) {
				editorEl.value = '## 요약\n- 수정된 최종 내용';
				editorEl.dispatchEvent(new Event('input', { bubbles: true }));
			}
			flushSync();

			// 스토어 본문이 즉시 갱신되고 편집 모드 유지 + 오디오 ObjectURL 미재생성
			expect(getVoiceState().draft?.formattedBody).toBe('## 요약\n- 수정된 최종 내용');
			expect(view.contentEl.querySelector('.lumina-vs-draft-editor')).not.toBeNull();
			expect(createObjectUrlSpy).toHaveBeenCalledTimes(1);
			expect(revokeObjectUrlSpy).not.toHaveBeenCalled();

			// 미리보기 탭으로 돌아가면 수정된 본문이 MarkdownRenderer.render에 전달됨
			const renderSpy = vi.spyOn(MarkdownRenderer, 'render');
			const previewBtn = view.contentEl.querySelector<HTMLButtonElement>(
				'[data-draft-view="rendered"]',
			);
			previewBtn?.click();
			flushSync();
			await vi.waitFor(() => {
				expect(renderSpy).toHaveBeenCalled();
				const lastCall = renderSpy.mock.calls[renderSpy.mock.calls.length - 1];
				expect(lastCall?.[1]).toContain('수정된 최종 내용');
			});
		} finally {
			await view.onClose();
			view.contentEl.remove();
		}
	});

	it('저장 완료 배너(SavedNoteBanner)는 노트 열기 시 이미 열린 탭을 재사용하고, 닫기 시 배너를 숨긴다', async () => {
		const { leaf } = createMockLeaf();
		const savedFile = new TFile();
		savedFile.path = 'Notes/Meeting.md';
		savedFile.extension = 'md';

		const existingOpenLeaf = {
			view: {
				getViewType: () => 'markdown',
				file: savedFile,
			},
		} as unknown as WorkspaceLeaf;
		const setActiveLeaf = vi.fn();
		const openFileNewTab = vi.fn().mockResolvedValue(undefined);
		const getLeaf = vi.fn(() => ({ openFile: openFileNewTab }));
		let markdownLeaves: WorkspaceLeaf[] = [existingOpenLeaf];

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

		const plugin = {
			manifest: { id: 'lumina' },
			settings: JSON.parse(JSON.stringify(DEFAULT_SETTINGS)),
			app: {
				vault: {
					configDir: '.obsidian',
					getFiles: () => [savedFile],
					getMarkdownFiles: () => [savedFile],
					getAllLoadedFiles: () => [savedFile],
					getAbstractFileByPath: (p: string) => (p === savedFile.path ? savedFile : null),
					adapter: { exists: vi.fn().mockResolvedValue(false), read: vi.fn().mockResolvedValue('') },
				},
				workspace: {
					getLeavesOfType: vi.fn((type: string) =>
						type === 'markdown' ? markdownLeaves : [leaf],
					),
					setActiveLeaf,
					getLeaf,
				},
			},
			voiceNoteManager: mockManager,
			ensureVoiceNoteManager: vi.fn().mockResolvedValue(mockManager),
		} as unknown as LuminaPlugin;

		patchVoiceState({
			status: 'idle',
			lastSavedNote: {
				filePath: savedFile.path,
				saveMode: 'existing-note',
				savedAt: Date.now(),
			},
		});

		const view = createView(leaf, plugin);
		document.body.appendChild(view.contentEl);
		try {
			await view.onOpen();
			flushSync();

			const banner = view.contentEl.querySelector('.lumina-voice-banner.is-saved');
			expect(banner?.textContent).toContain(
				t('voiceNote.studio.appendedNoteBanner', { path: savedFile.path }),
			);

			// 1) 이미 열려 있는 탭이 있으면 중복 새 탭 없이 기존 탭 활성화
			const openBtn = view.contentEl.querySelector<HTMLButtonElement>(
				'[data-voice-action="open-saved-note"]',
			);
			openBtn?.click();
			await Promise.resolve();
			expect(setActiveLeaf).toHaveBeenCalledWith(existingOpenLeaf, { focus: true });
			expect(getLeaf).not.toHaveBeenCalled();

			// 2) 열린 탭이 없으면 새 탭으로 열기
			markdownLeaves = [];
			openBtn?.click();
			await Promise.resolve();
			expect(getLeaf).toHaveBeenCalledWith('tab');
			expect(openFileNewTab).toHaveBeenCalledWith(savedFile);

			// 3) 닫기 버튼 클릭 시 lastSavedNote 초기화 및 배너 제거
			const dismissBtn = view.contentEl.querySelector<HTMLButtonElement>(
				'[data-voice-action="dismiss-saved-banner"]',
			);
			dismissBtn?.click();
			flushSync();
			expect(getVoiceState().lastSavedNote).toBeNull();
			expect(view.contentEl.querySelector('.lumina-voice-banner.is-saved')).toBeNull();
		} finally {
			await view.onClose();
			view.contentEl.remove();
		}
	});

	it('paused + recordingInterrupted 상태에서는 재개 버튼을 숨기고 중단 안내 배너와 완료/취소 버튼만 표시한다', async () => {
		const mockManager = {
			syncStudioVisibility: vi.fn(),
			syncInitialStudioPreferences: vi.fn(),
			startRecording: vi.fn(),
			pauseRecording: vi.fn(),
			resumeRecording: vi.fn(),
			stopAndProcess: vi.fn(),
			cancelRecording: vi.fn(),
			setCaptionsEnabled: vi.fn(),
			setStudioMemo: vi.fn(),
			setTemplateId: vi.fn(),
			openAudioFilePicker: vi.fn(),
			transcribeVaultFile: vi.fn(),
			transcribeUploadedFile: vi.fn(),
			saveStudioDraft: vi.fn(),
			discardStudioDraft: vi.fn(),
			recoverUnfinishedSession: vi.fn(),
			saveUnfinishedSessionOnly: vi.fn(),
			discardUnfinishedSession: vi.fn(),
			dismissError: vi.fn(),
			isCustomTemplateFilePath: vi.fn().mockReturnValue(false),
		};

		const leaf = { view: null } as unknown as WorkspaceLeaf;
		const plugin = {
			settings: structuredClone(DEFAULT_SETTINGS),
			app: {
				vault: {
					getFiles: () => [],
					getMarkdownFiles: () => [],
					getAbstractFileByPath: () => null,
				},
				workspace: {
					getActiveFile: () => null,
					getLeavesOfType: () => [leaf],
					setActiveLeaf: vi.fn(),
					getLeaf: vi.fn(),
				},
			},
			voiceNoteManager: mockManager,
			ensureVoiceNoteManager: vi.fn().mockResolvedValue(mockManager),
		} as unknown as LuminaPlugin;

		patchVoiceState({
			status: 'paused',
			sessionMode: 'studio-draft',
			recordingInterrupted: true,
		});

		const view = createView(leaf, plugin);
		document.body.appendChild(view.contentEl);
		try {
			await view.onOpen();
			flushSync();

			expect(view.contentEl.textContent).toContain(t('voiceNote.recorder.interruptedBanner'));
			expect(view.contentEl.textContent).not.toContain(t('common.resume'));
			expect(view.contentEl.textContent).toContain(t('common.done'));
			expect(
				view.contentEl.querySelector(`button[aria-label="${t('common.cancel')}"]`),
			).not.toBeNull();
		} finally {
			await view.onClose();
			view.contentEl.remove();
		}
	});

	it('VoiceRecorderPill은 녹음 중 접기/펼치기 토글을 지원하고 오류/처리 중에는 자동 펼침한다', () => {
		const host = document.createElement('div');
		document.body.appendChild(host);
		patchVoiceState({
			status: 'recording',
			isStudioVisible: false,
			captionsEnabled: true,
			elapsedSec: 12,
		});

		const mounted = mount(VoiceRecorderPill, {
			target: host,
			props: {
				manager: {
					setTemplateId: vi.fn(),
					setCaptionsEnabled: vi.fn(),
					openStudioView: vi.fn(),
					pauseRecording: vi.fn(),
					resumeRecording: vi.fn(),
					stopAndProcess: vi.fn(),
					cancelRecording: vi.fn(),
				} as never,
			},
		});
		try {
			flushSync();
			expect(host.querySelector('.lumina-voice-captions')).not.toBeNull();
			expect(host.querySelector('.lumina-voice-pill--collapsed')).toBeNull();

			const collapseBtn = host.querySelector<HTMLButtonElement>('[data-voice-action="collapse"]');
			expect(collapseBtn).not.toBeNull();
			collapseBtn!.click();
			flushSync();

			expect(host.querySelector('.lumina-voice-pill--collapsed')).not.toBeNull();
			expect(host.querySelector('.lumina-voice-captions')).toBeNull();
			expect(host.querySelector('.lumina-voice-mobile-hint')).toBeNull();

			const expandBtn = host.querySelector<HTMLButtonElement>('[data-voice-action="expand"]');
			expect(expandBtn).not.toBeNull();
			expandBtn!.click();
			flushSync();

			expect(host.querySelector('.lumina-voice-pill--collapsed')).toBeNull();
			expect(host.querySelector('.lumina-voice-captions')).not.toBeNull();

			// 다시 접은 뒤 처리 중 상태로 전환하면 자동 펼침
			host.querySelector<HTMLButtonElement>('[data-voice-action="collapse"]')?.click();
			flushSync();
			expect(host.querySelector('.lumina-voice-pill--collapsed')).not.toBeNull();

			patchVoiceState({ status: 'processing' });
			flushSync();
			expect(host.querySelector('.lumina-voice-pill--collapsed')).toBeNull();
			expect(host.querySelector('.lumina-voice-pill--processing')).not.toBeNull();
		} finally {
			void unmount(mounted);
			host.remove();
		}
	});

	it('VoiceOverlayController는 모바일 키보드 높이 변화를 오버레이 루트에 반영하고 unmount 시 정리한다', () => {
		const origIsMobile = Platform.isMobile;
		const origVv = window.visualViewport;
		const origInnerHeight = window.innerHeight;
		const vvListeners: Record<string, Set<EventListener>> = { resize: new Set(), scroll: new Set() };
		const mockVv = {
			height: 800,
			offsetTop: 0,
			addEventListener: (type: string, cb: EventListener) => {
				vvListeners[type] = vvListeners[type] ?? new Set();
				vvListeners[type].add(cb);
			},
			removeEventListener: (type: string, cb: EventListener) => {
				vvListeners[type]?.delete(cb);
			},
		};
		(Platform as { isMobile: boolean }).isMobile = true;
		Object.defineProperty(window, 'innerHeight', {
			configurable: true,
			writable: true,
			value: 800,
		});
		Object.defineProperty(window, 'visualViewport', {
			configurable: true,
			writable: true,
			value: mockVv,
		});

		const mockApp = {
			workspace: { getLeavesOfType: () => [] },
			vault: {},
		} as unknown as App;
		const controller = new VoiceOverlayController(mockApp, {} as never, () => false);

		try {
			patchVoiceState({ status: 'recording', isStudioVisible: false });
			controller.ensureOverlayMounted();

			const root = document.querySelector<HTMLElement>('.lumina-voice-overlay-root');
			expect(root).not.toBeNull();
			expect(root?.classList.contains('is-keyboard-open')).toBe(false);
			expect(root?.style.getPropertyValue('--lumina-voice-keyboard-offset')).toBe('0px');

			mockVv.height = 500;
			vvListeners.resize.forEach((fn) => fn(new Event('resize')));
			expect(root?.classList.contains('is-keyboard-open')).toBe(true);
			expect(root?.style.getPropertyValue('--lumina-voice-keyboard-offset')).toBe('300px');

			controller.unmountOverlay();
			expect(vvListeners.resize.size).toBe(0);
			expect(document.querySelector('.lumina-voice-overlay-root')).toBeNull();
		} finally {
			controller.unmountOverlay();
			(Platform as { isMobile: boolean }).isMobile = origIsMobile;
			Object.defineProperty(window, 'innerHeight', {
				configurable: true,
				writable: true,
				value: origInnerHeight,
			});
			Object.defineProperty(window, 'visualViewport', {
				configurable: true,
				writable: true,
				value: origVv,
			});
		}
	});
});
