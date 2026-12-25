/**
 * dailyRollupService.ts
 *
 * 주간·월간 AI 회고 생성(대용량 2단계 Map-Reduce, [[wikilink]] 출처 인용,
 * AI Memory 동기화 후보 추출) 및 안전한 회고 노트 저장 서비스.
 */

import { TFile, normalizePath, type App } from 'obsidian';
import type LuminaPlugin from '../../main';
import {
	FREE_MAX_DAILY_RANGE_DAYS,
	PRO_MAX_DAILY_RANGE_DAYS,
	canUseProFeature,
} from '../../core/store/entitlementStore';
import {
	calculateInclusiveDateRangeDays,
	resolvePeriodicNoteConfig,
} from '../../core/vault/dailyNoteService';
import { callBatchLlm, extractJsonObject } from '../../core/vault/vaultLlmHelper';
import type {
	DailyRollupMemoryCandidate,
	DailyRollupPeriod,
	DailyRollupProgress,
	DailyRollupResult,
} from '../../shared/types/daily.types';
import {
	ensureFolderExists,
	hasVaultPathCollision,
	sanitizeFilePath,
	sanitizeFilename,
} from '../../shared/utils/fileUtils';
import { generateUUID } from '../../shared/utils/uuid';
import { collectRollupContext, type CollectedDailyNote } from './dailyContextCollector';
import {
	callDailyLlmSafely,
	resolveDailyLlmCallOptions,
	resolveDailyNotePreferences,
} from './dailyPreferences';
import {
	loadDailyCustomTemplate,
	notifyDailyTemplateFallback,
} from './dailyTemplates';

/** 단일 패스 허용 문자 수 상한 (초과 시 7일 청크 Map-Reduce 전환) */
export const ROLLUP_SINGLE_PASS_CHAR_LIMIT = 24_000;
const CHUNK_DAYS_SIZE = 7;
/** 추론(auto) 토큰까지 고려한 회고 Map 청크 요약 최소 출력 토큰 상한 */
const ROLLUP_MAP_MIN_OUTPUT_TOKENS = 8192;
/** 추론(auto) 토큰까지 고려한 회고 최종 합성 최소 출력 토큰 상한 */
const ROLLUP_FINAL_MIN_OUTPUT_TOKENS = 8192;
const MEMORY_CANDIDATE_MAX_OUTPUT_TOKENS = 4096;
const MAX_MEMORY_CANDIDATES = 3;

function getOutputLanguageInstruction(plugin: LuminaPlugin): string {
	const lang = plugin.settings?.chat?.responseLanguage;
	if (!lang || lang === 'auto') {
		return 'Write in the exact same language as the daily notes (Korean if mostly Korean, otherwise English).';
	}
	return `Write in language code "${lang}".`;
}

function buildSuggestedRollupTitle(
	period: DailyRollupPeriod,
	startDate: string,
	endDate: string,
): string {
	if (period === 'weekly') {
		return `Weekly Review (${startDate} ~ ${endDate})`;
	}
	if (period === 'monthly') {
		return `Monthly Review (${endDate.slice(0, 7)})`;
	}
	return `Periodic Review (${startDate} ~ ${endDate})`;
}

/**
 * 기본 회고 본문 첫 줄에 중복 H1(`# 제목`)이 포함된 경우 제거해 `##` 섹션부터 시작하도록 정리합니다.
 */
