import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { requestUrl, type RequestUrlResponse, type RequestUrlResponsePromise } from 'obsidian';
import {
	YouTubeCaptionFetchError,
	clearYouTubeExtractorCache,
	extractPlayerResponseFromHtml,
	extractPlaylistVideosFromHtml,
	extractYouTubeTranscript,
	fetchYouTubePlaylistVideos,
	formatTimestampSec,
	formatCaptionTrackKey,
	hasUsableVideoDescription,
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

	it('Watch HTML과 InnerTube 모두 429로 실패 시 oEmbed 메타 폴백과 fetch-error 상태를 반환한다', async () => {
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
		expect(prefetched.metadata.fallbackReason).toBe('fetch-error');
		expect(prefetched.metadata.fallbackHttpStatus).toBe(429);
	});

	it('정상 응답(200 OK)인데 자막 트랙이 비어 있으면 no-captions와 정제된 shortDescription을 반환한다', async () => {
		const playerObj = {
			playabilityStatus: { status: 'OK' },
			videoDetails: {
				videoId: 'desc1234567',
				title: 'Video Without Captions',
				author: 'Creator Y',
				lengthSeconds: '420',
				shortDescription:
					'00:00 Intro\r\n\r\n\r\nThis lecture explains how transformers attend across long documents.\nhttps://example.com/slides',
			},
		};
		const watchHtml = `<html><script>var ytInitialPlayerResponse = ${JSON.stringify(playerObj)};</script></html>`;

		vi.mocked(requestUrl).mockImplementation((param) => {
			const url = typeof param === 'string' ? param : param.url;
			if (url.includes('/watch')) return toRequestUrlPromise(Promise.resolve(makeResponse(200, watchHtml)));
			if (url.includes('/youtubei/v1/player')) {
				return toRequestUrlPromise(Promise.resolve(makeResponse(200, JSON.stringify(playerObj))));
			}
			return toRequestUrlPromise(Promise.resolve(makeResponse(404, '')));
		});

		const prefetched = await prefetchYouTubeMeta('desc1234567');
		expect(prefetched.hasCaptions).toBe(false);
		expect(prefetched.metadata.fallbackReason).toBe('no-captions');
		expect(prefetched.metadata.fallbackHttpStatus).toBeUndefined();
		expect(prefetched.metadata.description).toBe(
			'00:00 Intro\n\nThis lecture explains how transformers attend across long documents.\nhttps://example.com/slides',
		);
	});

	it('hasUsableVideoDescription는 URL·해시태그를 제외한 실질 설명 길이(150자 이상)를 기준으로 판별한다', () => {
		expect(hasUsableVideoDescription(undefined)).toBe(false);
		expect(hasUsableVideoDescription('https://example.com/link #obsidian #ai')).toBe(false);
		expect(
			hasUsableVideoDescription('구독과 좋아요 알림 설정 부탁드립니다! 관련 링크는 아래를 확인하세요.'),
		).toBe(false);
		expect(
			hasUsableVideoDescription(
				'00:00 Introduction and motivation\n03:45 Architecture overview comparing vector retrieval with BM25 lexical scoring in local-first note apps\n12:20 Benchmark results across 10,000 markdown notes and practical tuning tips for chunk sizing.',
			),
		).toBe(true);
	});

	it('extractYouTubeTranscript는 자막 URL HTTP 오류 시 상태 코드를 담은 YouTubeCaptionFetchError를 던진다', async () => {
		const playerObj = {
			videoDetails: {
				videoId: 'err42912345',
				title: 'Rate Limited Caption Video',
				lengthSeconds: '120',
			},
			captions: {
				playerCaptionsTracklistRenderer: {
					captionTracks: [
						{
							baseUrl: 'https://www.youtube.com/api/timedtext?v=err42912345&lang=en',
							languageCode: 'en',
							name: { simpleText: 'English' },
						},
					],
				},
			},
		};
		const watchHtml = `<html><script>var ytInitialPlayerResponse = ${JSON.stringify(playerObj)};</script></html>`;

		vi.mocked(requestUrl).mockImplementation((param) => {
			const url = typeof param === 'string' ? param : param.url;
			if (url.includes('/watch')) return toRequestUrlPromise(Promise.resolve(makeResponse(200, watchHtml)));
			if (url.includes('timedtext')) return toRequestUrlPromise(Promise.resolve(makeResponse(429, 'Too Many Requests')));
			return toRequestUrlPromise(Promise.resolve(makeResponse(404, '')));
		});

		let caught: unknown;
		try {
			await extractYouTubeTranscript('err42912345');
		} catch (err) {
			caught = err;
		}
		expect(caught).toBeInstanceOf(YouTubeCaptionFetchError);
		expect((caught as YouTubeCaptionFetchError).status).toBe(429);
	});

	it('Watch HTML 자막 URL이 HTTP 200 빈 본문을 반환하면 InnerTube ANDROID 트랙으로 폴백해 실제 자막을 구제한다', async () => {
		const watchPlayerObj = {
			videoDetails: {
				videoId: 'empty200abc',
				title: 'Watch Empty Body Video',
				lengthSeconds: '180',
			},
			captions: {
				playerCaptionsTracklistRenderer: {
					captionTracks: [
						{
							baseUrl: 'https://www.youtube.com/api/timedtext?v=empty200abc&source=web',
							languageCode: 'en',
							name: { simpleText: 'English' },
						},
					],
				},
			},
		};
		const androidPlayerObj = {
			videoDetails: {
				videoId: 'empty200abc',
				title: 'Watch Empty Body Video',
				lengthSeconds: '180',
			},
			captions: {
				playerCaptionsTracklistRenderer: {
					captionTracks: [
						{
							baseUrl: 'https://www.youtube.com/api/timedtext?v=empty200abc&source=android',
							languageCode: 'en',
							name: { simpleText: 'English' },
						},
					],
				},
			},
		};
		const watchHtml = `<html><script>var ytInitialPlayerResponse = ${JSON.stringify(watchPlayerObj)};</script></html>`;

		vi.mocked(requestUrl).mockImplementation((param) => {
			const url = typeof param === 'string' ? param : param.url;
			if (url.includes('/watch')) return toRequestUrlPromise(Promise.resolve(makeResponse(200, watchHtml)));
			if (url.includes('source=web')) return toRequestUrlPromise(Promise.resolve(makeResponse(200, '')));
			if (url.includes('/youtubei/v1/player')) {
				return toRequestUrlPromise(Promise.resolve(makeResponse(200, JSON.stringify(androidPlayerObj))));
			}
			if (url.includes('source=android')) {
				return toRequestUrlPromise(
					Promise.resolve(
						makeResponse(200, '<transcript><text start="5" dur="3">Rescued via Android</text></transcript>'),
					),
				);
			}
			return toRequestUrlPromise(Promise.resolve(makeResponse(404, '')));
		});

		const extracted = await extractYouTubeTranscript('empty200abc');
		expect(extracted.formattedText).toBe('[00:05] Rescued via Android');
	});

	it('Watch HTML과 InnerTube 자막 URL이 모두 HTTP 200 빈 본문이면 HTTP 200 오류를 던지지 않고 빈 자막을 반환한다', async () => {
		const playerObj = {
			videoDetails: {
				videoId: 'allEmpty200',
				title: 'All Empty 200 Video',
				lengthSeconds: '100',
			},
			captions: {
				playerCaptionsTracklistRenderer: {
					captionTracks: [
						{
							baseUrl: 'https://www.youtube.com/api/timedtext?v=allEmpty200&lang=en',
							languageCode: 'en',
							name: { simpleText: 'English' },
						},
					],
				},
			},
		};
		const watchHtml = `<html><script>var ytInitialPlayerResponse = ${JSON.stringify(playerObj)};</script></html>`;

		vi.mocked(requestUrl).mockImplementation((param) => {
			const url = typeof param === 'string' ? param : param.url;
			if (url.includes('/watch')) return toRequestUrlPromise(Promise.resolve(makeResponse(200, watchHtml)));
			if (url.includes('/youtubei/v1/player')) {
				return toRequestUrlPromise(Promise.resolve(makeResponse(200, JSON.stringify(playerObj))));
			}
			if (url.includes('timedtext')) return toRequestUrlPromise(Promise.resolve(makeResponse(200, '')));
			return toRequestUrlPromise(Promise.resolve(makeResponse(404, '')));
		});

		const extracted = await extractYouTubeTranscript('allEmpty200');
		expect(extracted.segments).toEqual([]);
		expect(extracted.formattedText).toBe('');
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
