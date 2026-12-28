/**
 * brokenLinkFixer.ts
 *
 * 깨진·미생성 [[링크]]에 대한 on-demand RAG 대체 노트 매칭, 변경 Diff 미리보기 및 일괄 수정을 담당합니다.
 * - `features/rag`를 직접 import하지 않고 `plugin.indexer` 공용 인터페이스를 통해서만 접근
 * - 모든 파일 수정은 스냅샷 히스토리에 기록되어 원클릭 롤백 지원
 */

import { App, TFile, normalizePath } from 'obsidian';
import type LuminaPlugin from '../../../main';
import { addBatchHistoryEntry } from '../../../core/store/batchStore';
import { debugLogger } from '../../../shared/debugLogger';
import type { BatchDiffLine, BatchSnapshotEntry } from '../../../shared/types/batch.types';
import type {
	BrokenLinkCandidate,
	BrokenLinkIssue,
} from '../../../shared/types/health.types';
import { isExcluded } from '../../../shared/utils/exclusions';
import { computeLineDiff } from '../../../shared/utils/lineDiff';
import { replaceWikiLinkTargetInMarkdown } from './wikilinkRewriter';
import { assertVaultHealthPro } from '../healthProGuard';
import { HealthPreviewStaleError, writePreviewsWithStaleCheck } from './previewApplyGuard';

export { HealthPreviewStaleError };

/** 깨진 링크 일괄 수정 단일 파일 미리보기 */
export interface BrokenLinkFilePreview {
	path: string;
	beforeContent: string;
	afterContent: string;
	diffLines: BatchDiffLine[];
	replacedTargets: string[];
}

/** 단일 깨진 링크 매핑 입력 */
export interface BrokenLinkFixMapping {
	targetLink: string;
	sourcePaths: readonly string[];
	replacementPath: string;
}

/** 깨진 링크 일괄 RAG 매칭 옵션 */
export interface BrokenLinkBatchMatchOptions {
	excludedPaths?: readonly string[];
	maxCandidates?: number;
	batchSize?: number;
	signal?: AbortSignal;
	onProgress?: (completed: number, total: number) => void;
}

const DEFAULT_BROKEN_LINK_EMBED_BATCH_SIZE = 16;

function isAbortError(err: unknown): boolean {
	return (err instanceof DOMException || err instanceof Error) && err.name === 'AbortError';
}

function throwIfAborted(signal?: AbortSignal): void {
	if (signal?.aborted) {
		throw new DOMException('Aborted', 'AbortError');
	}
}

function buildParentPathMap(indexer: LuminaPlugin['indexer']): Map<string, string> {
	const parentPathMap = new Map<string, string>();
	for (const p of indexer?.indexedParentChunks ?? []) {
		if (p.id && p.path) {
			parentPathMap.set(p.id, normalizePath(p.path));
		}
	}
	return parentPathMap;
}

