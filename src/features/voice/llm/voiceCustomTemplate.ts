/**
 * voiceCustomTemplate.ts
 *
 * Pro 전용 볼트 커스텀 `.md` 음성 템플릿을 로드하고
 * 음성 문맥 변수(`{{title}}`, `{{date}}`, `{{time}}`, `{{duration}}`, `{{audio}}`,
 * `{{summary}}`, `{{transcript}}`, `{{timeline}}`, `{{user_notes}}`)를 치환하여
 * LLM 프롬프트 지시문·프론트매터·중복 억제 플래그를 생성합니다.
 */

import { TFile, normalizePath, type App } from 'obsidian';
import { t } from '../../../shared/locales/helpers';
import type { TranslationKeys } from '../../../shared/locales/locale.types';
import type { TranscriptSegment, VoiceTemplateId } from '../../../shared/types/voice.types';
import { isSensitiveConfigPath } from '../../../shared/utils/exclusions';
import { ensureFolderExists, hasVaultPathCollision, sanitizeFilePath } from '../../../shared/utils/fileUtils';
import {
	DEFAULT_VOICE_STARTER_PATH,
	extractRenderedTemplateFrontmatter,
	loadVaultMarkdownTemplate,
	renderTemplateVariables,
	stripMarkdownFrontmatter,
} from '../../../shared/utils/vaultTemplateUtils';
import { DEFERRED_AUDIO_EMBED_PLACEHOLDER, formatTimestamp } from './voicePrompts';

export { DEFERRED_AUDIO_EMBED_PLACEHOLDER };

/** Voice-to-Note 커스텀 템플릿에서 지원하는 치환 변수 맵 */
export interface VoiceCustomTemplateVars extends Record<string, string | undefined> {
	/** 대상 노트 제목 또는 기본 음성 노트 제목 */
	title: string;
	/** 녹음/변환 날짜 (`YYYY-MM-DD`) */
	date: string;
	/** 녹음/변환 시각 (`HH:mm`) */
	time: string;
	/** 전체 오디오 길이 (`MM:SS` 또는 `HH:MM:SS`, 세그먼트가 없으면 빈 문자열) */
	duration: string;
	/** 오디오 임베드 링크 (`![[경로]]`, 미보관 시 빈 문자열) */
	audio: string;
	/** AI 요약 본문 자리 표시자 */
	summary: string;
	/** 전체 STT 원문 */
	transcript: string;
	/** 타임스탬프 연동 목록 (`- **[MM:SS](#lumina-ts=sec)** ...`) */
	timeline: string;
	/** 녹음 중 사용자가 직접 작성한 메모 변경분 */
	user_notes: string;
}

export interface BuildVoiceTemplateVarsParams {
	title: string;
	rawTranscript: string;
	segments: readonly TranscriptSegment[];
	audioVaultPath: string | null;
	userMemoDiff?: string;
	now?: Date;
}

/**
 * 음성 파이프라인 컨텍스트로부터 커스텀 템플릿 치환 변수 맵을 생성합니다.
 */
export function buildVoiceCustomTemplateVars(
	params: BuildVoiceTemplateVarsParams,
): VoiceCustomTemplateVars {
	const now = params.now ?? new Date();
	const yyyy = now.getFullYear();
	const mm = String(now.getMonth() + 1).padStart(2, '0');
	const dd = String(now.getDate()).padStart(2, '0');
	const hh = String(now.getHours()).padStart(2, '0');
	const min = String(now.getMinutes()).padStart(2, '0');

	let maxEndSec = 0;
	const timelineLines: string[] = [];
	for (const seg of params.segments) {
		const text = seg.text.trim();
		const endSec = Math.max(seg.endSec, seg.startSec);
		if (endSec > maxEndSec) {
			maxEndSec = endSec;
		}
		if (!text) continue;
		const sec = Math.max(0, Math.floor(seg.startSec));
		timelineLines.push(`- **[${formatTimestamp(sec)}](#lumina-ts=${sec})** ${text}`);
	}

	const rawTranscript = params.rawTranscript.trim();
	return {
		title: params.title.trim() || `Voice Note ${yyyy}-${mm}-${dd}`,
		date: `${yyyy}-${mm}-${dd}`,
		time: `${hh}:${min}`,
		duration: params.segments.length > 0 ? formatTimestamp(maxEndSec) : '',
		audio: params.audioVaultPath ? `![[${params.audioVaultPath}]]` : '',
		summary: '',
		transcript: rawTranscript,
		timeline: timelineLines.length > 0 ? timelineLines.join('\n') : rawTranscript,
		user_notes: params.userMemoDiff?.trim() ?? '',
	};
}

