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
	insertIntoDailyNote,
	parseStrictIsoDate,
} from '../../core/vault/dailyNoteService';
import { splitFrontmatterAndBody } from '../../core/vault/vaultLlmHelper';
import type { DailyBriefingMode, DailyBriefingResult } from '../../shared/types/daily.types';
import {
	collectBriefingContext,
	collectWrapupContext,
} from './dailyContextCollector';
import {
	callDailyLlmSafely,
	resolveDailyLlmCallOptions,
	resolveDailyNotePreferences,
} from './dailyPreferences';
import {
	loadDailyCustomTemplate,
	notifyDailyTemplateFallback,
} from './dailyTemplates';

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
		return { updated: content.replace(targetBlock, replacement), replaced: true };
	}
	const eol = content.includes('\r\n') ? '\r\n' : '\n';
	const targetInFileEol = targetBlock.replace(/\r?\n/g, eol);
	if (!content.includes(targetInFileEol)) {
		return { updated: content, replaced: false };
	}
	const replacementInFileEol = replacement.replace(/\r?\n/g, eol);
	return {
		updated: content.replace(targetInFileEol, replacementInFileEol),
		replaced: true,
	};
}

function formatAsCollapsibleCallout(
	calloutType: 'tip' | 'summary',
	title: string,
	rawBody: string,
): string {
	const cleaned = rawBody.trim();
	const lines = cleaned.split(/\r?\n/);
	const bodyLines = lines.map((line) => (line.length > 0 ? `> ${line}` : '>'));
	return [`> [!${calloutType}]- ${title}`, ...bodyLines].join('\n');
}

