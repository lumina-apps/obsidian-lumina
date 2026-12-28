/**
 * customTemplateFiles.ts
 *
 * 볼트 내 커스텀 `.md` 템플릿 파일 경로 검증, 본문 로드,
 * 스타터 템플릿 생성 및 지정 폴더 내 템플릿 목록 조회를 담당합니다.
 */

import { TFile, normalizePath, type App } from 'obsidian';
import { ensureFolderExists, hasVaultPathCollision, sanitizeFilePath } from '../../../shared/utils/fileUtils';
import {
	DEFAULT_CAPTURE_STARTER_FILENAME,
	DEFAULT_CAPTURE_STARTER_PATH,
	DEFAULT_CAPTURE_TEMPLATE_FOLDER,
	type ListVaultTemplatesOptions,
	listVaultTemplatesInFolder,
	resolveStarterTemplatePath,
} from '../../../shared/utils/vaultTemplateUtils';

/** 볼트 커스텀 템플릿 경로 검증 결과 */
export type VaultTemplateValidationResult =
	| { ok: true; normalizedPath: string }
	| { ok: false; reason: 'missing' | 'not-found'; normalizedPath: string };

/**
 * 볼트 내 커스텀 마크다운(`.md`) 템플릿 경로의 유효성을 동기적으로 검사합니다.
 */
export function validateVaultTemplatePath(
	app: App,
	templatePath: string,
): VaultTemplateValidationResult {
	const trimmed = templatePath.trim();
	if (!trimmed) {
		return { ok: false, reason: 'missing', normalizedPath: '' };
	}
	const normalizedPath = normalizePath(trimmed);
	const file = app?.vault?.getAbstractFileByPath?.(normalizedPath);
	if (!(file instanceof TFile) || file.extension.toLowerCase() !== 'md') {
		return { ok: false, reason: 'not-found', normalizedPath };
	}
	return { ok: true, normalizedPath };
}

/**
 * 볼트 내 커스텀 템플릿 `.md` 파일의 본문을 읽어옵니다 (존재하지 않으면 null).
 */
export async function loadVaultTemplateContent(
	app: App,
	templatePath: string,
): Promise<string | null> {
	const validation = validateVaultTemplatePath(app, templatePath);
	if (!validation.ok) return null;
	const file = app.vault.getAbstractFileByPath(validation.normalizedPath);
	if (!(file instanceof TFile)) return null;
	return await app.vault.read(file);
}

/**
 * 처음 커스텀 템플릿을 시작하는 사용자를 위한 실전 스타터 `.md` 템플릿 문자열을 생성합니다.
 */
export function buildStarterCustomTemplateMarkdown(): string {
	return [
		'---',
		'title: {{title}}',
		'source: {{source}}',
		'author: {{author}}',
		'published: {{published}}',
		'created: {{date}}',
		'type: {{type}}',
		'tags:',
		'  - source-capture',
		'---',
		'',
		'# {{title}}',
		'',
		'- **Source**: {{source}}',
		'{{#if author}}- **Author**: {{author}}{{/if}}',
		'{{#if published}}- **Published**: {{published}}{{/if}}',
		'{{#if duration}}- **Duration**: {{duration}}{{/if}}',
		'{{#if pages}}- **Pages**: {{pages}}{{/if}}',
		'',
		'{{#if thumbnail}}',
		'![thumbnail]({{thumbnail}})',
		'{{/if}}',
		'',
		'## Summary',
		'{{summary}}',
		'',
		'{{#if timeline}}',
		'## Timeline',
		'{{timeline}}',
		'{{/if}}',
		'',
		'## Key Quotes',
		'{{quotes}}',
		'',
		'## Related Notes',
		'{{links}}',
		'',
		'> [!quote]- Original Source Text',
		'> {{content}}',
	].join('\n');
}

/**
 * Source-to-Note 커스텀 템플릿 폴더 설정을 반영한 스타터 템플릿 생성 경로를 계산합니다.
 * 폴더가 비어 있으면 전용 하위 폴더(`Templates/SourceCapture/`)를 기본으로 사용합니다.
 */
export function resolveStarterCustomTemplatePath(
	customTemplateFolder?: string,
	app?: App,
): string {
	return resolveStarterTemplatePath(
		customTemplateFolder,
		DEFAULT_CAPTURE_TEMPLATE_FOLDER,
		DEFAULT_CAPTURE_STARTER_FILENAME,
		app,
	);
}

/**
 * 볼트에 스타터 커스텀 템플릿 `.md` 파일을 생성합니다 (경로 충돌 시 `_2.md` 등으로 안전 생성).
 */
export async function createStarterCustomTemplateFile(
	app: App,
	preferredPath = DEFAULT_CAPTURE_STARTER_PATH,
): Promise<TFile> {
	const rawSafe = sanitizeFilePath(preferredPath, true, app) || DEFAULT_CAPTURE_STARTER_PATH;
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
	return await app.vault.create(candidate, `${buildStarterCustomTemplateMarkdown()}\n`);
}

/**
 * 지정된 볼트 폴더 내의 마크다운(`.md`) 커스텀 템플릿 파일 목록을 경로순으로 조회합니다.
 */
export function listCustomTemplatesInFolder(
	app: App,
	folderPath: string,
	options?: ListVaultTemplatesOptions,
): TFile[] {
	return listVaultTemplatesInFolder(app, folderPath, options);
}
