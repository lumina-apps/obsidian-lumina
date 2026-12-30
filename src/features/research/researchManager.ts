/**
 * researchManager.ts
 *
 * 딥리서치(Deep Research) 도메인 라이프사이클 매니저.
 * LazyManagerSlot으로 지연 로드되며 Studio 탭 열기, 초기 주제 프리필, 컨트롤러 정리를 담당합니다.
 */

import type { WorkspaceLeaf } from 'obsidian';
import type LuminaPlugin from '../../main';
import { canUseFeature } from '../../core/store/entitlementStore';
import {
	getResearchState,
	patchResearchState,
	resetResearchStore,
	sanitizeResearchStoreForFree,
} from '../../core/store/researchStore';
import { activateMainView } from '../../core/views/viewHelper';
import { DEEP_RESEARCH_VIEW_TYPE } from '../../shared/constants/viewTypes';
import { ResearchController } from './researchController';

/** 딥리서치 Studio 생명주기 매니저 */
export class DeepResearchManager {
	private readonly plugin: LuminaPlugin;
	private controller: ResearchController | null = null;
	private destroyed = false;

	constructor(plugin: LuminaPlugin) {
		this.plugin = plugin;
	}

	/** 매니저 초기화 */
	public init(): void {
		if (this.destroyed) return;
		if (!this.controller) {
			this.controller = new ResearchController(this.plugin);
		}
	}

	/** 공유 컨트롤러 인스턴스 반환 */
	public getController(): ResearchController {
		if (!this.controller) {
			this.controller = new ResearchController(this.plugin);
		}
		return this.controller;
	}

	/**
	 * Deep Research Studio 중앙 탭을 엽니다.
	 * 초기 주제가 주어졌고 현재 유휴 상태라면 입력창에 프리필합니다.
	 */
	public async openStudio(initialTopic?: string): Promise<void> {
		if (this.destroyed || !canUseFeature('deep-research')) return;
		const ctrl = this.getController();
		if (initialTopic && initialTopic.trim()) {
			const state = getResearchState();
			if (state.phase === 'idle' && !state.plan && !state.draft) {
				patchResearchState({ topic: initialTopic.trim() });
			}
		}
		await activateMainView(this.plugin.app.workspace, DEEP_RESEARCH_VIEW_TYPE);
		void ctrl.refreshRecentSessions();
	}

	/**
	 * 닫히는 Studio 탭 외에 다른 열린 탭이 없으면 진행 중인 실행을 중단합니다.
	 */
	public cancelActiveRunIfNoOtherViews(closingLeaf?: WorkspaceLeaf): void {
		const leaves = this.plugin.app.workspace?.getLeavesOfType?.(DEEP_RESEARCH_VIEW_TYPE) ?? [];
		const hasOtherLeaf = leaves.some((leaf) => leaf !== closingLeaf);
		if (!hasOtherLeaf) {
			this.controller?.cancelActiveRun({ persistCheckpoint: true });
		}
	}

	/**
	 * 세션 중 Pro → Free 다운그레이드 시 Pro 전용 실행을 중단하고 잠긴 옵션을 무료 기본값으로 보정합니다.
	 */
	public handleProDowngrade(): void {
		if (this.controller) {
			this.controller.handleProDowngrade();
			return;
		}
		sanitizeResearchStoreForFree();
	}

	/** 매니저 정리 */
	public destroy(): void {
		this.destroyed = true;
		this.controller?.destroy();
		this.controller = null;
		resetResearchStore();
	}
}
