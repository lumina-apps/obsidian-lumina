/**
 * watchJobExecutor.ts
 *
 * 폴더 자동감시 단일 잡 실행 및 Auto-Stage 검토 대기 항목 승인 실행기.
 * - 일일 상한 및 최소 본문 길이 검사
 * - `auto-stage`(검토 대기열 적재) 및 `auto-apply`(즉시 반영 + 롤백 스냅샷 저장)
 * - 429 Rate Limit 재시도 및 AbortSignal 기반 대기 처리
 */

import { Notice, TFile, type App } from 'obsidian';
import type LuminaPlugin from '../../../main';
import { addBatchHistoryEntry } from '../../../core/store/batchStore';
import {
	addWatchActivityLog,
	getBatchWatchState,
	getTodayProcessedCount,
	incrementDailyProcessed,
	markWatchStagedConflict,
	removeWatchStagedItem,
	upsertWatchStagedItem,
} from '../../../core/store/batchWatchStore';
import { canUseProFeature } from '../../../core/store/entitlementStore';
import { debugLogger } from '../../../shared/debugLogger';
import { t } from '../../../shared/locales/helpers';
import type { BatchRecipeId } from '../../../shared/types/batch.types';
import type {
	FolderWatchRule,
	WatchApproveResult,
	WatchStagedItem,
	WatchStagedStep,
} from '../../../shared/types/batchWatch.types';
import { normalizeError } from '../../../shared/utils/errorUtils';
import { formatLlmError } from '../../../shared/utils/llmErrorFormatter';
import { applyProposedToFile } from '../batchApplyHelper';
import { isRateLimitError, splitFrontmatterAndBody } from '../recipes/batchLlmHelper';
import { executeRecipeForFile } from '../recipes/batchRecipes';
import { executeSafeFileMove, resolveMoveTargetPath } from './folderMover';
import {
	isEligibleWatchMarkdownFile,
	matchesWatchRuleFolder,
	matchesWatchRuleTagFilter,
} from './watchRuleMatcher';

/** 429 Rate Limit 최대 재시도 횟수 */
const MAX_RATE_LIMIT_RETRIES = 2;
/** 자동 스캔에서 동일 파일·동일 사유 스킵 로그 중복 억제 창 (ms) */
const MIN_LENGTH_SKIP_DEDUP_MS = 5 * 60 * 1000;

export interface WatchJobExecutorContext {
	app: App;
	plugin: LuminaPlugin;
	rateLimitRetryWaitMs: number;
	isDestroyed: () => boolean;
	getExcludedPaths: () => string[];
	getAllRules: () => FolderWatchRule[];
	markSelfCooldown: (filePath: string) => void;
	processingPaths: Set<string>;
	/** 일일 자동 처리 카운터가 갱신되었을 때 기기 로컬 스토리지에 동기화하는 콜백 */
	onDailyUsageUpdated?: (dateKey: string, count: number) => void;
}

/**
 * 중단 신호(AbortSignal)를 준수하며 지정 시간(ms) 동안 대기합니다.
 */
async function waitAbortable(ms: number, signal: AbortSignal): Promise<void> {
	if (ms <= 0 || signal.aborted) return;
	await new Promise<void>((resolve) => {
		const onAbort = () => {
			window.clearTimeout(timer);
			resolve();
		};
		const timer = window.setTimeout(() => {
			signal.removeEventListener('abort', onAbort);
			resolve();
		}, ms);
		signal.addEventListener('abort', onAbort, { once: true });
	});
}

async function executeRecipeWithRetry(
	ctx: WatchJobExecutorContext,
	file: TFile,
	recipeId: FolderWatchRule['recipes'][number],
	rule: FolderWatchRule,
	excludedPaths: string[],
	signal: AbortSignal,
	overrideRawContent?: string,
) {
	let attempt = 0;
	while (true) {
		try {
			return await executeRecipeForFile(
				ctx.app,
				ctx.plugin,
				file,
				recipeId,
				rule.recipeOptions,
				{
					skipIfAlreadyHasTarget: rule.skipIfAlreadyHasTarget,
					minContentLength: rule.minContentLength,
					excludedPaths,
					overrideRawContent,
				},
				signal,
			);
		} catch (err) {
			if (signal.aborted || !isRateLimitError(err) || attempt >= MAX_RATE_LIMIT_RETRIES) {
				throw err;
			}
			attempt++;
			await waitAbortable(ctx.rateLimitRetryWaitMs, signal);
		}
	}
}

