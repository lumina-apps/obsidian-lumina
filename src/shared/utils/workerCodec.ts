/**
 * workerCodec.ts
 *
 * Deflate(zlib) 압축된 Base64 문자열을 브라우저 네이티브 DecompressionStream으로 해제하며,
 * 미지원 구형 WebView(iOS 16.3 이하 등)나 스트림 실패 시 fflate(unzlibSync)로 폴백합니다.
 */
import { strFromU8, unzlibSync } from 'fflate';

export async function decompressWorkerCode(base64: string): Promise<string> {
	const binString = atob(base64);
	const len = binString.length;
	const bytes = new Uint8Array(len);
	for (let i = 0; i < len; i++) {
		bytes[i] = binString.charCodeAt(i);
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
