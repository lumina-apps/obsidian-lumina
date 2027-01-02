/**
 * healthHealingShared.ts
 *
 * 볼트 건강검진 치유 MCP 핸들러(태그 정규화·깨진 링크 수정·중복 노트 병합)가
 * 공유하는 제안 캐시, 경로 검증, Diff 요약 및 리포트 로드 유틸리티.
 */

import { getBatchState } from '../../../core/store/batchStore';
import { getHealthState } from '../../../core/store/healthStore';
import type { BatchDiffLine } from '../../../shared/types/batch.types';
import type { BrokenLinkFilePreview } from '../fixers/brokenLinkFixer';
import type { DuplicateMergeProposal } from '../fixers/duplicateMergeFixer';
import type { TagNormalizationFilePreview } from '../fixers/tagNormalizerFixer';
import {
	hydrateHealthReportFromDisk,
	resolveHealthCacheProjectId,
} from '../healthReportPersistence';
import type { PathGuard } from '../../../core/mcp/server/pathGuard';
import type { ToolHandlerContext } from '../../../core/mcp/server/toolTypes';
import { isProtectedWritePath } from '../../../core/mcp/server/handlers/utils/writeHandlerUtils';

import { generateUUID } from '../../../shared/utils/uuid';
export const MAX_PROPOSALS = 20;
export const PROPOSAL_TTL_MS = 10 * 60 * 1000;
export const MAX_PREVIEW_FILES = 30;
export const MAX_DIFF_SAMPLE_LINES = 12;
export const MAX_MERGE_PREVIEW_CHARS = 4000;

export type CachedHealthProposal =
	| {
			kind: 'tag_normalization';
			createdAt: number;
			targetTag: string;
			variantTags: string[];
			previews: TagNormalizationFilePreview[];
			actionLabel: string;
	  }
	| {
			kind: 'broken_links';
			createdAt: number;
			previews: BrokenLinkFilePreview[];
			actionLabel: string;
	  }
	| {
			kind: 'duplicate_merge';
			createdAt: number;
			proposal: DuplicateMergeProposal;
			excludedPaths: string[];
			actionLabel: string;
	  };

const proposalCache = new Map<string, CachedHealthProposal>();

/**
 * 테스트 격리 및 언로드 시 건강검진 치유 제안 캐시를 초기화합니다.
 */
export function resetHealthProposalCache(): void {
	proposalCache.clear();
}

function pruneExpiredProposals(now: number): void {
	for (const [id, entry] of proposalCache.entries()) {
		if (now - entry.createdAt >= PROPOSAL_TTL_MS) {
			proposalCache.delete(id);
		}
	}
}

export function storeProposal(entry: CachedHealthProposal): string {
	const now = Date.now();
	pruneExpiredProposals(now);
	while (proposalCache.size >= MAX_PROPOSALS) {
		const oldestKey = proposalCache.keys().next().value;
		if (oldestKey === undefined) break;
		proposalCache.delete(oldestKey);
	}
	const proposalId = generateUUID();
	proposalCache.set(proposalId, entry);
	return proposalId;
}

export function takeProposal<K extends CachedHealthProposal['kind']>(
	proposalId: string,
	expectedKind: K,
): { entry?: Extract<CachedHealthProposal, { kind: K }>; errorText?: string } {
	const now = Date.now();
	pruneExpiredProposals(now);
	const raw = proposalCache.get(proposalId);
	if (!raw) {
		return {
			errorText: `Proposal "${proposalId}" was not found or has expired. Run mode="preview" first to generate a fresh proposalId.`,
		};
	}
	if (raw.kind !== expectedKind) {
		return {
			errorText: `Proposal "${proposalId}" belongs to "${raw.kind}" and cannot be applied by this tool.`,
		};
	}
	proposalCache.delete(proposalId);
	return { entry: raw as Extract<CachedHealthProposal, { kind: K }> };
}

export function summarizeDiffLines(diffLines: readonly BatchDiffLine[]): {
	addedLines: number;
	removedLines: number;
	sampleDiff: string[];
} {
	let addedLines = 0;
	let removedLines = 0;
	const sampleDiff: string[] = [];

	for (const line of diffLines) {
		if (line.type === 'added') {
			addedLines++;
			if (sampleDiff.length < MAX_DIFF_SAMPLE_LINES) {
				sampleDiff.push(`+ ${line.text}`);
			}
		} else if (line.type === 'removed') {
			removedLines++;
			if (sampleDiff.length < MAX_DIFF_SAMPLE_LINES) {
				sampleDiff.push(`- ${line.text}`);
			}
		}
	}

	return { addedLines, removedLines, sampleDiff };
}

export function getActiveProjectExcludedPaths(plugin: ToolHandlerContext['plugin']): string[] {
	const activeId = plugin.settings?.projects?.activeProjectId;
	const proj = plugin.settings?.projects?.list?.find((p) => p.id === activeId);
	return proj?.ragExcludedPaths ? [...proj.ragExcludedPaths] : [];
}

export async function ensureHealthReportLoaded(plugin: ToolHandlerContext['plugin']) {
	const projectId = resolveHealthCacheProjectId(plugin);
	const state = getHealthState();
	if (state.report && (state.reportProjectId === null || state.reportProjectId === projectId)) {
		return state.report;
	}
	await hydrateHealthReportFromDisk(plugin);
	const after = getHealthState();
	if (after.report && (after.reportProjectId === null || after.reportProjectId === projectId)) {
		return after.report;
	}
	return null;
}

export function validateWritablePaths(
	paths: readonly string[],
	ctx: ToolHandlerContext,
	pathGuard: PathGuard,
): string | null {
	for (const p of paths) {
		if (isProtectedWritePath(p, ctx.plugin.app)) {
			return `Writing to hidden or configuration paths is not allowed: ${p}`;
		}
		if (!pathGuard.isAgentPathAllowed(p, ctx.plugin)) {
			return `Access to path is restricted by agent/RAG exclusion settings: ${p}`;
		}
	}
	return null;
}

export function resolveLatestBatchHistoryId(snapshotCount: number): string | null {
	if (snapshotCount <= 0) return null;
	return getBatchState().history[0]?.id ?? null;
}
