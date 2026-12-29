/**
 * gardenerReportService.ts
 *
 * Vault Health(볼트 건강검진) Phase 3 Pro 치유 엔진:
 * 1) AI 주간 정원사 리포트 초안 생성(proposeWeeklyGardenerReport) 및 볼트 저장(saveWeeklyGardenerReport)
 * 2) 방치된 인박스 노트 안전 일괄 이동(moveStaleInboxNotes)
 * 모든 쓰기/생성/이동 변경은 BatchHistoryEntry(source: 'health')로 기록되어 원클릭 롤백이 가능합니다.
 */

import { App, TFile, normalizePath } from 'obsidian';
import { addBatchHistoryEntry } from '../../../core/store/batchStore';
import {
	executeSafeFileMove,
	getParentFolder,
	resolveConflictTargetPath,
	validateMoveDestination,
} from '../../../core/vault/safeFileMover';
import { callBatchLlm } from '../../../core/vault/vaultLlmHelper';
import type LuminaPlugin from '../../../main';
import type { BatchDiffLine, BatchSnapshotEntry } from '../../../shared/types/batch.types';
import {
	DEFAULT_INBOX_ARCHIVE_FOLDER,
	getTotalDuplicatesCount,
	type HealthScanReport,
	type StaleTaskFileItem,
} from '../../../shared/types/health.types';
import { ensureFolderExists, sanitizeFilename } from '../../../shared/utils/fileUtils';
import { computeLineDiff } from '../../../shared/utils/lineDiff';
import { loadStaleTaskLines } from '../scanners/staleTaskScanner';
import { assertVaultHealthPro } from '../healthProGuard';

/** 주간 정원사 리포트 기본 저장 폴더 */
export const DEFAULT_GARDENER_REPORT_FOLDER = 'Reports/Gardener';

export { DEFAULT_INBOX_ARCHIVE_FOLDER };

/** AI 주간 정원사 리포트 생성 출력 토큰 한도 */
const GARDENER_REPORT_MAX_OUTPUT_TOKENS = 2500;

/** 프롬프트에 포함할 기본 최대 방치 노트 수 */
const DEFAULT_MAX_FILES_IN_PROMPT = 12;

/** 노트당 프롬프트에 포함할 최대 미완료 할 일 수 */
const MAX_TASKS_PER_NOTE_IN_PROMPT = 5;

/** LLM이 생성한 주간 정원사 리포트 초안 및 미리보기 Diff */
export interface GardenerReportProposal {
	targetPath: string;
	folder: string;
	content: string;
	diffLines: BatchDiffLine[];
	tokensUsed: number;
	taskSummaryCount: number;
	inboxSummaryCount: number;
}

/**
 * LLM 응답이 바깥쪽 마크다운 코드펜스(```markdown ... ``` 등)로 감싸져 있으면 벗겨냅니다.
 */
function stripOuterMarkdownFence(raw: string): string {
	const trimmed = raw.trim();
	const fenceMatch = trimmed.match(/^```(?:markdown|md|text)?\r?\n([\s\S]*?)\r?\n```$/i);
	if (fenceMatch) {
		return fenceMatch[1].trim();
	}
	return trimmed;
}

/**
 * 오늘 날짜를 로컬 시간대 기준 YYYY-MM-DD 형식 문자열로 반환합니다.
 */
function formatIsoDate(date: Date = new Date()): string {
	const year = date.getFullYear();
	const month = String(date.getMonth() + 1).padStart(2, '0');
	const day = String(date.getDate()).padStart(2, '0');
	return `${year}-${month}-${day}`;
}

/**
 * 리포트 저장 폴더를 검증하고 정규화된 폴더 경로를 반환합니다.
 */
function assertValidReportFolder(
	app: App,
	rawFolder: string | undefined,
	excludedPaths: readonly string[] = [],
): string {
	const candidate = (rawFolder ?? '').trim() || DEFAULT_GARDENER_REPORT_FOLDER;
	const check = validateMoveDestination(candidate, {
		excludedPaths: [...excludedPaths],
		configDir: app.vault?.configDir,
	});
	if (!check.valid) {
		throw new Error(`Invalid report destination folder: ${candidate} (${check.reason ?? 'invalid'})`);
	}
	return check.normalizedFolder;
}