/**
 * 치환된 사용자 템플릿 본문을 LLM 출력 구조 지시문으로 변환합니다.
 */
export function buildVoiceCustomTemplateInstruction(templateBody: string): string {
	return [
		'Output template: Custom Vault Markdown Template.',
		'Follow the user-provided Markdown template structure below strictly, preserving its heading hierarchy, callouts, checklists, and section order.',
		'Fill {{summary}} and any empty/placeholder sections using only facts from <transcript> and <user_notes> without inventing details.',
		'Preserve any pre-rendered audio embeds (![[...]]), metadata fields, or timestamp links already present in the template.',
		`If the template contains the exact token "${DEFERRED_AUDIO_EMBED_PLACEHOLDER}", keep that token verbatim in its exact position so the saved audio embed can be injected there.`,
		'--- USER TEMPLATE START ---',
		templateBody.trim(),
		'--- USER TEMPLATE END ---',
	].join('\n');
}

export type ResolveVoiceCustomTemplateResult =
	| { found: false }
	| {
			found: true;
			promptInstruction: string;
			frontmatter: Record<string, unknown> | null;
			suppressAudioEmbed: boolean;
			suppressRawTranscript: boolean;
	  };

export interface ResolveVoiceCustomTemplateParams {
	app: App;
	templatePath: string;
	title: string;
	rawTranscript: string;
	segments: readonly TranscriptSegment[];
	audioVaultPath: string | null;
	userMemoDiff?: string;
	includeFrontmatter: boolean;
	/** 저장 시점까지 오디오 파일 저장을 미루는 경우 본문 `{{audio}}`를 플레이스홀더로 유지할지 여부 */
	deferAudioEmbed?: boolean;
	now?: Date;
}

/**
 * 볼트 커스텀 `.md` 템플릿을 로드·치환하고 프롬프트 지시문 및 중복 억제 플래그를 반환합니다.
 * 미설정 또는 파일 미존재 시 `{ found: false }`를 반환해 상위 호출자가 `'clean'`으로 폴백하도록 합니다.
 */
export async function resolveVoiceCustomTemplate(
	params: ResolveVoiceCustomTemplateParams,
): Promise<ResolveVoiceCustomTemplateResult> {
	const trimmedPath = params.templatePath.trim();
	if (!trimmedPath) {
		return { found: false };
	}

	const rawContent = await loadVaultMarkdownTemplate(params.app, trimmedPath);
	if (rawContent === null) {
		return { found: false };
	}

	const rawBody = stripMarkdownFrontmatter(rawContent);
	const suppressAudioEmbed = /\{\{\s*audio\s*\}\}/i.test(rawBody);
	const suppressRawTranscript = /\{\{\s*(transcript|timeline)\s*\}\}/i.test(rawBody);

	const vars = buildVoiceCustomTemplateVars({
		title: params.title,
		rawTranscript: params.rawTranscript,
		segments: params.segments,
		audioVaultPath: params.audioVaultPath,
		userMemoDiff: params.userMemoDiff,
		now: params.now,
	});

	// 새 노트 생성 시에만 템플릿 YAML 프론트매터를 추출·치환하고, 기존 노트 삽입 시에는 프론트매터를 제거한다.
	const frontmatter = params.includeFrontmatter
		? extractRenderedTemplateFrontmatter(rawContent, vars)
		: null;

	// {{summary}}는 LLM이 실제 요약으로 채울 수 있도록 치환 대상에서 제외해 유지한다.
	// 지연 저장 모드에서는 프론트매터 오염을 막기 위해 본문 {{audio}}에만 플레이스홀더 토큰을 주입한다.
	const shouldDeferAudioPlaceholder =
		Boolean(params.deferAudioEmbed) && !params.audioVaultPath && suppressAudioEmbed;
	const bodyVars: Record<string, string | undefined> = {
		...vars,
		...(shouldDeferAudioPlaceholder ? { audio: DEFERRED_AUDIO_EMBED_PLACEHOLDER } : {}),
		summary: undefined,
	};
	const renderedBody = renderTemplateVariables(rawBody || rawContent, bodyVars);
	const promptInstruction = buildVoiceCustomTemplateInstruction(renderedBody);

	return {
		found: true,
		promptInstruction,
		frontmatter,
		suppressAudioEmbed,
		suppressRawTranscript,
	};
}

