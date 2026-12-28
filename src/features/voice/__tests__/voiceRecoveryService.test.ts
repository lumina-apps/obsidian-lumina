import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { TFile } from 'obsidian';
import type LuminaPlugin from '../../../main';
import { DEFAULT_SETTINGS } from '../../../core/settings/defaultSettings';
import {
	resetEntitlementState,
	setEntitlementState,
	setReleasedFeatures,
} from '../../../core/store/entitlementStore';
import { getVoiceState, patchVoiceState, resetVoiceStore } from '../../../core/store/voiceStore';
import { debugLogger } from '../../../shared/debugLogger';
import * as recoveryStore from '../audio/audioRecoveryStore';
import {
	discardUnfinishedVoiceSession,
	recoverUnfinishedVoiceSession,
	saveUnfinishedVoiceSessionOnly,
	type VoiceRecoveryContext,
} from '../voiceRecoveryService';

function makeContext(overrides: Partial<VoiceRecoveryContext> = {}): VoiceRecoveryContext {
	const settings = JSON.parse(JSON.stringify(DEFAULT_SETTINGS)) as typeof DEFAULT_SETTINGS;
	const targetFile = new TFile();
	targetFile.path = 'Notes/meeting.md';
	const mockEditor = { getValue: () => '' };

	const plugin = {
		app: {
			vault: {
				getAbstractFileByPath: vi.fn((p: string) => (p === 'Notes/meeting.md' ? targetFile : null)),
			},
			workspace: {
				getActiveViewOfType: vi.fn(() => ({ file: targetFile, editor: mockEditor })),
			},
		},
		settings,
	} as unknown as LuminaPlugin;

	return {
		plugin,
		isDestroyed: () => false,
		setTargetContext: vi.fn(),
		ensureOverlayMounted: vi.fn(),
		unmountOverlayIfIdle: vi.fn(),
		setAbortController: vi.fn(),
		checkFreeAudioDurationAllowed: vi.fn().mockResolvedValue(true),
		runTranscriptionAndFormattingPipeline: vi.fn().mockResolvedValue(true),
		saveDeferredVoiceNote: vi.fn().mockResolvedValue(undefined),
		...overrides,
	};
}

