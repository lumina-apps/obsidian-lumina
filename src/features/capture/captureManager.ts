/**
 * captureManager.ts
 *
 * Source-to-Note(멀티소스 노트화) 도메인 라이프사이클 매니저.
 * LazyManagerSlot을 통해 지연 로드되며 전용 Studio 탭 열기, 세션 캐시·컨트롤러 정리를 담당합니다.
 */

import { Notice, type TFile, type WorkspaceLeaf } from 'obsidian';
import type LuminaPlugin from '../../main';
import { resetCaptureStore } from '../../core/store/captureStore';
import { canUseFeature } from '../../core/store/entitlementStore';
import { activateMainView } from '../../core/views/viewHelper';
import { SOURCE_CAPTURE_VIEW_TYPE } from '../../shared/constants/viewTypes';
import { t } from '../../shared/locales/helpers';
import { CaptureController } from './captureController';
import { clearYouTubeExtractorCache } from './extractors/youtubeExtractor';

/**
 * Source-to-Note 진입점과 Studio 탭 생명주기를 관리하는 매니저.
 */
export class SourceCaptureManager {
	private readonly plugin: LuminaPlugin;
	private controller: CaptureController | null = null;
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

	/**
	 * 닫히는 Studio 탭 외에 다른 Studio 탭이 없으면 진행 중인 실행을 중단합니다.
	 */
	public cancelActiveRunIfNoOtherViews(closingLeaf?: WorkspaceLeaf): void {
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
	 * 전용 Source Capture Studio 메인 탭을 엽니다.
	 * 선택적 초기 URL 또는 볼트 파일이 주어지면 유휴 세션 상태에 반영합니다.
	 */
	public async openStudioView(options?: { initialUrl?: string; vaultFile?: TFile }): Promise<void> {
		if (this.destroyed || !canUseFeature('source-capture')) return;

		const ctrl = this.getController();
		// 생성·저장 진행 중에는 외부 진입 소스로 대기열이나 페이로드 캐시를 변조하지 않고 현재 Studio 탭만 활성화합니다.
		if ((options?.initialUrl || options?.vaultFile) && ctrl.isBusy()) {
			new Notice(t('sourceCapture.notices.busyExternalEntry'));
			await activateMainView(this.plugin.app.workspace, SOURCE_CAPTURE_VIEW_TYPE);
			return;
		}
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
	 * 플러그인 언로드 또는 권한 해제 시 진행 중 요청, YouTube 세션 캐시, 스토어를 정리합니다.
	 */
	public destroy(): void {
		this.destroyed = true;
		if (this.controller) {
			this.controller.destroy();
			this.controller = null;
		}
		clearYouTubeExtractorCache();
		resetCaptureStore();
	}
}
