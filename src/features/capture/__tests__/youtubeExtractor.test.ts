import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { requestUrl, type RequestUrlResponse, type RequestUrlResponsePromise } from 'obsidian';
import {
	clearYouTubeExtractorCache,
	extractPlayerResponseFromHtml,
	extractPlaylistVideosFromHtml,
	extractYouTubeTranscript,
	fetchYouTubePlaylistVideos,
	formatTimestampSec,
	formatCaptionTrackKey,
	parseYouTubeCaptionPayload,
	prefetchYouTubeMeta,
	selectBestCaptionTrack,
} from '../extractors/youtubeExtractor';
import { findBalancedJsonEnd } from '../extractors/youtubeCaptionParser';

function toRequestUrlPromise(promise: Promise<RequestUrlResponse>): RequestUrlResponsePromise {
	return Object.assign(promise, {
		arrayBuffer: promise.then((r) => r.arrayBuffer),
		json: promise.then((r) => r.json),
		text: promise.then((r) => r.text),
	});
}

function makeResponse(status: number, text: string): RequestUrlResponse {
	return {
		status,
		headers: {},
		text,
		arrayBuffer: new ArrayBuffer(0),
		json: (() => {
			try {
				return JSON.parse(text);
			} catch {
				return {};
			}
		})(),
	};
}