/**
 * 리포트 프롬프트용 방치 노트 요약 블록을 구성합니다.
 */
async function buildPromptStaleContext(
	app: App,
	staleTasks: readonly StaleTaskFileItem[],
	maxFiles: number,
): Promise<{
	contextText: string;
	taskSummaryCount: number;
	inboxSummaryCount: number;
}> {
	const sorted = [...staleTasks].sort((a, b) => {
		const scoreA = (a.isInboxNote ? 1000 : 0) + a.pendingTaskCount * 10 + a.ageDays;
		const scoreB = (b.isInboxNote ? 1000 : 0) + b.pendingTaskCount * 10 + b.ageDays;
		return scoreB - scoreA;
	});
	const picked = sorted.slice(0, Math.max(1, maxFiles));

	let taskSummaryCount = 0;
	let inboxSummaryCount = 0;
	for (const item of staleTasks) {
		taskSummaryCount += item.pendingTaskCount;
		if (item.isInboxNote) inboxSummaryCount++;
	}

	const sections: string[] = [];
	for (const item of picked) {
		const badges: string[] = [`age=${item.ageDays}d`];
		if (item.isInboxNote) badges.push('inbox=true');
		if (item.pendingTaskCount > 0) badges.push(`pendingTasks=${item.pendingTaskCount}`);

		const lines: string[] = [`- [[${item.path}|${item.basename}]] (${badges.join(', ')})`];

		if (item.pendingTaskCount > 0 && item.taskLines.length > 0) {
			const abstractFile = app.vault.getAbstractFileByPath(item.path);
			if (abstractFile instanceof TFile) {
				try {
					const loaded = await loadStaleTaskLines(
						app,
						abstractFile,
						item.taskLines.slice(0, MAX_TASKS_PER_NOTE_IN_PROMPT),
					);
					for (const task of loaded) {
						lines.push(`  - L${task.line}: ${task.text}`);
					}
				} catch {
					// 단건 읽기 실패 시 해당 노트의 상세 태스크 줄은 생략하고 메타데이터만 전달
				}
			}
		}

		sections.push(lines.join('\n'));
	}

	return {
		contextText: sections.length > 0 ? sections.join('\n') : '(No stale tasks or stale inbox notes found.)',
		taskSummaryCount,
		inboxSummaryCount,
	};
}

/**
 * 현재 볼트 건강검진 리포트와 방치된 할 일/인박스 목록을 바탕으로
 * AI 주간 정원사 리포트 초안과 생성 Diff 미리보기를 생성합니다.
 */
