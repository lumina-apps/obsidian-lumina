/**
 * voiceCustomTemplate.ts
 *
 * Pro 전용 볼트 커스텀 `.md` 음성 템플릿을 로드하고
 * 음성 문맥 변수(`{{title}}`, `{{date}}`, `{{time}}`, `{{duration}}`, `{{audio}}`,
 * `{{summary}}`, `{{transcript}}`, `{{timeline}}`, `{{user_notes}}`)를 치환하여
 * LLM 프롬프트 지시문·프론트매터·중복 억제 플래그를 생성합니다.
 */

import type { App } from 'obsidian';
import type { TranscriptSegment } from '../../../shared/types/voice.types';
import {
	extractRenderedTemplateFrontmatter,
	loadVaultMarkdownTemplate,
	renderTemplateVariables,
	stripMarkdownFrontmatter,
} from '../../../shared/utils/vaultTemplateUtils';
import { formatTimestamp } from './voicePrompts';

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
	const bodyVars: Record<string, string | undefined> = {
		...vars,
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
