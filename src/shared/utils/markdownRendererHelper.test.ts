import { describe, it, expect, vi, beforeEach } from 'vitest';
import { App, MarkdownRenderer, Keymap } from 'obsidian';
import {
	resolveLinkTarget,
	bindContainerLinkEvents,
	renderMessageContent,
	extractCodeBlockLanguage,
	formatFencedCodeBlock,
	injectCodeBlockInsertButtons,
} from './markdownRendererHelper';

describe('markdownRendererHelper', () => {
	let mockApp: App;

	beforeEach(() => {
		vi.clearAllMocks();
		mockApp = new App();
		// Set up mock vault adapter basePath
		(mockApp.vault.adapter as unknown as { getBasePath: () => string }).getBasePath = vi
			.fn()
			.mockReturnValue('/Users/haein/Documents/Vault');
	});

	describe('resolveLinkTarget', () => {
		it('해시태그 링크를 올바르게 태그 타입으로 분류한다', () => {
			const res1 = resolveLinkTarget('#세계관', null, mockApp);
			expect(res1).toEqual({ type: 'tag', target: '세계관' });

			const res2 = resolveLinkTarget('', '#요리', mockApp);
			expect(res2).toEqual({ type: 'tag', target: '요리' });
		});

		it('외부 웹 URL(http, https, mailto)을 올바르게 외부 링크로 분류한다', () => {
			const res1 = resolveLinkTarget('https://obsidian.md', null, mockApp);
			expect(res1).toEqual({ type: 'external', target: 'https://obsidian.md' });

			const res2 = resolveLinkTarget('http://example.com', null, mockApp);
			expect(res2).toEqual({ type: 'external', target: 'http://example.com' });

			const res3 = resolveLinkTarget('mailto:user@example.com', null, mockApp);
			expect(res3).toEqual({ type: 'external', target: 'mailto:user@example.com' });
		});

		it('file:// 볼트 내 절대 경로를 볼트 상대 경로로 변환한다', () => {
			const rawHref = 'file:///Users/haein/Documents/Vault/01_%EC%84%B8%EA%B3%84%EA%B4%80/%EC%84%B8%EA%B3%84%EA%B4%80_%EA%B8%B0%EB%B3%B8.md';
			const res = resolveLinkTarget(rawHref, null, mockApp);
			expect(res).toEqual({
				type: 'internal',
				target: '01_세계관/세계관_기본.md',
			});
		});

		it('내부 위키링크(data-href)를 정상 파싱한다', () => {
			const res = resolveLinkTarget('세계관_기본', '세계관_기본', mockApp);
			expect(res).toEqual({
				type: 'internal',
				target: '세계관_기본',
			});
		});

		it('상대 마크다운 파일 경로를 정상 파싱한다', () => {
			const res = resolveLinkTarget('dump1/Art/Painting/note.md', null, mockApp);
			expect(res).toEqual({
				type: 'internal',
				target: 'dump1/Art/Painting/note.md',
			});
		});
	});

	describe('bindContainerLinkEvents', () => {
		it('내부 링크 일반 클릭 시 openLinkText(..., "", false)를 호출한다', () => {
			const container = document.createElement('div');
			const link = document.createElement('a');
			link.setAttribute('href', 'file:///Users/haein/Documents/Vault/01_세계관/세계관_기본.md');
			link.textContent = '세계관_기본.md';
			container.appendChild(link);

			bindContainerLinkEvents(container, mockApp);

			const event = new MouseEvent('click', { bubbles: true, cancelable: true });
			link.dispatchEvent(event);

			expect(mockApp.workspace.openLinkText).toHaveBeenCalledWith(
				'01_세계관/세계관_기본.md',
				'',
				false,
			);
		});

		it('Cmd/Ctrl 클릭 시 새 탭("tab")으로 문서를 연다', () => {
			const container = document.createElement('div');
			const link = document.createElement('a');
			link.setAttribute('data-href', '세계관_기본');
			container.appendChild(link);

			bindContainerLinkEvents(container, mockApp);

			(Keymap.isModEvent as unknown as ReturnType<typeof vi.fn>).mockReturnValueOnce(true);

			const event = new MouseEvent('click', { bubbles: true, cancelable: true, metaKey: true });
			link.dispatchEvent(event);

			expect(mockApp.workspace.openLinkText).toHaveBeenCalledWith(
				'세계관_기본',
				'',
				'tab',
			);
		});

		it('외부 링크 클릭 시 window.open을 호출한다', () => {
			const container = document.createElement('div');
			const link = document.createElement('a');
			link.setAttribute('href', 'https://github.com');
			container.appendChild(link);

			bindContainerLinkEvents(container, mockApp);

			const spyOpen = vi.spyOn(window, 'open').mockImplementation(() => null);

			const event = new MouseEvent('click', { bubbles: true, cancelable: true });
			link.dispatchEvent(event);

			expect(spyOpen).toHaveBeenCalledWith('https://github.com', '_blank');
			spyOpen.mockRestore();
		});

		it('태그 클릭 시 openTagSearch를 통해 검색 탭을 연다', () => {
			const container = document.createElement('div');
			const link = document.createElement('a');
			link.className = 'tag';
			link.setAttribute('href', '#세계관');
			container.appendChild(link);

			const mockSearchLeaf = {
				view: { setQuery: vi.fn() },
			};
			(mockApp.workspace.getLeavesOfType as unknown as ReturnType<typeof vi.fn>).mockReturnValue([mockSearchLeaf]);

			bindContainerLinkEvents(container, mockApp);

			const event = new MouseEvent('click', { bubbles: true, cancelable: true });
			link.dispatchEvent(event);

			expect(mockSearchLeaf.view.setQuery).toHaveBeenCalledWith('tag:#세계관');
			expect(mockApp.workspace.revealLeaf).toHaveBeenCalledWith(mockSearchLeaf);
		});

		it('내부 링크 마우스오버 시 hover-link 이벤트를 트리거한다', () => {
			const container = document.createElement('div');
			const link = document.createElement('a');
			link.className = 'internal-link';
			link.setAttribute('data-href', '요리_기초');
			container.appendChild(link);

			bindContainerLinkEvents(container, mockApp);

			const event = new MouseEvent('mouseover', { bubbles: true, cancelable: true });
			link.dispatchEvent(event);

			expect(mockApp.workspace.trigger).toHaveBeenCalledWith('hover-link', {
				event,
				source: 'lumina-chat',
				hoverParent: container,
				targetEl: link,
				linktext: '요리_기초',
				sourcePath: '',
			});
		});

		it('sourcePath와 hoverSource 옵션을 전달하고 재바인딩 시 최신 sourcePath로 갱신한다', () => {
			const container = document.createElement('div');
			const link = document.createElement('a');
			link.className = 'internal-link';
			link.setAttribute('data-href', '2026-12-25');
			container.appendChild(link);

			bindContainerLinkEvents(container, mockApp, {
				sourcePath: 'Daily/2026-12-24.md',
				hoverSource: 'lumina-daily-hub',
			});

			link.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
			expect(mockApp.workspace.openLinkText).toHaveBeenCalledWith(
				'2026-12-25',
				'Daily/2026-12-24.md',
				false,
			);

			// 동일 컨테이너 재바인딩 시 리스너 중복 등록 없이 최신 sourcePath/hoverSource만 갱신
			vi.mocked(mockApp.workspace.openLinkText).mockClear();
			bindContainerLinkEvents(container, mockApp, {
				sourcePath: 'Reviews/Weekly.md',
				hoverSource: 'lumina-daily-hub',
			});

			link.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
			expect(mockApp.workspace.openLinkText).toHaveBeenCalledTimes(1);
			expect(mockApp.workspace.openLinkText).toHaveBeenCalledWith(
				'2026-12-25',
				'Reviews/Weekly.md',
				false,
			);

			const hoverEvent = new MouseEvent('mouseover', { bubbles: true, cancelable: true });
			link.dispatchEvent(hoverEvent);
			expect(mockApp.workspace.trigger).toHaveBeenCalledWith('hover-link', {
				event: hoverEvent,
				source: 'lumina-daily-hub',
				hoverParent: container,
				targetEl: link,
				linktext: '2026-12-25',
				sourcePath: 'Reviews/Weekly.md',
			});
		});
	});

	describe('renderMessageContent', () => {
		it('스트리밍 중에는 텍스트로만 렌더링한다', () => {
			const el = document.createElement('div');
			const compRef = { current: null };

			renderMessageContent(el, compRef, mockApp, '스트리밍 중...', true, 'assistant');

			expect(el.textContent).toBe('스트리밍 중...');
			expect(MarkdownRenderer.render).not.toHaveBeenCalled();
		});

		it('스트리밍이 완료된 assistant 메시지는 MarkdownRenderer를 호출한다', async () => {
			const el = document.createElement('div');
			const compRef = { current: null };
			(MarkdownRenderer.render as unknown as ReturnType<typeof vi.fn>).mockResolvedValue(undefined);

			renderMessageContent(el, compRef, mockApp, '완료된 마크다운', false, 'assistant');

			expect(MarkdownRenderer.render).toHaveBeenCalledWith(
				mockApp,
				'완료된 마크다운',
				el,
				'',
				expect.anything(),
			);
		});

		it('onInsertCode 옵션이 주어지면 렌더링 완료 후 코드 블록 삽입 버튼을 주입한다', async () => {
			const el = document.createElement('div');
			const compRef = { current: null };
			const onInsertCode = vi.fn();

			(MarkdownRenderer.render as unknown as ReturnType<typeof vi.fn>).mockImplementation(
				async (_app: App, _md: string, targetEl: HTMLElement) => {
					const pre = document.createElement('pre');
					const code = document.createElement('code');
					code.className = 'language-ts';
					code.textContent = 'const x = 1;\n';
					pre.appendChild(code);
					targetEl.appendChild(pre);
				},
			);

			renderMessageContent(el, compRef, mockApp, '```ts\nconst x = 1;\n```', false, 'assistant', {
				onInsertCode,
				insertCodeLabel: 'Insert code',
			});

			await Promise.resolve();
			await Promise.resolve();

			const btn = el.querySelector('.lumina-code-insert-btn') as HTMLButtonElement | null;
			expect(btn).not.toBeNull();
			btn?.click();
			expect(onInsertCode).toHaveBeenCalledWith('```ts\nconst x = 1;\n```');
		});
	});

	describe('코드 블록 포맷팅 및 삽입 버튼 주입', () => {
		it('extractCodeBlockLanguage는 language-xxx 클래스에서 언어를 추출한다', () => {
			const codeEl = document.createElement('code');
			codeEl.className = 'is-loaded language-python';
			expect(extractCodeBlockLanguage(codeEl)).toBe('python');

			const plainCodeEl = document.createElement('code');
			expect(extractCodeBlockLanguage(plainCodeEl)).toBe('');
		});

		it('formatFencedCodeBlock은 언어 태그를 포함하고 내부 백틱 중첩 시 펜스 길이를 늘린다', () => {
			expect(formatFencedCodeBlock('console.log(1);\n', 'javascript')).toBe(
				'```javascript\nconsole.log(1);\n```',
			);
			expect(formatFencedCodeBlock('plain text')).toBe('```\nplain text\n```');
			expect(formatFencedCodeBlock('```ts\nconst a = 1;\n```', 'markdown')).toBe(
				'````markdown\n```ts\nconst a = 1;\n```\n````',
			);
		});

		it('injectCodeBlockInsertButtons는 code가 있는 pre에만 버튼을 한 번씩 주입한다', () => {
			const container = document.createElement('div');
			const preWithCode = document.createElement('pre');
			const codeEl = document.createElement('code');
			codeEl.className = 'language-bash';
			codeEl.textContent = 'echo hi\n';
			preWithCode.appendChild(codeEl);

			const preWithoutCode = document.createElement('pre');
			preWithoutCode.className = 'mermaid';

			container.appendChild(preWithCode);
			container.appendChild(preWithoutCode);

			const onInsertCode = vi.fn();
			injectCodeBlockInsertButtons(container, onInsertCode, 'Insert code block');
			injectCodeBlockInsertButtons(container, onInsertCode, 'Insert code block');

			expect(preWithCode.querySelectorAll('.lumina-code-insert-btn').length).toBe(1);
			expect(preWithoutCode.querySelectorAll('.lumina-code-insert-btn').length).toBe(0);

			const btn = preWithCode.querySelector('.lumina-code-insert-btn') as HTMLButtonElement;
			expect(btn.getAttribute('aria-label')).toBe('Insert code block');
			btn.click();
			expect(onInsertCode).toHaveBeenCalledWith('```bash\necho hi\n```');
		});
	});
});
