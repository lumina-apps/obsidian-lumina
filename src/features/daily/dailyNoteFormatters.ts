/**
 * dailyNoteFormatters.ts
 *
 * 브리핑/랩업 마크다운 본문 삽입 결과 계산 및 주간·월간 회고 저장 경로 계산을
 * 단일 진실 공급원(SSOT)으로 제공하는 순수/경량 도메인 유틸리티.
 * dailyBriefingService, dailyRollupService, proDailyHandlers, UI가 모두 재사용합니다.
 */

import { normalizePath, type App } from 'obsidian';
import type LuminaPlugin from '../../main';
import { resolvePeriodicNoteConfig } from '../../core/vault/dailyNoteService';
import { splitFrontmatterAndBody } from '../../core/vault/vaultLlmHelper';
import type {
	DailyBriefingMode,
	DailyNotePreferences,
	DailyRollupPeriod,
} from '../../shared/types/daily.types';
import {
	hasVaultPathCollision,
	sanitizeFilePath,
	sanitizeFilename,
} from '../../shared/utils/fileUtils';
import { applyHeadingEdit } from '../../shared/utils/headingUtils';
import { resolveDailyNotePreferences } from './dailyPreferences';

/** 브리핑/랩업 노트 본문 조합 결과 */
export type BuildBriefingNoteContentResult =
	| {
			ok: true;
			proposedContent: string;
			/** Undo 치환 시 EOL을 보존해 정확히 매칭하기 위한 삽입 블록 */
			insertedBlock: string;
	  }
	| {
			ok: false;
			message: string;
	  };

/**
 * 기존 본문(`before`)에 단일 연속 구간을 삽입해 `after`가 만들어진 경우,
 * 공통 접두사·접미사를 제외한 정확한 삽입 슬라이스(경계 빈 줄 포함)를 추출합니다.
 */
function extractInsertedSlice(before: string, after: string): string | null {
	let prefixLen = 0;
	const minLen = Math.min(before.length, after.length);
	while (prefixLen < minLen && before.charCodeAt(prefixLen) === after.charCodeAt(prefixLen)) {
		prefixLen++;
	}

	let suffixLen = 0;
	const maxSuffix = minLen - prefixLen;
	while (
		suffixLen < maxSuffix &&
		before.charCodeAt(before.length - 1 - suffixLen) ===
			after.charCodeAt(after.length - 1 - suffixLen)
	) {
		suffixLen++;
	}

	if (prefixLen + suffixLen !== before.length) {
		return null;
	}
	return after.slice(prefixLen, after.length - suffixLen);
}

/** 발견된 브리핑/랩업 콜아웃 블록 범위 */
export interface BriefingCalloutRange {
	/** 시작 줄 인덱스 (0-indexed, inclusive) */
	startLine: number;
	/** 종료 줄 인덱스 (0-indexed, exclusive) */
	endLine: number;
	/** 원문 기준 시작 문자 오프셋 (inclusive) */
	startOffset: number;
	/** 원문 기준 종료 문자 오프셋 (exclusive, 줄 끝 개행 제외) */
	endOffset: number;
	/** 헤더에 포함된 날짜 (YYYY-MM-DD, 없으면 null) */
	date: string | null;
}

const MORNING_CALLOUT_HEADER_REGEX = /^>\s*\[!tip\][+-]?\s+Morning Briefing(?:\s+\((\d{4}-\d{2}-\d{2})\))?(?:\s|$)/i;
const EVENING_CALLOUT_HEADER_REGEX = /^>\s*\[!summary\][+-]?\s+Evening Wrap-up(?:\s+\((\d{4}-\d{2}-\d{2})\))?(?:\s|$)/i;

/**
 * 문서 내 줄별 시작/끝 오프셋(개행 제외)을 원문 기준으로 파싱합니다.
 */
