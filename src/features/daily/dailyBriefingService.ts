/**
 * dailyBriefingService.ts
 *
 * AI 모닝 브리핑 및 이브닝 랩업 생성, 데일리노트 안전 삽입(프론트매터 보존 / 헤딩 지정),
 * 및 직전 삽입 블록 1회 되돌리기(Undo)를 제공하는 서비스.
 */

import { TFile, type App } from 'obsidian';
import type LuminaPlugin from '../../main';
import { canUseProFeature } from '../../core/store/entitlementStore';
import {
	ensureDailyNoteFile,
	getTodayIsoDate,
	parseStrictIsoDate,
	waitForTemplaterIfNeeded,
} from '../../core/vault/dailyNoteService';
import type { DailyBriefingMode, DailyBriefingResult } from '../../shared/types/daily.types';
import {
	collectBriefingContext,
	collectWrapupContext,
	type EveningWrapupContext,
	type MorningBriefingContext,
} from './dailyContextCollector';
import {
	callDailyLlmSafely,
	getDailyOutputLanguageInstruction,
	resolveDailyLlmCallOptions,
} from './dailyLlmClient';
import {
	buildBriefingNoteContent,
	removeBriefingCalloutFallback,
	replaceBriefingCalloutInContent,
} from './dailyNoteFormatters';
import { resolveDailyNotePreferences } from './dailyPreferences';
import { resolveDailyCustomTemplateForRun } from './dailyTemplates';

/** 추론(auto) 토큰까지 고려한 브리핑·랩업 최소 출력 토큰 상한 */
const BRIEFING_MIN_OUTPUT_TOKENS = 8192;

/**
 * 노트의 기존 줄바꿈 형식(CRLF/LF)을 보존하면서 대상 마크다운 블록을 안전하게 치환합니다.
 */
function replaceBlockPreservingEol(
	content: string,
	targetBlock: string,
	replacement: string,
): { updated: string; replaced: boolean } {
	if (!targetBlock) {
		return { updated: content, replaced: false };
	}
	if (content.includes(targetBlock)) {
		// 두 번째 인자를 콜백으로 전달해 replacement 내부의 $$, $&, $`, $' 특수 치환 패턴 해석을 방지합니다.
		return { updated: content.replace(targetBlock, () => replacement), replaced: true };
	}
	const eol = content.includes('\r\n') ? '\r\n' : '\n';
	const targetInFileEol = targetBlock.replace(/\r?\n/g, eol);
	if (!content.includes(targetInFileEol)) {
		return { updated: content, replaced: false };
	}
	const replacementInFileEol = replacement.replace(/\r?\n/g, eol);
	return {
		updated: content.replace(targetInFileEol, () => replacementInFileEol),
		replaced: true,
	};
}

/**
 * 응답 전체가 단일 콜아웃 마커(`> [!type]`)와 인용 접두사(`>`)로 감싸진 경우에만
 * 이중 콜아웃 중첩을 막기 위해 외곽 1겹을 안전하게 벗깁니다.
 */
export function stripOuterCalloutWrapper(rawBody: string): string {
	const trimmed = rawBody.trim();
	const lines = trimmed.split(/\r?\n/);
	if (lines.length < 2) {
		return trimmed;
	}
	if (!/^>\s*\[![a-zA-Z0-9_-]+\][+-]?(?:[ \t].*)?$/.test(lines[0])) {
		return trimmed;
	}
	const rest = lines.slice(1);
	if (!rest.every((line) => line.startsWith('>'))) {
		return trimmed;
	}
	const unwrapped = rest.map((line) => line.replace(/^>[ \t]?/, '')).join('\n').trim();
	return unwrapped.length > 0 ? unwrapped : trimmed;
}

function formatAsCollapsibleCallout(
	calloutType: 'tip' | 'summary',
	title: string,
	rawBody: string,
): string {
	const cleaned = stripOuterCalloutWrapper(rawBody);
	const lines = cleaned.split(/\r?\n/);
	const bodyLines = lines.map((line) => (line.length > 0 ? `> ${line}` : '>'));
	return [`> [!${calloutType}]- ${title}`, ...bodyLines].join('\n');
}

/**
 * 모닝 브리핑 LLM 프롬프트를 조립하는 순수 함수.
 */
