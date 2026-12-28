import { describe, it, expect, vi, beforeEach } from 'vitest';
import { TFile, type App } from 'obsidian';
import { CaptureQueueService } from './captureQueueService';
import { getCaptureState, patchCaptureState, resetCaptureStore } from '../../../core/store/captureStore';
import {
	resetEntitlementState,
	setEntitlementState,
	setReleasedFeatures,
} from '../../../core/store/entitlementStore';
import { requestProUpgrade } from '../../../shared/utils/proUpgradeModal';
import {
	YouTubeCaptionFetchError,
	extractYouTubeTranscript,
	fetchYouTubePlaylistVideos,
	prefetchYouTubeMeta,
} from '../extractors/youtubeExtractor';
import { fetchAndExtractWebPage } from '../extractors/webExtractor';
import { prefetchPdfSource } from '../extractors/documentExtractor';
import { findExistingCapturedNote } from '../writer/duplicateSourceChecker';
import { CaptureAbortError } from '../extractors/sourceDetector';
import type LuminaPlugin from '../../../main';

vi.mock('../../../shared/utils/proUpgradeModal', () => ({
	requestProUpgrade: vi.fn(),
}));

vi.mock('../extractors/youtubeExtractor', () => {
	class MockYouTubeCaptionFetchError extends Error {
		readonly status: number;
		constructor(status: number) {
			super(`HTTP ${status}`);
			this.name = 'YouTubeCaptionFetchError';
			this.status = status;
		}
	}
	return {
		YouTubeCaptionFetchError: MockYouTubeCaptionFetchError,
		prefetchYouTubeMeta: vi.fn(),
		extractYouTubeTranscript: vi.fn(),
		fetchYouTubePlaylistVideos: vi.fn(),
	};
});

vi.mock('../extractors/webExtractor', () => ({
	fetchAndExtractWebPage: vi.fn(),
}));

vi.mock('../extractors/documentExtractor', async () => {
	const actual = await vi.importActual<typeof import('../extractors/documentExtractor')>('../extractors/documentExtractor');
	return {
		...actual,
		prefetchPdfSource: vi.fn(),
	};
});

vi.mock('../writer/duplicateSourceChecker', async () => {
	const actual = await vi.importActual<typeof import('../writer/duplicateSourceChecker')>('../writer/duplicateSourceChecker');
	return {
		...actual,
		findExistingCapturedNote: vi.fn(() => null),
	};
});

/** 비동기 프리페치가 마이크로태스크로 완료될 때까지 대기 */
async function flushAsync(): Promise<void> {
	for (let i = 0; i < 8; i++) {
		await Promise.resolve();
	}
	await new Promise((r) => setTimeout(r, 0));
}

/** 테스트용 YouTube 프리페치 캐시 기본 객체 */
const BASE_YT_CACHE = {
	videoId: 'vid-1',
	title: 'Video Title',
	description: '',
	tracks: [],
};

