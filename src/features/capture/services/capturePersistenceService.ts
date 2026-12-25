/**
 * capturePersistenceService.ts
 *
 * Source-to-Note 저장·일괄 저장·Undo·MOC 역링크 승인 실행·채팅 컨텍스트 첨부를 담당하는 서비스.
 */

import { MarkdownView, Notice, TFile, type App } from 'obsidian';
import type LuminaPlugin from '../../../main';
import { canUseProFeature } from '../../../core/store/entitlementStore';
import { getCaptureState, patchCaptureState } from '../../../core/store/captureStore';
import { activeSidebarTab, addPendingAttachment } from '../../../core/store/chatStore';
import { activateView } from '../../../core/views/viewHelper';
import { CHAT_VIEW_TYPE } from '../../../shared/constants/viewTypes';
import { debugLogger } from '../../../shared/debugLogger';
import { t } from '../../../shared/locales/helpers';
import type {
	CaptureDraftResult,
	CaptureOutputMode,
	CaptureSavedRecord,
} from '../../../shared/types/capture.types';
import { normalizeError } from '../../../shared/utils/errorUtils';
import { requestProUpgrade } from '../../../shared/utils/proUpgradeModal';
import { resolveSourceCapturePreferences } from '../capturePreferences';
import { applyMocBacklinksWithApproval } from '../linking/backlinkAppender';
import {
	saveCaptureNote,
	undoSavedCapture,
	updateSavedCaptureNote,
} from '../writer/captureNoteWriter';

/** CapturePersistenceService 생성 의존성 */
export interface CapturePersistenceServiceDeps {
	plugin: LuminaPlugin;
	app: App;
	isDestroyed: () => boolean;
}

/**
 * 초안 저장, 배치 일괄 저장, Undo, MOC 역링크 반영, 채팅 연동을 담당하는 서비스.
 */
export class CapturePersistenceService {
	private readonly deps: CapturePersistenceServiceDeps;
	private mocAbortController: AbortController | null = null;

	constructor(deps: CapturePersistenceServiceDeps) {
		this.deps = deps;
	}