describe('voiceRecoveryService', () => {
	beforeEach(() => {
		resetVoiceStore();
		resetEntitlementState();
		setReleasedFeatures(['voice-note']);
		setEntitlementState({
			tier: 'pro',
			status: 'active',
			enabledFeatures: new Set(['voice-note']),
		});
	});

	afterEach(() => {
		resetVoiceStore();
		resetEntitlementState();
		vi.restoreAllMocks();
	});

	it('백업 세션이 없으면 hasRecoverableSession을 false로 내리고 오버레이를 해제한다', async () => {
		patchVoiceState({ hasRecoverableSession: true });
		vi.spyOn(recoveryStore, 'loadBackupSession').mockResolvedValueOnce(null);
		const ctx = makeContext();

		await recoverUnfinishedVoiceSession(ctx);

		expect(getVoiceState().hasRecoverableSession).toBe(false);
		expect(ctx.unmountOverlayIfIdle).toHaveBeenCalledTimes(1);
		expect(ctx.runTranscriptionAndFormattingPipeline).not.toHaveBeenCalled();
	});

	it('복구 성공 시 대상 파일/에디터를 복원하고 백업을 삭제한다', async () => {
		vi.spyOn(recoveryStore, 'loadBackupSession').mockResolvedValueOnce({
			id: 'backup-1',
			chunks: [new Blob(['audio'], { type: 'audio/webm' })],
			mimeType: 'audio/webm',
			elapsedSec: 12,
			targetFilePath: 'Notes/meeting.md',
			templateId: 'meeting',
			updatedAt: 1700000000000,
		});
		const clearSpy = vi.spyOn(recoveryStore, 'clearBackupSession').mockResolvedValueOnce(undefined);
		const ctx = makeContext();

		await recoverUnfinishedVoiceSession(ctx);

		expect(ctx.setTargetContext).toHaveBeenCalledWith(expect.any(TFile), expect.anything());
		expect(ctx.ensureOverlayMounted).toHaveBeenCalledTimes(1);
		expect(ctx.runTranscriptionAndFormattingPipeline).toHaveBeenCalledWith(
			expect.objectContaining({
				templateId: 'meeting',
				existingAudioVaultPath: null,
			}),
		);
		expect(clearSpy).toHaveBeenCalledTimes(1);
		expect(getVoiceState().hasRecoverableSession).toBe(false);
	});

	it('무료 길이 제한에 걸리면 변환 파이프라인을 실행하지 않는다', async () => {
		vi.spyOn(recoveryStore, 'loadBackupSession').mockResolvedValueOnce({
			id: 'backup-2',
			chunks: [new Blob(['audio'], { type: 'audio/webm' })],
			mimeType: 'audio/webm',
			elapsedSec: 400,
			targetFilePath: null,
			templateId: 'verbatim',
			updatedAt: 1700000000000,
		});
		const ctx = makeContext({
			checkFreeAudioDurationAllowed: vi.fn().mockResolvedValue(false),
		});

		await recoverUnfinishedVoiceSession(ctx);

		expect(ctx.runTranscriptionAndFormattingPipeline).not.toHaveBeenCalled();
	});

	it('saveUnfinishedVoiceSessionOnly()는 STT 없이 지연 저장 후 백업을 비우고, 오류 시 로그를 남긴다', async () => {
		vi.spyOn(recoveryStore, 'loadBackupSession').mockResolvedValueOnce({
			id: 'backup-3',
			chunks: [new Blob(['audio'], { type: 'audio/webm' })],
			mimeType: 'audio/webm',
			elapsedSec: 10,
			targetFilePath: 'Notes/meeting.md',
			templateId: 'meeting',
			updatedAt: 1700000000000,
		});
		const clearSpy = vi.spyOn(recoveryStore, 'clearBackupSession').mockResolvedValueOnce(undefined);
		const ctx = makeContext();

		await saveUnfinishedVoiceSessionOnly(ctx);

		expect(ctx.saveDeferredVoiceNote).toHaveBeenCalledTimes(1);
		expect(clearSpy).toHaveBeenCalledTimes(1);
		expect(ctx.unmountOverlayIfIdle).toHaveBeenCalledTimes(1);

		// 오류 분기
		vi.spyOn(recoveryStore, 'loadBackupSession').mockResolvedValueOnce({
			id: 'backup-4',
			chunks: [new Blob(['audio'], { type: 'audio/webm' })],
			mimeType: 'audio/webm',
			elapsedSec: 10,
			targetFilePath: null,
			templateId: 'meeting',
			updatedAt: 1700000000000,
		});
		const errSpy = vi.spyOn(debugLogger, 'logError').mockImplementation(() => {});
		const errCtx = makeContext({
			saveDeferredVoiceNote: vi.fn().mockRejectedValue(new Error('disk full')),
		});

		await saveUnfinishedVoiceSessionOnly(errCtx);
		expect(errSpy).toHaveBeenCalledWith('voice', expect.any(Error));
	});

	it('discardUnfinishedVoiceSession()은 백업을 삭제하고 오버레이를 정리한다', async () => {
		patchVoiceState({ hasRecoverableSession: true });
		const clearSpy = vi.spyOn(recoveryStore, 'clearBackupSession').mockResolvedValueOnce(undefined);
		const unmount = vi.fn();

		await discardUnfinishedVoiceSession(unmount);

		expect(clearSpy).toHaveBeenCalledTimes(1);
		expect(getVoiceState().hasRecoverableSession).toBe(false);
		expect(unmount).toHaveBeenCalledTimes(1);
	});

	it('saveUnfinishedVoiceSessionOnly() 완료 시 잔류 draft, reviewResult, sessionMode, studioMemo 및 activeSessionMode를 모두 초기화한다', async () => {
		patchVoiceState({
			status: 'error',
			sessionMode: 'studio-draft',
			studioMemo: '임시 메모',
			stoppedByFreeLimit: true,
			wikiLinkHintDismissed: true,
			hasRecoverableSession: true,
			errorMessage: '429 Rate Limit',
			draft: {
				rawTranscript: '잔류 초안',
				segments: [],
				formattedBody: '## 잔류',
				frontmatter: null,
				templateId: 'clean',
				userMemoSnapshot: '',
				pendingAudioBlob: new Blob(['pending'], { type: 'audio/webm' }),
				pendingAudioFilename: 'draft.webm',
				existingAudioVaultPath: null,
				potentialWikiLinkCount: 0,
			},
			reviewResult: {
				targetFilePath: 'Notes/meeting.md',
				rawTranscript: '잔류 검토',
				segments: [],
				formattedMarkdown: '잔류 검토',
				audioVaultPath: null,
				templateId: 'clean',
				userMemoSnapshot: '',
				createdNewFile: false,
			},
		});
		vi.spyOn(recoveryStore, 'loadBackupSession').mockResolvedValueOnce({
			id: 'backup-clean',
			chunks: [new Blob(['audio'], { type: 'audio/webm' })],
			mimeType: 'audio/webm',
			elapsedSec: 15,
			targetFilePath: 'Notes/meeting.md',
			templateId: 'clean',
			updatedAt: 1700000000000,
		});
		vi.spyOn(recoveryStore, 'clearBackupSession').mockResolvedValueOnce(undefined);
		const resetSessionMode = vi.fn();
		const ctx = makeContext({ resetSessionMode });

		await saveUnfinishedVoiceSessionOnly(ctx);

		expect(resetSessionMode).toHaveBeenCalledTimes(1);
		const st = getVoiceState();
		expect(st.status).toBe('idle');
		expect(st.sessionMode).toBe('quick-insert');
		expect(st.draft).toBeNull();
		expect(st.reviewResult).toBeNull();
		expect(st.studioMemo).toBe('');
		expect(st.hasRecoverableSession).toBe(false);
		expect(st.stoppedByFreeLimit).toBe(false);
		expect(st.wikiLinkHintDismissed).toBe(false);
		expect(st.errorMessage).toBeNull();
	});

	it('draft가 남아 있을 때 recover/saveUnfinishedVoiceSessionOnly는 덮어쓰기 확인을 거치고 studio-draft 모드를 존중한다', async () => {
		const draft = {
			rawTranscript: '기존 초안',
			segments: [],
			formattedBody: '## 기존 초안',
			frontmatter: null,
			templateId: 'clean' as const,
			userMemoSnapshot: '',
			pendingAudioBlob: null,
			pendingAudioFilename: null,
			existingAudioVaultPath: null,
			potentialWikiLinkCount: 0,
		};
		const backup = {
			id: 'backup-guard',
			chunks: [new Blob(['audio'], { type: 'audio/webm' })],
			mimeType: 'audio/webm',
			elapsedSec: 12,
			targetFilePath: 'Notes/meeting.md',
			templateId: 'clean' as const,
			updatedAt: 1700000000000,
		};
		const loadSpy = vi.spyOn(recoveryStore, 'loadBackupSession').mockResolvedValue(backup);
		const clearSpy = vi.spyOn(recoveryStore, 'clearBackupSession').mockResolvedValue(undefined);
		const confirmSpy = vi.fn().mockResolvedValue(false);
		const ctx = makeContext({
			confirmOverwriteUnsavedDraft: confirmSpy,
			hasValidStudioExistingTarget: vi.fn().mockReturnValue(true),
		});

		patchVoiceState({
			status: 'error',
			sessionMode: 'studio-draft',
			studioSaveMode: 'new-note',
			draft,
			hasRecoverableSession: true,
		});

		// 1) 취소 시 recover / save 모두 중단되고 초안·백업 유지
		await recoverUnfinishedVoiceSession(ctx, { sessionMode: 'studio-draft' });
		await saveUnfinishedVoiceSessionOnly(ctx, { sessionMode: 'studio-draft' });
		expect(confirmSpy).toHaveBeenCalledTimes(2);
		expect(ctx.runTranscriptionAndFormattingPipeline).not.toHaveBeenCalled();
		expect(ctx.saveDeferredVoiceNote).not.toHaveBeenCalled();
		expect(clearSpy).not.toHaveBeenCalled();
		expect(getVoiceState().draft).toEqual(draft);

		// 2) existing-note 대상 미유효 시 사전 차단 (confirmOverwriteUnsavedDraft 호출 전)
		confirmSpy.mockClear();
		patchVoiceState({ studioSaveMode: 'existing-note' });
		const invalidTargetCtx = makeContext({
			confirmOverwriteUnsavedDraft: confirmSpy,
			hasValidStudioExistingTarget: vi.fn().mockReturnValue(false),
		});
		await saveUnfinishedVoiceSessionOnly(invalidTargetCtx, { sessionMode: 'studio-draft' });
		expect(confirmSpy).not.toHaveBeenCalled();
		expect(invalidTargetCtx.saveDeferredVoiceNote).not.toHaveBeenCalled();

		// 3) 승인 시 studio-draft로 setTargetContext(null, null) 및 saveDeferredVoiceNote(..., 'studio-draft') 호출
		patchVoiceState({ studioSaveMode: 'new-note', studioNoteTitle: '스튜디오 백업' });
		confirmSpy.mockResolvedValueOnce(true);
		await saveUnfinishedVoiceSessionOnly(ctx, { sessionMode: 'studio-draft' });
		expect(ctx.setTargetContext).toHaveBeenCalledWith(null, null);
		expect(ctx.saveDeferredVoiceNote).toHaveBeenCalledWith(
			expect.any(Blob),
			expect.any(String),
			'clean',
			expect.any(String),
			'studio-draft',
		);
		expect(getVoiceState().studioNoteTitle).toBe('');
		expect(clearSpy).toHaveBeenCalledTimes(1);

		// 4) recover 승인 시 백업 유지 상태로 파이프라인 진입
		patchVoiceState({ status: 'review', draft, hasRecoverableSession: true });
		confirmSpy.mockResolvedValueOnce(true);
		loadSpy.mockResolvedValueOnce(backup);
		await recoverUnfinishedVoiceSession(ctx, { sessionMode: 'studio-draft' });
		expect(getVoiceState().draft).toBeNull();
		expect(ctx.runTranscriptionAndFormattingPipeline).toHaveBeenCalledTimes(1);
		expect(clearSpy).toHaveBeenCalledTimes(1);
	});
});
