/**
 * 바이너리 픽스처 생성 헬퍼 단위 테스트 (node:test + jszip).
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import JSZip from 'jszip';
import {
	buildMinimalDocxBytes,
	buildMinimalEpubBytes,
	buildMinimalPdfBytes,
	buildMinimalPptxBytes,
	buildMinimalXlsxBytes,
	buildMinimalZipBytes,
	buildZipBombEntryLimitBytes,
} from './fixture-helpers.mjs';

test('buildMinimalPdfBytes generates valid 1-page and 21-page PDF structures with accurate xref offsets', () => {
	const pdf2 = buildMinimalPdfBytes(['Page one sentinel', 'Page two sentinel']);
	const str2 = new TextDecoder().decode(pdf2);
	assert.ok(str2.startsWith('%PDF-1.4\n'));
	assert.ok(str2.includes('/Count 2'));
	assert.ok(str2.includes('(Page one sentinel) Tj'));
	assert.ok(str2.includes('(Page two sentinel) Tj'));
	assert.ok(str2.includes('%%EOF'));

	// startxref 오프셋이 실제 'xref\n' 위치와 정확히 일치해야 함
	const startxrefMatch = str2.match(/startxref\n(\d+)\n%%EOF/);
	assert.ok(startxrefMatch);
	const reportedOffset = Number(startxrefMatch[1]);
	assert.equal(str2.slice(reportedOffset, reportedOffset + 5), 'xref\n');

	const pages21 = Array.from({ length: 21 }, (_, idx) => `Page ${idx + 1} content`);
	const pdf21 = buildMinimalPdfBytes(pages21);
	const str21 = new TextDecoder().decode(pdf21);
	assert.ok(str21.includes('/Count 21'));
	assert.ok(str21.includes('(Page 21 content) Tj'));
});

test('buildMinimalZipBytes & document wrappers produce valid JSZip archives matching parser expectations', async () => {
	const rawZip = buildMinimalZipBytes([{ name: 'hello.txt', data: 'world' }]);
	const loadedRaw = await JSZip.loadAsync(rawZip);
	assert.equal(await loadedRaw.file('hello.txt')?.async('string'), 'world');

	const docxZip = await JSZip.loadAsync(buildMinimalDocxBytes(['DOCX_SENTINEL_1', 'DOCX_SENTINEL_2']));
	const docxXml = await docxZip.file('word/document.xml')?.async('string');
	assert.ok(docxXml?.includes('DOCX_SENTINEL_1'));
	assert.ok(docxXml?.includes('DOCX_SENTINEL_2'));
	assert.ok(docxZip.file('_rels/.rels'));

	const xlsxZip = await JSZip.loadAsync(buildMinimalXlsxBytes('Metrics', [['Key', 'Value'], ['XLSX_SENTINEL', '42']]));
	const sstXml = await xlsxZip.file('xl/sharedStrings.xml')?.async('string');
	const wbXml = await xlsxZip.file('xl/workbook.xml')?.async('string');
	const sheetXml = await xlsxZip.file('xl/worksheets/sheet1.xml')?.async('string');
	assert.ok(sstXml?.includes('XLSX_SENTINEL'));
	assert.ok(wbXml?.includes('name="Metrics"'));
	assert.ok(sheetXml?.includes('t="s"'));

	const pptxZip = await JSZip.loadAsync(buildMinimalPptxBytes(['PPTX_SLIDE_1', 'PPTX_SLIDE_2']));
	const s1Xml = await pptxZip.file('ppt/slides/slide1.xml')?.async('string');
	const s2Xml = await pptxZip.file('ppt/slides/slide2.xml')?.async('string');
	assert.ok(s1Xml?.includes('PPTX_SLIDE_1'));
	assert.ok(s2Xml?.includes('PPTX_SLIDE_2'));

	const epubZip = await JSZip.loadAsync(buildMinimalEpubBytes('Test Book', ['EPUB_CHAPTER_SENTINEL']));
	const containerXml = await epubZip.file('META-INF/container.xml')?.async('string');
	const opfXml = await epubZip.file('OEBPS/content.opf')?.async('string');
	const ch1 = await epubZip.file('OEBPS/ch1.xhtml')?.async('string');
	assert.ok(containerXml?.includes('OEBPS/content.opf'));
	assert.ok(opfXml?.includes('media-type="application/xhtml+xml"'));
	assert.ok(ch1?.includes('EPUB_CHAPTER_SENTINEL'));
});

test('buildZipBombEntryLimitBytes generates a valid ZIP exceeding MAX_ZIP_ENTRIES', async () => {
	const bomb = buildZipBombEntryLimitBytes(2005);
	assert.ok(bomb.byteLength > 0);
	const loaded = await JSZip.loadAsync(bomb);
	const entryNames = Object.keys(loaded.files);
	assert.equal(entryNames.length, 2005);
	assert.ok(loaded.file('entry_0.txt'));
	assert.ok(loaded.file('entry_2004.txt'));
});
