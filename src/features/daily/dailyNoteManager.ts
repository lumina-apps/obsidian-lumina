/**
 * dailyNoteManager.ts
 *
 * AI 데일리노트 도메인 수명주기 매니저.
 * main.ts에서 LazyManagerSlot으로 지연 로드되며 DailyHubView(메인 탭) 오픈,
 * 허브 탭 내부 브리핑/회고 실행(AbortController 소유) 및 원클릭 브리핑/랩업 커맨드를 오케스트레이션합니다.
 */

import { Notice, type TFile, type WorkspaceLeaf } from 'obsidian';
import type LuminaPlugin from '../../main';
import {
	getDailyState,
	patchDailyState,
	resetDailyRollupToFreeRange,
	setDailyActiveTab,
} from '../../core/store/dailyStore';
import {
	FREE_MAX_DAILY_RANGE_DAYS,
	canUseFeature,
} from '../../core/store/entitlementStore';
import {
	calculateInclusiveDateRangeDays,
	getTodayIsoDate,
} from '../../core/vault/dailyNoteService';
import { activateMainView } from '../../core/views/viewHelper';
import { DAILY_HUB_VIEW_TYPE } from '../../shared/constants/viewTypes';
import { debugLogger } from '../../shared/debugLogger';
import { t } from '../../shared/locales/helpers';
import type { DailyBriefingMode, DailyHubTab } from '../../shared/types/daily.types';
import { isAbortError, normalizeError } from '../../shared/utils/errorUtils';
import { resolveSafeLeafTarget, revealLeafOnMobile } from '../../shared/utils/workspaceNavUtils';
import {
	applyDailyBriefingToNote,
	generateDailyBriefing,
	undoDailyBriefingInsert,
} from './dailyBriefingService';
import { buildRollupNotePath } from './dailyNoteFormatters';
import { resolveDailyNotePreferences } from './dailyPreferences';
import {
	generatePeriodicRollup,
	saveRollupNoteToVault,
	saveSelectedMemoryCandidates,
} from './dailyRollupService';

function createAbortError(): Error {
	const err = new Error('Operation aborted');
	err.name = 'AbortError';
	return err;
}

/**
 * 데일리노트 브리핑/랩업/회고 오케스트레이터 매니저.
 */
export class DailyNoteManager {
	private readonly plugin: LuminaPlugin;
	private briefingAbort: AbortController | null = null;
	private briefingRunSource: 'hub' | 'command' | null = null;
	private rollupAbort: AbortController | null = null;
	private rollupAbortedByProDowngrade = false;
	private isDestroyed = false;

	constructor(plugin: LuminaPlugin) {
		this.plugin = plugin;
	}

	/** 매니저 초기화 (현재는 경량 상태만 유지) */
	init(): void {
		this.isDestroyed = false;
	}

	/** 진행 중 작업 취소 */
	destroy(): void {
		this.isDestroyed = true;
		this.briefingAbort?.abort();
		this.briefingAbort = null;
		this.briefingRunSource = null;
		this.rollupAbort?.abort();
		this.rollupAbort = null;
	}

	/** 브리핑/랩업 실행 락 점유 여부를 반환합니다. */
	private isBriefingBusy(): boolean {
		return this.briefingAbort !== null || getDailyState().isBriefingRunning;
	}

