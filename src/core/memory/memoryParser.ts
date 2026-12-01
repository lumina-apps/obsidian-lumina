/**
 * 마크다운 장기메모리 파일 파싱, 직렬화, ID 발급 및 토큰 예산 적용 유틸.
 * 사용자가 Obsidian에서 수기로 편집해도 깨지지 않도록 관대한 파싱을 제공합니다.
 */

import type { MemoryEntry, MemoryScope } from '../../shared/types/memory.types';
import { estimateTokens } from '../../shared/utils/tokenEstimator';

/** YAML frontmatter 블록 매칭 정규식 (문서 시작부 한정) */
const FRONTMATTER_REGEX = /^---\r?\n[\s\S]*?\r?\n---\r?\n?/;

/** 불릿 라인 매칭 (- 또는 * 허용) */
const BULLET_LINE_REGEX = /^\s*[-*]\s+(.+?)\s*$/;

/** [m12] 형태의 항목 ID 접두사 매칭 */
const ENTRY_ID_PREFIX_REGEX = /^\[([A-Za-z0-9_-]+)\]\s*(.+)$/;

/** 숫자형 메모리 ID 매칭 (m1, m2, ...) */
const NUMERIC_ID_REGEX = /^m(\d+)$/i;

/**
 * 메모리 항목 내용을 한 줄 텍스트로 정규화합니다.
 */
export function normalizeMemoryContent(raw: string): string {
	return raw
		.replace(/\r?\n+/g, ' ')
		.replace(/\s{2,}/g, ' ')
		.trim();
}

/**
 * 기존 항목 목록에서 겹치지 않는 다음 ID(m1, m2, ...)를 발급합니다.
 */
export function allocateNextMemoryId(entries: readonly Pick<MemoryEntry, 'id'>[]): string {
	let maxNum = 0;
	const existing = new Set<string>();
	for (const entry of entries) {
		existing.add(entry.id);
		const match = NUMERIC_ID_REGEX.exec(entry.id);
		if (match) {
			const num = Number.parseInt(match[1], 10);
			if (Number.isFinite(num) && num > maxNum) {
				maxNum = num;
			}
		}
	}
	let nextNum = maxNum + 1;
	while (existing.has(`m${nextNum}`)) {
		nextNum++;
	}
	return `m${nextNum}`;
}

/**
 * 마크다운 메모리 파일 본문을 파싱해 MemoryEntry 목록을 반환합니다.
 * - YAML frontmatter와 마크다운 제목/빈 줄은 무시합니다.
 * - `[m1]` ID가 없는 수기 불릿 항목에도 충돌 없는 ID를 자동 부여합니다.
 */
export function parseMemoryMarkdown(raw: string, scope: MemoryScope): MemoryEntry[] {
	if (typeof raw !== 'string' || !raw.trim()) return [];

	const body = raw.replace(FRONTMATTER_REGEX, '');
	const lines = body.split(/\r?\n/);

	const parsed: { id: string | null; content: string }[] = [];
	const usedIds = new Set<string>();

	for (const line of lines) {
		const trimmed = line.trim();
		if (!trimmed || trimmed.startsWith('#')) continue;

		const bulletMatch = BULLET_LINE_REGEX.exec(line);
		if (!bulletMatch) continue;

		const rawItem = bulletMatch[1].trim();
		if (!rawItem) continue;

		const idMatch = ENTRY_ID_PREFIX_REGEX.exec(rawItem);
		if (idMatch) {
			const candidateId = idMatch[1].trim();
			const content = normalizeMemoryContent(idMatch[2]);
			if (!content) continue;

			if (!usedIds.has(candidateId)) {
				usedIds.add(candidateId);
				parsed.push({ id: candidateId, content });
			} else {
				// 수기 편집 등으로 ID가 중복된 경우 나중에 다시 고유 ID 부여
				parsed.push({ id: null, content });
			}
		} else {
			const content = normalizeMemoryContent(rawItem);
			if (!content) continue;
			parsed.push({ id: null, content });
		}
	}

	// 임시 ID가 없는 항목에 고유 mN ID 할당
	const allocatedList: MemoryEntry[] = [];
	const existingEntriesForAlloc: { id: string }[] = Array.from(usedIds).map((id) => ({ id }));

	for (const item of parsed) {
		let id = item.id;
		if (!id) {
			id = allocateNextMemoryId(existingEntriesForAlloc);
			existingEntriesForAlloc.push({ id });
			usedIds.add(id);
		}
		allocatedList.push({
			id,
			content: item.content,
			scope,
		});
	}

	return allocatedList;
}

