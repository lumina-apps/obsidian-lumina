/**
 * duplicateMergeFixer.ts
 *
 * 의미 기반 중복 노트 쌍을 결정론적 프론트매터 병합 + LLM 본문 통합으로 초안 생성(HITL Diff 검수)하고,
 * 승인 시 [유지 노트 수정 → 백링크(.md/.canvas) 이전 → 흡수 노트 아카이브/휴지통 정리]의
 * 엄격한 트랜잭션 순서와 중간 실패 보상 롤백으로 반영합니다.
 */

import { App, TFile, normalizePath } from 'obsidian';
import type LuminaPlugin from '../../../main';
import { addBatchHistoryEntry } from '../../../core/store/batchStore';
import {
	executeSafeFileMove,
	validateMoveDestination,
} from '../../../core/vault/safeFileMover';
import { restoreBatchSnapshots } from '../../../core/vault/snapshotRollback';
import { callBatchLlm, isBatchLlmTruncatedError } from '../../../core/vault/vaultLlmHelper';
import { debugLogger } from '../../../shared/debugLogger';
import { t } from '../../../shared/locales/helpers';
import type { BatchSnapshotEntry } from '../../../shared/types/batch.types';
import {
	DEFAULT_DUPLICATE_ARCHIVE_FOLDER,
	type AffectedBacklinkSummary,
	type DuplicateCleanupMode,
	type DuplicateMergeProposal,
	type DuplicateNotePair,
} from '../../../shared/types/health.types';
import { computeLineDiff } from '../../../shared/utils/lineDiff';
import {
	extractHeadingsAndBlockIds,
	findCanvasBacklinkFiles,
	planCanvasBacklinkRedirect,
	planMarkdownBacklinkRedirect,
	stripSelfLinksInMergedNote,
} from './backlinkRedirector';
import {
	mergeFrontmatterDeterministically,
	stripLeadingFrontmatter,
} from './frontmatterMerger';
import { replaceWikiLinkTargetInMarkdown } from './wikilinkRewriter';
import { assertVaultHealthPro } from '../healthProGuard';

import { generateUUID } from '../../../shared/utils/uuid';
export {
	DEFAULT_DUPLICATE_ARCHIVE_FOLDER,
	type AffectedBacklinkSummary,
	type DuplicateCleanupMode,
	type DuplicateMergeProposal,
};

/** LLM 본문 병합 시 조용한 잘림을 방지하기 위한 합산 본문 최대 길이(문자 수) */
export const MAX_SAFE_MERGE_INPUT_CHARS = 40_000;

/** 유지/흡수 노트 비교 지표 */
export interface DuplicateNoteMetrics {
	path: string;
	backlinks: number;
	size: number;
	mtime: number;
}