async function resolveCandidatesWithVector(
	app: App,
	issue: BrokenLinkIssue,
	opts: {
		excluded: string[];
		maxCandidates: number;
		oramaDb: NonNullable<LuminaPlugin['indexer']>['oramaDb'];
		parentPathMap: ReadonlyMap<string, string>;
		query: string;
		queryVector?: number[];
	},
): Promise<BrokenLinkCandidate[]> {
	const candidateMap = new Map<string, BrokenLinkCandidate>();
	const upsertCandidate = (cand: BrokenLinkCandidate) => {
		const normPath = normalizePath(cand.path);
		if (isExcluded(normPath, opts.excluded)) return;
		const existing = app.vault.getAbstractFileByPath(normPath);
		if (!(existing instanceof TFile)) return;

		const prev = candidateMap.get(normPath);
		if (!prev || cand.score > prev.score) {
			candidateMap.set(normPath, {
				...cand,
				path: normPath,
				basename: existing.basename,
			});
		}
	};

	// 1차: 기존 로컬 후보 반영
	for (const localCand of issue.candidates) {
		upsertCandidate(localCand);
	}

	const { oramaDb, parentPathMap, query, queryVector } = opts;
	if (oramaDb && query.length > 0) {
		// 2-A. 풀텍스트 검색 (API 비용 0)
		try {
			const ftHits = await oramaDb.searchFulltext(query, 15);
			ftHits.forEach((hit, idx) => {
				const path = parentPathMap.get(hit.parentId);
				if (!path) return;
				const score = Number(Math.max(0.45, 0.85 - idx * 0.04).toFixed(2));
				upsertCandidate({
					path,
					basename: path.split('/').pop()?.replace(/\.md$/i, '') ?? path,
					score,
					reason: 'rag',
				});
			});
		} catch (err) {
			debugLogger.logWarn('health', `Broken link fulltext search skipped: ${String(err)}`);
		}

		// 2-B. 시맨틱 벡터 검색
		if (queryVector && queryVector.length > 0) {
			try {
				const vecHits = await oramaDb.search(queryVector, 15);
				for (const hit of vecHits) {
					const docPath = hit.activeDocument?.path;
					const docParentId = hit.activeDocument?.parentId;
					const resolvedPath =
						typeof docPath === 'string' && docPath
							? normalizePath(docPath)
							: typeof docParentId === 'string'
								? parentPathMap.get(docParentId)
								: undefined;
					if (!resolvedPath) continue;

					const clampedScore = Number(Math.min(0.99, Math.max(0, hit.score)).toFixed(2));
					if (clampedScore < 0.35) continue;
					upsertCandidate({
						path: resolvedPath,
						basename: resolvedPath.split('/').pop()?.replace(/\.md$/i, '') ?? resolvedPath,
						score: clampedScore,
						reason: 'rag',
					});
				}
			} catch (err) {
				debugLogger.logWarn('health', `Broken link vector search fallback: ${String(err)}`);
			}
		}
	}

	return Array.from(candidateMap.values())
		.sort((a, b) => b.score - a.score || a.path.localeCompare(b.path))
		.slice(0, opts.maxCandidates);
}

/** 위키링크 문자열에서 검색에 적합한 순수 질의어 추출 */
function extractSearchQueryFromLink(rawTarget: string): string {
	const noAlias = rawTarget.split('|')[0] ?? rawTarget;
	const noHeading = noAlias.split('#')[0] ?? noAlias;
	const cleaned = noHeading.replace(/\.md$/i, '').replace(/[/\\_-]+/g, ' ').trim();
	return cleaned;
}

/**
 * 단일 깨진 링크에 대해 로컬 후보 + on-demand RAG(Orama 풀텍스트·시맨틱 벡터) 후보를 조합해 상위 매칭을 반환합니다.
 * 무료 진단 중에는 호출되지 않으며, 사용자가 항목을 열거나 Pro 일괄 매칭을 요청할 때만 실행됩니다.
 */
export async function findRagCandidatesForBrokenLink(
	app: App,
	plugin: LuminaPlugin,
	issue: BrokenLinkIssue,
	opts: { excludedPaths?: readonly string[]; maxCandidates?: number } = {},
): Promise<BrokenLinkCandidate[]> {
	assertVaultHealthPro();
	const maxCandidates = opts.maxCandidates ?? 3;
	const excluded = opts.excludedPaths ? [...opts.excludedPaths] : [];
	const indexer = plugin.indexer;
	const oramaDb = indexer?.oramaDb ?? null;
	const query = extractSearchQueryFromLink(issue.targetLink);
	const parentPathMap = oramaDb ? buildParentPathMap(indexer) : new Map<string, string>();

	let queryVector: number[] | undefined;
	if (oramaDb && query.length > 0 && typeof indexer?.embed === 'function') {
		try {
			const embeddings = await indexer.embed([query]);
			queryVector = embeddings?.[0];
		} catch (err) {
			debugLogger.logWarn('health', `Broken link vector search fallback: ${String(err)}`);
		}
	}

	return resolveCandidatesWithVector(app, issue, {
		excluded,
		maxCandidates,
		oramaDb,
		parentPathMap,
		query,
		queryVector,
	});
}

