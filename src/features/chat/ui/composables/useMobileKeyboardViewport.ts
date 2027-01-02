import { Platform } from "obsidian";
import { debugLogger } from "../../../../shared/debugLogger";
import {
	KEYBOARD_OPEN_THRESHOLD_PX,
	calculateKeyboardOverlapPx,
	readObsidianKeyboardHeight,
	subscribeMobileViewportEvents,
	type VirtualKeyboardLike,
} from "../../../../shared/utils/mobileViewportUtils";

export { calculateKeyboardOverlapPx, readObsidianKeyboardHeight };

/**
 * 모바일(iOS/Android) 환경에서 가상 키보드가 올라올 때 채팅 입력창이 가려지지 않도록
 * window.visualViewport를 감시하여 키보드가 입력창 하단을 침범하는 높이만큼
 * `--lumina-keyboard-offset` CSS 변수와 `is-keyboard-open` 클래스를 갱신합니다.
 */
export interface MobileKeyboardViewportOptions {
	/** 키보드 오프셋 CSS 변수 및 클래스를 적용할 대상 컨테이너 (예: .lumina-chat__input-area) */
	getContainerEl: () => HTMLElement | null;
	/** 포커스 여부를 확인할 입력 요소 (선택, 미지정 시 container 내부 포커스 여부로 판단) */
	getInputEl?: () => HTMLElement | null;
	/** 키보드가 열렸을 때 메시지 목록을 하단으로 스크롤하는 등 추가 동작 콜백 */
	onKeyboardOpen?: (offsetPx: number) => void;
}

export interface MobileKeyboardViewportController {
	/** 수동으로 현재 뷰포트 기준 오프셋을 즉시 재계산합니다 (focus/blur 이벤트 등). */
	update: () => void;
	/** 등록된 이벤트 리스너 및 타이머를 정리합니다. */
	destroy: () => void;
}

