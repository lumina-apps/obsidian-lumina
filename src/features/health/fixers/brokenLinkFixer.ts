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
	const maxCandidates = opts.maxCandidates ?? 3;
	const excluded = opts.excludedPaths ? [...opts.excludedPaths] : [];

	const candidateMap = new Map<string, BrokenLinkCandidate>();
	const upsertCandidate = (cand: BrokenLinkCandidate) => {
		const normPath = normalizePath(cand.path);
		if (isExcluded(normPath, excluded)) return;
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

	// 2차: Orama 인덱서가 로드되어 있으면 on-demand 풀텍스트 + 벡터 검색 실행
	const indexer = plugin.indexer;
	const oramaDb = indexer?.oramaDb;
	const query = extractSearchQueryFromLink(issue.targetLink);

	if (oramaDb && query.length > 0) {
		const parentPathMap = new Map<string, string>();
		for (const p of indexer.indexedParentChunks ?? []) {
			if (p.id && p.path) {
				parentPathMap.set(p.id, normalizePath(p.path));
			}
		}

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

		// 2-B. 시맨틱 벡터 검색 (embed 1회)
		if (typeof indexer.embed === 'function') {
			try {
				const embeddings = await indexer.embed([query]);
				const vec = embeddings?.[0];
				if (vec && vec.length > 0) {
					const vecHits = await oramaDb.search(vec, 15);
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
				}
			} catch (err) {
				debugLogger.logWarn('health', `Broken link vector search fallback: ${String(err)}`);
			}
		}
	}

	return Array.from(candidateMap.values())
		.sort((a, b) => b.score - a.score || a.path.localeCompare(b.path))
		.slice(0, maxCandidates);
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
 * 깨진 링크 수정 미리보기를 볼트에 일괄 반영하고 공용 롤백 히스토리에 스냅샷을 저장합니다.
 */
export async function applyBrokenLinkFixes(
	app: App,
	previews: readonly BrokenLinkFilePreview[],
	actionLabel: string,
): Promise<{ modifiedCount: number; snapshots: BatchSnapshotEntry[] }> {
	const snapshots: BatchSnapshotEntry[] = [];

	for (const preview of previews) {
		const file = app.vault.getAbstractFileByPath(preview.path);
		if (!(file instanceof TFile)) continue;

		const originalRawContent = await app.vault.read(file);
		if (originalRawContent === preview.afterContent) continue;

		await app.vault.modify(file, preview.afterContent);
		snapshots.push({
			path: file.path,
			originalRawContent,
		});
	}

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

	return { modifiedCount: snapshots.length, snapshots };
}
