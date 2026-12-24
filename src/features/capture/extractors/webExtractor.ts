/**
 * webExtractor.ts
 *
 * 공용 웹 본문 추출기(`src/core/web/webPageExtractor.ts`)의 호환성 재내보내기 심(shim)입니다.
 */

import {
	extractMarkdownFromHtml as coreExtractMarkdownFromHtml,
	fetchAndExtractWebPage as coreFetchAndExtractWebPage,
	type WebPageExtractResult,
} from '../../../core/web/webPageExtractor';
import type { CaptureSourceMetadata } from '../../../shared/types/capture.types';

/** 웹 추출 결과 */
export interface WebExtractResult extends Omit<WebPageExtractResult, 'metadata'> {
	/** 추출된 메타데이터 */
	metadata: CaptureSourceMetadata;
}

/**
 * HTML 문자열을 정제해 메타데이터와 마크다운 본문으로 변환합니다.
 */
export function extractMarkdownFromHtml(html: string, sourceUrl: string): WebExtractResult {
	return coreExtractMarkdownFromHtml(html, sourceUrl);
}

/**
 * 외부 웹 URL을 가져와 본문 마크다운 및 메타데이터를 추출합니다.
 */
export async function fetchAndExtractWebPage(
	rawUrl: string,
	signal?: AbortSignal,
): Promise<WebExtractResult> {
	return await coreFetchAndExtractWebPage(rawUrl, signal);
}
