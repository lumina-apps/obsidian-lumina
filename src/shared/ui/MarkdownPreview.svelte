<script lang="ts">
	import { Component, MarkdownRenderer, type App } from "obsidian";
	import { untrack } from "svelte";
	import { bindContainerLinkEvents } from "../utils/markdownRendererHelper";

	let {
		app,
		markdown,
		sourcePath = "",
		className = "",
		hoverSource = "lumina-daily-hub",
		bindLinks = true,
		renderKey,
		onRendered,
		onClick,
	}: {
		app: App;
		markdown: string;
		sourcePath?: string;
		className?: string;
		hoverSource?: string;
		/** 기본 링크·호버 미리보기 이벤트 자동 바인딩 여부 (커스텀 클릭 처리 시 false) */
		bindLinks?: boolean;
		/** markdown 외 값 변경 시 재렌더링을 유도하기 위한 선택적 의존성 키 */
		renderKey?: unknown;
		/** 비동기 마크다운 렌더링 및 DOM 반영 완료 후 호출되는 콜백 */
		onRendered?: (container: HTMLElement) => void;
		/** 미리보기 컨테이너 클릭 이벤트 위임 콜백 */
		onClick?: (e: MouseEvent) => void;
	} = $props();

	let containerEl = $state<HTMLDivElement | null>(null);

	$effect(() => {
		const el = containerEl;
		const body = markdown;
		const path = sourcePath;
		const shouldBindLinks = bindLinks;
		void renderKey;
		if (!el) return;
		if (!body) {
			el.replaceChildren();
			// 콜백 함수 참조 변경만으로 전체 재렌더링이 트리거되지 않도록 untrack으로 호출
			untrack(() => onRendered?.(el));
			return;
		}

		let cancelled = false;
		const comp = new Component();
		comp.load();
		const tempContainer = document.createElement("div");

		void Promise.resolve(
			MarkdownRenderer.render(app, body, tempContainer, path, comp),
		)
			.then(() => {
				if (cancelled) return;
				el.replaceChildren();
				while (tempContainer.firstChild) {
					el.appendChild(tempContainer.firstChild);
				}
				if (shouldBindLinks) {
					// 렌더링된 [[위키링크]]·외부 URL·태그 클릭 및 호버 미리보기 바인딩
					bindContainerLinkEvents(el, app, {
						sourcePath: path,
						hoverSource,
					});
				}
				untrack(() => onRendered?.(el));
			})
			.catch(() => {
				// 비동기 렌더링 중 취소되거나 실패한 경우 기존 미리보기 상태 유지
			});

		return () => {
			cancelled = true;
			comp.unload();
		};
	});

	// 커스텀 클릭 위임 핸들러 등록·해제
	$effect(() => {
		const el = containerEl;
		const handler = onClick;
		if (!el || !handler) return;
		el.addEventListener("click", handler);
		return () => {
			el.removeEventListener("click", handler);
		};
	});
</script>

<div class={`markdown-rendered ${className}`.trim()} bind:this={containerEl}></div>
