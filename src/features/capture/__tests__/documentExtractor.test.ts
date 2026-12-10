import { describe, it, expect, vi, afterEach } from 'vitest';
import { TFile, type App } from 'obsidian';
import { DocumentParserRouter } from '../../../core/parsers/DocumentParserRouter';
import { PdfParser } from '../../../core/parsers/PdfParser';
import type { CaptureSourceItem } from '../../../shared/types/capture.types';
import {
	ALL_CAPTURE_DOCUMENT_EXTENSIONS,
	extractDocumentSource,
	extractPdfSourceWithMeta,
	getCaptureDocumentExtension,
} from '../extractors/documentExtractor';

function makeVaultApp(path: string, buf: ArrayBuffer): App {
	const file = new TFile();
	file.path = path;
	file.name = path.split('/').pop() ?? path;
	file.extension = file.name.split('.').pop() ?? '';
	return {
		vault: {
			getAbstractFileByPath: vi.fn((p: string) => (p === path ? file : null)),
			readBinary: vi.fn().mockResolvedValue(buf),
		},
	} as unknown as App;
}

describe('documentExtractor (PDF + DOCX/EPUB/PPTX)', () => {
	afterEach(() => {
		vi.restoreAllMocks();
	});

	it('지원 문서 확장자를 판별하고 파일명에서 소문자 확장자를 추출한다', () => {
		expect(ALL_CAPTURE_DOCUMENT_EXTENSIONS.has('pdf')).toBe(true);
		expect(ALL_CAPTURE_DOCUMENT_EXTENSIONS.has('docx')).toBe(true);
		expect(ALL_CAPTURE_DOCUMENT_EXTENSIONS.has('epub')).toBe(true);
		expect(ALL_CAPTURE_DOCUMENT_EXTENSIONS.has('pptx')).toBe(true);
		expect(ALL_CAPTURE_DOCUMENT_EXTENSIONS.has('exe')).toBe(false);

		const item: CaptureSourceItem = {
			id: 'doc-1',
			type: 'document',
			input: 'Papers/Lecture.PPTX',
			vaultPath: 'Papers/Lecture.PPTX',
			label: 'Lecture.PPTX',
			metadata: {},
			status: 'ready',
		};
		expect(getCaptureDocumentExtension(item)).toBe('pptx');
	});

	it('DOCX/EPUB/PPTX 문서는 DocumentParserRouter.parseBinary로 위임해 텍스트를 추출한다', async () => {
		const spy = vi.spyOn(DocumentParserRouter, 'parseBinary').mockResolvedValue('# Chapter 1\nBody text');
		const buffer = new ArrayBuffer(16);
		const app = makeVaultApp('Books/guide.epub', buffer);

		const item: CaptureSourceItem = {
			id: 'doc-2',
			type: 'document',
			input: 'Books/guide.epub',
			vaultPath: 'Books/guide.epub',
			label: 'guide.epub',
			metadata: {},
			status: 'ready',
		};

		const text = await extractDocumentSource(app, item);
		expect(text).toBe('# Chapter 1\nBody text');
		expect(spy).toHaveBeenCalledWith(buffer, 'epub');
	});

	it('PDF 문서는 PdfParser.parse로 위임하고 페이지 범위를 전달한다', async () => {
		const spy = vi.spyOn(PdfParser, 'parse').mockResolvedValue('PDF Page 1..5');
		const buffer = new ArrayBuffer(8);
		const app = makeVaultApp('Papers/paper.pdf', buffer);

		const item: CaptureSourceItem = {
			id: 'pdf-1',
			type: 'pdf',
			input: 'Papers/paper.pdf',
			vaultPath: 'Papers/paper.pdf',
			label: 'paper.pdf',
			startPage: 2,
			endPage: 5,
			metadata: { numPages: 12 },
			status: 'ready',
		};

		const text = await extractDocumentSource(app, item);
		expect(text).toBe('PDF Page 1..5');
		expect(spy).toHaveBeenCalledWith(
			buffer,
			expect.objectContaining({ startPage: 2, endPage: 5 }),
		);
	});

	it('extractPdfSourceWithMeta는 단일 PdfParser.parseWithMeta 호출로 ArrayBuffer detach 없이 텍스트와 numPages를 반환한다', async () => {
		const metaSpy = vi.spyOn(PdfParser, 'getPdfMetadata');
		const parseWithMetaSpy = vi
			.spyOn(PdfParser, 'parseWithMeta')
			.mockResolvedValue({ text: 'Full extracted body', numPages: 35 });
		const buffer = new ArrayBuffer(12);
		const app = makeVaultApp('Papers/long.pdf', buffer);

		const item: CaptureSourceItem = {
			id: 'pdf-2',
			type: 'pdf',
			input: 'Papers/long.pdf',
			vaultPath: 'Papers/long.pdf',
			label: 'long.pdf',
			metadata: {},
			status: 'pending',
		};

		const result = await extractPdfSourceWithMeta(app, item);
		expect(metaSpy).not.toHaveBeenCalled();
		expect(parseWithMetaSpy).toHaveBeenCalledTimes(1);
		expect(result).toEqual({ text: 'Full extracted body', numPages: 35 });
	});
});