	/**
	 * 허브 탭과 커맨드 팔레트가 공유하는 브리핑/랩업 생성 및 반영 파이프라인.
	 */
	private async executeBriefingPipeline(
		mode: DailyBriefingMode,
		signal: AbortSignal,
		onStreamChunk?: (accumulatedMarkdown: string) => void,
		conflictStrategy?: 'append' | 'replace',
	): Promise<
		| { emptyContext: true }
		| {
				emptyContext: false;
				targetDate: string;
				markdown: string;
				applied: { file: TFile; path: string; insertedBlock: string; replacedBlock?: string };
		  }
	> {
		const todayIso = getTodayIsoDate();
		const result = await generateDailyBriefing(this.plugin, mode, {
			targetDate: todayIso,
			signal,
			...(onStreamChunk ? { onStreamChunk } : {}),
		});
		if (signal.aborted) {
			throw createAbortError();
		}
		if (result.emptyContext) {
			return { emptyContext: true };
		}
		const prefs = resolveDailyNotePreferences(this.plugin.settings);
		const heading = mode === 'morning' ? prefs.briefingHeading : prefs.wrapupHeading;
		const applied = await applyDailyBriefingToNote(this.plugin.app, {
			mode,
			targetDate: todayIso,
			markdown: result.markdown,
			heading,
			...(conflictStrategy ? { conflictStrategy } : {}),
		});
		return {
			emptyContext: false,
			targetDate: todayIso,
			markdown: result.markdown,
			applied,
		};
	}

	/** Daily Note AI 메인 탭 열기 및 내부 탭 전환 */
	async openHub(initialTab: DailyHubTab = 'briefing'): Promise<void> {
		if (this.isDestroyed || !canUseFeature('daily-note')) return;
		setDailyActiveTab(initialTab);
		await activateMainView(this.plugin.app.workspace, DAILY_HUB_VIEW_TYPE);
	}

	/**
	 * 닫히는 Daily Hub 탭 외에 다른 Daily Hub 탭이 열려 있지 않으면
	 * 허브 탭에서 시작한 진행 중 브리핑/회고 작업만 중단하고 사용자에게 Notice로 알립니다.
	 * (커맨드 팔레트로 실행한 백그라운드 브리핑은 유지합니다.)
	 */
	cancelActiveRunIfNoOtherViews(closingLeaf?: WorkspaceLeaf): void {
		const leaves = this.plugin.app.workspace?.getLeavesOfType?.(DAILY_HUB_VIEW_TYPE) ?? [];
		const hasOtherLeaf = leaves.some((leaf) => leaf !== closingLeaf);
		if (hasOtherLeaf) {
			return;
		}
		const didCancelBriefing =
			this.briefingRunSource === 'hub' &&
			this.briefingAbort !== null &&
			!this.briefingAbort.signal.aborted;
		const didCancelRollup =
			this.rollupAbort !== null && !this.rollupAbort.signal.aborted;

		if (didCancelBriefing) {
			this.briefingAbort?.abort();
		}
		if (didCancelRollup) {
			this.rollupAbort?.abort();
		}
		if ((didCancelBriefing || didCancelRollup) && !this.isDestroyed) {
			new Notice(t('dailyNote.common.cancelledOnCloseNotice'), 5000);
		}
	}

	/**
	 * Daily Note AI 탭에서 모닝 브리핑 또는 이브닝 랩업을 실행하고
	 * 결과 미리보기·되돌리기 상태를 스토어에 보관합니다.
	 * 재실행이 취소되거나 실패해도 직전 브리핑 결과 및 되돌리기 상태를 보존합니다.
	 */
	async runBriefingInHub(
		mode: DailyBriefingMode,
		opts?: { conflictStrategy?: 'append' | 'replace' },
	): Promise<void> {
		if (this.isDestroyed || !canUseFeature('daily-note') || this.isBriefingBusy()) {
			return;
		}
		const ac = new AbortController();
		this.briefingAbort = ac;
		this.briefingRunSource = 'hub';
		patchDailyState({
			isBriefingRunning: true,
			activeBriefingMode: mode,
			briefingError: null,
			briefingStreamingMarkdown: '',
		});

		try {
			const outcome = await this.executeBriefingPipeline(
				mode,
				ac.signal,
				(md) => {
					if (this.briefingAbort === ac) {
						patchDailyState({ briefingStreamingMarkdown: md });
					}
				},
				opts?.conflictStrategy,
			);
			if (outcome.emptyContext) {
				patchDailyState({ briefingError: t('dailyNote.briefing.emptyContext') });
				return;
			}
			patchDailyState({
				lastBriefingResult: {
					mode,
					path: outcome.applied.path,
					targetDate: outcome.targetDate,
					markdown: outcome.markdown,
					insertedBlock: outcome.applied.insertedBlock,
					...(outcome.applied.replacedBlock ? { replacedBlock: outcome.applied.replacedBlock } : {}),
					undone: false,
				},
			});
			new Notice(t('dailyNote.briefing.appliedNotice', { path: outcome.applied.path }));
		} catch (err) {
			if (isAbortError(err, ac.signal)) {
				return;
			}
			const norm = normalizeError(err, String(err));
			debugLogger.logError('daily-note', norm);
			patchDailyState({ briefingError: norm.message });
		} finally {
			if (this.briefingAbort === ac) {
				this.briefingAbort = null;
				this.briefingRunSource = null;
				patchDailyState({
					isBriefingRunning: false,
					activeBriefingMode: null,
					briefingStreamingMarkdown: '',
				});
			}
		}
	}

