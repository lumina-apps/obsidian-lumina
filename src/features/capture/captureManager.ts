/**
 * captureManager.ts
 *
 * Source-to-Note(멀티소스 노트화) 도메인 라이프사이클 매니저.
 * LazyManagerSlot을 통해 지연 로드되며 모달/Studio 탭 열기, 세션 캐시·컨트롤러 정리를 담당합니다.
 */

import type { TFile, WorkspaceLeaf } from 'obsidian';
import type LuminaPlugin from '../../main';
import { getCaptureState, patchCaptureState, resetCaptureStore } from '../../core/store/captureStore';
import { canUseFeature } from '../../core/store/entitlementStore';
import { activateMainView } from '../../core/views/viewHelper';
import { SOURCE_CAPTURE_VIEW_TYPE } from '../../shared/constants/viewTypes';
import type { CaptureOutputMode } from '../../shared/types/capture.types';
import { CaptureController } from './captureController';
import { clearYouTubeExtractorCache } from './extractors/youtubeExtractor';
import { SourceCaptureModal } from './ui/SourceCaptureModal';

/**
 * Source-to-Note 진입점과 모달/Studio 생명주기를 관리하는 매니저.
 */
export class SourceCaptureManager {
	private readonly plugin: LuminaPlugin;
	private controller: CaptureController | null = null;
	private activeModal: SourceCaptureModal | null = null;
	private destroyed = false;

	constructor(plugin: LuminaPlugin) {
		this.plugin = plugin;
	}

	/** 매니저 초기화 */
	public init(): void {
		if (this.destroyed) return;
		if (!this.controller) {
			this.controller = new CaptureController(this.plugin);
		}
	}

	/** 활성 Quick Capture 모달 열림 여부 반환 */
	public hasActiveModal(): boolean {
		return this.activeModal !== null;
	}

	/**
	 * 닫히는 Studio 탭 외에 활성 모달이나 다른 Studio 탭이 없으면 진행 중인 실행을 중단합니다.
	 */
	public cancelActiveRunIfNoOtherViews(closingLeaf?: WorkspaceLeaf): void {
		if (this.hasActiveModal()) return;
		const leaves = this.plugin.app.workspace?.getLeavesOfType?.(SOURCE_CAPTURE_VIEW_TYPE) ?? [];
		const hasOtherStudioLeaf = leaves.some((leaf) => leaf !== closingLeaf);
		if (!hasOtherStudioLeaf) {
			this.controller?.cancelActiveRun();
		}
	}

	/** 공유 컨트롤러 인스턴스 반환 */
	public getController(): CaptureController {
		if (!this.controller) {
			this.controller = new CaptureController(this.plugin);
		}
		return this.controller;
	}

	/**
	 * Quick Capture Modal을 엽니다.
	 * 선택적 초기 URL, 볼트 파일 또는 기본 출력 모드가 주어지면 유휴 세션 상태에 반영합니다.
	 */
	public openCaptureModal(options?: {
		initialUrl?: string;
		vaultFile?: TFile;
		defaultOutputMode?: CaptureOutputMode;
	}): void {
		if (this.destroyed || !canUseFeature('source-capture')) return;

		const ctrl = this.getController();
		// 외부 컨텍스트 메뉴 등에서 새 소스를 열 때, 이미 저장이 끝난 유휴 세션이면 새 캡처로 초기화
		if ((options?.initialUrl || options?.vaultFile) && ctrl.isSessionCompletedIdle()) {
			ctrl.resetSession();
		} else {
			ctrl.syncInitialPreferences();
			ctrl.refreshFreeLockFlags();
		}

		if (options?.defaultOutputMode) {
			const state = getCaptureState();
			const isBusy =
				state.phase === 'extracting' ||
				state.phase === 'linking' ||
				state.phase === 'generating' ||
				state.phase === 'saving';
			if (!isBusy && !state.draft) {
				patchCaptureState({ outputMode: options.defaultOutputMode });
			}
		}

		if (options?.initialUrl) {
			void ctrl.addUrlInput(options.initialUrl);
		}
		if (options?.vaultFile) {
			void ctrl.addVaultFile(options.vaultFile);
		}

		if (this.activeModal) {
			this.activeModal.close();
			this.activeModal = null;
		}

		const modal = new SourceCaptureModal(
			this.plugin,
			ctrl,
			() => {
				if (this.activeModal === modal) {
					this.activeModal = null;
				}
			},
			() => {
				void this.openStudioView();
			},
		);
		this.activeModal = modal;
		modal.open();
	}

	/**
	 * 전용 Source Capture Studio 메인 탭을 엽니다.
	 */
	public async openStudioView(options?: { initialUrl?: string; vaultFile?: TFile }): Promise<void> {
		if (this.destroyed || !canUseFeature('source-capture')) return;

		const ctrl = this.getController();
		// 외부 컨텍스트 메뉴 등에서 새 소스를 열 때, 이미 저장이 끝난 유휴 세션이면 새 캡처로 초기화
		if ((options?.initialUrl || options?.vaultFile) && ctrl.isSessionCompletedIdle()) {
			ctrl.resetSession();
		} else {
			ctrl.syncInitialPreferences();
			ctrl.refreshFreeLockFlags();
		}

		if (options?.initialUrl) {
			await ctrl.addUrlInput(options.initialUrl);
		}
		if (options?.vaultFile) {
			await ctrl.addVaultFile(options.vaultFile);
		}

		await activateMainView(this.plugin.app.workspace, SOURCE_CAPTURE_VIEW_TYPE);
	}

	/**
	 * 플러그인 언로드 또는 권한 해제 시 모달, 진행 중 요청, YouTube 세션 캐시, 스토어를 정리합니다.
	 */
	public destroy(): void {
		this.destroyed = true;
		if (this.activeModal) {
			this.activeModal.close();
			this.activeModal = null;
		}
		if (this.controller) {
			this.controller.destroy();
			this.controller = null;
		}
		clearYouTubeExtractorCache();
		resetCaptureStore();
	}
}
