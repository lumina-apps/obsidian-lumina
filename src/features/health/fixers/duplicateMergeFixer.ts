/**
 * duplicateMergeFixer.ts
 *
 * 의미 기반 중복 노트 쌍을 LLM으로 지능형 통합 초안을 생성(HITL Diff 검수)하고,
 * 승인 시 [유지 노트 수정 → 백링크 이전 → 원본 아카이브 이동]의 안전 트랜잭션 순서로 반영합니다.
 * - Obsidian 자동 링크 리라이트 충돌을 피하기 위해 원본 아카이브 이동을 항상 마지막에 실행
 * - 모든 파일 변경을 공용 히스토리에 순서대로 기록해 역순 원클릭 롤백 지원
 */

import { App, TFile, normalizePath } from 'obsidian';
import type LuminaPlugin from '../../../main';
import { addBatchHistoryEntry } from '../../../core/store/batchStore';
import {
	executeSafeFileMove,
	validateMoveDestination,
} from '../../../core/vault/safeFileMover';
import { callBatchLlm } from '../../../core/vault/vaultLlmHelper';
import type { BatchDiffLine, BatchSnapshotEntry } from '../../../shared/types/batch.types';
import type { DuplicateNotePair } from '../../../shared/types/health.types';
import { computeLineDiff } from '../../../shared/utils/lineDiff';
import { replaceWikiLinkTargetInMarkdown } from './wikilinkRewriter';

/** 기본 중복 노트 아카이브 폴더 */
export const DEFAULT_DUPLICATE_ARCHIVE_FOLDER = 'Archive/Duplicates';

/** 중복 병합 AI 초안 및 영향 범위 제안 */
export interface DuplicateMergeProposal {
	pairId: string;
	keepPath: string;
	archivePath: string;
	archiveFolder: string;
	originalKeepContent: string;
	mergedContent: string;
	diffLines: BatchDiffLine[];
	backlinkPaths: string[];
	tokensUsed: number;
}

/**
 * LLM 출력 전체가 ```markdown ... ``` 코드펜스로 감싸진 경우 외곽 펜스를 안전하게 제거합니다.
 */
function stripOuterMarkdownFence(text: string): string {
	const trimmed = text.trim();
	const match = trimmed.match(/^```(?:markdown|md)?\r?\n([\s\S]*?)\r?\n```$/i);
	if (match) {
		return match[1].trim() + '\n';
	}
	return trimmed + '\n';
}

/**
 * `metadataCache.resolvedLinks`를 순회해 대상 노트를 가리키는 모든 백링크 소스 파일 경로를 수집합니다.
 */
export function findBacklinkPathsForFile(
	app: App,
	targetPath: string,
	excludePaths: readonly string[] = [],
): string[] {
	const resolvedLinks = app.metadataCache?.resolvedLinks;
	if (!resolvedLinks || typeof resolvedLinks !== 'object') {
		return [];
	}

	const normTarget = normalizePath(targetPath);
	const excludeSet = new Set(excludePaths.map((p) => normalizePath(p)));
	const sources: string[] = [];

	for (const [sourceRaw, targets] of Object.entries(resolvedLinks)) {
		if (!targets || typeof targets !== 'object') continue;
		const normSource = normalizePath(sourceRaw);
		if (excludeSet.has(normSource)) continue;

		const count = targets[normTarget] ?? targets[targetPath];
		if (typeof count === 'number' && count > 0) {
			sources.push(normSource);
		}
	}

	sources.sort((a, b) => a.localeCompare(b));
	return sources;
}

/**
 * 두 중복 노트를 LLM에 전달해 중복을 제거하고 고유 정보·링크·태그를 통합한 마크다운 초안을 생성합니다.
 */
export async function proposeDuplicateMerge(
	app: App,
	plugin: LuminaPlugin,
	pair: DuplicateNotePair,
	opts: {
		keepSide: 'A' | 'B';
		archiveFolder?: string;
		providerId?: string;
		modelId?: string;
		signal?: AbortSignal;
	},
): Promise<DuplicateMergeProposal> {
	const keepPath = normalizePath(opts.keepSide === 'A' ? pair.pathA : pair.pathB);
	const archivePath = normalizePath(opts.keepSide === 'A' ? pair.pathB : pair.pathA);

	const keepFile = app.vault.getAbstractFileByPath(keepPath);
	const archiveFile = app.vault.getAbstractFileByPath(archivePath);
	if (!(keepFile instanceof TFile) || !(archiveFile instanceof TFile)) {
		throw new Error(`Duplicate note file not found: ${keepPath} or ${archivePath}`);
	}

	const originalKeepContent = await app.vault.read(keepFile);
	const archiveContent = await app.vault.read(archiveFile);

	const prompt = `You are merging two overlapping Obsidian markdown notes into ONE clean, comprehensive canonical note.

CRITICAL RULES:
1. Keep ALL unique facts, insights, examples, code blocks, tags, and [[wikilinks]] from BOTH notes.
2. Eliminate redundant or duplicated sentences/sections cleanly.
3. Preserve and merge YAML frontmatter properties (e.g., tags, aliases) if present at the top of either note.
4. Preserve the primary language, tone, and markdown structure of the Primary Note.
5. Output ONLY the final merged markdown document (no commentary, no preamble).

=== Primary Note (to keep & update): ${keepFile.path} ===
${originalKeepContent.slice(0, 6000)}

=== Secondary Note (to merge & archive): ${archiveFile.path} ===
${archiveContent.slice(0, 6000)}`;

	const llmResult = await callBatchLlm(
		plugin,
		{
			providerId: opts.providerId ?? '',
			modelId: opts.modelId ?? '',
		},
		keepFile.path,
		'Duplicate Note Merge',
		prompt,
		opts.signal,
		3000,
		{ reasoning: { effort: 'off' } },
	);

	const cleaned = stripOuterMarkdownFence(llmResult.text);
	if (!cleaned.trim()) {
		throw new Error('LLM returned an empty merged note.');
	}

	const backlinkPaths = findBacklinkPathsForFile(app, archiveFile.path, [
		keepFile.path,
		archiveFile.path,
	]);

	return {
		pairId: pair.id,
		keepPath: keepFile.path,
		archivePath: archiveFile.path,
		archiveFolder: opts.archiveFolder?.trim() || DEFAULT_DUPLICATE_ARCHIVE_FOLDER,
		originalKeepContent,
		mergedContent: cleaned,
		diffLines: computeLineDiff(originalKeepContent, cleaned),
		backlinkPaths,
		tokensUsed: llmResult.tokensUsed,
	};
}