export function buildMorningBriefingPrompt(
	ctx: MorningBriefingContext,
	targetDate: string,
	langRule: string,
	customTemplate: string,
): string {
	const tasksText = ctx.openTasks.length > 0
		? ctx.openTasks.map((t) => `- [ ] ${t.text} (from [[${t.sourceBasename || t.sourceDate}]])`).join('\n')
		: '(none)';
	const dailyText = ctx.dailyNotes.length > 0
		? ctx.dailyNotes.map((n) => `### [[${n.basename}]]\n${n.excerpt}`).join('\n\n')
		: '(none)';
	const recentText = ctx.recentNotes.length > 0
		? ctx.recentNotes.map((n) => `### [[${n.basename}]]\n${n.excerpt}`).join('\n\n')
		: '(none)';
	// AI Memory가 있을 때만 선별 활용 가드와 메모리 섹션을 프롬프트에 포함
	const hasMemory = ctx.memoryLines.length > 0;
	const memoryRule = hasMemory
		? [
			'Use Long-Term Memory selectively as background context: connect ongoing goals, deadlines, or commitments that relate to today’s notes or tasks, and skip unrelated chat/formatting preferences.',
		]
		: [];
	const memorySection = hasMemory
		? [
			'',
			'## Long-Term Memory (Goals & Preferences)',
			ctx.memoryLines.map((m) => `- ${m}`).join('\n'),
		]
		: [];

	const hasTodayExcerpt = Boolean(ctx.todayNote && ctx.todayNote.excerpt.trim().length > 0);
	const hasTodayOpenTasks = Boolean(ctx.todayNote && ctx.todayNote.openTasks.length > 0);
	const todayNoteSection =
		ctx.todayNote && (hasTodayExcerpt || hasTodayOpenTasks)
			? [
					'',
					`## Today’s Daily Note (Already Written: [[${ctx.todayNote.basename}]])`,
					...(hasTodayExcerpt ? [ctx.todayNote.excerpt] : []),
					...(hasTodayOpenTasks
						? [
								'',
								'### Today’s Open Tasks',
								ctx.todayNote.openTasks.map((t) => `- [ ] ${t.text}`).join('\n'),
							]
						: []),
				]
			: [];

	const structureGuide = customTemplate
		? `Follow this custom user template structure faithfully:\n${customTemplate}`
		: [
			'Structure the briefing concisely with bold labels or short lists (NO top-level # headings):',
			'1. Today’s context (2-3 crisp bullets connecting recent notes & goals).',
			'2. Carry-over tasks worth doing today (checkboxes "- [ ] ...", citing [[basename]] when referencing a daily note).',
			'3. Top 3 recommended priorities for today.',
		].join('\n');

	return [
		`You are Lumina’s Morning Briefing assistant. Today is ${targetDate}.`,
		langRule,
		'Do NOT wrap the output in a callout marker (> [!tip]); return only the inner Markdown body.',
		'Cite only real [[wikilink]] basenames present in the context below. Never invent facts or tasks.',
		...memoryRule,
		structureGuide,
		...todayNoteSection,
		'',
		'## Open Tasks from Recent Daily Notes',
		tasksText,
		'',
		'## Recent Daily Note Excerpts',
		dailyText,
		...memorySection,
		'',
		'## Recently Modified Vault Notes',
		recentText,
	].join('\n');
}

/**
 * 이브닝 랩업 LLM 프롬프트를 조립하는 순수 함수.
 */
export function buildEveningWrapupPrompt(
	ctx: EveningWrapupContext,
	targetDate: string,
	langRule: string,
	customTemplate: string,
): string {
	const todayText = ctx.todayNote?.excerpt || '(empty)';
	const completedText = ctx.todayNote && ctx.todayNote.completedTasks.length > 0
		? ctx.todayNote.completedTasks.map((t) => `- [x] ${t.text}`).join('\n')
		: '(none)';
	const openText = ctx.todayNote && ctx.todayNote.openTasks.length > 0
		? ctx.todayNote.openTasks.map((t) => `- [ ] ${t.text}`).join('\n')
		: '(none)';
	const modifiedText = ctx.modifiedTodayNotes.length > 0
		? ctx.modifiedTodayNotes.map((n) => `### [[${n.basename}]]\n${n.excerpt}`).join('\n\n')
		: '(none)';

	const structureGuide = customTemplate
		? `Follow this custom user template structure faithfully:\n${customTemplate}`
		: [
			'Structure the wrap-up concisely (NO top-level # headings):',
			'1. Key highlights & accomplishments today (cite [[basename]] for notes worked on).',
			'2. Completed vs. open tasks summary.',
			'3. Carry-over suggestions for tomorrow (1-3 bullets).',
		].join('\n');

	return [
		`You are Lumina’s Evening Wrap-up assistant. Today is ${targetDate}.`,
		langRule,
		'Do NOT wrap the output in a callout marker (> [!summary]); return only the inner Markdown body.',
		'Cite only real [[wikilink]] basenames present in the context below. Never invent facts.',
		structureGuide,
		'',
		'## Today’s Daily Note',
		todayText,
		'',
		'## Completed Tasks Today',
		completedText,
		'',
		'## Remaining Open Tasks Today',
		openText,
		'',
		'## Vault Notes Created/Modified Today',
		modifiedText,
	].join('\n');
}

