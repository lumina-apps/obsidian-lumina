/**
 * RibbonManager — 플러그인 좌측 리본 아이콘 라이프사이클 매니저
 *
 * 채팅, 그래프, Batch Studio, Voice-to-Note 리본 아이콘의 생성·라벨 갱신·제거와
 * 비정상 종료로 남은 고아 리본 항목 정리를 담당합니다.
 */

import type LuminaPlugin from '../../main';
import { debugLogger } from '../../shared/debugLogger';
import { t } from '../../shared/locales/helpers';
import {
	BATCH_STUDIO_VIEW_TYPE,
	CHAT_VIEW_TYPE,
	GRAPH_VIEW_TYPE,
} from '../../shared/constants/viewTypes';
import { canUseFeature } from '../store/entitlementStore';
import { activateMainView, activateView } from './viewHelper';

/** Obsidian 내부 leftRibbon 워크스페이스 구조 타입 */
interface ObsidianLeftRibbon {
	items?: Array<{ id: string; buttonEl?: HTMLElement }>;
	removeRibbonAction?: (id: string) => void;
	onChange?: (save: boolean) => void;
}

interface WorkspaceWithLeftRibbon {
	leftRibbon?: ObsidianLeftRibbon;
}

/** DOM 요소를 부모에서 안전하게 분리합니다 (jsdom 테스트 환경 폴백 포함). */
function detachElement(el: HTMLElement): void {
	if (typeof el.detach === 'function') {
		el.detach();
	} else {
		el.remove();
	}
}

/**
 * Lumina 플러그인의 리본 버튼 생성/갱신/정리를 전담하는 매니저
 */
export class RibbonManager {
	private plugin: LuminaPlugin;

	/** E2E 테스트 및 상태 점검에서 직접 참조하는 리본 버튼 엘리먼트 */
	public ribbonEl: HTMLElement | null = null;
	public graphRibbonEl: HTMLElement | null = null;
	public batchRibbonEl: HTMLElement | null = null;
	public voiceRibbonEl: HTMLElement | null = null;
	public captureRibbonEl: HTMLElement | null = null;
	public deepResearchRibbonEl: HTMLElement | null = null;
	public dailyNoteRibbonEl: HTMLElement | null = null;

	constructor(plugin: LuminaPlugin) {
		this.plugin = plugin;
	}

	/**
	 * 이전 세션이나 비정상 언로드로 남은 고아 리본 항목을 정리합니다.
	 */
	cleanupLegacyRibbonItems(): void {
		try {
			const ribbon = (this.plugin.app.workspace as unknown as WorkspaceWithLeftRibbon).leftRibbon;
			if (ribbon && Array.isArray(ribbon.items)) {
				let changed = false;
				const prefix = `${this.plugin.manifest.id}:`;
				for (let i = ribbon.items.length - 1; i >= 0; i--) {
					const item = ribbon.items[i];
					if (item && item.id.startsWith(prefix)) {
						if (item.buttonEl) {
							detachElement(item.buttonEl);
						}
						if (typeof ribbon.removeRibbonAction === 'function' && item.id) {
							ribbon.removeRibbonAction(item.id);
						}
						const remainingIdx = ribbon.items.indexOf(item);
						if (remainingIdx !== -1) {
							ribbon.items.splice(remainingIdx, 1);
						}
						changed = true;
					}
				}
				if (changed) {
					ribbon.onChange?.(false);
				}
			}
			if (typeof document !== 'undefined') {
				document
					.querySelectorAll<HTMLElement>(".side-dock-ribbon-action[aria-label*='Lumina']")
					.forEach((el) => detachElement(el));
			}
		} catch {
			// leftRibbon이 아직 준비되지 않은 초기 로딩 상태는 무시
		}
	}

	/**
	 * 설정 및 권한 상태에 따라 4개 리본 아이콘을 동기화합니다.
	 */
	updateRibbonIcons(): void {
		// 1. Chat 리본 아이콘
		this.ribbonEl = this.syncRibbonButton(
			this.ribbonEl,
			this.plugin.settings.misc.showRibbonIcon,
			'message-circle',
			t('uiMessages.ribbonTitle'),
			() => {
				void activateView(this.plugin.app.workspace, CHAT_VIEW_TYPE);
			},
		);

		// 2. Graph 리본 아이콘
		this.graphRibbonEl = this.syncRibbonButton(
			this.graphRibbonEl,
			this.plugin.settings.misc.showGraphRibbonIcon,
			'network',
			t('graph.title'),
			() => {
				void activateMainView(this.plugin.app.workspace, GRAPH_VIEW_TYPE);
			},
		);

		// 3. Batch Studio 리본 아이콘 (접근 권한 활성 + 사용자 토글 ON 시 노출)
		const showBatchRibbon =
			canUseFeature('batch-studio') && (this.plugin.settings?.misc?.showBatchRibbonIcon ?? false);
		this.batchRibbonEl = this.syncRibbonButton(
			this.batchRibbonEl,
			showBatchRibbon,
			'lumina-batch-studio',
			t('batchStudio.title'),
			() => {
				if (!canUseFeature('batch-studio')) return;
				void activateMainView(this.plugin.app.workspace, BATCH_STUDIO_VIEW_TYPE);
			},
		);

		// 4. Voice-to-Note 리본 아이콘 (권한 활성 + 사용자 토글 ON 시 노출, 기본 OFF — 전용 스튜디오 탭 열기)
		const showVoiceRibbon =
			canUseFeature('voice-note') && (this.plugin.settings?.voiceNote?.showRibbonIcon ?? false);
		this.voiceRibbonEl = this.syncRibbonButton(
			this.voiceRibbonEl,
			showVoiceRibbon,
			'lumina-voice-note',
			t('voiceNote.studioTitle'),
			() => {
				if (!canUseFeature('voice-note')) return;
				void this.plugin.ensureVoiceNoteManager().then((manager) => {
					void manager?.openStudioView();
				});
			},
		);

		// 5. Source-to-Note 리본 아이콘 (권한 활성 + 사용자 토글 ON 시 노출, 기본 OFF — 메인 탭 열기)
		const showCaptureRibbon =
			canUseFeature('source-capture') && (this.plugin.settings?.sourceCapture?.showRibbonIcon ?? false);
		this.captureRibbonEl = this.syncRibbonButton(
			this.captureRibbonEl,
			showCaptureRibbon,
			'lumina-source-capture',
			t('sourceCapture.studioTitle'),
			() => {
				if (!canUseFeature('source-capture')) return;
				void this.plugin.ensureSourceCaptureManager().then((manager) => {
					void manager?.openStudioView();
				});
			},
		);

		this.syncDeepResearchRibbon();
		this.syncDailyNoteRibbon();
	}

