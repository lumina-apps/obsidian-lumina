import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import * as obsidian from 'obsidian';
import { MarkdownView, Platform, TFile, type WorkspaceLeaf } from 'obsidian';
import { flushSync } from 'svelte';
import { get } from 'svelte/store';
import { DEFAULT_SETTINGS } from '../../../core/settings/defaultSettings';
import {
	resetEntitlementState,
	setEntitlementState,
	setReleasedFeatures,
} from '../../../core/store/entitlementStore';
import { patchVoiceState, resetVoiceStore, voiceStore } from '../../../core/store/voiceStore';
import * as llmProviders from '../../../core/llm-providers';
import type LuminaPlugin from '../../../main';
import * as audioChunker from '../audio/audioChunker';
import { VoiceAudioRecorder } from '../audio/audioRecorder';
import * as sttResolver from '../stt/sttResolver';
import * as recoveryStore from '../audio/audioRecoveryStore';
import { checkFreeAudioDurationAllowed } from '../voicePipelineService';
import * as proUpgradeModal from '../../../shared/utils/proUpgradeModal';
import * as modalUtils from '../../../shared/utils/modal';
import * as workspaceNavUtils from '../../../shared/utils/workspaceNavUtils';
import * as dailyNoteService from '../../../core/vault/dailyNoteService';
import { VoiceNoteManager, replaceMarkdownBlockPreservingEol } from '../voiceManager';
import { buildVoiceDraftPreviewMarkdown } from '../voiceNoteWriter';
import { t } from '../../../shared/locales/helpers';

function grantVoiceEntitlement(): void {
	setEntitlementState({
		tier: 'pro',
		status: 'active',
		enabledFeatures: new Set(['voice-note']),
	});
}

