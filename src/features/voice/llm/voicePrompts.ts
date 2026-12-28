/**
 * voicePrompts.ts
 *
 * 3종 출력 템플릿(깔끔 정리 / 회의록 / 그대로 받아쓰기) 시스템 프롬프트 빌더,
 * Granola형 사용자 메모 diff 추출, 최종 마크다운 조립 유틸리티를 제공합니다.
 */

import { t } from '../../../shared/locales/helpers';
import type { ChatMessage } from '../../../shared/types/llm.types';
import type { TranscriptSegment, VoiceTemplateId } from '../../../shared/types/voice.types';
import { stripAllReasoningBlocks } from '../../../shared/utils/llmTextSanitizer';
import { prependFrontmatterToMarkdown } from '../../../shared/utils/vaultTemplateUtils';

/** 스튜디오 지연 저장(`deferAudioSave`) 시 커스텀 템플릿 `{{audio}}` 위치를 보존하기 위한 내부 플레이스홀더 토큰 */
export const DEFERRED_AUDIO_EMBED_PLACEHOLDER = '<!-- LUMINA_AUDIO_EMBED -->';

/**
 * 초 단위 시간을 MM:SS 또는 HH:MM:SS 문자열로 포맷합니다.
 */
export function formatTimestamp(seconds: number): string {
	const safe = Math.max(0, Math.floor(seconds));
	const hrs = Math.floor(safe / 3600);
	const mins = Math.floor((safe % 3600) / 60);
	const secs = safe % 60;
	const mm = String(mins).padStart(2, '0');
	const ss = String(secs).padStart(2, '0');
	if (hrs > 0) {
		return `${String(hrs).padStart(2, '0')}:${mm}:${ss}`;
	}
	return `${mm}:${ss}`;
}

/**
 * 녹음 시작 시점과 종료 시점의 노트 내용을 비교하여
 * 사용자가 녹음 도중 직접 타이핑한 메모/키워드 변경분을 추출합니다 (Granola형 병합용).
 */
export function extractUserMemoDiff(beforeText: string, afterText: string): string {
	if (!afterText || afterText === beforeText) return '';
	const beforeLines = new Set(
		beforeText
			.split(/\r?\n/)
			.map((l) => l.trim())
			.filter(Boolean),
	);

	const addedLines: string[] = [];
	for (const line of afterText.split(/\r?\n/)) {
		const trimmed = line.trim();
		if (!trimmed) continue;
		if (!beforeLines.has(trimmed)) {
			addedLines.push(line);
		}
	}

	return addedLines.join('\n').trim();
}

function getTemplateInstruction(
	templateId: VoiceTemplateId,
	summaryTitle: string,
	customTemplateInstruction?: string,
): string {
	switch (templateId) {
		case 'meeting':
			return [
				'Output template: Meeting / Lecture Notes.',
				`1. Start with a concise callout: > [!summary] ${summaryTitle} (2-4 bullet points capturing core conclusions).`,
				'2. Organize agenda-by-agenda discussion summaries under clear ## headings, preserving key context, rationale, numbers, names, and technical terms.',
				'3. Include a dedicated ## Key Decisions section listing agreed or finalized decisions. Omit this section completely if no decisions were made.',
				'4. Include a dedicated ## Action Items section with Markdown checkboxes (- [ ] ...). Only add assignee/due-date tags inline (e.g., (@Name, Due: Friday)) when explicitly stated in the transcript—never guess or invent owners or dates. Omit this section if no action items exist.',
				'5. Include a dedicated ## Open Issues / Follow-ups section for unresolved questions or deferred topics. Omit this section if none exist.',
				'6. Localize all ## section headings naturally to match the output language.',
			].join('\n');
		case 'custom':
			if (customTemplateInstruction?.trim()) {
				return customTemplateInstruction.trim();
			}
			// 커스텀 지시문이 비어 있으면 clean 기본 구조로 안전 폴백
			return [
				'Output template: Clean Smart Note.',
				`1. Start with a concise callout: > [!summary] ${summaryTitle} (1-3 bullet points).`,
				'2. Remove filler words, repetitions, and rambling, and restructure the content into logical ## headings and crisp bullet points or paragraphs.',
				'3. Fix any speech-to-text typos using the provided vocabulary and note context.',
			].join('\n');
		case 'daily-journal': {
			const now = new Date();
			const hh = String(now.getHours()).padStart(2, '0');
			const mm = String(now.getMinutes()).padStart(2, '0');
			return [
				`Output template: Daily Journal Entry (timestamped ${hh}:${mm}).`,
				`1. Start with a compact timestamp heading: ### ${hh}:${mm} (or append a 3-6 word topic title).`,
				'2. Classify ONLY what was actually spoken into concise bullet sections: Tasks (using Markdown checkboxes "- [ ] ..."), Notes ("- ..."), and Reflection ("- ...").',
				'3. Completely omit any section that has no spoken content—never invent tasks, dates, or reflections.',
				'4. Preserve concrete facts, names, and numbers, removing filler words and rambling.',
				'5. Localize section labels naturally to match the output language.',
			].join('\n');
		}
		case 'verbatim':
			return [
				'Output template: Verbatim Cleanup.',
				'1. Preserve ALL spoken ideas and sentences faithfully without summarizing or omitting details.',
				'2. Only remove speech disfluencies/fillers (e.g., "um", "uh", "어...", "그니까") and fix punctuation, spacing, paragraph breaks, and misspelled proper nouns.',
			].join('\n');
		case 'clean':
		default:
			return [
				'Output template: Clean Smart Note.',
				`1. Start with a concise callout: > [!summary] ${summaryTitle} (1-3 bullet points).`,
				'2. Remove filler words, repetitions, and rambling, and restructure the content into logical ## headings and crisp bullet points or paragraphs.',
				'3. Fix any speech-to-text typos using the provided vocabulary and note context.',
			].join('\n');
	}
}

