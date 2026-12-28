import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';
import { MarkdownRenderer, type App } from 'obsidian';
import * as markdownRendererHelper from '../utils/markdownRendererHelper';
import MarkdownPreview from './MarkdownPreview.svelte';

describe('MarkdownPreview', () => {
	let container: HTMLDivElement;

	beforeEach(() => {
		container = document.createElement('div');
		document.body.appendChild(container);
		vi.clearAllMocks();
	});

	afterEach(() => {
		container.remove();
		vi.restoreAllMocks();
	});

	async function flushAsyncRender(): Promise<void> {
		await Promise.resolve();
		await Promise.resolve();
		flushSync();
	}

	it('기본값(bindLinks=true)으로 렌더 후 bindContainerLinkEvents와 onRendered를 호출한다', async () => {
		const bindSpy = vi
			.spyOn(markdownRendererHelper, 'bindContainerLinkEvents')
			.mockImplementation(() => undefined);
		const renderSpy = vi
			.spyOn(MarkdownRenderer, 'render')
			.mockImplementation(async (_app, markdown, el) => {
				const p = document.createElement('p');
				p.textContent = markdown;
				el.appendChild(p);
			});
		const onRendered = vi.fn();

		const app = {} as App;
		const comp = mount(MarkdownPreview, {
			target: container,
			props: {
				app,
				markdown: 'hello',
				sourcePath: 'notes/a.md',
				className: 'custom-preview',
				hoverSource: 'lumina-test',
				onRendered,
			},
		});

		await flushAsyncRender();

		const el = container.querySelector('.custom-preview') as HTMLElement | null;
		expect(el).not.toBeNull();
		expect(el?.textContent).toBe('hello');
		expect(renderSpy).toHaveBeenCalledTimes(1);
		expect(bindSpy).toHaveBeenCalledWith(el, app, {
			sourcePath: 'notes/a.md',
			hoverSource: 'lumina-test',
		});
		expect(onRendered).toHaveBeenCalledWith(el);

		void unmount(comp);
	});

	it('bindLinks=false이면 bindContainerLinkEvents를 호출하지 않고 onClick을 위임한다', async () => {
		const bindSpy = vi
			.spyOn(markdownRendererHelper, 'bindContainerLinkEvents')
			.mockImplementation(() => undefined);
		vi.spyOn(MarkdownRenderer, 'render').mockImplementation(async (_app, _markdown, el) => {
			const btn = document.createElement('button');
			btn.textContent = '[1]';
			el.appendChild(btn);
		});
		const onClick = vi.fn();
		const onRendered = vi.fn();

		const comp = mount(MarkdownPreview, {
			target: container,
			props: {
				app: {} as App,
				markdown: 'cite [1]',
				bindLinks: false,
				onRendered,
				onClick,
			},
		});

		await flushAsyncRender();

		expect(bindSpy).not.toHaveBeenCalled();
		expect(onRendered).toHaveBeenCalledTimes(1);

		const btn = container.querySelector('button');
		btn?.click();
		expect(onClick).toHaveBeenCalledTimes(1);

		void unmount(comp);
	});

	it('renderKey가 변경되면 동일 markdown이어도 다시 렌더링한다', async () => {
		const renderSpy = vi
			.spyOn(MarkdownRenderer, 'render')
			.mockImplementation(async (_app, markdown, el) => {
				el.textContent = markdown;
			});
		const onRendered = vi.fn();

		const comp = mount(MarkdownPreview, {
			target: container,
			props: {
				app: {} as App,
				markdown: 'same text',
				renderKey: { a: 1 },
				onRendered,
			},
		});
		await flushAsyncRender();
		expect(renderSpy).toHaveBeenCalledTimes(1);
		expect(onRendered).toHaveBeenCalledTimes(1);

		void unmount(comp);
		const comp2 = mount(MarkdownPreview, {
			target: container,
			props: {
				app: {} as App,
				markdown: 'same text',
				renderKey: { a: 2 },
				onRendered,
			},
		});
		await flushAsyncRender();
		expect(renderSpy).toHaveBeenCalledTimes(2);
		expect(onRendered).toHaveBeenCalledTimes(2);

		void unmount(comp2);
	});

	it('markdown이 비어 있으면 내용을 비우고 onRendered를 호출한다', async () => {
		const renderSpy = vi.spyOn(MarkdownRenderer, 'render');
		const onRendered = vi.fn();

		const comp = mount(MarkdownPreview, {
			target: container,
			props: {
				app: {} as App,
				markdown: '',
				onRendered,
			},
		});
		flushSync();

		expect(renderSpy).not.toHaveBeenCalled();
		expect(onRendered).toHaveBeenCalledTimes(1);
		expect(container.querySelector('.markdown-rendered')?.childNodes.length).toBe(0);

		void unmount(comp);
	});
});