describe('VoiceNoteManager', () => {
	const origMediaDevices = navigator.mediaDevices;
	const origMediaRecorder = globalThis.MediaRecorder;
	const origAudioContext = globalThis.AudioContext;

	let trackStopMock: ReturnType<typeof vi.fn>;
	let fakeDocContent: string;
	let fakeEditor: {
		getValue: () => string;
		getCursor: () => { line: number; ch: number };
		setCursor: ReturnType<typeof vi.fn>;
		replaceRange: (text: string, from: { line: number; ch: number }, to?: { line: number; ch: number }) => void;
	};
	let mockPlugin: LuminaPlugin;

	beforeEach(() => {
		resetEntitlementState();
		resetVoiceStore();
		trackStopMock = vi.fn();
		fakeDocContent = '# 회의 노트\n';

		// 단순 줄/문자 기반 에디터 모킹
		const posToOffset = (doc: string, pos: { line: number; ch: number }): number => {
			const lines = doc.split('\n');
			let offset = 0;
			for (let i = 0; i < Math.min(pos.line, lines.length); i++) {
				offset += lines[i].length + 1;
			}
			return offset + pos.ch;
		};

		fakeEditor = {
			getValue: () => fakeDocContent,
			getCursor: () => {
				const lines = fakeDocContent.split('\n');
				return { line: lines.length - 1, ch: lines[lines.length - 1].length };
			},
			setCursor: vi.fn(),
			replaceRange: (text, from, to) => {
				const startOff = posToOffset(fakeDocContent, from);
				const endOff = to ? posToOffset(fakeDocContent, to) : startOff;
				fakeDocContent = fakeDocContent.slice(0, startOff) + text + fakeDocContent.slice(endOff);
			},
		};

		const settings = JSON.parse(JSON.stringify(DEFAULT_SETTINGS)) as LuminaPlugin['settings'];
		settings.connections.providers = [
			{
				id: 'prov-1',
				type: 'openai',
				credential: 'sk-test',
				availableModels: ['gpt-4o-mini'],
				isVerified: true,
			},
		];
		settings.voiceNote = {
			audioStorageMode: 'discard',
			autoWikiLink: false,
		};

		const activeFile = new TFile();
		activeFile.path = 'Notes/Meeting.md';
		activeFile.name = 'Meeting.md';
		activeFile.basename = 'Meeting';
		activeFile.extension = 'md';

		mockPlugin = {
			settings,
			app: {
				vault: {
					read: vi.fn().mockResolvedValue(fakeDocContent),
					modify: vi.fn().mockResolvedValue(undefined),
					create: vi.fn(),
					createBinary: vi.fn(),
					createFolder: vi.fn().mockResolvedValue(undefined),
					delete: vi.fn(),
					getMarkdownFiles: vi.fn().mockReturnValue([activeFile]),
					getAbstractFileByPath: vi.fn().mockReturnValue(activeFile),
					adapter: { getBasePath: () => '' },
				},
				fileManager: {
					trashFile: vi.fn().mockResolvedValue(undefined),
				},
				workspace: {
					getActiveViewOfType: vi.fn().mockReturnValue({
						file: activeFile,
						editor: fakeEditor,
					}),
					getActiveFile: vi.fn().mockReturnValue(activeFile),
					getLeaf: vi.fn().mockReturnValue({ openFile: vi.fn() }),
				},
				metadataCache: {
					getFileCache: vi.fn().mockReturnValue(null),
				},
			},
		} as unknown as LuminaPlugin;

		// 브라우저 미디어 API 격리 모킹
		Object.defineProperty(navigator, 'mediaDevices', {
			configurable: true,
			value: {
				getUserMedia: vi.fn().mockResolvedValue({
					getTracks: () => [{ stop: trackStopMock }],
				}),
			},
		});

		class MockMediaRecorder {
			static isTypeSupported = vi.fn().mockReturnValue(true);
			mimeType = 'audio/webm';
			state: 'inactive' | 'recording' | 'paused' = 'inactive';
			ondataavailable: ((ev: { data: Blob }) => void) | null = null;
			onstop: (() => void) | null = null;
			start() {
				this.state = 'recording';
				this.ondataavailable?.({
					data: new Blob([new Uint8Array([1, 2, 3, 4])], { type: 'audio/webm' }),
				});
			}
			pause() {
				this.state = 'paused';
			}
			resume() {
				this.state = 'recording';
			}
			stop() {
				this.state = 'inactive';
				this.onstop?.();
			}
		}
		globalThis.MediaRecorder = MockMediaRecorder as unknown as typeof MediaRecorder;
		globalThis.AudioContext = undefined as unknown as typeof AudioContext;

		vi.spyOn(recoveryStore, 'hasBackupSession').mockResolvedValue(false);
		vi.spyOn(recoveryStore, 'saveBackupSession').mockResolvedValue(undefined);
		vi.spyOn(recoveryStore, 'clearBackupSession').mockResolvedValue(undefined);
	});

	afterEach(() => {
		document.querySelectorAll('.lumina-voice-overlay-root').forEach((el) => el.remove());
		document.querySelectorAll('.lumina-voice-file-input').forEach((el) => el.remove());
		Object.defineProperty(navigator, 'mediaDevices', {
			configurable: true,
			value: origMediaDevices,
		});
		globalThis.MediaRecorder = origMediaRecorder;
		globalThis.AudioContext = origAudioContext;
		resetEntitlementState();
		resetVoiceStore();
		vi.restoreAllMocks();
	});

	it('권한(voice-note) 비활성 상태에서는 녹음·변환 및 UI 마운트를 완전히 차단한다', async () => {
		setReleasedFeatures([]);
		const manager = new VoiceNoteManager(mockPlugin);
		try {
			await manager.init();
			await manager.toggleRecording();
			await manager.startRecording();
			await manager.transcribeVaultFile(new TFile());

			expect(get(voiceStore).status).toBe('idle');
			expect(document.querySelector('.lumina-voice-overlay-root')).toBeNull();
			expect(navigator.mediaDevices.getUserMedia).not.toHaveBeenCalled();
		} finally {
			manager.destroy();
		}
	});

	it('권한 활성 시 녹음→전사→LLM 정리→템플릿 재정리→되돌리기 전체 플로우를 수행한다', async () => {
		grantVoiceEntitlement();

		const transcribeSpy = vi.fn().mockResolvedValue({
			text: '금요일까지 시안 리뷰 완료하기로 했습니다.',
			segments: [{ startSec: 2, endSec: 6, text: '금요일까지 시안 리뷰 완료하기로 했습니다.' }],
			engineLabel: 'OpenAI (whisper-1)',
		});
		vi.spyOn(sttResolver, 'resolveSttEngine').mockReturnValue({
			id: 'mock-stt',
			label: 'Mock STT',
			transcribe: transcribeSpy,
		});

		const chatSpy = vi
			.fn()
			.mockResolvedValueOnce({ content: '> [!summary] 요약\n> - 금요일 시안 리뷰' })
			.mockResolvedValueOnce({ content: '## 회의록\n- [ ] 금요일까지 시안 리뷰' });
		vi.spyOn(llmProviders, 'createProvider').mockReturnValue({
			providerId: 'prov-1',
			listModels: vi.fn(),
			chat: chatSpy,
			stream: vi.fn(),
			embed: vi.fn(),
		});

		const manager = new VoiceNoteManager(mockPlugin);
		await manager.init();

		// 1. 녹음 시작
		await manager.startRecording();
		expect(get(voiceStore).status).toBe('recording');
		expect(document.querySelector('.lumina-voice-overlay-root')).not.toBeNull();

		// 2. 일시정지 / 재개
		manager.pauseRecording();
		expect(get(voiceStore).status).toBe('paused');
		manager.resumeRecording();
		expect(get(voiceStore).status).toBe('recording');

		// 3. 완료 및 노트 반영
		await manager.stopAndProcess();
		expect(transcribeSpy).toHaveBeenCalledTimes(1);
		expect(chatSpy).toHaveBeenCalledTimes(1);
		expect(trackStopMock).toHaveBeenCalled();
		expect(get(voiceStore).status).toBe('review');
		expect(fakeDocContent).toContain('> [!summary] 요약');
		expect(fakeDocContent).toContain('**[00:02](#lumina-ts=2)** 금요일까지 시안 리뷰 완료하기로 했습니다.');

		// 4. 오디오 재전송 없이 다른 템플릿('meeting')으로 즉시 재정리
		await manager.reprocessWithTemplate('meeting');
		expect(transcribeSpy).toHaveBeenCalledTimes(1); // 재전송 없음!
		expect(chatSpy).toHaveBeenCalledTimes(2);
		expect(fakeDocContent).toContain('## 회의록');
		expect(fakeDocContent).not.toContain('> [!summary] 요약');

		// 5. 되돌리기
		await manager.undoReview();
		expect(get(voiceStore).status).toBe('idle');
		expect(fakeDocContent.trim()).toBe('# 회의 노트');
		expect(document.querySelector('.lumina-voice-overlay-root')).toBeNull();

		manager.destroy();
	});

	it('destroy() 호출 시 진행 중 마이크 트랙·오버레이 DOM·스토어를 완전히 정리한다', async () => {
		grantVoiceEntitlement();
		const headerHost = document.createElement('div');
		document.body.appendChild(headerHost);
		const addActionSpy = vi.fn((_icon: string, _title: string, _cb: () => void) => {
			const btn = document.createElement('button');
			headerHost.appendChild(btn);
			return btn;
		});
		(mockPlugin.app.workspace as unknown as { getLeavesOfType: ReturnType<typeof vi.fn> }).getLeavesOfType =
			vi.fn().mockReturnValue([{ view: { addAction: addActionSpy } }]);

		const manager = new VoiceNoteManager(mockPlugin);
		await manager.init();
		expect(addActionSpy).toHaveBeenCalledTimes(1);
		expect(headerHost.querySelector('.lumina-voice-view-action')).not.toBeNull();

		await manager.startRecording();
		expect(
			headerHost.querySelector('.lumina-voice-view-action')?.classList.contains('is-active'),
		).toBe(true);
		expect(document.querySelector('.lumina-voice-overlay-root')).not.toBeNull();

		manager.destroy();

		expect(trackStopMock).toHaveBeenCalled();
		expect(headerHost.querySelector('.lumina-voice-view-action')).toBeNull();
		expect(document.querySelector('.lumina-voice-overlay-root')).toBeNull();
		expect(get(voiceStore).status).toBe('idle');
		headerHost.remove();
	});

	it('닫힌 마크다운 뷰의 detached 버튼은 syncMarkdownViewActions() 시 정리되어 스토어 갱신에서 제외된다', async () => {
		grantVoiceEntitlement();
		const closedHost = document.createElement('div');
		const activeHost = document.createElement('div');
		document.body.appendChild(closedHost);
		document.body.appendChild(activeHost);

		let closedBtn!: HTMLElement;
		let activeBtn!: HTMLElement;
		const closedView = {
			addAction: vi.fn((_icon: string, _title: string, _cb: () => void) => {
				closedBtn = document.createElement('button');
				closedHost.appendChild(closedBtn);
				return closedBtn;
			}),
		};
		const activeView = {
			addAction: vi.fn((_icon: string, _title: string, _cb: () => void) => {
				activeBtn = document.createElement('button');
				activeHost.appendChild(activeBtn);
				return activeBtn;
			}),
		};
		const leaves = [{ view: closedView }, { view: activeView }];
		(mockPlugin.app.workspace as unknown as { getLeavesOfType: ReturnType<typeof vi.fn> }).getLeavesOfType =
			vi.fn(() => leaves);

		const manager = new VoiceNoteManager(mockPlugin);
		await manager.init();

		expect(closedBtn).toBeDefined();
		expect(activeBtn).toBeDefined();

		// 첫 번째 탭을 닫아 DOM에서 분리 후 layout-change 동기화 호출
		leaves.shift();
		closedHost.remove();
		manager.syncMarkdownViewActions();

		// 녹음 시작 시 활성 버튼만 is-active로 갱신되고 detached 버튼은 갱신되지 않아야 함
		await manager.startRecording();
		expect(activeBtn.classList.contains('is-active')).toBe(true);
		expect(closedBtn.classList.contains('is-active')).toBe(false);

		manager.destroy();
		activeHost.remove();
	});

	it('새 노트가 생성된 경우 undoReview()는 vault.delete 대신 fileManager.trashFile을 호출한다', async () => {
		grantVoiceEntitlement();

		const createdFile = new TFile();
		createdFile.path = 'Voice Note 2026-01-01.md';
		createdFile.name = 'Voice Note 2026-01-01.md';
		createdFile.basename = 'Voice Note 2026-01-01';
		createdFile.extension = 'md';

		(mockPlugin.app.workspace.getActiveViewOfType as ReturnType<typeof vi.fn>).mockReturnValue(null);
		(mockPlugin.app.workspace.getActiveFile as ReturnType<typeof vi.fn>).mockReturnValue(null);
		(mockPlugin.app.vault.create as ReturnType<typeof vi.fn>).mockResolvedValue(createdFile);
		(mockPlugin.app.vault.getAbstractFileByPath as ReturnType<typeof vi.fn>).mockReturnValue(createdFile);

		vi.spyOn(sttResolver, 'resolveSttEngine').mockReturnValue({
			id: 'mock-stt',
			label: 'Mock STT',
			transcribe: vi.fn().mockResolvedValue({
				text: '새 노트 테스트 음성입니다.',
				segments: [{ startSec: 0, endSec: 2, text: '새 노트 테스트 음성입니다.' }],
				engineLabel: 'Mock STT',
			}),
		});
		vi.spyOn(llmProviders, 'createProvider').mockReturnValue({
			providerId: 'prov-1',
			listModels: vi.fn(),
			chat: vi.fn().mockResolvedValue({ content: '정리된 새 노트 본문' }),
			stream: vi.fn(),
			embed: vi.fn(),
		});

		const manager = new VoiceNoteManager(mockPlugin);
		await manager.init();
		await manager.startRecording();
		await manager.stopAndProcess();

		expect(get(voiceStore).reviewResult?.createdNewFile).toBe(true);

		await manager.undoReview();

		expect(mockPlugin.app.fileManager.trashFile).toHaveBeenCalledWith(createdFile);
		expect(mockPlugin.app.vault.delete).not.toHaveBeenCalled();
		expect(get(voiceStore).status).toBe('idle');

		manager.destroy();
	});

	it('openAudioFilePicker()는 인라인 스타일 대신 lumina-voice-file-input 클래스를 부여한다', async () => {
		grantVoiceEntitlement();
		const clickSpy = vi.spyOn(HTMLInputElement.prototype, 'click').mockImplementation(() => {});

		const manager = new VoiceNoteManager(mockPlugin);
		await manager.init();
		manager.openAudioFilePicker();

		const input = document.body.querySelector<HTMLInputElement>('input.lumina-voice-file-input');
		expect(input).not.toBeNull();
		expect(input?.type).toBe('file');
		expect(input?.accept).toBe('audio/*,.m4a,.mp3,.wav,.webm,.ogg');
		expect(input?.style.display).toBe('');
		expect(clickSpy).toHaveBeenCalledTimes(1);

		input?.dispatchEvent(new Event('cancel'));
		expect(document.body.querySelector('input.lumina-voice-file-input')).toBeNull();

		manager.destroy();
	});

	it('STT 파이프라인 실패 시 stopAndProcess()는 IndexedDB 백업을 삭제하지 않고 보존한다', async () => {
		grantVoiceEntitlement();
		vi.mocked(recoveryStore.hasBackupSession).mockResolvedValue(true);
		vi.spyOn(sttResolver, 'resolveSttEngine').mockReturnValue({
			id: 'mock-stt',
			label: 'Mock STT',
			transcribe: vi.fn().mockRejectedValue(new Error('Network timeout')),
		});

		const manager = new VoiceNoteManager(mockPlugin);
		await manager.init();
		await manager.startRecording();
		await manager.stopAndProcess();

		expect(recoveryStore.clearBackupSession).not.toHaveBeenCalled();
		expect(get(voiceStore).status).toBe('error');
		expect(get(voiceStore).hasRecoverableSession).toBe(true);

		manager.destroy();
	});

	it('모바일 환경에서 local-whisper 설정 시 에러 차단 대신 오디오를 볼트에 저장하고 대기 마커를 삽입한다', async () => {
		const origIsMobile = Platform.isMobile;
		grantVoiceEntitlement();
		mockPlugin.settings.voiceNote = {
			...(mockPlugin.settings.voiceNote ?? {}),
			sttMode: 'local-whisper',
			audioFolder: 'Attachments/Voice',
		};
		const createProviderSpy = vi.spyOn(llmProviders, 'createProvider');

		try {
			(Platform as { isMobile: boolean }).isMobile = true;
			const manager = new VoiceNoteManager(mockPlugin);
			await manager.init();
			await manager.startRecording();

			expect(navigator.mediaDevices.getUserMedia).toHaveBeenCalledTimes(1);
			expect(get(voiceStore).status).toBe('recording');
			expect(get(voiceStore).isDeferredCapture).toBe(true);

			await manager.stopAndProcess();

			expect(mockPlugin.app.vault.createBinary).toHaveBeenCalledTimes(1);
			expect(createProviderSpy).not.toHaveBeenCalled();
			expect(fakeDocContent).toContain('<!-- lumina-voice:pending');
			expect(fakeDocContent).toContain('![[Attachments/Voice/recording_');
			expect(get(voiceStore).status).toBe('idle');
			expect(get(voiceStore).isDeferredCapture).toBe(false);
			manager.destroy();
		} finally {
			(Platform as { isMobile: boolean }).isMobile = origIsMobile;
		}
	});

	it('모바일 환경에서 local-whisper 설정 시 openAudioFilePicker()로 선택한 오디오도 볼트에 저장하고 대기 마커를 삽입한다', async () => {
		const origIsMobile = Platform.isMobile;
		grantVoiceEntitlement();
		mockPlugin.settings.voiceNote = {
			...(mockPlugin.settings.voiceNote ?? {}),
			sttMode: 'local-whisper',
			audioFolder: 'Attachments/Voice',
		};
		const createProviderSpy = vi.spyOn(llmProviders, 'createProvider');

		try {
			(Platform as { isMobile: boolean }).isMobile = true;
			const manager = new VoiceNoteManager(mockPlugin);
			await manager.init();
			manager.openAudioFilePicker();

			const input = document.body.querySelector<HTMLInputElement>('input.lumina-voice-file-input');
			expect(input).not.toBeNull();

			const mockAudioFile = new File([new Uint8Array([10, 20, 30])], 'memo.m4a', {
				type: 'audio/mp4',
			});
			Object.defineProperty(input, 'files', {
				configurable: true,
				value: [mockAudioFile],
			});
			input?.dispatchEvent(new Event('change'));
			await new Promise((r) => setTimeout(r, 20));

			expect(mockPlugin.app.vault.createBinary).toHaveBeenCalledTimes(1);
			expect(createProviderSpy).not.toHaveBeenCalled();
			expect(fakeDocContent).toContain('<!-- lumina-voice:pending');
			expect(fakeDocContent).toContain('![[Attachments/Voice/memo');
			expect(get(voiceStore).status).toBe('idle');
			manager.destroy();
		} finally {
			(Platform as { isMobile: boolean }).isMobile = origIsMobile;
		}
	});

	it('모바일에서 mobileCaptureMode=defer-to-desktop 설정 시 클라우드 STT가 있어도 즉시 변환하지 않고 볼트에 저장한다', async () => {
		const origIsMobile = Platform.isMobile;
		grantVoiceEntitlement();
		mockPlugin.settings.voiceNote = {
			...(mockPlugin.settings.voiceNote ?? {}),
			sttMode: 'auto',
			mobileCaptureMode: 'defer-to-desktop',
			audioFolder: 'Attachments/Voice',
		};
		const resolveSpy = vi.spyOn(sttResolver, 'resolveSttEngine');

		try {
			(Platform as { isMobile: boolean }).isMobile = true;
			const manager = new VoiceNoteManager(mockPlugin);
			await manager.init();
			await manager.startRecording();
			await manager.stopAndProcess();

			expect(resolveSpy).not.toHaveBeenCalled();
			expect(mockPlugin.app.vault.createBinary).toHaveBeenCalledTimes(1);
			expect(fakeDocContent).toContain('<!-- lumina-voice:pending');
			expect(get(voiceStore).status).toBe('idle');
			manager.destroy();
		} finally {
			(Platform as { isMobile: boolean }).isMobile = origIsMobile;
		}
	});

	it('모바일에서 mobileCaptureMode=auto이고 클라우드 STT가 연결되어 있으면 기존대로 즉시 변환을 수행한다', async () => {
		const origIsMobile = Platform.isMobile;
		grantVoiceEntitlement();
		mockPlugin.settings.voiceNote = {
			...(mockPlugin.settings.voiceNote ?? {}),
			sttMode: 'auto',
			mobileCaptureMode: 'auto',
			audioStorageMode: 'discard',
		};
		const transcribeSpy = vi.fn().mockResolvedValue({
			text: '모바일 즉시 변환 테스트',
			segments: [{ startSec: 0, endSec: 2, text: '모바일 즉시 변환 테스트' }],
			engineLabel: 'OpenAI (whisper-1)',
		});
		vi.spyOn(sttResolver, 'resolveSttEngine').mockReturnValue({
			id: 'mock-stt',
			label: 'Mock STT',
			transcribe: transcribeSpy,
		});
		vi.spyOn(llmProviders, 'createProvider').mockReturnValue({
			providerId: 'prov-1',
			chat: vi.fn().mockResolvedValue({ content: '모바일 정리 결과' }),
		} as unknown as ReturnType<typeof llmProviders.createProvider>);

		try {
			(Platform as { isMobile: boolean }).isMobile = true;
			const manager = new VoiceNoteManager(mockPlugin);
			await manager.init();
			await manager.startRecording();
			expect(get(voiceStore).isDeferredCapture).toBe(false);

			await manager.stopAndProcess();
			expect(transcribeSpy).toHaveBeenCalledTimes(1);
			expect(fakeDocContent).toContain('모바일 정리 결과');
			expect(fakeDocContent).not.toContain('lumina-voice:pending');
			manager.destroy();
		} finally {
			(Platform as { isMobile: boolean }).isMobile = origIsMobile;
		}
	});

	it('데스크톱에서 동기화된 대기 음성 노트를 processAllPendingItems()로 변환해 마커 블록만 제자리 치환한다', async () => {
		grantVoiceEntitlement();

		const noteFile = new TFile();
		noteFile.path = 'Notes/SyncNote.md';
		noteFile.name = 'SyncNote.md';
		noteFile.basename = 'SyncNote';
		noteFile.extension = 'md';
		noteFile.stat = { size: 200, ctime: 1, mtime: 1 };

		const audioFile = new TFile();
		audioFile.path = 'Attachments/Voice/mobile_rec.m4a';
		audioFile.name = 'mobile_rec.m4a';
		audioFile.basename = 'mobile_rec';
		audioFile.extension = 'm4a';
		audioFile.stat = { size: 4096, ctime: 1, mtime: Date.now() - 10_000 };

		let syncedNoteContent = [
			'# 모바일 메모',
			'',
			'<!-- lumina-voice:pending id="v_sync_1" audio="Attachments/Voice/mobile_rec.m4a" template="clean" -->',
			'![[Attachments/Voice/mobile_rec.m4a]]',
			'> [!info] 대기 중',
			'<!-- /lumina-voice:pending -->',
			'',
			'기존 사용자 본문 유지',
		].join('\n');

		const vaultMock = mockPlugin.app.vault as unknown as {
			getMarkdownFiles: ReturnType<typeof vi.fn>;
			getAbstractFileByPath: ReturnType<typeof vi.fn>;
			cachedRead: ReturnType<typeof vi.fn>;
			readBinary: ReturnType<typeof vi.fn>;
			process: ReturnType<typeof vi.fn>;
		};
		vaultMock.getMarkdownFiles = vi.fn().mockReturnValue([noteFile]);
		vaultMock.getAbstractFileByPath = vi.fn((p: string) => {
			if (p === noteFile.path) return noteFile;
			if (p === audioFile.path) return audioFile;
			return null;
		});
		vaultMock.cachedRead = vi.fn().mockImplementation(async () => syncedNoteContent);
		vaultMock.readBinary = vi.fn().mockResolvedValue(new ArrayBuffer(16));
		vaultMock.process = vi.fn(async (_file: TFile, fn: (data: string) => string) => {
			syncedNoteContent = fn(syncedNoteContent);
			return syncedNoteContent;
		});

		const transcribeSpy = vi.fn().mockResolvedValue({
			text: '데스크톱에서 로컬 변환한 내용입니다.',
			segments: [{ startSec: 0, endSec: 4, text: '데스크톱에서 로컬 변환한 내용입니다.' }],
			engineLabel: 'Local Whisper',
		});
		vi.spyOn(sttResolver, 'resolveSttEngine').mockReturnValue({
			id: 'stt-local-whisper',
			label: 'Local Whisper',
			transcribe: transcribeSpy,
		});
		vi.spyOn(llmProviders, 'createProvider').mockReturnValue({
			providerId: 'prov-1',
			chat: vi.fn().mockResolvedValue({ content: '> [!summary] 요약\n> - 동기화 변환 완료' }),
		} as unknown as ReturnType<typeof llmProviders.createProvider>);

		const manager = new VoiceNoteManager(mockPlugin);
		await manager.init();
		await manager.processAllPendingItems();

		expect(transcribeSpy).toHaveBeenCalledTimes(1);
		expect(vaultMock.process).toHaveBeenCalledTimes(1);
		expect(syncedNoteContent).toContain('# 모바일 메모');
		expect(syncedNoteContent).toContain('기존 사용자 본문 유지');
		expect(syncedNoteContent).toContain('![[Attachments/Voice/mobile_rec.m4a]]');
		expect(syncedNoteContent).toContain('> - 동기화 변환 완료');
		expect(syncedNoteContent).not.toContain('lumina-voice:pending');
		expect(get(voiceStore).pendingItems).toEqual([]);
		expect(get(voiceStore).status).toBe('review');

		manager.destroy();
	});

	it('Freemium(무료 노출) 상태에서는 clean/verbatim만 허용하고 meeting은 차단하며, clean 실행 시 자동 위키링크·고유명사 사전은 제외된다', async () => {
		setReleasedFeatures(['voice-note']);
		mockPlugin.settings.voiceNote = {
			audioStorageMode: 'discard',
			autoWikiLink: true,
			customVocabulary: ['SecretGlossaryTerm'],
		};

		const transcribeSpy = vi.fn().mockResolvedValue({
			text: '무료 받아쓰기 원문입니다. Meeting 관련 메모.',
			segments: [{ startSec: 0, endSec: 3, text: '무료 받아쓰기 원문입니다. Meeting 관련 메모.' }],
			engineLabel: 'OpenAI (whisper-1)',
		});
		vi.spyOn(sttResolver, 'resolveSttEngine').mockReturnValue({
			id: 'mock-stt',
			label: 'Mock STT',
			transcribe: transcribeSpy,
		});
		const chatSpy = vi.fn().mockResolvedValue({
			content: '## 깔끔 정리\n무료 정리 본문이며 Meeting 단어를 포함합니다.',
		});
		const createProviderSpy = vi.spyOn(llmProviders, 'createProvider').mockReturnValue({
			providerId: 'prov-1',
			listModels: vi.fn(),
			chat: chatSpy,
			stream: vi.fn(),
			embed: vi.fn(),
		});

		const manager = new VoiceNoteManager(mockPlugin);
		await manager.init();
		await manager.startRecording();
		// 기본 템플릿은 clean으로 시작
		expect(get(voiceStore).templateId).toBe('clean');

		// meeting(Pro 전용) 선택 시 차단되어 clean 유지
		manager.setTemplateId('meeting');
		expect(get(voiceStore).templateId).toBe('clean');

		// verbatim 전환 시 LLM 미호출로 순수 받아쓰기 반영
		manager.setTemplateId('verbatim');
		expect(get(voiceStore).templateId).toBe('verbatim');

		await manager.stopAndProcess();
		expect(transcribeSpy).toHaveBeenCalledTimes(1);
		expect(createProviderSpy).not.toHaveBeenCalled();
		expect(fakeDocContent).toContain('무료 받아쓰기 원문입니다.');

		// 검토 바에서 meeting 재정리는 차단되고, clean 재정리는 LLM 호출 + 위키링크/고유명사 사전 제외로 실행
		await manager.reprocessWithTemplate('meeting');
		expect(createProviderSpy).not.toHaveBeenCalled();
		expect(get(voiceStore).reviewResult?.templateId).toBe('verbatim');

		await manager.reprocessWithTemplate('clean');
		expect(createProviderSpy).toHaveBeenCalledTimes(1);
		expect(chatSpy).toHaveBeenCalledTimes(1);
		const passedMessages = chatSpy.mock.calls[0][0] as Array<{ content: string }>;
		expect(passedMessages[1]?.content ?? '').not.toContain('SecretGlossaryTerm');
		expect(get(voiceStore).reviewResult?.templateId).toBe('clean');
		expect(fakeDocContent).toContain('## 깔끔 정리');
		expect(fakeDocContent).not.toContain('[[Meeting]]');

		manager.destroy();
	});

	it('Freemium 상태에서 5분(300초) 도달 시 녹음을 끊지 않고 연장 녹음으로 전환하며, 종료 시 전체 원본을 볼트에 저장하고 앞 5분만 변환하며 5분 초과 파일 변환은 차단된다', async () => {
		setReleasedFeatures(['voice-note']);
		vi.useFakeTimers();

		const trimmedBlob = new Blob([new Uint8Array([9, 8, 7])], { type: 'audio/wav' });
		const trimSpy = vi.spyOn(audioChunker, 'trimAudioBlobToMaxDuration').mockResolvedValue({
			blob: trimmedBlob,
			filename: 'trimmed_part000.wav',
		});

		const transcribeSpy = vi.fn().mockResolvedValue({
			text: '앞 5분 구간 받아쓰기',
			segments: [{ startSec: 0, endSec: 300, text: '앞 5분 구간 받아쓰기' }],
			engineLabel: 'Mock STT',
		});
		vi.spyOn(sttResolver, 'resolveSttEngine').mockReturnValue({
			id: 'mock-stt',
			label: 'Mock STT',
			transcribe: transcribeSpy,
		});
		vi.spyOn(llmProviders, 'createProvider').mockReturnValue({
			providerId: 'prov-1',
			listModels: vi.fn(),
			chat: vi.fn().mockResolvedValue({ content: '## 깔끔 정리\n앞 5분 정리본' }),
			stream: vi.fn(),
			embed: vi.fn(),
		});

		const manager = new VoiceNoteManager(mockPlugin);
		try {
			await manager.init();
			await manager.startRecording();

			// 4분 30초(270초) 사전 경고 구간에서는 계속 녹음 유지
			await vi.advanceTimersByTimeAsync(270_000);
			expect(get(voiceStore).status).toBe('recording');
			expect(get(voiceStore).freeLimitExceeded).toBe(false);

			// 5분(300초) 도달 시에도 강제 종료하지 않고 freeLimitExceeded 상태로 녹음 계속 유지
			await vi.advanceTimersByTimeAsync(30_000);
			expect(get(voiceStore).status).toBe('recording');
			expect(get(voiceStore).freeLimitExceeded).toBe(true);
			expect(transcribeSpy).not.toHaveBeenCalled();

			// 사용자가 직접 종료하면 전체 원본 오디오는 볼트에 안전 저장되고 앞 5분 트림 Blob만 STT로 전송됨
			await manager.stopAndProcess();
			expect(mockPlugin.app.vault.createBinary).toHaveBeenCalledTimes(1);
			expect(trimSpy).toHaveBeenCalledTimes(1);
			expect(transcribeSpy).toHaveBeenCalledTimes(1);
			expect(transcribeSpy.mock.calls[0][0]).toBe(trimmedBlob);
			expect(get(voiceStore).status).toBe('review');
			expect(get(voiceStore).stoppedByFreeLimit).toBe(true);
			expect(get(voiceStore).freeLimitExceeded).toBe(false);
			expect(fakeDocContent).toContain('![[Attachments/Voice/recording_');

			// 5분 초과 볼트 오디오 파일 직접 변환은 기존과 동일하게 차단됨
			await manager.applyReview();
			vi.spyOn(audioChunker, 'measureAudioBlobDurationSec').mockResolvedValue(305);
			(mockPlugin.app.vault as unknown as { readBinary: ReturnType<typeof vi.fn> }).readBinary =
				vi.fn().mockResolvedValue(new ArrayBuffer(16));

			const longAudioFile = new TFile();
			longAudioFile.path = 'Recordings/long.m4a';
			longAudioFile.name = 'long.m4a';
			longAudioFile.extension = 'm4a';

			await manager.transcribeVaultFile(longAudioFile);
			expect(transcribeSpy).toHaveBeenCalledTimes(1);
			expect(get(voiceStore).status).toBe('idle');
		} finally {
			manager.destroy();
			vi.useRealTimers();
		}
	});

	it('미완료 녹음 백업 복구(recoverUnfinishedSession)와 폐기(discardUnfinishedSession)가 정상 동작한다', async () => {
		grantVoiceEntitlement();
		const chunk = new Blob([new Uint8Array([1, 2, 3, 4])], { type: 'audio/webm' });

		vi.spyOn(recoveryStore, 'hasBackupSession').mockResolvedValue(true);
		vi.spyOn(recoveryStore, 'loadBackupSession').mockResolvedValueOnce({
			id: 'active',
			chunks: [chunk],
			mimeType: 'audio/webm',
			elapsedSec: 25,
			targetFilePath: 'Notes/Meeting.md',
			templateId: 'clean',
			updatedAt: Date.now(),
		});

		vi.spyOn(sttResolver, 'resolveSttEngine').mockReturnValue({
			id: 'mock-stt',
			label: 'Mock STT',
			transcribe: vi.fn().mockResolvedValue({
				text: '복구된 녹음 전사 텍스트입니다.',
				segments: [{ startSec: 0, endSec: 5, text: '복구된 녹음 전사 텍스트입니다.' }],
				engineLabel: 'Mock STT',
			}),
		});
		vi.spyOn(llmProviders, 'createProvider').mockReturnValue({
			providerId: 'prov-1',
			chat: vi.fn().mockResolvedValue({ content: '복구된 요약 노트' }),
		} as unknown as ReturnType<typeof llmProviders.createProvider>);

		const manager = new VoiceNoteManager(mockPlugin);
		await manager.init();
		expect(get(voiceStore).hasRecoverableSession).toBe(true);

		await manager.recoverUnfinishedSession();
		expect(get(voiceStore).status).toBe('review');
		expect(get(voiceStore).hasRecoverableSession).toBe(false);
		expect(recoveryStore.clearBackupSession).toHaveBeenCalledTimes(1);
		expect(fakeDocContent).toContain('복구된 요약 노트');

		// discardUnfinishedSession 테스트
		await manager.applyReview();
		await manager.discardUnfinishedSession();
		expect(recoveryStore.clearBackupSession).toHaveBeenCalledTimes(2);
		expect(get(voiceStore).hasRecoverableSession).toBe(false);
		expect(document.querySelector('.lumina-voice-overlay-root')).toBeNull();

		manager.destroy();
	});

	it('replaceWithRawTranscriptOnly, transcribeVaultFile 정상 경로, saveAudioToVault 충돌 회피를 검증한다', async () => {
		grantVoiceEntitlement();
		mockPlugin.settings.voiceNote = {
			audioStorageMode: 'vault',
			audioFolder: 'Attachments/Voice',
			autoWikiLink: false,
		};

		const audioFile = new TFile();
		audioFile.path = 'Recordings/clip.m4a';
		audioFile.name = 'clip.m4a';
		audioFile.extension = 'm4a';
		(mockPlugin.app.vault as unknown as { readBinary: ReturnType<typeof vi.fn> }).readBinary =
			vi.fn().mockResolvedValue(new ArrayBuffer(32));

		vi.spyOn(sttResolver, 'resolveSttEngine').mockReturnValue({
			id: 'mock-stt',
			label: 'Mock STT',
			transcribe: vi.fn().mockResolvedValue({
				text: '원본 전사 텍스트 그대로',
				segments: [{ startSec: 0, endSec: 3, text: '원본 전사 텍스트 그대로' }],
				engineLabel: 'Mock STT',
			}),
		});
		const chatSpy = vi.fn().mockResolvedValue({ content: 'LLM 가공 결과' });
		vi.spyOn(llmProviders, 'createProvider').mockReturnValue({
			providerId: 'prov-1',
			chat: chatSpy,
		} as unknown as ReturnType<typeof llmProviders.createProvider>);

		const manager = new VoiceNoteManager(mockPlugin);
		try {
			await manager.init();

			// 1) transcribeVaultFile 정상 변환 후 replaceWithRawTranscriptOnly 호출
			await manager.transcribeVaultFile(audioFile);
			expect(get(voiceStore).status).toBe('review');
			expect(fakeDocContent).toContain('LLM 가공 결과');

			await manager.replaceWithRawTranscriptOnly();
			expect(chatSpy).toHaveBeenCalledTimes(1); // 추가 LLM 호출 없음
			expect(get(voiceStore).templateId).toBe('verbatim');
			expect(fakeDocContent).toContain('원본 전사 텍스트 그대로');

			// 2) audioStorageMode='vault' 저장 시 동일 파일명이 이미 있으면 타임스탬프 접미사 부여
			await manager.applyReview();
			const createBinarySpy = mockPlugin.app.vault.createBinary as ReturnType<typeof vi.fn>;
			(mockPlugin.app.vault.getAbstractFileByPath as ReturnType<typeof vi.fn>).mockImplementation(
				(p: string) => {
					if (p.startsWith('Attachments/Voice/recording_')) return new TFile();
					return null;
				},
			);
			await manager.startRecording();
			await manager.stopAndProcess();
			expect(createBinarySpy).toHaveBeenCalledTimes(1);
			const savedPath = createBinarySpy.mock.calls[0][0] as string;
			expect(savedPath).toMatch(/^Attachments\/Voice\/recording_.*_\d+\./);
		} finally {
			manager.destroy();
		}
	});

	it('노트 내 #lumina-ts=초 링크 클릭 시 오디오 재생 시점을 이동하고, 마이크 권한 거부 시 error 상태 후 dismissError로 복구한다', async () => {
		grantVoiceEntitlement();

		const manager = new VoiceNoteManager(mockPlugin);
		await manager.init();

		// 1) #lumina-ts=75 클릭 -> audio.currentTime = 75 & play()
		const viewWrap = document.createElement('div');
		viewWrap.className = 'markdown-reading-view';
		const audioEl = document.createElement('audio');
		const playSpy = vi.fn().mockResolvedValue(undefined);
		audioEl.play = playSpy;
		const linkEl = document.createElement('a');
		linkEl.setAttribute('href', '#lumina-ts=75');
		viewWrap.appendChild(audioEl);
		viewWrap.appendChild(linkEl);
		document.body.appendChild(viewWrap);

		linkEl.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
		expect(audioEl.currentTime).toBe(75);
		expect(playSpy).toHaveBeenCalledTimes(1);
		viewWrap.remove();

		// 2) getUserMedia 권한 거부(NotAllowedError) -> status: 'error' -> dismissError() 복구
		const deniedErr = new Error('Permission denied');
		deniedErr.name = 'NotAllowedError';
		(navigator.mediaDevices.getUserMedia as ReturnType<typeof vi.fn>).mockRejectedValueOnce(deniedErr);

		await manager.startRecording();
		expect(get(voiceStore).status).toBe('error');
		expect(get(voiceStore).errorMessage).toBeTruthy();

		manager.dismissError();
		expect(get(voiceStore).status).toBe('idle');
		expect(get(voiceStore).errorMessage).toBeNull();

		manager.destroy();
	});

	it('로컬 Whisper 모델 설정(label)이 변경되면 기존 워커 엔진을 destroy하고 새 모델 엔진으로 교체한다', async () => {
		grantVoiceEntitlement();
		vi.spyOn(llmProviders, 'createProvider').mockReturnValue({
			providerId: 'prov-1',
			listModels: vi.fn(),
			chat: vi.fn().mockResolvedValue({ content: '정리된 텍스트' }),
			stream: vi.fn(),
			embed: vi.fn(),
		});
		const destroyTinySpy = vi.fn();
		const transcribeTinySpy = vi.fn().mockResolvedValue({
			text: 'tiny 결과',
			segments: [{ startSec: 0, endSec: 1, text: 'tiny 결과' }],
			engineLabel: 'Local Whisper (whisper-tiny)',
		});
		const transcribeSmallSpy = vi.fn().mockResolvedValue({
			text: 'small 결과',
			segments: [{ startSec: 0, endSec: 1, text: 'small 결과' }],
			engineLabel: 'Local Whisper (whisper-small)',
		});

		const resolveSpy = vi
			.spyOn(sttResolver, 'resolveSttEngine')
			.mockReturnValueOnce({
				id: 'stt-local-whisper',
				label: 'Local Whisper (whisper-tiny)',
				transcribe: transcribeTinySpy,
				destroy: destroyTinySpy,
			})
			.mockReturnValueOnce({
				id: 'stt-local-whisper',
				label: 'Local Whisper (whisper-small)',
				transcribe: transcribeSmallSpy,
			});

		const manager = new VoiceNoteManager(mockPlugin);
		await manager.init();

		await manager.startRecording();
		await manager.stopAndProcess();
		expect(transcribeTinySpy).toHaveBeenCalledTimes(1);
		expect(destroyTinySpy).not.toHaveBeenCalled();

		await manager.startRecording();
		await manager.stopAndProcess();
		expect(destroyTinySpy).toHaveBeenCalledTimes(1);
		expect(transcribeSmallSpy).toHaveBeenCalledTimes(1);
		expect(resolveSpy).toHaveBeenCalledTimes(2);

		manager.destroy();
	});

	it('saveUnfinishedSessionOnly는 STT API를 호출하지 않고 원본 오디오와 대기 마커를 볼트에 저장한 뒤 백업을 정리한다', async () => {
		grantVoiceEntitlement();
		const transcribeSpy = vi.fn();
		vi.spyOn(sttResolver, 'resolveSttEngine').mockReturnValue({
			id: 'mock-stt',
			label: 'Mock STT',
			transcribe: transcribeSpy,
		});

		const chunk = new Blob([new Uint8Array([1, 2, 3, 4])], { type: 'audio/webm' });
		vi.spyOn(recoveryStore, 'hasBackupSession').mockResolvedValue(true);
		vi.spyOn(recoveryStore, 'loadBackupSession').mockResolvedValueOnce({
			id: 'active',
			chunks: [chunk],
			mimeType: 'audio/webm',
			elapsedSec: 42,
			targetFilePath: 'Notes/Meeting.md',
			templateId: 'clean',
			updatedAt: Date.now(),
		});

		const manager = new VoiceNoteManager(mockPlugin);
		await manager.init();
		expect(get(voiceStore).hasRecoverableSession).toBe(true);

		await manager.saveUnfinishedSessionOnly();

		expect(transcribeSpy).not.toHaveBeenCalled();
		expect(get(voiceStore).hasRecoverableSession).toBe(false);
		expect(fakeDocContent).toContain('lumina-voice:pending');
		expect(recoveryStore.clearBackupSession).toHaveBeenCalledTimes(1);

		manager.destroy();
	});

	it('replaceMarkdownBlockPreservingEol은 CRLF 노트에서도 되돌리기 및 템플릿 재정리 시 줄바꿈을 유지하며 치환한다', () => {
		const crlfNote = '# 제목\r\n\r\n> [!summary] 요약\r\n> - 항목 1\r\n\r\n본문 끝';
		const lfBlock = '> [!summary] 요약\n> - 항목 1';

		const replaced = replaceMarkdownBlockPreservingEol(
			crlfNote,
			lfBlock,
			'## 회의록\n- 결정 사항',
		);
		expect(replaced.replaced).toBe(true);
		expect(replaced.updated).toBe('# 제목\r\n\r\n## 회의록\r\n- 결정 사항\r\n\r\n본문 끝');

		const undone = replaceMarkdownBlockPreservingEol(crlfNote, lfBlock, '');
		expect(undone.replaced).toBe(true);
		expect(undone.updated).toBe('# 제목\r\n\r\n\r\n\r\n본문 끝');
	});

	it('openAudioFilePicker()는 데스크톱에서도 포커스 복귀 500ms 후 지연된 change 이벤트를 처리할 수 있고 3000ms 뒤 정리된다', async () => {
		vi.useFakeTimers();
		grantVoiceEntitlement();
		const origIsMobile = Platform.isMobile;
		Platform.isMobile = false;
		vi.spyOn(HTMLInputElement.prototype, 'click').mockImplementation(() => {});

		const manager = new VoiceNoteManager(mockPlugin);
		try {
			await manager.init();
			manager.openAudioFilePicker();

			const input = document.body.querySelector<HTMLInputElement>('input.lumina-voice-file-input');
			expect(input).not.toBeNull();

			window.dispatchEvent(new Event('focus'));
			await vi.advanceTimersByTimeAsync(500);
			// OneDrive/Flatpak 지연 시나리오: 500ms 시점에는 아직 DOM에 유지됨
			expect(document.body.querySelector('input.lumina-voice-file-input')).toBe(input);

			// 선택 없이 3000ms 경과 시 정리됨
			await vi.advanceTimersByTimeAsync(2600);
			expect(document.body.querySelector('input.lumina-voice-file-input')).toBeNull();
		} finally {
			Platform.isMobile = origIsMobile;
			vi.useRealTimers();
			manager.destroy();
		}
	});

	it('checkFreeAudioDurationAllowed는 길이 측정 실패(null) 시 용량 기반 보수적 상한(>10MB 압축, >25MB 비압축)으로 대용량 우회를 차단한다', async () => {
		resetEntitlementState();
		setReleasedFeatures(['voice-note']);
		vi.spyOn(audioChunker, 'measureAudioBlobDurationSec').mockResolvedValue(null);
		const upgradeSpy = vi.spyOn(proUpgradeModal, 'requestProUpgrade').mockImplementation(() => {});
		const onBlocked = vi.fn();

		// 1) 소용량(<10MB) 측정 실패 파일은 허용
		const smallCompressed = { size: 2 * 1024 * 1024, type: 'audio/mpeg' } as unknown as Blob;
		expect(await checkFreeAudioDurationAllowed(mockPlugin.app, smallCompressed, onBlocked)).toBe(true);
		expect(onBlocked).not.toHaveBeenCalled();

		// 2) >10MB 압축 오디오 측정 실패 시 차단
		const largeCompressed = { size: 12 * 1024 * 1024, type: 'audio/mpeg' } as unknown as Blob;
		expect(await checkFreeAudioDurationAllowed(mockPlugin.app, largeCompressed, onBlocked)).toBe(false);
		expect(onBlocked).toHaveBeenCalledTimes(1);
		expect(upgradeSpy).toHaveBeenCalledTimes(1);

		// 3) >25MB 비압축 오디오(예: 모바일 OOM 방어 생략) 측정 실패 시 차단
		const largeWav = { size: 26 * 1024 * 1024, type: 'audio/wav' } as unknown as Blob;
		expect(await checkFreeAudioDurationAllowed(mockPlugin.app, largeWav, onBlocked)).toBe(false);
		expect(onBlocked).toHaveBeenCalledTimes(2);
		expect(upgradeSpy).toHaveBeenCalledTimes(2);
	});

	it('checkFreeAudioDurationAllowed는 무료 5분 자동 종료 지연 오차(<=302초)는 허용하고 그 이상은 차단한다', async () => {
		resetEntitlementState();
		setReleasedFeatures(['voice-note']);
		const measureSpy = vi.spyOn(audioChunker, 'measureAudioBlobDurationSec');
		const upgradeSpy = vi.spyOn(proUpgradeModal, 'requestProUpgrade').mockImplementation(() => {});
		const onBlocked = vi.fn();
		const blob = { size: 1024 * 1024, type: 'audio/webm' } as unknown as Blob;

		// 1) MediaRecorder 종료 지연으로 301.8초가 된 자동 종료 녹음은 허용
		measureSpy.mockResolvedValueOnce(301.8);
		expect(await checkFreeAudioDurationAllowed(mockPlugin.app, blob, onBlocked)).toBe(true);
		expect(onBlocked).not.toHaveBeenCalled();
		expect(upgradeSpy).not.toHaveBeenCalled();

		// knownDurationSec 경로에서도 300.5초 허용
		expect(await checkFreeAudioDurationAllowed(mockPlugin.app, blob, onBlocked, 300.5)).toBe(true);
		expect(onBlocked).not.toHaveBeenCalled();
		expect(upgradeSpy).not.toHaveBeenCalled();

		// 2) 허용 오차(302초)를 명백히 초과한 302.5초/305초 녹음은 차단
		measureSpy.mockResolvedValueOnce(302.5);
		expect(await checkFreeAudioDurationAllowed(mockPlugin.app, blob, onBlocked)).toBe(false);
		expect(onBlocked).toHaveBeenCalledTimes(1);
		expect(upgradeSpy).toHaveBeenCalledTimes(1);

		expect(await checkFreeAudioDurationAllowed(mockPlugin.app, blob, onBlocked, 305)).toBe(false);
		expect(onBlocked).toHaveBeenCalledTimes(2);
		expect(upgradeSpy).toHaveBeenCalledTimes(2);
	});

	it('Freemium 상태에서 5분 초과 녹음 종료 시 트림 불가(null)면 STT 없이 전체 원본 오디오와 안내 콜아웃만 노트에 안전 저장한다', async () => {
		setReleasedFeatures(['voice-note']);
		vi.useFakeTimers();

		vi.spyOn(audioChunker, 'trimAudioBlobToMaxDuration').mockResolvedValue(null);
		const transcribeSpy = vi.fn();
		vi.spyOn(sttResolver, 'resolveSttEngine').mockReturnValue({
			id: 'mock-stt',
			label: 'Mock STT',
			transcribe: transcribeSpy,
		});
		const upgradeSpy = vi.spyOn(proUpgradeModal, 'requestProUpgrade').mockImplementation(() => {});

		const manager = new VoiceNoteManager(mockPlugin);
		try {
			await manager.init();
			await manager.startRecording();
			await vi.advanceTimersByTimeAsync(305_000);
			expect(get(voiceStore).freeLimitExceeded).toBe(true);

			await manager.stopAndProcess();

			expect(mockPlugin.app.vault.createBinary).toHaveBeenCalledTimes(1);
			expect(transcribeSpy).not.toHaveBeenCalled();
			expect(get(voiceStore).status).toBe('idle');
			expect(get(voiceStore).freeLimitExceeded).toBe(false);
			expect(fakeDocContent).toContain('![[Attachments/Voice/recording_');
			expect(fakeDocContent).toContain('> [!info]');
			expect(fakeDocContent).not.toContain('lumina-voice:pending');
			expect(upgradeSpy).not.toHaveBeenCalled();
		} finally {
			manager.destroy();
			vi.useRealTimers();
		}
	});

	it('모바일 지연 저장(deferred) 모드에서는 무료 사용자라도 5분 경과 시 제한 경고를 띄우거나 freeLimitExceeded를 설정하지 않는다', async () => {
		setReleasedFeatures(['voice-note']);
		vi.useFakeTimers();
		const mutablePlatform = Platform as { isMobile: boolean };
		const origIsMobile = mutablePlatform.isMobile;
		mutablePlatform.isMobile = true;
		mockPlugin.settings.voiceNote = {
			...mockPlugin.settings.voiceNote,
			mobileCaptureMode: 'defer-to-desktop',
		};

		const manager = new VoiceNoteManager(mockPlugin);
		try {
			await manager.init();
			await manager.startRecording();
			expect(get(voiceStore).isDeferredCapture).toBe(true);

			await vi.advanceTimersByTimeAsync(310_000);
			expect(get(voiceStore).status).toBe('recording');
			expect(get(voiceStore).freeLimitExceeded).toBe(false);

			await manager.stopAndProcess();
			expect(mockPlugin.app.vault.createBinary).toHaveBeenCalledTimes(1);
			expect(get(voiceStore).status).toBe('idle');
		} finally {
			manager.destroy();
			mutablePlatform.isMobile = origIsMobile;
			vi.useRealTimers();
		}
	});

	it('Freemium 5분 초과 후 stopAndProcess() 중 recorder.stop()이 onSpeechChunk를 방출해도 실시간 STT 중복 호출을 차단한다', async () => {
		setReleasedFeatures(['voice-note']);
		vi.useFakeTimers();
		mockPlugin.settings.voiceNote = {
			...mockPlugin.settings.voiceNote,
			defaultTemplate: 'verbatim',
		};

		const trimmedBlob = new Blob([new Uint8Array([9, 8, 7])], { type: 'audio/wav' });
		vi.spyOn(audioChunker, 'trimAudioBlobToMaxDuration').mockResolvedValue({
			blob: trimmedBlob,
			filename: 'trimmed.wav',
		});
		const transcribeSpy = vi.fn().mockResolvedValue({
			text: '앞 5분 전사 결과',
			segments: [{ startSec: 0, endSec: 5, text: '앞 5분 전사 결과' }],
			engineLabel: 'OpenAI (whisper-1)',
		});
		vi.spyOn(sttResolver, 'resolveSttEngine').mockReturnValue({
			id: 'mock-stt',
			label: 'Mock STT',
			transcribe: transcribeSpy,
		});

		const manager = new VoiceNoteManager(mockPlugin);
		try {
			await manager.init();
			await manager.startRecording();
			await vi.advanceTimersByTimeAsync(305_000);
			expect(get(voiceStore).freeLimitExceeded).toBe(true);

			const recorderInst = (manager as unknown as {
				recordingController: {
					recorder: {
						callbacks: { onSpeechChunk?: (c: { wavBlob: Blob; offsetSec: number; durationSec: number }) => void };
					};
				};
			}).recordingController.recorder;
			const origStop = VoiceAudioRecorder.prototype.stop;
			vi.spyOn(VoiceAudioRecorder.prototype, 'stop').mockImplementationOnce(async function (this: VoiceAudioRecorder) {
				recorderInst.callbacks.onSpeechChunk?.({
					wavBlob: new Blob([new Uint8Array([1, 2, 3])], { type: 'audio/wav' }),
					offsetSec: 300,
					durationSec: 5,
				});
				return await origStop.call(this);
			});

			await manager.stopAndProcess();

			// recorder.stop() 내부에서 방출된 onSpeechChunk는 무시되고 트림본 전사 1회만 실행
			expect(transcribeSpy).toHaveBeenCalledTimes(1);
			expect(transcribeSpy).toHaveBeenCalledWith(trimmedBlob, 'trimmed.wav', expect.anything());
			expect(mockPlugin.app.vault.createBinary).toHaveBeenCalledTimes(1);
		} finally {
			manager.destroy();
			vi.useRealTimers();
		}
	});

	it('studio-draft 모드에서는 변환 후 볼트 오디오/노트를 즉시 쓰지 않고 draft에 보관하며, saveStudioDraft 호출 시 기록·백업 정리를 수행한다', async () => {
		grantVoiceEntitlement();
		mockPlugin.settings.voiceNote = {
			...mockPlugin.settings.voiceNote,
			audioStorageMode: 'vault',
			defaultTemplate: 'clean',
		};
		(mockPlugin.app.vault as unknown as { getAllLoadedFiles: () => TFile[] }).getAllLoadedFiles =
			vi.fn().mockReturnValue([]);
		const createdNote = new TFile();
		createdNote.path = 'Voice Note 2026-12-27_192000.md';
		vi.mocked(mockPlugin.app.vault.create).mockResolvedValue(createdNote);
		vi.mocked(mockPlugin.app.vault.createBinary).mockResolvedValue(createdNote);
		vi.spyOn(sttResolver, 'resolveSttEngine').mockReturnValue({
			id: 'mock-stt',
			label: 'Mock STT',
			transcribe: vi.fn().mockResolvedValue({
				text: '스튜디오 초안 테스트',
				segments: [{ startSec: 0, endSec: 2, text: '스튜디오 초안 테스트' }],
				engineLabel: 'OpenAI (whisper-1)',
			}),
		});
		const chatSpy = vi.fn().mockResolvedValue({ content: '## 정리\n- 핵심 키워드 반영' });
		vi.spyOn(llmProviders, 'createProvider').mockReturnValue({
			chat: chatSpy,
		} as unknown as ReturnType<typeof llmProviders.createProvider>);
		const clearSpy = vi.spyOn(recoveryStore, 'clearBackupSession').mockResolvedValue(undefined);
		const manager = new VoiceNoteManager(mockPlugin);
		try {
			await manager.init();
			await manager.startRecording({ sessionMode: 'studio-draft' });
			expect(get(voiceStore).sessionMode).toBe('studio-draft');
			expect(get(voiceStore).recordMode).toBe('post-process');

			manager.setStudioMemo('핵심 키워드');
			await manager.stopAndProcess();

			const stateAfterStop = get(voiceStore);
			expect(stateAfterStop.status).toBe('review');
			expect(stateAfterStop.draft).not.toBeNull();
			expect(stateAfterStop.draft?.pendingAudioBlob).not.toBeNull();
			expect(stateAfterStop.draft?.userMemoSnapshot).toBe('핵심 키워드');
			expect(chatSpy).toHaveBeenCalledTimes(1);
			expect(mockPlugin.app.vault.createBinary).not.toHaveBeenCalled();
			expect(mockPlugin.app.vault.create).not.toHaveBeenCalled();
			expect(clearSpy).not.toHaveBeenCalled();

			const saved = await manager.saveStudioDraft();
			expect(saved).toBe(true);
			expect(mockPlugin.app.vault.createBinary).toHaveBeenCalledTimes(1);
			expect(mockPlugin.app.vault.create).toHaveBeenCalledTimes(1);
			expect(clearSpy).toHaveBeenCalledTimes(1);
			expect(get(voiceStore).draft).toBeNull();
			expect(get(voiceStore).status).toBe('idle');
		} finally {
			manager.destroy();
		}
	});

	it('studio-draft 모드에서 discardStudioDraft 호출 시 오디오 파일을 볼트에 쓰지 않고 백업만 정리한다', async () => {
		grantVoiceEntitlement();
		mockPlugin.settings.voiceNote = {
			...mockPlugin.settings.voiceNote,
			audioStorageMode: 'vault',
			defaultTemplate: 'clean',
		};
		(mockPlugin.app.vault as unknown as { getAllLoadedFiles: () => TFile[] }).getAllLoadedFiles =
			vi.fn().mockReturnValue([]);
		vi.spyOn(sttResolver, 'resolveSttEngine').mockReturnValue({
			id: 'mock-stt',
			label: 'Mock STT',
			transcribe: vi.fn().mockResolvedValue({
				text: '폐기할 초안 테스트',
				segments: [{ startSec: 0, endSec: 2, text: '폐기할 초안 테스트' }],
				engineLabel: 'OpenAI (whisper-1)',
			}),
		});
		vi.spyOn(llmProviders, 'createProvider').mockReturnValue({
			chat: vi.fn().mockResolvedValue({ content: '## 정리\n- 폐기 대상' }),
		} as unknown as ReturnType<typeof llmProviders.createProvider>);
		const clearSpy = vi.spyOn(recoveryStore, 'clearBackupSession').mockResolvedValue(undefined);
		const manager = new VoiceNoteManager(mockPlugin);
		try {
			await manager.init();
			await manager.startRecording({ sessionMode: 'studio-draft' });
			await manager.stopAndProcess();
			expect(get(voiceStore).status).toBe('review');
			expect(get(voiceStore).draft).not.toBeNull();

			await manager.discardStudioDraft();
			expect(mockPlugin.app.vault.createBinary).not.toHaveBeenCalled();
			expect(mockPlugin.app.vault.create).not.toHaveBeenCalled();
			expect(clearSpy).toHaveBeenCalledTimes(1);
			expect(get(voiceStore).draft).toBeNull();
			expect(get(voiceStore).status).toBe('idle');
		} finally {
			manager.destroy();
		}
	});

	it('stopAndProcess() 호출 직후 recorder.stop() 완료 전에도 즉시 처리 중 상태로 전환하고, 종료 중 취소 시 후속 전사를 중단한다', async () => {
		grantVoiceEntitlement();
		const transcribeSpy = vi.fn().mockResolvedValue({
			text: '전사 테스트',
			segments: [{ startSec: 0, endSec: 2, text: '전사 테스트' }],
			engineLabel: 'Mock STT',
		});
		vi.spyOn(sttResolver, 'resolveSttEngine').mockReturnValue({
			id: 'mock-stt',
			label: 'Mock STT',
			transcribe: transcribeSpy,
		});

		let resolveStop!: (val: {
			fullBlob: Blob;
			mimeType: string;
			extension: string;
			durationSec: number;
		}) => void;
		vi.spyOn(VoiceAudioRecorder.prototype, 'stop').mockImplementationOnce(
			() =>
				new Promise((resolve) => {
					resolveStop = resolve;
				}),
		);

		const manager = new VoiceNoteManager(mockPlugin);
		try {
			await manager.init();
			await manager.startRecording({ sessionMode: 'studio-draft' });
			expect(get(voiceStore).status).toBe('recording');

			const stopPromise = manager.stopAndProcess();

			// recorder.stop()이 아직 완료되지 않았어도 UI가 즉시 처리 중 상태로 전환되어야 함
			const midState = get(voiceStore);
			expect(midState.status).toBe('transcribing');
			expect(midState.audioLevel).toBe(0);
			expect(midState.progressStep).toBe(1);
			expect(midState.progressDetail.length).toBeGreaterThan(0);

			// 종료 처리 중 사용자가 취소하면 recorder.stop() 완료 이후 STT 파이프라인이 실행되지 않아야 함
			manager.cancelRecording();
			expect(get(voiceStore).status).toBe('idle');

			resolveStop({
				fullBlob: new Blob([new Uint8Array([1, 2, 3])], { type: 'audio/webm' }),
				mimeType: 'audio/webm',
				extension: 'webm',
				durationSec: 2,
			});
			await stopPromise;

			expect(transcribeSpy).not.toHaveBeenCalled();
			expect(get(voiceStore).status).toBe('idle');
		} finally {
			manager.destroy();
		}
	});

	it('데스크톱 post-process 모드에서 자막이 꺼져 있으면 onSpeechChunk 실시간 STT를 생략하고 종료 시 전체 오디오만 1회 전사한다', async () => {
		grantVoiceEntitlement();
		const transcribeSpy = vi.fn().mockResolvedValue({
			text: '전체 오디오 전사 결과',
			segments: [{ startSec: 0, endSec: 3, text: '전체 오디오 전사 결과' }],
			engineLabel: 'Mock STT',
		});
		vi.spyOn(sttResolver, 'resolveSttEngine').mockReturnValue({
			id: 'mock-stt',
			label: 'Mock STT',
			transcribe: transcribeSpy,
		});
		vi.spyOn(llmProviders, 'createProvider').mockReturnValue({
			providerId: 'prov-1',
			chat: vi.fn().mockResolvedValue({ content: '정리된 결과' }),
		} as unknown as ReturnType<typeof llmProviders.createProvider>);

		const manager = new VoiceNoteManager(mockPlugin);
		try {
			await manager.init();
			await manager.startRecording({ sessionMode: 'studio-draft' });
			expect(get(voiceStore).captionsEnabled).toBe(false);

			const recorderInst = (manager as unknown as {
				recordingController: {
					recorder: {
						callbacks: {
							onSpeechChunk?: (c: { wavBlob: Blob; offsetSec: number; durationSec: number }) => void;
						};
					};
				};
			}).recordingController.recorder;
			recorderInst.callbacks.onSpeechChunk?.({
				wavBlob: new Blob([new Uint8Array([1, 2, 3])], { type: 'audio/wav' }),
				offsetSec: 1,
				durationSec: 1,
			});

			await manager.stopAndProcess();
			expect(transcribeSpy).toHaveBeenCalledTimes(1);
		} finally {
			manager.destroy();
		}
	});

	it('openStudioView({ vaultAudioFile })는 스튜디오 탭을 열고 직전 마크다운 경로를 초기화한 뒤 볼트 오디오를 studio-draft로 변환한다', async () => {
		grantVoiceEntitlement();
		const activateLeaf = {
			setViewState: vi.fn().mockResolvedValue(undefined),
		};
		const workspaceAny = mockPlugin.app.workspace as unknown as {
			getLeavesOfType: ReturnType<typeof vi.fn>;
			getLeaf: ReturnType<typeof vi.fn>;
			revealLeaf: ReturnType<typeof vi.fn>;
		};
		workspaceAny.getLeavesOfType = vi.fn().mockReturnValue([]);
		workspaceAny.getLeaf = vi.fn().mockReturnValue(activateLeaf);
		workspaceAny.revealLeaf = vi.fn().mockResolvedValue(undefined);

		const audioFile = new TFile();
		audioFile.path = 'Recordings/sample.wav';
		audioFile.extension = 'wav';
		(mockPlugin.app.vault as unknown as { readBinary: ReturnType<typeof vi.fn> }).readBinary =
			vi.fn().mockResolvedValue(new Uint8Array([82, 73, 70, 70, 0, 0, 0, 0]).buffer);

		vi.spyOn(sttResolver, 'resolveSttEngine').mockReturnValue({
			id: 'mock-stt',
			label: 'Mock STT',
			transcribe: vi.fn().mockResolvedValue({
				text: '볼트 오디오 초안 전사',
				segments: [{ startSec: 0, endSec: 2, text: '볼트 오디오 초안 전사' }],
				engineLabel: 'Mock STT',
			}),
		});
		vi.spyOn(llmProviders, 'createProvider').mockReturnValue({
			providerId: 'prov-1',
			chat: vi.fn().mockResolvedValue({ content: '## 요약\n- 볼트 오디오 초안' }),
		} as unknown as ReturnType<typeof llmProviders.createProvider>);

		const manager = new VoiceNoteManager(mockPlugin);
		try {
			await manager.init();
			await manager.openStudioView({ vaultAudioFile: audioFile });

			expect(activateLeaf.setViewState).toHaveBeenCalledWith(
				expect.objectContaining({ type: 'lumina-voice-studio', active: true }),
			);
			const st = get(voiceStore);
			expect(st.sessionMode).toBe('studio-draft');
			expect(st.status).toBe('review');
			expect(st.studioTargetNotePath).toBe('Notes/Meeting.md');
			expect(st.draft?.existingAudioVaultPath).toBe('Recordings/sample.wav');
			expect(st.draft?.formattedBody).toContain('볼트 오디오 초안');
			expect(mockPlugin.app.vault.create).not.toHaveBeenCalled();
		} finally {
			manager.destroy();
		}
	});

	it('syncStudioVisibility()는 스튜디오 탭 가시성을 스토어에 반영하고 녹음 중 탭이 닫히면 플로팅 오버레이로 자동 핸드오프한다', async () => {
		grantVoiceEntitlement();
		const studioLeafEl = document.createElement('div');
		document.body.appendChild(studioLeafEl);
		let studioOpen = true;
		const workspaceAny = mockPlugin.app.workspace as unknown as {
			getLeavesOfType: ReturnType<typeof vi.fn>;
		};
		workspaceAny.getLeavesOfType = vi.fn((type: string) =>
			type === 'lumina-voice-studio' && studioOpen ? [{ view: { containerEl: studioLeafEl } }] : [],
		);

		const manager = new VoiceNoteManager(mockPlugin);
		try {
			await manager.init();
			expect(get(voiceStore).isStudioVisible).toBe(true);

			await manager.startRecording({ sessionMode: 'studio-draft' });
			expect(get(voiceStore).status).toBe('recording');
			expect(document.querySelector('.lumina-voice-pill-wrap')).toBeNull();

			// 스튜디오 탭 닫힘 시뮬레이션 -> isStudioVisible=false 및 플로팅 필 자동 노출
			studioOpen = false;
			manager.syncStudioVisibility();
			flushSync();
			expect(get(voiceStore).isStudioVisible).toBe(false);
			expect(document.querySelector('.lumina-voice-overlay-root')).not.toBeNull();
			expect(document.querySelector('.lumina-voice-pill-wrap')).not.toBeNull();
		} finally {
			manager.destroy();
			studioLeafEl.remove();
		}
	});

	it('짧은 녹음 종료 직후 완성 오디오를 즉시 복구 백업하고, STT 실패 시 에러 배너에 다시 시도·오디오만 저장 버튼을 노출한다', async () => {
		grantVoiceEntitlement();
		let savedRecord: unknown = null;
		vi.mocked(recoveryStore.saveBackupSession).mockImplementation(async (rec) => {
			savedRecord = rec;
		});
		vi.mocked(recoveryStore.hasBackupSession).mockImplementation(async () => savedRecord !== null);

		vi.spyOn(sttResolver, 'resolveSttEngine').mockReturnValue({
			id: 'stt-google-1',
			label: 'Gemini (gemini-2.5-flash)',
			transcribe: vi.fn().mockRejectedValue(new Error('Gemini API 오류: 400')),
		});

		const manager = new VoiceNoteManager(mockPlugin);
		try {
			await manager.init();
			await manager.startRecording();
			// 15초 백업 타이머가 돌기 전에 즉시 종료
			await manager.stopAndProcess();
			flushSync();

			expect(recoveryStore.saveBackupSession).toHaveBeenCalled();
			expect(savedRecord).not.toBeNull();

			const st = get(voiceStore);
			expect(st.status).toBe('error');
			expect(st.hasRecoverableSession).toBe(true);

			const errorPill = document.querySelector('.lumina-voice-pill--error');
			expect(errorPill).not.toBeNull();
			const buttonTexts = Array.from(errorPill?.querySelectorAll('button') ?? []).map((b) =>
				b.textContent?.trim(),
			);
			expect(buttonTexts.length).toBe(3);
		} finally {
			manager.destroy();
		}
	});

	it('미저장 초안(draft) 상태에서 startRecording/transcribeVaultFile/transcribeUploadedFile은 확인 모달을 띄우고, 취소 시 초안과 백업을 보존한다', async () => {
		grantVoiceEntitlement();
		const confirmSpy = vi.spyOn(modalUtils, 'confirmWithModal').mockResolvedValue(false);
		const existingDraft = {
			rawTranscript: '보존할 원문',
			segments: [{ startSec: 0, endSec: 2, text: '보존할 원문' }],
			formattedBody: '## 보존할 초안',
			frontmatter: null,
			templateId: 'clean' as const,
			userMemoSnapshot: '',
			pendingAudioBlob: new Blob([new Uint8Array([1, 2, 3])], { type: 'audio/webm' }),
			pendingAudioFilename: 'draft.webm',
			existingAudioVaultPath: null,
			potentialWikiLinkCount: 0,
		};

		const audioFile = new TFile();
		audioFile.path = 'Recordings/new.wav';
		audioFile.name = 'new.wav';
		audioFile.extension = 'wav';
		(mockPlugin.app.vault as unknown as { readBinary: ReturnType<typeof vi.fn> }).readBinary =
			vi.fn().mockResolvedValue(new Uint8Array([1, 2, 3, 4]).buffer);

		vi.spyOn(audioChunker, 'measureAudioBlobDurationSec').mockResolvedValue(10);
		const transcribeSpy = vi.fn().mockResolvedValue({
			text: '새 오디오',
			segments: [],
			engineLabel: 'Mock STT',
		});
		vi.spyOn(sttResolver, 'resolveSttEngine').mockReturnValue({
			id: 'mock-stt',
			label: 'Mock STT',
			transcribe: transcribeSpy,
		});

		const manager = new VoiceNoteManager(mockPlugin);
		try {
			await manager.init();
			voiceStore.update((s) => ({
				...s,
				status: 'review',
				sessionMode: 'studio-draft',
				templateId: 'clean',
				draft: existingDraft,
			}));

			// 1) 취소 시 startRecording, transcribeVaultFile, transcribeUploadedFile 모두 초안과 백업 보존
			await manager.startRecording({ sessionMode: 'studio-draft' });
			await manager.transcribeVaultFile(audioFile, { sessionMode: 'studio-draft' });
			await manager.transcribeUploadedFile(
				new File([new Uint8Array([1, 2])], 'upload.webm', { type: 'audio/webm' }),
				{ sessionMode: 'studio-draft' },
			);
			expect(confirmSpy).toHaveBeenCalledTimes(3);
			expect(get(voiceStore).status).toBe('review');
			expect(get(voiceStore).draft).toEqual(existingDraft);
			expect(recoveryStore.clearBackupSession).not.toHaveBeenCalled();
			expect(transcribeSpy).not.toHaveBeenCalled();

			// 2) 무료 길이 제한 초과 파일은 확인 모달 전에 차단되고 기존 초안(review)은 유지됨
			resetEntitlementState();
			setReleasedFeatures(['voice-note']);
			vi.spyOn(audioChunker, 'measureAudioBlobDurationSec').mockResolvedValue(400);
			confirmSpy.mockClear();
			await manager.transcribeUploadedFile(
				new File([new Uint8Array([1, 2])], 'too-long.webm', { type: 'audio/webm' }),
				{ sessionMode: 'studio-draft' },
			);
			expect(confirmSpy).not.toHaveBeenCalled();
			expect(get(voiceStore).status).toBe('review');
			expect(get(voiceStore).draft).toEqual(existingDraft);

			// 3) 승인 시 기존 백업을 정리하고 새 녹음으로 진입
			grantVoiceEntitlement();
			confirmSpy.mockResolvedValueOnce(true);
			await manager.startRecording({ sessionMode: 'studio-draft' });
			expect(recoveryStore.clearBackupSession).toHaveBeenCalledTimes(1);
			expect(get(voiceStore).status).toBe('recording');
			expect(get(voiceStore).draft).toBeNull();
		} finally {
			manager.destroy();
		}
	});

	it('초안 재정리 중 cancelRecording(), AbortError, 일반 오류 후 dismissError()는 초안과 백업을 보존하고 review 및 직전 템플릿으로 복귀한다', async () => {
		grantVoiceEntitlement();
		const draft = {
			rawTranscript: '재정리 테스트 원문',
			segments: [{ startSec: 0, endSec: 2, text: '재정리 테스트 원문' }],
			formattedBody: '## 기존 clean 요약',
			frontmatter: null,
			templateId: 'clean' as const,
			userMemoSnapshot: '',
			pendingAudioBlob: null,
			pendingAudioFilename: null,
			existingAudioVaultPath: null,
			potentialWikiLinkCount: 0,
		};

		const chatSpy = vi.fn();
		vi.spyOn(llmProviders, 'createProvider').mockReturnValue({
			providerId: 'prov-1',
			chat: chatSpy,
		} as unknown as ReturnType<typeof llmProviders.createProvider>);

		const manager = new VoiceNoteManager(mockPlugin);
		try {
			await manager.init();
			voiceStore.update((s) => ({
				...s,
				status: 'review',
				sessionMode: 'studio-draft',
				templateId: 'clean',
				draft,
			}));

			// 1) 재정리 취소(cancelRecording) -> AbortError까지 발생해도 review/clean/draft/백업 보존
			const deferredChat: { reject?: (err: Error) => void } = {};
			chatSpy.mockImplementationOnce(
				() =>
					new Promise((_resolve, reject) => {
						deferredChat.reject = reject;
					}),
			);
			const reprocessPromise = manager.reprocessWithTemplate('meeting');
			expect(get(voiceStore).status).toBe('processing');
			expect(get(voiceStore).templateId).toBe('meeting');

			manager.cancelRecording();
			const abortErr = new Error('aborted');
			abortErr.name = 'AbortError';
			deferredChat.reject?.(abortErr);
			await reprocessPromise;

			expect(recoveryStore.clearBackupSession).not.toHaveBeenCalled();
			expect(get(voiceStore).status).toBe('review');
			expect(get(voiceStore).templateId).toBe('clean');
			expect(get(voiceStore).draft).toEqual(draft);

			// 2) 일반 오류 -> error 상태에서 dismissError() 호출 시 review/clean/draft로 복귀
			chatSpy.mockRejectedValueOnce(new Error('429 Rate Limit'));
			await manager.reprocessWithTemplate('meeting');
			expect(get(voiceStore).status).toBe('error');
			expect(get(voiceStore).templateId).toBe('clean');
			expect(get(voiceStore).draft).toEqual(draft);

			manager.dismissError();
			expect(get(voiceStore).status).toBe('review');
			expect(get(voiceStore).templateId).toBe('clean');
			expect(get(voiceStore).errorMessage).toBeNull();
			expect(get(voiceStore).draft).toEqual(draft);
		} finally {
			manager.destroy();
		}
	});

	it('진행 중인 녹음/변환이 있을 때 transcribeVaultFile과 transcribeUploadedFile은 기존 세션을 깨지 않고 조기 차단된다', async () => {
		grantVoiceEntitlement();
		const readBinarySpy = vi.fn().mockResolvedValue(new ArrayBuffer(8));
		(mockPlugin.app.vault as unknown as { readBinary: ReturnType<typeof vi.fn> }).readBinary =
			readBinarySpy;
		const audioFile = new TFile();
		audioFile.path = 'Recordings/conflict.m4a';
		audioFile.name = 'conflict.m4a';
		audioFile.extension = 'm4a';

		const manager = new VoiceNoteManager(mockPlugin);
		try {
			await manager.init();
			await manager.startRecording({ sessionMode: 'studio-draft' });
			expect(get(voiceStore).status).toBe('recording');

			await manager.transcribeVaultFile(audioFile, { sessionMode: 'studio-draft' });
			await manager.transcribeUploadedFile(
				new File([new Uint8Array([1, 2])], 'conflict.webm', { type: 'audio/webm' }),
				{ sessionMode: 'studio-draft' },
			);

			expect(readBinarySpy).not.toHaveBeenCalled();
			expect(get(voiceStore).status).toBe('recording');
		} finally {
			manager.destroy();
		}
	});

	it('saveStudioDraft는 existing-note/daily-note 저장 시 revealLeafOnMobile을 호출하고 new-note의 frontmatter.title을 최신 제목으로 동기화한다', async () => {
		grantVoiceEntitlement();
		const revealSpy = vi.spyOn(workspaceNavUtils, 'revealLeafOnMobile').mockResolvedValue(undefined);
		const existingNote = new TFile();
		existingNote.path = 'Notes/Target.md';
		existingNote.name = 'Target.md';
		existingNote.basename = 'Target';
		existingNote.extension = 'md';
		const openFile = vi.fn().mockResolvedValue(undefined);
		const leaf = { openFile };
		const workspaceAny = mockPlugin.app.workspace as unknown as {
			getLeaf: ReturnType<typeof vi.fn>;
		};
		workspaceAny.getLeaf = vi.fn().mockReturnValue(leaf);

		let targetContent = '# Target';
		const vaultAny = mockPlugin.app.vault as unknown as {
			getAbstractFileByPath: ReturnType<typeof vi.fn>;
			read: ReturnType<typeof vi.fn>;
			modify: ReturnType<typeof vi.fn>;
			create: ReturnType<typeof vi.fn>;
		};
		vaultAny.getAbstractFileByPath = vi.fn((p: string) =>
			p === existingNote.path ? existingNote : null,
		);
		vaultAny.read = vi.fn(async () => targetContent);
		vaultAny.modify = vi.fn(async (_f: TFile, next: string) => {
			targetContent = next;
		});
		let createdContent = '';
		vaultAny.create = vi.fn(async (p: string, content: string) => {
			createdContent = content;
			const created = new TFile();
			created.path = p;
			created.extension = 'md';
			return created;
		});

		const manager = new VoiceNoteManager(mockPlugin);
		try {
			await manager.init();

			// 1) existing-note 저장 -> revealLeafOnMobile 호출 확인
			voiceStore.update((s) => ({
				...s,
				status: 'review',
				sessionMode: 'studio-draft',
				studioSaveMode: 'existing-note',
				studioTargetNotePath: existingNote.path,
				draft: {
					rawTranscript: '기존 노트 추가',
					segments: [],
					formattedBody: '## 추가 내용',
					frontmatter: null,
					templateId: 'clean',
					userMemoSnapshot: '',
					pendingAudioBlob: null,
					pendingAudioFilename: null,
					existingAudioVaultPath: null,
					potentialWikiLinkCount: 0,
				},
			}));
			const okExisting = await manager.saveStudioDraft();
			expect(okExisting).toBe(true);
			expect(revealSpy).toHaveBeenCalledWith(mockPlugin.app.workspace, leaf);

			// 2) new-note 저장 시 수정된 studioNoteTitle을 frontmatter.title에 동기화
			voiceStore.update((s) => ({
				...s,
				status: 'review',
				sessionMode: 'studio-draft',
				studioSaveMode: 'new-note',
				studioNoteTitle: '최종 변경 제목',
				draft: {
					rawTranscript: '새 노트 내용',
					segments: [],
					formattedBody: '## 본문',
					frontmatter: { title: '이전 제목', tags: ['voice'] },
					templateId: 'custom',
					userMemoSnapshot: '',
					pendingAudioBlob: null,
					pendingAudioFilename: null,
					existingAudioVaultPath: null,
					potentialWikiLinkCount: 0,
				},
			}));
			const okNew = await manager.saveStudioDraft();
			expect(okNew).toBe(true);
			expect(createdContent).toContain('title: 최종 변경 제목');
		} finally {
			manager.destroy();
		}
	});

	it('toggleRecording({ sessionMode: "studio-draft" })는 스튜디오 메모·선택 템플릿·draft 검토 모드를 유지한다', async () => {
		grantVoiceEntitlement();
		const chatSpy = vi.fn().mockResolvedValue({ content: '## 회의 요약\n- 메모 반영됨' });
		vi.spyOn(llmProviders, 'createProvider').mockReturnValue({
			providerId: 'prov-1',
			chat: chatSpy,
		} as unknown as ReturnType<typeof llmProviders.createProvider>);
		vi.spyOn(sttResolver, 'resolveSttEngine').mockReturnValue({
			id: 'mock-stt',
			label: 'Mock STT',
			transcribe: vi.fn().mockResolvedValue({
				text: '스튜디오 단축키 녹음 테스트',
				segments: [{ startSec: 0, endSec: 2, text: '스튜디오 단축키 녹음 테스트' }],
				engineLabel: 'Mock STT',
			}),
		});

		const manager = new VoiceNoteManager(mockPlugin);
		try {
			await manager.init();
			voiceStore.update((s) => ({
				...s,
				templateId: 'meeting',
				studioSaveMode: 'daily-note',
			}));

			await manager.toggleRecording({ sessionMode: 'studio-draft' });
			expect(get(voiceStore).status).toBe('recording');
			expect(get(voiceStore).sessionMode).toBe('studio-draft');
			expect(get(voiceStore).templateId).toBe('meeting');

			manager.setStudioMemo('중요 키워드 메모');
			await manager.toggleRecording();

			const st = get(voiceStore);
			expect(st.status).toBe('review');
			expect(st.sessionMode).toBe('studio-draft');
			expect(st.draft?.templateId).toBe('meeting');
			expect(st.draft?.userMemoSnapshot).toBe('중요 키워드 메모');
			expect(mockPlugin.app.vault.create).not.toHaveBeenCalled();
			const userMsg = (chatSpy.mock.calls[0]?.[0] as Array<{ role: string; content: string }> | undefined)
				?.find((m) => m.role === 'user')?.content ?? '';
			expect(userMsg).toContain('중요 키워드 메모');
		} finally {
			manager.destroy();
		}
	});

	it('cancelRecording·지연 저장 종료 후 activeSessionMode가 초기화되어 후속 saveUnfinishedSessionOnly가 원래 백업 노트에 기록된다', async () => {
		grantVoiceEntitlement();
		const origIsMobile = Platform.isMobile;
		const backupNote = new TFile();
		backupNote.path = 'Notes/BackupTarget.md';
		backupNote.name = 'BackupTarget.md';
		backupNote.basename = 'BackupTarget';
		backupNote.extension = 'md';
		const modifySpy = vi.fn().mockResolvedValue(undefined);
		const readSpy = vi.fn().mockResolvedValue('# Backup Target');
		const vaultAny = mockPlugin.app.vault as unknown as {
			getAbstractFileByPath: ReturnType<typeof vi.fn>;
			read: ReturnType<typeof vi.fn>;
			modify: ReturnType<typeof vi.fn>;
			create: ReturnType<typeof vi.fn>;
			createBinary: ReturnType<typeof vi.fn>;
		};
		vaultAny.getAbstractFileByPath = vi.fn((p: string) => (p === backupNote.path ? backupNote : null));
		vaultAny.read = readSpy;
		vaultAny.modify = modifySpy;
		vaultAny.create = vi.fn(async (p: string) => {
			const f = new TFile();
			f.path = p;
			f.extension = 'md';
			return f;
		});
		vaultAny.createBinary = vi.fn().mockResolvedValue(undefined);
		mockPlugin.app.workspace.getActiveViewOfType = vi.fn().mockReturnValue(null);

		const manager = new VoiceNoteManager(mockPlugin);
		try {
			await manager.init();

			// 1) studio-draft 취소 후에도 activeSessionMode가 quick-insert로 초기화됨
			await manager.startRecording({ sessionMode: 'studio-draft' });
			manager.cancelRecording();

			vi.spyOn(recoveryStore, 'loadBackupSession').mockResolvedValueOnce({
				id: 'bk-1',
				chunks: [new Blob([new Uint8Array([1, 2, 3])], { type: 'audio/webm' })],
				mimeType: 'audio/webm',
				elapsedSec: 5,
				targetFilePath: backupNote.path,
				templateId: 'clean',
				updatedAt: 1700000000000,
			});
			await manager.saveUnfinishedSessionOnly();
			expect(modifySpy).toHaveBeenCalledWith(backupNote, expect.stringContaining('lumina-voice:pending'));
			expect(vaultAny.create).not.toHaveBeenCalled();

			// 2) 모바일 지연 저장 모드 + studio-draft 종료 후에도 activeSessionMode가 quick-insert로 초기화됨
			(Platform as { isMobile: boolean }).isMobile = true;
			modifySpy.mockClear();
			mockPlugin.settings.voiceNote = {
				...mockPlugin.settings.voiceNote,
				mobileCaptureMode: 'defer-to-desktop',
				noteFolder: 'VoiceNotes',
			};
			voiceStore.update((s) => ({
				...s,
				studioSaveMode: 'new-note',
				studioNoteTitle: '지연 스튜디오',
			}));
			await manager.startRecording({ sessionMode: 'studio-draft' });
			await manager.stopAndProcess();
			expect(vaultAny.create).toHaveBeenCalledWith(
				expect.stringContaining('VoiceNotes/지연_스튜디오'),
				expect.any(String),
			);

			vaultAny.create.mockClear();
			vi.spyOn(recoveryStore, 'loadBackupSession').mockResolvedValueOnce({
				id: 'bk-2',
				chunks: [new Blob([new Uint8Array([4, 5, 6])], { type: 'audio/webm' })],
				mimeType: 'audio/webm',
				elapsedSec: 5,
				targetFilePath: backupNote.path,
				templateId: 'clean',
				updatedAt: 1700000000000,
			});
			await manager.saveUnfinishedSessionOnly();
			expect(modifySpy).toHaveBeenCalledWith(backupNote, expect.stringContaining('lumina-voice:pending'));
			expect(vaultAny.create).not.toHaveBeenCalled();
		} finally {
			(Platform as { isMobile: boolean }).isMobile = origIsMobile;
			manager.destroy();
		}
	});

	it('모바일 지연 모드에서 existing-note 대상 미선택 시 사전 차단하고, writeResultToStudioTarget 폴백 시 noteFolder를 적용한다', async () => {
		grantVoiceEntitlement();
		const origIsMobile = Platform.isMobile;
		(Platform as { isMobile: boolean }).isMobile = true;
		mockPlugin.settings.voiceNote = {
			...mockPlugin.settings.voiceNote,
			mobileCaptureMode: 'defer-to-desktop',
			noteFolder: 'Inbox/Voice',
		};
		const createdPaths: string[] = [];
		const vaultAny = mockPlugin.app.vault as unknown as {
			getAbstractFileByPath: ReturnType<typeof vi.fn>;
			create: ReturnType<typeof vi.fn>;
			createBinary: ReturnType<typeof vi.fn>;
		};
		vaultAny.getAbstractFileByPath = vi.fn().mockReturnValue(null);
		vaultAny.create = vi.fn(async (p: string) => {
			createdPaths.push(p);
			const f = new TFile();
			f.path = p;
			f.extension = 'md';
			return f;
		});
		vaultAny.createBinary = vi.fn().mockResolvedValue(undefined);
		mockPlugin.app.workspace.getActiveViewOfType = vi.fn().mockReturnValue(null);
		mockPlugin.app.workspace.getActiveFile = vi.fn().mockReturnValue(null);

		const manager = new VoiceNoteManager(mockPlugin);
		try {
			await manager.init();
			voiceStore.update((s) => ({
				...s,
				status: 'idle',
				studioSaveMode: 'existing-note',
				studioTargetNotePath: null,
				lastActiveMarkdownPath: null,
			}));

			// 1) 사전 차단: startRecording / transcribeUploadedFile 모두 시작하지 않음
			await manager.startRecording({ sessionMode: 'studio-draft' });
			expect(get(voiceStore).status).toBe('idle');

			await manager.transcribeUploadedFile(
				new File([new Uint8Array([1, 2, 3])], 'defer.m4a', { type: 'audio/mp4' }),
				{ sessionMode: 'studio-draft' },
			);
			expect(vaultAny.createBinary).not.toHaveBeenCalled();

			// 2) 사후 폴백: 녹음 시작 시점엔 대상 노트가 있었으나 종료 시점에 삭제된 경우 prefs.noteFolder 하위로 안전 저장
			const tempNote = new TFile();
			tempNote.path = 'Notes/Temp.md';
			tempNote.name = 'Temp.md';
			tempNote.basename = 'Temp';
			tempNote.extension = 'md';
			voiceStore.update((s) => ({
				...s,
				studioSaveMode: 'existing-note',
				studioTargetNotePath: tempNote.path,
			}));
			vaultAny.getAbstractFileByPath = vi.fn((p: string) => (p === tempNote.path ? tempNote : null));
			await manager.startRecording({ sessionMode: 'studio-draft' });
			expect(get(voiceStore).status).toBe('recording');

			vaultAny.getAbstractFileByPath = vi.fn().mockReturnValue(null);
			await manager.stopAndProcess();
			expect(createdPaths).toHaveLength(1);
			expect(createdPaths[0]).toMatch(/^Inbox\/Voice\/Voice_Note_/);
		} finally {
			(Platform as { isMobile: boolean }).isMobile = origIsMobile;
			manager.destroy();
		}
	});

	it('openStudioView 재진입 및 vaultAudioFile 우클릭 변환 시 사용자가 변경한 templateId와 studioSaveMode를 유지한다', async () => {
		grantVoiceEntitlement();
		const activateLeaf = {
			setViewState: vi.fn().mockResolvedValue(undefined),
		};
		const workspaceAny = mockPlugin.app.workspace as unknown as {
			getLeavesOfType: ReturnType<typeof vi.fn>;
			getLeaf: ReturnType<typeof vi.fn>;
			revealLeaf: ReturnType<typeof vi.fn>;
		};
		workspaceAny.getLeavesOfType = vi.fn().mockReturnValue([]);
		workspaceAny.getLeaf = vi.fn().mockReturnValue(activateLeaf);
		workspaceAny.revealLeaf = vi.fn().mockResolvedValue(undefined);

		mockPlugin.settings.voiceNote = {
			...mockPlugin.settings.voiceNote,
			defaultTemplate: 'clean',
			outputTarget: 'auto',
		};

		const audioFile = new TFile();
		audioFile.path = 'Recordings/reenter.wav';
		audioFile.name = 'reenter.wav';
		audioFile.extension = 'wav';
		(mockPlugin.app.vault as unknown as { readBinary: ReturnType<typeof vi.fn> }).readBinary =
			vi.fn().mockResolvedValue(new Uint8Array([82, 73, 70, 70, 0, 0, 0, 0]).buffer);

		vi.spyOn(sttResolver, 'resolveSttEngine').mockReturnValue({
			id: 'mock-stt',
			label: 'Mock STT',
			transcribe: vi.fn().mockResolvedValue({
				text: '재진입 테스트',
				segments: [{ startSec: 0, endSec: 2, text: '재진입 테스트' }],
				engineLabel: 'Mock STT',
			}),
		});
		vi.spyOn(llmProviders, 'createProvider').mockReturnValue({
			providerId: 'prov-1',
			chat: vi.fn().mockResolvedValue({ content: '## 회의록' }),
		} as unknown as ReturnType<typeof llmProviders.createProvider>);

		const manager = new VoiceNoteManager(mockPlugin);
		try {
			await manager.init();
			// 최초 1회 동기화 -> 기본값 clean / new-note
			await manager.openStudioView();
			expect(get(voiceStore).templateId).toBe('clean');
			expect(get(voiceStore).studioSaveMode).toBe('new-note');

			// 사용자가 스튜디오에서 meeting / existing-note로 변경
			voiceStore.update((s) => ({
				...s,
				templateId: 'meeting',
				studioSaveMode: 'existing-note',
			}));

			// 재진입 및 우클릭 볼트 오디오 변환 시 선택값 유지
			await manager.openStudioView();
			expect(get(voiceStore).templateId).toBe('meeting');
			expect(get(voiceStore).studioSaveMode).toBe('existing-note');

			await manager.openStudioView({ vaultAudioFile: audioFile });
			expect(get(voiceStore).templateId).toBe('meeting');
			expect(get(voiceStore).studioSaveMode).toBe('existing-note');
			expect(get(voiceStore).draft?.templateId).toBe('meeting');
		} finally {
			manager.destroy();
		}
	});

	it('모바일 지연 모드에서 transcribeVaultFile은 바이너리 로드·중복 복사 없이 대기 마커를 기록하고 existing-note 미선택 시 사전 차단한다', async () => {
		grantVoiceEntitlement();
		const origIsMobile = Platform.isMobile;
		(Platform as { isMobile: boolean }).isMobile = true;
		mockPlugin.settings.voiceNote = {
			...mockPlugin.settings.voiceNote,
			mobileCaptureMode: 'defer-to-desktop',
			noteFolder: 'VoiceNotes',
		};

		const audioFile = new TFile();
		audioFile.path = 'Recordings/existing.m4a';
		audioFile.name = 'existing.m4a';
		audioFile.extension = 'm4a';

		const readBinarySpy = vi.fn().mockResolvedValue(new ArrayBuffer(8));
		const createBinarySpy = vi.fn().mockResolvedValue(undefined);
		let createdContent = '';
		const vaultAny = mockPlugin.app.vault as unknown as {
			readBinary: ReturnType<typeof vi.fn>;
			createBinary: ReturnType<typeof vi.fn>;
			create: ReturnType<typeof vi.fn>;
			getAbstractFileByPath: ReturnType<typeof vi.fn>;
		};
		vaultAny.readBinary = readBinarySpy;
		vaultAny.createBinary = createBinarySpy;
		vaultAny.getAbstractFileByPath = vi.fn().mockReturnValue(null);
		vaultAny.create = vi.fn(async (p: string, content: string) => {
			createdContent = content;
			const f = new TFile();
			f.path = p;
			f.extension = 'md';
			return f;
		});
		mockPlugin.app.workspace.getActiveViewOfType = vi.fn().mockReturnValue(null);
		mockPlugin.app.workspace.getActiveFile = vi.fn().mockReturnValue(null);

		const manager = new VoiceNoteManager(mockPlugin);
		try {
			await manager.init();

			// 1) existing-note 미선택 시 사전 차단
			voiceStore.update((s) => ({
				...s,
				status: 'idle',
				studioSaveMode: 'existing-note',
				studioTargetNotePath: null,
				lastActiveMarkdownPath: null,
			}));
			await manager.transcribeVaultFile(audioFile, { sessionMode: 'studio-draft' });
			expect(readBinarySpy).not.toHaveBeenCalled();
			expect(createBinarySpy).not.toHaveBeenCalled();
			expect(vaultAny.create).not.toHaveBeenCalled();

			// 2) new-note 모드에서는 바이너리 로드/복사 없이 기존 볼트 경로 대기 마커만 기록
			voiceStore.update((s) => ({
				...s,
				studioSaveMode: 'new-note',
				studioNoteTitle: '모바일 볼트 오디오',
			}));
			await manager.transcribeVaultFile(audioFile, { sessionMode: 'studio-draft' });
			expect(readBinarySpy).not.toHaveBeenCalled();
			expect(createBinarySpy).not.toHaveBeenCalled();
			expect(vaultAny.create).toHaveBeenCalledWith(
				expect.stringContaining('VoiceNotes/모바일_볼트_오디오'),
				expect.any(String),
			);
			expect(createdContent).toContain('lumina-voice:pending');
			expect(createdContent).toContain('Recordings/existing.m4a');
			expect(get(voiceStore).status).toBe('idle');
			expect(get(voiceStore).studioNoteTitle).toBe('');
		} finally {
			(Platform as { isMobile: boolean }).isMobile = origIsMobile;
			manager.destroy();
		}
	});

	it('saveUnfinishedSessionOnly({ sessionMode: "studio-draft" })는 스튜디오 설정을 따르고 실패 시 activeSessionMode를 오염시키지 않는다', async () => {
		grantVoiceEntitlement();
		const backupNote = new TFile();
		backupNote.path = 'Notes/OriginalBackup.md';
		backupNote.name = 'OriginalBackup.md';
		backupNote.basename = 'OriginalBackup';
		backupNote.extension = 'md';

		const modifySpy = vi.fn().mockResolvedValue(undefined);
		const createdPaths: string[] = [];
		let shouldFailCreate = true;
		const vaultAny = mockPlugin.app.vault as unknown as {
			getAbstractFileByPath: ReturnType<typeof vi.fn>;
			read: ReturnType<typeof vi.fn>;
			modify: ReturnType<typeof vi.fn>;
			create: ReturnType<typeof vi.fn>;
			createBinary: ReturnType<typeof vi.fn>;
		};
		vaultAny.getAbstractFileByPath = vi.fn((p: string) => (p === backupNote.path ? backupNote : null));
		vaultAny.read = vi.fn().mockResolvedValue('# Original');
		vaultAny.modify = modifySpy;
		vaultAny.createBinary = vi.fn().mockResolvedValue(undefined);
		vaultAny.create = vi.fn(async (p: string) => {
			if (shouldFailCreate) {
				throw new Error('write failed');
			}
			createdPaths.push(p);
			const f = new TFile();
			f.path = p;
			f.extension = 'md';
			return f;
		});
		mockPlugin.settings.voiceNote = {
			...mockPlugin.settings.voiceNote,
			noteFolder: 'StudioInbox',
		};
		mockPlugin.app.workspace.getActiveViewOfType = vi.fn().mockReturnValue(null);

		const manager = new VoiceNoteManager(mockPlugin);
		try {
			await manager.init();
			voiceStore.update((s) => ({
				...s,
				studioSaveMode: 'new-note',
				studioNoteTitle: '복구 스튜디오 노트',
			}));

			const fakeBackup = {
				id: 'bk-studio-1',
				chunks: [new Blob([new Uint8Array([1, 2, 3])], { type: 'audio/webm' })],
				mimeType: 'audio/webm',
				elapsedSec: 5,
				targetFilePath: backupNote.path,
				templateId: 'clean' as const,
				updatedAt: 1700000000000,
			};

			// 1) studio-draft 저장 실패 시에도 activeSessionMode 오염 없음
			vi.spyOn(recoveryStore, 'loadBackupSession').mockResolvedValueOnce(fakeBackup);
			await manager.saveUnfinishedSessionOnly({ sessionMode: 'studio-draft' });
			expect(get(voiceStore).studioNoteTitle).toBe('복구 스튜디오 노트');

			// 2) 후속 quick-insert 호출은 원래 백업 노트에 기록됨
			vi.spyOn(recoveryStore, 'loadBackupSession').mockResolvedValueOnce(fakeBackup);
			await manager.saveUnfinishedSessionOnly();
			expect(modifySpy).toHaveBeenCalledWith(backupNote, expect.stringContaining('lumina-voice:pending'));

			// 3) studio-draft 저장 성공 시 스튜디오 폴더/제목으로 생성되고 studioNoteTitle 초기화됨
			shouldFailCreate = false;
			vi.spyOn(recoveryStore, 'loadBackupSession').mockResolvedValueOnce(fakeBackup);
			await manager.saveUnfinishedSessionOnly({ sessionMode: 'studio-draft' });
			expect(createdPaths[0]).toMatch(/^StudioInbox\/복구_스튜디오_노트/);
			expect(get(voiceStore).studioNoteTitle).toBe('');
		} finally {
			manager.destroy();
		}
	});

	it('무료 티어 + verbatim 스튜디오 초안은 discard 모드에서 중복 콜아웃을 숨기고 vault+세그먼트 모드에서는 유지한다', async () => {
		resetEntitlementState();
		setReleasedFeatures(['voice-note']);
		vi.spyOn(audioChunker, 'measureAudioBlobDurationSec').mockResolvedValue(10);

		const audioFile = new TFile();
		audioFile.path = 'Recordings/free_verb.wav';
		audioFile.name = 'free_verb.wav';
		audioFile.extension = 'wav';
		(mockPlugin.app.vault as unknown as { readBinary: ReturnType<typeof vi.fn> }).readBinary =
			vi.fn().mockResolvedValue(new Uint8Array([1, 2, 3, 4]).buffer);

		vi.spyOn(sttResolver, 'resolveSttEngine').mockReturnValue({
			id: 'mock-stt',
			label: 'Mock STT',
			transcribe: vi.fn().mockResolvedValue({
				text: '무료 받아쓰기 본문',
				segments: [{ startSec: 0, endSec: 2, text: '무료 받아쓰기 본문' }],
				engineLabel: 'Mock STT',
			}),
		});

		const manager = new VoiceNoteManager(mockPlugin);
		try {
			await manager.init();

			// 1) discard 모드 + upload (deferAudioSave=true, 오디오 보관 안 함) -> 중복 콜아웃 제거
			mockPlugin.settings.voiceNote = {
				...mockPlugin.settings.voiceNote,
				audioStorageMode: 'discard',
				includeRawTranscript: true,
				defaultTemplate: 'verbatim',
			};
			voiceStore.update((s) => ({ ...s, templateId: 'verbatim' }));
			await manager.transcribeUploadedFile(
				new File([new Uint8Array([1, 2, 3])], 'free.webm', { type: 'audio/webm' }),
				{ sessionMode: 'studio-draft' },
			);
			const discardDraft = get(voiceStore).draft;
			expect(discardDraft?.suppressRawTranscript).toBe(true);
			const discardPreview = discardDraft
				? buildVoiceDraftPreviewMarkdown(discardDraft, 'new-note', true, null)
				: '';
			expect(discardPreview.match(/무료 받아쓰기 본문/g)).toHaveLength(1);

			// 초안 폐기 시 studioNoteTitle도 초기화됨
			voiceStore.update((s) => ({ ...s, studioNoteTitle: '폐기될 제목' }));
			await manager.discardStudioDraft();
			expect(get(voiceStore).studioNoteTitle).toBe('');

			// 2) vault 보관 모드 + 세그먼트 존재 (deferAudioSave=true) -> 타임스탬프 콜아웃 유지
			mockPlugin.settings.voiceNote = {
				...mockPlugin.settings.voiceNote,
				audioStorageMode: 'vault',
				includeRawTranscript: true,
				defaultTemplate: 'verbatim',
			};
			voiceStore.update((s) => ({ ...s, templateId: 'verbatim' }));
			await manager.transcribeUploadedFile(
				new File([new Uint8Array([1, 2, 3])], 'free_vault.webm', { type: 'audio/webm' }),
				{ sessionMode: 'studio-draft' },
			);
			const vaultDraft = get(voiceStore).draft;
			expect(vaultDraft?.suppressRawTranscript).toBe(false);
			const vaultPreview = vaultDraft
				? buildVoiceDraftPreviewMarkdown(vaultDraft, 'new-note', true, 'Attachments/Voice/free_vault.webm')
				: '';
			expect(vaultPreview).toContain('#lumina-ts=0');
		} finally {
			manager.destroy();
		}
	});

	it('startDailyJournalRecording 취소 후에도 activeOutputTarget이 리셋되어 후속 quick-insert·백업 복구가 데일리노트로 오저장되지 않는다', async () => {
		grantVoiceEntitlement();
		const dailyFile = new TFile();
		dailyFile.path = 'Daily/2026-12-28.md';
		dailyFile.name = '2026-12-28.md';
		dailyFile.basename = '2026-12-28';
		dailyFile.extension = 'md';
		const dailySpy = vi
			.spyOn(dailyNoteService, 'insertIntoDailyNote')
			.mockResolvedValue({
				file: dailyFile,
				path: dailyFile.path,
				createdNote: false,
				insertedBlock: '',
			});

		const activeNote = new TFile();
		activeNote.path = 'Notes/Active.md';
		activeNote.name = 'Active.md';
		activeNote.basename = 'Active';
		activeNote.extension = 'md';
		const audioFile = new TFile();
		audioFile.path = 'Recordings/sample.wav';
		audioFile.name = 'sample.wav';
		audioFile.extension = 'wav';

		let activeNoteContent = '# Active Note';
		const vaultAny = mockPlugin.app.vault as unknown as {
			getAbstractFileByPath: ReturnType<typeof vi.fn>;
			read: ReturnType<typeof vi.fn>;
			readBinary: ReturnType<typeof vi.fn>;
			modify: ReturnType<typeof vi.fn>;
			createBinary: ReturnType<typeof vi.fn>;
		};
		vaultAny.getAbstractFileByPath = vi.fn((p: string) => {
			if (p === activeNote.path) return activeNote;
			if (p === audioFile.path) return audioFile;
			return null;
		});
		vaultAny.read = vi.fn(async () => activeNoteContent);
		vaultAny.readBinary = vi.fn(async () => new Uint8Array([1, 2, 3, 4]).buffer);
		vaultAny.modify = vi.fn(async (f: TFile, next: string) => {
			if (f.path === activeNote.path) activeNoteContent = next;
		});
		vaultAny.createBinary = vi.fn().mockResolvedValue(undefined);
		mockPlugin.app.workspace.getActiveViewOfType = vi.fn().mockReturnValue({
			file: activeNote,
			editor: null,
		});

		vi.spyOn(llmProviders, 'createProvider').mockReturnValue({
			providerId: 'prov-1',
			chat: vi.fn().mockResolvedValue({ content: '정리된 일반 결과' }),
		} as unknown as ReturnType<typeof llmProviders.createProvider>);
		vi.spyOn(sttResolver, 'resolveSttEngine').mockReturnValue({
			id: 'mock-stt',
			label: 'Mock STT',
			transcribe: vi.fn().mockResolvedValue({
				text: '일반 전사 결과',
				segments: [{ startSec: 0, endSec: 2, text: '일반 전사 결과' }],
				engineLabel: 'Mock STT',
			}),
		});
		mockPlugin.settings.voiceNote = {
			...mockPlugin.settings.voiceNote,
			outputTarget: 'auto',
		};

		const manager = new VoiceNoteManager(mockPlugin);
		try {
			await manager.init();

			// 데일리 저널 녹음 시작 후 즉시 취소
			await manager.startDailyJournalRecording();
			manager.cancelRecording();

			// 1) 볼트 오디오 quick-insert 변환 -> 활성 노트에 저장되어야 함
			await manager.transcribeVaultFile(audioFile);
			expect(dailySpy).not.toHaveBeenCalled();
			expect(get(voiceStore).reviewResult?.targetFilePath).toBe(activeNote.path);
			manager.applyReview();

			// 2) 업로드 오디오 quick-insert 변환 -> 활성 노트에 저장되어야 함
			await manager.transcribeUploadedFile(
				new File([new Uint8Array([1, 2, 3])], 'upload.webm', { type: 'audio/webm' }),
			);
			expect(dailySpy).not.toHaveBeenCalled();
			expect(get(voiceStore).reviewResult?.targetFilePath).toBe(activeNote.path);
			manager.applyReview();

			// 3) 백업 복구 -> 백업 대상 노트에 저장되어야 함
			const fakeBackup = {
				id: 'bk-target-1',
				chunks: [new Blob([new Uint8Array([1, 2, 3])], { type: 'audio/webm' })],
				mimeType: 'audio/webm',
				elapsedSec: 5,
				targetFilePath: activeNote.path,
				templateId: 'clean' as const,
				updatedAt: 1700000000000,
			};
			vi.spyOn(recoveryStore, 'loadBackupSession').mockResolvedValueOnce(fakeBackup);
			vi.spyOn(recoveryStore, 'clearBackupSession').mockResolvedValueOnce(undefined);
			await manager.recoverUnfinishedSession();
			expect(dailySpy).not.toHaveBeenCalled();
			expect(get(voiceStore).reviewResult?.targetFilePath).toBe(activeNote.path);
			manager.applyReview();

			// 4) 백업 대기 저장 -> 백업 대상 노트에 저장되어야 함
			vi.spyOn(recoveryStore, 'loadBackupSession').mockResolvedValueOnce(fakeBackup);
			vi.spyOn(recoveryStore, 'clearBackupSession').mockResolvedValueOnce(undefined);
			await manager.saveUnfinishedSessionOnly();
			expect(dailySpy).not.toHaveBeenCalled();
			expect(vaultAny.modify).toHaveBeenCalledWith(
				activeNote,
				expect.stringContaining('lumina-voice:pending'),
			);
		} finally {
			manager.destroy();
		}
	});

	it('설정의 outputTarget이 daily-note이면 녹음 없이 quick-insert 볼트/업로드 변환 시에도 데일리노트에 기록된다', async () => {
		grantVoiceEntitlement();
		const dailyFile = new TFile();
		dailyFile.path = 'Daily/2026-12-28.md';
		dailyFile.name = '2026-12-28.md';
		dailyFile.basename = '2026-12-28';
		dailyFile.extension = 'md';
		const dailySpy = vi
			.spyOn(dailyNoteService, 'insertIntoDailyNote')
			.mockResolvedValue({
				file: dailyFile,
				path: dailyFile.path,
				createdNote: false,
				insertedBlock: '',
			});

		const activeNote = new TFile();
		activeNote.path = 'Notes/Other.md';
		activeNote.name = 'Other.md';
		activeNote.basename = 'Other';
		activeNote.extension = 'md';
		const audioFile = new TFile();
		audioFile.path = 'Recordings/daily.wav';
		audioFile.name = 'daily.wav';
		audioFile.extension = 'wav';

		const vaultAny = mockPlugin.app.vault as unknown as {
			readBinary: ReturnType<typeof vi.fn>;
		};
		vaultAny.readBinary = vi.fn(async () => new Uint8Array([1, 2, 3, 4]).buffer);
		mockPlugin.app.workspace.getActiveViewOfType = vi.fn().mockReturnValue({
			file: activeNote,
			editor: null,
		});

		vi.spyOn(llmProviders, 'createProvider').mockReturnValue({
			providerId: 'prov-1',
			chat: vi.fn().mockResolvedValue({ content: '정리된 데일리 결과' }),
		} as unknown as ReturnType<typeof llmProviders.createProvider>);
		const transcribeSpy = vi.fn().mockResolvedValue({
			text: '데일리 설정 반영 테스트',
			segments: [{ startSec: 0, endSec: 2, text: '데일리 설정 반영 테스트' }],
			engineLabel: 'Mock STT',
		});
		vi.spyOn(sttResolver, 'resolveSttEngine').mockReturnValue({
			id: 'mock-stt',
			label: 'Mock STT',
			transcribe: transcribeSpy,
		});
		mockPlugin.settings.voiceNote = {
			...mockPlugin.settings.voiceNote,
			outputTarget: 'daily-note',
		};

		const manager = new VoiceNoteManager(mockPlugin);
		try {
			await manager.init();

			await manager.transcribeVaultFile(audioFile);
			expect(dailySpy).toHaveBeenCalledTimes(1);
			expect(get(voiceStore).reviewResult?.targetFilePath).toBe('Daily/2026-12-28.md');
			expect(get(voiceStore).quickInsertTargetPath).toBeNull();
			expect(get(voiceStore).quickInsertOutputTarget).toBe('daily-note');
			// 무관한 활성 노트 제목이 promptHint로 섞이지 않아야 함
			expect(transcribeSpy.mock.calls[0]?.[2]?.promptHint ?? '').not.toContain('Other');
			manager.applyReview();

			await manager.transcribeUploadedFile(
				new File([new Uint8Array([1, 2, 3])], 'daily_upload.webm', { type: 'audio/webm' }),
			);
			expect(dailySpy).toHaveBeenCalledTimes(2);
			expect(get(voiceStore).reviewResult?.targetFilePath).toBe('Daily/2026-12-28.md');
		} finally {
			manager.destroy();
		}
	});

	it('모바일 지연 모드 + 무료 티어에서 transcribeUploadedFile은 길이 검사를 건너뛰고 이전 error 상태를 idle로 해제한다', async () => {
		resetEntitlementState();
		setReleasedFeatures(['voice-note']);
		const origIsMobile = Platform.isMobile;
		(Platform as { isMobile: boolean }).isMobile = true;

		const measureSpy = vi
			.spyOn(audioChunker, 'measureAudioBlobDurationSec')
			.mockResolvedValue(600);
		const createdPaths: string[] = [];
		const vaultAny = mockPlugin.app.vault as unknown as {
			createBinary: ReturnType<typeof vi.fn>;
			create: ReturnType<typeof vi.fn>;
		};
		vaultAny.createBinary = vi.fn().mockResolvedValue(undefined);
		vaultAny.create = vi.fn(async (p: string) => {
			createdPaths.push(p);
			const f = new TFile();
			f.path = p;
			f.extension = 'md';
			return f;
		});
		mockPlugin.app.workspace.getActiveViewOfType = vi.fn().mockReturnValue(null);
		mockPlugin.settings.voiceNote = {
			...mockPlugin.settings.voiceNote,
			mobileCaptureMode: 'defer-to-desktop',
			noteFolder: 'MobileInbox',
		};

		const manager = new VoiceNoteManager(mockPlugin);
		try {
			await manager.init();
			voiceStore.update((s) => ({
				...s,
				status: 'error',
				errorMessage: '이전 오류',
			}));

			await manager.transcribeUploadedFile(
				new File([new Uint8Array([1, 2, 3, 4])], 'long_mobile.m4a', { type: 'audio/mp4' }),
			);

			expect(measureSpy).not.toHaveBeenCalled();
			expect(vaultAny.createBinary).toHaveBeenCalledTimes(1);
			expect(createdPaths).toHaveLength(1);
			expect(get(voiceStore).status).toBe('idle');
			expect(get(voiceStore).errorMessage).toBeNull();
		} finally {
			(Platform as { isMobile: boolean }).isMobile = origIsMobile;
			manager.destroy();
		}
	});

	it('recoverUnfinishedSession({ sessionMode: "studio-draft" })는 가드 실패 시 activeSessionMode를 오염시키지 않는다', async () => {
		grantVoiceEntitlement();
		const manager = new VoiceNoteManager(mockPlugin);
		try {
			await manager.init();
			const internal = (manager as unknown as {
				recordingController: { getActiveSessionMode: () => string };
			}).recordingController;

			// 1) 진행 중 상태 가드 차단
			voiceStore.update((s) => ({ ...s, status: 'recording' }));
			await manager.recoverUnfinishedSession({ sessionMode: 'studio-draft' });
			expect(internal.getActiveSessionMode()).toBe('quick-insert');

			// 2) 백업 부재 가드 차단
			voiceStore.update((s) => ({ ...s, status: 'idle' }));
			vi.spyOn(recoveryStore, 'loadBackupSession').mockResolvedValueOnce(null);
			await manager.recoverUnfinishedSession({ sessionMode: 'studio-draft' });
			expect(internal.getActiveSessionMode()).toBe('quick-insert');

			// 3) 무료 길이 초과 가드 차단
			resetEntitlementState();
			setReleasedFeatures(['voice-note']);
			vi.spyOn(recoveryStore, 'loadBackupSession').mockResolvedValueOnce({
				id: 'bk-long',
				chunks: [new Blob([new Uint8Array([1, 2, 3])], { type: 'audio/webm' })],
				mimeType: 'audio/webm',
				elapsedSec: 600,
				targetFilePath: null,
				templateId: 'clean',
				updatedAt: 1700000000000,
			});
			vi.spyOn(audioChunker, 'measureAudioBlobDurationSec').mockResolvedValue(600);
			await manager.recoverUnfinishedSession({ sessionMode: 'studio-draft' });
			expect(internal.getActiveSessionMode()).toBe('quick-insert');
		} finally {
			manager.destroy();
		}
	});

	it('오류+미저장 초안(status === "error" && draft !== null)에서 무료 5분 초과 업로드를 차단해도 error 상태와 초안이 보존된다', async () => {
		resetEntitlementState();
		setReleasedFeatures(['voice-note']);
		vi.spyOn(audioChunker, 'measureAudioBlobDurationSec').mockResolvedValue(600);
		const preservedDraft = {
			rawTranscript: '보존 초안',
			segments: [],
			formattedBody: '## 보존 초안',
			frontmatter: null,
			templateId: 'clean' as const,
			userMemoSnapshot: '',
			pendingAudioBlob: null,
			pendingAudioFilename: null,
			existingAudioVaultPath: null,
			potentialWikiLinkCount: 0,
		};
		voiceStore.update((s) => ({
			...s,
			status: 'error',
			errorMessage: '429 Rate Limit',
			draft: preservedDraft,
		}));

		const manager = new VoiceNoteManager(mockPlugin);
		try {
			await manager.init();
			await manager.transcribeUploadedFile(
				new File([new Uint8Array([1, 2, 3])], 'too_long.webm', { type: 'audio/webm' }),
			);
			expect(get(voiceStore).status).toBe('error');
			expect(get(voiceStore).draft).toEqual(preservedDraft);
			expect(get(voiceStore).errorMessage).toBe('429 Rate Limit');
		} finally {
			manager.destroy();
		}
	});

	it('검토 대상 노트가 화면에서 벗어나면 isReviewTargetVisible이 false가 되고 openReviewTargetNote()로 포커스하거나 연다', async () => {
		const targetFile = new TFile();
		targetFile.path = 'Notes/VoiceTarget.md';
		targetFile.extension = 'md';
		const otherFile = new TFile();
		otherFile.path = 'Notes/OtherNote.md';
		otherFile.extension = 'md';

		const targetLeafEl = document.createElement('div');
		const otherLeafEl = document.createElement('div');
		let currentLeaves: Array<{ view: { file: TFile; getViewType: () => string; containerEl: HTMLElement } }> = [
			{
				view: {
					file: targetFile,
					getViewType: () => 'markdown',
					containerEl: targetLeafEl,
				},
			},
		];

		const workspaceHandlers = new Map<string, Array<(...args: unknown[]) => void>>();
		const setActiveLeaf = vi.fn();
		const openLinkText = vi.fn().mockResolvedValue(undefined);
		const wsAny = mockPlugin.app.workspace as unknown as {
			on: ReturnType<typeof vi.fn>;
			getLeavesOfType: ReturnType<typeof vi.fn>;
			setActiveLeaf: ReturnType<typeof vi.fn>;
			openLinkText: ReturnType<typeof vi.fn>;
		};
		wsAny.on = vi.fn((eventName: string, cb: (...args: unknown[]) => void) => {
			const list = workspaceHandlers.get(eventName) ?? [];
			list.push(cb);
			workspaceHandlers.set(eventName, list);
			return { eventName, cb };
		});
		wsAny.getLeavesOfType = vi.fn((type: string) => (type === 'markdown' ? currentLeaves : []));
		wsAny.setActiveLeaf = setActiveLeaf;
		wsAny.openLinkText = openLinkText;
		mockPlugin.app.vault.getAbstractFileByPath = vi.fn((p: string) => {
			if (p === targetFile.path) return targetFile;
			if (p === otherFile.path) return otherFile;
			return null;
		});

		const manager = new VoiceNoteManager(mockPlugin);
		try {
			await manager.init();

			voiceStore.update((s) => ({
				...s,
				status: 'review',
				reviewResult: {
					targetFilePath: targetFile.path,
					rawTranscript: '원문',
					segments: [],
					formattedMarkdown: '## 요약',
					audioVaultPath: null,
					templateId: 'clean',
					userMemoSnapshot: '',
					createdNewFile: false,
				},
			}));
			expect(get(voiceStore).isReviewTargetVisible).toBe(true);

			// 1) 다른 탭이 활성화되어 대상 리프가 숨겨짐
			targetLeafEl.hidden = true;
			currentLeaves.push({
				view: {
					file: otherFile,
					getViewType: () => 'markdown',
					containerEl: otherLeafEl,
				},
			});
			for (const cb of workspaceHandlers.get('active-leaf-change') ?? []) {
				cb(currentLeaves[1]);
			}
			expect(get(voiceStore).isReviewTargetVisible).toBe(false);

			// 이미 열려 있는 대상 리프가 있으므로 setActiveLeaf로 전환
			await manager.openReviewTargetNote();
			expect(setActiveLeaf).toHaveBeenCalledWith(currentLeaves[0], { focus: true });

			// 2) 대상 리프가 닫힌 경우 openLinkText로 새로 열기
			currentLeaves = [currentLeaves[1]];
			for (const cb of workspaceHandlers.get('file-open') ?? []) {
				cb(otherFile);
			}
			expect(get(voiceStore).isReviewTargetVisible).toBe(false);

			await manager.openReviewTargetNote();
			expect(openLinkText).toHaveBeenCalledWith(targetFile.path, '', false);
		} finally {
			manager.destroy();
		}
	});

	it('같은 탭에서 다른 노트로 전환된 뒤 undoReview()를 호출하면 다른 노트의 에디터를 건드리지 않고 원래 대상 파일만 되돌린다', async () => {
		const targetFile = new TFile();
		targetFile.path = 'Notes/VoiceTarget.md';
		targetFile.extension = 'md';
		const otherFile = new TFile();
		otherFile.path = 'Notes/OtherNote.md';
		otherFile.extension = 'md';

		const replaceRange = vi.fn();
		const sharedEditor = {
			replaceRange,
			getValue: () => '다른 노트 본문',
			getCursor: () => ({ line: 0, ch: 0 }),
		};

		const wsAny = mockPlugin.app.workspace as unknown as {
			getLeavesOfType: ReturnType<typeof vi.fn>;
		};
		// 같은 리프의 에디터가 이제 otherFile을 가리키고 있는 상황
		wsAny.getLeavesOfType = vi.fn((type: string) =>
			type === 'markdown' ? [{ view: { editor: sharedEditor, file: otherFile } }] : [],
		);

		const modifySpy = vi.fn().mockResolvedValue(undefined);
		mockPlugin.app.vault.getAbstractFileByPath = vi.fn((p: string) =>
			p === targetFile.path ? targetFile : null,
		);
		mockPlugin.app.vault.read = vi.fn().mockResolvedValue('기존 본문\n\n## 요약\n- 항목');
		mockPlugin.app.vault.modify = modifySpy;

		const manager = new VoiceNoteManager(mockPlugin);
		try {
			await manager.init();
			const internal = manager as unknown as { targetEditor: unknown };
			internal.targetEditor = sharedEditor;

			voiceStore.update((s) => ({
				...s,
				status: 'review',
				reviewResult: {
					targetFilePath: targetFile.path,
					rawTranscript: '원문',
					segments: [],
					formattedMarkdown: '## 요약\n- 항목',
					insertedRange: { from: { line: 2, ch: 0 }, to: { line: 3, ch: 4 } },
					audioVaultPath: null,
					templateId: 'clean',
					userMemoSnapshot: '',
					createdNewFile: false,
				},
			}));

			await manager.undoReview();

			// 다른 노트로 바뀐 에디터에는 replaceRange를 호출하지 않아야 함
			expect(replaceRange).not.toHaveBeenCalled();
			// 대신 원래 targetFilePath 파일에서만 블록 제거
			expect(modifySpy).toHaveBeenCalledWith(targetFile, '기존 본문');
		} finally {
			manager.destroy();
		}
	});

	it('A문서에서 녹음 시작 후 같은 탭에서 B노트를 연 상태에서 완료해도 B노트를 수정하거나 B본문을 요약에 섞지 않고 A문서에 반영한다', async () => {
		grantVoiceEntitlement();
		mockPlugin.settings.voiceNote = {
			audioStorageMode: 'vault',
			audioFolder: 'Attachments/Voice',
			autoWikiLink: false,
			recordMode: 'post-process',
		};

		const noteA = new TFile();
		noteA.path = 'Notes/DocA.md';
		noteA.name = 'DocA.md';
		noteA.basename = 'DocA';
		noteA.extension = 'md';

		const noteB = new TFile();
		noteB.path = 'Notes/DocB.md';
		noteB.name = 'DocB.md';
		noteB.basename = 'DocB';
		noteB.extension = 'md';

		let noteADiskContent = '# A 문서\n기존 A 내용';
		const noteBContent = '# B 문서\nB의 민감한 기존 내용\nB의 상세 일정표';

		// Obsidian이 같은 탭에서 파일 전환 시 재사용하는 단일 MarkdownView / Editor 시뮬레이션
		let currentViewFile: TFile = noteA;
		let currentEditorContent = noteADiskContent;
		const replaceRangeSpy = vi.fn();
		const sharedEditor = {
			getValue: () => currentEditorContent,
			getCursor: () => ({ line: 1, ch: 8 }),
			setCursor: vi.fn(),
			replaceRange: replaceRangeSpy,
		};
		const sharedView = {
			file: currentViewFile,
			editor: sharedEditor,
		};
		Object.defineProperty(sharedView, 'file', {
			get: () => currentViewFile,
			enumerable: true,
		});

		const wsAny = mockPlugin.app.workspace as unknown as {
			getActiveViewOfType: ReturnType<typeof vi.fn>;
			getActiveFile: ReturnType<typeof vi.fn>;
			getLeavesOfType: ReturnType<typeof vi.fn>;
		};
		wsAny.getActiveViewOfType = vi.fn().mockReturnValue(sharedView);
		wsAny.getActiveFile = vi.fn(() => currentViewFile);
		wsAny.getLeavesOfType = vi.fn((type: string) =>
			type === 'markdown' ? [{ view: sharedView }] : [],
		);

		mockPlugin.app.vault.read = vi.fn(async (file: TFile) =>
			file.path === noteA.path ? noteADiskContent : noteBContent,
		);
		const modifySpy = vi.fn(async (file: TFile, next: string) => {
			if (file.path === noteA.path) {
				noteADiskContent = next;
			}
		});
		mockPlugin.app.vault.modify = modifySpy;
		mockPlugin.app.vault.getAbstractFileByPath = vi.fn((p: string) => {
			if (p === noteA.path) return noteA;
			if (p === noteB.path) return noteB;
			return null;
		});

		vi.spyOn(sttResolver, 'resolveSttEngine').mockReturnValue({
			id: 'mock-stt',
			label: 'Mock STT',
			transcribe: vi.fn().mockResolvedValue({
				text: 'A 문서에 추가할 음성 메모입니다.',
				segments: [{ startSec: 0, endSec: 3, text: 'A 문서에 추가할 음성 메모입니다.' }],
				engineLabel: 'Mock STT',
			}),
		});
		const chatSpy = vi.fn().mockResolvedValue({
			content: '> [!summary] 요약\n> - A 문서 음성 메모',
		});
		vi.spyOn(llmProviders, 'createProvider').mockReturnValue({
			providerId: 'prov-1',
			listModels: vi.fn(),
			chat: chatSpy,
			stream: vi.fn(),
			embed: vi.fn(),
		});

		const manager = new VoiceNoteManager(mockPlugin);
		try {
			await manager.init();

			// 1. A 문서에서 녹음 시작
			await manager.startRecording();
			expect(get(voiceStore).quickInsertTargetPath).toBe(noteA.path);

			// 2. 녹음 중 같은 탭에서 B 노트를 열어 내용 확인 (같은 editor/view 인스턴스 재사용)
			currentViewFile = noteB;
			currentEditorContent = noteBContent;

			// 3. B 노트를 보고 있는 상태에서 하단 완료 클릭
			await manager.stopAndProcess();

			// B 노트의 에디터는 절대 수정되지 않아야 함
			expect(replaceRangeSpy).not.toHaveBeenCalled();

			// LLM 프롬프트에 B 노트의 본문이 <user_notes>로 혼입되지 않아야 함
			expect(chatSpy).toHaveBeenCalledTimes(1);
			const llmMessages = chatSpy.mock.calls[0][0] as Array<{ role: string; content: string }>;
			const userPrompt = llmMessages.find((m) => m.role === 'user')?.content ?? '';
			expect(userPrompt).not.toContain('B의 민감한 기존 내용');
			expect(userPrompt).not.toContain('<user_notes>');

			// 오디오 임베드와 요약은 원래 A 문서에만 기록되어야 함
			expect(modifySpy).toHaveBeenCalledWith(noteA, expect.stringContaining('![[Attachments/Voice/recording_'));
			expect(noteADiskContent).toContain('# A 문서\n기존 A 내용');
			expect(noteADiskContent).toContain('> [!summary] 요약\n> - A 문서 음성 메모');
			expect(get(voiceStore).reviewResult?.targetFilePath).toBe(noteA.path);
			expect(get(voiceStore).reviewResult?.insertedRange).toBeUndefined();
			expect(get(voiceStore).isReviewTargetVisible).toBe(false);

			// B 노트를 보고 있는 상태에서 Undo해도 B는 건드리지 않고 A에서만 제거
			await manager.undoReview();
			expect(replaceRangeSpy).not.toHaveBeenCalled();
			expect(noteADiskContent).toBe('# A 문서\n기존 A 내용');
		} finally {
			manager.destroy();
		}
	});

	it('녹음 완료 후 STT/LLM 처리 도중 같은 탭에서 B노트로 전환되거나 A탭을 닫아도 결과는 A문서에만 기록된다', async () => {
		grantVoiceEntitlement();

		const noteA = new TFile();
		noteA.path = 'Notes/DocA.md';
		noteA.name = 'DocA.md';
		noteA.basename = 'DocA';
		noteA.extension = 'md';

		const noteB = new TFile();
		noteB.path = 'Notes/DocB.md';
		noteB.name = 'DocB.md';
		noteB.basename = 'DocB';
		noteB.extension = 'md';

		let noteADiskContent = '# A 문서';
		let currentViewFile: TFile = noteA;
		const replaceRangeSpy = vi.fn();
		const sharedEditor = {
			getValue: () => (currentViewFile.path === noteA.path ? noteADiskContent : '# B 문서'),
			getCursor: () => ({ line: 0, ch: 6 }),
			setCursor: vi.fn(),
			replaceRange: replaceRangeSpy,
		};
		const sharedView = {
			get file() {
				return currentViewFile;
			},
			editor: sharedEditor,
		};

		const wsAny = mockPlugin.app.workspace as unknown as {
			getActiveViewOfType: ReturnType<typeof vi.fn>;
			getActiveFile: ReturnType<typeof vi.fn>;
			getLeavesOfType: ReturnType<typeof vi.fn>;
		};
		wsAny.getActiveViewOfType = vi.fn().mockReturnValue(sharedView);
		wsAny.getActiveFile = vi.fn(() => currentViewFile);
		wsAny.getLeavesOfType = vi.fn((type: string) =>
			type === 'markdown' ? [{ view: sharedView }] : [],
		);

		mockPlugin.app.vault.read = vi.fn(async () => noteADiskContent);
		const modifySpy = vi.fn(async (_file: TFile, next: string) => {
			noteADiskContent = next;
		});
		mockPlugin.app.vault.modify = modifySpy;

		vi.spyOn(sttResolver, 'resolveSttEngine').mockReturnValue({
			id: 'mock-stt',
			label: 'Mock STT',
			transcribe: vi.fn().mockImplementation(async () => {
				// STT 진행 도중 사용자가 같은 탭에서 B 문서로 이동
				currentViewFile = noteB;
				return {
					text: '처리 중 이동 테스트',
					segments: [{ startSec: 0, endSec: 2, text: '처리 중 이동 테스트' }],
					engineLabel: 'Mock STT',
				};
			}),
		});
		vi.spyOn(llmProviders, 'createProvider').mockReturnValue({
			providerId: 'prov-1',
			listModels: vi.fn(),
			chat: vi.fn().mockResolvedValue({ content: '## 정리\n처리 중 이동 테스트' }),
			stream: vi.fn(),
			embed: vi.fn(),
		});

		const manager = new VoiceNoteManager(mockPlugin);
		try {
			await manager.init();
			await manager.startRecording();
			await manager.stopAndProcess();

			expect(replaceRangeSpy).not.toHaveBeenCalled();
			expect(modifySpy).toHaveBeenCalledWith(noteA, expect.stringContaining('## 정리\n처리 중 이동 테스트'));
		} finally {
			manager.destroy();
		}
	});

	it('live-insert 모드에서 A문서 녹음 중 같은 탭에서 B노트로 전환하면 후속 청크는 B에 삽입되지 않고 완료 시 A의 기존 삽입 구간만 최종 결과로 교체한다', async () => {
		grantVoiceEntitlement();
		mockPlugin.settings.voiceNote = {
			audioStorageMode: 'discard',
			autoWikiLink: false,
			recordMode: 'live-insert',
		};

		const noteA = new TFile();
		noteA.path = 'Notes/DocA.md';
		noteA.name = 'DocA.md';
		noteA.basename = 'DocA';
		noteA.extension = 'md';

		const noteB = new TFile();
		noteB.path = 'Notes/DocB.md';
		noteB.name = 'DocB.md';
		noteB.basename = 'DocB';
		noteB.extension = 'md';

		let noteADiskContent = '# A 문서\n';
		let noteBContent = '# B 문서\n';
		let currentViewFile: TFile = noteA;

		const posToOffset = (doc: string, pos: { line: number; ch: number }): number => {
			const lines = doc.split('\n');
			let offset = 0;
			for (let i = 0; i < Math.min(pos.line, lines.length); i++) {
				offset += lines[i].length + 1;
			}
			return offset + pos.ch;
		};

		const replaceRangeSpy = vi.fn(
			(text: string, from: { line: number; ch: number }, to?: { line: number; ch: number }) => {
				if (currentViewFile.path === noteA.path) {
					const startOff = posToOffset(noteADiskContent, from);
					const endOff = to ? posToOffset(noteADiskContent, to) : startOff;
					noteADiskContent =
						noteADiskContent.slice(0, startOff) + text + noteADiskContent.slice(endOff);
				} else {
					noteBContent += text;
				}
			},
		);

		const sharedEditor = {
			getValue: () => (currentViewFile.path === noteA.path ? noteADiskContent : noteBContent),
			getCursor: () => ({ line: 1, ch: 0 }),
			setCursor: vi.fn(),
			replaceRange: replaceRangeSpy,
		};
		const sharedView = {
			get file() {
				return currentViewFile;
			},
			editor: sharedEditor,
		};

		const wsAny = mockPlugin.app.workspace as unknown as {
			getActiveViewOfType: ReturnType<typeof vi.fn>;
			getActiveFile: ReturnType<typeof vi.fn>;
			getLeavesOfType: ReturnType<typeof vi.fn>;
		};
		wsAny.getActiveViewOfType = vi.fn().mockReturnValue(sharedView);
		wsAny.getActiveFile = vi.fn(() => currentViewFile);
		wsAny.getLeavesOfType = vi.fn((type: string) =>
			type === 'markdown' ? [{ view: sharedView }] : [],
		);

		mockPlugin.app.vault.read = vi.fn(async () => noteADiskContent);
		mockPlugin.app.vault.modify = vi.fn(async (_file: TFile, next: string) => {
			noteADiskContent = next;
		});

		const transcribeSpy = vi
			.fn()
			.mockResolvedValueOnce({
				text: '첫 번째 문장',
				segments: [{ startSec: 0, endSec: 2, text: '첫 번째 문장' }],
				engineLabel: 'Mock STT',
			})
			.mockResolvedValueOnce({
				text: '두 번째 문장',
				segments: [{ startSec: 2, endSec: 4, text: '두 번째 문장' }],
				engineLabel: 'Mock STT',
			});
		vi.spyOn(sttResolver, 'resolveSttEngine').mockReturnValue({
			id: 'mock-stt',
			label: 'Mock STT',
			transcribe: transcribeSpy,
		});
		vi.spyOn(llmProviders, 'createProvider').mockReturnValue({
			providerId: 'prov-1',
			listModels: vi.fn(),
			chat: vi.fn().mockResolvedValue({ content: '## 정리\n첫 번째와 두 번째 문장' }),
			stream: vi.fn(),
			embed: vi.fn(),
		});

		const manager = new VoiceNoteManager(mockPlugin);
		try {
			await manager.init();
			await manager.startRecording();

			const internal = (manager as unknown as {
				recordingController: {
					enqueueLiveChunkTranscription: (blob: Blob, offsetSec: number) => void;
					liveTranscriber: { waitForIdle: () => Promise<void> };
				};
			}).recordingController;

			// 1. A 문서에서 첫 번째 실시간 청크 수신 -> A 에디터에 정상 삽입
			internal.enqueueLiveChunkTranscription(new Blob(['c1']), 0);
			await internal.liveTranscriber.waitForIdle();
			expect(noteADiskContent).toBe('# A 문서\n첫 번째 문장');

			// 2. 같은 탭에서 B 노트로 전환 후 두 번째 청크 수신 -> B 에디터에는 미삽입, 세그먼트는 보존
			currentViewFile = noteB;
			internal.enqueueLiveChunkTranscription(new Blob(['c2']), 2);
			await internal.liveTranscriber.waitForIdle();
			expect(noteBContent).toBe('# B 문서\n');
			expect(get(voiceStore).liveSegments).toHaveLength(2);

			// 3. B 노트에서 완료 클릭 -> A 문서의 기존 실시간 삽입 원문 구간이 최종 정리본으로 깔끔히 교체
			await manager.stopAndProcess();
			expect(noteBContent).toBe('# B 문서\n');
			expect(noteADiskContent).toContain('# A 문서\n## 정리\n첫 번째와 두 번째 문장');
			expect(noteADiskContent).not.toContain('\n첫 번째 문장\n');
		} finally {
			manager.destroy();
		}
	});

	it('분할 화면에서 B노트가 포커스된 상태로 A노트 헤더의 마이크 버튼을 누르면 A노트를 대상으로 녹음을 시작한다', async () => {
		grantVoiceEntitlement();

		const noteA = new TFile();
		noteA.path = 'Notes/DocA.md';
		noteA.name = 'DocA.md';
		noteA.basename = 'DocA';
		noteA.extension = 'md';

		const noteB = new TFile();
		noteB.path = 'Notes/DocB.md';
		noteB.name = 'DocB.md';
		noteB.basename = 'DocB';
		noteB.extension = 'md';

		const actionHolder: { clickOnA?: () => void } = {};
		const viewA = new MarkdownView({} as WorkspaceLeaf);
		viewA.file = noteA;
		viewA.editor = {
			getValue: () => '# A 문서',
			getCursor: () => ({ line: 0, ch: 6 }),
			setCursor: vi.fn(),
			replaceRange: vi.fn(),
		} as unknown as MarkdownView['editor'];
		(viewA as unknown as { addAction: (icon: string, title: string, cb: () => void) => HTMLElement }).addAction =
			vi.fn((_icon: string, _title: string, cb: () => void) => {
				actionHolder.clickOnA = cb;
				return document.createElement('button');
			});

		const viewB = new MarkdownView({} as WorkspaceLeaf);
		viewB.file = noteB;
		viewB.editor = {
			getValue: () => '# B 문서',
			getCursor: () => ({ line: 0, ch: 6 }),
			setCursor: vi.fn(),
			replaceRange: vi.fn(),
		} as unknown as MarkdownView['editor'];
		(viewB as unknown as { addAction: (icon: string, title: string, cb: () => void) => HTMLElement }).addAction =
			vi.fn(() => document.createElement('button'));

		const wsAny = mockPlugin.app.workspace as unknown as {
			getActiveViewOfType: ReturnType<typeof vi.fn>;
			getActiveFile: ReturnType<typeof vi.fn>;
			getLeavesOfType: ReturnType<typeof vi.fn>;
		};
		// 현재 활성(포커스) 뷰는 B 노트
		wsAny.getActiveViewOfType = vi.fn().mockReturnValue(viewB);
		wsAny.getActiveFile = vi.fn().mockReturnValue(noteB);
		wsAny.getLeavesOfType = vi.fn((type: string) =>
			type === 'markdown' ? [{ view: viewA }, { view: viewB }] : [],
		);

		const manager = new VoiceNoteManager(mockPlugin);
		try {
			await manager.init();
			expect(actionHolder.clickOnA).toBeDefined();
			actionHolder.clickOnA?.();
			await vi.waitFor(() => {
				expect(get(voiceStore).status).toBe('recording');
			});

			expect(get(voiceStore).quickInsertTargetPath).toBe(noteA.path);
		} finally {
			manager.destroy();
		}
	});

	it('커스텀 음성 템플릿 파일을 열람·편집하더라도 lastActiveMarkdownPath와 스튜디오 기존 노트 대상 경로에 템플릿 파일이 자동 선택되지 않는다', async () => {
		grantVoiceEntitlement();
		const tplPath = 'Templates/VoiceNote/lumina_voice.md';
		mockPlugin.settings.voiceNote = {
			...(mockPlugin.settings.voiceNote ?? {}),
			customTemplatePath: tplPath,
		};

		const tplFile = new TFile();
		tplFile.path = tplPath;
		tplFile.name = 'lumina_voice.md';
		tplFile.basename = 'lumina_voice';
		tplFile.extension = 'md';

		const normalFile = new TFile();
		normalFile.path = 'Notes/WorkNote.md';
		normalFile.name = 'WorkNote.md';
		normalFile.basename = 'WorkNote';
		normalFile.extension = 'md';

		const workspaceHandlers = new Map<string, Array<(...args: unknown[]) => void>>();
		const wsAny = mockPlugin.app.workspace as unknown as {
			on: ReturnType<typeof vi.fn>;
			getActiveFile: ReturnType<typeof vi.fn>;
			getActiveViewOfType: ReturnType<typeof vi.fn>;
		};
		wsAny.on = vi.fn((eventName: string, cb: (...args: unknown[]) => void) => {
			const list = workspaceHandlers.get(eventName) ?? [];
			list.push(cb);
			workspaceHandlers.set(eventName, list);
			return { eventName, cb };
		});
		wsAny.getActiveFile = vi.fn().mockReturnValue(tplFile);
		wsAny.getActiveViewOfType = vi.fn().mockReturnValue({ file: tplFile });

		const manager = new VoiceNoteManager(mockPlugin);
		try {
			await manager.init();
			// 초기화 시 활성 파일이 커스텀 템플릿이면 lastActiveMarkdownPath로 기록되지 않아야 함
			expect(get(voiceStore).lastActiveMarkdownPath).toBeNull();

			// 일반 노트로 이동하면 정상 기록됨
			for (const cb of workspaceHandlers.get('active-leaf-change') ?? []) {
				cb({ view: { file: normalFile } });
			}
			expect(get(voiceStore).lastActiveMarkdownPath).toBe(normalFile.path);

			// 이후 커스텀 템플릿 파일을 다시 열어도 기존 일반 노트 경로가 유지되어야 함
			for (const cb of workspaceHandlers.get('active-leaf-change') ?? []) {
				cb({ view: { file: tplFile } });
			}
			expect(get(voiceStore).lastActiveMarkdownPath).toBe(normalFile.path);

			// 스튜디오 초기 동기화 시에도 커스텀 템플릿이 아닌 일반 노트가 선택되어야 함
			manager.syncInitialStudioPreferences();
			expect(get(voiceStore).studioTargetNotePath).toBe(normalFile.path);
		} finally {
			manager.destroy();
		}
	});

	it('dismissError·AbortError·빈 오디오 결과의 idle 초기화는 세션/진행 필드를 정리하면서 hasRecoverableSession을 보존한다', async () => {
		grantVoiceEntitlement();
		const manager = new VoiceNoteManager(mockPlugin);
		try {
			// 1) dismissError(): 세션/경로/오류/진행 필드는 정리하되 복구 백업 플래그는 유지
			patchVoiceState({
				status: 'error',
				sessionMode: 'studio-draft',
				quickInsertTargetPath: 'Notes/Target.md',
				quickInsertOutputTarget: 'daily-note',
				progressStep: 2,
				progressDetail: '정리 중',
				errorMessage: '네트워크 오류',
				liveSttError: '자막 오류',
				hasRecoverableSession: true,
				draft: null,
				reviewResult: null,
			});
			manager.dismissError();
			expect(get(voiceStore)).toMatchObject({
				status: 'idle',
				sessionMode: 'quick-insert',
				quickInsertTargetPath: null,
				quickInsertOutputTarget: 'auto',
				progressStep: 0,
				progressDetail: '',
				errorMessage: null,
				liveSttError: null,
				hasRecoverableSession: true,
			});

			// 2) AbortError (초안/검토 부재): 세션/경로/진행 필드는 정리하되 hasRecoverableSession은 유지
			patchVoiceState({
				status: 'transcribing',
				sessionMode: 'studio-draft',
				quickInsertTargetPath: 'Notes/Target.md',
				progressStep: 1,
				progressDetail: '전사 중',
				hasRecoverableSession: true,
				draft: null,
				reviewResult: null,
			});
			const abortErr = new Error('aborted');
			abortErr.name = 'AbortError';
			(manager as unknown as { handlePipelineError: (err: unknown) => void }).handlePipelineError(
				abortErr,
			);
			expect(get(voiceStore)).toMatchObject({
				status: 'idle',
				sessionMode: 'quick-insert',
				quickInsertTargetPath: null,
				progressStep: 0,
				progressDetail: '',
				hasRecoverableSession: true,
			});

			// 3) 빈 오디오 업로드(!output): idle 리셋 후에도 기존 복구 가능 플래그 유지
			patchVoiceState({
				sessionMode: 'studio-draft',
				quickInsertTargetPath: 'Notes/Target.md',
				progressStep: 1,
				progressDetail: '전사 중',
				hasRecoverableSession: true,
				stoppedByFreeLimit: true,
				wikiLinkHintDismissed: true,
			});
			const emptyFile = new File([], 'empty.webm', { type: 'audio/webm' });
			await manager.transcribeUploadedFile(emptyFile, { sessionMode: 'studio-draft' });
			expect(get(voiceStore)).toMatchObject({
				status: 'idle',
				sessionMode: 'quick-insert',
				quickInsertTargetPath: null,
				progressStep: 0,
				progressDetail: '',
				stoppedByFreeLimit: false,
				wikiLinkHintDismissed: false,
				hasRecoverableSession: true,
			});
		} finally {
			manager.destroy();
		}
	});

	it('saveStudioDraft는 기존 노트가 이미 열린 탭에 있으면 새 탭 대신 해당 탭을 재사용하고 lastSavedNote를 기록한다', async () => {
		grantVoiceEntitlement();
		const existingNote = new TFile();
		existingNote.path = 'Notes/Meeting.md';
		existingNote.name = 'Meeting.md';
		existingNote.basename = 'Meeting';
		existingNote.extension = 'md';

		const existingLeaf = {
			view: {
				getViewType: () => 'markdown',
				file: existingNote,
			},
		};
		const setActiveLeaf = vi.fn();
		const getLeaf = vi.fn();
		const workspaceAny = mockPlugin.app.workspace as unknown as {
			getLeavesOfType: ReturnType<typeof vi.fn>;
			setActiveLeaf: ReturnType<typeof vi.fn>;
			getLeaf: ReturnType<typeof vi.fn>;
		};
		workspaceAny.getLeavesOfType = vi.fn((type: string) =>
			type === 'markdown' ? [existingLeaf] : [],
		);
		workspaceAny.setActiveLeaf = setActiveLeaf;
		workspaceAny.getLeaf = getLeaf;

		let content = '# Meeting';
		const vaultAny = mockPlugin.app.vault as unknown as {
			getAbstractFileByPath: ReturnType<typeof vi.fn>;
			read: ReturnType<typeof vi.fn>;
			modify: ReturnType<typeof vi.fn>;
		};
		vaultAny.getAbstractFileByPath = vi.fn((p: string) =>
			p === existingNote.path ? existingNote : null,
		);
		vaultAny.read = vi.fn(async () => content);
		vaultAny.modify = vi.fn(async (_f: TFile, next: string) => {
			content = next;
		});

		const manager = new VoiceNoteManager(mockPlugin);
		try {
			await manager.init();
			voiceStore.update((s) => ({
				...s,
				status: 'review',
				sessionMode: 'studio-draft',
				studioSaveMode: 'existing-note',
				studioTargetNotePath: existingNote.path,
				draft: {
					rawTranscript: '회의 내용',
					segments: [],
					formattedBody: '## 회의 메모\n- 결정 사항',
					frontmatter: null,
					templateId: 'clean',
					userMemoSnapshot: '',
					pendingAudioBlob: null,
					pendingAudioFilename: null,
					existingAudioVaultPath: null,
					potentialWikiLinkCount: 0,
				},
			}));

			const saved = await manager.saveStudioDraft();
			expect(saved).toBe(true);
			expect(setActiveLeaf).toHaveBeenCalledWith(existingLeaf, { focus: true });
			expect(getLeaf).not.toHaveBeenCalled();
			expect(get(voiceStore).lastSavedNote).toMatchObject({
				filePath: 'Notes/Meeting.md',
				saveMode: 'existing-note',
			});
		} finally {
			manager.destroy();
		}
	});

	it('녹음 중 및 수동 일시정지 중 onInterrupted 발생 시 recordingInterrupted를 설정하고 재개를 차단한다', async () => {
		const endedHolder: { cb: (() => void) | null } = { cb: null };
		const mockTrack = {
			readyState: 'live' as MediaStreamTrackState,
			stop: trackStopMock,
			addEventListener: vi.fn((event: string, cb: () => void) => {
				if (event === 'ended') endedHolder.cb = cb;
			}),
			removeEventListener: vi.fn(),
		};
		Object.defineProperty(navigator, 'mediaDevices', {
			configurable: true,
			value: {
				getUserMedia: vi.fn().mockResolvedValue({
					getTracks: () => [mockTrack],
				}),
			},
		});

		vi.spyOn(sttResolver, 'resolveSttEngine').mockReturnValue({
			id: 'mock-stt',
			label: 'Mock STT',
			transcribe: vi.fn().mockResolvedValue({
				text: '중단 전 발화 내용',
				segments: [{ startSec: 0, endSec: 2, text: '중단 전 발화 내용' }],
				engineLabel: 'Mock STT',
			}),
		});
		vi.spyOn(llmProviders, 'createProvider').mockReturnValue({
			providerId: 'prov-1',
			listModels: vi.fn(),
			chat: vi.fn().mockResolvedValue({ content: '정리 본문' }),
			stream: vi.fn(),
			embed: vi.fn(),
		});

		const manager = new VoiceNoteManager(mockPlugin);
		try {
			await manager.init();

			// 1) 녹음 중 트랙 종료
			await manager.startRecording();
			mockTrack.readyState = 'ended';
			endedHolder.cb?.();
			expect(get(voiceStore).status).toBe('paused');
			expect(get(voiceStore).recordingInterrupted).toBe(true);

			// 재개 시도 -> 차단되어 paused + recordingInterrupted 유지
			manager.resumeRecording();
			expect(get(voiceStore).status).toBe('paused');
			expect(get(voiceStore).recordingInterrupted).toBe(true);

			// stopAndProcess 완료 시 recordingInterrupted 초기화
			await manager.stopAndProcess();
			expect(get(voiceStore).recordingInterrupted).toBe(false);

			// 2) 수동 일시정지 후 트랙 종료
			mockTrack.readyState = 'live';
			await manager.startRecording();
			manager.pauseRecording();
			expect(get(voiceStore).status).toBe('paused');
			expect(get(voiceStore).recordingInterrupted).toBe(false);

			mockTrack.readyState = 'ended';
			endedHolder.cb?.();
			expect(get(voiceStore).status).toBe('paused');
			expect(get(voiceStore).recordingInterrupted).toBe(true);
		} finally {
			manager.destroy();
		}
	});

	it('모바일에서 대용량 볼트 오디오 transcribeVaultFile() 시 readBinary를 건너뛰고 데스크톱 지연 저장으로 폴백한다', async () => {
		const mutablePlatform = Platform as { isMobile: boolean };
		const origIsMobile = mutablePlatform.isMobile;
		mutablePlatform.isMobile = true;

		vi.spyOn(sttResolver, 'resolveSttEngine').mockReturnValue({
			id: 'stt-google-1',
			label: 'Gemini',
			maxDirectAudioBytes: 14 * 1024 * 1024,
			transcribe: vi.fn(),
		});

		const readBinarySpy = vi.fn();
		const vaultAny = mockPlugin.app.vault as unknown as {
			readBinary: ReturnType<typeof vi.fn>;
			create: ReturnType<typeof vi.fn>;
			getAbstractFileByPath: ReturnType<typeof vi.fn>;
		};
		vaultAny.readBinary = readBinarySpy;
		vaultAny.create = vi.fn(async (path: string) => {
			const f = new TFile();
			f.path = path;
			return f;
		});
		vaultAny.getAbstractFileByPath = vi.fn(() => null);

		const bigAudio = new TFile();
		bigAudio.path = 'Voice/large_meeting.m4a';
		bigAudio.extension = 'm4a';
		bigAudio.name = 'large_meeting.m4a';
		bigAudio.stat = { ctime: 0, mtime: 0, size: 18 * 1024 * 1024 };

		const manager = new VoiceNoteManager(mockPlugin);
		try {
			await manager.init();
			await manager.transcribeVaultFile(bigAudio);
			expect(readBinarySpy).not.toHaveBeenCalled();
			expect(fakeDocContent).toContain('lumina-voice:pending');
			expect(fakeDocContent).toContain('Voice/large_meeting.m4a');
		} finally {
			mutablePlatform.isMobile = origIsMobile;
			manager.destroy();
		}
	});

	it('MobileAudioSplitLimitError 발생 시 handlePipelineError가 다국어 안내 메시지를 errorMessage에 설정한다', async () => {
		vi.spyOn(sttResolver, 'resolveSttEngine').mockReturnValue({
			id: 'stt-google-1',
			label: 'Gemini',
			maxDirectAudioBytes: 14 * 1024 * 1024,
			transcribe: vi.fn(),
		});
		vi.spyOn(audioChunker, 'splitAudioBlobForApi').mockRejectedValueOnce(
			new audioChunker.MobileAudioSplitLimitError(),
		);
		vi.spyOn(audioChunker, 'measureAudioBlobDurationSec').mockResolvedValueOnce(60);

		const manager = new VoiceNoteManager(mockPlugin);
		try {
			await manager.init();
			const file = new File([new Uint8Array([1, 2, 3])], 'big.m4a', { type: 'audio/mp4' });
			await manager.transcribeUploadedFile(file);
			expect(get(voiceStore).status).toBe('error');
			expect(get(voiceStore).errorMessage).toBe(t('voiceNote.notices.mobileAudioTooLargeForSplit'));
		} finally {
			manager.destroy();
		}
	});

	it('MediaRecorder.pause()가 실패하면 UI 상태를 recording으로 유지하고 안내 Notice를 표시한다', async () => {
		grantVoiceEntitlement();
		const BaseRecorder = globalThis.MediaRecorder;
		class ThrowingPauseRecorder extends BaseRecorder {
			override pause() {
				throw new Error('InvalidStateError: pause unsupported');
			}
		}
		vi.stubGlobal('MediaRecorder', ThrowingPauseRecorder);
		const noticeSpy = vi.spyOn(obsidian, 'Notice');

		const manager = new VoiceNoteManager(mockPlugin);
		try {
			await manager.init();
			await manager.startRecording();
			expect(get(voiceStore).status).toBe('recording');

			manager.pauseRecording();
			expect(get(voiceStore).status).toBe('recording');
			expect(noticeSpy).toHaveBeenCalledWith(t('voiceNote.notices.pauseUnsupported'));
		} finally {
			noticeSpy.mockRestore();
			manager.destroy();
		}
	});
});
