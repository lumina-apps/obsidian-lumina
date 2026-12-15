import { describe, it, expect, vi, afterEach } from 'vitest';
import { TFile, type App } from 'obsidian';
import { DocumentParserRouter } from '../../../core/parsers/DocumentParserRouter';
import { PdfParser } from '../../../core/parsers/PdfParser';
import type { CaptureSourceItem } from '../../../shared/types/capture.types';
import {
	ALL_CAPTURE_DOCUMENT_EXTENSIONS,
	CAPTURE_FILE_INPUT_ACCEPT,
	extractDocumentSource,
	extractPdfSourceWithMeta,
	getCaptureDocumentExtension,
	prefetchPdfSource,
	resolveCaptureDocumentExtension,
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

	it('외부 파일(externalFile.arrayBuffer) 경로로 PDF 프리페치 및 확장 문서 본문을 추출한다', async () => {
		const extBuf = new ArrayBuffer(24);
		const arrayBufferSpy = vi.fn().mockResolvedValue(extBuf);
		const getMetaSpy = vi.spyOn(PdfParser, 'getPdfMetadata').mockResolvedValue({ numPages: 7, title: 'Ext PDF' });
		const parseBinarySpy = vi.spyOn(DocumentParserRouter, 'parseBinary').mockResolvedValue('External DOCX body');

		const emptyApp = { vault: { getAbstractFileByPath: vi.fn() } } as unknown as App;
		const externalPdf: CaptureSourceItem = {
			id: 'ext-pdf',
			type: 'pdf',
			input: 'external.pdf',
			label: 'external.pdf',
			externalFile: { name: 'external.pdf', arrayBuffer: arrayBufferSpy } as unknown as File,
			metadata: {},
			status: 'pending',
		};

		const meta = await prefetchPdfSource(emptyApp, externalPdf);
		expect(meta).toEqual({ numPages: 7, title: 'Ext PDF' });
		expect(arrayBufferSpy).toHaveBeenCalledTimes(1);
		expect(getMetaSpy).toHaveBeenCalledWith(extBuf);

		const externalDocx: CaptureSourceItem = {
			id: 'ext-docx',
			type: 'document',
			input: 'external.docx',
			label: 'external.docx',
			externalFile: { name: 'external.docx', arrayBuffer: arrayBufferSpy } as unknown as File,
			metadata: {},
			status: 'pending',
		};
		const docText = await extractDocumentSource(emptyApp, externalDocx);
		expect(docText).toBe('External DOCX body');
		expect(parseBinarySpy).toHaveBeenCalledWith(extBuf, 'docx');
	});

	it('존재하지 않는 vaultPath, 빈 소스, 미지원 확장자 및 numPages=0 폴백 경계를 처리한다', async () => {
		const missingApp = {
			vault: {
				getAbstractFileByPath: vi.fn(() => null),
			},
		} as unknown as App;

		await expect(
			extractDocumentSource(missingApp, {
				id: 'missing',
				type: 'pdf',
				input: 'Missing/file.pdf',
				vaultPath: 'Missing/file.pdf',
				label: 'file.pdf',
				metadata: {},
				status: 'pending',
			}),
		).rejects.toThrow('Missing/file.pdf');

		await expect(
			extractDocumentSource(missingApp, {
				id: 'empty-src',
				type: 'pdf',
				input: '',
				label: 'empty',
				metadata: {},
				status: 'pending',
			}),
		).rejects.toThrow();

		const unsupportedText = await extractDocumentSource(missingApp, {
			id: 'txt-1',
			type: 'document',
			input: 'Notes/plain.txt',
			label: 'plain.txt',
			metadata: {},
			status: 'ready',
		});
		expect(unsupportedText).toBe('');

		// numPages === 0 반환 시 item.metadata.numPages 폴백 유지
		vi.spyOn(PdfParser, 'parseWithMeta').mockResolvedValue({ text: 'Fallback meta', numPages: 0 });
		const appWithPdf = makeVaultApp('Papers/meta.pdf', new ArrayBuffer(8));
		const metaFallback = await extractPdfSourceWithMeta(appWithPdf, {
			id: 'pdf-fallback',
			type: 'pdf',
			input: 'Papers/meta.pdf',
			vaultPath: 'Papers/meta.pdf',
			label: 'meta.pdf',
			metadata: { numPages: 9 },
			status: 'ready',
		});
		expect(metaFallback).toEqual({ text: 'Fallback meta', numPages: 9 });
	});

	it('CAPTURE_FILE_INPUT_ACCEPT는 PDF 외 DOCX/PPTX/EPUB MIME 타입을 모두 포함하고, 확장자 없는 외부 파일도 MIME으로 판별한다', () => {
		expect(CAPTURE_FILE_INPUT_ACCEPT).toContain('.pdf');
		expect(CAPTURE_FILE_INPUT_ACCEPT).toContain('.docx');
		expect(CAPTURE_FILE_INPUT_ACCEPT).toContain('.pptx');
		expect(CAPTURE_FILE_INPUT_ACCEPT).toContain('.epub');
		expect(CAPTURE_FILE_INPUT_ACCEPT).toContain('application/pdf');
		expect(CAPTURE_FILE_INPUT_ACCEPT).toContain(
			'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
		);
		expect(CAPTURE_FILE_INPUT_ACCEPT).toContain(
			'application/vnd.openxmlformats-officedocument.presentationml.presentation',
		);
		expect(CAPTURE_FILE_INPUT_ACCEPT).toContain('application/epub+zip');

		expect(
			resolveCaptureDocumentExtension(
				'document',
				'application/vnd.openxmlformats-officedocument.wordprocessingml.document; charset=binary',
			),
		).toBe('docx');
		expect(
			resolveCaptureDocumentExtension(
				'slides',
				'application/vnd.openxmlformats-officedocument.presentationml.presentation',
			),
		).toBe('pptx');
		expect(resolveCaptureDocumentExtension('ebook', 'application/epub+zip')).toBe('epub');
		expect(resolveCaptureDocumentExtension('scan', 'application/pdf')).toBe('pdf');
		// 명시적 미지원 확장자는 MIME이 있어도 확장자를 우선해 차단 유지
		expect(resolveCaptureDocumentExtension('notes.txt', 'application/pdf')).toBe('txt');

		const extlessDocxItem: CaptureSourceItem = {
			id: 'extless-docx',
			type: 'document',
			input: 'content-item',
			label: 'content-item',
			externalFile: {
				name: 'content-item',
				type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
			} as unknown as File,
			metadata: {},
			status: 'ready',
		};
		expect(getCaptureDocumentExtension(extlessDocxItem)).toBe('docx');
	});
});
