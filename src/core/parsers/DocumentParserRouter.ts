import { TextParser } from './TextParser';

/** 바이너리 파서로 처리해야 하는 확장자 목록 */
export const BINARY_EXTENSIONS = new Set([
	'pdf', 'docx', 'xlsx', 'xls', 'pptx', 'epub',
]);

/** 지원하는 확장자 목록 */
export const SUPPORTED_EXTENSIONS = new Set([
	'md', 'txt', 'csv', 'json', 'jsonl', 'html', 'htm',
	...BINARY_EXTENSIONS,
	'yaml', 'yml',
]);

export class DocumentParserRouter {
	/** 원시 텍스트 데이터를 파싱합니다. */
	static async parseText(text: string, ext: string): Promise<string> {
		if (ext === 'md') {
			return text;
		}
		return await TextParser.parse(text, ext);
	}

	/** 바이너리 파일 데이터를 파싱합니다 (워커 미사용/폴백 시 메인 스레드에서 수행). */
	static async parseBinary(buffer: ArrayBuffer, ext: string): Promise<string> {
		const lowerExt = ext.toLowerCase();
		if (lowerExt === 'pdf') {
			const { PdfParser } = await import('./PdfParser');
			return await PdfParser.parse(buffer);
		}
		if (lowerExt === 'docx') {
			const { DocxParser } = await import('./DocxParser');
			return await DocxParser.parse(buffer);
		}
		if (lowerExt === 'xlsx' || lowerExt === 'xls') {
			const { XlsxParser } = await import('./XlsxParser');
			return await XlsxParser.parse(buffer);
		}
		if (lowerExt === 'pptx') {
			const { PptxParser } = await import('./PptxParser');
			return await PptxParser.parse(buffer);
		}
		if (lowerExt === 'epub') {
			const { EpubParser } = await import('./EpubParser');
			return await EpubParser.parse(buffer);
		}
		return '';
	}
}
