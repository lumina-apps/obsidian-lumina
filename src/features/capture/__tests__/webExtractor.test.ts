import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { htmlToMarkdown, requestUrl, type RequestUrlResponse } from 'obsidian';
import { extractMarkdownFromHtml, fetchAndExtractWebPage } from '../extractors/webExtractor';

function makeResponse(
	status: number,
	text: string,
	headers: Record<string, string> = { 'content-type': 'text/html; charset=utf-8' },
): RequestUrlResponse {
	return {
		status,
		headers,
		text,
		arrayBuffer: new ArrayBuffer(0),
		json: {},
	};
}

describe('webExtractor', () => {
	beforeEach(() => {
		vi.mocked(requestUrl).mockReset();
		vi.mocked(htmlToMarkdown).mockClear();
	});

	afterEach(() => {
		vi.restoreAllMocks();
	});

	it('본문 영역만 정제해 상대 URL을 절대 URL로 보정한 뒤 Obsidian htmlToMarkdown을 호출한다', () => {
		const html = `
			<html>
				<head>
					<title>Raw Title</title>
					<meta property="og:title" content="Deep Dive into Transformers" />
					<meta name="author" content="Jane Doe" />
				</head>
				<body>
					<nav>Top Navigation Links</nav>
					<article>
						<h1>Transformer Guide</h1>
						<p>This is a detailed article explaining self-attention mechanisms and multi-head projections in modern neural architectures.</p>
						<a href="/docs/attention">Read more</a>
						<img src="/images/diagram.png" />
					</article>
					<footer>Copyright 2026</footer>
				</body>
			</html>
		`;

		const result = extractMarkdownFromHtml(html, 'https://example.com/posts/transformers');
		expect(result.ok).toBe(true);
		expect(result.needsManualInput).toBe(false);
		expect(result.metadata.title).toBe('Deep Dive into Transformers');
		expect(result.metadata.author).toBe('Jane Doe');
		expect(htmlToMarkdown).toHaveBeenCalledTimes(1);

		const passedEl = vi.mocked(htmlToMarkdown).mock.calls[0]?.[0] as HTMLElement;
		expect(passedEl.querySelector('a')?.getAttribute('href')).toBe('https://example.com/docs/attention');
		expect(passedEl.querySelector('img')?.getAttribute('src')).toBe('https://example.com/images/diagram.png');
		expect(result.markdownText).not.toContain('Top Navigation Links');
		expect(result.markdownText).not.toContain('Copyright 2026');
	});

	it('403/429 차단 및 빈 SPA 페이지에서는 우회하지 않고 needsManualInput=true 폴백을 반환한다', async () => {
		vi.mocked(requestUrl).mockResolvedValueOnce(makeResponse(403, 'Forbidden'));
		const blocked = await fetchAndExtractWebPage('https://paywall.example.com/article');
		expect(blocked.ok).toBe(false);
		expect(blocked.needsManualInput).toBe(true);
		expect(blocked.metadata.fallbackReason).toBe('blocked-or-paywall');

		vi.mocked(requestUrl).mockResolvedValueOnce(
			makeResponse(200, '<html><body><div id="root">Loading...</div></body></html>'),
		);
		const spa = await fetchAndExtractWebPage('https://spa.example.com/app');
		expect(spa.ok).toBe(false);
		expect(spa.needsManualInput).toBe(true);
		expect(spa.metadata.fallbackReason).toBe('empty-spa');
	});

	it('application/pdf 응답 URL은 pdf-url 폴백으로 안내한다', async () => {
		vi.mocked(requestUrl).mockResolvedValueOnce(
			makeResponse(200, '%PDF-1.7', { 'content-type': 'application/pdf' }),
		);
		const res = await fetchAndExtractWebPage('https://arxiv.org/pdf/1706.03762');
		expect(res.ok).toBe(false);
		expect(res.metadata.fallbackReason).toBe('pdf-url');
	});

	it('image/*나 application/zip 등 비-HTML 바이너리 Content-Type은 DOMParser 전에 수동 폴백으로 차단한다', async () => {
		vi.mocked(requestUrl).mockResolvedValueOnce(
			makeResponse(200, '\u0089PNGbinarydata', { 'content-type': 'image/png' }),
		);
		const imgRes = await fetchAndExtractWebPage('https://example.com/photo.png');
		expect(imgRes.ok).toBe(false);
		expect(imgRes.needsManualInput).toBe(true);
		expect(imgRes.metadata.fallbackReason).toBe('fetch-error');
		expect(imgRes.message).toContain('image/png');
		expect(htmlToMarkdown).not.toHaveBeenCalled();

		vi.mocked(requestUrl).mockResolvedValueOnce(
			makeResponse(200, 'PKzipbinary', { 'content-type': 'application/zip; charset=binary' }),
		);
		const zipRes = await fetchAndExtractWebPage('https://example.com/archive.zip');
		expect(zipRes.ok).toBe(false);
		expect(zipRes.needsManualInput).toBe(true);
		expect(zipRes.message).toContain('application/zip');
		expect(htmlToMarkdown).not.toHaveBeenCalled();
	});

	it('content-type 헤더가 비어 있는 정상 HTML 응답은 차단하지 않고 정상 추출한다', async () => {
		const html = `<html><body><article><p>This response omits content-type header but still contains valid article text exceeding eighty characters easily.</p></article></body></html>`;
		vi.mocked(requestUrl).mockResolvedValueOnce(makeResponse(200, html, {}));

		const res = await fetchAndExtractWebPage('https://example.com/no-header');
		expect(res.ok).toBe(true);
		expect(res.needsManualInput).toBe(false);
		expect(htmlToMarkdown).toHaveBeenCalledTimes(1);
	});

	it('사이트 최상위/래퍼 header는 제거하되 article 내부의 제목·부제용 header는 보존한다', () => {
		const html = `
			<html>
				<body>
					<div id="__next">
						<header>Site Global Navigation Menu</header>
						<article>
							<header>
								<h1>Inside Article Heading</h1>
								<p>This subtitle and lead summary inside article header must be preserved cleanly.</p>
							</header>
							<p>Additional body paragraph text explaining the key takeaways of the post.</p>
						</article>
					</div>
				</body>
			</html>
		`;

		const result = extractMarkdownFromHtml(html, 'https://substack.example.com/p/post');
		expect(result.ok).toBe(true);
		expect(result.markdownText).not.toContain('Site Global Navigation Menu');
		expect(result.markdownText).toContain('Inside Article Heading');
		expect(result.markdownText).toContain('This subtitle and lead summary inside article header');
	});
});
