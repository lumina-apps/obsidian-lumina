/**
 * workerCodec.ts
 *
 * Deflate(zlib) 압축된 Base64 또는 Base91('b91:' 접두사) 문자열을 브라우저 네이티브 DecompressionStream으로 해제하며,
 * 미지원 구형 WebView(iOS 16.3 이하 등)나 스트림 실패 시 fflate(unzlibSync)로 폴백합니다.
 */
import { strFromU8, unzlibSync } from 'fflate';

const BASE91_PREFIX = 'b91:';
// 0x20..0x7E 인쇄 가능 ASCII 중 JS 문자열 이스케이프가 필요한 ", ', `, \ 4자만 제외한 91자 알파벳
const BASE91_ALPHABET =
	'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789!#$%&()*+,-./:;<=>?@[]^_{|}~ ';

const BASE91_DECODE_TABLE = new Int8Array(128).fill(-1);
for (let i = 0; i < BASE91_ALPHABET.length; i++) {
	BASE91_DECODE_TABLE[BASE91_ALPHABET.charCodeAt(i)] = i;
}

/**
 * Joachim Henke 표준 basE91 문자열을 원본 바이트 배열로 디코딩합니다.
 */
export function decodeBase91(encoded: string): Uint8Array {
	const out: number[] = [];
	let v = -1;
	let b = 0;
	let n = 0;
	for (let i = 0; i < encoded.length; i++) {
		const code = encoded.charCodeAt(i);
		const c = code < 128 ? BASE91_DECODE_TABLE[code] : -1;
		if (c === -1) {
			throw new Error(`Invalid Base91 character at index ${i}`);
		}
		if (v < 0) {
			v = c;
		} else {
			v += c * 91;
			b |= v << n;
			n += (v & 8191) > 88 ? 13 : 14;
			while (n > 7) {
				out.push(b & 255);
				b >>= 8;
				n -= 8;
			}
			v = -1;
		}
	}
	if (v > -1) {
		out.push((b | (v << n)) & 255);
	}
	return new Uint8Array(out);
}

export async function decompressWorkerCode(encoded: string): Promise<string> {
	let bytes: Uint8Array;
	if (encoded.startsWith(BASE91_PREFIX)) {
		bytes = decodeBase91(encoded.slice(BASE91_PREFIX.length));
	} else {
		const binString = atob(encoded);
		const len = binString.length;
		bytes = new Uint8Array(len);
		for (let i = 0; i < len; i++) {
			bytes[i] = binString.charCodeAt(i);
		}
	}

	if (
		typeof DecompressionStream === 'function' &&
		typeof ReadableStream === 'function' &&
		typeof Response === 'function'
	) {
		try {
			const stream = new ReadableStream({
				start(controller) {
					controller.enqueue(bytes);
					controller.close();
				},
			});

			const decompressedStream = stream.pipeThrough(new DecompressionStream('deflate'));
			const response = new Response(decompressedStream);
			return await response.text();
		} catch {
			// 구형 WebView/런타임에서 네이티브 스트림이 실패하면 fflate 폴백 사용
		}
	}

	// esbuild의 zlib.deflateSync(RFC 1950) 포맷에 맞춰 raw inflateSync가 아닌 unzlibSync 사용
	return strFromU8(unzlibSync(bytes));
}
