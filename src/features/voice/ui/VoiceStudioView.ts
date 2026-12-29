/**
 * VoiceStudioView.ts
 *
 * Obsidian 메인 워크스페이스 탭에서 AI Voice-to-Note 전용 스튜디오 UI를 호스팅하는 ItemView.
 * 탭을 닫아도 진행 중인 녹음·변환은 취소하지 않고 플로팅 필(VoiceRecorderPill)로 자동 전환됩니다.
 */

import { ItemView, WorkspaceLeaf } from 'obsidian';
import { mount, unmount } from 'svelte';
import type LuminaPlugin from '../../../main';
import { canUseFeature } from '../../../core/store/entitlementStore';
import { VOICE_STUDIO_VIEW_TYPE } from '../../../shared/constants/viewTypes';
import { debugLogger } from '../../../shared/debugLogger';
import { t } from '../../../shared/locales/helpers';
import { normalizeError } from '../../../shared/utils/errorUtils';

export { VOICE_STUDIO_VIEW_TYPE };

/** Lumina Voice-to-Note Studio 중앙 탭 ItemView */
export class VoiceStudioView extends ItemView {
	private readonly plugin: LuminaPlugin;
	private component: Record<string, unknown> | null = null;
	private isClosed = false;
	private openSeq = 0;

	constructor(leaf: WorkspaceLeaf, plugin: LuminaPlugin) {
		super(leaf);
		this.plugin = plugin;
	}

	getViewType(): string {
		return VOICE_STUDIO_VIEW_TYPE;
	}

	getDisplayText(): string {
		return t('voiceNote.studioTitle');
	}

	getIcon(): string {
		return 'lumina-voice-note';
	}

	async onOpen(): Promise<void> {
		this.isClosed = false;
		const seq = ++this.openSeq;

		if (!canUseFeature('voice-note')) {
			this.leaf?.detach?.();
			return;
		}

		this.contentEl.empty();
		this.contentEl.addClass('lumina-voice-studio-view');

		try {
			const manager = await this.plugin.ensureVoiceNoteManager();
			// 비동기 매니저 초기화 대기 중 탭이 닫히거나 재오픈된 경우 고아 마운트 방지
			if (this.isClosed || seq !== this.openSeq) {
				return;
			}
			if (!canUseFeature('voice-note') || !manager) {
				this.leaf?.detach?.();
				return;
			}

			const { default: VoiceStudioPanel } = await import('./VoiceStudioPanel.svelte');
			if (this.isClosed || seq !== this.openSeq) {
				return;
			}
			if (!canUseFeature('voice-note')) {
				this.leaf?.detach?.();
				return;
			}

			if (this.component) {
				await unmount(this.component);
				this.component = null;
				if (this.isClosed || seq !== this.openSeq) {
					return;
				}
			}

			// 워크스페이스 복원으로 onOpen만 직접 호출된 경우에도 기본 템플릿·저장 방식 설정 반영
			manager.syncInitialStudioPreferences?.();

			this.component = mount(VoiceStudioPanel, {
				target: this.contentEl,
				props: {
					plugin: this.plugin,
					manager,
				},
			});
			manager.syncStudioVisibility();
		} catch (err) {
			debugLogger.logError(
				'voice',
				normalizeError(err, `VoiceStudioView open failed: ${err}`),
			);
		}
	}

	async onClose(): Promise<void> {
		this.isClosed = true;
		this.openSeq += 1;

		if (this.component) {
			await unmount(this.component);
			this.component = null;
		}
		this.contentEl.empty();
		// 스튜디오 탭을 닫을 때는 녹음을 취소하지 않고 플로팅 필 가시성만 갱신합니다.
		this.plugin.voiceNoteManager?.syncStudioVisibility();
	}
}
