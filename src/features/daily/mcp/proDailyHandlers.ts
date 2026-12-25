/**
 * proDailyHandlers.ts
 *
 * Pro 전용 AI 데일리노트 MCP 툴 핸들러 (`run_daily_briefing`, `run_periodic_rollup`).
 * core/mcp에서 features/daily를 직접 참조하지 않도록 main.ts의 registerProToolHandlers()로 지연 등록됩니다.
 */

import { TFile } from 'obsidian';
import { getDailyNotePath, getTodayIsoDate, resolvePeriodicNoteConfig } from '../../../core/vault/dailyNoteService';
import { splitFrontmatterAndBody } from '../../../core/vault/vaultLlmHelper';
import { blockIfPathNotAllowed, getStringArg, getStringOptArg } from '../../../core/mcp/server/handlerHelpers';
import { applyHeadingEdit } from '../../../core/mcp/server/handlers/utils/headingUtils';
import { safeCreateFile, safeModifyFile } from '../../../core/mcp/server/handlers/utils/writeHandlerUtils';
import type { PathGuard } from '../../../core/mcp/server/pathGuard';
import { assertProToolAccess } from '../../../core/mcp/server/proToolGuard';
import type { ToolArguments, ToolHandlerContext, ToolResult } from '../../../core/mcp/server/toolTypes';
import type { DailyBriefingMode, DailyRollupPeriod } from '../../../shared/types/daily.types';
import { hasVaultPathCollision, sanitizeFilePath, sanitizeFilename } from '../../../shared/utils/fileUtils';
import { normalizePath } from 'obsidian';
import { generateDailyBriefing } from '../dailyBriefingService';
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

	let targetPath: string;
	try {
		targetPath = await getDailyNotePath(ctx.plugin.app, date);
	} catch (err) {
		return {
			isError: true,
			content: [{ type: 'text', text: err instanceof Error ? err.message : String(err) }],
		};
	}

	if (applyToNote) {
		const pathBlocked = blockIfPathNotAllowed(targetPath, ctx, pathGuard);
		if (pathBlocked) return pathBlocked;
	}

	const result = await generateDailyBriefing(ctx.plugin, mode, {
		targetDate: date,
		signal: ctx.signal,
	});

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

	const prefs = resolveDailyNotePreferences(ctx.plugin.settings);
	const heading = mode === 'morning' ? prefs.briefingHeading : prefs.wrapupHeading;
	const existing = ctx.plugin.app.vault.getAbstractFileByPath(targetPath);

	if (existing instanceof TFile) {
		const currentContent = await ctx.plugin.app.vault.read(existing);
		const eol: '\n' | '\r\n' = currentContent.includes('\r\n') ? '\r\n' : '\n';
		const normalized = result.markdown.replace(/\r?\n/g, eol);
		let proposedContent: string;

		if (heading) {
			const editRes = applyHeadingEdit(currentContent, {
				heading,
				insertContent: normalized,
				position: mode === 'morning' ? 'start' : 'end',
				createIfMissing: true,
			});
			if (!editRes.ok) {
				return { isError: true, content: [{ type: 'text', text: editRes.message }] };
			}
			proposedContent = editRes.proposedContent;
		} else if (mode === 'morning') {
			const { frontmatterBlock, body } = splitFrontmatterAndBody(currentContent);
			if (frontmatterBlock) {
				const trimmedBody = body.replace(/^(?:\r?\n)+/, '');
				proposedContent = trimmedBody
					? `${frontmatterBlock}${eol}${normalized}${eol}${eol}${trimmedBody}`
					: `${frontmatterBlock}${eol}${normalized}${eol}`;
			} else {
				proposedContent = body.trim()
					? `${normalized}${eol}${eol}${body}`
					: `${normalized}${eol}`;
			}
		} else {
			proposedContent = currentContent.trim()
				? `${currentContent}${eol}${eol}${normalized}${eol}`
				: `${normalized}${eol}`;
		}

		return safeModifyFile(
			targetPath,
			existing,
			currentContent,
			proposedContent,
			`Applied ${mode} briefing to ${targetPath}`,
			ctx,
			pathGuard,
		);
	}

	const initialContent = heading
		? `## ${heading}\n${result.markdown}`
		: result.markdown;
	return safeCreateFile(
		targetPath,
		initialContent,
		`Created ${targetPath} with ${mode} briefing`,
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

	const saveToVault = Boolean(args.saveToVault);
	const period: DailyRollupPeriod = 'custom';

	let result;
	try {
		result = await generatePeriodicRollup(ctx.plugin, {
			startDate,
			endDate,
			period,
			signal: ctx.signal,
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

	const prefs = resolveDailyNotePreferences(ctx.plugin.settings);
	let folder = prefs.rollupOutputFolder;
	if (!folder) {
		const periodicCfg = await resolvePeriodicNoteConfig(ctx.plugin.app, 'weekly');
		folder = periodicCfg.folder;
	}
	const safeFolder = folder ? sanitizeFilePath(folder, false) : '';
	const baseName = sanitizeFilename(result.suggestedTitle) || 'Periodic Review';
	let targetPath = safeFolder
		? normalizePath(`${safeFolder}/${baseName}.md`)
		: normalizePath(`${baseName}.md`);

	let suffix = 2;
	while (hasVaultPathCollision(ctx.plugin.app, targetPath) && suffix < 100) {
		targetPath = safeFolder
			? normalizePath(`${safeFolder}/${baseName}_${suffix}.md`)
			: normalizePath(`${baseName}_${suffix}.md`);
		suffix++;
	}

	const pathBlocked = blockIfPathNotAllowed(targetPath, ctx, pathGuard);
	if (pathBlocked) return pathBlocked;

	return safeCreateFile(
		targetPath,
		result.markdown,
		`Saved periodic rollup note to ${targetPath}`,
		ctx,
		pathGuard,
	);
};