/**
 * 여러 깨진 링크에 대해 질의어를 청크 단위로 배치 임베딩하여 on-demand RAG 대체 후보를 일괄 조회합니다.
 * - `signal` 중단 시 `AbortError`를 던져 남은 API 호출을 즉시 중단합니다.
 * - 진행률 콜백(`onProgress(completed, total)`)을 통해 UI 진행 표시를 지원합니다.
 */
export async function findRagCandidatesForBrokenLinksBatch(
	app: App,
	plugin: LuminaPlugin,
	issues: readonly BrokenLinkIssue[],
	opts: BrokenLinkBatchMatchOptions = {},
): Promise<Record<string, BrokenLinkCandidate[]>> {
	assertVaultHealthPro();
	const total = issues.length;
	if (total === 0) return {};

	const maxCandidates = opts.maxCandidates ?? 3;
	const batchSize = Math.max(1, opts.batchSize ?? DEFAULT_BROKEN_LINK_EMBED_BATCH_SIZE);
	const excluded = opts.excludedPaths ? [...opts.excludedPaths] : [];
	const indexer = plugin.indexer;
	const oramaDb = indexer?.oramaDb ?? null;
	const canEmbed = Boolean(oramaDb && typeof indexer?.embed === 'function');
	const parentPathMap = oramaDb ? buildParentPathMap(indexer) : new Map<string, string>();

	const results: Record<string, BrokenLinkCandidate[]> = {};
	let completed = 0;

	for (let offset = 0; offset < total; offset += batchSize) {
		throwIfAborted(opts.signal);
		const chunk = issues.slice(offset, offset + batchSize);
		const queries = chunk.map((issue) => extractSearchQueryFromLink(issue.targetLink));

		// 청크 내 유효 질의어를 1회 배치 embed 호출로 묶어 API 라운드트립 절감
		const nonEmptyIndices: number[] = [];
		const nonEmptyQueries: string[] = [];
		queries.forEach((q, idx) => {
			if (q.length > 0) {
				nonEmptyIndices.push(idx);
				nonEmptyQueries.push(q);
			}
		});

		const vectorsByChunkIdx = new Map<number, number[]>();
		if (canEmbed && indexer && nonEmptyQueries.length > 0) {
			try {
				const embeddings = await indexer.embed(nonEmptyQueries, opts.signal);
				nonEmptyIndices.forEach((chunkIdx, embedIdx) => {
					const vec = embeddings?.[embedIdx];
					if (vec && vec.length > 0) {
						vectorsByChunkIdx.set(chunkIdx, vec);
					}
				});
			} catch (err) {
				if (isAbortError(err)) {
					throw err;
				}
				debugLogger.logWarn('health', `Broken link batch vector search fallback: ${String(err)}`);
			}
		}

		for (let i = 0; i < chunk.length; i++) {
			throwIfAborted(opts.signal);
			const issue = chunk[i];
			const candidates = await resolveCandidatesWithVector(app, issue, {
				excluded,
				maxCandidates,
				oramaDb,
				parentPathMap,
				query: queries[i],
				queryVector: vectorsByChunkIdx.get(i),
			});
			results[issue.targetLink] = candidates;
			completed += 1;
			opts.onProgress?.(completed, total);
		}
	}

	return results;
}

/**
 * 깨진 링크 매핑 목록을 파일별로 병합해 수정 Diff 미리보기를 생성합니다.
 * 동일 파일에 여러 깨진 링크가 있어도 1회만 읽어 순차 치환합니다.
 */