/** Voice 커스텀 템플릿 지원 변수 메타데이터 항목 */
export interface VoiceCustomTemplateVariableSpec {
	key: keyof VoiceCustomTemplateVars;
	token: string;
	descKey: TranslationKeys;
}

/** Voice 커스텀 템플릿에서 지원하는 9개 변수 치트시트 목록 */
export const VOICE_CUSTOM_TEMPLATE_VARIABLE_SPECS: readonly VoiceCustomTemplateVariableSpec[] = [
	{ key: 'title', token: '{{title}}', descKey: 'voiceNote.customTemplate.vars.title' },
	{ key: 'date', token: '{{date}}', descKey: 'voiceNote.customTemplate.vars.date' },
	{ key: 'time', token: '{{time}}', descKey: 'voiceNote.customTemplate.vars.time' },
	{ key: 'duration', token: '{{duration}}', descKey: 'voiceNote.customTemplate.vars.duration' },
	{ key: 'audio', token: '{{audio}}', descKey: 'voiceNote.customTemplate.vars.audio' },
	{ key: 'summary', token: '{{summary}}', descKey: 'voiceNote.customTemplate.vars.summary' },
	{ key: 'transcript', token: '{{transcript}}', descKey: 'voiceNote.customTemplate.vars.transcript' },
	{ key: 'timeline', token: '{{timeline}}', descKey: 'voiceNote.customTemplate.vars.timeline' },
	{ key: 'user_notes', token: '{{user_notes}}', descKey: 'voiceNote.customTemplate.vars.user_notes' },
];

/** 볼트 Voice 커스텀 템플릿 경로 검증 오류 사유 */
export type VoiceCustomTemplatePathError = 'empty-path' | 'invalid-path' | 'not-found';

/** 볼트 Voice 커스텀 템플릿 경로 검증 결과 */
export type VoiceCustomTemplateValidationResult =
	| { ok: true; normalizedPath: string }
	| { ok: false; reason: VoiceCustomTemplatePathError; normalizedPath: string };

/**
 * 볼트 내 Voice 커스텀 마크다운(`.md`) 템플릿 경로를 동기 검증합니다.
 */
export function validateVoiceCustomTemplatePath(
	app: App,
	templatePath: string,
): VoiceCustomTemplateValidationResult {
	const trimmed = templatePath.trim();
	if (!trimmed) {
		return { ok: false, reason: 'empty-path', normalizedPath: '' };
	}

	const normalizedPath = normalizePath(trimmed);
	const hasTraversal = /(?:^|\/)\.\.(?:\/|$)/.test(trimmed.replace(/\\/g, '/'));
	if (
		hasTraversal ||
		!normalizedPath.toLowerCase().endsWith('.md') ||
		isSensitiveConfigPath(normalizedPath, app?.vault?.configDir)
	) {
		return { ok: false, reason: 'invalid-path', normalizedPath };
	}

	const file = app?.vault?.getAbstractFileByPath?.(normalizedPath);
	if (!(file instanceof TFile) || file.extension.toLowerCase() !== 'md') {
		return { ok: false, reason: 'not-found', normalizedPath };
	}

	return { ok: true, normalizedPath };
}

/**
 * 경로 검증 오류 사유를 사용자 표시용 로케일 문구로 변환합니다.
 */
