import { describe, it, expect } from 'vitest';
import JSZip from 'jszip';
import { PptxParser } from '../../../core/parsers/PptxParser';

async function buildPptxBuffer(files: Record<string, string>): Promise<ArrayBuffer> {
	const zip = new JSZip();
	for (const [name, content] of Object.entries(files)) {
		zip.file(name, content);
	}
	return zip.generateAsync({ type: 'arraybuffer' });
}

describe('PptxParser', () => {
	it('슬라이드 번호 숫자순(slide2 -> slide10)으로 <a:t> 텍스트를 추출한다', async () => {
		const buffer = await buildPptxBuffer({
			'ppt/slides/slide10.xml': `<p:sld><a:t>열 번째</a:t><a:t>슬라이드</a:t></p:sld>`,
			'ppt/slides/slide2.xml': `<p:sld><a:t>두 번째</a:t></p:sld>`,
			'ppt/slides/slide1.xml': `<p:sld><a:t>첫 번째</a:t><a:t>  </a:t></p:sld>`,
			'ppt/slides/slide3.xml': `<p:sld><a:t>   </a:t></p:sld>`,
			'ppt/notesSlides/notesSlide1.xml': `<p:notes><a:t>무시할 노트</a:t></p:notes>`,
		});

		const text = await PptxParser.parse(buffer);
		expect(text).toBe(
			'--- 슬라이드 1 ---\n첫 번째\n\n--- 슬라이드 2 ---\n두 번째\n\n--- 슬라이드 10 ---\n열 번째 슬라이드',
		);
	});

	it('슬라이드가 없거나 손상된 버퍼면 빈 문자열을 반환한다', async () => {
		const emptyZip = await buildPptxBuffer({ 'README.txt': 'empty' });
		expect(await PptxParser.parse(emptyZip)).toBe('');

		const invalidZip = new ArrayBuffer(16);
		new Uint8Array(invalidZip).set([0x50, 0x4b, 0x00, 0x00, 0xde, 0xad, 0xbe, 0xef]);
		expect(await PptxParser.parse(invalidZip)).toBe('');
	});
});