export function setupMobileKeyboardViewport(
	options: MobileKeyboardViewportOptions,
): MobileKeyboardViewportController {
	let rafId: number | null = null;
	let settleTimerId: number | null = null;
	let lateSettleTimerId: number | null = null;
	let lastAppliedOffset = 0;
	let wasKeyboardOpen = false;
	let nativeKeyboardOpen = false;
	let baselineHeight =
		typeof window !== "undefined"
			? Math.max(window.innerHeight || 0, window.visualViewport?.height || 0)
			: 0;
	let lastInnerWidth = typeof window !== "undefined" ? window.innerWidth || 0 : 0;

	const isMobileEnv = (): boolean => {
		if (typeof Platform !== "undefined" && Platform.isMobile) {
			return true;
		}
		if (typeof document !== "undefined" && document.body?.classList.contains("is-mobile")) {
			return true;
		}
		return false;
	};

	const hasActiveInputFocus = (containerEl: HTMLElement): boolean => {
		const inputEl = options.getInputEl?.();
		const activeEl = typeof document !== "undefined" ? document.activeElement : null;
		if (!activeEl) return false;
		if (inputEl && activeEl === inputEl) return true;
		return containerEl.contains(activeEl);
	};

	const applyOffset = (
		containerEl: HTMLElement,
		offsetPx: number,
		isKeyboardOpen: boolean,
		popupMaxHeightPx?: number,
	): void => {
		containerEl.style.setProperty("--lumina-keyboard-offset", `${offsetPx}px`);
		if (popupMaxHeightPx !== undefined) {
			containerEl.style.setProperty("--lumina-popup-max-height", `${popupMaxHeightPx}px`);
		} else {
			containerEl.style.removeProperty("--lumina-popup-max-height");
		}
		containerEl.classList.toggle("is-keyboard-open", isKeyboardOpen);
		// 상위 뷰 컨테이너(.view-content.lumina-split-view 등)에도 동기화하여
		// 키보드 오픈 시 모바일 플로팅 하단바용 padding-bottom을 즉시 제거합니다.
		const viewContentEl = containerEl.closest(".view-content");
		viewContentEl?.classList.toggle("is-keyboard-open", isKeyboardOpen);
	};

	const measureAndApply = (): void => {
		const containerEl = options.getContainerEl();
		if (!containerEl) return;

		if (!isMobileEnv() || typeof window === "undefined") {
			if (lastAppliedOffset !== 0 || wasKeyboardOpen) {
				lastAppliedOffset = 0;
				wasKeyboardOpen = false;
				applyOffset(containerEl, 0, false);
			}
			return;
		}

		const vv = window.visualViewport;
		const isFocused = hasActiveInputFocus(containerEl);
		const vk = (typeof navigator !== "undefined"
			? (navigator as Navigator & { virtualKeyboard?: VirtualKeyboardLike }).virtualKeyboard
			: undefined);
		const vkHeight = Math.round(vk?.boundingRect?.height ?? 0);
		const obsidianKeyboardHeight = readObsidianKeyboardHeight();

		// padding-bottom은 컨테이너 자신의 박스 크기를 늘려 top을 위로 밀어 올릴 뿐,
		// flex 컬럼 하단에 놓인 컨테이너의 bottom 좌표(가상 키보드 없을 때의 원래 바닥 위치)는 그대로 유지합니다.
		let rect = containerEl.getBoundingClientRect();
		const viewportHeight = vv ? vv.height : window.innerHeight;
		const viewportOffsetTop = vv ? vv.offsetTop : 0;
		const layoutHeight = window.innerHeight || document.documentElement.clientHeight || viewportHeight;
		const currentInnerWidth = window.innerWidth || 0;

		// 화면 회전 등으로 가로 폭이 바뀌면 기준 뷰포트 높이를 초기화합니다.
		if (currentInnerWidth !== lastInnerWidth) {
			lastInnerWidth = currentInnerWidth;
			baselineHeight = Math.max(layoutHeight, viewportHeight);
		} else {
			const maxCurrentHeight = Math.max(layoutHeight, viewportHeight);
			if (maxCurrentHeight > baselineHeight) {
				baselineHeight = maxCurrentHeight;
			}
		}

		let rawOverlap = calculateKeyboardOverlapPx(
			rect.bottom,
			viewportHeight,
			viewportOffsetTop,
			obsidianKeyboardHeight,
			layoutHeight,
		);

		// Android VirtualKeyboard API가 높이를 보고하지만 visualViewport가 줄지 않은 경우 보완
		let effectiveOverlap = rawOverlap > 0 ? rawOverlap : (isFocused && vkHeight > 0 ? vkHeight : 0);

		// visualViewport 전체 감소량 (OS가 레이아웃 뷰포트를 함께 줄이는 모드인지 판별)
		const viewportShrink = Math.round(layoutHeight - (viewportHeight + viewportOffsetTop));
		// adjustResize 등으로 window.innerHeight와 visualViewport가 동시에 줄어든 경우도 감지
		const baselineShrink = Math.round(baselineHeight - (viewportHeight + viewportOffsetTop));

		// 입력창에 포커스가 있거나 Obsidian --keyboard-height가 활성화된 상태에서 키보드 오픈 여부 판정
		const isKeyboardOpen =
			(isFocused &&
				(effectiveOverlap > 16 ||
					viewportShrink >= KEYBOARD_OPEN_THRESHOLD_PX ||
					baselineShrink >= KEYBOARD_OPEN_THRESHOLD_PX ||
					obsidianKeyboardHeight >= KEYBOARD_OPEN_THRESHOLD_PX ||
					nativeKeyboardOpen)) ||
			obsidianKeyboardHeight >= KEYBOARD_OPEN_THRESHOLD_PX;

		// 상위 .view-content의 하단바 여백(padding-bottom)이 키보드 상태 전환으로 변경될 때
		// 변경 직후의 실제 rect.bottom 기준으로 침범 높이를 다시 계산해 여백 오차를 방지합니다.
		const viewContentEl = containerEl.closest(".view-content");
		const viewStateChanged =
			viewContentEl !== null && viewContentEl.classList.contains("is-keyboard-open") !== isKeyboardOpen;
		if (viewStateChanged) {
			viewContentEl.classList.toggle("is-keyboard-open", isKeyboardOpen);
			rect = containerEl.getBoundingClientRect();
			rawOverlap = calculateKeyboardOverlapPx(
				rect.bottom,
				viewportHeight,
				viewportOffsetTop,
				obsidianKeyboardHeight,
				layoutHeight,
			);
			effectiveOverlap = rawOverlap > 0 ? rawOverlap : (isFocused && vkHeight > 0 ? vkHeight : 0);
		}

		const nextOffset = isKeyboardOpen ? effectiveOverlap : 0;
		const availableAbove = Math.floor(rect.top - viewportOffsetTop);
		const popupMaxHeightPx = Math.max(120, Math.min(280, availableAbove - 16));
		const prevWasOpen = wasKeyboardOpen;
		const prevOffset = lastAppliedOffset;

		lastAppliedOffset = nextOffset;
		wasKeyboardOpen = isKeyboardOpen;
		applyOffset(containerEl, nextOffset, isKeyboardOpen, popupMaxHeightPx);

		if (isFocused || prevWasOpen !== isKeyboardOpen || prevOffset !== nextOffset) {
			debugLogger.logSystem(
				"mobile_keyboard",
				`focus=${isFocused} open=${isKeyboardOpen} offset=${nextOffset}px obsKb=${obsidianKeyboardHeight}px`,
				{
					innerHeight: window.innerHeight,
					vvHeight: viewportHeight,
					vvOffsetTop: viewportOffsetTop,
					rectBottom: Math.round(rect.bottom),
					obsidianKeyboardHeight,
					rawOverlap,
					vkHeight,
					viewportShrink,
					baselineShrink,
					nativeKeyboardOpen,
					nextOffset,
				},
			);
		}

		if (isKeyboardOpen && (!prevWasOpen || nextOffset > prevOffset)) {
			options.onKeyboardOpen?.(nextOffset);
			const inputEl = options.getInputEl?.();
			if (inputEl && typeof inputEl.scrollIntoView === "function") {
				inputEl.scrollIntoView({ block: "nearest" });
			}
		}
	};

	const scheduleUpdate = (): void => {
		if (typeof window === "undefined") return;
		if (rafId !== null) {
			window.cancelAnimationFrame(rafId);
		}
		rafId = window.requestAnimationFrame(() => {
			rafId = null;
			measureAndApply();
		});

		// iOS/Android 키보드 스프링 애니메이션 종료 시점 재보정 (180ms + 360ms)
		if (settleTimerId !== null) {
			window.clearTimeout(settleTimerId);
		}
		settleTimerId = window.setTimeout(() => {
			settleTimerId = null;
			measureAndApply();
		}, 180);

		if (lateSettleTimerId !== null) {
			window.clearTimeout(lateSettleTimerId);
		}
		lateSettleTimerId = window.setTimeout(() => {
			lateSettleTimerId = null;
			measureAndApply();
		}, 360);
	};

	const unsubscribeViewport = subscribeMobileViewportEvents(scheduleUpdate, {
		observeRootStyle: true,
		onNativeKeyboardVisibility: (isOpen) => {
			nativeKeyboardOpen = isOpen;
		},
	});

	return {
		update: () => {
			measureAndApply();
			scheduleUpdate();
		},
		destroy: () => {
			nativeKeyboardOpen = false;
			unsubscribeViewport();
			if (typeof window !== "undefined") {
				if (rafId !== null) {
					window.cancelAnimationFrame(rafId);
					rafId = null;
				}
				if (settleTimerId !== null) {
					window.clearTimeout(settleTimerId);
					settleTimerId = null;
				}
				if (lateSettleTimerId !== null) {
					window.clearTimeout(lateSettleTimerId);
					lateSettleTimerId = null;
				}
			}
			const containerEl = options.getContainerEl();
			if (containerEl) {
				applyOffset(containerEl, 0, false);
			}
		},
	};
}
