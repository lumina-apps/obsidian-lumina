import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
	calculateKeyboardOverlapPx,
	getVisibleViewportMetrics,
	readObsidianKeyboardHeight,
	subscribeMobileViewportEvents,
} from './mobileViewportUtils';

describe('mobileViewportUtils', () => {
	const origVisualViewport = window.visualViewport;
	const origInnerHeight = window.innerHeight;
	let listeners: Record<string, Set<EventListener>>;
	let mockViewport: {
		height: number;
		offsetTop: number;
		addEventListener: (type: string, cb: EventListener) => void;
		removeEventListener: (type: string, cb: EventListener) => void;
	};

	beforeEach(() => {
		listeners = { resize: new Set(), scroll: new Set() };
		mockViewport = {
			height: 800,
			offsetTop: 0,
			addEventListener: (type, cb) => {
				listeners[type] = listeners[type] ?? new Set();
				listeners[type].add(cb);
			},
			removeEventListener: (type, cb) => {
				listeners[type]?.delete(cb);
			},
		};
		Object.defineProperty(window, 'innerHeight', {
			configurable: true,
			writable: true,
			value: 800,
		});
		Object.defineProperty(window, 'visualViewport', {
			configurable: true,
			writable: true,
			value: mockViewport,
		});
		document.documentElement.style.removeProperty('--keyboard-height');
	});

	afterEach(() => {
		Object.defineProperty(window, 'innerHeight', {
			configurable: true,
			writable: true,
			value: origInnerHeight,
		});
		Object.defineProperty(window, 'visualViewport', {
			configurable: true,
			writable: true,
			value: origVisualViewport,
		});
		document.documentElement.style.removeProperty('--keyboard-height');
		vi.restoreAllMocks();
	});

	it('readObsidianKeyboardHeight는 --keyboard-height 값을 정수로 파싱한다', () => {
		expect(readObsidianKeyboardHeight()).toBe(0);
		document.documentElement.style.setProperty('--keyboard-height', '312.6px');
		expect(readObsidianKeyboardHeight()).toBe(313);
	});

	it('calculateKeyboardOverlapPx는 visualViewport와 --keyboard-height 중 더 작은 가시 하단을 기준으로 겹침 높이를 반환한다', () => {
		expect(calculateKeyboardOverlapPx(800, 500, 0)).toBe(300);
		expect(calculateKeyboardOverlapPx(800, 800, 0, 320, 800)).toBe(320);
		expect(calculateKeyboardOverlapPx(460, 500, 0)).toBe(0);
	});

	it('getVisibleViewportMetrics는 축소된 visualViewport와 --keyboard-height를 종합 반환한다', () => {
		mockViewport.height = 520;
		mockViewport.offsetTop = 20;
		document.documentElement.style.setProperty('--keyboard-height', '300px');

		const metrics = getVisibleViewportMetrics();
		expect(metrics.viewportHeight).toBe(520);
		expect(metrics.viewportOffsetTop).toBe(20);
		expect(metrics.visibleBottom).toBe(500);
		expect(metrics.keyboardHeight).toBe(300);
	});

	it('subscribeMobileViewportEvents는 이벤트 수신을 전달하고 해제 시 리스너를 모두 정리한다', () => {
		const cb = vi.fn();
		const nativeStates: boolean[] = [];
		const unsubscribe = subscribeMobileViewportEvents(cb, {
			onNativeKeyboardVisibility: (isOpen) => nativeStates.push(isOpen),
		});

		listeners.resize.forEach((fn) => fn(new Event('resize')));
		window.dispatchEvent(new Event('keyboardWillShow'));
		window.dispatchEvent(new Event('keyboardDidHide'));
		window.dispatchEvent(new Event('orientationchange'));

		expect(cb).toHaveBeenCalledTimes(4);
		expect(nativeStates).toEqual([true, false]);

		unsubscribe();
		expect(listeners.resize.size).toBe(0);
		expect(listeners.scroll.size).toBe(0);

		window.dispatchEvent(new Event('orientationchange'));
		expect(cb).toHaveBeenCalledTimes(4);
	});
});