export interface BuildVoicePromptParams {
	/** 선택한 출력 템플릿 */
	templateId: VoiceTemplateId;
	/** 전체 STT 원문 */
	rawTranscript: string;
	/** 타임스탬프 세그먼트 목록 */
	segments: TranscriptSegment[];
	/** 녹음 중 사용자가 노트에 직접 작성한 메모 변경분 */
	userMemoDiff?: string;
	/** 현재 대상 노트 제목 */
	activeNoteTitle?: string;
	/** 사용자 고유명사 단어장 */
	customVocabulary?: readonly string[];
	/** 볼트 내 기존 노트 제목 일부 (고유명사/문맥 교정용) */
	vaultNoteTitles?: readonly string[];
	/** 응답 언어 설정 ('auto' 또는 ISO 코드) */
	responseLanguage?: string;
	/** 커스텀 `.md` 템플릿에서 생성된 LLM 구조화 지시문 */
	customTemplateInstruction?: string;
}

/**
 * LLM 노트 구조화를 위한 system/user 메시지 배열을 생성합니다.
 */
export function buildVoiceFormattingMessages(params: BuildVoicePromptParams): ChatMessage[] {
	const summaryTitle = t('voiceNote.output.summaryTitle');
	const templateGuide = getTemplateInstruction(
		params.templateId,
		summaryTitle,
		params.customTemplateInstruction,
	);

	const languageRule =
		params.responseLanguage && params.responseLanguage !== 'auto'
			? `Write the formatted note in language code "${params.responseLanguage}", preserving English technical terms and proper nouns as appropriate.`
			: 'Write the formatted note in the primary language of the spoken transcript, preserving English technical terms and proper nouns accurately.';

	const systemLines = [
		'You are an expert Obsidian knowledge assistant converting spoken transcripts into clean, structured Markdown notes.',
		templateGuide,
		languageRule,
		'Do NOT wrap the output in ```markdown code fences. Output raw Markdown directly.',
		'Do NOT invent facts that were not mentioned in the transcript or user notes.',
	];

	if (params.userMemoDiff?.trim()) {
		systemLines.push(
			'The user also typed brief live notes (<user_notes>) while recording. Treat those notes as the structural backbone/priorities and enrich them seamlessly with full context and details from <transcript>.',
		);
	}

	const userSections: string[] = [];

	if (params.activeNoteTitle?.trim()) {
		userSections.push(`<active_note_title>${params.activeNoteTitle.trim()}</active_note_title>`);
	}

	if (params.customVocabulary && params.customVocabulary.length > 0) {
		userSections.push(`<custom_vocabulary>\n${params.customVocabulary.join(', ')}\n</custom_vocabulary>`);
	}

	if (params.vaultNoteTitles && params.vaultNoteTitles.length > 0) {
		userSections.push(
			`<vault_note_titles>\n${params.vaultNoteTitles.slice(0, 40).join(', ')}\n</vault_note_titles>`,
		);
	}

	if (params.userMemoDiff?.trim()) {
		userSections.push(`<user_notes>\n${params.userMemoDiff.trim()}\n</user_notes>`);
	}

	const timelineText =
		params.segments.length > 0
			? params.segments.map((s) => `[${formatTimestamp(s.startSec)}] ${s.text}`).join('\n')
			: params.rawTranscript;

	userSections.push(`<transcript>\n${timelineText.trim()}\n</transcript>`);

	return [
		{ role: 'system', content: systemLines.join('\n\n') },
		{ role: 'user', content: userSections.join('\n\n') },
	];
}

