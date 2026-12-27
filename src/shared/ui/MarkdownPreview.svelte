<script lang="ts">
	import { Component, MarkdownRenderer, type App } from "obsidian";
	import { bindContainerLinkEvents } from "../utils/markdownRendererHelper";

	let {
		app,
		markdown,
		sourcePath = "",
		className = "",
		hoverSource = "lumina-daily-hub",
	}: {
		app: App;
		markdown: string;
		sourcePath?: string;
		className?: string;
		hoverSource?: string;
	} = $props();

	let containerEl = $state<HTMLDivElement | null>(null);

	$effect(() => {
		const el = containerEl;
		const body = markdown;
		const path = sourcePath;
		if (!el) return;
		if (!body) {
			el.replaceChildren();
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
				// 렌더링된 [[위키링크]]·외부 URL·태그 클릭 및 호버 미리보기 바인딩
				bindContainerLinkEvents(el, app, {
					sourcePath: path,
					hoverSource,
				});
			})
			.catch(() => {
				// 비동기 렌더링 중 취소되거나 실패한 경우 기존 미리보기 상태 유지
			});

		return () => {
			cancelled = true;
			comp.unload();
		};
	});
</script>

<div class={`markdown-rendered ${className}`.trim()} bind:this={containerEl}></div>