/**
 * 모닝 브리핑 또는 이브닝 랩업 마크다운 콜아웃을 생성합니다.
 */
export async function generateDailyBriefing(
	plugin: LuminaPlugin,
	mode: DailyBriefingMode,
	opts?: {
		targetDate?: string;
		signal?: AbortSignal;
		/** 실시간 스트리밍 누적 본문 콜백 */
		onStreamChunk?: (accumulatedMarkdown: string) => void;
		/** 커스텀 템플릿 미존재/오류 폴백 시 Notice 알림 표시 여부 (기본 true) */
		notifyOnTemplateFallback?: boolean;
	},
): Promise<DailyBriefingResult> {
	const prefs = resolveDailyNotePreferences(plugin.settings);
	const targetDate = opts?.targetDate?.trim()
		? parseStrictIsoDate(opts.targetDate)
		: getTodayIsoDate();
	const isPro = canUseProFeature('daily-note');
	const shouldNotifyFallback = opts?.notifyOnTemplateFallback !== false;
	const langRule = getDailyOutputLanguageInstruction(plugin);

	if (mode === 'morning') {
		const ctx = await collectBriefingContext(plugin, prefs, targetDate);
		if (!ctx.hasAnyData) {
			return {
				mode,
				targetDate,
				emptyContext: true,
				markdown: '',
				tokensUsed: 0,
				dailyNotesCount: 0,
				recentNotesCount: 0,
				openTasksCount: 0,
				usedMemory: false,
			};
		}

		const customTemplate = await resolveDailyCustomTemplateForRun(
			plugin.app,
			'morning',
			prefs.customBriefingTemplatePath,
			{
				isPro,
				stripFrontmatter: true,
				notifyOnFallback: shouldNotifyFallback,
			},
		);
		const prompt = buildMorningBriefingPrompt(ctx, targetDate, langRule, customTemplate);
		const llmOptions = resolveDailyLlmCallOptions(plugin, prefs);
		const { text, tokensUsed } = await callDailyLlmSafely(
			plugin,
			llmOptions,
			`daily-briefing:${targetDate}`,
			'Morning Briefing',
			prompt,
			BRIEFING_MIN_OUTPUT_TOKENS,
			opts?.signal,
			opts?.onStreamChunk,
		);

		const markdown = formatAsCollapsibleCallout('tip', `Morning Briefing (${targetDate})`, text);
		return {
			mode,
			targetDate,
			emptyContext: false,
			markdown,
			tokensUsed,
			dailyNotesCount: ctx.dailyNotes.length,
			recentNotesCount: ctx.recentNotes.length,
			openTasksCount: ctx.openTasks.length,
			usedMemory: ctx.memoryLines.length > 0,
		};
	}

	// evening wrap-up
	const ctx = await collectWrapupContext(plugin, prefs, targetDate);
	if (!ctx.hasAnyData) {
		return {
			mode,
			targetDate,
			emptyContext: true,
			markdown: '',
			tokensUsed: 0,
			dailyNotesCount: 0,
			recentNotesCount: 0,
			openTasksCount: 0,
			usedMemory: false,
		};
	}

	const customTemplate = await resolveDailyCustomTemplateForRun(
		plugin.app,
		'evening',
		prefs.customWrapupTemplatePath,
		{
			isPro,
			stripFrontmatter: true,
			notifyOnFallback: shouldNotifyFallback,
		},
	);
	const prompt = buildEveningWrapupPrompt(ctx, targetDate, langRule, customTemplate);
	const llmOptions = resolveDailyLlmCallOptions(plugin, prefs);
	const { text, tokensUsed } = await callDailyLlmSafely(
		plugin,
		llmOptions,
		`daily-wrapup:${targetDate}`,
		'Evening Wrap-up',
		prompt,
		BRIEFING_MIN_OUTPUT_TOKENS,
		opts?.signal,
		opts?.onStreamChunk,
	);

	const markdown = formatAsCollapsibleCallout('summary', `Evening Wrap-up (${targetDate})`, text);
	return {
		mode,
		targetDate,
		emptyContext: false,
		markdown,
		tokensUsed,
		dailyNotesCount: ctx.todayNote ? 1 : 0,
		recentNotesCount: ctx.modifiedTodayNotes.length,
		openTasksCount: ctx.todayNote?.openTasks.length ?? 0,
		usedMemory: false,
	};
}

