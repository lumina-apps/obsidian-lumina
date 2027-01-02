/**
 * voiceOverlayController.ts
 *
 * Voice-to-Note 플로팅 오버레이 UI, 마크다운 뷰 헤더 액션 버튼,
 * 타임스탬프 싱크 재생 클릭 핸들러 및 파일 선택기 DOM 수명주기 컨트롤러.
 */

import { MarkdownView, Platform, type App, type EventRef, type WorkspaceLeaf } from 'obsidian';
import { mount, unmount } from 'svelte';
import { canUseFeature } from '../../core/store/entitlementStore';
import { getVoiceState, patchVoiceState, voiceStore } from '../../core/store/voiceStore';
import { VOICE_STUDIO_VIEW_TYPE } from '../../shared/constants/viewTypes';
import { t } from '../../shared/locales/helpers';
import {
	extractMarkdownFileFromLeaf,
	resolveActiveMarkdownFile,
} from '../../shared/utils/workspaceNavUtils';
import {
	KEYBOARD_OPEN_THRESHOLD_PX,
	getVisibleViewportMetrics,
	subscribeMobileViewportEvents,
} from '../../shared/utils/mobileViewportUtils';
import VoicePostActionBar from './ui/VoicePostActionBar.svelte';
import VoiceRecorderPill from './ui/VoiceRecorderPill.svelte';
import type { VoiceNoteManager } from './voiceManager';

/** 단일 워크스페이스 리프가 실제로 화면에 표시 중인지 판별합니다 (분할 창/숨김 탭 구분). */
function isLeafVisible(leaf: WorkspaceLeaf | null | undefined): boolean {
	if (!leaf) return false;
	const leafEl =
		(leaf as unknown as { view?: { containerEl?: HTMLElement }; containerEl?: HTMLElement }).view
			?.containerEl ??
		(leaf as unknown as { containerEl?: HTMLElement }).containerEl;
	if (!leafEl) return true;
	if (leafEl.hidden || leafEl.style?.display === 'none') {
		return false;
	}
	if (typeof process !== 'undefined' && Boolean(process.env?.VITEST)) {
		return true;
	}
	return leafEl.isConnected && leafEl.offsetParent !== null;
}

/**
 * VoiceNoteManager의 DOM·오버레이·이벤트 리스너 생명주기를 전담하는 내부 컨트롤러
 */
export class VoiceOverlayController {
	private app: App;
	private manager: VoiceNoteManager;
	private isDestroyed: () => boolean;

	private overlayContainerEl: HTMLElement | null = null;
	private pillHostEl: HTMLElement | null = null;
	private reviewHostEl: HTMLElement | null = null;
	private mountedPill: Record<string, unknown> | null = null;
	private mountedReview: Record<string, unknown> | null = null;

	private boundTimestampClickHandler: ((ev: MouseEvent) => void) | null = null;
	private decoratedViews = new WeakSet<object>();
	private injectedActionBtns = new Set<HTMLElement>();
	private layoutChangeRef: EventRef | null = null;
	private activeLeafChangeRef: EventRef | null = null;
	private fileOpenRef: EventRef | null = null;
	private unsubVoiceStore: (() => void) | null = null;
	private unsubscribeMobileViewport: (() => void) | null = null;
	private lastReviewTargetPath: string | null = null;
	private activeFileInput: HTMLInputElement | null = null;
	private activeFileCleanup: (() => void) | null = null;

	constructor(app: App, manager: VoiceNoteManager, isDestroyed: () => boolean) {
		this.app = app;
		this.manager = manager;
		this.isDestroyed = isDestroyed;
	}