async function resolveMoveWithRetry(
	ctx: WatchJobExecutorContext,
	file: TFile,
	rule: FolderWatchRule,
	effectiveTags: readonly string[] | undefined,
	excludedPaths: string[],
	signal: AbortSignal,
) {
	let attempt = 0;
	while (true) {
		try {
			return await resolveMoveTargetPath(ctx.app, ctx.plugin, file, rule.moveAction, {
				effectiveTags,
				excludedPaths,
				providerId: rule.recipeOptions.providerId,
				modelId: rule.recipeOptions.modelId,
				minContentLength: rule.minContentLength,
				disallowedSourceFolder: rule.sourceFolder,
				includeSubfolders: rule.includeSubfolders,
				signal,
			});
		} catch (err) {
			if (signal.aborted || !isRateLimitError(err) || attempt >= MAX_RATE_LIMIT_RETRIES) {
				throw err;
			}
			attempt++;
			await waitAbortable(ctx.rateLimitRetryWaitMs, signal);
		}
	}
}

/**
 * 단일 파일에 대해 폴더 자동감시 규칙의 레시피 및 이동 액션을 실행합니다.
 * 수동 실행(`opts.manual === true`)은 일일 상한 체크를 우회하고 카운터를 증가시키지 않습니다.
 */
export async function executeWatchJob(
	ctx: WatchJobExecutorContext,
	rule: FolderWatchRule,
	filePath: string,
	signal: AbortSignal,
	opts?: { manual?: boolean },
): Promise<void> {
	const isManual = Boolean(opts?.manual);
	const maxDaily = Math.max(1, ctx.plugin.settings.batchWatch?.dailyMaxItems ?? 30);
	if (!isManual && getTodayProcessedCount() >= maxDaily) {
		addWatchActivityLog({
			id: crypto.randomUUID(),
			timestamp: Date.now(),
			ruleId: rule.id,
			ruleName: rule.name,
			path: filePath,
			status: 'daily-cap',
			detail: `Daily limit ${maxDaily} reached`,
		});
		return;
	}

	const excludedPaths = ctx.getExcludedPaths();
	const abstractFile = ctx.app.vault.getAbstractFileByPath(filePath);
	if (!(abstractFile instanceof TFile)) return;
	if (!isEligibleWatchMarkdownFile(abstractFile, excludedPaths)) return;
	if (!matchesWatchRuleFolder(abstractFile.path, rule)) return;
	if (rule.tagFilter.trim() && !matchesWatchRuleTagFilter(ctx.app, abstractFile, rule.tagFilter)) {
		return;
	}

	ctx.processingPaths.add(filePath);

	try {
		const originalRawContent = await ctx.app.vault.read(abstractFile);
		const bodyLength = splitFrontmatterAndBody(originalRawContent).body.trim().length;
		const minChars = Math.max(10, rule.minContentLength);
		if (rule.minContentLength > 0 && bodyLength < minChars) {
			const now = Date.now();
			const detail = `Below min length (${bodyLength}/${minChars} chars)`;
			const isDuplicateAutoSkip =
				!isManual &&
				getBatchWatchState().activityLog.some(
					(entry) =>
						entry.ruleId === rule.id &&
						entry.path === filePath &&
						entry.status === 'skipped' &&
						entry.detail === detail &&
						now - entry.timestamp < MIN_LENGTH_SKIP_DEDUP_MS,
				);
			if (!isDuplicateAutoSkip) {
				addWatchActivityLog({
					id: crypto.randomUUID(),
					timestamp: now,
					ruleId: rule.id,
					ruleName: rule.name,
					path: filePath,
					status: 'skipped',
					detail,
				});
			}
			return;
		}

		let effectiveTags: string[] | undefined;
		let totalTokens = 0;

		if (rule.executionMode === 'auto-stage') {
			const steps: WatchStagedStep[] = [];
			// 다중 content 레시피가 앞선 본문 변경을 덮어쓰지 않도록 누적 본문을 다음 스텝에 전달합니다.
			let currentRawContent = originalRawContent;
			for (const recipeId of rule.recipes) {
				if (signal.aborted || ctx.isDestroyed()) return;
				const res = await executeRecipeWithRetry(
					ctx,
					abstractFile,
					recipeId,
					rule,
					excludedPaths,
					signal,
					currentRawContent,
				);
				totalTokens += res.tokensUsed;
				if (res.proposed) {
					steps.push({ recipeId, proposed: res.proposed });
					if (res.proposed.kind === 'content' && res.proposed.afterContent !== undefined) {
						currentRawContent = res.proposed.afterContent;
					}
					if (recipeId === 'frontmatter' && res.proposed.afterTags) {
						effectiveTags = [...res.proposed.afterTags];
					}
				}
			}

			let moveProposal: WatchStagedItem['moveProposal'];
			if (rule.moveAction.mode !== 'none' && !signal.aborted && !ctx.isDestroyed()) {
				const moveRes = await resolveMoveWithRetry(
					ctx,
					abstractFile,
					rule,
					effectiveTags,
					excludedPaths,
					signal,
				);
				totalTokens += moveRes.tokensUsed;
				if (moveRes.targetPath) {
					moveProposal = {
						fromPath: abstractFile.path,
						toPath: moveRes.targetPath,
						reason: moveRes.reason,
					};
				}
			}

			if (steps.length === 0 && !moveProposal) {
				addWatchActivityLog({
					id: crypto.randomUUID(),
					timestamp: Date.now(),
					ruleId: rule.id,
					ruleName: rule.name,
					path: filePath,
					status: 'skipped',
				});
				return;
			}

			if (!isManual) {
				incrementDailyProcessed();
				const updatedState = getBatchWatchState();
				ctx.onDailyUsageUpdated?.(
					updatedState.dailyDateKey,
					updatedState.dailyProcessedCount,
				);
			}
			upsertWatchStagedItem({
				id: crypto.randomUUID(),
				ruleId: rule.id,
				ruleName: rule.name,
				path: abstractFile.path,
				basename: abstractFile.basename,
				createdAt: Date.now(),
				steps,
				stagedRawContent: originalRawContent,
				...(moveProposal ? { moveProposal } : {}),
				tokensUsed: totalTokens,
			});
			addWatchActivityLog({
				id: crypto.randomUUID(),
				timestamp: Date.now(),
				ruleId: rule.id,
				ruleName: rule.name,
				path: abstractFile.path,
				...(moveProposal ? { targetPath: moveProposal.toPath } : {}),
				status: 'staged',
			});
			return;
		}

		// auto-apply 모드: 즉시 반영 + 롤백 스냅샷 저장
		let didModify = false;
		ctx.markSelfCooldown(abstractFile.path);

		for (const recipeId of rule.recipes) {
			if (signal.aborted || ctx.isDestroyed()) return;
			const res = await executeRecipeWithRetry(
				ctx,
				abstractFile,
				recipeId,
				rule,
				excludedPaths,
				signal,
			);
			totalTokens += res.tokensUsed;
			if (res.proposed) {
				ctx.markSelfCooldown(abstractFile.path);
				await applyProposedToFile(ctx.app, abstractFile, res.proposed, {
					excludedPaths,
				});
				didModify = true;
				if (recipeId === 'frontmatter' && res.proposed.afterTags) {
					effectiveTags = [...res.proposed.afterTags];
				}
			}
		}

		let moved: { movedFromPath: string; movedToPath: string } | null = null;
		if (rule.moveAction.mode !== 'none' && !signal.aborted && !ctx.isDestroyed()) {
			const moveRes = await resolveMoveWithRetry(
				ctx,
				abstractFile,
				rule,
				effectiveTags,
				excludedPaths,
				signal,
			);
			totalTokens += moveRes.tokensUsed;
			if (moveRes.targetPath) {
				ctx.markSelfCooldown(abstractFile.path);
				ctx.markSelfCooldown(moveRes.targetPath);
				moved = await executeSafeFileMove(ctx.app, abstractFile, moveRes.targetPath, {
					conflictPolicy: rule.moveAction.conflictPolicy,
					createFolderIfMissing: rule.moveAction.createFolderIfMissing,
					excludedPaths,
				});
			}
		}

		if (!didModify && !moved) {
			addWatchActivityLog({
				id: crypto.randomUUID(),
				timestamp: Date.now(),
				ruleId: rule.id,
				ruleName: rule.name,
				path: filePath,
				status: 'skipped',
			});
			return;
		}

		if (!isManual) {
			incrementDailyProcessed();
			const updatedState = getBatchWatchState();
			ctx.onDailyUsageUpdated?.(
				updatedState.dailyDateKey,
				updatedState.dailyProcessedCount,
			);
		}
		const primaryRecipe: BatchRecipeId = rule.recipes[0] ?? 'folder-move';
		addBatchHistoryEntry({
			id: crypto.randomUUID(),
			timestamp: Date.now(),
			recipeId: primaryRecipe,
			appliedCount: 1,
			rolledBack: false,
			source: 'watch',
			ruleName: rule.name,
			snapshots: [
				{
					path: moved?.movedFromPath ?? filePath,
					originalRawContent,
					...(moved
						? {
								movedFromPath: moved.movedFromPath,
								movedToPath: moved.movedToPath,
							}
						: {}),
				},
			],
		});

		addWatchActivityLog({
			id: crypto.randomUUID(),
			timestamp: Date.now(),
			ruleId: rule.id,
			ruleName: rule.name,
			path: filePath,
			...(moved ? { targetPath: moved.movedToPath } : {}),
			status: moved ? 'moved' : 'applied',
		});
	} catch (err) {
		if (signal.aborted) return;
		const msg = formatLlmError(err);
		debugLogger.logError(
			'batch_watch',
			normalizeError(err, `Watch job failed (${filePath}): ${msg}`),
		);
		addWatchActivityLog({
			id: crypto.randomUUID(),
			timestamp: Date.now(),
			ruleId: rule.id,
			ruleName: rule.name,
			path: filePath,
			status: 'failed',
			detail: msg,
		});
	} finally {
		ctx.processingPaths.delete(filePath);
	}
}

