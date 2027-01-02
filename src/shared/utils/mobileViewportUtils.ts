/**
 * mobileViewportUtils.ts
 *
 * 모바일(iOS/Android) 가상 키보드 및 가시 뷰포트 높이를 측정·구독하는 공통 유틸리티.
 * 레이어 방향(features/ -> core/ -> shared/)을 지키기 위해 채팅·에디터·음성·모달에서 공유합니다.
 */

export interface VirtualKeyboardLike {
	boundingRect?: { height?: number };
	addEventListener?: (type: string, listener: EventListener) => void;
	removeEventListener?: (type: string, listener: EventListener) => void;
}

/** 가시 뷰포트 및 가상 키보드 높이 측정 결과 */
export interface VisibleViewportMetrics {
	layoutHeight: number;
	viewportHeight: number;
	viewportOffsetTop: number;
	visibleBottom: number;
	keyboardHeight: number;
}

/** 키보드가 열린 것으로 판정할 최소 화면 침범 높이 (px) */
export const KEYBOARD_OPEN_THRESHOLD_PX = 80;

/**
 * Obsidian 모바일(Capacitor)이 document.documentElement(:root)에 주입하는
 * `--keyboard-height` CSS 변수 값을 px 단위 정수로 읽어옵니다.
 */
export function readObsidianKeyboardHeight(): number {
	if (typeof window === 'undefined' || typeof document === 'undefined') return 0;
	const docEl = document.documentElement;
	if (!docEl) return 0;
	const inlineVal =
		docEl.style?.getPropertyValue('--keyboard-height') ||
		document.body?.style?.getPropertyValue('--keyboard-height') ||
		'';
	const raw =
		inlineVal.trim() ||
		window.getComputedStyle(docEl).getPropertyValue('--keyboard-height').trim();
	const parsed = Number.parseFloat(raw);
	return Number.isFinite(parsed) && parsed > 0 ? Math.round(parsed) : 0;
}

/**
 * 현재 컨테이너 하단(bottom)과 가시 영역 하단 사이의 가려진 높이(px)를 계산합니다.
 * Obsidian 모바일이 이미 컨테이너 높이를 줄여주어 침범이 없는 경우 0을 반환하여 이중 여백을 방지합니다.
 */
export function calculateKeyboardOverlapPx(
	containerRectBottom: number,
	viewportHeight: number,
	viewportOffsetTop: number,
	obsidianKeyboardHeight: number = 0,
	layoutViewportHeight: number = viewportHeight,
): number {
	const visualBottom = viewportHeight + viewportOffsetTop;
	const obsidianVisibleBottom =
		obsidianKeyboardHeight > 0
			? Math.max(0, layoutViewportHeight - obsidianKeyboardHeight)
			: visualBottom;
	const visibleBottom = Math.min(visualBottom, obsidianVisibleBottom);
	const overlap = Math.round(containerRectBottom - visibleBottom);
	return overlap > 0 ? overlap : 0;
}

/**
 * 현재 가시 뷰포트와 가상 키보드 높이를 종합 계산합니다.
 * visualViewport, Obsidian `--keyboard-height`, Android VirtualKeyboard API를 모두 고려합니다.
 */
export function getVisibleViewportMetrics(): VisibleViewportMetrics {
	if (typeof window === 'undefined') {
		return {
			layoutHeight: 0,
			viewportHeight: 0,
			viewportOffsetTop: 0,
			visibleBottom: 0,
			keyboardHeight: 0,
		};
	}

	const vv = window.visualViewport;
	const viewportHeight = vv ? vv.height : window.innerHeight;
	const viewportOffsetTop = vv ? vv.offsetTop : 0;
	const layoutHeight =
		window.innerHeight ||
		(typeof document !== 'undefined' ? document.documentElement?.clientHeight : 0) ||
		viewportHeight;
	const obsidianKeyboardHeight = readObsidianKeyboardHeight();
	const vk =
		typeof navigator !== 'undefined'
			? (navigator as Navigator & { virtualKeyboard?: VirtualKeyboardLike }).virtualKeyboard
			: undefined;
	const vkHeight = Math.round(vk?.boundingRect?.height ?? 0);

	const visualBottom = viewportHeight + viewportOffsetTop;
	const obsidianVisibleBottom =
		obsidianKeyboardHeight > 0
			? Math.max(0, layoutHeight - obsidianKeyboardHeight)
			: visualBottom;
	const visibleBottom = Math.min(visualBottom, obsidianVisibleBottom);
	const vvShrink = Math.max(0, Math.round(layoutHeight - visualBottom));
	const keyboardHeight = Math.max(vvShrink, obsidianKeyboardHeight, vkHeight);

	return {
		layoutHeight,
		viewportHeight,
		viewportOffsetTop,
		visibleBottom,
		keyboardHeight,
	};
}

/** 모바일 뷰포트 이벤트 구독 옵션 */
export interface SubscribeMobileViewportOptions {
	/** 네이티브 키보드 show/hide 이벤트 수신 시 호출되는 선택적 콜백 */
	onNativeKeyboardVisibility?: (isOpen: boolean) => void;
	/** document.documentElement style 속성(--keyboard-height 등) 변경 감시 여부 */
	observeRootStyle?: boolean;
}

/**
 * 모바일 뷰포트·가상 키보드 관련 이벤트를 일괄 구독하고 해제 함수를 반환합니다.
 */
export function subscribeMobileViewportEvents(
	callback: () => void,
	options?: SubscribeMobileViewportOptions,
): () => void {
	if (typeof window === 'undefined') {
		return () => {};
	}

	const vv = window.visualViewport;
	if (vv) {
		vv.addEventListener('resize', callback);
		vv.addEventListener('scroll', callback);
	}

	const vk =
		typeof navigator !== 'undefined'
			? (navigator as Navigator & { virtualKeyboard?: VirtualKeyboardLike }).virtualKeyboard
			: undefined;
	vk?.addEventListener?.('geometrychange', callback);

	const handleShow = () => {
		options?.onNativeKeyboardVisibility?.(true);
		callback();
	};
	const handleHide = () => {
		options?.onNativeKeyboardVisibility?.(false);
		callback();
	};

	window.addEventListener('resize', callback);
	window.addEventListener('orientationchange', callback);
	window.addEventListener('keyboardWillShow', handleShow);
	window.addEventListener('keyboardDidShow', handleShow);
	window.addEventListener('keyboardWillHide', handleHide);
	window.addEventListener('keyboardDidHide', handleHide);

	let rootStyleObserver: MutationObserver | null = null;
	if (
		options?.observeRootStyle &&
		typeof MutationObserver !== 'undefined' &&
		typeof document !== 'undefined' &&
		document.documentElement
	) {
		rootStyleObserver = new MutationObserver(() => {
			callback();
		});
		rootStyleObserver.observe(document.documentElement, {
			attributes: true,
			attributeFilter: ['style'],
		});
	}

	return () => {
		rootStyleObserver?.disconnect();
		rootStyleObserver = null;
		if (vv) {
			vv.removeEventListener('resize', callback);
			vv.removeEventListener('scroll', callback);
		}
		vk?.removeEventListener?.('geometrychange', callback);
		window.removeEventListener('resize', callback);
		window.removeEventListener('orientationchange', callback);
		window.removeEventListener('keyboardWillShow', handleShow);
		window.removeEventListener('keyboardDidShow', handleShow);
		window.removeEventListener('keyboardWillHide', handleHide);
		window.removeEventListener('keyboardDidHide', handleHide);
	};
}