/**
 * 생성된 브리핑/랩업 콜아웃을 대상 데일리노트에 안전하게 삽입하거나 기존 동일 날짜 블록을 교체합니다.
 * - 헤딩 지정 시: 해당 헤딩 아래(없으면 생성) 삽입
 * - 헤딩 미지정 + morning: YAML 프론트매터 바로 아래 상단 삽입
 * - 헤딩 미지정 + evening: 파일 끝 삽입
 * - 새 파일 생성 직후 Templater가 활성인 경우 짧게 안정화 대기 후 `vault.process`로 원자적 반영
 */
export async function applyDailyBriefingToNote(
	app: App,
	params: {
		mode: DailyBriefingMode;
		targetDate?: string;
		markdown: string;
		heading?: string;
		/** 동일 날짜 콜아웃 존재 시 처리 전략 ('append' 기본, 'replace' 교체) */
		conflictStrategy?: 'append' | 'replace';
	},
): Promise<{ file: TFile; path: string; insertedBlock: string; replacedBlock?: string }> {
	const ensured = await ensureDailyNoteFile(app, params.targetDate);
	const file = ensured.file;

	if (ensured.created) {
		await waitForTemplaterIfNeeded(app, file, ensured.templateContent);
	}

	let insertedBlock = '';
	let replacedBlock: string | undefined;
	const computeNext = (currentContent: string): string => {
		if (params.conflictStrategy === 'replace') {
			const replaced = replaceBriefingCalloutInContent(
				currentContent,
				params.mode,
				params.targetDate,
				params.markdown,
			);
			if (replaced.replaced) {
				insertedBlock = replaced.insertedBlock;
				replacedBlock = replaced.previousBlock;
				return replaced.proposedContent;
			}
		}
		const built = buildBriefingNoteContent(currentContent, {
			mode: params.mode,
			markdown: params.markdown,
			heading: params.heading,
		});
		if (!built.ok) {
			throw new Error(built.message);
		}
		insertedBlock = built.insertedBlock;
		return built.proposedContent;
	};

	if (typeof app.vault.process === 'function') {
		await app.vault.process(file, computeNext);
	} else {
		const currentContent = await app.vault.read(file);
		const nextContent = computeNext(currentContent);
		await app.vault.modify(file, nextContent);
	}

	return {
		file,
		path: file.path,
		insertedBlock,
		...(replacedBlock ? { replacedBlock } : {}),
	};
}

/**
 * 직전에 데일리노트에 삽입된 브리핑/랩업 블록만 안전하게 제거하거나,
 * 교체(replace) 모드였던 경우 이전 콜아웃 원문(`restoreBlock`)으로 복원합니다 (파일 자체는 절대 삭제하지 않음).
 * 1차 정확 일치 실패 시 `fallback`이 주어지면 동일 모드·날짜 콜아웃 헤더 기준으로 2차 복원/제거를 시도합니다.
 */
export async function undoDailyBriefingInsert(
	app: App,
	filePath: string,
	insertedBlock: string,
	fallback?: { mode: DailyBriefingMode; targetDate?: string; restoreBlock?: string },
): Promise<boolean> {
	const abs = app.vault.getAbstractFileByPath(filePath);
	if (!(abs instanceof TFile) || (!insertedBlock && !fallback)) return false;

	const restoreBlock = fallback?.restoreBlock;
	let didUndo = false;
	const computeNext = (current: string): string => {
		didUndo = false;
		if (restoreBlock) {
			if (insertedBlock) {
				const res = replaceBlockPreservingEol(current, insertedBlock, restoreBlock);
				if (res.replaced) {
					didUndo = true;
					return res.updated;
				}
			}
			if (fallback) {
				const fb = replaceBriefingCalloutInContent(
					current,
					fallback.mode,
					fallback.targetDate,
					restoreBlock,
				);
				if (fb.replaced) {
					didUndo = true;
					return fb.proposedContent;
				}
			}
			return current;
		}
		if (insertedBlock) {
			const res = replaceBlockPreservingEol(current, insertedBlock, '');
			if (res.replaced) {
				didUndo = true;
				return res.updated;
			}
		}
		if (fallback) {
			const fb = removeBriefingCalloutFallback(current, fallback.mode, fallback.targetDate);
			if (fb.removed) {
				didUndo = true;
				return fb.updated;
			}
		}
		return current;
	};

	if (typeof app.vault.process === 'function') {
		await app.vault.process(abs, computeNext);
		return didUndo;
	}

	const current = await app.vault.read(abs);
	const next = computeNext(current);
	if (!didUndo) return false;
	await app.vault.modify(abs, next);
	return true;
}