/** 유지 노트 자동 추천 결과 */
export interface KeepSideRecommendation {
	recommendedSide: 'A' | 'B';
	metricsA: DuplicateNoteMetrics;
	metricsB: DuplicateNoteMetrics;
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
 * 백링크 수 → 본문 크기 → 최근 수정일 순으로 유지할 노트(A/B)를 자동 추천합니다.
 */
export function recommendKeepSide(app: App, pair: DuplicateNotePair): KeepSideRecommendation {
	const backlinksA = findBacklinkPathsForFile(app, pair.pathA, [pair.pathA, pair.pathB]).length;
	const backlinksB = findBacklinkPathsForFile(app, pair.pathB, [pair.pathA, pair.pathB]).length;

	const metricsA: DuplicateNoteMetrics = {
		path: pair.pathA,
		backlinks: backlinksA,
		size: pair.sizeA,
		mtime: pair.mtimeA,
	};
	const metricsB: DuplicateNoteMetrics = {
		path: pair.pathB,
		backlinks: backlinksB,
		size: pair.sizeB,
		mtime: pair.mtimeB,
	};

	let recommendedSide: 'A' | 'B' = 'A';
	if (backlinksA !== backlinksB) {
		recommendedSide = backlinksA > backlinksB ? 'A' : 'B';
	} else if (pair.sizeA !== pair.sizeB) {
		recommendedSide = pair.sizeA > pair.sizeB ? 'A' : 'B';
	} else if (pair.mtimeA !== pair.mtimeB) {
		recommendedSide = pair.mtimeA >= pair.mtimeB ? 'A' : 'B';
	}

	return {
		recommendedSide,
		metricsA,
		metricsB,
	};
}

/**
 * 두 중복 노트의 프론트매터는 결정론적으로 병합하고, 순수 본문만 LLM에 전달해 통합 초안과
 * 백링크(`.md`/`.canvas`) 영향 범위 미리보기를 생성합니다.
 */
export async function proposeDuplicateMerge(
	app: App,
	plugin: LuminaPlugin,
	pair: DuplicateNotePair,
	opts: {
		keepSide: 'A' | 'B';
		archiveFolder?: string;
		cleanupMode?: DuplicateCleanupMode;
		preserveContextAlias?: boolean;
		providerId?: string;
		modelId?: string;
		signal?: AbortSignal;
	},
): Promise<DuplicateMergeProposal> {
	assertVaultHealthPro();
	const keepPath = normalizePath(opts.keepSide === 'A' ? pair.pathA : pair.pathB);
	const archivePath = normalizePath(opts.keepSide === 'A' ? pair.pathB : pair.pathA);

	const keepFile = app.vault.getAbstractFileByPath(keepPath);
	const archiveFile = app.vault.getAbstractFileByPath(archivePath);
	if (!(keepFile instanceof TFile) || !(archiveFile instanceof TFile)) {
		throw new Error(`Duplicate note file not found: ${keepPath} or ${archivePath}`);
	}

	const originalKeepContent = await app.vault.read(keepFile);
	const archiveContent = await app.vault.read(archiveFile);

	const fmMerged = mergeFrontmatterDeterministically({
		keepRaw: originalKeepContent,
		archiveRaw: archiveContent,
		keepBasename: keepFile.basename,
		archiveBasename: archiveFile.basename,
	});

	const combinedBodyChars = fmMerged.keepBody.length + fmMerged.archiveBody.length;
	if (combinedBodyChars > MAX_SAFE_MERGE_INPUT_CHARS) {
		throw new Error(
			t('vaultHealth.mergeTooLargeError', { max: MAX_SAFE_MERGE_INPUT_CHARS }),
		);
	}

	const prompt = `You are merging the markdown BODY of two overlapping Obsidian notes into ONE clean, comprehensive canonical body.

CRITICAL RULES:
1. Keep ALL unique facts, insights, examples, code blocks, external [[wikilinks]], headings, and block IDs (^block-id) from BOTH bodies.
2. Eliminate redundant or duplicated sentences/sections cleanly.
3. Do NOT output YAML frontmatter (--- ... ---); frontmatter is merged separately in code.
4. Remove or convert mutual self-links pointing to "${keepFile.basename}" or "${archiveFile.basename}" into plain text.
5. Preserve the primary language, tone, and markdown structure of the Primary Note body.
6. Output ONLY the final merged markdown body (no commentary, no preamble).

=== Primary Note Body (to keep & update): ${keepFile.path} ===
${fmMerged.keepBody}

=== Secondary Note Body (to merge & retire): ${archiveFile.path} ===
${fmMerged.archiveBody}`;

	const dynamicMaxTokens = Math.min(
		8192,
		Math.max(3000, Math.ceil(combinedBodyChars * 0.6)),
	);

	let llmResult: { text: string; tokensUsed: number };
	try {
		llmResult = await callBatchLlm(
			plugin,
			{
				providerId: opts.providerId ?? '',
				modelId: opts.modelId ?? '',
			},
			keepFile.path,
			'Duplicate Note Merge',
			prompt,
			opts.signal,
			dynamicMaxTokens,
			{
				reasoning: { effort: 'off' },
				failOnTruncated: true,
			},
		);
	} catch (err) {
		if (isBatchLlmTruncatedError(err)) {
			throw new Error(t('vaultHealth.mergeTruncatedError'));
		}
		throw err;
	}

	const bodyWithoutFence = stripOuterMarkdownFence(llmResult.text);
	const bodyWithoutFm = stripLeadingFrontmatter(bodyWithoutFence);
	const cleanedBody = stripSelfLinksInMergedNote(bodyWithoutFm, keepFile, archiveFile);
	if (!cleanedBody.trim()) {
		throw new Error('LLM returned an empty merged note.');
	}

	const normalizedBody = cleanedBody.endsWith('\n') ? cleanedBody : `${cleanedBody}\n`;
	const mergedContent = fmMerged.frontmatterBlock
		? `${fmMerged.frontmatterBlock}${normalizedBody}`
		: normalizedBody;

	// 병합본 내 살아남은 헤딩/블록 ID를 인메모리로 추출해 백링크 subpath 생존 여부를 선검증
	const anchors = extractHeadingsAndBlockIds(normalizedBody);
	const mdBacklinkPaths = findBacklinkPathsForFile(app, archiveFile.path, [
		keepFile.path,
		archiveFile.path,
	]);
	const canvasFiles = await findCanvasBacklinkFiles(app, archiveFile.path);

	const affectedBacklinks: AffectedBacklinkSummary[] = [];
	const allBacklinkPathSet = new Set<string>();

	for (const bp of mdBacklinkPaths) {
		allBacklinkPathSet.add(bp);
		const bf = app.vault.getAbstractFileByPath(bp);
		if (!(bf instanceof TFile)) {
			affectedBacklinks.push({
				path: bp,
				isCanvas: false,
				replacedCount: 1,
				hasEmbed: false,
				lostSubpaths: [],
				staleCacheSkipped: false,
			});
			continue;
		}

		const hasCache =
			typeof app.metadataCache?.getFileCache === 'function' &&
			Boolean(app.metadataCache.getFileCache(bf));

		if (hasCache && typeof app.vault?.read === 'function') {
			const raw = await app.vault.read(bf);
			const plan = planMarkdownBacklinkRedirect(app, bf, raw, archiveFile, keepFile, {
				targetHeadings: anchors.headings,
				targetBlockIds: anchors.blockIds,
				preserveContextAlias: opts.preserveContextAlias,
			});
			affectedBacklinks.push({
				path: bp,
				isCanvas: false,
				replacedCount: plan.replacedCount,
				hasEmbed: plan.hasEmbed,
				lostSubpaths: plan.lostSubpaths,
				staleCacheSkipped: plan.staleCacheSkipped,
			});
		} else {
			affectedBacklinks.push({
				path: bp,
				isCanvas: false,
				replacedCount: 1,
				hasEmbed: false,
				lostSubpaths: [],
				staleCacheSkipped: false,
			});
		}
	}

	for (const { file: cf, rawContent } of canvasFiles) {
		allBacklinkPathSet.add(cf.path);
		const plan = planCanvasBacklinkRedirect(
			cf.path,
			rawContent,
			archiveFile.path,
			keepFile.path,
			{
				targetHeadings: anchors.headings,
				targetBlockIds: anchors.blockIds,
			},
		);
		affectedBacklinks.push({
			path: cf.path,
			isCanvas: true,
			replacedCount: plan.replacedCount,
			hasEmbed: false,
			lostSubpaths: plan.lostSubpaths,
			staleCacheSkipped: false,
		});
	}

	const backlinkPaths = Array.from(allBacklinkPathSet).sort((a, b) => a.localeCompare(b));

	return {
		pairId: pair.id,
		keepPath: keepFile.path,
		archivePath: archiveFile.path,
		archiveFolder: opts.archiveFolder?.trim() || DEFAULT_DUPLICATE_ARCHIVE_FOLDER,
		originalKeepContent,
		mergedContent,
		diffLines: computeLineDiff(originalKeepContent, mergedContent),
		backlinkPaths,
		tokensUsed: llmResult.tokensUsed,
		cleanupMode: opts.cleanupMode ?? 'archive',
		preserveContextAlias: opts.preserveContextAlias ?? false,
		baselineKeepRaw: originalKeepContent,
		baselineArchiveRaw: archiveContent,
		baselineKeepMtime: keepFile.stat?.mtime ?? (opts.keepSide === 'A' ? pair.mtimeA : pair.mtimeB),
		baselineArchiveMtime:
			archiveFile.stat?.mtime ?? (opts.keepSide === 'A' ? pair.mtimeB : pair.mtimeA),
		affectedBacklinks,
		mergedAliasesAdded: fmMerged.mergedAliasesAdded,
	};
}

/**
 * 유지 노트와 흡수 노트의 파일명(basename)이 동일한 경우, 아카이브 폴더 이동 후에도
 * 볼트 내 동명 파일 공존으로 `[[파일명]]` 백링크가 아카이브본으로 해석되는 충돌을 막기 위해
 * 아카이브 파일명에 `_archived` 접미사를 부여합니다.
 */
function buildArchiveTargetFileName(keepFile: TFile, archiveFile: TFile): string {
	if (keepFile.basename.toLowerCase() !== archiveFile.basename.toLowerCase()) {
		return archiveFile.name;
	}
	return archiveFile.extension
		? `${archiveFile.basename}_archived.${archiveFile.extension}`
		: `${archiveFile.name}_archived`;
}

/**
 * 검수 승인된 중복 병합 제안을 엄격한 3단계 트랜잭션으로 볼트에 적용합니다.
 * Pre-flight) 아카이브 경로·Stale Check(외부 변경 감지)·대상 파일 원문 메모리 확보
 * Step 1) 유지 노트(A)에 통합본 저장
 * Step 2) 백링크(.md/.canvas)들의 [[B]] → [[A]] 오프셋 기반 리다이렉트
 * Step 3) 흡수 노트(B)를 아카이브 폴더 이동(`vault.rename`) 또는 휴지통 이동(`trashFile`)
 * 중간 실패 시 그 시점까지 쌓인 스냅샷만 즉시 `restoreBatchSnapshots()`로 보상 롤백합니다.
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
	trashed: boolean;
	migratedBacklinks: number;
	preservedBacklinks: number;
	skippedStaleBacklinks: string[];
	snapshots: BatchSnapshotEntry[];
}> {
	assertVaultHealthPro();
	const cleanupMode: DuplicateCleanupMode = proposal.cleanupMode ?? 'archive';
	const excluded = opts.excludedPaths ? [...opts.excludedPaths] : [];

	let normalizedArchiveFolder = '';
	if (cleanupMode === 'archive') {
		const folderCheck = validateMoveDestination(proposal.archiveFolder, {
			excludedPaths: excluded,
			configDir: app.vault?.configDir,
		});
		if (!folderCheck.valid) {
			throw new Error(
				`Invalid archive folder: ${proposal.archiveFolder} (${folderCheck.reason ?? 'invalid'})`,
			);
		}
		normalizedArchiveFolder = folderCheck.normalizedFolder;
	}

	const keepFile = app.vault.getAbstractFileByPath(proposal.keepPath);
	const archiveFile = app.vault.getAbstractFileByPath(proposal.archivePath);
	if (!(keepFile instanceof TFile) || !(archiveFile instanceof TFile)) {
		throw new Error(`Target files no longer exist for merge: ${proposal.keepPath}`);
	}

	// Pre-flight 1: 모든 수정 대상 원본 내용 확보 + 검수 중 외부 동기화(Stale) 검증
	const originalKeepRaw = await app.vault.read(keepFile);
	const originalArchiveRaw = await app.vault.read(archiveFile);

	const expectedKeepRaw = proposal.baselineKeepRaw ?? proposal.originalKeepContent;
	if (originalKeepRaw !== expectedKeepRaw) {
		throw new Error(
			t('vaultHealth.mergeStaleConflictError', { path: keepFile.path }),
		);
	}
	if (
		proposal.baselineArchiveRaw !== undefined &&
		originalArchiveRaw !== proposal.baselineArchiveRaw
	) {
		throw new Error(
			t('vaultHealth.mergeStaleConflictError', { path: archiveFile.path }),
		);
	}

	// Pre-flight 2: 실행 시점 최신 백링크(.md + .canvas) 탐색 및 원문 메모리 선확보
	const mdBacklinkSet = new Set<string>(
		findBacklinkPathsForFile(app, archiveFile.path, [keepFile.path, archiveFile.path]),
	);
	for (const bp of proposal.backlinkPaths) {
		if (!bp.toLowerCase().endsWith('.canvas')) {
			mdBacklinkSet.add(normalizePath(bp));
		}
	}

	const mdOriginals = new Map<string, { file: TFile; content: string }>();
	for (const bp of Array.from(mdBacklinkSet).sort((a, b) => a.localeCompare(b))) {
		const bf = app.vault.getAbstractFileByPath(bp);
		if (bf instanceof TFile) {
			mdOriginals.set(bp, {
				file: bf,
				content: await app.vault.read(bf),
			});
		}
	}

	const canvasOriginals = await findCanvasBacklinkFiles(app, archiveFile.path);
	const { body: mergedBody } = (() => {
		const m = proposal.mergedContent.match(/^(---\r?\n(?:[\s\S]*?\r?\n)?---\r?\n?)([\s\S]*)$/);
		return m ? { body: m[2] } : { body: proposal.mergedContent };
	})();
	const targetAnchors = extractHeadingsAndBlockIds(mergedBody);

	const archivePathNoExt = normalizePath(archiveFile.path).replace(/\.md$/i, '');
	const oldTargets = [archiveFile.basename, archivePathNoExt];
	const isSameBasename =
		keepFile.basename.toLowerCase() === archiveFile.basename.toLowerCase();

	const snapshots: BatchSnapshotEntry[] = [];
	let migratedBacklinks = 0;
	let preservedBacklinks = 0;
	const skippedStaleBacklinks: string[] = [];
	let movedToPath = archiveFile.path;
	let trashed = false;

	try {
		// Step 1. 유지 노트(A)에 병합본 저장
		await app.vault.modify(keepFile, proposal.mergedContent);
		snapshots.push({
			path: keepFile.path,
			originalRawContent: originalKeepRaw,
		});

		// Step 2. 백링크 노트(.md/.canvas)들의 B → A 리다이렉트
		for (const { file: bf, content: origContent } of mdOriginals.values()) {
			const fileCache =
				typeof app.metadataCache?.getFileCache === 'function'
					? app.metadataCache.getFileCache(bf)
					: null;

			let nextContent: string;
			if (fileCache) {
				const plan = planMarkdownBacklinkRedirect(app, bf, origContent, archiveFile, keepFile, {
					targetHeadings: targetAnchors.headings,
					targetBlockIds: targetAnchors.blockIds,
					preserveContextAlias: proposal.preserveContextAlias,
				});
				if (plan.staleCacheSkipped) {
					skippedStaleBacklinks.push(bf.path);
					continue;
				}
				nextContent = plan.updatedContent;
			} else {
				// metadataCache가 제공되지 않은 테스트·폴백 환경 호환
				nextContent = replaceWikiLinkTargetInMarkdown(origContent, oldTargets, keepFile, app);
			}

			if (nextContent !== origContent) {
				await app.vault.modify(bf, nextContent);
				snapshots.push({
					path: bf.path,
					originalRawContent: origContent,
				});
				migratedBacklinks++;
			} else if (isSameBasename) {
				preservedBacklinks++;
			}
		}

		for (const { file: cf, rawContent } of canvasOriginals) {
			const plan = planCanvasBacklinkRedirect(
				cf.path,
				rawContent,
				archiveFile.path,
				keepFile.path,
				{
					targetHeadings: targetAnchors.headings,
					targetBlockIds: targetAnchors.blockIds,
				},
			);
			if (plan.updatedContent !== rawContent) {
				await app.vault.modify(cf, plan.updatedContent);
				snapshots.push({
					path: cf.path,
					originalRawContent: rawContent,
				});
				migratedBacklinks++;
			}
		}

		// Step 3. 흡수 노트(B) 정리 (기본: 아카이브 이동, 선택: 휴지통)
		if (cleanupMode === 'trash') {
			await app.fileManager.trashFile(archiveFile);
			trashed = true;
			movedToPath = '';
			snapshots.push({
				path: archiveFile.path,
				originalRawContent: originalArchiveRaw,
				trashed: true,
			});
		} else {
			const archiveTargetName = buildArchiveTargetFileName(keepFile, archiveFile);
			const targetMovePath = normalizePath(`${normalizedArchiveFolder}/${archiveTargetName}`);
			const alreadyAtTarget = normalizePath(archiveFile.path) === targetMovePath;
			if (!alreadyAtTarget) {
				// Step 2에서 이미 모든 백링크를 이전했으므로 vault.rename 사용 가능 여부에 따라 자동 링크 레이스 차단
				const useVaultRename = typeof app.vault?.rename === 'function';
				const moved = await executeSafeFileMove(app, archiveFile, targetMovePath, {
					conflictPolicy: 'rename-suffix',
					createFolderIfMissing: true,
					excludedPaths: excluded,
					useVaultRename,
				});
				if (!moved) {
					throw new Error(`Failed to move secondary note to archive: ${targetMovePath}`);
				}
				movedToPath = moved.movedToPath;
				snapshots.push({
					path: moved.movedFromPath,
					originalRawContent: originalArchiveRaw,
					movedFromPath: moved.movedFromPath,
					movedToPath: moved.movedToPath,
					skipLinkUpdateOnRollback: true,
				});
			}
		}
	} catch (err) {
		// 중간 실패 보상 롤백: 그 시점까지 쌓인 스냅샷만 역순 복구
		if (snapshots.length > 0) {
			const restored = await restoreBatchSnapshots(app, snapshots, new Set(), () => {});
			const reason = err instanceof Error ? err.message : String(err);
			if (restored < snapshots.length) {
				const partialMsg = t('vaultHealth.mergeRollbackPartialError', {
					restored,
					total: snapshots.length,
					reason,
				});
				debugLogger.logError('health', partialMsg);
				throw new Error(partialMsg);
			}
			throw new Error(
				t('vaultHealth.mergeRollbackRecoveredError', {
					count: restored,
					reason,
				}),
			);
		}
		throw err;
	}

	if (snapshots.length > 0) {
		addBatchHistoryEntry({
			id: generateUUID(),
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
		trashed,
		migratedBacklinks,
		preservedBacklinks,
		skippedStaleBacklinks,
		snapshots,
	};
}