	/** 현재 초안을 볼트에 저장(또는 에디터 커서 삽입) */
	public async saveCurrentDraft(outputModeOverride?: CaptureOutputMode): Promise<void> {
		const state = getCaptureState();
		if (!state.draft || state.phase === 'saving') return;

		const outputMode = outputModeOverride ?? state.outputMode;
		const activeView = this.deps.app.workspace.getActiveViewOfType(MarkdownView);
		const rawActiveFile = activeView?.file ?? this.deps.app.workspace.getActiveFile();
		const activeFile =
			rawActiveFile && rawActiveFile.extension?.toLowerCase() === 'md' ? rawActiveFile : null;
		const activeEditor = activeFile ? (activeView?.editor ?? null) : null;
		const prefs = resolveSourceCapturePreferences(this.deps.plugin.settings);
		const sourceType =
			state.draft.sources.length > 1 ? 'multi-source' : state.draft.sources[0]?.type;
		const primaryAuthor = state.draft.sources.length === 1 ? state.draft.sources[0]?.author : undefined;
		const templateId = state.draft.templateId ?? state.templateId;

		const draftToSave = state.draft;
		// 사용자가 UI에서 폴더를 기본값과 다르게 직접 수정하지 않은 경우에만 템플릿의 lumina_folder 오버라이드 적용
		const effectiveFolder =
			draftToSave.templateFolderOverride && state.targetFolder === prefs.defaultFolder
				? draftToSave.templateFolderOverride
				: state.targetFolder;
		const effectiveFilenamePattern =
			draftToSave.templateFilenamePatternOverride || prefs.filenamePattern;

		patchCaptureState({ phase: 'saving' });
		try {
			let record: CaptureSavedRecord | null = null;
			let didUpdateExisting = false;
			if (draftToSave.savedRecord) {
				record = await updateSavedCaptureNote({
					app: this.deps.app,
					previousRecord: draftToSave.savedRecord,
					title: draftToSave.title,
					bodyMarkdown: draftToSave.bodyMarkdown,
					fullMarkdown: draftToSave.fullMarkdown,
					targetFolder: effectiveFolder,
					outputMode,
					filenamePattern: effectiveFilenamePattern,
					sourceType,
					author: primaryAuthor,
					templateId,
				});
				if (record) {
					didUpdateExisting = true;
				}
			}
			if (!record) {
				record = await saveCaptureNote({
					app: this.deps.app,
					title: draftToSave.title,
					bodyMarkdown: draftToSave.bodyMarkdown,
					fullMarkdown: draftToSave.fullMarkdown,
					targetFolder: effectiveFolder,
					outputMode,
					filenamePattern: effectiveFilenamePattern,
					sourceType,
					author: primaryAuthor,
					templateId,
					activeEditor,
					activeFile,
					dailyNoteHeading: prefs.dailyNoteHeading,
				});
			}

			const savedRecord: CaptureSavedRecord = {
				...record,
				savedTitle: draftToSave.title,
				savedFullMarkdown: draftToSave.fullMarkdown,
			};
			const updatedDraft: CaptureDraftResult = {
				...draftToSave,
				savedRecord,
			};
			const latestState = getCaptureState();
			const nextBatchDrafts = latestState.batchDrafts.map((d, idx) =>
				idx === latestState.activeBatchIndex ? updatedDraft : d,
			);

			patchCaptureState({
				phase: 'review',
				draft: updatedDraft,
				batchDrafts: nextBatchDrafts,
				lastSaved: savedRecord,
				mocApplyStatus: null,
			});

			if (didUpdateExisting) {
				new Notice(t('sourceCapture.notices.updated', { path: record.filePath }), 5000);
			} else if (outputMode === 'cursor-insert' && !activeEditor && !activeFile) {
				new Notice(t('sourceCapture.notices.cursorFallbackNewNote', { path: record.filePath }), 5000);
			} else {
				new Notice(t('sourceCapture.notices.saved', { path: record.filePath }), 5000);
			}
		} catch (err) {
			const norm = normalizeError(err, String(err));
			debugLogger.logError('capture', norm);
			patchCaptureState({
				phase: 'review',
				errorMessage: norm.message,
			});
			new Notice(norm.message);
		}
	}

