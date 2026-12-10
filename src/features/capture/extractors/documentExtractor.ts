/**
 * documentExtractor.ts
 *
 * 볼트 내부 또는 외부에서 선택한 PDF 및 확장 문서(DOCX/EPUB/PPTX)의 메타데이터 프리페치 및 본문 추출을 담당합니다.
 * 모바일 메모리 보호를 위해 ArrayBuffer를 상태에 상주시지 않고 읽는 즉시 해제합니다.
 */

import { TFile, type App } from 'obsidian';
import { DocumentParserRouter } from '../../../core/parsers/DocumentParserRouter';
import { PdfParser, type PdfMetadata, type PdfParseOptions } from '../../../core/parsers/PdfParser';
import { t } from '../../../shared/locales/helpers';
import type { CaptureSourceItem } from '../../../shared/types/capture.types';

/** Pro 전용 확장 오피스·전자책 문서 확장자 목록 */
export const EXTENDED_DOCUMENT_EXTENSIONS = new Set(['docx', 'epub', 'pptx']);

/** Source-to-Note에서 지원하는 전체 바이너리 문서 확장자 목록 */
export const ALL_CAPTURE_DOCUMENT_EXTENSIONS = new Set(['pdf', 'docx', 'epub', 'pptx']);

async function loadDocumentBuffer(app: App, item: CaptureSourceItem): Promise<ArrayBuffer> {
	if (item.vaultPath) {
		const abstractFile = app.vault.getAbstractFileByPath(item.vaultPath);
		if (!(abstractFile instanceof TFile)) {
			throw new Error(t('sourceCapture.errors.fileNotFound', { path: item.vaultPath }));
		}
		return await app.vault.readBinary(abstractFile);
	}

	if (item.externalFile) {
		return await item.externalFile.arrayBuffer();
	}

	throw new Error(t('sourceCapture.errors.fileEmptySource'));
}

/**
 * 파일 확장자 문자열을 추출합니다.
 */
export function getCaptureDocumentExtension(item: CaptureSourceItem): string {
	const raw = item.vaultPath ?? item.externalFile?.name ?? item.input;
	const dotIdx = raw.lastIndexOf('.');
	return dotIdx >= 0 ? raw.slice(dotIdx + 1).toLowerCase() : '';
}

/**
 * PDF 본문을 파싱하지 않고 총 페이지 수와 문서 제목/저자 메타데이터만 경량 조회합니다.
 */
export async function prefetchPdfSource(
	app: App,
	item: CaptureSourceItem,
): Promise<PdfMetadata> {
	const buffer = await loadDocumentBuffer(app, item);
	return await PdfParser.getPdfMetadata(buffer);
}

/**
 * PDF 소스에서 지정 페이지 범위(또는 전체) 텍스트를 추출합니다.
 */
export async function extractPdfSource(
	app: App,
	item: CaptureSourceItem,
	options?: PdfParseOptions,
): Promise<string> {
	const buffer = await loadDocumentBuffer(app, item);
	return await PdfParser.parse(buffer, {
		startPage: options?.startPage ?? item.startPage,
		endPage: options?.endPage ?? item.endPage,
		signal: options?.signal,
		onProgress: options?.onProgress,
	});
}

/**
 * PDF 소스에서 텍스트와 총 페이지 수(`numPages`)를 단일 버퍼 로드로 함께 추출합니다.
 * 프리페치가 누락/실패했더라도 Free 티어 20페이지 상한을 정확히 검증하기 위해 사용합니다.
 */
export async function extractPdfSourceWithMeta(
	app: App,
	item: CaptureSourceItem,
	options?: PdfParseOptions,
): Promise<{ text: string; numPages?: number }> {
	const buffer = await loadDocumentBuffer(app, item);
	const { text, numPages } = await PdfParser.parseWithMeta(buffer, {
		startPage: options?.startPage ?? item.startPage,
		endPage: options?.endPage ?? item.endPage,
		signal: options?.signal,
		onProgress: options?.onProgress,
	});
	return {
		text,
		numPages: numPages > 0 ? numPages : item.metadata.numPages,
	};
}

/**
 * PDF 및 확장 문서(DOCX/EPUB/PPTX)에서 텍스트를 추출합니다.
 */
export async function extractDocumentSource(
	app: App,
	item: CaptureSourceItem,
	options?: PdfParseOptions,
): Promise<string> {
	const ext = getCaptureDocumentExtension(item);
	if (ext === 'pdf' || item.type === 'pdf') {
		return await extractPdfSource(app, item, options);
	}
	if (EXTENDED_DOCUMENT_EXTENSIONS.has(ext)) {
		const buffer = await loadDocumentBuffer(app, item);
		return await DocumentParserRouter.parseBinary(buffer, ext);
	}
	return '';
}