	/** Deep Research 리본 아이콘 표시 상태를 동기화합니다. */
	public syncDeepResearchRibbon(): void {
		const showResearchRibbon =
			canUseFeature('deep-research') && (this.plugin.settings?.deepResearch?.showRibbonIcon ?? false);
		this.deepResearchRibbonEl = this.syncRibbonButton(
			this.deepResearchRibbonEl,
			showResearchRibbon,
			'lumina-deep-research',
			t('deepResearch.studioTitle'),
			() => {
				if (!canUseFeature('deep-research')) return;
				void this.plugin.ensureDeepResearchManager().then((manager) => {
					void manager?.openStudio();
				});
			},
		);
	}

	/** Daily Note AI 리본 아이콘 표시 상태를 동기화합니다. */
	public syncDailyNoteRibbon(): void {
		const showDailyRibbon =
			canUseFeature('daily-note') && (this.plugin.settings?.dailyNote?.showRibbonIcon ?? false);
		this.dailyNoteRibbonEl = this.syncRibbonButton(
			this.dailyNoteRibbonEl,
			showDailyRibbon,
			'lumina-daily-note',
			t('dailyNote.hub.title'),
			() => {
				if (!canUseFeature('daily-note')) return;
				void this.plugin.ensureDailyNoteManager().then((manager) => {
					void manager?.openHub('briefing');
				});
			},
		);
	}

	/**
	 * 플러그인 언로드 시 모든 리본 버튼을 제거하고 참조를 초기화합니다.
	 */
	destroy(): void {
		if (this.ribbonEl) {
			this.removeRibbonButton(this.ribbonEl);
			this.ribbonEl = null;
		}
		if (this.graphRibbonEl) {
			this.removeRibbonButton(this.graphRibbonEl);
			this.graphRibbonEl = null;
		}
		if (this.batchRibbonEl) {
			this.removeRibbonButton(this.batchRibbonEl);
			this.batchRibbonEl = null;
		}
		if (this.voiceRibbonEl) {
			this.removeRibbonButton(this.voiceRibbonEl);
			this.voiceRibbonEl = null;
		}
		if (this.captureRibbonEl) {
			this.removeRibbonButton(this.captureRibbonEl);
			this.captureRibbonEl = null;
		}
		if (this.deepResearchRibbonEl) {
			this.removeRibbonButton(this.deepResearchRibbonEl);
			this.deepResearchRibbonEl = null;
		}
		if (this.dailyNoteRibbonEl) {
			this.removeRibbonButton(this.dailyNoteRibbonEl);
			this.dailyNoteRibbonEl = null;
		}
	}

	/** 단일 리본 버튼의 표시 여부와 aria-label을 동기화합니다. */
	private syncRibbonButton(
		currentEl: HTMLElement | null,
		enabled: boolean,
		icon: string,
		label: string,
		onClick: () => void,
	): HTMLElement | null {
		if (enabled) {
			if (!currentEl) {
				return this.plugin.addRibbonIcon(icon, label, onClick);
			}
			currentEl.setAttribute('aria-label', label);
			return currentEl;
		}

		if (currentEl) {
			this.removeRibbonButton(currentEl);
		}
		return null;
	}

	/** Obsidian leftRibbon 레지스트리와 DOM에서 리본 버튼을 안전하게 제거합니다. */
	private removeRibbonButton(buttonEl: HTMLElement | null): void {
		if (!buttonEl) return;
		try {
			const ribbon = (this.plugin.app.workspace as unknown as WorkspaceWithLeftRibbon).leftRibbon;
			if (ribbon && Array.isArray(ribbon.items)) {
				const idx = ribbon.items.findIndex((item) => item.buttonEl === buttonEl);
				if (idx !== -1) {
					const item = ribbon.items[idx];
					if (typeof ribbon.removeRibbonAction === 'function' && item.id) {
						ribbon.removeRibbonAction(item.id);
					}
					const remainingIdx = ribbon.items.indexOf(item);
					if (remainingIdx !== -1) {
						ribbon.items.splice(remainingIdx, 1);
					}
					ribbon.onChange?.(false);
				}
			}
		} catch (e) {
			debugLogger.logDebug('main', `Failed to remove ribbon action cleanly: ${e}`);
		}
		detachElement(buttonEl);
	}
}
