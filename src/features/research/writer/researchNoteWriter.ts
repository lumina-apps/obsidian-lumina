/**
 * researchNoteWriter.ts
 *
 * 딥리서치 결과 보고서를 YAML Frontmatter + 본문 + Pro 인사이트 콜아웃 + `## References`로 조립하고,
 * Obsidian 볼트에 안전하게 저장(`normalizePath` + `sanitizeFilename`) 및 Undo(휴지통 이동)합니다.
 */

import { TFile, normalizePath, type App } from 'obsidian';
import type {
	ResearchDepth,
	ResearchInsightConflict,
	ResearchSavedRecord,
	ResearchScope,
	ResearchTemplateId,
} from '../../../shared/types/research.types';
import { sanitizeFilename } from '../../../shared/utils/fileUtils';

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

/**
 * 상충 가능성 및 지식 빈틈 콜아웃 블록을 생성합니다.
 */
export function buildInsightCalloutsMarkdown(
	conflicts: readonly ResearchInsightConflict[],
	knowledgeGaps: readonly string[],
): string {
	const blocks: string[] = [];

	if (conflicts.length > 0) {
		const lines = ['> [!warning] Potential Conflicts'];
		for (const c of conflicts) {
			lines.push(`> - **${c.sourceA}** vs **${c.sourceB}**: ${c.summary || `${c.claimA} ↔ ${c.claimB}`}`);
		}
		blocks.push(lines.join('\n'));
	}

	if (knowledgeGaps.length > 0) {
		const lines = ['> [!info] Knowledge Gaps & Unverified Items'];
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

	const frontmatter = [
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

	const callouts = buildInsightCalloutsMarkdown(input.conflicts, input.knowledgeGaps);
	const resolvedHeading = cleanReportTitle(input.title) || cleanReportTitle(input.topic) || 'Deep Research Report';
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
 * 대상 폴더가 없으면 계층적으로 생성합니다.
 */
async function ensureFolderExists(app: App, folderPath: string): Promise<void> {
	const normalized = normalizePath(folderPath).replace(/^\/+|\/+$/g, '');
	if (!normalized || normalized === '.') return;

	const parts = normalized.split('/');
	let current = '';
	for (const part of parts) {
		current = current ? `${current}/${part}` : part;
		const existing = app.vault.getAbstractFileByPath(current);
		if (!existing) {
			await app.vault.createFolder(current);
		}
	}
}

/**
 * 중복 파일명이 존재하면 ` (2)`, ` (3)` 접미사를 붙여 충돌을 회피합니다.
 */
function resolveUniqueNotePath(app: App, folder: string, baseName: string): { path: string; basename: string } {
	const cleanFolder = normalizePath(folder.trim()).replace(/^\/+|\/+$/g, '');
	const safeBase = sanitizeFilename(baseName.replace(/\.md$/i, '')).trim() || 'Deep Research Report';

	let candidateBase = safeBase;
	let candidatePath = cleanFolder && cleanFolder !== '.'
		? normalizePath(`${cleanFolder}/${candidateBase}.md`)
		: `${candidateBase}.md`;
	let counter = 2;

	while (app.vault.getAbstractFileByPath(candidatePath)) {
		candidateBase = `${safeBase} (${counter++})`;
		candidatePath = cleanFolder && cleanFolder !== '.'
			? normalizePath(`${cleanFolder}/${candidateBase}.md`)
			: `${candidateBase}.md`;
	}

	return { path: candidatePath, basename: candidateBase };
}

/**
 * 리서치 보고서를 볼트에 새 노트로 저장하고 옵션에 따라 새 탭으로 엽니다.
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
	const folder = normalizePath(params.targetFolder.trim()).replace(/^\/+|\/+$/g, '');
	if (folder && folder !== '.') {
		await ensureFolderExists(app, folder);
	}

	const { path, basename } = resolveUniqueNotePath(app, folder, params.title);
	const file = await app.vault.create(path, params.fullMarkdown);

	if (params.openAfterSave !== false && app.workspace?.getLeaf) {
		const leaf = app.workspace.getLeaf('tab');
		await leaf?.openFile?.(file);
	}

	return {
		filePath: file.path,
		basename: file.basename || basename,
		savedAt: Date.now(),
	};
}

/**
 * 직전 저장된 리서치 노트를 휴지통으로 이동해 되돌립니다.
 */
export async function undoSavedResearchNote(app: App, record: ResearchSavedRecord): Promise<boolean> {
	const file = app.vault.getAbstractFileByPath(record.filePath);
	if (!(file instanceof TFile)) {
		return false;
	}
	await app.vault.trash(file, true);
	return true;
}