	/**
	 * 타임스탬프 싱크 리스너, 마크다운 뷰 헤더 마이크 버튼, 스토어 구독을 초기화합니다.
	 */
	init(): void {
		if (!this.boundTimestampClickHandler && typeof document !== 'undefined') {
			this.boundTimestampClickHandler = (ev: MouseEvent) => {
				this.handleDocumentClickForTimestamp(ev);
			};
			document.addEventListener('click', this.boundTimestampClickHandler, true);
		}

		this.syncMarkdownViewActions();
		const initialMd = resolveActiveMarkdownFile(this.app.workspace, this.app.vault);
		if (initialMd && !this.manager.isCustomTemplateFilePath(initialMd.path)) {
			patchVoiceState({ lastActiveMarkdownPath: initialMd.path });
		}
		this.syncStudioVisibility();
		this.syncReviewTargetVisibility();

		if (!this.layoutChangeRef && typeof this.app.workspace.on === 'function') {
			this.layoutChangeRef = this.app.workspace.on('layout-change', () => {
				this.syncMarkdownViewActions();
				this.syncStudioVisibility();
				this.syncReviewTargetVisibility();
			});
		}

		if (!this.activeLeafChangeRef && typeof this.app.workspace.on === 'function') {
			this.activeLeafChangeRef = this.app.workspace.on('active-leaf-change', (leaf) => {
				this.trackLastActiveMarkdownLeaf(leaf);
				this.syncStudioVisibility();
				this.syncReviewTargetVisibility();
			});
		}

		if (!this.fileOpenRef && typeof this.app.workspace.on === 'function') {
			this.fileOpenRef = this.app.workspace.on('file-open', () => {
				this.syncReviewTargetVisibility();
			});
		}

		if (!this.unsubVoiceStore) {
			this.unsubVoiceStore = voiceStore.subscribe((s) => {
				const isActive = s.status === 'recording' || s.status === 'paused';
				for (const btn of this.injectedActionBtns) {
					if (!btn.isConnected) continue;
					btn.classList.toggle('is-active', isActive);
				}
				const nextReviewTargetPath = s.reviewResult?.targetFilePath ?? null;
				if (nextReviewTargetPath !== this.lastReviewTargetPath) {
					this.lastReviewTargetPath = nextReviewTargetPath;
					this.syncReviewTargetVisibility();
				}
			});
		}
	}

	/**
	 * 열린 모든 마크다운 노트의 우측 상단 헤더 액션 바에 마이크 버튼을 중복 없이 주입합니다.
	 */
	syncMarkdownViewActions(): void {
		if (this.isDestroyed() || !canUseFeature('voice-note')) return;
		// 닫힌 마크다운 뷰에서 분리된 버튼 참조를 정리하여 메모리 누수 방지
		for (const btn of this.injectedActionBtns) {
			if (!btn.isConnected) {
				this.injectedActionBtns.delete(btn);
			}
		}
		const leaves = this.app.workspace.getLeavesOfType?.('markdown') ?? [];
		const s = getVoiceState();
		const isActive = s.status === 'recording' || s.status === 'paused';

		for (const leaf of leaves) {
			const view = leaf?.view as unknown as {
				addAction?: (icon: string, title: string, callback: (evt: MouseEvent) => void) => HTMLElement;
			} | null;
			if (!view || typeof view.addAction !== 'function' || this.decoratedViews.has(view)) {
				continue;
			}
			this.decoratedViews.add(view);
			const btn = view.addAction('lumina-voice-note', t('voiceNote.cmdToggleRecord'), () => {
				const targetView = view instanceof MarkdownView ? view : undefined;
				void this.manager.toggleRecording(targetView ? { targetView } : undefined);
			});
			if (btn) {
				btn.classList.add('lumina-voice-view-action');
				btn.classList.toggle('is-active', isActive);
				this.injectedActionBtns.add(btn);
			}
		}
	}

	/** 현재 열려 있는 임시 파일 선택기 DOM 및 리스너를 정리합니다. */
	private cleanupActiveFileInput(): void {
		if (this.activeFileCleanup) {
			this.activeFileCleanup();
			return;
		}
		if (this.activeFileInput) {
			this.activeFileInput.remove();
			this.activeFileInput = null;
		}
	}

	/**
	 * 시스템 파일 선택기를 열어 사용자가 오디오 파일을 선택하면 콜백을 호출합니다.
	 * iOS iCloud Drive 다운로드 지연(>3s) 중 조기 제거되지 않도록 고정 focus 타이머를 두지 않고,
	 * `change`·`cancel`·다음 피커 열기·`destroy()` 시점에만 안전하게 DOM을 정리합니다.
	 */
	openAudioFilePicker(onFileSelected: (file: File) => void): void {
		if (!canUseFeature('voice-note') || this.isDestroyed() || typeof document === 'undefined') {
			return;
		}

		this.cleanupActiveFileInput();

		const input = document.body.createEl('input', {
			cls: 'lumina-voice-file-input',
			attr: {
				type: 'file',
				accept: 'audio/*,.m4a,.mp3,.wav,.webm,.ogg',
			},
		});

		let cleaned = false;
		let fallbackTimerId: number | null = null;
		const cleanupPicker = () => {
			if (cleaned) return;
			cleaned = true;
			if (fallbackTimerId !== null && typeof window !== 'undefined') {
				window.clearTimeout(fallbackTimerId);
				fallbackTimerId = null;
			}
			if (typeof window !== 'undefined') {
				window.removeEventListener('focus', handleWindowFocus);
			}
			input.removeEventListener('cancel', cleanupPicker);
			input.removeEventListener('change', handleChange);
			input.remove();
			if (this.activeFileInput === input) {
				this.activeFileInput = null;
			}
			if (this.activeFileCleanup === cleanupPicker) {
				this.activeFileCleanup = null;
			}
		};

		const handleWindowFocus = () => {
			if (typeof window === 'undefined' || Platform.isMobile) return;
			// 데스크톱(OneDrive/Flatpak 스테이징 지연 대비) 기존 3초 정리 동작 유지; 모바일(iOS iCloud 지연)은 타이머 생략
			const delayMs = 3000;
			fallbackTimerId = window.setTimeout(() => {
				fallbackTimerId = null;
				if (input.isConnected && (!input.files || input.files.length === 0)) {
					cleanupPicker();
				}
			}, delayMs);
		};

		const handleChange = () => {
			const file = input.files?.[0];
			cleanupPicker();
			if (!file) return;
			onFileSelected(file);
		};

		this.activeFileInput = input;
		this.activeFileCleanup = cleanupPicker;

		input.addEventListener('cancel', cleanupPicker);
		if (typeof window !== 'undefined' && !Platform.isMobile) {
			window.addEventListener('focus', handleWindowFocus, { once: true });
		}
		input.addEventListener('change', handleChange);

		input.click();
	}

