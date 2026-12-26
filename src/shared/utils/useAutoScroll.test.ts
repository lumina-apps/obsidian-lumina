import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useAutoScroll } from "./useAutoScroll.svelte";

/** 테스트용 스크롤 컨테이너 목 객체를 생성합니다. */
function createMockScrollEl(
	initial: {
		scrollTop: number;
		scrollHeight: number;
		clientHeight: number;
	},
	options?: { omitScrollTo?: boolean },
) {
	const state = { ...initial };
	const scrollTo = vi.fn((scrollOpts?: ScrollToOptions) => {
		if (scrollOpts && typeof scrollOpts.top === "number") {
			state.scrollTop = Math.max(0, Math.min(scrollOpts.top, state.scrollHeight - state.clientHeight));
		}
	});

	const elObj: Record<string, unknown> = {
		get scrollTop() {
			return state.scrollTop;
		},
		set scrollTop(v: number) {
			state.scrollTop = Math.max(0, Math.min(v, state.scrollHeight - state.clientHeight));
		},
		get scrollHeight() {
			return state.scrollHeight;
		},
		get clientHeight() {
			return state.clientHeight;
		},
	};
	if (!options?.omitScrollTo) {
		elObj.scrollTo = scrollTo;
	}

	return {
		state,
		scrollTo,
		el: elObj as unknown as HTMLElement,
	};
}

describe("공용 useAutoScroll", () => {
	let rafCallbacks: Array<{ id: number; cb: FrameRequestCallback }>;
	let nextRafId: number;

	beforeEach(() => {
		rafCallbacks = [];
		nextRafId = 1;
		vi.stubGlobal("window", {
			requestAnimationFrame: vi.fn((cb: FrameRequestCallback) => {
				const id = nextRafId++;
				rafCallbacks.push({ id, cb });
				return id;
			}),
			cancelAnimationFrame: vi.fn((id: number) => {
				rafCallbacks = rafCallbacks.filter((item) => item.id !== id);
			}),
		});
	});

	afterEach(() => {
		vi.unstubAllGlobals();
	});

	function flushRaf(): void {
		const pending = [...rafCallbacks];
		rafCallbacks = [];
		for (const item of pending) {
			item.cb(performance.now());
		}
	}

	it("scrollTo 미지원 환경에서도 scrollTop 대입 폴백으로 하단 이동한다", async () => {
		const mock = createMockScrollEl(
			{ scrollTop: 0, scrollHeight: 900, clientHeight: 300 },
			{ omitScrollTo: true },
		);
		const autoScroll = useAutoScroll(() => mock.el);

		await autoScroll.scrollToBottom("instant");

		expect(mock.state.scrollTop).toBe(600);
	});

	it("scrollToBottomIfPinned는 바닥 고정 중에는 하단으로 이동하고 사용자가 위로 올리면 이동하지 않는다", async () => {
		const mock = createMockScrollEl({ scrollTop: 0, scrollHeight: 1000, clientHeight: 300 });
		const autoScroll = useAutoScroll(() => mock.el);

		await autoScroll.scrollToBottomIfPinned("instant");
		expect(mock.state.scrollTop).toBe(700);

		// 사용자가 위로 스크롤
		mock.state.scrollTop = 400;
		autoScroll.handleScroll();
		flushRaf();
		expect(autoScroll.isUserScrolledUp).toBe(true);

		// 새 스트리밍 청크 도착(scrollHeight 증가) 시에도 사용자 위치 유지
		mock.state.scrollHeight = 1300;
		await autoScroll.scrollToBottomIfPinned("instant");
		expect(mock.state.scrollTop).toBe(400);

		// 사용자가 바닥 근처로 복귀하면 자동 스크롤 재개
		mock.state.scrollTop = 980;
		autoScroll.handleScroll();
		flushRaf();
		expect(autoScroll.isUserScrolledUp).toBe(false);

		mock.state.scrollHeight = 1500;
		await autoScroll.scrollToBottomIfPinned("instant");
		expect(mock.state.scrollTop).toBe(1200);
	});

	it("빠른 스트리밍 중 handleScroll rAF 실행 전에 scrollToBottomIfPinned가 호출되어도 상향 스크롤을 덮어쓰지 않는다", async () => {
		const mock = createMockScrollEl({ scrollTop: 0, scrollHeight: 1000, clientHeight: 300 });
		const autoScroll = useAutoScroll(() => mock.el);

		await autoScroll.scrollToBottomIfPinned("instant");
		expect(mock.state.scrollTop).toBe(700);

		// 사용자가 위로 스크롤했으나 rAF가 아직 실행되기 전에 새 청크 도착
		mock.state.scrollTop = 500;
		autoScroll.handleScroll();
		expect(rafCallbacks.length).toBe(1);

		mock.state.scrollHeight = 1120;
		await autoScroll.scrollToBottomIfPinned("instant");

		expect(autoScroll.isUserScrolledUp).toBe(true);
		expect(mock.state.scrollTop).toBe(500);
		expect(rafCallbacks.length).toBe(0);
	});

	it("사용자 정의 bottomThreshold 옵션을 반영한다", async () => {
		const mock = createMockScrollEl({ scrollTop: 0, scrollHeight: 500, clientHeight: 200 });
		const autoScroll = useAutoScroll(() => mock.el, { bottomThreshold: 20 });

		await autoScroll.scrollToBottom("instant");
		expect(mock.state.scrollTop).toBe(300);

		// 바닥에서 25px 위 (> 20px 임계치) -> 잠금
		mock.state.scrollTop = 275;
		autoScroll.handleScroll();
		flushRaf();
		expect(autoScroll.isUserScrolledUp).toBe(true);

		// 바닥에서 15px 위 (<= 20px 임계치) -> 해제
		mock.state.scrollTop = 285;
		autoScroll.handleScroll();
		flushRaf();
		expect(autoScroll.isUserScrolledUp).toBe(false);
	});

	it("resetUserScrolledUp은 잠금 상태·이전 스크롤 위치·대기 중인 rAF를 모두 초기화한다", async () => {
		const mock = createMockScrollEl({ scrollTop: 0, scrollHeight: 1200, clientHeight: 300 });
		const autoScroll = useAutoScroll(() => mock.el);

		await autoScroll.scrollToBottom("instant");
		mock.state.scrollTop = 300;
		autoScroll.handleScroll();
		flushRaf();
		expect(autoScroll.isUserScrolledUp).toBe(true);

		// 새 스트리밍 세션 시작 시 새 컨테이너가 scrollTop=0으로 마운트된 상황 시뮬레이션
		mock.state.scrollTop = 0;
		mock.state.scrollHeight = 400;
		autoScroll.handleScroll();
		expect(rafCallbacks.length).toBe(1);

		autoScroll.resetUserScrolledUp();
		expect(autoScroll.isUserScrolledUp).toBe(false);
		expect(rafCallbacks.length).toBe(0);

		// 새 컨테이너에서 scrollTop=0 상태의 scroll 이벤트가 와도 이전 세션 lastScrollTop(300) 때문에 오탐되지 않음
		autoScroll.handleScroll();
		flushRaf();
		expect(autoScroll.isUserScrolledUp).toBe(false);
	});
});
