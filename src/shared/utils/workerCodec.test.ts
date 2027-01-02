/**
 * workerCodec.test.ts
 * DecompressionStream 네이티브 경로 및 구형 WebView(iOS 16.3 이하 등) fflate 폴백 검증
 */
import { deflateSync } from 'zlib';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { decodeBase91, decompressWorkerCode } from './workerCodec';

const BASE91_PREFIX = 'b91:';
const BASE91_ALPHABET =
	'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789!#$%&()*+,-./:;<=>?@[]^_{|}~ ';

function encodeBase91(buf: Uint8Array): string {
	let b = 0;
	let n = 0;
	let out = '';
	for (let i = 0; i < buf.length; i++) {
		b |= buf[i] << n;
		n += 8;
		if (n > 13) {
			let v = b & 8191;
			if (v > 88) {
				b >>= 13;
				n -= 13;
			} else {
				v = b & 16383;
				b >>= 14;
				n -= 14;
			}
			out += BASE91_ALPHABET[v % 91] + BASE91_ALPHABET[(v / 91) | 0];
		}
	}
	if (n > 0) {
		out += BASE91_ALPHABET[b % 91];
		if (n > 7 || b > 90) {
			out += BASE91_ALPHABET[(b / 91) | 0];
		}
	}
	return BASE91_PREFIX + out;
}

const ASCII_WORKER_SAMPLE = 'self.onmessage = (e) => { self.postMessage({ ok: true, id: e.data.id }); };';
const UTF8_LOCALE_SAMPLE = JSON.stringify({
	common: { save: '저장', cancel: 'キャンセル', greeting: 'Hello 🚀 世界' },
	nested: { message: '한글·日本語·中文·한국어 테스트 ✨' },
});

function toZlibBase64(text: string): string {
	return deflateSync(Buffer.from(text, 'utf8'), { level: 9 }).toString('base64');
}

function toZlibBase91(text: string): string {
	return encodeBase91(deflateSync(Buffer.from(text, 'utf8'), { level: 9 }));
}

describe('decodeBase91', () => {
	it('빈 버퍼, 모든 단일 바이트 값, 다양한 길이(13/14비트 경계 포함)를 바이트 단위로 왕복 복원한다', () => {
		const samples: Uint8Array[] = [
			new Uint8Array(0),
			new Uint8Array([88, 0]),
			new Uint8Array([89, 0]),
			new Uint8Array([0, 88, 89, 90, 91, 255]),
		];
		for (let byte = 0; byte <= 255; byte++) {
			samples.push(new Uint8Array([byte]));
		}
		for (let len = 1; len <= 64; len++) {
			const buf = new Uint8Array(len);
			for (let i = 0; i < len; i++) {
				buf[i] = (i * 37 + len * 13) & 0xff;
			}
			samples.push(buf);
		}

		for (const sample of samples) {
			const encoded = encodeBase91(sample).slice(BASE91_PREFIX.length);
			expect(decodeBase91(encoded)).toEqual(sample);
		}
	});

	it('허용 알파벳 외 문자가 포함되면 예외를 던진다', () => {
		for (const invalid of ['"', '\\', "'", '`', '\n', '한']) {
			expect(() => decodeBase91(`AB${invalid}CD`)).toThrow(/Invalid Base91 character/);
		}
	});
});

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

	it('DecompressionStream 미지원 환경에서 Base91 페이로드를 fflate 폴백으로 복원한다', async () => {
		vi.stubGlobal('DecompressionStream', undefined);

		const asciiResult = await decompressWorkerCode(toZlibBase91(ASCII_WORKER_SAMPLE));
		const utf8Result = await decompressWorkerCode(toZlibBase91(UTF8_LOCALE_SAMPLE));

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
		const b91Result = await decompressWorkerCode(toZlibBase91(UTF8_LOCALE_SAMPLE));

		expect(result).toBe(UTF8_LOCALE_SAMPLE);
		expect(b91Result).toBe(UTF8_LOCALE_SAMPLE);
		expect(ctorSpy).toHaveBeenCalledWith('deflate');
		expect(mockResponseText).toHaveBeenCalledTimes(2);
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

	it('손상된 비-zlib Base64 및 Base91 데이터는 예외를 그대로 전파한다', async () => {
		vi.stubGlobal('DecompressionStream', undefined);
		const corruptedB64 = Buffer.from('not-a-valid-zlib-stream', 'utf8').toString('base64');
		const corruptedB91 = encodeBase91(Buffer.from('not-a-valid-zlib-stream', 'utf8'));

		await expect(decompressWorkerCode(corruptedB64)).rejects.toThrow();
		await expect(decompressWorkerCode(corruptedB91)).rejects.toThrow();
	});
});