export async function proposeWeeklyGardenerReport(
	app: App,
	plugin: LuminaPlugin,
	opts: {
		report: HealthScanReport | null;
		reportFolder?: string;
		providerId?: string;
		modelId?: string;
		signal?: AbortSignal;
		maxFiles?: number;
		excludedPaths?: readonly string[];
	},
): Promise<GardenerReportProposal> {
	assertVaultHealthPro();
	const excludedPaths = opts.excludedPaths ?? [];
	const normalizedFolder = assertValidReportFolder(app, opts.reportFolder, excludedPaths);

	const report = opts.report;
	const staleTasks = report?.staleTasks ?? [];
	const maxFiles = opts.maxFiles ?? DEFAULT_MAX_FILES_IN_PROMPT;
	const { contextText, taskSummaryCount, inboxSummaryCount } = await buildPromptStaleContext(
		app,
		staleTasks,
		maxFiles,
	);

	const dateStr = formatIsoDate();
	const desiredName = sanitizeFilename(`Gardener Report ${dateStr}.md`);
	const desiredPath = normalizePath(`${normalizedFolder}/${desiredName}`);
	const targetPath =
		resolveConflictTargetPath(app, desiredPath, 'rename-suffix') ?? desiredPath;

	const metricsBlock = report
		? [
				`Date: ${dateStr}`,
				`Vault Health Score: ${report.score}/100 (total issues: ${report.totalIssues})`,
				`Total Markdown Files: ${report.totalMarkdown}`,
				`Duplicates: ${getTotalDuplicatesCount(report)} pairs`,
				`Orphan Notes: ${report.orphans.length}`,
				`Broken Links: ${report.brokenLinks.length} targets`,
				`Tag Hygiene: ${report.tagFragments.length} inconsistent clusters, Missing Frontmatter: ${report.missingFrontmatter.length}`,
				`Stale Items: ${staleTasks.length} notes (pending tasks total=${taskSummaryCount}, stale inbox notes=${inboxSummaryCount})`,
			].join('\n')
		: `Date: ${dateStr}\nVault Health Scan: unavailable (use provided summary below)`;

	const prompt = [
		'You are an Obsidian Vault Gardener assistant.',
		'Generate a concise, actionable Vault Cleanup Report in clean Obsidian Markdown.',
		'',
		'Requirements:',
		'1. Start cleanly with YAML frontmatter containing tags (`[gardener-report, vault-health]`) and `created: ' + dateStr + '`, followed by a clear H1 heading.',
		'2. Write the report in the primary language matching the user note titles/tasks (use Korean if the notes/tasks are mostly Korean, otherwise English).',
		'3. Include these sections:',
		'   - Vault Health Overview (brief diagnosis based on metrics)',
		'   - Priority Stale Tasks Triage (group actionable vs closeable tasks with `[[note]]` wikilinks)',
		'   - Stale Inbox Cleanup Recommendations (suggest archive/project destinations or action steps)',
		'   - Quick Action Checklist (`- [ ]` items for cleanup)',
		'4. Do NOT wrap the entire response in triple-backtick code fences.',
		'5. Keep `[[wikilinks]]` accurate based only on the provided paths.',
		'',
		'=== VAULT HEALTH METRICS ===',
		metricsBlock,
		'',
		'=== STALE TASKS & INBOX NOTES ===',
		contextText,
	].join('\n');

	const { text, tokensUsed } = await callBatchLlm(
		plugin,
		{
			providerId: opts.providerId ?? '',
			modelId: opts.modelId ?? '',
		},
		targetPath,
		'weekly-gardener-report',
		prompt,
		opts.signal,
		GARDENER_REPORT_MAX_OUTPUT_TOKENS,
		{ reasoning: { effort: 'off' } },
	);

	const cleanedContent = stripOuterMarkdownFence(text);
	if (!cleanedContent) {
		throw new Error('LLM returned an empty gardener report.');
	}

	const diffLines = computeLineDiff('', cleanedContent);

	return {
		targetPath,
		folder: normalizedFolder,
		content: cleanedContent,
		diffLines,
		tokensUsed,
		taskSummaryCount,
		inboxSummaryCount,
	};
}

/**
 * 검수 완료된 주간 정원사 리포트 노트를 볼트에 생성하고
 * 롤백 가능한 히스토리(`created: true`)를 기록합니다.
 */