/**
 * 검수 승인된 중복 병합 제안을 안전 트랜잭션 순서로 볼트에 적용합니다.
 * 1) 아카이브 폴더 보안 검증 및 모든 대상 파일 스냅샷 선확보
 * 2) 유지 노트(A)에 통합본 저장
 * 3) 백링크 노트들의 [[B]] → [[A]] 링크 이전
 * 4) 마지막으로 원본 노트(B)를 아카이브 폴더로 안전 이동
 */
export async function applyDuplicateMerge(
	app: App,
	proposal: DuplicateMergeProposal,
	opts: {
		excludedPaths?: readonly string[];
		actionLabel: string;
	},
): Promise<{
	keepPath: string;
	movedToPath: string;
	migratedBacklinks: number;
	snapshots: BatchSnapshotEntry[];
}> {
	const excluded = opts.excludedPaths ? [...opts.excludedPaths] : [];
	const folderCheck = validateMoveDestination(proposal.archiveFolder, {
		excludedPaths: excluded,
		configDir: app.vault?.configDir,
	});
	if (!folderCheck.valid) {
		throw new Error(
			`Invalid archive folder: ${proposal.archiveFolder} (${folderCheck.reason ?? 'invalid'})`,
		);
	}

	const keepFile = app.vault.getAbstractFileByPath(proposal.keepPath);
	const archiveFile = app.vault.getAbstractFileByPath(proposal.archivePath);
	if (!(keepFile instanceof TFile) || !(archiveFile instanceof TFile)) {
		throw new Error(`Target files no longer exist for merge: ${proposal.keepPath}`);
	}

	// 1. 모든 수정 대상의 원본 내용을 변경 전에 미리 스냅샷 확보
	const originalKeepRaw = await app.vault.read(keepFile);
	const originalArchiveRaw = await app.vault.read(archiveFile);
	const backlinkOriginals = new Map<string, { file: TFile; content: string }>();

	for (const bp of proposal.backlinkPaths) {
		const bf = app.vault.getAbstractFileByPath(bp);
		if (bf instanceof TFile) {
			backlinkOriginals.set(bp, {
				file: bf,
				content: await app.vault.read(bf),
			});
		}
	}

	const snapshots: BatchSnapshotEntry[] = [];

	// 2. 유지 노트에 병합본 저장
	await app.vault.modify(keepFile, proposal.mergedContent);
	snapshots.push({
		path: keepFile.path,
		originalRawContent: originalKeepRaw,
	});

	// 3. 백링크 파일들의 [[원본]] 참조를 [[유지 노트]]로 이전
	const archivePathNoExt = normalizePath(archiveFile.path).replace(/\.md$/i, '');
	const oldTargets = [archiveFile.basename, archivePathNoExt];
	let migratedBacklinks = 0;

	for (const { file: bf, content: origContent } of backlinkOriginals.values()) {
		const updated = replaceWikiLinkTargetInMarkdown(origContent, oldTargets, keepFile, app);
		if (updated !== origContent) {
			await app.vault.modify(bf, updated);
			snapshots.push({
				path: bf.path,
				originalRawContent: origContent,
			});
			migratedBacklinks++;
		}
	}

	// 4. 마지막에 원본 노트를 아카이브 폴더로 안전 이동 (Obsidian 자동 링크 변경과 충돌 방지)
	const targetMovePath = normalizePath(`${folderCheck.normalizedFolder}/${archiveFile.name}`);
	const moved = await executeSafeFileMove(app, archiveFile, targetMovePath, {
		conflictPolicy: 'rename-suffix',
		createFolderIfMissing: true,
		excludedPaths: excluded,
	});

	const movedToPath = moved?.movedToPath ?? archiveFile.path;
	if (moved) {
		snapshots.push({
			path: moved.movedFromPath,
			originalRawContent: originalArchiveRaw,
			movedFromPath: moved.movedFromPath,
			movedToPath: moved.movedToPath,
		});
	}

	if (snapshots.length > 0) {
		addBatchHistoryEntry({
			id: crypto.randomUUID(),
			timestamp: Date.now(),
			recipeId: 'summary-callout',
			appliedCount: snapshots.length,
			rolledBack: false,
			snapshots,
			source: 'health',
			actionLabel: opts.actionLabel,
		});
	}

	return {
		keepPath: keepFile.path,
		movedToPath,
		migratedBacklinks,
		snapshots,
	};
}