	/** 배치 생성 모드에서 모든 초안을 볼트에 일괄 저장 (Pro 전용) */
	public async saveAllBatchDrafts(): Promise<void> {
		const state = getCaptureState();
		if (state.batchDrafts.length === 0 || state.phase === 'saving') return;

		if (!canUseProFeature('source-capture')) {
			requestProUpgrade(this.deps.app, {
				focusFeature: 'source-capture',
				reasonMessage: t('proUpgrade.contextCaptureMultiSource', { count: state.batchDrafts.length }),
			});
			return;
		}

		const unsavedEntries = state.batchDrafts
			.map((item, idx) => ({ item, idx }))
			.filter(({ item }) => !item.savedRecord);
		if (unsavedEntries.length === 0) {
			new Notice(t('sourceCapture.notices.allBatchAlreadySaved'));
			return;
		}

		const prefs = resolveSourceCapturePreferences(this.deps.plugin.settings);
		const activeDraftSnapshot = state.batchDrafts[state.activeBatchIndex] ?? state.draft;
		const nextBatchDrafts = [...state.batchDrafts];
		patchCaptureState({ phase: 'saving' });
		const savedRecords: CaptureSavedRecord[] = [];
		const buildBatchSavedRecord = (): CaptureSavedRecord | null => {
			if (!savedRecords[0]) return null;
			const allSaved = nextBatchDrafts
				.map((d) => d.savedRecord)
				.filter((r): r is CaptureSavedRecord => Boolean(r));
			const combinedRecords = allSaved.length > savedRecords.length ? allSaved : savedRecords;
			const primaryRecord = combinedRecords[0] ?? savedRecords[0];
			const base: CaptureSavedRecord =
				combinedRecords.length > 1
					? { ...primaryRecord, batchRecords: [...combinedRecords] }
					: { ...primaryRecord };
			const activeSaved = nextBatchDrafts[state.activeBatchIndex]?.savedRecord;
			if (activeSaved && activeDraftSnapshot) {
				base.savedTitle = activeDraftSnapshot.title;
				base.savedFullMarkdown = activeDraftSnapshot.fullMarkdown;
			}
			return base;
		};

		try {
			for (let i = 0; i < unsavedEntries.length; i++) {
				const { item, idx } = unsavedEntries[i];
				const itemFolder =
					item.templateFolderOverride && state.targetFolder === prefs.defaultFolder
						? item.templateFolderOverride
						: state.targetFolder;
				const itemFilenamePattern =
					item.templateFilenamePatternOverride || prefs.filenamePattern;
				const rec = await saveCaptureNote({
					app: this.deps.app,
					title: item.title,
					bodyMarkdown: item.bodyMarkdown,
					fullMarkdown: item.fullMarkdown,
					targetFolder: itemFolder,
					outputMode: i === 0 ? 'new-note' : 'save-only',
					filenamePattern: itemFilenamePattern,
					sourceType: item.sources[0]?.type,
					author: item.sources[0]?.author,
					templateId: item.templateId ?? state.templateId,
				});
				const itemSavedRecord: CaptureSavedRecord = {
					...rec,
					savedTitle: item.title,
					savedFullMarkdown: item.fullMarkdown,
				};
				nextBatchDrafts[idx] = {
					...item,
					savedRecord: itemSavedRecord,
				};
				savedRecords.push(itemSavedRecord);
			}
			patchCaptureState({
				phase: 'review',
				batchDrafts: nextBatchDrafts,
				draft: nextBatchDrafts[state.activeBatchIndex] ?? state.draft,
				lastSaved: buildBatchSavedRecord(),
			});
			new Notice(t('sourceCapture.notices.batchSaved', { count: savedRecords.length }), 5000);
		} catch (err) {
			const norm = normalizeError(err, String(err));
			debugLogger.logError('capture', norm);
			patchCaptureState({
				phase: 'review',
				...(savedRecords.length > 0
					? {
							batchDrafts: nextBatchDrafts,
							draft: nextBatchDrafts[state.activeBatchIndex] ?? state.draft,
							lastSaved: buildBatchSavedRecord(),
						}
					: {}),
				errorMessage: norm.message,
			});
			new Notice(norm.message);
		}
	}