function getOutputLanguageInstruction(plugin: LuminaPlugin): string {
	const lang = plugin.settings?.chat?.responseLanguage;
	if (!lang || lang === 'auto') {
		return 'Respond in the exact same language as the user’s notes (default to Korean if notes are mostly Korean, otherwise English).';
	}
	return `Write the output in language code "${lang}".`;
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
	const langRule = getOutputLanguageInstruction(plugin);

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

		let customTemplate = '';
		if (isPro) {
			const tplRes = await loadDailyCustomTemplate(plugin.app, prefs.customBriefingTemplatePath, {
				stripFrontmatter: true,
			});
			if (tplRes.status === 'loaded') {
				customTemplate = tplRes.content;
			} else if (tplRes.status === 'fallback') {
				notifyDailyTemplateFallback('morning', tplRes.normalizedPath, shouldNotifyFallback);
			}
		}

		const tasksText = ctx.openTasks.length > 0
			? ctx.openTasks.map((t) => `- [ ] ${t.text} (from [[${t.sourceDate}]])`).join('\n')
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

		const structureGuide = customTemplate
			? `Follow this custom user template structure faithfully:\n${customTemplate}`
			: [
				'Structure the briefing concisely with bold labels or short lists (NO top-level # headings):',
				'1. Today’s context (2-3 crisp bullets connecting recent notes & goals).',
				'2. Carry-over tasks worth doing today (checkboxes "- [ ] ...", citing [[basename]] when referencing a daily note).',
				'3. Top 3 recommended priorities for today.',
			].join('\n');

		const prompt = [
			`You are Lumina’s Morning Briefing assistant. Today is ${targetDate}.`,
			langRule,
			'Do NOT wrap the output in a callout marker (> [!tip]); return only the inner Markdown body.',
			'Cite only real [[wikilink]] basenames present in the context below. Never invent facts or tasks.',
			...memoryRule,
			structureGuide,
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

		const llmOptions = resolveDailyLlmCallOptions(plugin, prefs);
		const { text, tokensUsed } = await callDailyLlmSafely(
			plugin,
			llmOptions,
			`daily-briefing:${targetDate}`,
			'Morning Briefing',
			prompt,
			BRIEFING_MIN_OUTPUT_TOKENS,
			opts?.signal,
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

	let customTemplate = '';
	if (isPro) {
		const tplRes = await loadDailyCustomTemplate(plugin.app, prefs.customWrapupTemplatePath, {
			stripFrontmatter: true,
		});
		if (tplRes.status === 'loaded') {
			customTemplate = tplRes.content;
		} else if (tplRes.status === 'fallback') {
			notifyDailyTemplateFallback('evening', tplRes.normalizedPath, shouldNotifyFallback);
		}
	}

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

	const prompt = [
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

	const llmOptions = resolveDailyLlmCallOptions(plugin, prefs);
	const { text, tokensUsed } = await callDailyLlmSafely(
		plugin,
		llmOptions,
		`daily-wrapup:${targetDate}`,
		'Evening Wrap-up',
		prompt,
		BRIEFING_MIN_OUTPUT_TOKENS,
		opts?.signal,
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
 * 생성된 브리핑/랩업 콜아웃을 대상 데일리노트에 안전하게 삽입합니다.
 * - 헤딩 지정 시: 해당 헤딩 아래(없으면 생성) 삽입
 * - 헤딩 미지정 + morning: YAML 프론트매터 바로 아래 상단 삽입
 * - 헤딩 미지정 + evening: 파일 끝 삽입
 */
export async function applyDailyBriefingToNote(
	app: App,
	params: {
		mode: DailyBriefingMode;
		targetDate?: string;
		markdown: string;
		heading?: string;
	},
): Promise<{ file: TFile; path: string; insertedBlock: string }> {
	const trimmedHeading = params.heading?.trim() ?? '';
	if (trimmedHeading) {
		const res = await insertIntoDailyNote(app, {
			targetDate: params.targetDate,
			content: params.markdown,
			heading: trimmedHeading,
			position: params.mode === 'morning' ? 'start' : 'end',
			createIfMissing: true,
		});
		return { file: res.file, path: res.path, insertedBlock: res.insertedBlock };
	}

	if (params.mode === 'morning') {
		const ensured = await ensureDailyNoteFile(app, params.targetDate);
		const file = ensured.file;
		const currentContent = await app.vault.read(file);
		const eol: '\n' | '\r\n' = currentContent.includes('\r\n') ? '\r\n' : '\n';
		const normalized = params.markdown.replace(/\r?\n/g, eol);
		const { frontmatterBlock, body } = splitFrontmatterAndBody(currentContent);

		let insertedBlock: string;
		let updated: string;
		if (frontmatterBlock) {
			const bodyTrimLeading = body.replace(/^(?:\r?\n)+/, '');
			insertedBlock = `${eol}${normalized}${eol}${eol}`;
			updated = bodyTrimLeading.length > 0
				? `${frontmatterBlock}${insertedBlock}${bodyTrimLeading}`
				: `${frontmatterBlock}${eol}${normalized}${eol}`;
			if (bodyTrimLeading.length === 0) {
				insertedBlock = `${eol}${normalized}${eol}`;
			}
		} else if (body.trim().length > 0) {
			insertedBlock = `${normalized}${eol}${eol}`;
			updated = `${insertedBlock}${body}`;
		} else {
			insertedBlock = `${normalized}${eol}`;
			updated = insertedBlock;
		}
		await app.vault.modify(file, updated);
		return { file, path: file.path, insertedBlock };
	}

	const res = await insertIntoDailyNote(app, {
		targetDate: params.targetDate,
		content: params.markdown,
		position: 'end',
		createIfMissing: true,
	});
	return { file: res.file, path: res.path, insertedBlock: res.insertedBlock };
}

/**
 * 직전에 데일리노트에 삽입된 브리핑/랩업 블록만 안전하게 제거합니다 (파일 자체는 절대 삭제하지 않음).
 */
export async function undoDailyBriefingInsert(
	app: App,
	filePath: string,
	insertedBlock: string,
): Promise<boolean> {
	const abs = app.vault.getAbstractFileByPath(filePath);
	if (!(abs instanceof TFile) || !insertedBlock) return false;
	const current = await app.vault.read(abs);
	const res = replaceBlockPreservingEol(current, insertedBlock, '');
	if (!res.replaced) return false;
	await app.vault.modify(abs, res.updated);
	return true;
}