export async function previewBrokenLinkFixes(
	app: App,
	fixes: readonly BrokenLinkFixMapping[],
): Promise<BrokenLinkFilePreview[]> {
	// 소스 파일 경로별로 치환 작업 그룹화
	const bySourcePath = new Map<string, Array<{ targetLink: string; targetFile: TFile }>>();

	for (const fix of fixes) {
		if (!fix.replacementPath) continue;
		const targetAbstract = app.vault.getAbstractFileByPath(normalizePath(fix.replacementPath));
		if (!(targetAbstract instanceof TFile)) continue;

		for (const srcPath of fix.sourcePaths) {
			const normSrc = normalizePath(srcPath);
			let list = bySourcePath.get(normSrc);
			if (!list) {
				list = [];
				bySourcePath.set(normSrc, list);
			}
			list.push({ targetLink: fix.targetLink, targetFile: targetAbstract });
		}
	}

	const previews: BrokenLinkFilePreview[] = [];
	for (const [srcPath, ops] of bySourcePath.entries()) {
		const srcAbstract = app.vault.getAbstractFileByPath(srcPath);
		if (!(srcAbstract instanceof TFile)) continue;

		const beforeContent = await app.vault.read(srcAbstract);
		let nextContent = beforeContent;
		const replacedTargets: string[] = [];

		for (const op of ops) {
			const updated = replaceWikiLinkTargetInMarkdown(
				nextContent,
				[op.targetLink],
				op.targetFile,
				app,
				srcPath,
			);
			if (updated !== nextContent) {
				nextContent = updated;
				replacedTargets.push(op.targetLink);
			}
		}

		if (nextContent === beforeContent) continue;

		previews.push({
			path: srcPath,
			beforeContent,
			afterContent: nextContent,
			diffLines: computeLineDiff(beforeContent, nextContent),
			replacedTargets,
		});
	}

	previews.sort((a, b) => a.path.localeCompare(b.path));
	return previews;
}

/**
 * 생성된 깨진 링크 수정 미리보기를 볼트에 기록하고 공용 롤백 히스토리에 스냅샷을 저장합니다.
 */
async function executeBrokenLinkFixPreviews(
	app: App,
	previews: readonly BrokenLinkFilePreview[],
	actionLabel: string,
): Promise<{ modifiedCount: number; snapshots: BatchSnapshotEntry[] }> {
	const { snapshots, stalePaths } = await writePreviewsWithStaleCheck(app, previews);

	if (snapshots.length > 0) {
		addBatchHistoryEntry({
			id: crypto.randomUUID(),
			timestamp: Date.now(),
			recipeId: 'autolink',
			appliedCount: snapshots.length,
			rolledBack: false,
			snapshots,
			source: 'health',
			actionLabel,
		});
	}

	if (stalePaths.length > 0) {
		throw new HealthPreviewStaleError(stalePaths);
	}

	return { modifiedCount: snapshots.length, snapshots };
}

/**
 * 깨진 링크 수정 미리보기를 볼트에 일괄 반영하고 공용 롤백 히스토리에 스냅샷을 저장합니다.
 * - 미리보기 이후 외부에서 수정된 파일이 있으면 적용을 중단하고 `HealthPreviewStaleError`를 던집니다.
 */
export async function applyBrokenLinkFixes(
	app: App,
	previews: readonly BrokenLinkFilePreview[],
	actionLabel: string,
): Promise<{ modifiedCount: number; snapshots: BatchSnapshotEntry[] }> {
	assertVaultHealthPro();
	return executeBrokenLinkFixPreviews(app, previews, actionLabel);
}

/**
 * 로컬 후보 기반 단일 깨진 링크(`targetLink` 1종)에 대한 수정을 볼트에 반영하고 롤백 히스토리에 기록합니다.
 * - 무료 사용자에게도 개별 1건 수정 및 롤백 안전장치를 제공합니다.
 * - 복수 타겟 링크가 섞인 일괄 미리보기 우회 호출 시 Pro 권한을 요구합니다.
 */
export async function applySingleBrokenLinkFix(
	app: App,
	targetLink: string,
	previews: readonly BrokenLinkFilePreview[],
	actionLabel: string,
): Promise<{ modifiedCount: number; snapshots: BatchSnapshotEntry[] }> {
	const hasMultipleTargets =
		!targetLink.trim() ||
		previews.some(
			(p) =>
				p.replacedTargets.length === 0 ||
				p.replacedTargets.some((replaced) => replaced !== targetLink),
		);
	if (hasMultipleTargets) {
		assertVaultHealthPro();
	}
	return executeBrokenLinkFixPreviews(app, previews, actionLabel);
}
