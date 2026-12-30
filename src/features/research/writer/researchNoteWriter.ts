/**
 * researchNoteWriter.ts
 *
 * 딥리서치 결과 보고서를 YAML Frontmatter + 본문 + Pro 인사이트 콜아웃 + `## References`로 조립하고,
 * Obsidian 볼트에 안전하게 저장(`normalizePath` + `sanitizeFilename`) 및 Undo(휴지통 이동)합니다.
 */

import { MarkdownView, TFile, normalizePath, stringifyYaml, type App } from 'obsidian';
import { t } from '../../../shared/locales/helpers';
import type {
	ResearchDepth,
	ResearchInsightConflict,
	ResearchSavedRecord,
	ResearchScope,
	ResearchTemplateId,
} from '../../../shared/types/research.types';
import { isSensitiveConfigPath } from '../../../shared/utils/exclusions';
import {
	ensureFolderExists,
	extractFileName,
	resolveUniqueVaultPath,
	sanitizeFilePath,
	sanitizeFilename,
	sanitizeGeneratedFilename,
} from '../../../shared/utils/fileUtils';
import { hashString } from '../../../shared/utils/hash';
import { extractRenderedTemplateFrontmatter } from '../../../shared/utils/vaultTemplateUtils';
import { extractMarkdownFileFromLeaf, revealLeafOnMobile } from '../../../shared/utils/workspaceNavUtils';
import { resolveResearchHeadingLabels } from './researchHeadingLabels';

const FORBIDDEN_FRONTMATTER_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

/** 보고서 조립 입력 */
export interface AssembleResearchNoteInput {
	title: string;
	topic: string;
	scope: ResearchScope;
	depth: ResearchDepth;
	templateId: ResearchTemplateId;
	bodyMarkdown: string;
	conflicts: readonly ResearchInsightConflict[];
	knowledgeGaps: readonly string[];
	referencesMarkdown: string;
	usedVaultCount: number;
	usedWebCount: number;
	createdAt?: number;
	/** 보고서 언어 설정 (`'auto'` 또는 미지정 시 UI 언어 `t()` 사용) */
	responseLanguage?: string;
	/** 커스텀 템플릿 원문 (`templateId === 'custom'` 시 YAML 프론트매터 병합용) */
	customTemplateContent?: string;
}

const MAX_REPORT_TITLE_LENGTH = 60;

/**
 * 리포트 제목 후보에서 마크다운 기호·따옴표·줄바꿈을 정리하고 적정 길이로 다듬습니다.
 */
