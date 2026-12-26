/**
 * proDailyHandlers.ts
 *
 * Pro 전용 AI 데일리노트 MCP 툴 핸들러 (`run_daily_briefing`, `run_periodic_rollup`).
 * core/mcp에서 features/daily를 직접 참조하지 않도록 main.ts의 registerProToolHandlers()로 지연 등록됩니다.
 */

import { TFile } from 'obsidian';
import {
	calculateInclusiveDateRangeDays,
	findDailyNoteFileForExactPath,
	getTodayIsoDate,
	readDailyNoteTemplateContent,
	resolveDailyNoteConfig,
	resolveDailyNotePathFromConfig,
	type DailyNoteConfig,
} from '../../../core/vault/dailyNoteService';
import { blockIfPathNotAllowed, getStringArg, getStringOptArg } from '../../../core/mcp/server/handlerHelpers';
import { safeCreateFile, safeModifyFile } from '../../../core/mcp/server/handlers/utils/writeHandlerUtils';
import type { PathGuard } from '../../../core/mcp/server/pathGuard';
import { assertProToolAccess } from '../../../core/mcp/server/proToolGuard';
import type { ToolArguments, ToolHandlerContext, ToolResult } from '../../../core/mcp/server/toolTypes';
import type { DailyBriefingMode, DailyRollupPeriod } from '../../../shared/types/daily.types';
import { generateDailyBriefing } from '../dailyBriefingService';
import {
	buildBriefingNoteContent,
	buildSuggestedRollupTitle,
	resolveRollupTargetPath,
} from '../dailyNoteFormatters';
import { resolveDailyNotePreferences } from '../dailyPreferences';
import { generatePeriodicRollup } from '../dailyRollupService';

/**
 * Pro 전용 모닝 브리핑 / 이브닝 랩업 MCP 툴 핸들러.
 * `applyToNote: true`일 때는 PathGuard 및 기존 HITL 승인(safeModifyFile / safeCreateFile)을 거쳐 안전 반영합니다.
 */
export const runDailyBriefingHandler = async (
	args: ToolArguments,
	ctx: ToolHandlerContext,
	pathGuard: PathGuard,
): Promise<ToolResult> => {
	const blocked = assertProToolAccess('daily-note', 'run_daily_briefing');
	if (blocked) return blocked;

	const rawMode = getStringArg(args, 'mode').trim().toLowerCase();
	const mode: DailyBriefingMode = rawMode === 'evening' ? 'evening' : 'morning';
	if (rawMode && rawMode !== 'morning' && rawMode !== 'evening') {
		return {
			isError: true,
			content: [{ type: 'text', text: `Invalid mode "${rawMode}". Expected "morning" or "evening".` }],
		};
	}

	const date = getStringOptArg(args, 'date')?.trim() || getTodayIsoDate();
	const applyToNote = Boolean(args.applyToNote);

	let config: DailyNoteConfig;
	let exactPath: string;
	try {
		config = await resolveDailyNoteConfig(ctx.plugin.app);
		exactPath = resolveDailyNotePathFromConfig(config, date);
	} catch (err) {
		return {
			isError: true,
			content: [{ type: 'text', text: err instanceof Error ? err.message : String(err) }],
		};
	}

	const initialMatch = findDailyNoteFileForExactPath(ctx.plugin.app, exactPath, {
		matchMode: 'unique',
	});
	const initialTargetPath = initialMatch.file ? initialMatch.file.path : exactPath;

	if (applyToNote) {
		const pathBlocked = blockIfPathNotAllowed(initialTargetPath, ctx, pathGuard);
		if (pathBlocked) return pathBlocked;
	}

	let result;
	try {
		result = await generateDailyBriefing(ctx.plugin, mode, {
			targetDate: date,
			signal: ctx.signal,
			notifyOnTemplateFallback: false,
		});
	} catch (err) {
		return {
			isError: true,
			content: [{ type: 'text', text: err instanceof Error ? err.message : String(err) }],
		};
	}

	if (result.emptyContext) {
		return {
			content: [
				{
					type: 'text',
					text: `No vault context found to generate a ${mode} briefing for ${date}.`,
				},
			],
		};
	}

	if (!applyToNote) {
		return {
			content: [{ type: 'text', text: result.markdown }],
		};
	}

	if (ctx.signal?.aborted) {
		return {
			isError: true,
			content: [{ type: 'text', text: 'Operation aborted.' }],
		};
	}

	const prefs = resolveDailyNotePreferences(ctx.plugin.settings);
	const heading = mode === 'morning' ? prefs.briefingHeading : prefs.wrapupHeading;
	const resolvedMatch = findDailyNoteFileForExactPath(ctx.plugin.app, exactPath, {
		matchMode: 'unique',
	});
	const existing = resolvedMatch.file;
	const resolvedTargetPath = existing ? existing.path : exactPath;

	// LLM 생성 동안 파일 구성이 바뀐 경우 최종 반영 경로로 PathGuard를 재검증합니다.
	if (resolvedTargetPath !== initialTargetPath) {
		const recheckBlocked = blockIfPathNotAllowed(resolvedTargetPath, ctx, pathGuard);
		if (recheckBlocked) return recheckBlocked;
	}

	if (existing instanceof TFile) {
		const currentContent = await ctx.plugin.app.vault.read(existing);
		const built = buildBriefingNoteContent(currentContent, {
			mode,
			markdown: result.markdown,
			heading,
		});
		if (!built.ok) {
			return { isError: true, content: [{ type: 'text', text: built.message }] };
		}

		return safeModifyFile(
			resolvedTargetPath,
			existing,
			currentContent,
			built.proposedContent,
			`Applied ${mode} briefing to ${resolvedTargetPath}`,
			ctx,
			pathGuard,
		);
	}

	const baseName = resolvedTargetPath.split('/').pop()?.replace(/\.md$/i, '') ?? date;
	const templateContent = await readDailyNoteTemplateContent(ctx.plugin.app, config.template, {
		targetDate: date,
		title: baseName,
	});
	const initialBuilt = buildBriefingNoteContent(templateContent, {
		mode,
		markdown: result.markdown,
		heading,
	});
	if (!initialBuilt.ok) {
		return { isError: true, content: [{ type: 'text', text: initialBuilt.message }] };
	}
	return safeCreateFile(
		resolvedTargetPath,
		initialBuilt.proposedContent,
		`Created ${resolvedTargetPath} with ${mode} briefing`,
		ctx,
		pathGuard,
	);
};

