interface NodeFS {
	promises: {
		readFile(path: string, encoding: string): Promise<string>;
		writeFile(path: string, data: string, encoding: string): Promise<void>;
		mkdir(path: string, options?: { recursive: boolean }): Promise<void>;
	};
}

interface NodePath {
	dirname(path: string): string;
}

import { debugLogger } from '../../../shared/debugLogger';

/** 디스크 캐시 파일의 각 항목 타입 */
type CacheEntry = [string, number[] | undefined, number];

/** Node.js fs/path 모듈을 데스크탑 환경에서만 안전하게 획득합니다. */
function loadNodeModules(): { fs: NodeFS; path: NodePath } | null {
	try {
		const requireFn = (typeof require !== 'undefined'
			? require
			: (_id: string) => { throw new Error('require not available'); }) as (id: string) => unknown;
		return {
			fs: requireFn('fs') as NodeFS,
			path: requireFn('path') as NodePath,
		};
	} catch {
		return null;
	}
}

export class EmbeddingCacheManager {
	// JS Map 삽입 순서 기반 O(1) LRU 캐시 (앞쪽이 가장 오래됨, 뒤쪽이 가장 최근)
	private embedCache = new Map<string, number[]>();
	private readonly MAX_CACHE_ENTRIES = 5_000;

	private cacheFilePath: string | null = null;
	private loadedFilePath: string | null = null;
	private loadPromise: Promise<void> | null = null;

	private saveInProgress = false;
	private pendingSave = false;
	private saveWaiters: Array<() => void> = [];

	public init(cacheDir: string, modelName: string): void {
		try {
			const safeName = modelName.replace(/[^a-zA-Z0-9._-]/g, '_');
			const nextPath = `${cacheDir.replace(/\\/g, '/')}/embed_cache_${safeName}.json`;
			// 동일 파일로 이미 로드 완료되었거나 로드 중이면 중복 디스크 읽기와 저장 경합을 방지
			if (this.cacheFilePath === nextPath && (this.loadedFilePath === nextPath || this.loadPromise !== null)) {
				return;
			}
			this.cacheFilePath = nextPath;
			this.loadedFilePath = null;
			const p = this.loadEmbedCache()
				.then(() => {
					if (this.cacheFilePath === nextPath) {
						this.loadedFilePath = nextPath;
					}
				})
				.catch((err: unknown) => {
					debugLogger.logWarn('rag', `[EmbeddingWorker] embed cache load failed: ${err}`);
				})
				.finally(() => {
					if (this.loadPromise === p) {
						this.loadPromise = null;
					}
				});
			this.loadPromise = p;
		} catch {
			this.cacheFilePath = null;
			this.loadedFilePath = null;
			this.loadPromise = null;
		}
	}

	/** 진행 중인 초기 디스크 캐시 로드가 완료될 때까지 대기합니다. */
	public async ensureLoaded(): Promise<void> {
		if (this.loadPromise) {
			await this.loadPromise;
		}
	}

	public get(key: string): number[] | undefined {
		const v = this.embedCache.get(key);
		if (!v) return undefined;
		// LRU 갱신: 삭제 후 재삽입하여 가장 최근 위치(맨 뒤)로 이동
		this.embedCache.delete(key);
		this.embedCache.set(key, v);
		return v;
	}

	public set(key: string, embedding: number[]): void {
		try {
			this.embedCache.delete(key);
			this.embedCache.set(key, embedding);
		} catch {
			// 맵 용량 초과 등으로 set 실패 시 무시 (LRU 정리가 이후 처리)
		}
	}

	/** 메모리 캐시 및 디스크 저장 경로 초기화 (플러그인 리셋 시 사용) */
	public clear(): void {
		this.embedCache.clear();
		this.cacheFilePath = null;
		this.loadedFilePath = null;
		this.loadPromise = null;
		this.pendingSave = false;
	}