	/** 진행 중인 브리핑/랩업 생성을 취소합니다 (사용자 명시 클릭 시 커맨드 실행도 중단). */
	cancelBriefingInHub(): void {
		this.briefingAbort?.abort();
	}

	/**
	 * 직전에 허브 탭에서 삽입한 브리핑/랩업 블록을 되돌립니다.
	 */
	async undoLastBriefing(): Promise<void> {
		const last = getDailyState().lastBriefingResult;
		if (!last || last.undone) return;
		const ok = await undoDailyBriefingInsert(
			this.plugin.app,
			last.path,
			last.insertedBlock,
			{
				mode: last.mode,
				targetDate: last.targetDate,
				...(last.replacedBlock ? { restoreBlock: last.replacedBlock } : {}),
			},
		);
		if (ok) {
			patchDailyState({
				lastBriefingResult: { ...last, undone: true },
			});
			const noticeKey = last.replacedBlock
				? last.mode === 'evening'
					? 'dailyNote.briefing.restoredWrapupNotice'
					: 'dailyNote.briefing.restoredNotice'
				: last.mode === 'evening'
					? 'dailyNote.briefing.undoneWrapupNotice'
					: 'dailyNote.briefing.undoneNotice';
			new Notice(t(noticeKey));
		} else {
			new Notice(t('dailyNote.briefing.undoFailedNotice'), 5000);
		}
	}

