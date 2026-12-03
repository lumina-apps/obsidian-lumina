import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
	resolveOrtWasmPaths,
	revokeWasmBlobUrls,
	normalizeWasmBaseUrl,
	WASM_CDN_BASE,
	WASM_MJS_FILE,
	WASM_BIN_FILE,
	WASM_CACHE_NAME,
} from './wasmPathResolver';

describe('wasmPathResolver', () => {
	const origFetch = globalThis.fetch;
	const origCaches = globalThis.caches;
	const origCreateObjectURL = URL.createObjectURL;
	const origRevokeObjectURL = URL.revokeObjectURL;

	let blobCounter = 0;

	beforeEach(() => {
		blobCounter = 0;
		URL.createObjectURL = vi.fn(() => `blob:wasm-${++blobCounter}`);
		URL.revokeObjectURL = vi.fn();
	});

	afterEach(() => {
		globalThis.fetch = origFetch;
		Object.defineProperty(globalThis, 'caches', {
			value: origCaches,
			configurable: true,
			writable: true,
		});
		URL.createObjectURL = origCreateObjectURL;
		URL.revokeObjectURL = origRevokeObjectURL;
		vi.restoreAllMocks();
	});

	it('normalizeWasmBaseUrl은 쿼리 파라미터를 제거하고 trailing slash를 보장한다', () => {
		expect(normalizeWasmBaseUrl('app://local/vault/.obsidian/plugins/lumina?1700000000')).toBe(
			'app://local/vault/.obsidian/plugins/lumina/',
		);
		expect(normalizeWasmBaseUrl('app://local/plugin/')).toBe('app://local/plugin/');
		expect(normalizeWasmBaseUrl('   ')).toBe('');
	});

	it('1순위: pluginDir에 로컬 WASM 파일이 있으면 CDN/Cache 조회 없이 우선 로드한다', async () => {
		const fetchMock = vi.fn(async () => new Response(new Uint8Array([1, 2, 3]), { status: 200 }));
		globalThis.fetch = fetchMock as unknown as typeof fetch;

		const cachesOpenMock = vi.fn();
		Object.defineProperty(globalThis, 'caches', {
			value: { open: cachesOpenMock },
			configurable: true,
			writable: true,
		});

		const result = await resolveOrtWasmPaths('app://local/plugin?12345');

		expect(result.source).toBe('plugin-dir');
		expect(result.wasmPaths).toEqual({ mjs: 'blob:wasm-1', wasm: 'blob:wasm-2' });
		expect(result.blobUrls).toEqual(['blob:wasm-1', 'blob:wasm-2']);
		expect(fetchMock).toHaveBeenCalledWith(`app://local/plugin/${WASM_MJS_FILE}`);
		expect(fetchMock).toHaveBeenCalledWith(`app://local/plugin/${WASM_BIN_FILE}`);
		expect(cachesOpenMock).not.toHaveBeenCalled();
	});

	it('2순위: 오프라인 상태에서 Cache API에 파일이 있으면 네트워크 요청 없이 로드한다', async () => {
		const fetchMock = vi.fn(async () => {
			throw new Error('Offline');
		});
		globalThis.fetch = fetchMock as unknown as typeof fetch;

		const cacheStore = new Map<string, Response>([
			[`${WASM_CDN_BASE}${WASM_MJS_FILE}`, new Response(new Uint8Array([10]), { status: 200 })],
			[`${WASM_CDN_BASE}${WASM_BIN_FILE}`, new Response(new Uint8Array([20]), { status: 200 })],
		]);
		const fakeCache = {
			match: vi.fn(async (key: string) => cacheStore.get(key)),
			put: vi.fn(),
		};
		Object.defineProperty(globalThis, 'caches', {
			value: { open: vi.fn(async () => fakeCache) },
			configurable: true,
			writable: true,
		});

		const result = await resolveOrtWasmPaths('app://local/missing-plugin');

		expect(result.source).toBe('cache');
		expect(result.wasmPaths).toEqual({ mjs: 'blob:wasm-1', wasm: 'blob:wasm-2' });
		// pluginDir 2건 실패 후 CDN fetch는 호출되지 않아야 함
		expect(fetchMock).toHaveBeenCalledTimes(2);
		expect(fakeCache.put).not.toHaveBeenCalled();
	});

	it('3순위: 캐시 미스 시 CDN에서 내려받아 Cache API에 저장하고 Blob URL을 반환한다', async () => {
		const fetchMock = vi.fn(async () => new Response(new Uint8Array([42]), { status: 200 }));
		globalThis.fetch = fetchMock as unknown as typeof fetch;

		const fakeCache = {
			match: vi.fn(async () => undefined),
			put: vi.fn(async () => undefined),
		};
		const openMock = vi.fn(async () => fakeCache);
		Object.defineProperty(globalThis, 'caches', {
			value: { open: openMock },
			configurable: true,
			writable: true,
		});

		const result = await resolveOrtWasmPaths();

		expect(openMock).toHaveBeenCalledWith(WASM_CACHE_NAME);
		expect(result.source).toBe('cdn-cached');
		expect(result.wasmPaths).toEqual({ mjs: 'blob:wasm-1', wasm: 'blob:wasm-2' });
		expect(fakeCache.put).toHaveBeenCalledTimes(2);
	});

	it('4순위: 로컬·캐시·CDN 모두 실패하면 기본 CDN URL 문자열로 폴백한다', async () => {
		globalThis.fetch = vi.fn(async () => {
			throw new Error('Network disabled');
		}) as unknown as typeof fetch;
		Object.defineProperty(globalThis, 'caches', {
			value: undefined,
			configurable: true,
			writable: true,
		});

		const result = await resolveOrtWasmPaths('app://local/missing');

		expect(result.source).toBe('cdn-fallback');
		expect(result.wasmPaths).toBe(WASM_CDN_BASE);
		expect(result.blobUrls).toEqual([]);
	});

	it('revokeWasmBlobUrls는 전달된 모든 Blob URL을 해제한다', () => {
		revokeWasmBlobUrls(['blob:a', 'blob:b']);
		expect(URL.revokeObjectURL).toHaveBeenCalledTimes(2);
		expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:a');
		expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:b');
	});
});
