/**
 * wasmPathResolver.ts
 *
 * 오프라인·폐쇄망 및 CDN 장애 상황에서도 ONNX Runtime WASM(.mjs / .wasm)을
 * 안정적으로 로드하기 위한 다단계 경로 해석기입니다.
 *
 * 우선순위:
 * 1. 로컬 플러그인 디렉토리(pluginDir) 내 파일
 * 2. Web Cache API(lumina-ort-wasm-v3.8.1)에 영속 캐시된 파일
 * 3. jsDelivr CDN 다운로드 후 Cache API 영속 저장
 * 4. 최후 폴백으로 기존 CDN 베이스 URL 문자열 반환
 *
 * ⚠️ 순수 Web Worker API만 사용 (Obsidian API, Node.js fs 사용 금지).
 */

export const WASM_CDN_BASE = 'https://cdn.jsdelivr.net/npm/@huggingface/transformers@3.8.1/dist/';
export const WASM_CACHE_NAME = 'lumina-ort-wasm-v3.8.1';
export const WASM_MJS_FILE = 'ort-wasm-simd-threaded.jsep.mjs';
export const WASM_BIN_FILE = 'ort-wasm-simd-threaded.jsep.wasm';

export type ResolvedWasmPaths = string | { mjs: string; wasm: string };

export interface WasmResolutionResult {
	wasmPaths: ResolvedWasmPaths;
	blobUrls: string[];
	source: 'plugin-dir' | 'cache' | 'cdn-cached' | 'cdn-fallback';
}

/**
 * Obsidian getResourcePath가 붙이는 쿼리 파라미터(?timestamp)를 제거하고 trailing slash를 보장합니다.
 */
export function normalizeWasmBaseUrl(dir: string): string {
	const withoutQuery = dir.split('?')[0].split('#')[0].trim();
	if (!withoutQuery) return '';
	return withoutQuery.endsWith('/') ? withoutQuery : `${withoutQuery}/`;
}

/** Response 본문을 지정 MIME 타입의 Blob URL로 변환합니다. */
async function responseToBlobUrl(res: Response, mimeType: string): Promise<{ url: string; buffer: ArrayBuffer }> {
	const buffer = await res.arrayBuffer();
	const blob = new Blob([buffer], { type: mimeType });
	const url = URL.createObjectURL(blob);
	return { url, buffer };
}

/** 주어진 베이스 URL에서 .mjs 및 .wasm 파일을 fetch해 Blob URL 쌍을 생성합니다. */
async function tryFetchWasmPair(
	basePrefix: string,
): Promise<{ mjsUrl: string; wasmUrl: string; mjsBuffer: ArrayBuffer; wasmBuffer: ArrayBuffer } | null> {
	try {
		// 순수 Web Worker 컨텍스트에서는 Obsidian requestUrl을 사용할 수 없어 self.fetch를 사용합니다.
		const [mjsRes, wasmRes] = await Promise.all([
			self.fetch(`${basePrefix}${WASM_MJS_FILE}`),
			self.fetch(`${basePrefix}${WASM_BIN_FILE}`),
		]);
		if (!mjsRes.ok || !wasmRes.ok) {
			return null;
		}
		const [mjsData, wasmData] = await Promise.all([
			responseToBlobUrl(mjsRes, 'application/javascript'),
			responseToBlobUrl(wasmRes, 'application/wasm'),
		]);
		return {
			mjsUrl: mjsData.url,
			wasmUrl: wasmData.url,
			mjsBuffer: mjsData.buffer,
			wasmBuffer: wasmData.buffer,
		};
	} catch {
		return null;
	}
}

/**
 * ONNX Runtime WASM 경로를 로컬 → Cache API → CDN(캐시 저장) → CDN URL 폴백 순으로 해석합니다.
 */
export async function resolveOrtWasmPaths(pluginDir?: string): Promise<WasmResolutionResult> {
	// 1순위: 로컬 플러그인 디렉토리(pluginDir) 확인
	if (pluginDir) {
		const localPrefix = normalizeWasmBaseUrl(pluginDir);
		if (localPrefix) {
			const localPair = await tryFetchWasmPair(localPrefix);
			if (localPair) {
				return {
					wasmPaths: { mjs: localPair.mjsUrl, wasm: localPair.wasmUrl },
					blobUrls: [localPair.mjsUrl, localPair.wasmUrl],
					source: 'plugin-dir',
				};
			}
		}
	}

	const cdnMjsUrl = `${WASM_CDN_BASE}${WASM_MJS_FILE}`;
	const cdnWasmUrl = `${WASM_CDN_BASE}${WASM_BIN_FILE}`;

	// 2순위: Web Cache API에서 오프라인 캐시 히트 조회
	let cache: Cache | null = null;
	if (typeof caches !== 'undefined' && typeof caches.open === 'function') {
		try {
			cache = await caches.open(WASM_CACHE_NAME);
			const [cachedMjs, cachedWasm] = await Promise.all([
				cache.match(cdnMjsUrl),
				cache.match(cdnWasmUrl),
			]);
			if (cachedMjs && cachedWasm) {
				const [mjsData, wasmData] = await Promise.all([
					responseToBlobUrl(cachedMjs, 'application/javascript'),
					responseToBlobUrl(cachedWasm, 'application/wasm'),
				]);
				return {
					wasmPaths: { mjs: mjsData.url, wasm: wasmData.url },
					blobUrls: [mjsData.url, wasmData.url],
					source: 'cache',
				};
			}
		} catch {
			cache = null;
		}
	}

	// 3순위: CDN에서 다운로드 후 다음 오프라인 실행을 위해 Cache API에 저장
	const cdnPair = await tryFetchWasmPair(WASM_CDN_BASE);
	if (cdnPair) {
		if (cache) {
			try {
				await Promise.all([
					cache.put(
						cdnMjsUrl,
						new Response(cdnPair.mjsBuffer, {
							status: 200,
							headers: { 'Content-Type': 'application/javascript' },
						}),
					),
					cache.put(
						cdnWasmUrl,
						new Response(cdnPair.wasmBuffer, {
							status: 200,
							headers: { 'Content-Type': 'application/wasm' },
						}),
					),
				]);
			} catch {
				// 캐시 용량 초과 또는 보안 정책 오류 시에도 현재 세션의 Blob URL 실행은 유지
			}
		}
		return {
			wasmPaths: { mjs: cdnPair.mjsUrl, wasm: cdnPair.wasmUrl },
			blobUrls: [cdnPair.mjsUrl, cdnPair.wasmUrl],
			source: 'cdn-cached',
		};
	}

	// 4순위: 최후 폴백 (기존 CDN 베이스 문자열 반환)
	return {
		wasmPaths: WASM_CDN_BASE,
		blobUrls: [],
		source: 'cdn-fallback',
	};
}

/** 생성된 WASM Blob URL을 안전하게 해제합니다. */
export function revokeWasmBlobUrls(urls: string[]): void {
	for (const url of urls) {
		try {
			URL.revokeObjectURL(url);
		} catch {
			// 이미 해제되었거나 미지원 환경인 경우 무시
		}
	}
}
