/**
 * Obsidian ItemView를 상속해 Svelte ChatPanel을 사이드바 탭으로 마운트한다.
 */

import { ItemView, WorkspaceLeaf } from 'obsidian';
import { mount, unmount } from 'svelte';
import type LuminaPlugin from '../../main';
import { debugLogger } from '../../shared/debugLogger';
import { normalizeError } from '../../shared/utils/errorUtils';

import { CHAT_VIEW_TYPE } from '../../shared/constants/viewTypes';
export { CHAT_VIEW_TYPE };

export class ChatView extends ItemView {
	private plugin: LuminaPlugin;
	private component: Record<string, unknown> | null = null;
	private mountSeq = 0;

	constructor(leaf: WorkspaceLeaf, plugin: LuminaPlugin) {
		super(leaf);
		this.plugin = plugin;
	}

	getViewType(): string {
		return CHAT_VIEW_TYPE;
	}

	getDisplayText(): string {
		return 'Lumina';
	}

	getIcon(): string {
		return 'message-circle';
	}

	/** 기존 마운트된 Svelte 컴포넌트를 안전하게 언마운트합니다. */
	private unmountCurrentComponent(defer: boolean): void {
		const comp = this.component;
		if (!comp) return;
		this.component = null;
		const runUnmount = (): void => {
			try {
				void Promise.resolve(unmount(comp)).catch((e: unknown) => {
					debugLogger.logError('chat_view', normalizeError(e, `ChatView unmount error: ${e}`));
				});
			} catch (e) {
				debugLogger.logError('chat_view', normalizeError(e, `ChatView unmount error: ${e}`));
			}
		};
		if (defer) {
			window.setTimeout(runUnmount, 0);
		} else {
			runUnmount();
		}
	}

	async onOpen(): Promise<void> {
		const seq = ++this.mountSeq;
		// 재오픈 시 이전 Svelte 인스턴스가 리스너를 남기지 않도록 먼저 언마운트
		this.unmountCurrentComponent(false);
		this.contentEl.empty();
		this.contentEl.addClass('lumina-chat-view');

		// Svelte 컴포넌트를 비동기로 지연 로딩하여 플러그인 초기 로딩 속도 최적화
		try {
			const { default: Sidebar } = await import('./ui/Sidebar.svelte');
			// 비동기 로드 중 onClose 또는 재호출이 발생했으면 마운트를 중단
			if (seq !== this.mountSeq) return;

			this.component = mount(Sidebar, {
				target: this.contentEl,
				props: { plugin: this.plugin },
			});
			debugLogger.logSystem('chat_view', 'ChatView component mounted');
		} catch (e) {
			debugLogger.logError('chat_view', normalizeError(e, `ChatView mount failed: ${e}`));
			throw e;
		}
	}

	async onClose(): Promise<void> {
		this.mountSeq++;
		debugLogger.logSystem('chat_view', 'ChatView closed');
		// Svelte 컴포넌트 정리
		// 플러그인 비활성화 시 옵시디언 설정창이 닫히는 현상을 완화하기 위해
		// DOM 제거 처리를 비동기로 지연
		this.unmountCurrentComponent(true);
	}
}