export function stripLeadingRollupH1(markdown: string): string {
	const normalized = markdown.replace(/\r\n/g, '\n').trim();
	const match = normalized.match(/^#[ \t]+[^\n]+(?:\n|$)/);
	if (!match) {
		return normalized;
	}
	const rest = normalized.slice(match[0].length).replace(/^\n+/, '');
	return rest || normalized;
}

function chunkDailyNotes(notes: readonly CollectedDailyNote[], size: number): CollectedDailyNote[][] {
	const chunks: CollectedDailyNote[][] = [];
	for (let i = 0; i < notes.length; i += size) {
		chunks.push(notes.slice(i, i + size));
	}
	return chunks;
}

/**
 * 회고 본문에서 활성 AI Memory에 저장할 만한 장기 목표·선호·결정 후보(최대 3개)를 추출합니다.
 * 파싱 실패나 오류 시 빈 배열을 반환해 회고 본문 생성을 방해하지 않습니다.
 */
async function extractMemoryCandidates(
	plugin: LuminaPlugin,
	prefs: ReturnType<typeof resolveDailyNotePreferences>,
	rollupMarkdown: string,
	signal?: AbortSignal,
): Promise<DailyRollupMemoryCandidate[]> {
	if (!plugin.settings?.memory?.enabled || !plugin.memoryManager) {
		return [];
	}

	const prompt = [
		'Extract up to 3 durable, recurring user goals, preferences, or long-term decisions from the periodic review below.',
		'Only include facts worth remembering across future AI sessions. Skip one-off errands or temporary tasks.',
		getOutputLanguageInstruction(plugin),
		'Output ONLY valid JSON matching this schema:',
		'{"candidates":[{"scope":"global"|"project","content":"concise single sentence","reason":"why it is durable"}]}',
		'',
		rollupMarkdown.slice(0, 6000),
	].join('\n');

	try {
		const llmOptions = resolveDailyLlmCallOptions(plugin, prefs);
		const { text } = await callBatchLlm(
			plugin,
			llmOptions,
			'daily-rollup:memory-candidates',
			'Rollup Memory Candidates',
			prompt,
			signal,
			MEMORY_CANDIDATE_MAX_OUTPUT_TOKENS,
			{ reasoning: { effort: 'off' } },
		);
		const parsed = extractJsonObject(text) as { candidates?: unknown };
		if (!Array.isArray(parsed?.candidates)) return [];

		const out: DailyRollupMemoryCandidate[] = [];
		for (const raw of parsed.candidates) {
			if (out.length >= MAX_MEMORY_CANDIDATES) break;
			if (!raw || typeof raw !== 'object') continue;
			const item = raw as Record<string, unknown>;
			const content = typeof item.content === 'string' ? item.content.trim() : '';
			const reason = typeof item.reason === 'string' ? item.reason.trim() : '';
			const scope: 'global' | 'project' = item.scope === 'project' ? 'project' : 'global';
			if (!content) continue;
			out.push({
				id: generateUUID(),
				scope,
				content,
				reason,
			});
		}
		return out;
	} catch {
		return [];
	}
}

/**
 * 지정 기간의 데일리노트를 분석해 출처 [[wikilink]]가 포함된 주간·월간 AI 회고를 생성합니다.
 */
export async function generatePeriodicRollup(
	plugin: LuminaPlugin,
	params: {
		startDate: string;
		endDate: string;
		period: DailyRollupPeriod;
		signal?: AbortSignal;
		/** 대용량 Map-Reduce 및 후속 단계 진행률 콜백 */
		onProgress?: (progress: DailyRollupProgress) => void;
		/** 커스텀 템플릿 미존재/오류 폴백 시 Notice 알림 표시 여부 (기본 true) */
		notifyOnTemplateFallback?: boolean;
	},
): Promise<DailyRollupResult> {
	const totalDays = calculateInclusiveDateRangeDays(params.startDate, params.endDate);
	const isPro = canUseProFeature('daily-note');
	const maxAllowedDays = isPro ? PRO_MAX_DAILY_RANGE_DAYS : FREE_MAX_DAILY_RANGE_DAYS;

	if (totalDays > maxAllowedDays) {
		throw new Error(
			isPro
				? `Date range exceeds maximum limit: ${totalDays} days (max ${PRO_MAX_DAILY_RANGE_DAYS} days).`
				: `Date range of ${totalDays} days requires Lumina Pro. Free tier supports up to ${FREE_MAX_DAILY_RANGE_DAYS} days.`,
		);
	}

	if (!isPro && params.period !== 'weekly') {
		throw new Error('Monthly and custom period rollups require Lumina Pro.');
	}

	const prefs = resolveDailyNotePreferences(plugin.settings);
	const ctx = await collectRollupContext(plugin, params.startDate, params.endDate, maxAllowedDays);
	const sourceBasenames = ctx.dailyNotes.map((n) => n.basename);
	const suggestedTitle = buildSuggestedRollupTitle(params.period, params.startDate, params.endDate);

	if (ctx.dailyNotes.length === 0) {
		return {
			period: params.period,
			startDate: params.startDate,
			endDate: params.endDate,
			notesCount: 0,
			sourceBasenames: [],
			markdown: '',
			suggestedTitle,
			usedMapReduce: false,
			tokensUsed: 0,
			memoryCandidates: [],
		};
	}

	let customTemplate = '';
	if (isPro) {
		const tplRes = await loadDailyCustomTemplate(plugin.app, prefs.customRollupTemplatePath, {
			stripFrontmatter: false,
		});
		if (tplRes.status === 'loaded') {
			customTemplate = tplRes.content;
		} else if (tplRes.status === 'fallback') {
			notifyDailyTemplateFallback(
				'rollup',
				tplRes.normalizedPath,
				params.notifyOnTemplateFallback !== false,
			);
		}
	}
	const langRule = getOutputLanguageInstruction(plugin);
	const statsSummary = ctx.dailyStats
		.map((s) => `- [[${s.basename}]]: completed ${s.completedCount}, open ${s.openCount}`)
		.join('\n');
	const recurringSummary = ctx.recurringOpenTasks.length > 0
		? ctx.recurringOpenTasks
			.map((r) => `- [ ] ${r.text} (repeated ${r.occurrences} days: ${r.dates.map((d) => `[[${d}]]`).join(', ')})`)
			.join('\n')
		: '(none)';

	const llmOptions = resolveDailyLlmCallOptions(plugin, prefs);
	let tokensUsed = 0;
	let usedMapReduce = false;
	let sourceDigest: string;

	if (ctx.totalChars > ROLLUP_SINGLE_PASS_CHAR_LIMIT) {
		usedMapReduce = true;
		const chunks = chunkDailyNotes(ctx.dailyNotes, CHUNK_DAYS_SIZE);
		const chunkSummaries: string[] = [];

		for (let i = 0; i < chunks.length; i++) {
			params.onProgress?.({ stage: 'chunk', current: i + 1, total: chunks.length });
			const chunk = chunks[i];
			const chunkStart = chunk[0].date;
			const chunkEnd = chunk[chunk.length - 1].date;
			const chunkBody = chunk
				.map((n) => `### [[${n.basename}]]\n${n.content.slice(0, 3500)}`)
				.join('\n\n');

			const mapPrompt = [
				`Summarize these daily notes (${chunkStart} ~ ${chunkEnd}) into concise factual bullets preserving key accomplishments, recurring blockers, decisions, and unfinished tasks.`,
				langRule,
				`Always cite real note basenames as [[wikilinks]]. Allowed basenames: ${chunk.map((n) => n.basename).join(', ')}.`,
				'',
				chunkBody,
			].join('\n');

			const mapped = await callDailyLlmSafely(
				plugin,
				llmOptions,
				`daily-rollup:chunk-${i + 1}`,
				`Rollup Chunk ${i + 1}`,
				mapPrompt,
				ROLLUP_MAP_MIN_OUTPUT_TOKENS,
				params.signal,
			);
			tokensUsed += mapped.tokensUsed;
			chunkSummaries.push(`### Chunk ${i + 1} (${chunkStart} ~ ${chunkEnd})\n${mapped.text}`);
		}

		sourceDigest = chunkSummaries.join('\n\n');
	} else {
		sourceDigest = ctx.dailyNotes
			.map((n) => `### [[${n.basename}]]\n${n.content}`)
			.join('\n\n');
	}

	const structureGuide = customTemplate
		? `Follow this custom user template structure faithfully:\n${customTemplate}`
		: [
			'Do NOT include a top-level "# ..." title heading (the note filename already serves as the title). Start directly with the first "##" section.',
			'Include these clearly structured ## sections:',
			'1. Key Accomplishments & Progress',
			'2. Recurring Concerns & Blockers',
			'3. Long-Pending / Carry-Over Tasks (Markdown checkboxes "- [ ] ...")',
			'4. Suggestions & Focus for Next Period',
			'Localize all section headings naturally to match the output language.',
		].join('\n');

	const reducePrompt = [
		`Create a structured periodic retrospective covering ${params.startDate} through ${params.endDate}.`,
		langRule,
		`CRITICAL CITATION RULE: Cite source daily notes using [[wikilink]] syntax ONLY from this exact list of existing basenames: ${sourceBasenames.join(', ')}. Never invent fake dates or links.`,
		structureGuide,
		'',
		'## Daily Task Stats',
		statsSummary,
		'',
		'## Recurring Open Tasks (2+ days)',
		recurringSummary,
		'',
		usedMapReduce ? '## Chunk Summaries' : '## Daily Note Entries',
		sourceDigest,
	].join('\n');

	params.onProgress?.({ stage: 'reduce', current: 1, total: 1 });
	const reduced = await callDailyLlmSafely(
		plugin,
		llmOptions,
		`daily-rollup:${params.startDate}_${params.endDate}`,
		'Periodic Rollup',
		reducePrompt,
		ROLLUP_FINAL_MIN_OUTPUT_TOKENS,
		params.signal,
	);
	tokensUsed += reduced.tokensUsed;

	const finalMarkdown = customTemplate
		? reduced.text.trim()
		: stripLeadingRollupH1(reduced.text);

	if (plugin.settings?.memory?.enabled && plugin.memoryManager) {
		params.onProgress?.({ stage: 'memory', current: 1, total: 1 });
	}
	const memoryCandidates = await extractMemoryCandidates(
		plugin,
		prefs,
		finalMarkdown,
		params.signal,
	);

	return {
		period: params.period,
		startDate: params.startDate,
		endDate: params.endDate,
		notesCount: ctx.dailyNotes.length,
		sourceBasenames,
		markdown: finalMarkdown,
		suggestedTitle,
		usedMapReduce,
		tokensUsed,
		memoryCandidates,
	};
}

/**
 * 생성된 회고 노트를 충돌 없이 볼트에 저장합니다 (기존 파일 덮어쓰기 절대 방지).
 */
export async function saveRollupNoteToVault(
	app: App,
	plugin: LuminaPlugin,
	params: {
		period: DailyRollupPeriod;
		title: string;
		markdown: string;
		folderOverride?: string;
	},
): Promise<{ file: TFile; path: string }> {
	const prefs = resolveDailyNotePreferences(plugin.settings);
	const hasExplicitOverride = params.folderOverride !== undefined;
	let folder = hasExplicitOverride
		? (params.folderOverride ?? '').trim()
		: prefs.rollupOutputFolder;

	if (!hasExplicitOverride && !folder && (params.period === 'weekly' || params.period === 'monthly')) {
		const periodicCfg = await resolvePeriodicNoteConfig(app, params.period);
		folder = periodicCfg.folder;
	}

	const safeFolder = folder ? sanitizeFilePath(folder, false) : '';
	const baseName = sanitizeFilename(params.title.trim()) || 'Periodic Review';
	let targetPath = safeFolder
		? normalizePath(`${safeFolder}/${baseName}.md`)
		: normalizePath(`${baseName}.md`);

	let suffix = 2;
	while (hasVaultPathCollision(app, targetPath) && suffix < 100) {
		targetPath = safeFolder
			? normalizePath(`${safeFolder}/${baseName}_${suffix}.md`)
			: normalizePath(`${baseName}_${suffix}.md`);
		suffix++;
	}

	await ensureFolderExists(app, targetPath);
	const file = await app.vault.create(targetPath, params.markdown);
	return { file, path: targetPath };
}

/**
 * 사용자가 체크해 승인한 AI Memory 후보만 기존 MemoryManager에 저장합니다.
 */
export async function saveSelectedMemoryCandidates(
	plugin: LuminaPlugin,
	candidates: readonly DailyRollupMemoryCandidate[],
): Promise<{ saved: number; deduplicated: number }> {
	if (!plugin.memoryManager || candidates.length === 0) {
		return { saved: 0, deduplicated: 0 };
	}

	let saved = 0;
	let deduplicated = 0;
	for (const candidate of candidates) {
		const res = await plugin.memoryManager.saveMemory(candidate.scope, candidate.content);
		if (res.deduplicated) {
			deduplicated++;
		} else {
			saved++;
		}
	}
	return { saved, deduplicated };
}