	/**
	 * Daily Note AI 탭의 현재 기간 설정으로 주간·월간 회고를 생성하고
	 * Map-Reduce 진행률과 초안 결과를 스토어에 기록합니다.
	 * 본문 생성 직후 초안을 즉시 커밋해 이후 memory 후보 추출 단계가 취소돼도 초안이 보존되도록 합니다.
	 */
	async runRollupInHub(): Promise<void> {
		const state = getDailyState();
		if (this.isDestroyed || !canUseFeature('daily-note') || state.isRollupRunning) {
			return;
		}
		const ac = new AbortController();
		this.rollupAbort = ac;
		this.rollupAbortedByProDowngrade = false;
		let draftCommitted = false;
		patchDailyState({
			isRollupRunning: true,
			rollupProgress: null,
			rollupError: null,
			rollupStreamingMarkdown: '',
		});

		try {
			const res = await generatePeriodicRollup(this.plugin, {
				startDate: state.startDate,
				endDate: state.endDate,
				period: state.rollupPeriod,
				signal: ac.signal,
				onProgress: (progress) => {
					if (this.rollupAbort === ac) {
						patchDailyState({ rollupProgress: progress });
					}
				},
				onStreamChunk: (md) => {
					if (this.rollupAbort === ac) {
						patchDailyState({ rollupStreamingMarkdown: md });
					}
				},
				onDraftReady: (draft) => {
					if (this.rollupAbort !== ac) return;
					draftCommitted = true;
					patchDailyState({
						rollupMarkdown: draft.markdown,
						rollupDraftPeriod: draft.period,
						rollupDraftStartDate: draft.startDate,
						rollupDraftEndDate: draft.endDate,
						rollupTitle: draft.suggestedTitle,
						rollupUsedMapReduce: draft.usedMapReduce,
						savedRollupPath: null,
						savedRollupSnapshot: null,
						memoryCandidates: [],
						selectedCandidateIds: [],
						rollupStreamingMarkdown: '',
					});
				},
			});
			if (ac.signal.aborted) {
				if (draftCommitted && !this.isDestroyed && !this.rollupAbortedByProDowngrade) {
					new Notice(t('dailyNote.rollup.memorySkippedNotice'), 5000);
				}
				return;
			}
			if (res.notesCount === 0) {
				patchDailyState({ rollupError: t('dailyNote.rollup.noNotesFound') });
				return;
			}
			if (draftCommitted) {
				patchDailyState({
					memoryCandidates: res.memoryCandidates,
					selectedCandidateIds: [],
				});
			} else {
				patchDailyState({
					rollupMarkdown: res.markdown,
					rollupDraftPeriod: res.period,
					rollupDraftStartDate: res.startDate,
					rollupDraftEndDate: res.endDate,
					rollupTitle: res.suggestedTitle,
					rollupUsedMapReduce: res.usedMapReduce,
					savedRollupPath: null,
					savedRollupSnapshot: null,
					memoryCandidates: res.memoryCandidates,
					selectedCandidateIds: [],
				});
			}
		} catch (err) {
			if (isAbortError(err, ac.signal)) {
				if (draftCommitted && !this.isDestroyed && !this.rollupAbortedByProDowngrade) {
					new Notice(t('dailyNote.rollup.memorySkippedNotice'), 5000);
				}
				return;
			}
			const norm = normalizeError(err, String(err));
			debugLogger.logError('daily-note', norm);
			patchDailyState({ rollupError: norm.message });
		} finally {
			if (this.rollupAbort === ac) {
				this.rollupAbort = null;
				this.rollupAbortedByProDowngrade = false;
				patchDailyState({
					isRollupRunning: false,
					rollupProgress: null,
					rollupStreamingMarkdown: '',
				});
			}
		}
	}

	/** 진행 중인 허브 탭 회고 생성을 취소합니다. */
	cancelRollupInHub(): void {
		this.rollupAbort?.abort();
	}

	/**
	 * 세션 중 Pro → Free 다운그레이드 시 Pro 전용 회고 실행을 중단하고
	 * 회고 기간 프리셋을 무료 주간 7일 범위로 초기화합니다.
	 */
	handleProDowngrade(): void {
		const state = getDailyState();
		let rangeDays: number;
		try {
			rangeDays = calculateInclusiveDateRangeDays(state.startDate, state.endDate);
		} catch {
			rangeDays = 0;
		}
		const isProRollupActive =
			state.rollupPeriod !== 'weekly' ||
			rangeDays <= 0 ||
			rangeDays > FREE_MAX_DAILY_RANGE_DAYS;
		if (state.isRollupRunning && isProRollupActive) {
			this.rollupAbortedByProDowngrade = true;
			this.cancelRollupInHub();
		}
		resetDailyRollupToFreeRange();
	}

