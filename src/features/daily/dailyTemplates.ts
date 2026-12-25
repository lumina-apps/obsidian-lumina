/**
 * dailyTemplates.ts
 *
 * 데일리노트 AI(모닝 브리핑 / 이브닝 랩업 / 주간·월간 회고) 전용 커스텀 마크다운(`.md`)
 * 템플릿 경로 검증, 안전 로드(프론트매터 제거·길이 상한), 폴백 알림, 스타터 파일 생성을 담당합니다.
 */

import { Notice, TFile, normalizePath, type App } from 'obsidian';
import { debugLogger } from '../../shared/debugLogger';
import { t } from '../../shared/locales/helpers';
import type { DailyTemplateKind } from '../../shared/types/daily.types';
import { isSensitiveConfigPath } from '../../shared/utils/exclusions';
import { ensureFolderExists, hasVaultPathCollision, sanitizeFilePath } from '../../shared/utils/fileUtils';
import {
	DEFAULT_DAILY_EVENING_STARTER_BASENAME,
	DEFAULT_DAILY_MORNING_STARTER_BASENAME,
	DEFAULT_DAILY_ROLLUP_STARTER_BASENAME,
	DEFAULT_DAILY_TEMPLATE_FOLDER,
	resolveStarterTemplatePath,
	stripMarkdownFrontmatter,
} from '../../shared/utils/vaultTemplateUtils';

/** 커스텀 데일리노트 템플릿 최대 허용 문자 수 */
export const MAX_DAILY_CUSTOM_TEMPLATE_CHARS = 12_000;

/** 템플릿 슬롯에 대응하는 DailyNotePreferences 설정 키 */
export type DailyTemplatePrefKey =
	| 'customBriefingTemplatePath'
	| 'customWrapupTemplatePath'
	| 'customRollupTemplatePath';

/** 데일리노트 커스텀 템플릿 경로 동기 검증 결과 */
export type DailyTemplateValidationResult =
	| { status: 'empty'; normalizedPath: '' }
	| { status: 'valid'; normalizedPath: string; file: TFile }
	| { status: 'invalid-path'; normalizedPath: string }
	| { status: 'not-found'; normalizedPath: string };

/** 데일리노트 커스텀 템플릿 비동기 로드 결과 */
export type DailyCustomTemplateLoadResult =
	| { status: 'empty'; content: ''; normalizedPath: '' }
	| { status: 'loaded'; content: string; normalizedPath: string }
	| {
			status: 'fallback';
			content: '';
			normalizedPath: string;
			reason: 'invalid-path' | 'not-found' | 'read-error' | 'empty-content';
	  };

/**
 * 템플릿 슬롯 구분에 맞는 DailyNotePreferences 키를 반환합니다.
 */
export function getDailyTemplatePrefKey(kind: DailyTemplateKind): DailyTemplatePrefKey {
	if (kind === 'morning') return 'customBriefingTemplatePath';
	if (kind === 'evening') return 'customWrapupTemplatePath';
	return 'customRollupTemplatePath';
}

/**
 * 템플릿 경로를 정규화합니다. 확장자가 `.md`로 끝나지 않으면 기존 동작과 호환되도록 `.md`를 보완합니다.
 */
export function normalizeDailyTemplatePath(rawPath: string): string {
	const trimmed = rawPath.trim();
	if (!trimmed) return '';
	const withExt = trimmed.toLowerCase().endsWith('.md') ? trimmed : `${trimmed}.md`;
	return normalizePath(withExt);
}

/**
 * 볼트 내 데일리노트 커스텀 템플릿 경로의 유효성과 보안을 동기적으로 검사합니다.
 */
export function validateDailyTemplatePath(
	app: App | undefined,
	rawPath: string,
): DailyTemplateValidationResult {
	const normalizedPath = normalizeDailyTemplatePath(rawPath);
	if (!normalizedPath) {
		return { status: 'empty', normalizedPath: '' };
	}

	if (
		normalizedPath.startsWith('..') ||
		normalizedPath.includes('/../') ||
		isSensitiveConfigPath(normalizedPath, app?.vault?.configDir)
	) {
		return { status: 'invalid-path', normalizedPath };
	}

	const file = app?.vault?.getAbstractFileByPath?.(normalizedPath);
	if (file instanceof TFile && (file.extension ?? '').toLowerCase() === 'md') {
		return { status: 'valid', normalizedPath, file };
	}

	return { status: 'not-found', normalizedPath };
}

/**
 * 커스텀 데일리노트 템플릿을 안전하게 로드합니다.
 * 브리핑/랩업 호출 시 `stripFrontmatter: true`로 콜아웃 내부 YAML 혼입을 방지합니다.
 */
export async function loadDailyCustomTemplate(
	app: App,
	rawPath: string,
	opts: { stripFrontmatter: boolean },
): Promise<DailyCustomTemplateLoadResult> {
	const validation = validateDailyTemplatePath(app, rawPath);
	if (validation.status === 'empty') {
		return { status: 'empty', content: '', normalizedPath: '' };
	}
	if (validation.status === 'invalid-path' || validation.status === 'not-found') {
		return {
			status: 'fallback',
			content: '',
			normalizedPath: validation.normalizedPath,
			reason: validation.status,
		};
	}

	let raw: string;
	try {
		raw = await app.vault.read(validation.file);
	} catch {
		return {
			status: 'fallback',
			content: '',
			normalizedPath: validation.normalizedPath,
			reason: 'read-error',
		};
	}

	const body = opts.stripFrontmatter ? stripMarkdownFrontmatter(raw) : raw.trim();
	if (!body) {
		return {
			status: 'fallback',
			content: '',
			normalizedPath: validation.normalizedPath,
			reason: 'empty-content',
		};
	}

	const content = body.length > MAX_DAILY_CUSTOM_TEMPLATE_CHARS
		? body.slice(0, MAX_DAILY_CUSTOM_TEMPLATE_CHARS)
		: body;

	return {
		status: 'loaded',
		content,
		normalizedPath: validation.normalizedPath,
	};
}

