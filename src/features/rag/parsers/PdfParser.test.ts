import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const mockLoadPdfJs = vi.fn();

vi.mock('obsidian', () => ({
	loadPdfJs: () => mockLoadPdfJs(),
}));

import { PdfParser } from './PdfParser';

describe('PdfParser', () => {
	const mockGetDocument = vi.fn();

	beforeEach(() => {
		mockGetDocument.mockReset();
		mockLoadPdfJs.mockReset();
		mockLoadPdfJs.mockResolvedValue({
			getDocument: (...args: unknown[]) => mockGetDocument(...args),
		});
	});

	afterEach(() => {
		vi.restoreAllMocks();
	});

	it('Obsidian 내장 loadPdfJs로 텍스트를 추출하고 페이지·문서 리소스를 정리한다', async () => {
		const mockPageCleanup = vi.fn();
		const mockPdfCleanup = vi.fn().mockResolvedValue(undefined);
		const mockTaskDestroy = vi.fn().mockResolvedValue(undefined);
		const mockPdf = {
			numPages: 2,
			getPage: vi.fn(async (pageNum: number) => ({
				getTextContent: async () => ({
					items: [{ str: `Page ${pageNum}` }, { str: 'Hello' }],
				}),
				cleanup: mockPageCleanup,
			})),
			cleanup: mockPdfCleanup,
		};
		mockGetDocument.mockReturnValue({
			promise: Promise.resolve(mockPdf),
			destroy: mockTaskDestroy,
		});

		const text = await PdfParser.parse(new Uint8Array([1, 2, 3]).buffer);

		expect(mockLoadPdfJs).toHaveBeenCalledTimes(1);
		expect(mockGetDocument).toHaveBeenCalledTimes(1);
		const docInit = mockGetDocument.mock.calls[0]?.[0] as Record<string, unknown> | undefined;
		expect(docInit?.useSystemFonts).toBe(true);
		expect(docInit?.data).toBeInstanceOf(Uint8Array);
		expect(Array.from(docInit?.data as Uint8Array)).toEqual([1, 2, 3]);
		expect(text).toContain('Page 1 Hello');
		expect(text).toContain('Page 2 Hello');
		expect(mockPageCleanup).toHaveBeenCalledTimes(2);
		expect(mockPdfCleanup).toHaveBeenCalledTimes(1);
		expect(mockTaskDestroy).toHaveBeenCalledTimes(1);
	});

	it('잘못된 PDF 데이터 오류 시 예외를 전파하지 않고 빈 문자열을 반환한다', async () => {
		const mockTaskDestroy = vi.fn().mockResolvedValue(undefined);
		mockGetDocument.mockReturnValue({
			promise: Promise.reject(new Error('Invalid PDF structure')),
			destroy: mockTaskDestroy,
		});

		const text = await PdfParser.parse(new Uint8Array([0, 0]).buffer);
		expect(text).toBe('');
		expect(mockTaskDestroy).toHaveBeenCalledTimes(1);
	});

	it('loadPdfJs가 실패하거나 유효하지 않은 객체를 반환하면 빈 문자열을 반환한다', async () => {
		mockLoadPdfJs.mockResolvedValueOnce(null);
		expect(await PdfParser.parse(new Uint8Array([1, 2, 3]).buffer)).toBe('');
		expect(mockGetDocument).not.toHaveBeenCalled();

		mockLoadPdfJs.mockRejectedValueOnce(new Error('PDF.js load failed'));
		expect(await PdfParser.parse(new Uint8Array([1, 2, 3]).buffer)).toBe('');
		expect(mockGetDocument).not.toHaveBeenCalled();
	});
});