/** YAML 문자열 안전 이스케이프 */
function escapeYamlString(value: string): string {
	return value.replace(/\r?\n/g, ' ').replace(/\\/g, '\\\\').replace(/"/g, '\\"').trim();
}

/**
 * MemoryEntry 목록을 사람이 읽기 쉬운 마크다운 문자열로 직렬화합니다.
 */
export function serializeMemoryMarkdown(
	entries: readonly MemoryEntry[],
	meta: { scope: MemoryScope; projectId?: string; projectName?: string },
): string {
	const frontmatterLines: string[] = ['---', `scope: ${meta.scope}`];
	if (meta.scope === 'project') {
		if (meta.projectId) {
			frontmatterLines.push(`projectId: "${escapeYamlString(meta.projectId)}"`);
		}
		if (meta.projectName) {
			frontmatterLines.push(`projectName: "${escapeYamlString(meta.projectName)}"`);
		}
	}
	frontmatterLines.push('---', '');

	const heading =
		meta.scope === 'global'
			? '# Global Memory'
			: `# Project Memory — ${(meta.projectName || meta.projectId || 'Default').replace(/\r?\n/g, ' ').trim()}`;

	const itemLines = entries.map((e) => `- [${e.id}] ${normalizeMemoryContent(e.content)}`);

	if (itemLines.length === 0) {
		return [...frontmatterLines, heading, ''].join('\n');
	}

	return [...frontmatterLines, heading, '', ...itemLines, ''].join('\n');
}

/** 단일 항목의 포맷된 줄 기준 토큰 수 추정 */
function estimateEntryTokens(entry: MemoryEntry): number {
	return estimateTokens(`- [${entry.id}] ${entry.content}\n`);
}

/** 최신 항목 우선으로 예산 내 항목 유지 (원래 순서는 유지) */
function selectNewestWithinBudget(
	entries: readonly MemoryEntry[],
	budgetTokens: number,
): { kept: MemoryEntry[]; usedTokens: number; truncated: boolean } {
	if (entries.length === 0 || budgetTokens <= 0) {
		return { kept: [], usedTokens: 0, truncated: entries.length > 0 };
	}

	const selectedReversed: MemoryEntry[] = [];
	let used = 0;
	let truncated = false;

	for (let i = entries.length - 1; i >= 0; i--) {
		const entry = entries[i];
		const cost = estimateEntryTokens(entry);
		if (used + cost <= budgetTokens) {
			selectedReversed.push(entry);
			used += cost;
		} else {
			truncated = true;
		}
	}

	selectedReversed.reverse();
	return { kept: selectedReversed, usedTokens: used, truncated };
}

/**
 * 전역/프로젝트 메모리 항목들에 총 토큰 예산을 적용합니다.
 * 한쪽 스코프가 다른 스코프를 완전히 밀어내지 않도록 기본 절반씩 배분하고,
 * 남는 예산은 다른 스코프로 이월하여 최신 기억 우선으로 유지합니다.
 */
export function applyMemoryTokenBudget(
	globalEntries: readonly MemoryEntry[],
	projectEntries: readonly MemoryEntry[],
	maxTotalTokens: number,
): {
	globalEntries: MemoryEntry[];
	projectEntries: MemoryEntry[];
	truncated: boolean;
	globalTokens: number;
	projectTokens: number;
} {
	const budget = Math.max(0, maxTotalTokens);
	const totalGlobalCost = globalEntries.reduce((acc, e) => acc + estimateEntryTokens(e), 0);
	const totalProjectCost = projectEntries.reduce((acc, e) => acc + estimateEntryTokens(e), 0);

	if (totalGlobalCost + totalProjectCost <= budget) {
		return {
			globalEntries: [...globalEntries],
			projectEntries: [...projectEntries],
			truncated: false,
			globalTokens: totalGlobalCost,
			projectTokens: totalProjectCost,
		};
	}

	const halfBudget = Math.floor(budget / 2);
	let globalBudget = halfBudget;
	let projectBudget = budget - halfBudget;

	if (totalGlobalCost < globalBudget) {
		projectBudget += globalBudget - totalGlobalCost;
		globalBudget = totalGlobalCost;
	} else if (totalProjectCost < projectBudget) {
		globalBudget += projectBudget - totalProjectCost;
		projectBudget = totalProjectCost;
	}

	const gRes = selectNewestWithinBudget(globalEntries, globalBudget);
	const pRes = selectNewestWithinBudget(projectEntries, projectBudget);

	return {
		globalEntries: gRes.kept,
		projectEntries: pRes.kept,
		truncated: gRes.truncated || pRes.truncated,
		globalTokens: gRes.usedTokens,
		projectTokens: pRes.usedTokens,
	};
}
