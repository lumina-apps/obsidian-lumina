import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { requestUrl, type RequestUrlResponse, type RequestUrlResponsePromise } from 'obsidian';
import { t } from '../../../shared/locales/helpers';
import {
	CaptureAbortError,
	detectUrlSourceType,
	parseUrlLines,
	requestUrlWithAbort,
	validateExternalUrl,
} from '../extractors/sourceDetector';

function toRequestUrlPromise(promise: Promise<RequestUrlResponse>): RequestUrlResponsePromise {
	const arrayBuffer = promise.then((r) => r.arrayBuffer);
	const json = promise.then((r) => r.json);
	const text = promise.then((r) => r.text);
	arrayBuffer.catch(() => {});
	json.catch(() => {});
	text.catch(() => {});
	return Object.assign(promise, {
		arrayBuffer,
		json,
		text,
	});
}

describe('sourceDetector', () => {
	beforeEach(() => {
		vi.mocked(requestUrl).mockReset();
	});

	afterEach(() => {
		vi.useRealTimers();
		vi.restoreAllMocks();
	});

	describe('validateExternalUrl & SSRF 차단', () => {
		it('http/https 공개 URL은 허용하고 비-HTTP 스킴 및 사설망/루프백 호스트는 차단한다', () => {
			expect(validateExternalUrl('https://example.com/article').valid).toBe(true);
			expect(validateExternalUrl('http://blog.example.org/post?id=1').valid).toBe(true);
			expect(validateExternalUrl('https://fda.gov/drugs/news').valid).toBe(true);
			expect(validateExternalUrl('https://fdic.gov/resources').valid).toBe(true);
			expect(validateExternalUrl('https://fc2.com/entry').valid).toBe(true);

			expect(validateExternalUrl('').valid).toBe(false);
			expect(validateExternalUrl('not-a-url').valid).toBe(false);
			expect(validateExternalUrl('file:///etc/passwd').valid).toBe(false);
			expect(validateExternalUrl('javascript:alert(1)').valid).toBe(false);
			expect(validateExternalUrl('http://localhost:3000/api').valid).toBe(false);
			expect(validateExternalUrl('http://127.0.0.1:8080').valid).toBe(false);
			expect(validateExternalUrl('http://10.0.0.5/internal').valid).toBe(false);
			expect(validateExternalUrl('http://172.16.0.1/admin').valid).toBe(false);
			expect(validateExternalUrl('http://192.168.1.10/').valid).toBe(false);
			expect(validateExternalUrl('http://169.254.169.254/latest/meta-data/').valid).toBe(false);
			expect(validateExternalUrl('http://[::1]:8000').valid).toBe(false);
			expect(validateExternalUrl('http://[fc00::1]/ula').valid).toBe(false);
			expect(validateExternalUrl('http://[fd12:3456::1]/ula').valid).toBe(false);
			expect(validateExternalUrl('http://[::ffff:127.0.0.1]/secret').valid).toBe(false);
			expect(validateExternalUrl('http://[::ffff:7f00:1]/secret').valid).toBe(false);
		});
	});

	describe('detectUrlSourceType', () => {
		it('다양한 YouTube URL 형식에서 videoId를 추출한다', () => {
			const watch = detectUrlSourceType('https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=42s');
			expect(watch.kind).toBe('youtube');
			expect(watch.videoId).toBe('dQw4w9WgXcQ');

			const short = detectUrlSourceType('https://youtu.be/dQw4w9WgXcQ?si=abc');
			expect(short.kind).toBe('youtube');
			expect(short.videoId).toBe('dQw4w9WgXcQ');

			const shorts = detectUrlSourceType('https://www.youtube.com/shorts/dQw4w9WgXcQ');
			expect(shorts.kind).toBe('youtube');
			expect(shorts.videoId).toBe('dQw4w9WgXcQ');

			const live = detectUrlSourceType('https://youtube.com/live/dQw4w9WgXcQ');
			expect(live.kind).toBe('youtube');
			expect(live.videoId).toBe('dQw4w9WgXcQ');
		});

		it('YouTube 재생목록 URL과 일반 웹페이지를 구분한다', () => {
			const playlist = detectUrlSourceType('https://www.youtube.com/playlist?list=PL123456');
			expect(playlist.kind).toBe('youtube-playlist');
			expect(playlist.playlistId).toBe('PL123456');

			const web = detectUrlSourceType('https://docs.obsidian.md/Home');
			expect(web.kind).toBe('web');
		});

		it('parseUrlLines는 빈 줄과 공백을 정리해 반환한다', () => {
			expect(parseUrlLines('  https://a.com  \n\n  https://b.com\r\n')).toEqual([
				'https://a.com',
				'https://b.com',
			]);
		});
	});

	describe('requestUrlWithAbort', () => {
		it('AbortSignal 취소 시 CaptureAbortError로 즉시 종료하고 지연 reject에도 UnhandledRejection이 발생하지 않는다', async () => {
			let rejectBg: (err: Error) => void = () => {};
			vi.mocked(requestUrl).mockImplementation(() => {
				const p = new Promise<RequestUrlResponse>((_, reject) => {
					rejectBg = reject;
				});
				p.catch(() => {});
				return toRequestUrlPromise(p);
			});

			const ac = new AbortController();
			const promise = requestUrlWithAbort({ url: 'https://example.com' }, ac.signal, 10000);
			ac.abort();

			await expect(promise).rejects.toBeInstanceOf(CaptureAbortError);
			// 취소 이후 백그라운드 요청이 실패하더라도 unhandled rejection이 나지 않아야 함
			rejectBg(new Error('late network error'));
			await Promise.resolve();
		});

		it('타임아웃 초과 시 오류를 반환한다', async () => {
			vi.useFakeTimers();
			vi.mocked(requestUrl).mockImplementation(() =>
				toRequestUrlPromise(new Promise<RequestUrlResponse>(() => {})),
			);

			const promise = requestUrlWithAbort({ url: 'https://example.com' }, undefined, 1000);
			const caught = promise.catch((e: unknown) => e);
			await vi.advanceTimersByTimeAsync(1100);

			const err = await caught;
			expect(err).toBeInstanceOf(Error);
			expect((err as Error).message).toBe(t('sourceCapture.errors.requestTimeout', { seconds: 1 }));
		});
	});
});