function splitLinesWithOffsets(content: string): Array<{ text: string; start: number; end: number }> {
	const result: Array<{ text: string; start: number; end: number }> = [];
	let offset = 0;
	while (offset <= content.length) {
		const lfIdx = content.indexOf('\n', offset);
		if (lfIdx === -1) {
			const text = content.slice(offset);
			result.push({ text, start: offset, end: content.length });
			break;
		}
		const hasCr = lfIdx > offset && content.charCodeAt(lfIdx - 1) === 13;
		const end = hasCr ? lfIdx - 1 : lfIdx;
		result.push({ text: content.slice(offset, end), start: offset, end });
		offset = lfIdx + 1;
	}
	return result;
}

/**
 * 문서 본문에서 지정 모드(및 선택적 날짜)와 일치하는 Lumina 브리핑/랩업 콜아웃 블록 범위를 모두 반환합니다.
 * 중복 감지, 기존 블록 교체, 2단계 Undo 폴백의 단일 진실 공급원(SSOT)입니다.
 */
export function findBriefingCalloutRanges(
	content: string,
	mode: DailyBriefingMode,
	targetDate?: string,
): BriefingCalloutRange[] {
	if (!content) return [];
	const headerRegex = mode === 'morning' ? MORNING_CALLOUT_HEADER_REGEX : EVENING_CALLOUT_HEADER_REGEX;
	const lines = splitLinesWithOffsets(content);
	const ranges: BriefingCalloutRange[] = [];

	let i = 0;
	while (i < lines.length) {
		const match = headerRegex.exec(lines[i].text);
		if (!match) {
			i++;
			continue;
		}
		const foundDate = match[1] ?? null;
		if (targetDate && foundDate !== targetDate) {
			i++;
			continue;
		}
		let endLine = i + 1;
		while (endLine < lines.length && /^>/.test(lines[endLine].text)) {
			endLine++;
		}
		ranges.push({
			startLine: i,
			endLine,
			startOffset: lines[i].start,
			endOffset: lines[endLine - 1].end,
			date: foundDate,
		});
		i = endLine;
	}

	return ranges;
}

/**
 * 문서 내 동일 모드·날짜 콜아웃 중 가장 마지막 블록을 새 마크다운으로 교체합니다.
 */
export function replaceBriefingCalloutInContent(
	content: string,
	mode: DailyBriefingMode,
	targetDate: string | undefined,
	newMarkdown: string,
): { replaced: boolean; proposedContent: string; insertedBlock: string; previousBlock: string } {
	const ranges = findBriefingCalloutRanges(content, mode, targetDate);
	if (ranges.length === 0) {
		return { replaced: false, proposedContent: content, insertedBlock: '', previousBlock: '' };
	}
	const target = ranges[ranges.length - 1];
	const previousBlock = content.slice(target.startOffset, target.endOffset);
	const eol: '\n' | '\r\n' = content.includes('\r\n') ? '\r\n' : '\n';
	const normalized = newMarkdown.replace(/\r?\n/g, eol);
	const proposedContent =
		content.slice(0, target.startOffset) + normalized + content.slice(target.endOffset);
	return {
		replaced: true,
		proposedContent,
		insertedBlock: normalized,
		previousBlock,
	};
}

/**
 * 정확 문자열 일치 Undo가 실패했을 때, 동일 모드·날짜의 마지막 콜아웃 블록을 헤더 기준으로 안전 제거합니다.
 * 체크박스 토글이나 Linter 포맷팅 이후에도 동작하도록 설계되었습니다.
 */