	/**
	 * 플로팅 녹음 필 및 후처리 검토 바 오버레이가 마운트되지 않은 경우 마운트합니다.
	 */
	ensureOverlayMounted(): void {
		if (typeof document === 'undefined' || this.isDestroyed()) return;
		if (!this.overlayContainerEl) {
			const root = document.body.createDiv({ cls: 'lumina-voice-overlay-root' });
			this.overlayContainerEl = root;

			this.pillHostEl = root.createDiv();
			this.reviewHostEl = root.createDiv();

			this.mountedPill = mount(VoiceRecorderPill, {
				target: this.pillHostEl,
				props: { manager: this.manager },
			});
			this.mountedReview = mount(VoicePostActionBar, {
				target: this.reviewHostEl,
				props: { manager: this.manager },
			});

			if (Platform.isMobile && !this.unsubscribeMobileViewport) {
				this.syncMobileKeyboardOffset();
				this.unsubscribeMobileViewport = subscribeMobileViewportEvents(
					() => {
						this.syncMobileKeyboardOffset();
					},
					{ observeRootStyle: true },
				);
			}
		}
	}

	/** 모바일 가상 키보드 높이를 측정해 오버레이 루트의 위치 CSS 변수와 클래스를 갱신합니다. */
	private syncMobileKeyboardOffset(): void {
		if (!this.overlayContainerEl || !Platform.isMobile) return;
		const { keyboardHeight } = getVisibleViewportMetrics();
		const isKeyboardOpen = keyboardHeight >= KEYBOARD_OPEN_THRESHOLD_PX;
		this.overlayContainerEl.classList.toggle('is-keyboard-open', isKeyboardOpen);
		this.overlayContainerEl.style.setProperty(
			'--lumina-voice-keyboard-offset',
			`${isKeyboardOpen ? keyboardHeight : 0}px`,
		);
	}

	/**
	 * 유휴 상태이고 복구 세션·대기 배너가 모두 없을 때만 오버레이를 언마운트합니다.
	 */
	unmountOverlayIfIdle(): void {
		const s = getVoiceState();
		const hasVisiblePendingBanner =
			!Platform.isMobile && s.pendingItems.length > 0 && !s.pendingBannerDismissed;
		if (s.status === 'idle' && !s.hasRecoverableSession && !hasVisiblePendingBanner) {
			this.unmountOverlay();
		}
	}

	/**
	 * 마운트된 오버레이 컴포넌트와 DOM 컨테이너를 즉시 정리합니다.
	 */
	unmountOverlay(): void {
		this.unsubscribeMobileViewport?.();
		this.unsubscribeMobileViewport = null;
		if (this.mountedPill) {
			try {
				void unmount(this.mountedPill);
			} catch {
				// unmount 예외 무시
			}
			this.mountedPill = null;
		}
		if (this.mountedReview) {
			try {
				void unmount(this.mountedReview);
			} catch {
				// unmount 예외 무시
			}
			this.mountedReview = null;
		}
		if (this.overlayContainerEl) {
			this.overlayContainerEl.remove();
			this.overlayContainerEl = null;
		}
		this.pillHostEl = null;
		this.reviewHostEl = null;
	}

