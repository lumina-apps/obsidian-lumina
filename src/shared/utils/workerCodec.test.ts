/**
 * workerCodec.test.ts
 * DecompressionStream 네이티브 경로 및 구형 WebView(iOS 16.3 이하 등) fflate 폴백 검증
 */
import { deflateSync } from 'zlib';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { decompressWorkerCode } from './workerCodec';

const ASCII_WORKER_SAMPLE = 'self.onmessage = (e) => { self.postMessage({ ok: true, id: e.data.id }); };';
const UTF8_LOCALE_SAMPLE = JSON.stringify({
	common: { save: '저장', cancel: 'キャンセル', greeting: 'Hello 🚀 世界' },
	nested: { message: '한글·日本語·中文·한국어 테스트 ✨' },
});

function toZlibBase64(text: string): string {
	return deflateSync(Buffer.from(text, 'utf8'), { level: 9 }).toString('base64');
}

describe('decompressWorkerCode', () => {
	afterEach(() => {
		vi.unstubAllGlobals();
	});

	it('DecompressionStream 미지원 환경(undefined)에서 fflate 폴백으로 ASCII 및 멀티바이트 UTF-8을 복원한다', async () => {
		vi.stubGlobal('DecompressionStream', undefined);

		const asciiResult = await decompressWorkerCode(toZlibBase64(ASCII_WORKER_SAMPLE));
		const utf8Result = await decompressWorkerCode(toZlibBase64(UTF8_LOCALE_SAMPLE));

		expect(asciiResult).toBe(ASCII_WORKER_SAMPLE);
		expect(utf8Result).toBe(UTF8_LOCALE_SAMPLE);
	});

	it('DecompressionStream이 정상 동작하는 환경에서는 네이티브 경로로 복원한다', async () => {
		const ctorSpy = vi.fn(function (format: string) {
			expect(format).toBe('deflate');
			return new TransformStream<Uint8Array, Uint8Array>({
				transform(chunk, controller) {
					controller.enqueue(chunk);
				},
			});
		});
		const mockResponseText = vi.fn().mockResolvedValue(UTF8_LOCALE_SAMPLE);
		const mockReadableStream = vi.fn(function (underlyingSource: UnderlyingSource<Uint8Array>) {
			return {
				pipeThrough: (transform: unknown) => {
					expect(transform).toBeTruthy();
					underlyingSource.start?.({
						enqueue: vi.fn(),
						close: vi.fn(),
					} as unknown as ReadableStreamDefaultController<Uint8Array>);
					return { __mockStream: true };
				},
			};
		});
		const mockResponse = vi.fn(function () {
			return { text: mockResponseText };
		});

		vi.stubGlobal('DecompressionStream', ctorSpy);
		vi.stubGlobal('ReadableStream', mockReadableStream);
		vi.stubGlobal('Response', mockResponse);

		const result = await decompressWorkerCode(toZlibBase64(UTF8_LOCALE_SAMPLE));

		expect(result).toBe(UTF8_LOCALE_SAMPLE);
		expect(ctorSpy).toHaveBeenCalledWith('deflate');
		expect(mockResponseText).toHaveBeenCalledTimes(1);
	});

	it('DecompressionStream 생성자가 예외를 던지면 fflate 폴백으로 복원한다', async () => {
		const throwingCtor = vi.fn(function () {
			throw new TypeError('Unsupported decompression format: deflate');
		});
		vi.stubGlobal('DecompressionStream', throwingCtor);

		const result = await decompressWorkerCode(toZlibBase64(UTF8_LOCALE_SAMPLE));

		expect(throwingCtor).toHaveBeenCalledWith('deflate');
		expect(result).toBe(UTF8_LOCALE_SAMPLE);
	});

	it('손상된 비-zlib Base64 데이터는 예외를 그대로 전파한다', async () => {
		vi.stubGlobal('DecompressionStream', undefined);
		const corrupted = Buffer.from('not-a-valid-zlib-stream', 'utf8').toString('base64');

		await expect(decompressWorkerCode(corrupted)).rejects.toThrow();
	});
});