describe('CaptureQueueService', () => {
	let destroyed = false;
	let invalidateSpy: ReturnType<typeof vi.fn<() => void>>;
	let service: CaptureQueueService;

	beforeEach(() => {
		vi.clearAllMocks();
		resetCaptureStore();
		resetEntitlementState();
		setReleasedFeatures([]);
		destroyed = false;
		invalidateSpy = vi.fn<() => void>();

		const app = {} as App;
		const plugin = {
			app,
			settings: {
				connections: { language: 'ko' },
			},
		} as unknown as LuminaPlugin;

		service = new CaptureQueueService({
			plugin,
			app,
			isDestroyed: () => destroyed,
			onInvalidatePayloads: invalidateSpy,
		});
	});

	it('addUrlInput은 잘못된 URL을 건너뛰고 웹/유튜브 URL을 추가·중복 제거·프리페치한다', async () => {
		vi.mocked(fetchAndExtractWebPage).mockResolvedValue({
			ok: true,
			metadata: { title: 'Example Article' },
			markdownText: 'Article content',
			needsManualInput: false,
		});
		vi.mocked(prefetchYouTubeMeta).mockResolvedValue({
			cached: BASE_YT_CACHE,
			hasCaptions: true,
			metadata: { title: 'Video Title', selectedCaptionLang: 'ko', description: 'Video desc' },
		});
		vi.mocked(extractYouTubeTranscript).mockResolvedValue({
			formattedText: '00:00 Hello',
			meta: { title: 'Video Title', description: 'Video desc' },
			effectiveDurationSec: 120,
		} as Awaited<ReturnType<typeof extractYouTubeTranscript>>);
		vi.mocked(findExistingCapturedNote).mockReturnValueOnce({ path: 'Captured/old.md' } as TFile);

		await service.addUrlInput('not-a-url\nhttps://example.com/post\nhttps://example.com/post\nhttps://youtu.be/dQw4w9WgXcQ');
		await flushAsync();

		const sources = getCaptureState().sources;
		expect(sources).toHaveLength(2);
		expect(sources[0].type).toBe('web');
		expect(sources[0].status).toBe('ready');
		expect(sources[0].label).toBe('Example Article');
		expect(sources[0].manualText).toBe('Article content');
		expect(sources[0].metadata.existingNotePath).toBe('Captured/old.md');

		expect(sources[1].type).toBe('youtube');
		expect(sources[1].status).toBe('ready');
		expect(sources[1].metadata.durationSec).toBe(120);
	});

	it('Free 모드에서 재생목록 URL 추가 시 Pro 업그레이드를 요청하고, Pro 모드에서는 재생목록 영상을 일괄 적재한다', async () => {
		setReleasedFeatures(['source-capture']);
		resetEntitlementState();

		await service.addUrlInput('https://www.youtube.com/playlist?list=PL123456');
		expect(requestProUpgrade).toHaveBeenCalledTimes(1);
		expect(getCaptureState().sources).toHaveLength(0);

		setEntitlementState({
			tier: 'pro',
			status: 'active',
			enabledFeatures: new Set(['source-capture']),
		});
		vi.mocked(fetchYouTubePlaylistVideos).mockResolvedValueOnce([
			{ url: 'https://www.youtube.com/watch?v=aaaaaaaaaaa', title: 'Track 1', videoId: 'aaaaaaaaaaa' },
			{ url: 'https://www.youtube.com/watch?v=bbbbbbbbbbb', title: 'Track 2', videoId: 'bbbbbbbbbbb' },
		]);
		vi.mocked(prefetchYouTubeMeta).mockResolvedValue({
			cached: BASE_YT_CACHE,
			hasCaptions: false,
			metadata: { title: 'Track', fallbackReason: 'no-captions' },
		});

		await service.addUrlInput('https://www.youtube.com/playlist?list=PL123456');
		await flushAsync();

		expect(getCaptureState().sources).toHaveLength(2);
		expect(getCaptureState().isLoadingPlaylist).toBe(false);
		expect(getCaptureState().sources[0].status).toBe('needs-manual-input');
	});

	it('재생목록 로드 취소(cancelPlaylistLoad)와 오류/빈 목록 분기를 안전하게 처리한다', async () => {
		setEntitlementState({
			tier: 'pro',
			status: 'active',
			enabledFeatures: new Set(['source-capture']),
		});
		vi.mocked(fetchYouTubePlaylistVideos).mockRejectedValueOnce(new CaptureAbortError('aborted'));
		await service.addUrlInput('https://www.youtube.com/playlist?list=PL_ABORT');
		expect(getCaptureState().isLoadingPlaylist).toBe(false);

		vi.mocked(fetchYouTubePlaylistVideos).mockResolvedValueOnce([]);
		await service.addUrlInput('https://www.youtube.com/playlist?list=PL_EMPTY');
		expect(getCaptureState().sources).toHaveLength(0);

		service.cancelPlaylistLoad();
		expect(getCaptureState().isLoadingPlaylist).toBe(false);
	});

	it('YouTube 프리페치에서 자막 HTTP 차단(YouTubeCaptionFetchError) 및 빈 자막/수동 폴백/재시도를 처리한다', async () => {
		vi.mocked(prefetchYouTubeMeta).mockResolvedValueOnce({
			cached: BASE_YT_CACHE,
			hasCaptions: true,
			metadata: { title: 'Blocked Video', description: 'Fallback desc' },
		});
		vi.mocked(extractYouTubeTranscript).mockRejectedValueOnce(new YouTubeCaptionFetchError(429));

		await service.addUrlInput('https://youtu.be/ccccccccccc');
		await flushAsync();

		const item = getCaptureState().sources[0];
		expect(item.status).toBe('error');
		expect(item.metadata.fallbackHttpStatus).toBe(429);

		// 설명란 대안 적용 시 ready로 전환
		expect(service.applyDescriptionFallback(item.id)).toBe(true);
		expect(getCaptureState().sources[0].status).toBe('ready');
		expect(getCaptureState().sources[0].manualTextOrigin).toBe('description');

		// 빈 수동 입력은 needs-manual-input 또는 error 유지
		service.updateManualText(item.id, '   ');
		expect(getCaptureState().sources[0].status).toBe('needs-manual-input');

		// 재시도 시 강제 갱신 및 빈 자막 처리
		vi.mocked(prefetchYouTubeMeta).mockResolvedValueOnce({
			cached: BASE_YT_CACHE,
			hasCaptions: true,
			metadata: { title: 'Retry Title', selectedCaptionLang: 'en' },
		});
		vi.mocked(extractYouTubeTranscript).mockResolvedValueOnce({
			formattedText: '   ',
			meta: { title: 'Retry Title' },
		} as Awaited<ReturnType<typeof extractYouTubeTranscript>>);

		service.selectCaptionLang(item.id, 'en');
		await service.retryPrefetchSource(item.id);
		expect(getCaptureState().sources[0].status).toBe('needs-manual-input');
		expect(getCaptureState().sources[0].metadata.fallbackReason).toBe('no-captions');
	});

	it('addVaultFile과 addExternalFile은 PDF 페이지 범위 보정, 확장 문서(docx), 중복 및 미지원 확장자를 구분한다', async () => {
		vi.mocked(prefetchPdfSource).mockResolvedValueOnce({ title: 'Guide PDF', author: 'Alice', numPages: 12 });

		const badFile = Object.assign(new TFile(), { path: 'x.txt', basename: 'x', extension: 'txt' });
		await service.addVaultFile(badFile);
		expect(getCaptureState().sources).toHaveLength(0);

		const pdfFile = Object.assign(new TFile(), { path: 'docs/guide.pdf', basename: 'guide', extension: 'pdf' });
		await service.addVaultFile(pdfFile);
		await service.addVaultFile(pdfFile);
		await flushAsync();

		expect(getCaptureState().sources).toHaveLength(1);
		const pdfId = getCaptureState().sources[0].id;
		expect(getCaptureState().sources[0].metadata.numPages).toBe(12);

		service.setPdfPageRange(pdfId, 2, 99);
		expect(getCaptureState().sources[0].startPage).toBe(2);
		expect(getCaptureState().sources[0].endPage).toBe(12);

		// 외부 DOCX 파일 추가 (확장 문서는 즉시 ready)
		const extDocx = new File(['dummy'], 'spec.docx', {
			type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
			lastModified: 1000,
		});
		await service.addExternalFile(extDocx);
		await service.addExternalFile(extDocx);
		expect(getCaptureState().sources).toHaveLength(2);
		expect(getCaptureState().sources[1].type).toBe('document');
		expect(getCaptureState().sources[1].status).toBe('ready');

		// PDF 파싱 실패(numPages=0) 분기
		vi.mocked(prefetchPdfSource).mockResolvedValueOnce({ title: '', numPages: 0 });
		const brokenPdf = new File(['bad'], 'broken.pdf', { type: 'application/pdf', lastModified: 2000 });
		await service.addExternalFile(brokenPdf);
		await flushAsync();
		expect(getCaptureState().sources[2].status).toBe('error');
	});

	it('moveSource, removeSource, refreshFreeLockFlags, abortAll이 대기열과 Free 잠금을 정확히 갱신한다', async () => {
		setReleasedFeatures(['source-capture']);
		resetEntitlementState();
		vi.mocked(fetchAndExtractWebPage).mockResolvedValue({
			ok: false,
			metadata: { title: 'Blocked Web' },
			markdownText: '',
			needsManualInput: true,
			message: 'Login required',
		});

		await service.addUrlInput('https://a.example.com\nhttps://b.example.com\nhttps://c.example.com');
		await flushAsync();

		const [first, second, third] = getCaptureState().sources;
		expect(first.lockedByFreeTier).toBeFalsy();
		expect(second.lockedByFreeTier).toBeFalsy();
		expect(third.lockedByFreeTier).toBe(true);

		service.moveSource(third.id, -1);
		expect(getCaptureState().sources[1].id).toBe(third.id);
		expect(getCaptureState().sources[1].lockedByFreeTier).toBeFalsy();
		expect(getCaptureState().sources[2].lockedByFreeTier).toBe(true);

		setEntitlementState({
			tier: 'pro',
			status: 'active',
			enabledFeatures: new Set(['source-capture']),
		});
		service.refreshFreeLockFlags();
		expect(getCaptureState().sources.every((s) => !s.lockedByFreeTier)).toBe(true);

		patchCaptureState({ phase: 'review', progressMessage: 'working' });
		service.removeSource(first.id);
		service.removeSource(second.id);
		expect(getCaptureState().sources).toHaveLength(1);
		service.removeSource(third.id);
		expect(getCaptureState().sources).toHaveLength(0);
		expect(getCaptureState().phase).toBe('idle');
		expect(getCaptureState().progressMessage).toBe('');

		service.abortAll();
		expect(invalidateSpy).toHaveBeenCalled();
	});

	it('#6 실행 중(generating/saving)에는 addUrlInput·addVaultFile·addExternalFile이 대기열과 페이로드 캐시를 변경하지 않는다', async () => {
		patchCaptureState({ phase: 'generating' });
		invalidateSpy.mockClear();

		await service.addUrlInput('https://example.com/blocked');
		const vaultDoc = Object.assign(new TFile(), {
			path: 'Docs/test.pdf',
			basename: 'test',
			extension: 'pdf',
		});
		await service.addVaultFile(vaultDoc);
		const extFile = new File(['abc'], 'ext.pdf', { type: 'application/pdf' });
		await service.addExternalFile(extFile);

		expect(getCaptureState().sources).toHaveLength(0);
		expect(invalidateSpy).not.toHaveBeenCalled();

		patchCaptureState({ phase: 'saving' });
		await service.addUrlInput('https://example.com/blocked-saving');
		expect(getCaptureState().sources).toHaveLength(0);
		expect(invalidateSpy).not.toHaveBeenCalled();
	});
});
