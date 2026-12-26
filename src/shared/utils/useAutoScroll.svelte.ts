/**
 * useAutoScroll.svelte.ts
 *
 * 스트리밍 미리보기·채팅 목록 등 실시간으로 콘텐츠가 늘어나는 스크롤 컨테이너의
 * 스마트 자동 스크롤(Sticky Bottom)을 관리하는 공용 composable입니다.
 *
 * 각 호출마다 독립적인 클로저 상태를 반환하며,
 * 호출하는 .svelte 컴포넌트에서 onscroll과 $effect로 반응형 연결을 구성합니다.
 *
 * - 기본 동작: 새 내용이 추가될 때 스크롤을 맨 아래로 유지합니다.
 * - 사용자 개입 존중: 사용자가 위로 스크롤하면 자동 스크롤을 일시 중지합니다.
 * - 자동 복귀: 사용자가 다시 하단 임계치 이내로 스크롤하면 자동 스크롤을 재개합니다.
 */

import { tick } from "svelte";

/** 스마트 자동 스크롤 옵션 */
export interface UseAutoScrollOptions {
	/** 바닥에 도달한 것으로 간주할 여유 거리(px, 기본 40) */
	bottomThreshold?: number;
}

export function useAutoScroll(
	getScrollEl: () => HTMLElement | null,
	options?: UseAutoScrollOptions,
) {
	const bottomThreshold = options?.bottomThreshold ?? 40;
	let isUserScrolledUp = false;
	let scrollRafId: number | null = null;
	let lastScrollTop = 0;

	/** 현재 스크롤 위치 기준으로 사용자 상향 스크롤 여부를 동기화합니다. */
	function syncScrollState(el: HTMLElement): void {
		const { scrollTop, scrollHeight, clientHeight } = el;
		const distanceFromBottom = scrollHeight - scrollTop - clientHeight;
		if (scrollTop < lastScrollTop && distanceFromBottom > bottomThreshold) {
			isUserScrolledUp = true;
		} else if (distanceFromBottom <= bottomThreshold) {
			isUserScrolledUp = false;
		}
		lastScrollTop = scrollTop;
	}

	/** 컨테이너를 맨 아래로 이동시키고 마지막 스크롤 위치를 갱신합니다. */
	function applyScrollToBottom(el: HTMLElement, behavior: ScrollBehavior): void {
		// CSS scroll-behavior 영향 없이 즉시 이동이 필요한 경우 "instant"를 명시합니다.
		const resolvedBehavior: ScrollBehavior = behavior === "auto" ? "instant" : behavior;
		if (typeof el.scrollTo === "function") {
			el.scrollTo({ top: el.scrollHeight, behavior: resolvedBehavior });
		} else {
			el.scrollTop = el.scrollHeight;
		}
		lastScrollTop = el.scrollTop;
	}

	function handleScroll(): void {
		if (scrollRafId !== null) return;
		const el = getScrollEl();
		if (!el) return;

		scrollRafId = window.requestAnimationFrame(() => {
			scrollRafId = null;
			const el2 = getScrollEl();
			if (!el2) return;
			syncScrollState(el2);
		});
	}

	async function scrollToBottom(behavior: ScrollBehavior = "instant"): Promise<void> {
		await tick();
		const el = getScrollEl();
		if (!el) return;
		applyScrollToBottom(el, behavior);
	}

	/**
	 * 사용자가 위로 스크롤하지 않은 상태라면 맨 아래로 스크롤합니다.
	 * 대기 중인 스크롤 rAF가 있으면 먼저 반영해 빠른 스트리밍 중 상향 스크롤이 덮어씌워지는 경쟁 상태를 방지합니다.
	 */
	async function scrollToBottomIfPinned(behavior: ScrollBehavior = "instant"): Promise<void> {
		const elBeforeTick = getScrollEl();
		if (scrollRafId !== null && elBeforeTick) {
			window.cancelAnimationFrame(scrollRafId);
			scrollRafId = null;
			syncScrollState(elBeforeTick);
		}
		if (isUserScrolledUp) return;

		await tick();
		const el = getScrollEl();
		if (!el) return;

		if (scrollRafId !== null) {
			window.cancelAnimationFrame(scrollRafId);
			scrollRafId = null;
			syncScrollState(el);
		}
		if (isUserScrolledUp) return;

		applyScrollToBottom(el, behavior);
	}

	/** 사용자 스크롤 잠금 상태와 이전 스크롤 위치를 초기화합니다. */
	function resetUserScrolledUp(): void {
		if (scrollRafId !== null) {
			window.cancelAnimationFrame(scrollRafId);
			scrollRafId = null;
		}
		isUserScrolledUp = false;
		lastScrollTop = 0;
	}

	/** 대기 중인 스크롤 rAF를 정리합니다. */
	function destroy(): void {
		if (scrollRafId !== null) {
			window.cancelAnimationFrame(scrollRafId);
			scrollRafId = null;
		}
	}

	return {
		get isUserScrolledUp() {
			return isUserScrolledUp;
		},
		handleScroll,
		scrollToBottom,
		scrollToBottomIfPinned,
		resetUserScrolledUp,
		destroy,
	};
}
