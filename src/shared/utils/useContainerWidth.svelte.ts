/**
 * useContainerWidth.svelte.ts
 *
 * 컨테이너 요소의 너비를 ResizeObserver로 추적하는 공용 Svelte 5 composable입니다.
 */

import { Platform } from "obsidian";

/** 컨테이너 너비 관찰 옵션 */
export interface UseContainerWidthOptions {
	/** true이면 모바일 태블릿(Platform.isMobile && !Platform.isPhone)에서만 ResizeObserver 활성화 (기본 false) */
	mobileOnly?: boolean;
	/** 관찰 비활성 또는 초기 측정 전 기본 너비(px, 기본 960) */
	fallbackWidth?: number;
	/** width <= 0 측정값 무시 여부 (기본 true) */
	ignoreZero?: boolean;
}

/**
 * 대상 요소의 현재 너비(px)를 반응형으로 반환합니다.
 * 컴포넌트 언마운트 또는 대상 변경 시 ResizeObserver를 자동으로 해제합니다.
 */
export function useContainerWidth(
	getEl: () => HTMLElement | null,
	options?: UseContainerWidthOptions,
): { readonly width: number } {
	const mobileOnly = options?.mobileOnly ?? false;
	const fallbackWidth = options?.fallbackWidth ?? 960;
	const ignoreZero = options?.ignoreZero ?? true;

	let width = $state(fallbackWidth);

	$effect(() => {
		const el = getEl();
		if (!el || typeof ResizeObserver === "undefined") return;

		const isMobile = typeof Platform !== "undefined" && Boolean(Platform?.isMobile);
		const isPhone = typeof Platform !== "undefined" && Boolean(Platform?.isPhone);
		if (mobileOnly && (!isMobile || isPhone)) return;

		if (el.clientWidth > 0) {
			width = el.clientWidth;
		}

		const observer = new ResizeObserver((entries) => {
			for (const entry of entries) {
				const nextWidth = entry.contentRect.width;
				if (typeof nextWidth !== "number") continue;
				if (ignoreZero && nextWidth <= 0) continue;
				width = nextWidth;
			}
		});
		observer.observe(el);

		return () => {
			observer.disconnect();
		};
	});

	return {
		get width() {
			return width;
		},
	};
}