export function formatVoiceCustomTemplateError(
	reason: VoiceCustomTemplatePathError,
	normalizedPath?: string,
): string {
	if (reason === 'empty-path') {
		return t('voiceNote.customTemplate.errorMissing');
	}
	if (reason === 'invalid-path') {
		return t('voiceNote.customTemplate.errorInvalid', { path: normalizedPath ?? '' });
	}
	return t('voiceNote.customTemplate.errorNotFound', { path: normalizedPath ?? '' });
}

/**
 * Voice-to-Note 커스텀 템플릿을 처음 시작하는 사용자를 위한 실전 스타터 `.md` 문자열을 생성합니다.
 */
export function buildStarterVoiceTemplateMarkdown(): string {
	return [
		'---',
		'title: "{{title}}"',
		'created: "{{date}}"',
		'recorded_at: "{{time}}"',
		'duration: "{{duration}}"',
		'tags:',
		'  - voice-note',
		'---',
		'',
		'{{audio}}',
		'',
		`## ${t('voiceNote.output.summaryTitle')}`,
		'{{summary}}',
		'',
		`## ${t('voiceNote.studio.previewMeetingActions')}`,
		'- [ ] ',
		'',
		`> [!note]- ${t('voiceNote.output.rawTranscriptTitle')}`,
		'> {{timeline}}',
	].join('\n');
}

/**
 * 볼트에 Voice 스타터 커스텀 템플릿 `.md` 파일을 생성합니다 (경로 충돌 시 `_2.md` 등으로 안전 생성).
 */
export async function createStarterVoiceTemplateFile(
	app: App,
	preferredPath = DEFAULT_VOICE_STARTER_PATH,
): Promise<TFile> {
	const rawSafe = sanitizeFilePath(preferredPath, true, app) || DEFAULT_VOICE_STARTER_PATH;
	const safePath = rawSafe.toLowerCase().endsWith('.md') ? rawSafe : `${rawSafe}.md`;
	const dotIdx = safePath.lastIndexOf('.');
	const stem = dotIdx > 0 ? safePath.slice(0, dotIdx) : safePath;

	let candidate = normalizePath(safePath);
	let counter = 2;
	while (hasVaultPathCollision(app, candidate) && counter <= 100) {
		candidate = normalizePath(`${stem}_${counter}.md`);
		counter++;
	}

	await ensureFolderExists(app, candidate);
	return await app.vault.create(candidate, `${buildStarterVoiceTemplateMarkdown()}\n`);
}

/** Voice Studio 템플릿 구조 미리보기 모델 */
export interface VoiceTemplatePreviewModel {
	/** 대상 템플릿 ID */
	templateId: VoiceTemplateId;
	/** Pro 전용 템플릿 여부 */
	isPro: boolean;
	/** 렌더링 미리보기용 마크다운 본문 */
	markdownBody: string;
	/** 커스텀 템플릿 원문 (프론트매터 포함) */
	rawTemplateText?: string;
	/** 볼트 내 실제 커스텀 템플릿 파일을 로드했는지 여부 */
	isCustomVaultFile: boolean;
	/** 로드된/지정된 커스텀 템플릿 경로 */
	customFilePath?: string;
	/** 커스텀 템플릿 경로 검증 오류 문구 */
	customFileError?: string;
	/** 커스텀 템플릿 프론트매터 요약 칩 목록 */
	frontmatterChips: string[];
	/** 템플릿 내 `{{audio}}` 포함으로 상단 자동 오디오 임베드 억제 여부 */
	suppressAudioEmbed: boolean;
	/** 템플릿 내 `{{transcript}}`/`{{timeline}}` 포함으로 하단 자동 원본 콜아웃 억제 여부 */
	suppressRawTranscript: boolean;
}