/**
 * 커스텀 템플릿을 찾지 못하거나 읽지 못해 기본 구조로 폴백했을 때 경고 로그와 선택적 Notice를 출력합니다.
 */
export function notifyDailyTemplateFallback(
	kind: DailyTemplateKind,
	normalizedPath: string,
	showNotice: boolean,
): void {
	debugLogger.logWarn(
		'daily-note',
		`Custom ${kind} template fallback (${normalizedPath}): using default structure.`,
	);
	if (showNotice) {
		new Notice(t('dailyNote.templates.fallbackNotice', { path: normalizedPath }), 6000);
	}
}

/**
 * 실행 시점(브리핑/랩업/회고)에 Pro 권한 확인, 커스텀 템플릿 로드, 폴백 알림을 일괄 처리합니다.
 * 로드에 성공하면 본문 문자열을, 비-Pro·미설정·폴백 시에는 빈 문자열을 반환합니다.
 */
export async function resolveDailyCustomTemplateForRun(
	app: App,
	kind: DailyTemplateKind,
	rawPath: string,
	opts: {
		isPro: boolean;
		stripFrontmatter: boolean;
		notifyOnFallback: boolean;
	},
): Promise<string> {
	if (!opts.isPro) return '';
	const tplRes = await loadDailyCustomTemplate(app, rawPath, {
		stripFrontmatter: opts.stripFrontmatter,
	});
	if (tplRes.status === 'loaded') {
		return tplRes.content;
	}
	if (tplRes.status === 'fallback') {
		notifyDailyTemplateFallback(kind, tplRes.normalizedPath, opts.notifyOnFallback);
	}
	return '';
}

/**
 * 현재 언어 설정에 맞춰 데일리노트 스타터 커스텀 템플릿 마크다운을 생성합니다.
 * 브리핑/랩업은 콜아웃 마커와 YAML 프론트매터 없이 본문 섹션 지침만 포함하고,
 * 회고는 선행 H1 없이 `##` 섹션 헤딩과 작성 가이드만 포함합니다.
 */
export function buildStarterDailyTemplateMarkdown(kind: DailyTemplateKind): string {
	if (kind === 'morning') {
		return [
			`**${t('dailyNote.templates.starter.morningHeading1')}**`,
			t('dailyNote.templates.starter.morningGuide1'),
			'',
			`**${t('dailyNote.templates.starter.morningHeading2')}**`,
			t('dailyNote.templates.starter.morningGuide2'),
			'',
			`**${t('dailyNote.templates.starter.morningHeading3')}**`,
			t('dailyNote.templates.starter.morningGuide3'),
		].join('\n');
	}

	if (kind === 'evening') {
		return [
			`**${t('dailyNote.templates.starter.eveningHeading1')}**`,
			t('dailyNote.templates.starter.eveningGuide1'),
			'',
			`**${t('dailyNote.templates.starter.eveningHeading2')}**`,
			t('dailyNote.templates.starter.eveningGuide2'),
			'',
			`**${t('dailyNote.templates.starter.eveningHeading3')}**`,
			t('dailyNote.templates.starter.eveningGuide3'),
		].join('\n');
	}

	return [
		`## ${t('dailyNote.templates.starter.rollupHeading1')}`,
		t('dailyNote.templates.starter.rollupGuide1'),
		'',
		`## ${t('dailyNote.templates.starter.rollupHeading2')}`,
		t('dailyNote.templates.starter.rollupGuide2'),
		'',
		`## ${t('dailyNote.templates.starter.rollupHeading3')}`,
		t('dailyNote.templates.starter.rollupGuide3'),
		'',
		`## ${t('dailyNote.templates.starter.rollupHeading4')}`,
		t('dailyNote.templates.starter.rollupGuide4'),
	].join('\n');
}

function getStarterFilenameForKind(kind: DailyTemplateKind): string {
	if (kind === 'morning') return `${DEFAULT_DAILY_MORNING_STARTER_BASENAME}.md`;
	if (kind === 'evening') return `${DEFAULT_DAILY_EVENING_STARTER_BASENAME}.md`;
	return `${DEFAULT_DAILY_ROLLUP_STARTER_BASENAME}.md`;
}

/**
 * 볼트의 `Templates/DailyNote/` 아래에 데일리노트 스타터 `.md` 파일을 충돌 없이 생성합니다.
 */
export async function createStarterDailyTemplateFile(
	app: App,
	kind: DailyTemplateKind,
): Promise<TFile> {
	const filename = getStarterFilenameForKind(kind);
	const preferredPath = resolveStarterTemplatePath(
		'',
		DEFAULT_DAILY_TEMPLATE_FOLDER,
		filename,
		app,
	);
	const rawSafe = sanitizeFilePath(preferredPath, true, app) || `${DEFAULT_DAILY_TEMPLATE_FOLDER}/${filename}`;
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
	return await app.vault.create(candidate, `${buildStarterDailyTemplateMarkdown(kind)}\n`);
}