/**
 * Auto-Stage 검토 대기 항목 1건을 실제 볼트 파일에 적용하고 상세 결과 사유를 반환합니다.
 * 외부 수정 충돌 시 항목은 삭제하지 않고 `conflictDetected` 플래그만 표시합니다.
 */
export async function approveWatchStagedItemDetailed(
	ctx: WatchJobExecutorContext,
	stagedId: string,
	opts?: { silentNotice?: boolean },
): Promise<WatchApproveResult> {
	if (ctx.isDestroyed() || !canUseProFeature('batch-studio')) {
		return { status: 'not-found', stagedId };
	}
	const item = getBatchWatchState().stagedItems.find((s) => s.id === stagedId);
	if (!item) {
		return { status: 'not-found', stagedId };
	}

	const abstractFile = ctx.app.vault.getAbstractFileByPath(item.path);
	if (!(abstractFile instanceof TFile)) {
		removeWatchStagedItem(stagedId);
		addWatchActivityLog({
			id: crypto.randomUUID(),
			timestamp: Date.now(),
			ruleId: item.ruleId,
			ruleName: item.ruleName,
			path: item.path,
			status: 'failed',
			detail: `File not found: ${item.path}`,
		});
		return { status: 'not-found', stagedId, path: item.path, basename: item.basename };
	}

	const rule = ctx.getAllRules().find((r) => r.id === item.ruleId);
	const excludedPaths = ctx.getExcludedPaths();

	// 동일 파일에 대한 승인/실행 중복 진입 방지
	if (ctx.processingPaths.has(item.path)) {
		return { status: 'busy', stagedId, path: item.path, basename: item.basename };
	}

	ctx.processingPaths.add(item.path);
	ctx.markSelfCooldown(item.path);
	if (item.moveProposal?.toPath) {
		ctx.markSelfCooldown(item.moveProposal.toPath);
	}

	try {
		const originalRawContent = await ctx.app.vault.read(abstractFile);
		// 순수 이동 전용 항목은 본문을 덮어쓰지 않으므로, 다른 파일 이동으로 인한 자동 링크 갱신 오탐을 방지합니다.
		const isMoveOnly = item.steps.length === 0 && Boolean(item.moveProposal?.toPath);
		if (
			!isMoveOnly &&
			item.stagedRawContent !== undefined &&
			originalRawContent !== item.stagedRawContent
		) {
			const conflictMsg = t('batchStudio.inspector.conflictError', { path: item.path });
			debugLogger.logWarn('batch_watch', conflictMsg);
			markWatchStagedConflict(stagedId, true);
			addWatchActivityLog({
				id: crypto.randomUUID(),
				timestamp: Date.now(),
				ruleId: item.ruleId,
				ruleName: item.ruleName,
				path: item.path,
				status: 'failed',
				detail: conflictMsg,
			});
			if (!opts?.silentNotice) {
				new Notice(t('batchStudio.watch.approveConflictNotice', { name: item.basename }));
			}
			return { status: 'conflict', stagedId, path: item.path, basename: item.basename };
		}

		let didModify = false;
		// content 변경(vault.modify)을 먼저 적용한 뒤 frontmatter(processFrontMatter)를 적용해 덮어쓰기를 방지합니다.
		const contentSteps = item.steps.filter((s) => s.proposed.kind === 'content');
		const nonContentSteps = item.steps.filter((s) => s.proposed.kind !== 'content');

		if (contentSteps.length > 0) {
			const finalContentStep = contentSteps[contentSteps.length - 1];
			ctx.markSelfCooldown(abstractFile.path);
			await applyProposedToFile(ctx.app, abstractFile, finalContentStep.proposed, {
				excludedPaths,
			});
			didModify = true;
		}

		for (const step of nonContentSteps) {
			ctx.markSelfCooldown(abstractFile.path);
			await applyProposedToFile(ctx.app, abstractFile, step.proposed, { excludedPaths });
			didModify = true;
		}

		let moved: { movedFromPath: string; movedToPath: string } | null = null;
		if (item.moveProposal?.toPath) {
			ctx.markSelfCooldown(abstractFile.path);
			ctx.markSelfCooldown(item.moveProposal.toPath);
			moved = await executeSafeFileMove(ctx.app, abstractFile, item.moveProposal.toPath, {
				conflictPolicy: rule?.moveAction.conflictPolicy ?? 'rename-suffix',
				createFolderIfMissing: rule?.moveAction.createFolderIfMissing ?? true,
				excludedPaths,
			});
		}

		if (didModify || moved) {
			const primaryRecipe: BatchRecipeId = item.steps[0]?.recipeId ?? 'folder-move';
			addBatchHistoryEntry({
				id: crypto.randomUUID(),
				timestamp: Date.now(),
				recipeId: primaryRecipe,
				appliedCount: 1,
				rolledBack: false,
				source: 'watch',
				ruleName: item.ruleName,
				snapshots: [
					{
						path: moved?.movedFromPath ?? item.path,
						originalRawContent,
						...(moved
							? {
									movedFromPath: moved.movedFromPath,
									movedToPath: moved.movedToPath,
								}
							: {}),
					},
				],
			});
		}

		removeWatchStagedItem(stagedId);
		addWatchActivityLog({
			id: crypto.randomUUID(),
			timestamp: Date.now(),
			ruleId: item.ruleId,
			ruleName: item.ruleName,
			path: item.path,
			...(moved ? { targetPath: moved.movedToPath } : {}),
			status: moved ? 'moved' : 'applied',
		});
		return { status: 'applied', stagedId, path: item.path, basename: item.basename };
	} catch (err) {
		const msg = formatLlmError(err);
		debugLogger.logError('batch_watch', normalizeError(err, `Approve staged failed: ${msg}`));
		addWatchActivityLog({
			id: crypto.randomUUID(),
			timestamp: Date.now(),
			ruleId: item.ruleId,
			ruleName: item.ruleName,
			path: item.path,
			status: 'failed',
			detail: msg,
		});
		return { status: 'error', stagedId, path: item.path, basename: item.basename };
	} finally {
		ctx.processingPaths.delete(item.path);
	}
}

/**
 * Auto-Stage 검토 대기 항목 1건을 실제 볼트 파일에 적용(내용 수정 + 폴더 이동)하고 롤백 스냅샷을 기록합니다.
 */
export async function approveWatchStagedItem(
	ctx: WatchJobExecutorContext,
	stagedId: string,
): Promise<boolean> {
	const result = await approveWatchStagedItemDetailed(ctx, stagedId);
	return result.status === 'applied';
}