export function cleanReportTitle(raw: string, maxLength: number = MAX_REPORT_TITLE_LENGTH): string {
	const normalized = raw
		.replace(/\r?\n/g, ' ')
		.trim()
		.replace(/^["'“”‘’«»]+|["'“”‘’«»]+$/g, '')
		.trim()
		.replace(/^#+\s*/, '')
		.replace(/[*_`~]/g, '')
		.replace(/^["'“”‘’«»]+|["'“”‘’«»]+$/g, '')
		.replace(/\s+/g, ' ')
		.trim();
	if (!normalized) return '';
	if (normalized.length <= maxLength) return normalized;

	// 단어 경계가 있으면 깔끔하게 자르고, 없으면 최대 길이로 절단
	const sliced = normalized.slice(0, maxLength);
	const lastSpace = sliced.lastIndexOf(' ');
	const cut = lastSpace >= Math.floor(maxLength * 0.6) ? sliced.slice(0, lastSpace) : sliced;
	return cut.replace(/[,:;·\-–—]+$/, '').trim();
}

/**
 * 보고서 본문 첫 줄에 `# 제목` H1이 있으면 추출해 반환하고 본문에서 중복 H1을 제거합니다.
 */
export function extractLeadingMarkdownTitle(markdown: string): {
	title?: string;
	bodyWithoutTitle: string;
} {
	const trimmed = markdown.trim();
	if (!trimmed) return { bodyWithoutTitle: '' };

	const lines = trimmed.split(/\r?\n/);
	const match = lines[0]?.match(/^#\s+(.+?)\s*#*$/);
	if (!match) {
		return { bodyWithoutTitle: trimmed };
	}

	const extracted = cleanReportTitle(match[1]);
	if (!extracted) {
		return { bodyWithoutTitle: trimmed };
	}

	const rest = lines.slice(1).join('\n').replace(/^\s+/, '');
	return {
		title: extracted,
		bodyWithoutTitle: rest,
	};
}

function normalizeTagList(raw: unknown): string[] {
	if (Array.isArray(raw)) {
		return raw
			.filter((item): item is string | number => typeof item === 'string' || typeof item === 'number')
			.map((item) => String(item).trim().replace(/^#/, ''))
			.filter(Boolean);
	}
	if (typeof raw === 'string') {
		return raw
			.split(/[\s,]+/)
			.map((token) => token.trim().replace(/^#/, ''))
			.filter(Boolean);
	}
	return [];
}

/**
 * 기본 딥리서치 YAML 프론트매터와 커스텀 템플릿 프론트매터를 안전하게 병합합니다.
 * - 프로토타입 오염 키(`__proto__`, `constructor`, `prototype`) 차단
 * - `tags`는 중복 제거하여 병합(커스텀에서 `null`이면 제거)
 * - 다른 키가 `null`이면 기본 키 제거, 빈 문자열은 기존 비어 있지 않은 기본값을 덮어쓰지 않음
 */
export function mergeResearchFrontmatter(
	base: Record<string, unknown>,
	custom: Record<string, unknown> | null,
): Record<string, unknown> {
	if (!custom) {
		return { ...base };
	}

	const merged: Record<string, unknown> = { ...base };
	const baseTags = normalizeTagList(base.tags);
	const customTags = normalizeTagList(custom.tags);
	const seenTags = new Set<string>();
	const mergedTags: string[] = [];
	for (const tag of [...baseTags, ...customTags]) {
		if (!seenTags.has(tag)) {
			seenTags.add(tag);
			mergedTags.push(tag);
		}
	}

	for (const [key, val] of Object.entries(custom)) {
		if (FORBIDDEN_FRONTMATTER_KEYS.has(key) || key === 'tags' || val === undefined) {
			continue;
		}
		if (val === null) {
			delete merged[key];
			continue;
		}
		if (val === '' && merged[key] !== undefined && merged[key] !== '') {
			continue;
		}
		merged[key] = val;
	}

	if (custom.tags === null) {
		delete merged.tags;
	} else {
		merged.tags = mergedTags;
	}
	return merged;
}

/**
 * 상충 가능성 및 지식 빈틈 콜아웃 블록을 언어 설정에 맞춰 생성합니다.
 */
export function buildInsightCalloutsMarkdown(
	conflicts: readonly ResearchInsightConflict[],
	knowledgeGaps: readonly string[],
	options?: { responseLanguage?: string },
): string {
	const labels = resolveResearchHeadingLabels(options?.responseLanguage);
	const blocks: string[] = [];

	if (conflicts.length > 0) {
		const lines = [`> [!warning] ${labels.potentialConflicts}`];
		for (const c of conflicts) {
			lines.push(`> - **${c.sourceA}** vs **${c.sourceB}**: ${c.summary || `${c.claimA} ↔ ${c.claimB}`}`);
		}
		blocks.push(lines.join('\n'));
	}

	if (knowledgeGaps.length > 0) {
		const lines = [`> [!info] ${labels.knowledgeGaps}`];
		for (const gap of knowledgeGaps) {
			lines.push(`> - ${gap}`);
		}
		blocks.push(lines.join('\n'));
	}

	return blocks.join('\n\n');
}

/**
 * YAML Frontmatter, 본문, 인사이트 콜아웃, 참고문헌을 하나의 완성된 마크다운 노트로 조립합니다.
 */
export function assembleResearchNoteMarkdown(input: AssembleResearchNoteInput): string {
	const createdIso = new Date(input.createdAt ?? Date.now()).toISOString().slice(0, 10);
	const totalSources = input.usedVaultCount + input.usedWebCount;
	const resolvedHeading = cleanReportTitle(input.title) || cleanReportTitle(input.topic) || 'Deep Research Report';

	let frontmatter = [
		'---',
		`research_scope: ${input.scope}`,
		`research_depth: ${input.depth}`,
		`research_template: ${input.templateId}`,
		`sources_count: ${totalSources}`,
		`vault_sources: ${input.usedVaultCount}`,
		`web_sources: ${input.usedWebCount}`,
		`created: ${createdIso}`,
		'tags:',
		'  - deep-research',
		'---',
	].join('\n');

	if (input.templateId === 'custom' && input.customTemplateContent) {
		const customFm = extractRenderedTemplateFrontmatter(input.customTemplateContent, {
			title: resolvedHeading,
			topic: input.topic,
			date: createdIso,
			scope: input.scope,
			depth: input.depth,
			template: input.templateId,
		});
		if (customFm) {
			const baseFm: Record<string, unknown> = {
				research_scope: input.scope,
				research_depth: input.depth,
				research_template: input.templateId,
				sources_count: totalSources,
				vault_sources: input.usedVaultCount,
				web_sources: input.usedWebCount,
				created: createdIso,
				tags: ['deep-research'],
			};
			const mergedFm = mergeResearchFrontmatter(baseFm, customFm);
			const yaml = stringifyYaml(mergedFm).trimEnd();
			if (yaml && yaml !== '{}') {
				frontmatter = `---\n${yaml}\n---`;
			}
		}
	}

	const callouts = buildInsightCalloutsMarkdown(input.conflicts, input.knowledgeGaps, {
		responseLanguage: input.responseLanguage,
	});
	const parts = [
		frontmatter,
		`# ${resolvedHeading}`,
		input.bodyMarkdown.trim(),
	];
	if (callouts) parts.push(callouts);
	if (input.referencesMarkdown.trim()) parts.push(input.referencesMarkdown.trim());

	return `${parts.filter(Boolean).join('\n\n')}\n`;
}

/**
 * 저장 대상 폴더 경로의 상위 순회(`..`), 금지 문자, 보호된 설정 경로를 검증·정규화합니다.
 */
function validateAndNormalizeTargetFolder(app: App, rawFolder: string): string {
	const trimmed = rawFolder.trim();
	if (!trimmed || trimmed === '.' || trimmed === '/') {
		return '';
	}
	if (trimmed.replace(/\\/g, '/').split('/').some((seg) => seg === '..')) {
		throw new Error(t('deepResearch.errors.invalidSaveFolder', { path: rawFolder }));
	}
	const clean = sanitizeFilePath(trimmed, false, app).replace(/^\/+|\/+$/g, '');
	if (!clean || clean === '.') {
		throw new Error(t('deepResearch.errors.invalidSaveFolder', { path: rawFolder }));
	}
	if (isSensitiveConfigPath(`${clean}/probe.md`, app.vault?.configDir)) {
		throw new Error(t('deepResearch.errors.invalidSaveFolder', { path: rawFolder }));
	}
	return clean;
}

/**
 * 리서치 보고서 제목을 공백 없는 안전한 파일명 기본명(stem)으로 정제합니다.
 */
function sanitizeResearchFilenameStem(rawTitle: string): string {
	return sanitizeGeneratedFilename(rawTitle.replace(/\.md$/i, ''), {
		fallback: 'Deep_Research_Report',
	});
}

/**
 * 중복 파일명이 존재하면 `_2`, `_3` 접미사를 붙여 충돌을 회피합니다.
 * (macOS/Windows 대소문자 무시 파일시스템 충돌 포함)
 */
function resolveUniqueNotePath(app: App, folder: string, baseName: string): { path: string; basename: string } {
	const cleanFolder = normalizePath(folder.trim()).replace(/^\/+|\/+$/g, '');
	const safeBase = sanitizeResearchFilenameStem(baseName);
	const desiredPath = cleanFolder && cleanFolder !== '.'
		? normalizePath(`${cleanFolder}/${safeBase}.md`)
		: `${safeBase}.md`;
	const uniquePath = resolveUniqueVaultPath(app, desiredPath);
	return { path: uniquePath, basename: extractFileName(uniquePath) };
}

/**
 * 중복 파일명 회피 없이 대상 폴더와 제목 기준의 예상 볼트 노트 경로를 계산합니다.
 */
export function computeResearchNotePath(app: App, targetFolder: string, title: string): string {
	const folder = validateAndNormalizeTargetFolder(app, targetFolder);
	const cleanFolder = normalizePath(folder.trim()).replace(/^\/+|\/+$/g, '');
	const safeBase = sanitizeResearchFilenameStem(title);
	return cleanFolder && cleanFolder !== '.'
		? normalizePath(`${cleanFolder}/${safeBase}.md`)
		: `${safeBase}.md`;
}

/**
 * 현재 제목·폴더가 직전 저장된 보고서를 그대로 업데이트할 수 있는 대상인지 판정합니다(SSOT).
 * 충돌 회피(`Report_2.md`, 레거시 `Report (2).md`)나 공백 제거 전 저장된 레거시 경로(`My Report.md`)도
 * 저장 당시 폴더·제목 스냅샷 또는 레거시 파일명과 일치하고 파일이 존재하면 업데이트 대상으로 판정합니다.
 */
export function canUpdateResearchSavedRecord(
	app: App,
	saved: ResearchSavedRecord | null | undefined,
	targetFolder: string,
	draftTitle: string,
): boolean {
	if (!saved) return false;
	if (typeof app?.vault?.getAbstractFileByPath !== 'function') return false;
	const existing = app.vault.getAbstractFileByPath(saved.filePath);
	if (!(existing instanceof TFile)) return false;
	try {
		const expectedLower = computeResearchNotePath(app, targetFolder, draftTitle).toLowerCase();
		const savedPathLower = saved.filePath.toLowerCase();
		if (expectedLower === savedPathLower) {
			return true;
		}
		// 공백 제거 개편 이전 저장된 레거시 파일명(`My Report.md`)과의 하위 호환 매칭
		const folder = validateAndNormalizeTargetFolder(app, targetFolder);
		const cleanFolder = normalizePath(folder.trim()).replace(/^\/+|\/+$/g, '');
		const legacyBase = sanitizeFilename(draftTitle.replace(/\.md$/i, '')).trim() || 'Deep Research Report';
		const legacyPathLower = (
			cleanFolder && cleanFolder !== '.'
				? normalizePath(`${cleanFolder}/${legacyBase}.md`)
				: `${legacyBase}.md`
		).toLowerCase();
		if (legacyPathLower === savedPathLower) {
			return true;
		}
		if (saved.savedTitle !== undefined) {
			const savedBaseLower = computeResearchNotePath(
				app,
				saved.savedFolder ?? '',
				saved.savedTitle,
			).toLowerCase();
			if (expectedLower === savedBaseLower) {
				return true;
			}
		}
		return false;
	} catch {
		return false;
	}
}

/**
 * 동일한 볼트 파일이 이미 열린 마크다운 탭이 있으면 중복 생성 없이 해당 탭을 활성화합니다.
 */
async function openNoteWithoutDuplicateTab(app: App, file: TFile): Promise<void> {
	const markdownLeaves = app.workspace?.getLeavesOfType?.('markdown') ?? [];
	const existingLeaf = markdownLeaves.find(
		(leaf) => extractMarkdownFileFromLeaf(leaf, app.vault)?.path === file.path,
	);
	if (existingLeaf) {
		app.workspace?.setActiveLeaf?.(existingLeaf, { focus: true });
		await revealLeafOnMobile(app.workspace, existingLeaf);
		return;
	}
	if (app.workspace?.getLeaf) {
		const leaf = app.workspace.getLeaf('tab');
		await leaf?.openFile?.(file);
		await revealLeafOnMobile(app.workspace, leaf);
	}
}

/**
 * 리서치 보고서를 볼트에 새 노트로 저장하고 옵션에 따라 노트를 엽니다.
 */
export async function saveResearchNote(
	app: App,
	params: {
		title: string;
		fullMarkdown: string;
		targetFolder: string;
		openAfterSave?: boolean;
	},
): Promise<ResearchSavedRecord> {
	const folder = validateAndNormalizeTargetFolder(app, params.targetFolder);
	const { path, basename } = resolveUniqueNotePath(app, folder, params.title);
	// 공용 ensureFolderExists는 파일 경로 기준으로 부모 폴더 존재 여부(adapter 포함) 및 생성 경합을 안전하게 처리
	if (folder && folder !== '.') {
		await ensureFolderExists(app, path);
	}

	const file = await app.vault.create(path, params.fullMarkdown);

	if (params.openAfterSave !== false) {
		await openNoteWithoutDuplicateTab(app, file);
	}

	return {
		filePath: file.path,
		basename: file.basename || basename,
		savedAt: Date.now(),
		savedFolder: folder,
		savedTitle: params.title,
		contentHash: computeResearchContentHash(params.fullMarkdown),
	};
}

/**
 * 이미 저장된 리서치 노트의 본문을 덮어쓰고, Undo 복원을 위해 직전 본문을 함께 반환합니다.
 * 대상 파일이 볼트에 없으면 `null`을 반환합니다.
 */
export async function updateExistingResearchNote(
	app: App,
	params: {
		filePath: string;
		fullMarkdown: string;
		openAfterSave?: boolean;
		savedFolder?: string;
		savedTitle?: string;
	},
): Promise<{ record: ResearchSavedRecord; previousContent: string } | null> {
	const file = app.vault.getAbstractFileByPath(params.filePath);
	if (!(file instanceof TFile)) {
		return null;
	}
	const previousContent = await app.vault.read(file);
	await app.vault.modify(file, params.fullMarkdown);

	if (params.openAfterSave !== false) {
		await openNoteWithoutDuplicateTab(app, file);
	}

	return {
		record: {
			filePath: file.path,
			basename: file.basename || params.filePath.replace(/^.*\//, '').replace(/\.md$/i, ''),
			savedAt: Date.now(),
			...(params.savedFolder !== undefined ? { savedFolder: params.savedFolder } : {}),
			...(params.savedTitle !== undefined ? { savedTitle: params.savedTitle } : {}),
			contentHash: computeResearchContentHash(params.fullMarkdown),
		},
		previousContent,
	};
}

/** 줄바꿈 차이에 의한 외부 수정 오탐을 막기 위해 CRLF를 LF로 정규화합니다. */
function normalizeLineEndings(text: string): string {
	return text.replace(/\r\n/g, '\n');
}

/**
 * 저장·복원된 리서치 노트의 CRLF 정규화 콘텐츠 해시를 계산합니다.
 * 길이와 이중 32비트 해시(DJB2 + FNV-1a)를 조합해 세션 JSON 경량성과 충돌 내성을 확보합니다.
 */
export function computeResearchContentHash(content: string): string {
	const normalized = normalizeLineEndings(content);
	const h1 = hashString(normalized);
	let h2 = 0x811c9dc5;
	for (let i = 0; i < normalized.length; i++) {
		h2 ^= normalized.charCodeAt(i);
		h2 = Math.imul(h2, 0x01000193);
	}
	return `${normalized.length}:${h1.toString(36)}:${(h2 >>> 0).toString(36)}`;
}

/**
 * 대상 파일이 열린 마크다운 에디터들의 현재 버퍼 본문을 수집합니다.
 * Obsidian은 편집 내용을 디스크에 디바운스 저장하므로, 디스크 읽기 전 미저장 버퍼 수정 여부를 확인하기 위해 사용합니다.
 */
function collectOpenEditorContentsForFile(app: App, target: TFile): string[] {
	const contents: string[] = [];
	const seenViews = new Set<unknown>();

	const activeView = app.workspace?.getActiveViewOfType?.(MarkdownView);
	if (activeView?.file?.path === target.path && typeof activeView.editor?.getValue === 'function') {
		seenViews.add(activeView);
		contents.push(activeView.editor.getValue());
	}

	const leaves = app.workspace?.getLeavesOfType?.('markdown') ?? [];
	for (const leaf of leaves) {
		const view = leaf?.view as
			| { file?: TFile | null; editor?: { getValue?: () => string } }
			| undefined;
		if (!view || seenViews.has(view)) continue;
		const leafFile = extractMarkdownFileFromLeaf(leaf, app.vault);
		if (leafFile?.path === target.path && typeof view.editor?.getValue === 'function') {
			seenViews.add(view);
			contents.push(view.editor.getValue());
		}
	}

	return contents;
}

/** Undo 실행 전 노트 상태 판정 결과 */
export type ResearchNoteUnmodifiedStatus = 'unmodified' | 'missing' | 'modified';

/**
 * Undo 실행 직전 대상 노트가 저장 시점 본문 그대로인지(외부 수정·삭제 여부) 확인합니다.
 * 열린 마크다운 에디터의 미저장 버퍼와 디스크 본문을 모두 CRLF 정규화해 비교합니다.
 */
export async function checkResearchNoteUnmodified(
	app: App,
	filePath: string,
	expectedContent: string,
): Promise<ResearchNoteUnmodifiedStatus> {
	const file = app.vault.getAbstractFileByPath(filePath);
	if (!(file instanceof TFile)) {
		return 'missing';
	}
	const normalizedExpected = normalizeLineEndings(expectedContent);

	for (const editorText of collectOpenEditorContentsForFile(app, file)) {
		if (normalizeLineEndings(editorText) !== normalizedExpected) {
			return 'modified';
		}
	}

	const diskContent = await app.vault.read(file);
	if (normalizeLineEndings(diskContent) !== normalizedExpected) {
		return 'modified';
	}
	return 'unmodified';
}

/**
 * 덮어쓰기(업데이트) 직전 저장 해시와 열린 에디터 버퍼·디스크 본문을 비교해
 * 외부 수정 또는 파일 삭제 여부를 확인합니다.
 */
export async function checkResearchNoteUnmodifiedByHash(
	app: App,
	filePath: string,
	expectedHash: string,
): Promise<ResearchNoteUnmodifiedStatus> {
	const file = app.vault.getAbstractFileByPath(filePath);
	if (!(file instanceof TFile)) {
		return 'missing';
	}

	for (const editorText of collectOpenEditorContentsForFile(app, file)) {
		if (computeResearchContentHash(editorText) !== expectedHash) {
			return 'modified';
		}
	}

	const diskContent = await app.vault.read(file);
	if (computeResearchContentHash(diskContent) !== expectedHash) {
		return 'modified';
	}
	return 'unmodified';
}

/**
 * 업데이트 직후 되돌리기(Undo) 시 파일 삭제 대신 직전 본문 내용으로 안전하게 복원합니다.
 */
export async function restoreResearchNoteContent(
	app: App,
	filePath: string,
	previousContent: string,
): Promise<boolean> {
	const file = app.vault.getAbstractFileByPath(filePath);
	if (!(file instanceof TFile)) {
		return false;
	}
	await app.vault.modify(file, previousContent);
	return true;
}

/**
 * 직전 저장된 리서치 노트를 휴지통으로 이동해 되돌립니다.
 */
export async function undoSavedResearchNote(app: App, record: ResearchSavedRecord): Promise<boolean> {
	const file = app.vault.getAbstractFileByPath(record.filePath);
	if (!(file instanceof TFile)) {
		return false;
	}
	await app.fileManager.trashFile(file);
	return true;
}