	public trimCacheIfNecessary(): void {
		if (this.embedCache.size <= this.MAX_CACHE_ENTRIES) return;
		const toRemove = Math.floor(this.MAX_CACHE_ENTRIES / 2);
		let removed = 0;
		for (const key of this.embedCache.keys()) {
			if (removed >= toRemove) break;
			this.embedCache.delete(key);
			removed++;
		}
	}

	/** 디스크에서 임베딩 캐시 로드 */
	private async loadEmbedCache(): Promise<void> {
		if (!this.cacheFilePath) return;
		const node = loadNodeModules();
		if (!node) return;
		try {
			const data = await node.fs.promises.readFile(this.cacheFilePath, 'utf-8');
			const parsed: unknown = JSON.parse(data);
			if (!Array.isArray(parsed)) return;

			const validEntries: Array<{ key: string; embedding: number[]; access: number }> = [];
			let fallbackAccess = 1;
			for (const entry of parsed) {
				if (!Array.isArray(entry) || typeof entry[0] !== 'string' || !Array.isArray(entry[1])) continue;
				const key: string = entry[0];
				const rawEmbedding: unknown[] = entry[1];
				if (!rawEmbedding.every((v): v is number => typeof v === 'number')) continue;
				const accessVal: number = typeof entry[2] === 'number' ? entry[2] : fallbackAccess++;
				validEntries.push({ key, embedding: rawEmbedding, access: accessVal });
			}

			// access 오름차순으로 삽입해 Map 삽입 순서가 LRU 순서를 반영하도록 복원
			validEntries.sort((a, b) => a.access - b.access);
			for (const item of validEntries) {
				this.embedCache.delete(item.key);
				this.embedCache.set(item.key, item.embedding);
			}
		} catch (e: unknown) {
			if ((e as { code?: string })?.code !== 'ENOENT') {
				debugLogger.logWarn('rag', `[EmbeddingWorker] loadEmbedCache failed: ${e instanceof Error ? e.message : String(e)}`);
			}
		}
	}

	/** 디스크에 임베딩 캐시 저장 (기존 [key, embedding, accessOrder] 튜플 포맷 유지) */
	private async saveEmbedCache(): Promise<void> {
		if (!this.cacheFilePath) return;
		const node = loadNodeModules();
		if (!node) return;
		try {
			const allEntries = Array.from(this.embedCache.entries());
			const out: CacheEntry[] = [];
			const startIdx = Math.max(0, allEntries.length - this.MAX_CACHE_ENTRIES);
			// 최신 항목부터 역순으로 저장 (기존 포맷 호환)
			for (let i = allEntries.length - 1; i >= startIdx; i--) {
				const [key, embedding] = allEntries[i];
				out.push([key, embedding, i + 1]);
			}
			const dir = node.path.dirname(this.cacheFilePath);
			await node.fs.promises.mkdir(dir, { recursive: true });
			await node.fs.promises.writeFile(this.cacheFilePath, JSON.stringify(out), 'utf-8');
		} catch (e: unknown) {
			debugLogger.logWarn('rag', `[EmbeddingWorker] saveEmbedCache failed: ${e instanceof Error ? e.message : String(e)}`);
		}
	}

	/** 메모리 캐시 → 디스크 영속화 */
	public async persistCache(): Promise<void> {
		if (!this.cacheFilePath) return;
		// 초기 로드가 끝나기 전 빈 캐시로 디스크 파일을 덮어쓰지 않도록 대기
		await this.ensureLoaded();
		if (!this.cacheFilePath) return;
		if (this.saveInProgress) {
			this.pendingSave = true;
			return new Promise<void>((resolve) => {
				this.saveWaiters.push(resolve);
			});
		}

		this.saveInProgress = true;
		try {
			await this.saveEmbedCache();
			while (this.pendingSave) {
				this.pendingSave = false;
				await this.saveEmbedCache();
			}
		} finally {
			this.saveInProgress = false;
			const waiters = this.saveWaiters.splice(0);
			for (const w of waiters) {
				try {
					w();
				} catch {
					// waiter 실행 실패는 무시
				}
			}
		}
	}
}
