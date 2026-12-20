import { create, insertMultiple, search, removeMultiple, type AnyOrama } from '@orama/orama';
import type { ChildChunk } from '../../shared/types/rag.types';
import { tokenizeCjkBigram } from './utils/tokenizer';

const EMPTY_VECTOR_PLACEHOLDER: number[] = [];
const ORAMA_INSERT_BATCH_SIZE = 2000;

export class OramaStore {
	private db: AnyOrama | null = null;
	private dimension: number;

	private cjkBigramTokenizer(this: void, raw: string): string[] {
		return tokenizeCjkBigram(raw, { deduplicate: true });
	}

	constructor(dimension: number) {
		this.dimension = dimension;
	}

	/** Orama DB를 초기화합니다. */
	async init(): Promise<void> {
		this.db = create({
			schema: {
				id: 'string',
				parentId: 'string',
				path: 'enum',
				text: 'string',
				contextPrefix: 'string',
				embedding: `vector[${this.dimension}]`,
			},
			components: {
				tokenizer: {
					language: 'multilingual',
					normalizationCache: new Map(),
					tokenize: this.cjkBigramTokenizer
				}
			}
		});
	}

	/** 여러 ChildChunk를 Orama DB에 일괄 삽입합니다. */
	async insertChunks(chunks: ChildChunk[]): Promise<void> {
		if (!this.db) throw new Error('OramaStore not initialized');

		const validChunks = chunks.filter((c) => c.embedding && c.embedding.length > 0);
		if (validChunks.length === 0) return;

		for (let i = 0; i < validChunks.length; i += ORAMA_INSERT_BATCH_SIZE) {
			const slice = validChunks.slice(i, i + ORAMA_INSERT_BATCH_SIZE);
			const records = slice.map((c) => ({
				id: c.id,
				parentId: c.parentId,
				path: c.path,
				text: c.text,
				contextPrefix: c.contextPrefix ?? '',
				embedding: Array.from(c.embedding!),
			}));

			await insertMultiple(this.db, records);

			// Orama 벡터 인덱스에 Float32Array로 복사된 후 documentsStore 내부의 중복 number[] 참조 해제
			for (const r of records) {
				r.embedding = EMPTY_VECTOR_PLACEHOLDER;
			}
		}
	}

	/** 특정 ID 목록에 해당하는 하위 청크들을 삭제합니다. */
	async deleteByIds(ids: string[]): Promise<void> {
		if (!this.db || ids.length === 0) return;
		await removeMultiple(this.db, ids);
	}

	/** allowedPaths/excludedPaths 조건을 Orama where 절에 적용합니다. 빈 allowedPaths면 false를 반환합니다. */
	private applyPathFilter(
		searchParams: Parameters<typeof search>[1],
		allowedPaths?: string | string[] | null,
		excludedPaths?: string[] | null,
	): boolean {
		if (allowedPaths !== undefined && allowedPaths !== null) {
			if (typeof allowedPaths === 'string') {
				searchParams.where = { path: { eq: allowedPaths } };
			} else if (Array.isArray(allowedPaths)) {
				if (allowedPaths.length === 0) return false;
				if (allowedPaths.length === 1) {
					searchParams.where = { path: { eq: allowedPaths[0] } };
				} else {
					searchParams.where = { path: { in: allowedPaths } };
				}
			}
		} else if (excludedPaths && excludedPaths.length > 0) {
			searchParams.where = { path: { nin: excludedPaths } };
		}
		return true;
	}

	/** 쿼리 벡터와 유사한 하위 청크들을 검색합니다. */
	async search(
		queryEmbedding: number[] | Float32Array,
		limit: number,
		allowedPaths?: string | string[] | null,
		excludedPaths?: string[] | null,
	): Promise<{ id: string; score: number; activeDocument: Record<string, unknown> }[]> {
		if (!this.db) throw new Error('OramaStore not initialized');

		const searchParams: Parameters<typeof search>[1] = {
			mode: 'vector',
			vector: {
				value: Array.from(queryEmbedding),
				property: 'embedding',
			},
			limit,
			similarity: 0.0, // 필터링은 외부에서 수행
		};

		if (!this.applyPathFilter(searchParams, allowedPaths, excludedPaths)) {
			return [];
		}

		const results = await search(this.db, searchParams);

		return results.hits.map(hit => ({
			id: hit.id,
			score: hit.score,
			activeDocument: hit.document as Record<string, unknown>,
		}));
	}

	/** 쿼리 텍스트에 기반해 BM25/Full-text 검색을 수행하여 하위 청크들을 찾습니다. */
	async searchFulltext(
		query: string,
		limit: number,
		allowedPaths?: string | string[] | null,
		excludedPaths?: string[] | null,
	): Promise<{ id: string; parentId: string }[]> {
		if (!this.db) throw new Error('OramaStore not initialized');
		
		const searchParams: Parameters<typeof search>[1] = {
			term: query,
			limit,
			properties: ['text', 'contextPrefix'],
		};

		if (!this.applyPathFilter(searchParams, allowedPaths, excludedPaths)) {
			return [];
		}

		const results = await search(this.db, searchParams);

		return results.hits.map(hit => ({
			id: hit.id,
			parentId: (hit.document as Record<string, unknown>).parentId as string,
		}));
	}

	/** DB 초기화 */
	async clear(): Promise<void> {
		await this.init(); // 새 인스턴스로 덮어쓰기
	}
}