	/**
	 * 현재 스토어에 담긴 회고 초안을 볼트에 저장(동일 경로 재저장 시 기존 노트 업데이트)하고,
	 * Daily Note AI 탭을 덮어쓰지 않도록 새 탭으로 노트를 엽니다.
	 */
	async saveRollupNote(): Promise<TFile | null> {
		const state = getDailyState();
		if (!state.rollupMarkdown.trim() || state.isSavingRollup || state.isRollupRunning) return null;
		const draftPeriod = state.rollupDraftPeriod ?? state.rollupPeriod;
		const draftStartDate = state.rollupDraftStartDate ?? state.startDate;
		const draftEndDate = state.rollupDraftEndDate ?? state.endDate;
		const fallbackTitle = `Review ${draftStartDate} ~ ${draftEndDate}`;
		const previousDesiredPath =
			state.savedRollupPath && state.savedRollupSnapshot
				? buildRollupNotePath(
						state.savedRollupSnapshot.folder ?? '',
						state.savedRollupSnapshot.title || fallbackTitle,
						{ avoidCollision: false },
					)
				: undefined;
		patchDailyState({ isSavingRollup: true });
		try {
			const saved = await saveRollupNoteToVault(this.plugin.app, this.plugin, {
				period: draftPeriod,
				title: state.rollupTitle || fallbackTitle,
				markdown: state.rollupMarkdown,
				...(state.rollupFolderOverride !== null
					? { folderOverride: state.rollupFolderOverride }
					: {}),
				...(state.savedRollupPath ? { updateExistingPath: state.savedRollupPath } : {}),
				...(previousDesiredPath ? { previousDesiredPath } : {}),
			});
			const lastSlash = saved.path.lastIndexOf('/');
			const savedFolder = lastSlash >= 0 ? saved.path.slice(0, lastSlash) : '';
			patchDailyState({
				savedRollupPath: saved.path,
				savedRollupSnapshot: {
					folder: savedFolder,
					title: state.rollupTitle,
					markdown: state.rollupMarkdown,
				},
			});
			new Notice(
				t(
					saved.updated
						? 'dailyNote.rollup.updatedNotice'
						: 'dailyNote.rollup.savedNotice',
					{ path: saved.path },
				),
			);
			const leaf = this.plugin.app.workspace.getLeaf('tab');
			await leaf?.openFile?.(saved.file);
			await revealLeafOnMobile(this.plugin.app.workspace, leaf);
			return saved.file;
		} catch (err) {
			const norm = normalizeError(err, String(err));
			debugLogger.logError('daily-note', norm);
			patchDailyState({ rollupError: norm.message });
			return null;
		} finally {
			patchDailyState({ isSavingRollup: false });
		}
	}

	/**
	 * 사용자가 선택한 AI Memory 후보를 저장하고 후보 목록을 정리합니다.
	 * (탭 기반 화면이므로 저장 후에도 탭은 닫지 않고 유지합니다.)
	 */
	async saveRollupMemoryCandidates(): Promise<void> {
		const state = getDailyState();
		const selectedSet = new Set(state.selectedCandidateIds);
		const chosen = state.memoryCandidates.filter((c) => selectedSet.has(c.id));
		if (chosen.length === 0 || state.isSavingMemory || state.isRollupRunning) return;
		patchDailyState({ isSavingMemory: true });
		try {
			const res = await saveSelectedMemoryCandidates(this.plugin, chosen);
			new Notice(
				t('dailyNote.rollup.memorySavedNotice', {
					saved: res.saved,
					skipped: res.deduplicated,
				}),
			);
			const latestState = getDailyState();
			patchDailyState({
				memoryCandidates: latestState.memoryCandidates.filter((c) => !selectedSet.has(c.id)),
				selectedCandidateIds: latestState.selectedCandidateIds.filter((id) => !selectedSet.has(id)),
			});
		} catch (err) {
			const norm = normalizeError(err, String(err));
			debugLogger.logError('daily-note', norm);
			patchDailyState({ rollupError: norm.message });
		} finally {
			patchDailyState({ isSavingMemory: false });
		}
	}

