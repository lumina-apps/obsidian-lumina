/**
 * dailyRollupService.ts
 *
 * 주간·월간 AI 회고 생성(대용량 2단계 Map-Reduce, [[wikilink]] 출처 인용,
 * AI Memory 동기화 후보 추출) 및 안전한 회고 노트 저장 서비스.
 */

import { TFile, normalizePath, type App } from 'obsidian';
import type LuminaPlugin from '../../main';
import { isLocalProvider } from '../../core/llm-providers';
import {
	FREE_MAX_DAILY_RANGE_DAYS,
	PRO_MAX_DAILY_RANGE_DAYS,
	canUseProFeature,
} from '../../core/store/entitlementStore';
import { calculateInclusiveDateRangeDays } from '../../core/vault/dailyNoteService';
import {
	callBatchLlm,
	extractJsonObject,
	resolveBatchProviderAndModel,
} from '../../core/vault/vaultLlmHelper';
import type {
	DailyRollupMemoryCandidate,
	DailyRollupPeriod,
	DailyRollupProgress,
	DailyRollupResult,
} from '../../shared/types/daily.types';
import { ensureFolderExists } from '../../shared/utils/fileUtils';
import { isAbortError } from '../../shared/utils/errorUtils';
import { generateUUID } from '../../shared/utils/uuid';
import {
	collectRollupContext,
	getRollupNoteBody,
	type CollectedDailyNote,
} from './dailyContextCollector';
import {
	callDailyLlmSafely,
	getDailyOutputLanguageInstruction,
	resolveDailyLlmCallOptions,
} from './dailyLlmClient';
import { buildSuggestedRollupTitle, resolveRollupTargetPath } from './dailyNoteFormatters';
import { resolveDailyNotePreferences } from './dailyPreferences';
import { resolveDailyCustomTemplateForRun } from './dailyTemplates';

/** 단일 패스 허용 문자 수 상한 (초과 시 7일 청크 Map-Reduce 전환) */
export const ROLLUP_SINGLE_PASS_CHAR_LIMIT = 24_000;
const CHUNK_DAYS_SIZE = 7;
/** 클라우드 프로바이더 Map 청크 제한 병렬도 (로컬 프로바이더는 1로 직렬 유지) */
const ROLLUP_CLOUD_MAP_CONCURRENCY = 3;
/** 추론(auto) 토큰까지 고려한 회고 Map 청크 요약 최소 출력 토큰 상한 */
const ROLLUP_MAP_MIN_OUTPUT_TOKENS = 8192;
/** 추론(auto) 토큰까지 고려한 회고 최종 합성 최소 출력 토큰 상한 */
const ROLLUP_FINAL_MIN_OUTPUT_TOKENS = 8192;
const MEMORY_CANDIDATE_MAX_OUTPUT_TOKENS = 4096;
const MAX_MEMORY_CANDIDATES = 3;

/**
 * 프로바이더 특성에 맞춰 Map 청크 동시 호출 수를 결정합니다.
 * 로컬 모델(Ollama/LM Studio 등)은 단일 GPU 큐 대기로 타임아웃 위험이 있어 직렬(1)로 유지합니다.
 */
