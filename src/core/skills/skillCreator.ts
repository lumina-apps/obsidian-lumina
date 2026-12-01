/**
 * 새 Agent Skill (SKILL.md) 템플릿 생성 및 에디터 열기 헬퍼.
 */

import { TFile, normalizePath, type App } from 'obsidian';
import { t } from '../../shared/locales/helpers';
import { sanitizeFilename } from '../../shared/utils/fileUtils';
import {
	DEFAULT_SKILL_ROOT_PATH,
	isHiddenVaultPath,
	normalizeSkillRootPath,
} from './skillSettings';

export interface CreateSkillResult {
	skillName: string;
	filePath: string;
	/** 일반 볼트 경로로서 Obsidian 에디터 탭으로 바로 열렸는지 여부 */
	opened: boolean;
}

/**
 * 사용자 입력 스킬 이름을 표준 kebab-case 슬러그로 변환합니다.
 * 영문/숫자 외의 문자만 남은 경우 안전한 파일명(`sanitizeFilename`)으로 폴백합니다.
 */
export function slugifySkillName(rawName: string): string {
	const trimmed = rawName.trim().toLowerCase();
	if (!trimmed) return '';

	const kebab = trimmed
		.replace(/[\s_]+/g, '-')
		.replace(/[^a-z0-9-]+/g, '')
		.replace(/-{2,}/g, '-')
		.replace(/^-+|-+$/g, '')
		.slice(0, 64)
		.replace(/-+$/g, '');

	if (kebab) return kebab;

	const safe = sanitizeFilename(rawName.trim())
		.replace(/\s+/g, '-')
		.slice(0, 64);
	return safe;
}

/**
 * 표준 YAML frontmatter가 포함된 SKILL.md 초기 템플릿을 현재 UI 언어로 생성합니다.
 */
export function buildSkillTemplate(skillName: string, description?: string): string {
	const rawDefaultDesc = t('settings.mcp.agentSkills.template.defaultDesc');
	const rawDesc = (description ?? '').trim() || rawDefaultDesc;
	const safeDesc = rawDesc.replace(/\r?\n/g, ' ').replace(/"/g, '\\"').trim();

	return [
		'---',
		`name: ${skillName}`,
		`description: "${safeDesc}"`,
		'---',
		'',
		`# ${skillName}`,
		'',
		`## ${t('settings.mcp.agentSkills.template.whenToUseHeading')}`,
		`- ${t('settings.mcp.agentSkills.template.whenToUsePlaceholder')}`,
		'',
		`## ${t('settings.mcp.agentSkills.template.instructionsHeading')}`,
		`1. ${t('settings.mcp.agentSkills.template.instructionsStep1')}`,
		`2. ${t('settings.mcp.agentSkills.template.instructionsStep2')}`,
		'',
		`## ${t('settings.mcp.agentSkills.template.outputFormatHeading')}`,
		`- ${t('settings.mcp.agentSkills.template.outputFormatPlaceholder')}`,
		'',
	].join('\n');
}

/** 일반 경로에 대해 중첩 폴더를 재귀 생성 (Obsidian Vault API 우선) */
async function ensureVaultFolder(app: App, folderPath: string): Promise<void> {
	const norm = normalizePath(folderPath);
	const parts = norm.split('/').filter(Boolean);
	let current = '';
	for (const part of parts) {
		current = current ? `${current}/${part}` : part;
		const existing = app.vault.getAbstractFileByPath(current);
		if (!existing && !(await app.vault.adapter.exists(current))) {
			await app.vault.createFolder(current);
		}
	}
}

/** 숨김 경로에 대해 adapter.mkdir로 중첩 폴더 재귀 생성 */
async function ensureAdapterFolder(app: App, folderPath: string): Promise<void> {
	const norm = normalizePath(folderPath);
	const parts = norm.split('/').filter(Boolean);
	let current = '';
	for (const part of parts) {
		current = current ? `${current}/${part}` : part;
		if (!(await app.vault.adapter.exists(current))) {
			await app.vault.adapter.mkdir(current);
		}
	}
}

/**
 * 첫 번째 스킬 루트 경로 아래에 새 `<skill-name>/SKILL.md`를 생성하고,
 * Obsidian 일반 경로인 경우 즉시 에디터 탭으로 엽니다.
 */
export async function createAndOpenSkill(
	app: App,
	primaryRootPath: string,
	rawSkillName: string,
	description?: string,
): Promise<CreateSkillResult> {
	const skillName = slugifySkillName(rawSkillName);
	if (!skillName) {
		throw new Error('INVALID_SKILL_NAME');
	}

	const rootPath = normalizeSkillRootPath(primaryRootPath) || DEFAULT_SKILL_ROOT_PATH;
	const skillDirPath = normalizePath(`${rootPath}/${skillName}`);
	const skillFilePath = normalizePath(`${skillDirPath}/SKILL.md`);

	if (await app.vault.adapter.exists(skillFilePath)) {
		throw new Error(`SKILL_ALREADY_EXISTS:${skillFilePath}`);
	}

	const content = buildSkillTemplate(skillName, description);
	const isHidden = isHiddenVaultPath(skillFilePath);

	if (isHidden) {
		await ensureAdapterFolder(app, skillDirPath);
		await app.vault.adapter.write(skillFilePath, content);
		return { skillName, filePath: skillFilePath, opened: false };
	}

	await ensureVaultFolder(app, skillDirPath);
	const createdFile = await app.vault.create(skillFilePath, content);
	let opened = false;
	if (createdFile instanceof TFile) {
		const leaf = app.workspace.getLeaf('tab');
		await leaf.openFile(createdFile);
		opened = true;
	}

	return { skillName, filePath: skillFilePath, opened };
}
