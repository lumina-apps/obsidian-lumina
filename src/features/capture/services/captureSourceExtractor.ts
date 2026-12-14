/**
 * captureSourceExtractor.ts
 *
 * Source-to-Note 단일 소스 본문 추출 및 인라인 복구 패널 연계를 위한 오류 정의 모듈.
 * (`captureStore` 상태에 직접 의존하지 않는 헤드리스 추출 유틸리티)
 */

import type { App } from 'obsidian';
import type LuminaPlugin from '../../../main';
import { t } from '../../../shared/locales/helpers';
import type {
	CaptureSourceItem,
	CaptureSourceMetadata,
	ExtractedSourcePayload,
} from '../../../shared/types/capture.types';
import {
	extractDocumentSource,
	extractPdfSourceWithMeta,
} from '../extractors/documentExtractor';
import { detectUrlSourceType } from '../extractors/sourceDetector';
import { fetchAndExtractWebPage } from '../extractors/webExtractor';
import { extractYouTubeTranscript } from '../extractors/youtubeExtractor';

/**
 * 추출 단계에서 실패한 소스 ID와 폴백 원인을 카드 인라인 복구 패널로 연결하기 위한 오류 클래스.
 */
export class SourceExtractionError extends Error {
	readonly sourceId: string;
	readonly fallbackReason: NonNullable<CaptureSourceMetadata['fallbackReason']>;
	readonly httpStatus?: number;

	constructor(
		sourceId: string,
		fallbackReason: NonNullable<CaptureSourceMetadata['fallbackReason']>,
		message: string,
		httpStatus?: number,
	) {
		super(message);
		this.name = 'SourceExtractionError';
		this.sourceId = sourceId;
		this.fallbackReason = fallbackReason;
		this.httpStatus = httpStatus;
	}
}

/**
 * 단일 `CaptureSourceItem`에서 본문 텍스트와 메타데이터를 추출합니다.
 */
export async function extractSingleCaptureSource(params: {
	app: App;
	plugin: LuminaPlugin;
	src: CaptureSourceItem;
	signal: AbortSignal;
}): Promise<ExtractedSourcePayload> {
	const { app, plugin, src, signal } = params;

	if (src.manualText && src.manualText.trim().length > 0) {
		return {
			sourceId: src.id,
			type: src.type,
			title: src.metadata.title || src.label,
			sourceRef: src.input,
			author: src.metadata.author,
			publishedAt: src.metadata.publishedAt,
			durationSec: src.metadata.durationSec,
			numPages: src.metadata.numPages,
			text: src.manualText.trim(),
			truncated: src.metadata.truncated,
			thumbnailUrl: src.metadata.thumbnailUrl,
			contentOrigin: src.manualTextOrigin === 'description' ? 'description' : 'manual',
		};
	}

	if (src.type === 'youtube') {
		const detected = detectUrlSourceType(src.input);
		if (!detected.videoId) {
			throw new Error(t('sourceCapture.errors.invalidUrl'));
		}
		const yt = await extractYouTubeTranscript(detected.videoId, {
			langCode: src.metadata.selectedCaptionLang,
			preferredLangs: [plugin.settings?.connections?.language || 'en', 'en'],
			signal,
		});
		return {
			sourceId: src.id,
			type: 'youtube',
			title: yt.meta.title || src.label,
			sourceRef: src.input,
			author: yt.meta.author,
			durationSec: yt.effectiveDurationSec,
			text: yt.formattedText,
			segments: yt.segments,
			thumbnailUrl: yt.meta.thumbnailUrl ?? src.metadata.thumbnailUrl,
			contentOrigin: 'transcript',
		};
	}

	if (src.type === 'web') {
		const web = await fetchAndExtractWebPage(src.input, signal);
		if (!web.ok) {
			throw new Error(web.message ?? t('sourceCapture.errors.webFetchFailed'));
		}
		return {
			sourceId: src.id,
			type: 'web',
			title: web.metadata.title || src.label,
			sourceRef: src.input,
			author: web.metadata.author,
			publishedAt: web.metadata.publishedAt,
			text: web.markdownText,
			truncated: web.truncated,
			thumbnailUrl: web.metadata.thumbnailUrl ?? src.metadata.thumbnailUrl,
		};
	}

	if (src.type === 'pdf') {
		const { text, numPages } = await extractPdfSourceWithMeta(app, src, { signal });
		return {
			sourceId: src.id,
			type: 'pdf',
			title: src.metadata.title || src.label,
			sourceRef: src.vaultPath || src.input,
			author: src.metadata.author,
			numPages: numPages ?? src.metadata.numPages,
			text,
		};
	}

	if (src.type === 'document') {
		const text = await extractDocumentSource(app, src, { signal });
		return {
			sourceId: src.id,
			type: 'document',
			title: src.metadata.title || src.label,
			sourceRef: src.vaultPath || src.input,
			author: src.metadata.author,
			text,
		};
	}

	throw new Error(t('sourceCapture.errors.unsupportedSource'));
}
