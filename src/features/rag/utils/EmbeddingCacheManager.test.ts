import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { EmbeddingCacheManager } from './EmbeddingCacheManager';

describe('EmbeddingCacheManager', () => {
	let tempDir: string;

	beforeEach(() => {
		tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lumina-embed-cache-'));
	});

	afterEach(() => {
		vi.restoreAllMocks();
		fs.rmSync(tempDir, { recursive: true, force: true });
	});

	it('set/get/clear가 정상 동작하고 없는 키는 undefined를 반환한다', () => {
		const mgr = new EmbeddingCacheManager();
		expect(mgr.get('missing')).toBeUndefined();

		mgr.set('k1', [0.1, 0.2, 0.3]);
		expect(mgr.get('k1')).toEqual([0.1, 0.2, 0.3]);

		mgr.clear();
		expect(mgr.get('k1')).toBeUndefined();
	});

	it('MAX_CACHE_ENTRIES(5000) 초과 시 LRU 기준으로 오래된 절반을 정리한다', () => {
		const mgr = new EmbeddingCacheManager();
		for (let i = 0; i < 5001; i++) {
			mgr.set(`k-${i}`, [i]);
		}

		// k-0을 최근에 접근해 LRU 순위를 최신으로 끌어올림
		expect(mgr.get('k-0')).toEqual([0]);

		mgr.trimCacheIfNecessary();

		// 최근 접근한 k-0과 최신 k-5000은 유지, 오래된 k-1은 제거되어야 함
		expect(mgr.get('k-0')).toEqual([0]);
		expect(mgr.get('k-5000')).toEqual([5000]);
		expect(mgr.get('k-1')).toBeUndefined();
	});

	it('init 후 persistCache로 디스크에 저장하고 새 인스턴스에서 복원한다', async () => {
		const mgr1 = new EmbeddingCacheManager();
		mgr1.init(tempDir, 'ibm-granite/model:v2');
		mgr1.set('hello', [1, 2, 3]);
		mgr1.set('world', [4, 5, 6]);

		await mgr1.persistCache();

		const expectedFile = path.join(tempDir, 'embed_cache_ibm-granite_model_v2.json');
		expect(fs.existsSync(expectedFile)).toBe(true);

		const mgr2 = new EmbeddingCacheManager();
		mgr2.init(tempDir, 'ibm-granite/model:v2');
		await vi.waitFor(() => {
			expect(mgr2.get('hello')).toEqual([1, 2, 3]);
			expect(mgr2.get('world')).toEqual([4, 5, 6]);
		});
	});

	it('동시 persistCache 호출은 직렬화되어 모두 완료된다', async () => {
		const mgr = new EmbeddingCacheManager();
		mgr.init(tempDir, 'concurrent-model');
		mgr.set('a', [0.5]);

		const p1 = mgr.persistCache();
		mgr.set('b', [0.6]);
		const p2 = mgr.persistCache();

		await Promise.all([p1, p2]);

		const filePath = path.join(tempDir, 'embed_cache_concurrent-model.json');
		const saved = JSON.parse(fs.readFileSync(filePath, 'utf8')) as Array<[string, number[], number]>;
		const keys = saved.map((e) => e[0]);
		expect(keys).toContain('a');
		expect(keys).toContain('b');
	});

	it('손상된 캐시 파일이나 잘못된 항목은 예외 없이 건너뛴다', async () => {
		const badFile = path.join(tempDir, 'embed_cache_bad-model.json');
		fs.writeFileSync(badFile, JSON.stringify([['valid', [1, 2], 5], ['bad', ['nan'], 6], 'not-array']), 'utf8');

		const mgr = new EmbeddingCacheManager();
		mgr.init(tempDir, 'bad-model');
		await mgr.ensureLoaded();
		expect(mgr.get('valid')).toEqual([1, 2]);
		expect(mgr.get('bad')).toBeUndefined();
	});

	it('초기 로드 직후 persistCache를 호출해도 기존 디스크 캐시를 빈 맵으로 덮어쓰지 않는다', async () => {
		const cacheFile = path.join(tempDir, 'embed_cache_race-model.json');
		fs.writeFileSync(cacheFile, JSON.stringify([['existing', [9, 8], 10]]), 'utf8');

		const mgr = new EmbeddingCacheManager();
		mgr.init(tempDir, 'race-model');
		// ensureLoaded()를 명시적으로 기다리지 않고 곧바로 persistCache 호출
		await mgr.persistCache();

		const saved = JSON.parse(fs.readFileSync(cacheFile, 'utf8')) as Array<[string, number[], number]>;
		expect(saved.map((e) => e[0])).toContain('existing');
		expect(mgr.get('existing')).toEqual([9, 8]);
	});
});
