import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushSync } from 'svelte';
import { Platform } from 'obsidian';
import { useContainerWidth } from './useContainerWidth.svelte.ts';

describe('useContainerWidth', () => {
	const origResizeObserver = globalThis.ResizeObserver;
	const origIsMobile = Platform.isMobile;
	const origIsPhone = Platform.isPhone;
	let observerCb: ResizeObserverCallback | null = null;
	let disconnectSpy: ReturnType<typeof vi.fn<() => void>>;
	let observeSpy: ReturnType<typeof vi.fn<(el: Element) => void>>;

	beforeEach(() => {
		observerCb = null;
		disconnectSpy = vi.fn<() => void>();
		observeSpy = vi.fn<(el: Element) => void>();
		Platform.isMobile = false;
		Platform.isPhone = false;
		globalThis.ResizeObserver = class MockResizeObserver {
			constructor(cb: ResizeObserverCallback) {
				observerCb = cb;
			}
			observe(el: Element) {
				observeSpy(el);
			}
			unobserve() {}
			disconnect() {
				disconnectSpy();
			}
		} as unknown as typeof ResizeObserver;
	});

	afterEach(() => {
		globalThis.ResizeObserver = origResizeObserver;
		Platform.isMobile = origIsMobile;
		Platform.isPhone = origIsPhone;
	});

	function emitWidth(width: number): void {
		observerCb?.(
			[{ contentRect: { width } } as unknown as ResizeObserverEntry],
			{} as ResizeObserver,
		);
	}

	it('초기 clientWidth를 읽고 ResizeObserver 콜백과 cleanup disconnect를 처리한다', () => {
		const el = document.createElement('div');
		Object.defineProperty(el, 'clientWidth', { value: 840, configurable: true });
		let state!: { readonly width: number };

		const dispose = $effect.root(() => {
			state = useContainerWidth(() => el);
		});
		flushSync();

		expect(state.width).toBe(840);
		expect(observeSpy).toHaveBeenCalledWith(el);

		emitWidth(520);
		flushSync();
		expect(state.width).toBe(520);

		emitWidth(0);
		flushSync();
		// 기본 ignoreZero=true이므로 0은 무시
		expect(state.width).toBe(520);

		dispose();
		expect(disconnectSpy).toHaveBeenCalledTimes(1);
	});

	it('ignoreZero=false이면 0 너비 업데이트를 허용한다', () => {
		const el = document.createElement('div');
		let state!: { readonly width: number };

		const dispose = $effect.root(() => {
			state = useContainerWidth(() => el, { fallbackWidth: 960, ignoreZero: false });
		});
		flushSync();

		emitWidth(0);
		flushSync();
		expect(state.width).toBe(0);

		dispose();
	});

	it('mobileOnly=true이면 데스크톱과 폰에서 관찰하지 않고 태블릿에서만 관찰한다', () => {
		const el = document.createElement('div');
		let desktopState!: { readonly width: number };

		const d1 = $effect.root(() => {
			desktopState = useContainerWidth(() => el, { mobileOnly: true, fallbackWidth: 960 });
		});
		flushSync();
		expect(observeSpy).not.toHaveBeenCalled();
		expect(desktopState.width).toBe(960);
		d1();

		Platform.isMobile = true;
		Platform.isPhone = true;
		const d2 = $effect.root(() => {
			useContainerWidth(() => el, { mobileOnly: true, fallbackWidth: 0 });
		});
		flushSync();
		expect(observeSpy).not.toHaveBeenCalled();
		d2();

		Platform.isMobile = true;
		Platform.isPhone = false;
		let tabletState!: { readonly width: number };
		const d3 = $effect.root(() => {
			tabletState = useContainerWidth(() => el, { mobileOnly: true, fallbackWidth: 960 });
		});
		flushSync();
		expect(observeSpy).toHaveBeenCalledWith(el);

		emitWidth(640);
		flushSync();
		expect(tabletState.width).toBe(640);
		d3();
	});

	it('ResizeObserver 미지원 환경에서는 fallbackWidth를 유지하고 안전하게 동작한다', () => {
		globalThis.ResizeObserver = undefined as unknown as typeof ResizeObserver;
		const el = document.createElement('div');
		let state!: { readonly width: number };

		const dispose = $effect.root(() => {
			state = useContainerWidth(() => el, { fallbackWidth: 777 });
		});
		flushSync();
		expect(state.width).toBe(777);
		dispose();
	});
});
