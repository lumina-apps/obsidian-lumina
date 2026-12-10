import { loadPdfJs } from 'obsidian';
import { debugLogger } from '../../shared/debugLogger';
import { normalizeError } from '../../shared/utils/errorUtils';

interface PdfTextContent {
	items: Array<unknown>;
}

interface PdfPageProxy {
	getTextContent(): Promise<PdfTextContent>;
	cleanup?(): void;
}

interface PdfMetadataResult {
	info?: Record<string, unknown>;
}

interface PdfDocumentProxy {
	numPages: number;
	getPage(pageNumber: number): Promise<PdfPageProxy>;
	getMetadata?(): Promise<PdfMetadataResult>;
	cleanup?(): Promise<void> | void;
}

interface PdfDocumentLoadingTask {
	promise: Promise<PdfDocumentProxy>;
	destroy?(): Promise<void> | void;
}

interface ObsidianPdfJsLib {
	getDocument(src: { data: Uint8Array; useSystemFonts?: boolean }): PdfDocumentLoadingTask;
}

/** PDF 프리페치 시 추출하는 경량 메타데이터 */
export interface PdfMetadata {
	/** 총 페이지 수 */
	numPages: number;
	/** PDF 문서 정보에 포함된 제목 */
	title?: string;
	/** PDF 문서 정보에 포함된 저자 */
	author?: string;
}

/** PDF 텍스트 추출 옵션 */
export interface PdfParseOptions {
	/** 추출 시작 페이지 (1 기반, 기본값: 1) */
	startPage?: number;
	/** 추출 종료 페이지 (1 기반, 기본값: 마지막 페이지) */
	endPage?: number;
	/** 중단 신호 */
	signal?: AbortSignal;
	/** 페이지 단위 진행률 콜백 */
	onProgress?: (current: number, total: number) => void;
}

export class PdfParser {
	/**
	 * PDF 본문을 읽지 않고 총 페이지 수와 기본 문서 메타데이터만 빠르게 조회한 뒤 즉시 리소스를 해제합니다.
	 */
	static async getPdfMetadata(buffer: ArrayBuffer): Promise<PdfMetadata> {
		let loadingTask: PdfDocumentLoadingTask | null = null;
		let pdf: PdfDocumentProxy | null = null;

		try {
			const pdfjsLib = (await loadPdfJs()) as ObsidianPdfJsLib | null | undefined;
			if (!pdfjsLib || typeof pdfjsLib.getDocument !== 'function') {
				debugLogger.logWarn('rag', 'Obsidian 내장 PDF.js를 로드할 수 없어 PDF 메타데이터 조회를 건너뜁니다.');
				return { numPages: 0 };
			}

			loadingTask = pdfjsLib.getDocument({
				data: new Uint8Array(buffer),
				useSystemFonts: true,
			});
			pdf = await loadingTask.promise;

			let title: string | undefined;
			let author: string | undefined;
			if (typeof pdf.getMetadata === 'function') {
				try {
					const meta = await pdf.getMetadata();
					const rawTitle = meta?.info?.Title;
					const rawAuthor = meta?.info?.Author;
					if (typeof rawTitle === 'string' && rawTitle.trim()) {
						title = rawTitle.trim();
					}
					if (typeof rawAuthor === 'string' && rawAuthor.trim()) {
						author = rawAuthor.trim();
					}
				} catch {
					// 메타데이터 필드가 손상된 PDF는 페이지 수만 반환
				}
			}

			return {
				numPages: Number.isFinite(pdf.numPages) ? pdf.numPages : 0,
				title,
				author,
			};
		} catch (error) {
			debugLogger.logError('rag', normalizeError(error, `PDF 메타데이터 조회 오류: ${error}`));
			return { numPages: 0 };
		} finally {
			try {
				await pdf?.cleanup?.();
			} catch {
				// 정리 중 오류 무시
			}
			try {
				await loadingTask?.destroy?.();
			} catch {
				// 정리 중 오류 무시
			}
		}
	}

	/**
	 * Obsidian 내장 PDF.js(`loadPdfJs`)를 사용해 PDF ArrayBuffer에서 텍스트를 추출합니다.
	 * 데스크탑·모바일 모두 Obsidian 자체 PDF 뷰어와 동일한 내장 워커를 사용합니다.
	 */
	static async parse(buffer: ArrayBuffer, options?: PdfParseOptions): Promise<string> {
		const { text } = await PdfParser.parseWithMeta(buffer, options);
		return text;
	}

	/**
	 * 단일 PDF.js 문서 로드로 총 페이지 수(`numPages`)와 텍스트 본문을 한 번에 추출합니다.
	 * 워커 transfer로 인한 ArrayBuffer detach를 방지합니다.
	 */
	static async parseWithMeta(
		buffer: ArrayBuffer,
		options?: PdfParseOptions,
	): Promise<{ text: string; numPages: number }> {
		let loadingTask: PdfDocumentLoadingTask | null = null;
		let pdf: PdfDocumentProxy | null = null;

		try {
			if (options?.signal?.aborted) {
				return { text: '', numPages: 0 };
			}

			const pdfjsLib = (await loadPdfJs()) as ObsidianPdfJsLib | null | undefined;
			if (!pdfjsLib || typeof pdfjsLib.getDocument !== 'function') {
				debugLogger.logWarn('rag', 'Obsidian 내장 PDF.js를 로드할 수 없어 PDF 텍스트 추출을 건너뜁니다.');
				return { text: '', numPages: 0 };
			}

			loadingTask = pdfjsLib.getDocument({
				data: new Uint8Array(buffer),
				useSystemFonts: true,
			});
			pdf = await loadingTask.promise;

			const numPages = Number.isFinite(pdf.numPages) ? pdf.numPages : 0;
			if (numPages <= 0) {
				return { text: '', numPages: 0 };
			}

			const start = Math.max(1, Math.min(numPages, Math.floor(options?.startPage ?? 1)));
			const end = Math.max(start, Math.min(numPages, Math.floor(options?.endPage ?? numPages)));
			const totalToRead = end - start + 1;

			let fullText = '';

			for (let i = start; i <= end; i++) {
				if (options?.signal?.aborted) {
					break;
				}
				const page = await pdf.getPage(i);
				try {
					const content = await page.getTextContent();
					const strings = content.items
						.filter((item): item is { str: string } => typeof item === 'object' && item !== null && 'str' in item)
						.map((item) => item.str);
					fullText += strings.join(' ') + '\n\n';
					options?.onProgress?.(i - start + 1, totalToRead);
				} finally {
					// 모바일 WKWebView 등에서 페이지별 폰트·렌더링 캐시 누적을 방지하기 위해 즉시 정리
					try {
						page.cleanup?.();
					} catch {
						// 정리 중 오류 무시
					}
				}
			}

			return { text: fullText, numPages };
		} catch (error) {
			debugLogger.logError('rag', normalizeError(error, `PDF 파싱 오류: ${error}`));
			return { text: '', numPages: 0 };
		} finally {
			try {
				await pdf?.cleanup?.();
			} catch {
				// 정리 중 오류 무시
			}
			try {
				await loadingTask?.destroy?.();
			} catch {
				// 정리 중 오류 무시
			}
		}
	}
}