export function removeBriefingCalloutFallback(
	content: string,
	mode: DailyBriefingMode,
	targetDate?: string,
): { updated: string; removed: boolean } {
	const ranges = findBriefingCalloutRanges(content, mode, targetDate);
	if (ranges.length === 0) {
		return { updated: content, removed: false };
	}
	const target = ranges[ranges.length - 1];
	const eol: '\n' | '\r\n' = content.includes('\r\n') ? '\r\n' : '\n';
	const lines = content.split(/\r?\n/);

	let deleteStart = target.startLine;
	let deleteEnd = target.endLine;

	const prevIsBlank = deleteStart > 0 && lines[deleteStart - 1].trim().length === 0;
	const nextIsBlank = deleteEnd < lines.length && lines[deleteEnd].trim().length === 0;

	// 콜아웃 제거 후 연속 빈 줄이나 선두/후미 중복 빈 줄이 남지 않도록 1줄만 정리
	if (prevIsBlank && nextIsBlank) {
		deleteStart -= 1;
	} else if (nextIsBlank && (deleteStart === 0 || /^---\s*$/.test(lines[deleteStart - 1]) || /^#{1,6}[ \t]+/.test(lines[deleteStart - 1]))) {
		deleteEnd += 1;
	} else if (prevIsBlank && deleteEnd === lines.length) {
		deleteStart -= 1;
	}

	const nextLines = [...lines.slice(0, deleteStart), ...lines.slice(deleteEnd)];
	return {
		updated: nextLines.join(eol),
		removed: true,
	};
}

/**
 * 기존 노트 본문에 모닝 브리핑 또는 이브닝 랩업 블록을 삽입한 결과 본문과 Undo용 블록을 계산합니다.
 * - 헤딩 지정 시: 해당 헤딩 아래(없으면 생성)에 삽입 (morning: start, evening: end)
 * - 헤딩 미지정 + morning: YAML 프론트매터 바로 아래 상단 삽입
 * - 헤딩 미지정 + evening: 파일 끝 삽입
 */
export function buildBriefingNoteContent(
	currentContent: string,
	opts: {
		mode: DailyBriefingMode;
		markdown: string;
		heading?: string;
	},
): BuildBriefingNoteContentResult {
	const eol: '\n' | '\r\n' = currentContent.includes('\r\n') ? '\r\n' : '\n';
	const normalized = opts.markdown.replace(/\r?\n/g, eol);
	const trimmedHeading = opts.heading?.trim() ?? '';

	if (trimmedHeading) {
		const editRes = applyHeadingEdit(currentContent, {
			heading: trimmedHeading,
			insertContent: normalized,
			position: opts.mode === 'morning' ? 'start' : 'end',
			createIfMissing: true,
		});
		if (!editRes.ok) {
			return { ok: false, message: editRes.message };
		}
		// 헤딩 신규 생성·기존 헤딩 삽입 시 추가된 헤딩/개행까지 포함해 Undo 후 잔여물이 남지 않도록 계산
		let insertedBlock: string;
		if (editRes.createdHeading) {
			if (currentContent.trim().length === 0) {
				insertedBlock = editRes.proposedContent;
			} else {
				const headingLine = `## ${editRes.matchedHeading}`;
				// 원본 끝 개행이 있었던 경우 Undo 후 원본 개행이 손실되지 않도록 앞 개행 1개를 원본 몫으로 남깁니다.
				const hadTrailingNewline = currentContent.endsWith(eol);
				const candidate = hadTrailingNewline
					? `${eol}${headingLine}${eol}${normalized}`
					: `${eol}${eol}${headingLine}${eol}${normalized}`;
				insertedBlock = editRes.proposedContent.endsWith(candidate)
					? candidate
					: normalized;
			}
		} else {
			// 경계 빈 줄(lazy continuation/인용구 병합 방지)을 포함해 Undo 후 잔여 빈 줄이 남지 않도록 diff로 추출
			const sliced = extractInsertedSlice(currentContent, editRes.proposedContent);
			if (sliced !== null) {
				insertedBlock = sliced;
			} else {
				const candidate = `${eol}${normalized}`;
				insertedBlock = editRes.proposedContent.includes(candidate)
					? candidate
					: normalized;
			}
		}
		return {
			ok: true,
			proposedContent: editRes.proposedContent,
			insertedBlock,
		};
	}

	if (opts.mode === 'morning') {
		const { frontmatterBlock, body } = splitFrontmatterAndBody(currentContent);
		let insertedBlock: string;
		let proposedContent: string;

		if (frontmatterBlock) {
			const trimmedBody = body.replace(/^(?:\r?\n)+/, '');
			if (trimmedBody.length > 0) {
				insertedBlock = `${eol}${normalized}${eol}${eol}`;
				proposedContent = `${frontmatterBlock}${insertedBlock}${trimmedBody}`;
			} else {
				insertedBlock = `${eol}${normalized}${eol}`;
				proposedContent = `${frontmatterBlock}${insertedBlock}`;
			}
		} else if (body.trim().length > 0) {
			insertedBlock = `${normalized}${eol}${eol}`;
			proposedContent = `${insertedBlock}${body}`;
		} else {
			insertedBlock = `${normalized}${eol}`;
			proposedContent = insertedBlock;
		}

		return { ok: true, proposedContent, insertedBlock };
	}

	const separator = currentContent.trim().length > 0 ? `${eol}${eol}` : '';
	const insertedBlock = `${separator}${normalized}${eol}`;
	return {
		ok: true,
		proposedContent: `${currentContent}${insertedBlock}`,
		insertedBlock,
	};
}

/**
 * 회고 기간 및 날짜 범위에 맞는 기본 제안 파일 제목(확장자 제외)을 생성합니다.
 */
export function buildSuggestedRollupTitle(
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
 * 회고 저장 폴더와 제목으로 정규화된 볼트 상대 경로를 동기 계산합니다.
 * `avoidCollision: true`와 `app`이 함께 전달되면 대소문자 비구분 충돌 시 `_2`~`_99` 접미사를 붙입니다.
 */
export function buildRollupNotePath(
	folder: string,
	title: string,
	opts?: {
		app?: App;
		avoidCollision?: boolean;
	},
): string {
	const safeFolder = folder ? sanitizeFilePath(folder, false) : '';
	const baseName = sanitizeFilename(title.trim()) || 'Periodic Review';
	let targetPath = safeFolder
		? normalizePath(`${safeFolder}/${baseName}.md`)
		: normalizePath(`${baseName}.md`);

	if (opts?.avoidCollision && opts.app) {
		let suffix = 2;
		while (hasVaultPathCollision(opts.app, targetPath) && suffix < 100) {
			targetPath = safeFolder
				? normalizePath(`${safeFolder}/${baseName}_${suffix}.md`)
				: normalizePath(`${baseName}_${suffix}.md`);
			suffix++;
		}
	}

	return targetPath;
}

/**
 * 회고 기간 및 설정에 따라 실제 저장 폴더를 비동기로 해석합니다.
 * `folderOverride`가 명시되면(빈 문자열 포함) 해당 값을 우선 사용합니다.
 */
export async function resolveRollupOutputFolder(
	app: App,
	prefs: Required<DailyNotePreferences>,
	period: DailyRollupPeriod,
	opts?: {
		folderOverride?: string;
		fallbackPeriodicPeriod?: 'weekly' | 'monthly';
	},
): Promise<string> {
	if (opts?.folderOverride !== undefined) {
		return opts.folderOverride.trim();
	}

	let folder = prefs.rollupOutputFolder;
	if (!folder) {
		const periodicPeriod =
			period === 'weekly' || period === 'monthly'
				? period
				: opts?.fallbackPeriodicPeriod;
		if (periodicPeriod) {
			const periodicCfg = await resolvePeriodicNoteConfig(app, periodicPeriod);
			folder = periodicCfg.folder;
		}
	}
	return folder;
}

/**
 * 설정·Periodic Notes 폴더 폴백·파일명 정규화·충돌 회피까지 통합한 회고 저장 경로 계산 함수(SSOT).
 */
export async function resolveRollupTargetPath(
	app: App,
	plugin: LuminaPlugin,
	opts: {
		period: DailyRollupPeriod;
		title: string;
		folderOverride?: string;
		avoidCollision?: boolean;
		fallbackPeriodicPeriod?: 'weekly' | 'monthly';
	},
): Promise<string> {
	const prefs = resolveDailyNotePreferences(plugin.settings);
	const folder = await resolveRollupOutputFolder(app, prefs, opts.period, {
		folderOverride: opts.folderOverride,
		fallbackPeriodicPeriod: opts.fallbackPeriodicPeriod,
	});
	return buildRollupNotePath(folder, opts.title, {
		app,
		avoidCollision: opts.avoidCollision,
	});
}
