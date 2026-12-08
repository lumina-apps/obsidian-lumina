import { debugLogger } from '../../../shared/debugLogger';
import { normalizeError } from '../../../shared/utils/errorUtils';
import { SafeZipReader } from './zipSafety';

export class PptxParser {
	/** PPTX ArrayBuffer에서 슬라이드 텍스트를 추출합니다. */
	static async parse(buffer: ArrayBuffer): Promise<string> {
		try {
			const reader = await SafeZipReader.load(buffer);
			const slideFiles = Object.keys(reader.zip.files)
				.filter(name => /^ppt\/slides\/slide\d+\.xml$/.test(name))
				.sort((a, b) => {
					const numA = parseInt(a.match(/slide(\d+)\.xml$/)?.[1] ?? '0', 10);
					const numB = parseInt(b.match(/slide(\d+)\.xml$/)?.[1] ?? '0', 10);
					return numA - numB;
				});

			const slideTexts: string[] = [];

			for (const slideName of slideFiles) {
				const xml = await reader.readText(slideName);
				if (xml === null) continue;
				// <a:t> 태그에서 텍스트 추출
				const matches = xml.matchAll(/<a:t[^>]*>([\s\S]*?)<\/a:t>/g);
				const parts: string[] = [];
				for (const match of matches) {
					const text = match[1].trim();
					if (text) parts.push(text);
				}

				if (parts.length > 0) {
					const slideNum = slideName.match(/slide(\d+)\.xml$/)?.[1] ?? '';
					slideTexts.push(`--- 슬라이드 ${slideNum} ---\n${parts.join(' ')}`);
				}
			}

			return slideTexts.join('\n\n');
		} catch (error) {
			debugLogger.logError('rag', normalizeError(error, `PPTX 파싱 오류: ${error}`));
			return '';
		}
	}
}
