/**
 * dailyNoteManager.ts
 *
 * AI 데일리노트 도메인 수명주기 매니저.
 * main.ts에서 LazyManagerSlot으로 지연 로드되며 DailyHubModal 오픈 및 원클릭 브리핑/랩업 커맨드를 오케스트레이션합니다.
 */

import { Notice } from 'obsidian';
import type LuminaPlugin from '../../main';
import { canUseFeature } from '../../core/store/entitlementStore';
import { getTodayIsoDate } from '../../core/vault/dailyNoteService';
import { debugLogger } from '../../shared/debugLogger';
import { t } from '../../shared/locales/helpers';
import type { DailyBriefingMode } from '../../shared/types/daily.types';
import { normalizeError } from '../../shared/utils/errorUtils';
import {
	applyDailyBriefingToNote,
	generateDailyBriefing,
	undoDailyBriefingInsert,
} from './dailyBriefingService';
import { resolveDailyNotePreferences } from './dailyPreferences';
import { DailyHubModal } from './ui/DailyHubModal';

/**
 * 데일리노트 브리핑/랩업/회고 오케스트레이터 매니저.
 */
export class DailyNoteManager {
	private readonly plugin: LuminaPlugin;
	private activeModal: DailyHubModal | null = null;
	private activeAbort: AbortController | null = null;
	private isRunningCommand = false;
	private isDestroyed = false;

	constructor(plugin: LuminaPlugin) {
		this.plugin = plugin;
	}

	/** 매니저 초기화 (현재는 경량 상태만 유지) */
	init(): void {
		this.isDestroyed = false;
	}

	/** 진행 중 작업 취소 및 열린 모달 정리 */
	destroy(): void {
		this.isDestroyed = true;
		this.activeAbort?.abort();
		this.activeAbort = null;
		this.activeModal?.close();
		this.activeModal = null;
	}

	/** Daily Note 통합 허브 모달 열기 */
	openHub(initialTab: 'briefing' | 'rollup' = 'briefing'): void {
		if (this.isDestroyed || !canUseFeature('daily-note')) return;
		this.activeModal?.close();
		const modal = new DailyHubModal(this.plugin.app, this.plugin, initialTab);
		this.activeModal = modal;
		modal.open();
	}

	/**
	 * 커맨드 팔레트에서 모닝 브리핑 또는 이브닝 랩업을 원클릭으로 실행합니다.
	 * 완료 Notice 안에 삽입 블록 1회 Undo 버튼을 제공합니다.
	 */
	async runBriefingCommand(mode: DailyBriefingMode): Promise<void> {
		if (this.isDestroyed || !canUseFeature('daily-note') || this.isRunningCommand) {
			return;
		}
		this.isRunningCommand = true;
		this.activeAbort = new AbortController();
		const progressNotice = new Notice(t('dailyNote.briefing.generating'), 0);

		try {
			const today = getTodayIsoDate();
			const result = await generateDailyBriefing(this.plugin, mode, {
				targetDate: today,
				signal: this.activeAbort.signal,
			});
			progressNotice.hide();

			if (result.emptyContext) {
				new Notice(t('dailyNote.briefing.emptyContext'), 5000);
				return;
			}

			const prefs = resolveDailyNotePreferences(this.plugin.settings);
			const heading = mode === 'morning' ? prefs.briefingHeading : prefs.wrapupHeading;
			const applied = await applyDailyBriefingToNote(this.plugin.app, {
				mode,
				targetDate: today,
				markdown: result.markdown,
				heading,
			});

			const leaf = this.plugin.app.workspace.getLeaf(false);
			await leaf?.openFile?.(applied.file);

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
						new Notice(t('dailyNote.briefing.undoneNotice'), 4000);
					}
				});
			});
		} catch (err) {
			progressNotice.hide();
			if ((err as { name?: string })?.name === 'AbortError') return;
			const norm = normalizeError(err, String(err));
			debugLogger.logError('daily-note', norm);
			new Notice(norm.message, 6000);
		} finally {
			this.isRunningCommand = false;
			this.activeAbort = null;
		}
	}
}