describe('youtubeExtractor', () => {
	beforeEach(() => {
		clearYouTubeExtractorCache();
		vi.mocked(requestUrl).mockReset();
	});

	afterEach(() => {
		clearYouTubeExtractorCache();
		vi.restoreAllMocks();
	});

	it('Watch HTML에서 ytInitialPlayerResponse를 파싱하고 세션 캐시로 중복 요청을 방지한다', async () => {
		const playerObj = {
			videoDetails: {
				videoId: 'abc12345678',
				title: 'Attention Is All You Need',
				author: 'Deep Learning Lab',
				lengthSeconds: '900',
			},
			captions: {
				playerCaptionsTracklistRenderer: {
					captionTracks: [
						{
							baseUrl: 'https://www.youtube.com/api/timedtext?v=abc12345678&lang=en',
							languageCode: 'en',
							kind: 'asr',
							name: { simpleText: 'English (auto)' },
						},
						{
							baseUrl: 'https://www.youtube.com/api/timedtext?v=abc12345678&lang=ko',
							languageCode: 'ko',
							name: { simpleText: '한국어' },
						},
					],
				},
			},
		};
		const watchHtml = `<html><script>var ytInitialPlayerResponse = ${JSON.stringify(playerObj)};</script></html>`;
		const captionXml = '<transcript><text start="12.4" dur="3.1">Hello &amp; welcome</text><text start="65" dur="4">Second line</text></transcript>';

		vi.mocked(requestUrl).mockImplementation((param) => {
			const url = typeof param === 'string' ? param : param.url;
			if (url.includes('/watch')) return toRequestUrlPromise(Promise.resolve(makeResponse(200, watchHtml)));
			if (url.includes('timedtext')) return toRequestUrlPromise(Promise.resolve(makeResponse(200, captionXml)));
			return toRequestUrlPromise(Promise.resolve(makeResponse(404, '')));
		});

		const prefetched = await prefetchYouTubeMeta('abc12345678', { preferredLangs: ['ko', 'en'] });
		expect(prefetched.hasCaptions).toBe(true);
		expect(prefetched.metadata.title).toBe('Attention Is All You Need');
		expect(prefetched.metadata.durationSec).toBe(900);
		expect(prefetched.metadata.selectedCaptionLang).toBe('ko:manual');
		expect(requestUrl).toHaveBeenCalledTimes(1);

		// 생성 단계에서 extractYouTubeTranscript 호출 시 watch HTML은 캐시 재사용하고 자막 URL만 1회 호출
		const extracted1 = await extractYouTubeTranscript('abc12345678');
		expect(extracted1.segments).toHaveLength(2);
		expect(extracted1.formattedText).toContain('[00:12] Hello & welcome');
		expect(extracted1.formattedText).toContain('[01:05] Second line');
		expect(requestUrl).toHaveBeenCalledTimes(2);

		// 재요청 시 메타/자막 모두 세션 캐시에서 반환되어 추가 네트워크 호출 0회
		const extracted2 = await extractYouTubeTranscript('abc12345678');
		expect(extracted2.formattedText).toBe(extracted1.formattedText);
		expect(requestUrl).toHaveBeenCalledTimes(2);
	});

	it('Watch HTML 실패 시 InnerTube ANDROID 폴백으로 자막 트랙을 조회한다', async () => {
		const innerTubeRes = {
			videoDetails: {
				videoId: 'xyz98765432',
				title: 'Fallback Lecture',
				author: 'Prof Kim',
				lengthSeconds: '0',
			},
			captions: {
				playerCaptionsTracklistRenderer: {
					captionTracks: [
						{
							baseUrl: 'https://www.youtube.com/api/timedtext?v=xyz98765432&lang=en',
							languageCode: 'en',
							name: { simpleText: 'English' },
						},
					],
				},
			},
		};
		const json3Caption = JSON.stringify({
			events: [{ tStartMs: 120000, dDurationMs: 5000, segs: [{ utf8: 'Segment text' }] }],
		});

		vi.mocked(requestUrl).mockImplementation((param) => {
			const url = typeof param === 'string' ? param : param.url;
			if (url.includes('/watch')) return toRequestUrlPromise(Promise.resolve(makeResponse(429, 'Too Many Requests')));
			if (url.includes('/youtubei/v1/player')) return toRequestUrlPromise(Promise.resolve(makeResponse(200, JSON.stringify(innerTubeRes))));
			if (url.includes('timedtext')) return toRequestUrlPromise(Promise.resolve(makeResponse(200, json3Caption)));
			return toRequestUrlPromise(Promise.resolve(makeResponse(404, '')));
		});

		const extracted = await extractYouTubeTranscript('xyz98765432');
		expect(extracted.meta.title).toBe('Fallback Lecture');
		// lengthSeconds가 0이면 자막 마지막 타임스탬프로 보조 판정
		expect(extracted.effectiveDurationSec).toBe(125);
		expect(extracted.formattedText).toBe('[02:00] Segment text');
	});

	it('Watch HTML과 InnerTube 모두 실패 시 oEmbed 메타 폴백과 수동 입력 안내 상태를 반환한다', async () => {
		vi.mocked(requestUrl).mockImplementation((param) => {
			const url = typeof param === 'string' ? param : param.url;
			if (url.includes('/oembed')) {
				return toRequestUrlPromise(
					Promise.resolve(
						makeResponse(
							200,
							JSON.stringify({ title: 'oEmbed Title', author_name: 'Channel X' }),
						),
					),
				);
			}
			return toRequestUrlPromise(Promise.resolve(makeResponse(429, '')));
		});

		const prefetched = await prefetchYouTubeMeta('noCap123456');
		expect(prefetched.hasCaptions).toBe(false);
		expect(prefetched.metadata.title).toBe('oEmbed Title');
		expect(prefetched.metadata.author).toBe('Channel X');
		expect(prefetched.metadata.fallbackReason).toBe('no-captions');
	});

	it('유틸리티 함수 formatTimestampSec와 parseYouTubeCaptionPayload/extractPlayerResponseFromHtml이 정상 동작한다', () => {
		expect(formatTimestampSec(65)).toBe('01:05');
		expect(formatTimestampSec(3661)).toBe('1:01:01');
		expect(extractPlayerResponseFromHtml('no player here')).toBeNull();
		expect(parseYouTubeCaptionPayload('')).toEqual([]);
	});

	it('재생목록 HTML에서 중복을 제거하고 maxItems 상한까지 영상 목록을 추출한다', async () => {
		const playlistHtml = `<html><script>var ytInitialData = ${JSON.stringify({
			contents: {
				twoColumnBrowseResultsRenderer: {
					playlistVideoListRenderer: {
						contents: [
							{
								playlistVideoRenderer: {
									videoId: 'vid00000001',
									title: { runs: [{ text: 'Part 1: Setup' }] },
									shortBylineText: { runs: [{ text: 'Lab A' }] },
									lengthSeconds: '320',
								},
							},
							{
								playlistVideoRenderer: {
									videoId: 'vid00000001',
									title: { runs: [{ text: 'Duplicate Part 1' }] },
								},
							},
							{
								playlistVideoRenderer: {
									videoId: 'vid00000002',
									title: { simpleText: 'Part 2: Deep Dive' },
									lengthSeconds: '640',
								},
							},
							{
								playlistVideoRenderer: {
									videoId: 'vid00000003',
									title: { runs: [{ text: 'Part 3: Outro' }] },
								},
							},
						],
					},
				},
			},
		})};</script></html>`;

		expect(extractPlaylistVideosFromHtml(playlistHtml, 10)).toHaveLength(3);

		vi.mocked(requestUrl).mockImplementation(() =>
			toRequestUrlPromise(Promise.resolve(makeResponse(200, playlistHtml))),
		);
		const fetched = await fetchYouTubePlaylistVideos('PLtest123', { maxItems: 2 });
		expect(fetched).toEqual([
			{
				videoId: 'vid00000001',
				url: 'https://www.youtube.com/watch?v=vid00000001',
				title: 'Part 1: Setup',
			},
			{
				videoId: 'vid00000002',
				url: 'https://www.youtube.com/watch?v=vid00000002',
				title: 'Part 2: Deep Dive',
			},
		]);
	});

	it('명시적 선택 언어(langCode)가 자동 자막이어도 다른 언어의 수동 자막보다 우선 선택된다', async () => {
		const tracks = [
			{ baseUrl: 'https://example.com/en', code: 'en', name: 'English', isAuto: false },
			{ baseUrl: 'https://example.com/ko', code: 'ko', name: '한국어 (auto)', isAuto: true },
		];
		expect(selectBestCaptionTrack(tracks, ['ko', 'en'])?.code).toBe('en');
		expect(selectBestCaptionTrack(tracks, ['ko', 'en'], 'ko')?.code).toBe('ko');

		const playerObj = {
			videoDetails: {
				videoId: 'auto1234567',
				title: 'Auto KO Test',
				lengthSeconds: '300',
			},
			captions: {
				playerCaptionsTracklistRenderer: {
					captionTracks: [
						{ baseUrl: 'https://www.youtube.com/api/timedtext?v=auto1234567&lang=en', languageCode: 'en', name: { simpleText: 'English' } },
						{ baseUrl: 'https://www.youtube.com/api/timedtext?v=auto1234567&lang=ko', languageCode: 'ko', kind: 'asr', name: { simpleText: '한국어' } },
					],
				},
			},
		};
		const watchHtml = `<html><script>var ytInitialPlayerResponse = ${JSON.stringify(playerObj)};</script></html>`;

		vi.mocked(requestUrl).mockImplementation((param) => {
			const url = typeof param === 'string' ? param : param.url;
			if (url.includes('/watch')) return toRequestUrlPromise(Promise.resolve(makeResponse(200, watchHtml)));
			if (url.includes('lang=ko')) {
				return toRequestUrlPromise(Promise.resolve(makeResponse(200, '<transcript><text start="1" dur="2">한국어 자동자막</text></transcript>')));
			}
			return toRequestUrlPromise(Promise.resolve(makeResponse(200, '<transcript><text start="1" dur="2">English Manual</text></transcript>')));
		});

		const extracted = await extractYouTubeTranscript('auto1234567', { langCode: 'ko' });
		expect(extracted.formattedText).toContain('한국어 자동자막');
	});

	it('동일 언어에 수동·자동 자막이 모두 있을 때 트랙 키(ko:auto vs ko:manual)로 정확히 구분해 선택한다', () => {
		const sameLangTracks = [
			{ baseUrl: 'https://example.com/ko-manual', code: 'ko', name: '한국어', isAuto: false },
			{ baseUrl: 'https://example.com/ko-auto', code: 'ko', name: '한국어 (auto)', isAuto: true },
		];
		expect(selectBestCaptionTrack(sameLangTracks, ['ko'], formatCaptionTrackKey('ko', true))?.isAuto).toBe(true);
		expect(selectBestCaptionTrack(sameLangTracks, ['ko'], formatCaptionTrackKey('ko', false))?.isAuto).toBe(false);
	});

	it('metaCache는 1시간 TTL 만료 후 Watch HTML을 재조회한다', async () => {
		let nowMs = 1_700_000_000_000;
		vi.spyOn(Date, 'now').mockImplementation(() => nowMs);

		const makeWatchHtml = (title: string) =>
			`<html><script>var ytInitialPlayerResponse = ${JSON.stringify({
				videoDetails: { videoId: 'ttl12345678', title, lengthSeconds: '120' },
				captions: {
					playerCaptionsTracklistRenderer: {
						captionTracks: [
							{ baseUrl: 'https://www.youtube.com/api/timedtext?v=ttl12345678&lang=en', languageCode: 'en', name: { simpleText: 'English' } },
						],
					},
				},
			})};</script></html>`;

		let watchCalls = 0;
		vi.mocked(requestUrl).mockImplementation((param) => {
			const url = typeof param === 'string' ? param : param.url;
			if (url.includes('/watch')) {
				watchCalls++;
				return toRequestUrlPromise(
					Promise.resolve(makeResponse(200, makeWatchHtml(watchCalls === 1 ? 'First Title' : 'Refreshed Title'))),
				);
			}
			return toRequestUrlPromise(Promise.resolve(makeResponse(404, '')));
		});

		const first = await prefetchYouTubeMeta('ttl12345678');
		expect(first.metadata.title).toBe('First Title');
		expect(watchCalls).toBe(1);

		// TTL 이내에는 캐시 히트
		nowMs += 30 * 60 * 1000;
		const cached = await prefetchYouTubeMeta('ttl12345678');
		expect(cached.metadata.title).toBe('First Title');
		expect(watchCalls).toBe(1);

		// 1시간 경과 후에는 캐시 만료로 재조회
		nowMs += 31 * 60 * 1000;
		const refreshed = await prefetchYouTubeMeta('ttl12345678');
		expect(refreshed.metadata.title).toBe('Refreshed Title');
		expect(watchCalls).toBe(2);
	});

	it('캐시된 timedtext URL 서명 만료(403) 시 메타 캐시를 무효화하고 1회 재조회 후 자막을 추출한다', async () => {
		const makeWatchHtml = (sig: string) =>
			`<html><script>var ytInitialPlayerResponse = ${JSON.stringify({
				videoDetails: { videoId: 'sig12345678', title: 'Signed Video', lengthSeconds: '180' },
				captions: {
					playerCaptionsTracklistRenderer: {
						captionTracks: [
							{ baseUrl: `https://www.youtube.com/api/timedtext?v=sig12345678&lang=en&sig=${sig}`, languageCode: 'en', name: { simpleText: 'English' } },
						],
					},
				},
			})};</script></html>`;

		let watchCalls = 0;
		vi.mocked(requestUrl).mockImplementation((param) => {
			const url = typeof param === 'string' ? param : param.url;
			if (url.includes('/watch')) {
				watchCalls++;
				return toRequestUrlPromise(
					Promise.resolve(makeResponse(200, makeWatchHtml(watchCalls === 1 ? 'expired' : 'fresh'))),
				);
			}
			if (url.includes('sig=expired')) {
				return toRequestUrlPromise(Promise.resolve(makeResponse(403, 'Forbidden')));
			}
			if (url.includes('sig=fresh')) {
				return toRequestUrlPromise(
					Promise.resolve(makeResponse(200, '<transcript><text start="1" dur="2">Fresh caption</text></transcript>')),
				);
			}
			return toRequestUrlPromise(Promise.resolve(makeResponse(404, '')));
		});

		await prefetchYouTubeMeta('sig12345678');
		expect(watchCalls).toBe(1);

		const extracted = await extractYouTubeTranscript('sig12345678');
		expect(watchCalls).toBe(2);
		expect(extracted.formattedText).toContain('Fresh caption');
	});

	it('oEmbed 빈 트랙 폴백(tracks: [])은 metaCache에 영구 저장하지 않아 다음 재시도 시 정상 조회된다', async () => {
		let failWatch = true;
		const watchHtml = `<html><script>var ytInitialPlayerResponse = ${JSON.stringify({
			videoDetails: { videoId: 'tmp12345678', title: 'Recovered Video', lengthSeconds: '90' },
			captions: {
				playerCaptionsTracklistRenderer: {
					captionTracks: [
						{ baseUrl: 'https://www.youtube.com/api/timedtext?v=tmp12345678&lang=en', languageCode: 'en', name: { simpleText: 'English' } },
					],
				},
			},
		})};</script></html>`;

		vi.mocked(requestUrl).mockImplementation((param) => {
			const url = typeof param === 'string' ? param : param.url;
			if (url.includes('/watch')) {
				return failWatch
					? toRequestUrlPromise(Promise.resolve(makeResponse(429, '')))
					: toRequestUrlPromise(Promise.resolve(makeResponse(200, watchHtml)));
			}
			if (url.includes('/youtubei/v1/player')) {
				return toRequestUrlPromise(Promise.resolve(makeResponse(429, '')));
			}
			if (url.includes('/oembed')) {
				return toRequestUrlPromise(Promise.resolve(makeResponse(200, JSON.stringify({ title: 'oEmbed Fallback' }))));
			}
			return toRequestUrlPromise(Promise.resolve(makeResponse(404, '')));
		});

		const first = await prefetchYouTubeMeta('tmp12345678');
		expect(first.hasCaptions).toBe(false);

		failWatch = false;
		const second = await prefetchYouTubeMeta('tmp12345678');
		expect(second.hasCaptions).toBe(true);
		expect(second.metadata.title).toBe('Recovered Video');
	});

	it('parseYouTubeCaptionPayload는 보충 평면 이모지를 복원하고 범위 초과 코드포인트와 이중 디코딩을 안전하게 처리한다', () => {
		const xml = [
			'<transcript>',
			'<text start="0" dur="2">&#128512; &#x1F680;</text>',
			'<text start="3" dur="2">&amp;lt;script&amp;gt; &#999999999;</text>',
			'</transcript>',
		].join('');
		const segments = parseYouTubeCaptionPayload(xml);
		expect(segments).toHaveLength(2);
		expect(segments[0].text).toBe('😀 🚀');
		expect(segments[1].text).toBe('&lt;script&gt; &#999999999;');
	});

	it('findBalancedJsonEnd는 중첩 중괄호, 이스케이프 따옴표, 미종료 블록을 안전하게 처리한다', () => {
		const sample = 'prefix {"a": {"b": "escaped \\" } \\\\ brace"}, "c": 1} suffix';
		const startIdx = sample.indexOf('{');
		const endIdx = findBalancedJsonEnd(sample, startIdx);
		expect(endIdx).toBeGreaterThan(startIdx);
		expect(JSON.parse(sample.slice(startIdx, endIdx + 1))).toEqual({
			a: { b: 'escaped " } \\ brace' },
			c: 1,
		});

		expect(findBalancedJsonEnd('{"unclosed": { "x": 1 }', 0)).toBe(-1);
		expect(findBalancedJsonEnd('not-json', 0)).toBe(-1);
		expect(findBalancedJsonEnd('{}', -1)).toBe(-1);
	});
});
