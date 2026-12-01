import { loadPdfJs } from 'obsidian';
import { debugLogger } from '../../../shared/debugLogger';
import { normalizeError } from '../../../shared/utils/errorUtils';

interface PdfTextContent {
	items: Array<unknown>;
}

interface PdfPageProxy {
	getTextContent(): Promise<PdfTextContent>;
	cleanup?(): void;
}

interface PdfDocumentProxy {
	numPages: number;
	getPage(pageNumber: number): Promise<PdfPageProxy>;
	cleanup?(): Promise<void> | void;
}

interface PdfDocumentLoadingTask {
	promise: Promise<PdfDocumentProxy>;
	destroy?(): Promise<void> | void;
}

interface ObsidianPdfJsLib {
	getDocument(src: { data: Uint8Array; useSystemFonts?: boolean }): PdfDocumentLoadingTask;
}

export class PdfParser {
	/**
	 * Obsidian 내장 PDF.js(`loadPdfJs`)를 사용해 PDF ArrayBuffer에서 텍스트를 추출합니다.
	 * 데스크탑·모바일 모두 Obsidian 자체 PDF 뷰어와 동일한 내장 워커를 사용합니다.
	 */
	static async parse(buffer: ArrayBuffer): Promise<string> {
		let loadingTask: PdfDocumentLoadingTask | null = null;
		let pdf: PdfDocumentProxy | null = null;

		try {
			const pdfjsLib = (await loadPdfJs()) as ObsidianPdfJsLib | null | undefined;
			if (!pdfjsLib || typeof pdfjsLib.getDocument !== 'function') {
				debugLogger.logWarn('rag', 'Obsidian 내장 PDF.js를 로드할 수 없어 PDF 텍스트 추출을 건너뜁니다.');
				return '';
			}

			loadingTask = pdfjsLib.getDocument({
				data: new Uint8Array(buffer),
				useSystemFonts: true,
			});
			pdf = await loadingTask.promise;

			let fullText = '';

			for (let i = 1; i <= pdf.numPages; i++) {
				const page = await pdf.getPage(i);
				try {
					const content = await page.getTextContent();
					const strings = content.items
						.filter((item): item is { str: string } => typeof item === 'object' && item !== null && 'str' in item)
						.map((item) => item.str);
					fullText += strings.join(' ') + '\n\n';
				} finally {
					// 모바일 WKWebView 등에서 페이지별 폰트·렌더링 캐시 누적을 방지하기 위해 즉시 정리
					try {
						page.cleanup?.();
					} catch {
						// 정리 중 오류 무시
					}
				}
			}

			return fullText;
		} catch (error) {
			debugLogger.logError('rag', normalizeError(error, `PDF 파싱 오류: ${error}`));
			return '';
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