	/**
	 * 커맨드 팔레트에서 모닝 브리핑 또는 이브닝 랩업을 원클릭으로 실행합니다.
	 * 완료 Notice 안에 삽입 블록 1회 Undo 버튼을 제공합니다.
	 */
	async runBriefingCommand(mode: DailyBriefingMode): Promise<void> {
		if (this.isDestroyed || !canUseFeature('daily-note')) {
			return;
		}
		if (this.isBriefingBusy()) {
			new Notice(t('dailyNote.briefing.alreadyRunningNotice'), 4000);
			return;
		}
		const ac = new AbortController();
		this.briefingAbort = ac;
		this.briefingRunSource = 'command';
		patchDailyState({
			isBriefingRunning: true,
			activeBriefingMode: mode,
			briefingError: null,
			briefingStreamingMarkdown: '',
		});
		const progressFragment = createFragment();
		progressFragment.createSpan({
			text: t(
				mode === 'evening'
					? 'dailyNote.briefing.generatingWrapup'
					: 'dailyNote.briefing.generating',
			),
		});
		progressFragment.createSpan({ text: ' ' });
		const cancelBtn = progressFragment.createEl('button', {
			text: t('common.cancel'),
			cls: 'lumina-notice-btn',
		});
		const progressNotice = new Notice(progressFragment, 0);
		cancelBtn.addEventListener('click', () => {
			ac.abort();
			progressNotice.hide();
		});

		try {
			const outcome = await this.executeBriefingPipeline(mode, ac.signal);
			progressNotice.hide();

			if (outcome.emptyContext) {
				new Notice(t('dailyNote.briefing.emptyContext'), 5000);
				return;
			}

			const { applied } = outcome;
			// 커맨드 팔레트 실행 결과도 허브 스토어에 반영해 나중에 Hub를 열어도 미리보기·되돌리기를 쓸 수 있게 합니다.
			patchDailyState({
				lastBriefingResult: {
					mode,
					path: applied.path,
					targetDate: outcome.targetDate,
					markdown: outcome.markdown,
					insertedBlock: applied.insertedBlock,
					...(applied.replacedBlock ? { replacedBlock: applied.replacedBlock } : {}),
					undone: false,
				},
			});
			const leafTarget = resolveSafeLeafTarget(this.plugin.app.workspace, false);
			const leaf = this.plugin.app.workspace.getLeaf(leafTarget);
			await leaf?.openFile?.(applied.file);
			await revealLeafOnMobile(this.plugin.app.workspace, leaf);

			const fragment = createFragment();
			fragment.createSpan({
				text: t('dailyNote.briefing.appliedNotice', { path: applied.path }),
			});
			fragment.createSpan({ text: ' ' });
			const undoBtn = fragment.createEl('button', {
				text: t('common.undo'),
				cls: 'lumina-notice-btn',
			});
			const doneNotice = new Notice(fragment, 10000);
			undoBtn.addEventListener('click', () => {
				doneNotice.hide();
				void undoDailyBriefingInsert(
					this.plugin.app,
					applied.path,
					applied.insertedBlock,
					{
						mode,
						targetDate: outcome.targetDate,
						...(applied.replacedBlock ? { restoreBlock: applied.replacedBlock } : {}),
					},
				).then((ok) => {
					if (ok) {
						const latest = getDailyState().lastBriefingResult;
						if (
							latest &&
							latest.path === applied.path &&
							latest.insertedBlock === applied.insertedBlock
						) {
							patchDailyState({
								lastBriefingResult: { ...latest, undone: true },
							});
						}
						const noticeKey = applied.replacedBlock
							? mode === 'evening'
								? 'dailyNote.briefing.restoredWrapupNotice'
								: 'dailyNote.briefing.restoredNotice'
							: mode === 'evening'
								? 'dailyNote.briefing.undoneWrapupNotice'
								: 'dailyNote.briefing.undoneNotice';
						new Notice(t(noticeKey), 4000);
					} else {
						new Notice(t('dailyNote.briefing.undoFailedNotice'), 5000);
					}
				});
			});
		} catch (err) {
			progressNotice.hide();
			if (isAbortError(err, ac.signal)) return;
			const norm = normalizeError(err, String(err));
			debugLogger.logError('daily-note', norm);
			new Notice(norm.message, 6000);
		} finally {
			if (this.briefingAbort === ac) {
				this.briefingAbort = null;
				this.briefingRunSource = null;
				patchDailyState({
					isBriefingRunning: false,
					activeBriefingMode: null,
					briefingStreamingMarkdown: '',
				});
			}
		}
	}
}