	/**
	 * 열린 Voice Studio 탭의 실제 화면 표시 여부를 계산해 스토어에 반영합니다.
	 * 스튜디오가 화면에서 숨겨졌을 때 진행 중 세션/복구/대기 상태가 있으면 플로팅 오버레이를 보장합니다.
	 */
	syncStudioVisibility(): void {
		if (this.isDestroyed()) return;
		const leaves = this.app.workspace.getLeavesOfType?.(VOICE_STUDIO_VIEW_TYPE) ?? [];
		const visible = leaves.some((leaf) => isLeafVisible(leaf));
		const state = getVoiceState();
		if (state.isStudioVisible !== visible) {
			patchVoiceState({ isStudioVisible: visible });
		}
		if (!visible && canUseFeature('voice-note')) {
			const hasVisiblePendingBanner =
				!Platform.isMobile && state.pendingItems.length > 0 && !state.pendingBannerDismissed;
			if (state.status !== 'idle' || state.hasRecoverableSession || hasVisiblePendingBanner) {
				this.ensureOverlayMounted();
			}
		}
	}

	/**
	 * 검토 대상 마크다운 노트가 현재 워크스페이스 화면에 표시 중인지 계산해 스토어에 반영합니다.
	 */
	syncReviewTargetVisibility(): void {
		if (this.isDestroyed()) return;
		const state = getVoiceState();
		const targetPath = state.reviewResult?.targetFilePath ?? null;
		let visible = true;
		if (targetPath) {
			const leaves = this.app.workspace.getLeavesOfType?.('markdown') ?? [];
			visible = leaves.some(
				(leaf) =>
					extractMarkdownFileFromLeaf(leaf, this.app.vault)?.path === targetPath &&
					isLeafVisible(leaf),
			);
		}
		if (state.isReviewTargetVisible !== visible) {
			patchVoiceState({ isReviewTargetVisible: visible });
		}
	}

	/**
	 * 활성 리프가 마크다운 노트일 때만 직전 마크다운 경로를 갱신합니다.
	 * 설정된 커스텀 음성 템플릿 파일 자체를 열람·편집할 때는 저장 대상 후보를 오염시키지 않도록 제외합니다.
	 */
	private trackLastActiveMarkdownLeaf(leaf: WorkspaceLeaf | null | undefined): void {
		const mdFile = extractMarkdownFileFromLeaf(leaf, this.app.vault);
		if (
			mdFile &&
			!this.manager.isCustomTemplateFilePath(mdFile.path) &&
			getVoiceState().lastActiveMarkdownPath !== mdFile.path
		) {
			patchVoiceState({ lastActiveMarkdownPath: mdFile.path });
		}
	}

	/**
	 * 등록된 모든 DOM 리스너, 주입된 액션 버튼, 스토어 구독, 오버레이를 해제합니다.
	 */
	destroy(): void {
		if (this.boundTimestampClickHandler && typeof document !== 'undefined') {
			document.removeEventListener('click', this.boundTimestampClickHandler, true);
			this.boundTimestampClickHandler = null;
		}

		this.unsubVoiceStore?.();
		this.unsubVoiceStore = null;

		if (this.layoutChangeRef) {
			this.app.workspace.offref?.(this.layoutChangeRef);
			this.layoutChangeRef = null;
		}
		if (this.activeLeafChangeRef) {
			this.app.workspace.offref?.(this.activeLeafChangeRef);
			this.activeLeafChangeRef = null;
		}
		if (this.fileOpenRef) {
			this.app.workspace.offref?.(this.fileOpenRef);
			this.fileOpenRef = null;
		}
		this.lastReviewTargetPath = null;

		for (const btn of this.injectedActionBtns) {
			btn.remove();
		}
		this.injectedActionBtns.clear();
		this.decoratedViews = new WeakSet<object>();

		this.cleanupActiveFileInput();
		this.unmountOverlay();
	}

	/**
	 * 노트 내 타임스탬프 링크(#lumina-ts=초) 클릭 시 임베드된 <audio> 요소를 찾아 해당 시점부터 재생합니다.
	 */
	private handleDocumentClickForTimestamp(ev: MouseEvent): void {
		if (!canUseFeature('voice-note')) return;
		const target = ev.target as HTMLElement | null;
		const link = target?.closest?.('a') as HTMLAnchorElement | null;
		if (!link) return;

		const href = link.getAttribute('href') || link.getAttribute('data-href') || '';
		const match = href.match(/#lumina-ts=(\d+)/);
		if (!match) return;

		const seekSec = parseInt(match[1], 10);
		if (Number.isNaN(seekSec)) return;

		const viewEl =
			link.closest('.markdown-reading-view, .markdown-source-view, .view-content') ??
			document;
		const audioEl = viewEl.querySelector<HTMLAudioElement>('audio');
		if (!audioEl) return;

		ev.preventDefault();
		ev.stopPropagation();

		try {
			audioEl.currentTime = seekSec;
			void audioEl.play();
		} catch {
			// 오디오 재생 불가 환경 무시
		}
	}
}
