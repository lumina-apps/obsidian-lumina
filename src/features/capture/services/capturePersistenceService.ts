/**
 * capturePersistenceService.ts
 *
 * Source-to-Note 저장·일괄 저장·Undo·MOC 역링크 승인 실행·채팅 컨텍스트 첨부를 담당하는 서비스.
 */

import { Notice, TFile, type App } from 'obsidian';
import type LuminaPlugin from '../../../main';
import { canUseProFeature } from '../../../core/store/entitlementStore';
import { getCaptureState, patchCaptureState, type CaptureRuntimeState } from '../../../core/store/captureStore';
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
import {
	formatBatchSavedSummary,
	resolveEffectiveCaptureFolder,
} from '../captureDirtyState';
import { applyMocBacklinksWithApproval } from '../../../core/vault/backlinkAppender';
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
 * 배치 모드에서 현재 탭 최초 저장 후 자동 이동할 다음 미저장 초안 인덱스를 찾습니다.
 * 현재 인덱스 뒤쪽을 먼저 탐색하고, 없으면 앞쪽에서 순환 탐색합니다.
 */
function findNextUnsavedBatchIndex(
	batchDrafts: readonly CaptureDraftResult[],
	currentIndex: number,
): number {
	if (batchDrafts.length <= 1) return -1;
	for (let i = currentIndex + 1; i < batchDrafts.length; i++) {
		if (!batchDrafts[i]?.savedRecord) return i;
	}
	for (let i = 0; i < currentIndex; i++) {
		if (!batchDrafts[i]?.savedRecord) return i;
	}
	return -1;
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

	/** 현재 초안을 볼트에 저장(새 노트 생성 또는 데일리노트 추가) */
	public async saveCurrentDraft(outputModeOverride?: CaptureOutputMode): Promise<void> {
		const state = getCaptureState();
		if (!state.draft || state.phase === 'saving') return;

		const outputMode = outputModeOverride ?? state.outputMode;
		const prefs = resolveSourceCapturePreferences(this.deps.plugin.settings);
		const sourceType =
			state.draft.sources.length > 1 ? 'multi-source' : state.draft.sources[0]?.type;
		const primaryAuthor = state.draft.sources.length === 1 ? state.draft.sources[0]?.author : undefined;
		const templateId = state.draft.templateId ?? state.templateId;

		const draftToSave = state.draft;
		// 사용자가 UI에서 폴더를 기본값과 다르게 직접 수정하지 않은 경우에만 템플릿의 lumina_folder 오버라이드 적용
		const effectiveFolder = resolveEffectiveCaptureFolder(
			draftToSave,
			state.targetFolder,
			prefs.defaultFolder,
		);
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
					dailyNoteHeading: prefs.dailyNoteHeading,
				});
			}

			const savedRecord: CaptureSavedRecord = {
				...record,
				savedTitle: draftToSave.title,
				savedBodyMarkdown: draftToSave.bodyMarkdown,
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
			const nextUnsavedIndex =
				!didUpdateExisting && !draftToSave.savedRecord
					? findNextUnsavedBatchIndex(nextBatchDrafts, latestState.activeBatchIndex)
					: -1;
			const nextActiveIndex =
				nextUnsavedIndex >= 0 ? nextUnsavedIndex : latestState.activeBatchIndex;
			const nextActiveDraft =
				nextUnsavedIndex >= 0 ? (nextBatchDrafts[nextUnsavedIndex] ?? updatedDraft) : updatedDraft;

			patchCaptureState({
				phase: 'review',
				draft: nextActiveDraft,
				batchDrafts: nextBatchDrafts,
				activeBatchIndex: nextActiveIndex,
				lastSaved: savedRecord,
				mocApplyStatus: null,
			});

			if (didUpdateExisting) {
				new Notice(t('sourceCapture.notices.updated', { path: record.filePath }), 5000);
			} else if (!record.createdNewFile && record.outputMode === 'daily-note') {
				new Notice(t('sourceCapture.notices.appendedDailyNote', { path: record.filePath }), 5000);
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
			// 활성 탭의 실제 저장 스냅샷만 유지해 미저장 편집본이 저장 완료로 덮어쓰이는 문제를 방지합니다.
			const activeSaved = nextBatchDrafts[state.activeBatchIndex]?.savedRecord;
			if (activeSaved) {
				base.savedTitle = activeSaved.savedTitle;
				base.savedBodyMarkdown = activeSaved.savedBodyMarkdown;
				base.savedFullMarkdown = activeSaved.savedFullMarkdown;
			}
			return base;
		};

		try {
			for (let i = 0; i < unsavedEntries.length; i++) {
				const { item, idx } = unsavedEntries[i];
				const itemFolder = resolveEffectiveCaptureFolder(
					item,
					state.targetFolder,
					prefs.defaultFolder,
				);
				const itemFilenamePattern =
					item.templateFilenamePatternOverride || prefs.filenamePattern;
				const itemOutputMode: CaptureOutputMode =
					state.outputMode === 'daily-note' ? 'daily-note' : 'save-only';
				const rec = await saveCaptureNote({
					app: this.deps.app,
					title: item.title,
					bodyMarkdown: item.bodyMarkdown,
					fullMarkdown: item.fullMarkdown,
					targetFolder: itemFolder,
					outputMode: itemOutputMode,
					filenamePattern: itemFilenamePattern,
					sourceType: item.sources[0]?.type,
					author: item.sources[0]?.author,
					templateId: item.templateId ?? state.templateId,
					dailyNoteHeading: prefs.dailyNoteHeading,
				});
				const itemSavedRecord: CaptureSavedRecord = {
					...rec,
					savedTitle: item.title,
					savedBodyMarkdown: item.bodyMarkdown,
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
			new Notice(formatBatchSavedSummary(savedRecords, t), 5000);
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
	public async applySelectedMocBacklinks(
		scope: 'last-saved' | 'all-batch' = 'last-saved',
	): Promise<void> {
		const state = getCaptureState();
		const records = this.resolveTargetSavedRecords(state, scope);
		if (records.length === 0 || state.isApplyingMoc) return;
		if (!canUseProFeature('source-capture')) {
			requestProUpgrade(this.deps.app, {
				focusFeature: 'source-capture',
				reasonMessage: t('proUpgrade.contextCaptureMocBacklink'),
			});
			return;
		}
		if (state.mocTargets.length === 0) return;

		// 데일리노트 배치 저장 등 동일 파일 경로를 공유하는 경우 중복 역링크 전달을 방지합니다.
		const savedNames = Array.from(
			new Set(
				records
					.map((r) => r.filePath.split('/').pop()?.replace(/\.md$/i, '') ?? '')
					.filter(Boolean),
			),
		);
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

	/** 저장된 캡처 노트(배치 저장 시 또는 all-batch 범위 시 전체 노트)를 채팅 컨텍스트에 첨부하고 채팅 패널을 엽니다. */
	public async askSavedNoteInChat(
		scope: 'last-saved' | 'all-batch' = 'last-saved',
	): Promise<void> {
		const records = this.resolveTargetSavedRecords(getCaptureState(), scope);
		if (records.length === 0) return;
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

	/** 직전 저장을 단일 파일 기준으로 되돌립니다 (새 노트 휴지통 이동 또는 데일리노트 삽입 제거). */
	public async undoLastSave(): Promise<void> {
		const record = getCaptureState().lastSaved;
		if (!record) return;

		try {
			const undone = await undoSavedCapture(this.deps.app, record);
			if (undone) {
				const latest = getCaptureState();
				const undoneRecords =
					record.batchRecords && record.batchRecords.length > 0
						? record.batchRecords
						: [record];
				// 데일리노트처럼 같은 filePath를 공유하는 다른 탭의 savedRecord가 함께 지워지지 않도록 insertedBlock까지 대조합니다.
				const matchesUndoneRecord = (saved: CaptureSavedRecord): boolean =>
					undoneRecords.some((u) => {
						if (u.filePath !== saved.filePath) return false;
						if (!u.createdNewFile || !saved.createdNewFile) {
							return u.insertedBlock !== undefined && saved.insertedBlock !== undefined
								? u.insertedBlock === saved.insertedBlock
								: u === saved;
						}
						return true;
					});
				const nextBatchDrafts = latest.batchDrafts.map((d) =>
					d.savedRecord && matchesUndoneRecord(d.savedRecord)
						? { ...d, savedRecord: undefined }
						: d,
				);
				const nextDraft =
					latest.draft?.savedRecord && matchesUndoneRecord(latest.draft.savedRecord)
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

	/** 지정된 범위(`last-saved` 또는 `all-batch`)에 해당하는 저장 기록 목록을 반환합니다. */
	private resolveTargetSavedRecords(
		state: CaptureRuntimeState,
		scope: 'last-saved' | 'all-batch',
	): CaptureSavedRecord[] {
		if (scope === 'all-batch' && state.batchDrafts.length > 1) {
			return state.batchDrafts
				.map((d) => d.savedRecord)
				.filter((r): r is CaptureSavedRecord => Boolean(r));
		}
		if (!state.lastSaved) return [];
		return state.lastSaved.batchRecords && state.lastSaved.batchRecords.length > 0
			? state.lastSaved.batchRecords
			: [state.lastSaved];
	}

	/** 진행 중인 MOC 역링크 승인 작업 취소 */
	public abortAll(): void {
		this.mocAbortController?.abort();
		this.mocAbortController = null;
	}
}