function buildSampleVoiceTemplateVars(): {
	frontmatterVars: VoiceCustomTemplateVars;
	bodyVars: VoiceCustomTemplateVars;
} {
	const base: VoiceCustomTemplateVars = {
		title: t('voiceNote.studioTitle'),
		date: new Date().toISOString().slice(0, 10),
		time: '09:30',
		duration: '02:15',
		audio: '![[recording_sample.m4a]]',
		summary: `- ${t('voiceNote.studio.previewCleanSummary')}`,
		transcript: t('voiceNote.studio.previewVerbatimBody'),
		timeline: `- **[00:00](#lumina-ts=0)** ${t('voiceNote.studio.previewCleanBody')}`,
		user_notes: `- ${t('voiceNote.studio.previewJournalNote')}`,
	};
	return {
		frontmatterVars: base,
		bodyVars: {
			...base,
			// 미리보기에서 실제 볼트에 없는 ![[...]] 임베드를 렌더링하면 Obsidian이
			// "...을(를) 찾지 못했습니다" 오류 박스를 표시하므로 인라인 코드 자리표시자로 치환한다.
			audio: `\`🎙️ ${t('voiceNote.customTemplate.vars.audio')}\``,
		},
	};
}

function summarizeFrontmatterChips(
	frontmatter: Record<string, unknown> | null,
): string[] {
	if (!frontmatter) return [];
	const chips: string[] = [];
	const seen = new Set<string>();
	for (const [key, val] of Object.entries(frontmatter)) {
		if (val === undefined || val === null) continue;
		if (key === 'tags') {
			const list = Array.isArray(val) ? val : String(val).split(/[\s,]+/);
			for (const rawTag of list) {
				const cleaned = String(rawTag).trim().replace(/^#/, '');
				if (!cleaned) continue;
				const chip = `tags: #${cleaned}`;
				if (!seen.has(chip)) {
					seen.add(chip);
					chips.push(chip);
				}
			}
			continue;
		}
		const summary = Array.isArray(val)
			? `${key}: [${val.length}]`
			: typeof val === 'object'
				? `${key}: {...}`
				: `${key}: ${String(val)}`;
		if (!seen.has(summary)) {
			seen.add(summary);
			chips.push(summary);
		}
	}
	return chips;
}

/**
 * 커스텀 음성 템플릿 원문 문자열을 미리보기용 마크다운·프론트매터 칩·중복 억제 플래그로 변환합니다.
 */
export function buildRenderedCustomTemplatePreview(rawContent: string): {
	markdownBody: string;
	frontmatterChips: string[];
	suppressAudioEmbed: boolean;
	suppressRawTranscript: boolean;
} {
	const rawBody = stripMarkdownFrontmatter(rawContent);
	const suppressAudioEmbed = /\{\{\s*audio\s*\}\}/i.test(rawBody);
	const suppressRawTranscript = /\{\{\s*(transcript|timeline)\s*\}\}/i.test(rawBody);
	const { frontmatterVars, bodyVars } = buildSampleVoiceTemplateVars();
	const frontmatter = extractRenderedTemplateFrontmatter(rawContent, frontmatterVars);
	const renderedBody = renderTemplateVariables(rawBody || rawContent, bodyVars);

	return {
		markdownBody: renderedBody || rawBody || rawContent,
		frontmatterChips: summarizeFrontmatterChips(frontmatter),
		suppressAudioEmbed,
		suppressRawTranscript,
	};
}

/**
 * 내장 음성 템플릿(또는 커스텀 스타터 예시)의 미리보기 모델을 동기 생성합니다.
 */
export function buildBuiltinVoiceTemplatePreview(
	templateId: VoiceTemplateId,
): VoiceTemplatePreviewModel {
	const isPro = templateId === 'meeting' || templateId === 'custom';

	switch (templateId) {
		case 'meeting':
			return {
				templateId,
				isPro,
				markdownBody: [
					`> [!summary] ${t('voiceNote.output.summaryTitle')}`,
					`> - ${t('voiceNote.studio.previewMeetingSummary')}`,
					'',
					`## ${t('voiceNote.studio.previewMeetingAgenda')}`,
					`- ${t('voiceNote.studio.previewMeetingPoint')}`,
					'',
					`## ${t('voiceNote.studio.previewMeetingDecisions')}`,
					`- ${t('voiceNote.studio.previewMeetingDecisionItem')}`,
					'',
					`## ${t('voiceNote.studio.previewMeetingActions')}`,
					`- [ ] ${t('voiceNote.studio.previewMeetingActionItem')}`,
				].join('\n'),
				isCustomVaultFile: false,
				frontmatterChips: [],
				suppressAudioEmbed: false,
				suppressRawTranscript: false,
			};
		case 'daily-journal':
			return {
				templateId,
				isPro,
				markdownBody: [
					'### 09:30',
					`- [ ] ${t('voiceNote.studio.previewJournalTask')}`,
					`- ${t('voiceNote.studio.previewJournalNote')}`,
					`- ${t('voiceNote.studio.previewJournalReflection')}`,
				].join('\n'),
				isCustomVaultFile: false,
				frontmatterChips: [],
				suppressAudioEmbed: false,
				suppressRawTranscript: false,
			};
		case 'verbatim':
			return {
				templateId,
				isPro,
				markdownBody: t('voiceNote.studio.previewVerbatimBody'),
				isCustomVaultFile: false,
				frontmatterChips: [],
				suppressAudioEmbed: false,
				suppressRawTranscript: false,
			};
		case 'custom': {
			const starter = buildStarterVoiceTemplateMarkdown();
			const rendered = buildRenderedCustomTemplatePreview(starter);
			return {
				templateId,
				isPro,
				markdownBody: rendered.markdownBody,
				rawTemplateText: starter,
				isCustomVaultFile: false,
				frontmatterChips: rendered.frontmatterChips,
				suppressAudioEmbed: rendered.suppressAudioEmbed,
				suppressRawTranscript: rendered.suppressRawTranscript,
			};
		}
		case 'clean':
		default:
			return {
				templateId: 'clean',
				isPro: false,
				markdownBody: [
					`> [!summary] ${t('voiceNote.output.summaryTitle')}`,
					`> - ${t('voiceNote.studio.previewCleanSummary')}`,
					'',
					`## ${t('voiceNote.studio.previewCleanHeading')}`,
					`- ${t('voiceNote.studio.previewCleanBody')}`,
				].join('\n'),
				isCustomVaultFile: false,
				frontmatterChips: [],
				suppressAudioEmbed: false,
				suppressRawTranscript: false,
			};
	}
}

/**
 * 권한 및 커스텀 템플릿 경로를 반영해 Voice Studio 미리보기 모델을 비동기 생성합니다.
 * 무료 사용자가 `custom`을 미리볼 때는 볼트 파일을 읽지 않고 스타터 예시만 반환합니다.
 */
export async function resolveVoiceTemplatePreviewModel(
	app: App,
	params: {
		templateId: VoiceTemplateId;
		isPro: boolean;
		customTemplatePath?: string;
	},
): Promise<VoiceTemplatePreviewModel> {
	const fallback = buildBuiltinVoiceTemplatePreview(params.templateId);
	if (params.templateId !== 'custom' || !params.isPro) {
		return fallback;
	}

	const validation = validateVoiceCustomTemplatePath(app, params.customTemplatePath ?? '');
	if (!validation.ok) {
		return {
			...fallback,
			customFilePath: validation.normalizedPath || undefined,
			customFileError: formatVoiceCustomTemplateError(validation.reason, validation.normalizedPath),
		};
	}

	const rawContent = await loadVaultMarkdownTemplate(app, validation.normalizedPath);
	if (rawContent === null) {
		return {
			...fallback,
			customFilePath: validation.normalizedPath,
			customFileError: formatVoiceCustomTemplateError('not-found', validation.normalizedPath),
		};
	}

	const rendered = buildRenderedCustomTemplatePreview(rawContent);
	return {
		templateId: 'custom',
		isPro: true,
		markdownBody: rendered.markdownBody,
		rawTemplateText: rawContent,
		isCustomVaultFile: true,
		customFilePath: validation.normalizedPath,
		frontmatterChips: rendered.frontmatterChips,
		suppressAudioEmbed: rendered.suppressAudioEmbed,
		suppressRawTranscript: rendered.suppressRawTranscript,
	};
}
