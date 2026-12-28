/**
 * healthScoreUtils.ts
 *
 * 볼트 건강검진 5개 지표의 감점 및 종합 건강 점수(0~100)를 계산하는 순수 유틸리티.
 * `core/store/healthStore.ts`, `features/rag` 등 상위/타 도메인이 역방향 의존 없이 재사용합니다.
 */

import type {
	HealthCategoryScore,
	HealthScanReport,
} from '../types/health.types';

/**
 * 비율 기반으로 항목별 감점을 계산합니다.
 * 소형·대형 볼트 모두 변별력을 갖도록 전체 마크다운 수(N) 대비 비율과 상한(maxPenalty)을 결합합니다.
 */
function computeCategoryPenalty(
	issueCount: number,
	totalMarkdown: number,
	maxPenalty: number,
	ratioForMaxPenalty: number,
): number {
	if (issueCount <= 0 || maxPenalty <= 0) return 0;
	const denom = Math.max(1, totalMarkdown);
	const ratio = issueCount / denom;
	const scaled = (ratio / ratioForMaxPenalty) * maxPenalty;
	// 문제가 1건 이상 있으면 최소 1점 감점해 100점과 구분
	return Math.min(maxPenalty, Math.max(1, Math.round(scaled)));
}

/**
 * 5개 지표의 이슈 개수를 바탕으로 0~100점 건강 점수와 항목별 감점 내역을 산출합니다.
 * RAG가 비활성/미인덱싱 상태이면 중복 항목을 제외하고 나머지 4개 항목(각 25점)으로 정규화합니다.
 */
export function calculateHealthScore(
	totalMarkdown: number,
	counts: {
		duplicates: number;
		orphans: number;
		brokenLinks: number;
		tagHygiene: number;
		staleTasks: number;
	},
	ragAvailable: boolean,
): {
	score: number;
	breakdown: HealthScanReport['breakdown'];
} {
	const cap = ragAvailable ? 20 : 25;

	const dupScore: HealthCategoryScore = ragAvailable
		? {
				count: counts.duplicates,
				penalty: computeCategoryPenalty(counts.duplicates, totalMarkdown, cap, 0.08),
				maxPenalty: cap,
			}
		: {
				count: 0,
				penalty: 0,
				maxPenalty: 0,
				skipped: true,
			};

	const orphanScore: HealthCategoryScore = {
		count: counts.orphans,
		penalty: computeCategoryPenalty(counts.orphans, totalMarkdown, cap, 0.2),
		maxPenalty: cap,
	};

	const brokenLinkScore: HealthCategoryScore = {
		count: counts.brokenLinks,
		penalty: computeCategoryPenalty(counts.brokenLinks, totalMarkdown, cap, 0.15),
		maxPenalty: cap,
	};

	const tagScore: HealthCategoryScore = {
		count: counts.tagHygiene,
		penalty: computeCategoryPenalty(counts.tagHygiene, totalMarkdown, cap, 0.25),
		maxPenalty: cap,
	};

	const staleScore: HealthCategoryScore = {
		count: counts.staleTasks,
		penalty: computeCategoryPenalty(counts.staleTasks, totalMarkdown, cap, 0.18),
		maxPenalty: cap,
	};

	const totalPenalty =
		dupScore.penalty +
		orphanScore.penalty +
		brokenLinkScore.penalty +
		tagScore.penalty +
		staleScore.penalty;

	return {
		score: Math.max(0, Math.min(100, 100 - totalPenalty)),
		breakdown: {
			duplicates: dupScore,
			orphans: orphanScore,
			brokenLinks: brokenLinkScore,
			tagHygiene: tagScore,
			staleTasks: staleScore,
		},
	};
}