/**
 * LLM 응답에서 사고/추론 블록(`<think>`, `&lt;think&gt;`, `<|channel>thought...` 등)과 불필요한 최외곽 마크다운 코드 펜스를 제거합니다.
 */
export function cleanFormattedVoiceOutput(rawOutput: string): string {
	let cleaned = stripAllReasoningBlocks(rawOutput).trim();
	const fenceMatch = cleaned.match(/^```(?:markdown|md)?\s*\r?\n([\s\S]*?)\r?\n```$/i);
	if (fenceMatch) {
		cleaned = fenceMatch[1].trim();
	}
	return cleaned;
}

export interface AssembleVoiceMarkdownParams {
	/** LLM이 정리한 본문 (또는 폴백 원문) */
	formattedBody: string;
	/** 타임스탬프 포함 세그먼트 목록 */
	segments: TranscriptSegment[];
	/** 전체 원문 */
	rawTranscript: string;
	/** 볼트에 저장된 오디오 파일 경로 (없으면 null) */
	audioVaultPath: string | null;
	/** 하단 원본 스크립트 접기 콜아웃 포함 여부 */
	includeRawTranscript: boolean;
	/** 새 노트 생성 시 상단에 결합할 YAML 프론트매터 객체 */
	frontmatter?: Record<string, unknown> | null;
	/** 템플릿 내 `{{audio}}` 포함 시 상단 자동 오디오 임베드 억제 여부 */
	suppressAudioEmbed?: boolean;
	/** 템플릿 내 `{{transcript}}`/`{{timeline}}` 포함 시 하단 자동 원본 콜아웃 억제 여부 */
	suppressRawTranscript?: boolean;
	/** `suppressAudioEmbed` 상태에서 플레이스홀더와 오디오 임베드가 모두 누락된 경우 상단 자동 임베드로 폴백할지 여부 */
	fallbackAudioEmbedIfMissing?: boolean;
}

/**
 * 오디오 임베드, AI 정리 본문, 타임스탬프 연동 원본 스크립트 콜아웃을 하나의 마크다운 블록으로 조립합니다.
 */
export function assembleVoiceNoteMarkdown(params: AssembleVoiceMarkdownParams): string {
	const parts: string[] = [];
	const audioEmbedLink = params.audioVaultPath ? `![[${params.audioVaultPath}]]` : null;
	let body = cleanFormattedVoiceOutput(params.formattedBody);
	const hasDeferredPlaceholder = body.includes(DEFERRED_AUDIO_EMBED_PLACEHOLDER);

	if (hasDeferredPlaceholder) {
		if (audioEmbedLink) {
			body = body.split(DEFERRED_AUDIO_EMBED_PLACEHOLDER).join(audioEmbedLink);
		} else {
			// 저장 전 미리보기 또는 오디오 미보관(discard) 모드에서는 플레이스홀더와 중복 빈 줄을 깔끔히 제거
			body = body
				.split(DEFERRED_AUDIO_EMBED_PLACEHOLDER)
				.join('')
				.replace(/(?:\r?\n){3,}/g, '\n\n')
				.trim();
		}
	} else if (
		audioEmbedLink &&
		(!params.suppressAudioEmbed ||
			(Boolean(params.fallbackAudioEmbedIfMissing) && !body.includes(audioEmbedLink)))
	) {
		parts.push(audioEmbedLink);
	}

	if (body) {
		parts.push(body);
	}

	if (
		params.includeRawTranscript &&
		!params.suppressRawTranscript &&
		(params.segments.length > 0 || params.rawTranscript.trim())
	) {
		const title = t('voiceNote.output.rawTranscriptTitle');
		const calloutLines: string[] = [`> [!note]- ${title}`];

		if (params.segments.length > 0) {
			for (const seg of params.segments) {
				const text = seg.text.trim();
				if (!text) continue;
				const sec = Math.max(0, Math.floor(seg.startSec));
				const label = formatTimestamp(sec);
				calloutLines.push(`> - **[${label}](#lumina-ts=${sec})** ${text}`);
			}
		} else {
			for (const line of params.rawTranscript.trim().split(/\r?\n/)) {
				calloutLines.push(`> ${line}`);
			}
		}

		parts.push(calloutLines.join('\n'));
	}

	const joined = parts.join('\n\n').trim();
	return prependFrontmatterToMarkdown(params.frontmatter ?? null, joined);
}
