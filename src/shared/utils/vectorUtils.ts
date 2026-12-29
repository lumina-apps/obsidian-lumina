/**
 * vectorUtils.ts
 *
 * 임베딩 벡터 중심(Centroid) 계산 및 중복 임계값 판별 공용 유틸리티.
 * RAG와 Vault Health가 교차 의존성 없이 공유합니다.
 */

/**
 * 벡터가 비어 있지 않고 모든 원소가 유한한 숫자(`NaN`/`Infinity` 제외)인지 확인합니다.
 */
export function isFiniteVector(vec: ArrayLike<number> | null | undefined): boolean {
	if (!vec || vec.length === 0) return false;
	for (let i = 0; i < vec.length; i++) {
		if (!Number.isFinite(vec[i])) return false;
	}
	return true;
}

/**
 * 중복 노트 판정에 사용할 코사인 유사도 임계값을 반환합니다.
 * 사용자 설정값(> 0)이 있으면 우선 적용하고, 없으면 모델 특성에 따라
 * 내장 Granite 0.90, 그 외 모델 0.85를 사용합니다.
 */
export function getDuplicateThreshold(
	modelName?: string,
	userThreshold?: number,
): number {
	if (typeof userThreshold === 'number' && Number.isFinite(userThreshold) && userThreshold > 0) {
		return userThreshold;
	}
	return modelName?.toLowerCase().includes('granite-embedding') ? 0.90 : 0.85;
}

/**
 * 임베딩 모델 특성과 사용자 설정을 반영하여 적응형 최소 코사인 유사도 임계값을 반환합니다.
 * 내장 Granite 모델은 기본 코사인 유사도 분포가 높은 편(0.55~0.85)이나,
 * OpenAI(text-embedding-3-*), Gemini, Nomic, BGE 등 외부 모델은 연관 문서도 0.30~0.55 구간에 분포합니다.
 */
export function getAdaptiveMinSimilarity(
	baseThreshold: number,
	modelName?: string,
	userMinSimilarity?: number,
): number {
	if (typeof userMinSimilarity === 'number' && Number.isFinite(userMinSimilarity) && userMinSimilarity > 0) {
		return userMinSimilarity;
	}
	if (!modelName) return baseThreshold;

	const lower = modelName.toLowerCase();
	const isDefaultGranite = lower.includes('granite-embedding');
	if (isDefaultGranite) {
		return baseThreshold;
	}

	// 커스텀/클라우드 임베딩 모델은 코사인 분포 스케일에 맞춰 임계값 보정
	return Math.max(0.25, Number((baseThreshold * 0.55).toFixed(2)));
}

/**
 * 문서의 여러 하위 청크 임베딩으로부터 L2 정규화된 대표 중심 벡터(Centroid)를 계산합니다.
 * 단일 첫 청크(200자)만 사용할 때 발생하는 제목/템플릿 편향을 방지합니다.
 */
export function computeCentroidEmbedding(
	chunks: ReadonlyArray<{ embedding?: number[] | Float32Array }>,
	maxSamples = 16,
): number[] | null {
	const valid = chunks.filter((c) => isFiniteVector(c.embedding));
	if (valid.length === 0) return null;
	if (valid.length === 1) return Array.from(valid[0].embedding!);

	const dim = valid[0].embedding!.length;
	const sampled: typeof valid = [];
	if (valid.length <= maxSamples) {
		sampled.push(...valid);
	} else {
		const step = (valid.length - 1) / (maxSamples - 1);
		for (let i = 0; i < maxSamples; i++) {
			sampled.push(valid[Math.round(i * step)]);
		}
	}

	const sum = new Float64Array(dim);
	let count = 0;
	for (const c of sampled) {
		const emb = c.embedding!;
		if (emb.length !== dim) continue;
		for (let d = 0; d < dim; d++) {
			sum[d] += emb[d];
		}
		count++;
	}
	if (count === 0) return null;

	let normSq = 0;
	for (let d = 0; d < dim; d++) {
		sum[d] /= count;
		normSq += sum[d] * sum[d];
	}
	const norm = Math.sqrt(normSq);
	if (!Number.isFinite(norm)) return null;
	const result = new Array<number>(dim);
	if (norm > 0) {
		for (let d = 0; d < dim; d++) {
			result[d] = sum[d] / norm;
		}
	} else {
		for (let d = 0; d < dim; d++) {
			result[d] = sum[d];
		}
	}
	return isFiniteVector(result) ? result : null;
}