/**
 * Pro 전용 주간·월간 AI 회고 생성 MCP 툴 핸들러.
 * `saveToVault: true`일 때는 충돌 회피 경로 계산 후 PathGuard 및 safeCreateFile(HITL 승인)을 거칩니다.
 */
export const runPeriodicRollupHandler = async (
	args: ToolArguments,
	ctx: ToolHandlerContext,
	pathGuard: PathGuard,
): Promise<ToolResult> => {
	const blocked = assertProToolAccess('daily-note', 'run_periodic_rollup');
	if (blocked) return blocked;

	const startDate = getStringArg(args, 'startDate').trim();
	const endDate = getStringArg(args, 'endDate').trim();
	if (!startDate || !endDate) {
		return {
			isError: true,
			content: [{ type: 'text', text: 'startDate and endDate parameters are required (YYYY-MM-DD).' }],
		};
	}

	const rawPeriod = getStringOptArg(args, 'period')?.trim().toLowerCase() ?? '';
	if (rawPeriod && rawPeriod !== 'weekly' && rawPeriod !== 'monthly' && rawPeriod !== 'custom') {
		return {
			isError: true,
			content: [
				{
					type: 'text',
					text: `Invalid period "${rawPeriod}". Expected "weekly", "monthly", or "custom".`,
				},
			],
		};
	}

	let rangeDays: number;
	try {
		rangeDays = calculateInclusiveDateRangeDays(startDate, endDate);
	} catch (err) {
		return {
			isError: true,
			content: [{ type: 'text', text: err instanceof Error ? err.message : String(err) }],
		};
	}

	// 명시된 period를 우선 사용하고, 생략 시 기간 일수로 weekly/monthly/custom을 자동 추론합니다.
	const period: DailyRollupPeriod =
		rawPeriod === 'weekly' || rawPeriod === 'monthly' || rawPeriod === 'custom'
			? rawPeriod
			: rangeDays <= 7
				? 'weekly'
				: rangeDays >= 28 && rangeDays <= 31
					? 'monthly'
					: 'custom';
	const fallbackPeriodicPeriod: 'weekly' | 'monthly' =
		period === 'monthly' || (period === 'custom' && rangeDays >= 28) ? 'monthly' : 'weekly';

	const saveToVault = Boolean(args.saveToVault);
	let initialTargetPath: string | null = null;
	if (saveToVault) {
		// 불필요한 LLM 토큰 소모를 막기 위해 생성 전에 예상 저장 경로의 PathGuard를 선검증합니다.
		initialTargetPath = await resolveRollupTargetPath(ctx.plugin.app, ctx.plugin, {
			period,
			title: buildSuggestedRollupTitle(period, startDate, endDate),
			avoidCollision: true,
			fallbackPeriodicPeriod,
		});
		const preflightBlocked = blockIfPathNotAllowed(initialTargetPath, ctx, pathGuard);
		if (preflightBlocked) return preflightBlocked;
	}

	let result;
	try {
		result = await generatePeriodicRollup(ctx.plugin, {
			startDate,
			endDate,
			period,
			signal: ctx.signal,
			notifyOnTemplateFallback: false,
		});
	} catch (err) {
		return {
			isError: true,
			content: [{ type: 'text', text: err instanceof Error ? err.message : String(err) }],
		};
	}

	if (result.notesCount === 0) {
		return {
			content: [{ type: 'text', text: `No daily notes found between ${startDate} and ${endDate}.` }],
		};
	}

	if (!saveToVault) {
		const payload = {
			period,
			startDate: result.startDate,
			endDate: result.endDate,
			notesCount: result.notesCount,
			suggestedTitle: result.suggestedTitle,
			usedMapReduce: result.usedMapReduce,
			markdown: result.markdown,
			memoryCandidates: result.memoryCandidates,
		};
		return {
			content: [{ type: 'text', text: JSON.stringify(payload, null, 2) }],
		};
	}

	if (ctx.signal?.aborted) {
		return {
			isError: true,
			content: [{ type: 'text', text: 'Operation aborted.' }],
		};
	}

	const targetPath = await resolveRollupTargetPath(ctx.plugin.app, ctx.plugin, {
		period,
		title: result.suggestedTitle,
		avoidCollision: true,
		fallbackPeriodicPeriod,
	});

	if (targetPath !== initialTargetPath) {
		const pathBlocked = blockIfPathNotAllowed(targetPath, ctx, pathGuard);
		if (pathBlocked) return pathBlocked;
	}

	return safeCreateFile(
		targetPath,
		result.markdown,
		`Saved periodic rollup note to ${targetPath}`,
		ctx,
		pathGuard,
	);
};