function resolveMapChunkConcurrency(
	plugin: LuminaPlugin,
	llmOptions: { providerId: string; modelId: string },
): number {
	try {
		const resolved = resolveBatchProviderAndModel(plugin, llmOptions);
		return isLocalProvider(resolved.providerConfig.type, resolved.providerConfig.baseUrl)
			? 1
			: ROLLUP_CLOUD_MAP_CONCURRENCY;
	} catch {
		return 1;
	}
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

function throwIfAborted(signal?: AbortSignal): void {
	if (signal?.aborted) {
		const err = new Error('Operation aborted');
		err.name = 'AbortError';
		throw err;
	}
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
		getDailyOutputLanguageInstruction(plugin),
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
	} catch (err) {
		if (isAbortError(err, signal)) {
			throw err;
		}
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
		/** 최종 회고 합성 실시간 스트리밍 누적 본문 콜백 */
		onStreamChunk?: (accumulatedMarkdown: string) => void;
		/** 본문 생성 직후(memory 후보 추출 진입 전) 초안 즉시 커밋용 콜백 */
		onDraftReady?: (draft: Omit<DailyRollupResult, 'tokensUsed' | 'memoryCandidates'>) => void;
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

	const customTemplate = await resolveDailyCustomTemplateForRun(
		plugin.app,
		'rollup',
		prefs.customRollupTemplatePath,
		{
			isPro,
			stripFrontmatter: false,
			notifyOnFallback: params.notifyOnTemplateFallback !== false,
		},
	);
	const langRule = getDailyOutputLanguageInstruction(plugin);
	const statsSummary = ctx.dailyStats
		.map((s) => `- [[${s.basename}]]: completed ${s.completedCount}, open ${s.openCount}`)
		.join('\n');
	const recurringSummary = ctx.recurringOpenTasks.length > 0
		? ctx.recurringOpenTasks
			.map((r) => `- [ ] ${r.text} (repeated ${r.occurrences} days: ${(r.basenames.length > 0 ? r.basenames : r.dates).map((b) => `[[${b}]]`).join(', ')})`)
			.join('\n')
		: '(none)';

	const llmOptions = resolveDailyLlmCallOptions(plugin, prefs);
	let tokensUsed = 0;
	let usedMapReduce = false;
	let sourceDigest: string;

	if (ctx.totalChars > ROLLUP_SINGLE_PASS_CHAR_LIMIT) {
		usedMapReduce = true;
		const chunks = chunkDailyNotes(ctx.dailyNotes, CHUNK_DAYS_SIZE);
		const chunkSummaries: string[] = new Array<string>(chunks.length);
		const chunkTokens: number[] = new Array<number>(chunks.length).fill(0);
		const concurrency = Math.min(resolveMapChunkConcurrency(plugin, llmOptions), chunks.length);

		let nextIndex = 0;
		let startedCount = 0;
		const workerErrors: Error[] = [];

		const runWorker = async (): Promise<void> => {
			while (nextIndex < chunks.length && workerErrors.length === 0 && !params.signal?.aborted) {
				const idx = nextIndex++;
				params.onProgress?.({ stage: 'chunk', current: ++startedCount, total: chunks.length });
				const chunk = chunks[idx];
				const chunkStart = chunk[0].date;
				const chunkEnd = chunk[chunk.length - 1].date;
				const chunkBody = chunk
					.map((n) => `### [[${n.basename}]]\n${getRollupNoteBody(n).slice(0, 3500)}`)
					.join('\n\n');

				const mapPrompt = [
					`Summarize these daily notes (${chunkStart} ~ ${chunkEnd}) into concise factual bullets preserving key accomplishments, recurring blockers, decisions, and unfinished tasks.`,
					langRule,
					`Always cite real note basenames as [[wikilinks]]. Allowed basenames: ${chunk.map((n) => n.basename).join(', ')}.`,
					'',
					chunkBody,
				].join('\n');

				try {
					const mapped = await callDailyLlmSafely(
						plugin,
						llmOptions,
						`daily-rollup:chunk-${idx + 1}`,
						`Rollup Chunk ${idx + 1}`,
						mapPrompt,
						ROLLUP_MAP_MIN_OUTPUT_TOKENS,
						params.signal,
					);
					chunkTokens[idx] = mapped.tokensUsed;
					chunkSummaries[idx] = `### Chunk ${idx + 1} (${chunkStart} ~ ${chunkEnd})\n${mapped.text}`;
				} catch (err) {
					if (workerErrors.length === 0) {
						workerErrors.push(err instanceof Error ? err : new Error(String(err)));
					}
					break;
				}
			}
		};

		const workers = Array.from({ length: concurrency }, () => runWorker());
		await Promise.all(workers);

		const [firstError] = workerErrors;
		if (firstError) {
			throw firstError;
		}
		throwIfAborted(params.signal);

		tokensUsed += chunkTokens.reduce((sum, n) => sum + n, 0);
		sourceDigest = chunkSummaries.join('\n\n');
	} else {
		sourceDigest = ctx.dailyNotes
			.map((n) => `### [[${n.basename}]]\n${getRollupNoteBody(n)}`)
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

	throwIfAborted(params.signal);
	params.onProgress?.({ stage: 'reduce', current: 1, total: 1 });
	const reduced = await callDailyLlmSafely(
		plugin,
		llmOptions,
		`daily-rollup:${params.startDate}_${params.endDate}`,
		'Periodic Rollup',
		reducePrompt,
		ROLLUP_FINAL_MIN_OUTPUT_TOKENS,
		params.signal,
		params.onStreamChunk,
	);
	tokensUsed += reduced.tokensUsed;

	const finalMarkdown = customTemplate
		? reduced.text.trim()
		: stripLeadingRollupH1(reduced.text);

	throwIfAborted(params.signal);
	// 메모리 후보 추출 단계가 취소/실패해도 완성된 회고 초안을 유지할 수 있도록 즉시 전달
	params.onDraftReady?.({
		period: params.period,
		startDate: params.startDate,
		endDate: params.endDate,
		notesCount: ctx.dailyNotes.length,
		sourceBasenames,
		markdown: finalMarkdown,
		suggestedTitle,
		usedMapReduce,
	});
	if (plugin.settings?.memory?.enabled && plugin.memoryManager) {
		params.onProgress?.({ stage: 'memory', current: 1, total: 1 });
	}
	const memoryCandidates = await extractMemoryCandidates(
		plugin,
		prefs,
		finalMarkdown,
		params.signal,
	);
	throwIfAborted(params.signal);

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
 * 생성된 회고 노트를 볼트에 저장합니다.
 * `updateExistingPath`가 전달되고 충돌 회피 전 경로가 `updateExistingPath` 또는 저장 당시 기본 경로(`previousDesiredPath`)와 일치하며
 * 해당 파일이 존재하면 기존 노트를 업데이트하고, 그 외에는 충돌 회피(`_2.md`)로 새 노트를 생성해 덮어쓰기를 방지합니다.
 */
export async function saveRollupNoteToVault(
	app: App,
	plugin: LuminaPlugin,
	params: {
		period: DailyRollupPeriod;
		title: string;
		markdown: string;
		folderOverride?: string;
		/** 동일 경로의 기존 회고 노트가 존재할 때 업데이트할 대상 경로 */
		updateExistingPath?: string;
		/** 직전 저장 당시(충돌 회피 전) 기준 경로 — `_2.md`로 저장된 뒤 재저장 시 업데이트 판별용 */
		previousDesiredPath?: string;
	},
): Promise<{ file: TFile; path: string; updated?: boolean }> {
	if (params.updateExistingPath) {
		const desiredPath = await resolveRollupTargetPath(app, plugin, {
			period: params.period,
			title: params.title,
			folderOverride: params.folderOverride,
			avoidCollision: false,
		});
		const normalizedDesired = normalizePath(desiredPath).toLowerCase();
		const normalizedExisting = normalizePath(params.updateExistingPath).toLowerCase();
		const normalizedPrevDesired = params.previousDesiredPath
			? normalizePath(params.previousDesiredPath).toLowerCase()
			: null;
		const isSameTarget =
			normalizedExisting === normalizedDesired ||
			(normalizedPrevDesired !== null && normalizedPrevDesired === normalizedDesired);
		if (isSameTarget) {
			const existing = app.vault.getAbstractFileByPath(params.updateExistingPath);
			if (existing instanceof TFile) {
				await app.vault.modify(existing, params.markdown);
				return { file: existing, path: existing.path, updated: true };
			}
		}
	}

	const targetPath = await resolveRollupTargetPath(app, plugin, {
		period: params.period,
		title: params.title,
		folderOverride: params.folderOverride,
		avoidCollision: true,
	});

	await ensureFolderExists(app, targetPath);
	const file = await app.vault.create(targetPath, params.markdown);
	return { file, path: targetPath, updated: false };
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