	/** A안: 새 노트 저장 완료 후 사용자가 클릭했을 때만 선택한 MOC 노트들에 승인 기반 역링크를 반영 */
	public async applySelectedMocBacklinks(options?: {
		onApprovalStart?: () => void;
	}): Promise<void> {
		const state = getCaptureState();
		if (!state.lastSaved || state.isApplyingMoc) return;
		if (!canUseProFeature('source-capture')) {
			requestProUpgrade(this.deps.app, {
				focusFeature: 'source-capture',
				reasonMessage: t('proUpgrade.contextCaptureMocBacklink'),
			});
			return;
		}
		if (state.mocTargets.length === 0) return;

		const records =
			state.lastSaved.batchRecords && state.lastSaved.batchRecords.length > 0
				? state.lastSaved.batchRecords
				: [state.lastSaved];
		const savedNames = records
			.map((r) => r.filePath.split('/').pop()?.replace(/\.md$/i, '') ?? '')
			.filter(Boolean);
		if (savedNames.length === 0 && state.draft?.title) {
			savedNames.push(state.draft.title);
		}
		if (savedNames.length === 0) return;

		this.mocAbortController?.abort();
		const mocAc = new AbortController();
		this.mocAbortController = mocAc;
		patchCaptureState({ isApplyingMoc: true });

		try {
			const res = await applyMocBacklinksWithApproval(
				this.deps.app,
				state.mocTargets,
				savedNames,
				mocAc.signal,
				{
					onApprovalStart: () => {
						new Notice(t('sourceCapture.notices.mocApprovalOpened'), 5000);
						options?.onApprovalStart?.();
					},
				},
			);
			if (mocAc.signal.aborted || this.deps.isDestroyed()) return;
			const summary = t('sourceCapture.notices.mocBacklinkResult', {
				applied: res.applied.length,
				skipped: res.skipped.length,
				rejected: res.rejected.length,
			});
			patchCaptureState({ mocApplyStatus: summary });
			new Notice(summary, 5000);
		} catch (err) {
			if (mocAc.signal.aborted || this.deps.isDestroyed()) return;
			const norm = normalizeError(err, String(err));
			debugLogger.logError('capture', norm);
			new Notice(norm.message);
		} finally {
			if (this.mocAbortController === mocAc) {
				this.mocAbortController = null;
			}
			patchCaptureState({ isApplyingMoc: false });
		}
	}

	/** 저장된 캡처 노트(배치 저장 시 전체 노트)를 채팅 컨텍스트에 첨부하고 채팅 패널을 엽니다. */
	public async askSavedNoteInChat(): Promise<void> {
		const record = getCaptureState().lastSaved;
		if (!record) return;

		const records =
			record.batchRecords && record.batchRecords.length > 0 ? record.batchRecords : [record];
		const files: TFile[] = [];
		const seenPaths = new Set<string>();
		for (const item of records) {
			if (seenPaths.has(item.filePath)) continue;
			const file = this.deps.app.vault.getAbstractFileByPath(item.filePath);
			if (file instanceof TFile) {
				seenPaths.add(item.filePath);
				files.push(file);
			}
		}
		if (files.length === 0) return;

		activeSidebarTab.set('chat');
		for (const file of files) {
			addPendingAttachment({
				type: 'file',
				path: file.path,
				name: file.name,
			});
		}
		await activateView(this.deps.app.workspace, CHAT_VIEW_TYPE);
	}

	/** 직전 저장을 단일 파일 기준으로 되돌립니다 (새 노트 휴지통 이동 또는 커서 삽입 제거). */
	public async undoLastSave(): Promise<void> {
		const record = getCaptureState().lastSaved;
		if (!record) return;

		try {
			const undone = await undoSavedCapture(this.deps.app, record);
			if (undone) {
				const latest = getCaptureState();
				const undonePaths = new Set(
					(record.batchRecords && record.batchRecords.length > 0
						? record.batchRecords
						: [record]
					).map((r) => r.filePath),
				);
				const nextBatchDrafts = latest.batchDrafts.map((d) =>
					d.savedRecord && undonePaths.has(d.savedRecord.filePath)
						? { ...d, savedRecord: undefined }
						: d,
				);
				const nextDraft =
					latest.draft?.savedRecord && undonePaths.has(latest.draft.savedRecord.filePath)
						? { ...latest.draft, savedRecord: undefined }
						: latest.draft;
				patchCaptureState({
					lastSaved: null,
					batchDrafts: nextBatchDrafts,
					draft: nextDraft,
				});
				const count = record.batchRecords?.length ?? 1;
				const label = count > 1 ? `${record.filePath} (+${count - 1})` : record.filePath;
				new Notice(t('sourceCapture.notices.undone', { path: label }));
			}
		} catch (err) {
			const norm = normalizeError(err, String(err));
			debugLogger.logError('capture', norm);
			new Notice(norm.message);
		}
	}

	/** 진행 중인 MOC 역링크 승인 작업 취소 */
	public abortAll(): void {
		this.mocAbortController?.abort();
		this.mocAbortController = null;
	}
}