export async function saveWeeklyGardenerReport(
	app: App,
	proposal: GardenerReportProposal,
	opts?: {
		excludedPaths?: readonly string[];
		actionLabel?: string | ((savedPath: string) => string);
	},
): Promise<{ savedPath: string; historyId: string }> {
	assertVaultHealthPro();
	const excludedPaths = opts?.excludedPaths ?? [];
	const targetFolder = proposal.folder.trim() || getParentFolder(proposal.targetPath);
	const normalizedFolder = assertValidReportFolder(app, targetFolder, excludedPaths);

	const rawFileName = proposal.targetPath.split('/').pop()?.trim() || `Gardener Report ${formatIsoDate()}.md`;
	const safeFileName = sanitizeFilename(rawFileName.endsWith('.md') ? rawFileName : `${rawFileName}.md`);
	if (!safeFileName || safeFileName.startsWith('.')) {
		throw new Error(`Invalid gardener report filename: ${rawFileName}`);
	}

	const desiredPath = normalizePath(`${normalizedFolder}/${safeFileName}`);
	const finalPath = resolveConflictTargetPath(app, desiredPath, 'rename-suffix');
	if (!finalPath) {
		throw new Error(`Could not resolve non-conflicting path for ${desiredPath}`);
	}

	await ensureFolderExists(app, finalPath);
	await app.vault.create(finalPath, proposal.content);

	const resolvedActionLabel =
		typeof opts?.actionLabel === 'function'
			? opts.actionLabel(finalPath)
			: (opts?.actionLabel ?? 'Vault Cleanup Report');

	const historyId = `health-gardener-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
	addBatchHistoryEntry({
		id: historyId,
		timestamp: Date.now(),
		recipeId: 'custom-prompt',
		actionLabel: resolvedActionLabel,
		appliedCount: 1,
		snapshots: [
			{
				path: finalPath,
				originalRawContent: '',
				created: true,
			},
		],
		rolledBack: false,
		source: 'health',
	});

	return {
		savedPath: finalPath,
		historyId,
	};
}

/**
 * 선택된 방치 인박스 노트를 지정한 폴더로 일괄 안전 이동하고
 * 원클릭 롤백이 가능한 BatchHistoryEntry를 남깁니다.
 */
export async function moveStaleInboxNotes(
	app: App,
	paths: readonly string[],
	destinationFolder: string,
	opts?: {
		excludedPaths?: readonly string[];
		actionLabel?: string | ((movedCount: number, normalizedFolder: string) => string);
	},
): Promise<{
	movedCount: number;
	skippedCount: number;
	movedPaths: { from: string; to: string }[];
	historyId: string | null;
}> {
	assertVaultHealthPro();
	const excludedPaths = [...(opts?.excludedPaths ?? [])];
	const destCheck = validateMoveDestination(destinationFolder, {
		excludedPaths,
		configDir: app.vault?.configDir,
	});
	if (!destCheck.valid) {
		throw new Error(`Invalid inbox archive folder: ${destinationFolder} (${destCheck.reason ?? 'invalid'})`);
	}

	const uniquePaths = Array.from(new Set(paths));
	const movedPaths: { from: string; to: string }[] = [];
	const snapshots: BatchSnapshotEntry[] = [];
	let skippedCount = 0;

	for (const path of uniquePaths) {
		const abstractFile = app.vault.getAbstractFileByPath(path);
		if (!(abstractFile instanceof TFile)) {
			skippedCount++;
			continue;
		}

		// 이미 목표 폴더에 있는 경우 건너뜀
		if (getParentFolder(abstractFile.path) === destCheck.normalizedFolder) {
			skippedCount++;
			continue;
		}

		const originalRawContent = await app.vault.read(abstractFile);
		const targetPath = normalizePath(`${destCheck.normalizedFolder}/${abstractFile.name}`);
		const moved = await executeSafeFileMove(app, abstractFile, targetPath, {
			conflictPolicy: 'rename-suffix',
			createFolderIfMissing: true,
			excludedPaths,
		});

		if (!moved) {
			skippedCount++;
			continue;
		}

		movedPaths.push({ from: moved.movedFromPath, to: moved.movedToPath });
		snapshots.push({
			path: moved.movedFromPath,
			originalRawContent,
			movedFromPath: moved.movedFromPath,
			movedToPath: moved.movedToPath,
		});
	}

	if (snapshots.length === 0) {
		return {
			movedCount: 0,
			skippedCount,
			movedPaths,
			historyId: null,
		};
	}

	const resolvedActionLabel =
		typeof opts?.actionLabel === 'function'
			? opts.actionLabel(snapshots.length, destCheck.normalizedFolder)
			: (opts?.actionLabel ?? `Move stale inbox notes -> ${destCheck.normalizedFolder}`);

	const historyId = `health-inbox-move-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
	addBatchHistoryEntry({
		id: historyId,
		timestamp: Date.now(),
		recipeId: 'folder-move',
		actionLabel: resolvedActionLabel,
		appliedCount: snapshots.length,
		snapshots,
		rolledBack: false,
		source: 'health',
	});

	return {
		movedCount: movedPaths.length,
		skippedCount,
		movedPaths,
		historyId,
	};
}
