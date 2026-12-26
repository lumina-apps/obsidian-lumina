/**
 * dailyNoteManager.ts
 *
 * AI 데일리노트 도메인 수명주기 매니저.
 * main.ts에서 LazyManagerSlot으로 지연 로드되며 DailyHubView(메인 탭) 오픈,
 * 허브 탭 내부 브리핑/회고 실행(AbortController 소유) 및 원클릭 브리핑/랩업 커맨드를 오케스트레이션합니다.
 */

import { Notice, type TFile, type WorkspaceLeaf } from 'obsidian';
import type LuminaPlugin from '../../main';
import { getDailyState, patchDailyState, setDailyActiveTab } from '../../core/store/dailyStore';
import { canUseFeature } from '../../core/store/entitlementStore';
import { getTodayIsoDate } from '../../core/vault/dailyNoteService';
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
import { resolveDailyNotePreferences } from './dailyPreferences';
import {
	generatePeriodicRollup,
	saveRollupNoteToVault,
	saveSelectedMemoryCandidates,
} from './dailyRollupService';

/**
 * 데일리노트 브리핑/랩업/회고 오케스트레이터 매니저.
 */
export class DailyNoteManager {
	private readonly plugin: LuminaPlugin;
	private briefingAbort: AbortController | null = null;
	private briefingRunSource: 'hub' | 'command' | null = null;
	private rollupAbort: AbortController | null = null;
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
	): Promise<
		| { emptyContext: true }
		| {
				emptyContext: false;
				markdown: string;
				applied: { file: TFile; path: string; insertedBlock: string };
		  }
	> {
		const todayIso = getTodayIsoDate();
		const result = await generateDailyBriefing(this.plugin, mode, {
			targetDate: todayIso,
			signal,
			...(onStreamChunk ? { onStreamChunk } : {}),
		});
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
		});
		return {
			emptyContext: false,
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
	 * 허브 탭에서 시작한 진행 중 브리핑/회고 작업만 중단합니다.
	 * (커맨드 팔레트로 실행한 백그라운드 브리핑은 유지합니다.)
	 */
	cancelActiveRunIfNoOtherViews(closingLeaf?: WorkspaceLeaf): void {
		const leaves = this.plugin.app.workspace?.getLeavesOfType?.(DAILY_HUB_VIEW_TYPE) ?? [];
		const hasOtherLeaf = leaves.some((leaf) => leaf !== closingLeaf);
		if (!hasOtherLeaf) {
			if (this.briefingRunSource === 'hub') {
				this.briefingAbort?.abort();
				this.briefingAbort = null;
				this.briefingRunSource = null;
			}
			this.rollupAbort?.abort();
			this.rollupAbort = null;
		}
	}

	/**
	 * Daily Note AI 탭에서 모닝 브리핑 또는 이브닝 랩업을 실행하고
	 * 결과 미리보기·되돌리기 상태를 스토어에 보관합니다.
	 */
	async runBriefingInHub(mode: DailyBriefingMode): Promise<void> {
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
			lastBriefingResult: null,
		});

		try {
			const outcome = await this.executeBriefingPipeline(mode, ac.signal, (md) => {
				if (this.briefingAbort === ac) {
					patchDailyState({ briefingStreamingMarkdown: md });
				}
			});
			if (outcome.emptyContext) {
				patchDailyState({ briefingError: t('dailyNote.briefing.emptyContext') });
				return;
			}
			patchDailyState({
				lastBriefingResult: {
					mode,
					path: outcome.applied.path,
					markdown: outcome.markdown,
					insertedBlock: outcome.applied.insertedBlock,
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
			}
			patchDailyState({
				isBriefingRunning: false,
				activeBriefingMode: null,
				briefingStreamingMarkdown: '',
			});
		}
	}

	/** 진행 중인 허브 탭 브리핑/랩업 생성을 취소합니다. */
	cancelBriefingInHub(): void {
		if (this.briefingRunSource === 'hub') {
			this.briefingAbort?.abort();
		}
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
		);
		if (ok) {
			patchDailyState({
				lastBriefingResult: { ...last, undone: true },
			});
			new Notice(
				t(
					last.mode === 'evening'
						? 'dailyNote.briefing.undoneWrapupNotice'
						: 'dailyNote.briefing.undoneNotice',
				),
			);
		}
	}

	/**
	 * Daily Note AI 탭의 현재 기간 설정으로 주간·월간 회고를 생성하고
	 * Map-Reduce 진행률과 초안 결과를 스토어에 기록합니다.
	 */
	async runRollupInHub(): Promise<void> {
		const state = getDailyState();
		if (this.isDestroyed || !canUseFeature('daily-note') || state.isRollupRunning) {
			return;
		}
		const ac = new AbortController();
		this.rollupAbort = ac;
		patchDailyState({
			isRollupRunning: true,
			rollupProgress: null,
			rollupError: null,
			rollupStreamingMarkdown: '',
			savedRollupPath: null,
			savedRollupSnapshot: null,
			memoryCandidates: [],
			selectedCandidateIds: [],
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
			});
			if (res.notesCount === 0) {
				patchDailyState({ rollupError: t('dailyNote.rollup.noNotesFound') });
				return;
			}
			patchDailyState({
				rollupMarkdown: res.markdown,
				rollupTitle: res.suggestedTitle,
				rollupUsedMapReduce: res.usedMapReduce,
				memoryCandidates: res.memoryCandidates,
				selectedCandidateIds: [],
			});
		} catch (err) {
			if (isAbortError(err, ac.signal)) {
				return;
			}
			const norm = normalizeError(err, String(err));
			debugLogger.logError('daily-note', norm);
			patchDailyState({ rollupError: norm.message });
		} finally {
			if (this.rollupAbort === ac) {
				this.rollupAbort = null;
			}
			patchDailyState({
				isRollupRunning: false,
				rollupProgress: null,
				rollupStreamingMarkdown: '',
			});
		}
	}

	/** 진행 중인 허브 탭 회고 생성을 취소합니다. */
	cancelRollupInHub(): void {
		this.rollupAbort?.abort();
	}

	/**
	 * 현재 스토어에 담긴 회고 초안을 볼트에 저장하고,
	 * Daily Note AI 탭을 덮어쓰지 않도록 새 탭으로 노트를 엽니다.
	 */
	async saveRollupNote(): Promise<TFile | null> {
		const state = getDailyState();
		if (!state.rollupMarkdown.trim()) return null;
		try {
			const saved = await saveRollupNoteToVault(this.plugin.app, this.plugin, {
				period: state.rollupPeriod,
				title: state.rollupTitle || `Review ${state.startDate} ~ ${state.endDate}`,
				markdown: state.rollupMarkdown,
				...(state.rollupFolderOverride !== null
					? { folderOverride: state.rollupFolderOverride }
					: {}),
			});
			patchDailyState({
				savedRollupPath: saved.path,
				savedRollupSnapshot: {
					title: state.rollupTitle,
					markdown: state.rollupMarkdown,
				},
			});
			new Notice(t('dailyNote.rollup.savedNotice', { path: saved.path }));
			const leaf = this.plugin.app.workspace.getLeaf('tab');
			await leaf?.openFile?.(saved.file);
			await revealLeafOnMobile(this.plugin.app.workspace, leaf);
			return saved.file;
		} catch (err) {
			const norm = normalizeError(err, String(err));
			debugLogger.logError('daily-note', norm);
			patchDailyState({ rollupError: norm.message });
			return null;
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
		if (chosen.length === 0 || state.isSavingMemory) return;
		patchDailyState({ isSavingMemory: true });
		try {
			const res = await saveSelectedMemoryCandidates(this.plugin, chosen);
			new Notice(
				t('dailyNote.rollup.memorySavedNotice', {
					saved: res.saved,
					skipped: res.deduplicated,
				}),
			);
			patchDailyState({
				memoryCandidates: [],
				selectedCandidateIds: [],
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
		if (this.isDestroyed || !canUseFeature('daily-note') || this.isBriefingBusy()) {
			return;
		}
		const ac = new AbortController();
		this.briefingAbort = ac;
		this.briefingRunSource = 'command';
		const progressNotice = new Notice(
			t(
				mode === 'evening'
					? 'dailyNote.briefing.generatingWrapup'
					: 'dailyNote.briefing.generating',
			),
			0,
		);

		try {
			const outcome = await this.executeBriefingPipeline(mode, ac.signal);
			progressNotice.hide();

			if (outcome.emptyContext) {
				new Notice(t('dailyNote.briefing.emptyContext'), 5000);
				return;
			}

			const { applied } = outcome;
			const leafTarget = resolveSafeLeafTarget(this.plugin.app.workspace, false);
			const leaf = this.plugin.app.workspace.getLeaf(leafTarget);
			await leaf?.openFile?.(applied.file);
			await revealLeafOnMobile(this.plugin.app.workspace, leaf);

			const fragment = document.createDocumentFragment();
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
				).then((ok) => {
					if (ok) {
						new Notice(
							t(
								mode === 'evening'
									? 'dailyNote.briefing.undoneWrapupNotice'
									: 'dailyNote.briefing.undoneNotice',
							),
							4000,
						);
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
			}
		}
	}
}
