/**
 * batchRecipes.ts
 *
 * Lumina Batch Studio의 플러그형 레시피 실행 엔진.
 * - frontmatter: 태그(최대 3개) 및 한 줄 요약(description) 생성
 * - autolink: 볼트 내 노트 제목·별칭 기반 [[위키링크]] 일괄 연결
 * - summary-callout: 노트 본문 최상단 > [!summary] 콜아웃 생성
 * - custom-prompt: {{title}}, {{content}}, {{frontmatter}}, {{folder}} 기반 자유 프롬프트
 */

import { App, TFile } from 'obsidian';
import type LuminaPlugin from '../../../main';
import { calculateAutoLinks } from '../../../core/mcp/server/handlers/utils/autoLinker';
import type {
	BatchProposedChange,
	BatchRecipeId,
	BatchRecipeOptions,
} from '../../../shared/types/batch.types';
import {
	FRONTMATTER_RESPONSE_FORMAT,
	buildStrictTagPromptBlock,
	collectVaultTagVocabulary,
	normalizeFrontmatterTags,
	sanitizeGeneratedFrontmatterData,
} from '../../../shared/utils/frontmatterSanitizer';
import {
	BATCH_DEFAULT_MAX_OUTPUT_TOKENS,
	callBatchLlm,
	extractJsonObject,
	getBatchEligibleProviders,
	getResolvedBatchAutoLlmInfo,
	isRateLimitError,
	resolveBatchProviderAndModel,
	splitFrontmatterAndBody,
	type ResolvedBatchLlmInfo,
} from './batchLlmHelper';
import { getParentFolder, resolveMoveTargetPath } from '../watch/folderMover';

export {
	getBatchEligibleProviders,
	getResolvedBatchAutoLlmInfo,
	isRateLimitError,
	resolveBatchProviderAndModel,
	splitFrontmatterAndBody,
	type ResolvedBatchLlmInfo,
};

/** 레시피 실행 결과 */
export interface RecipeExecutionResult {
	/** 생성된 변경 제안 (변경할 내용이 없으면 null) */
	proposed: BatchProposedChange | null;
	/** 변경 없음으로 건너뛴 사유 */
	skipReason?: string;
	/** 소모된 총 토큰 수 */
	tokensUsed: number;
}

/** 두 태그 배열이 내용상 동일한지 비교 */
function areTagsEqual(a: readonly string[], b: readonly string[]): boolean {
	if (a.length !== b.length) return false;
	return a.every((val, idx) => val === b[idx]);
}

/** 태그 병합 (대소문자 무시 중복 제거, 기존 태그 순서 보존) */
function mergeTagLists(existing: readonly string[], incoming: readonly string[]): string[] {
	const result: string[] = [];
	const seen = new Set<string>();
	for (const tag of [...existing, ...incoming]) {
		const cleaned = tag.trim().replace(/^#+/, '').trim();
		if (!cleaned) continue;
		const lower = cleaned.toLowerCase();
		if (seen.has(lower)) continue;
		seen.add(lower);
		result.push(cleaned);
	}
	return result;
}

/**
 * 본문 길이가 최소 글자 수 기준에 미달하는지 검사합니다.
 * 0 이하일 때는 빈 본문만 제외하여 짧은 노트도 사용자가 원하면 처리할 수 있도록 합니다.
 */
function isBodyTooShort(trimmedBody: string, minContentLength: number): boolean {
	if (minContentLength <= 0) {
		return trimmedBody.length === 0;
	}
	return trimmedBody.length < minContentLength;
}

/** 레시피 1: 프론트매터(tags, description) 생성 */
async function runFrontmatterRecipe(
	app: App,
	plugin: LuminaPlugin,
	file: TFile,
	options: BatchRecipeOptions,
	minContentLength: number,
	signal?: AbortSignal,
	overrideRawContent?: string,
): Promise<RecipeExecutionResult> {
	if (!options.generateTags && !options.generateDescription) {
		return { proposed: null, skipReason: 'no-fields-selected', tokensUsed: 0 };
	}

	const rawContent = overrideRawContent ?? (await app.vault.read(file));
	const { body } = splitFrontmatterAndBody(rawContent);
	const trimmedBody = body.trim();
	if (isBodyTooShort(trimmedBody, minContentLength)) {
		return { proposed: null, skipReason: 'too-short', tokensUsed: 0 };
	}

	const fm: Record<string, unknown> | undefined =
		app.metadataCache?.getFileCache(file)?.frontmatter;
	const beforeTags = normalizeFrontmatterTags(fm?.tags);
	const beforeDescription =
		typeof fm?.description === 'string' ? fm.description.trim() : '';

	if (options.fmMergeMode === 'empty-only') {
		const tagsDone = !options.generateTags || beforeTags.length > 0;
		const descDone = !options.generateDescription || beforeDescription.length > 0;
		if (tagsDone && descDone) {
			return { proposed: null, skipReason: 'already-filled', tokensUsed: 0 };
		}
	}

	const useStrictTags = Boolean(options.generateTags && options.strictVaultTags);
	const vaultTags = useStrictTags ? collectVaultTagVocabulary(app) : [];
	if (useStrictTags && vaultTags.length === 0 && !options.generateDescription) {
		return { proposed: null, skipReason: 'no-vault-tags', tokensUsed: 0 };
	}

	const strictTagBlock = useStrictTags ? buildStrictTagPromptBlock(vaultTags) : '';
	const prompt = `Analyze the following markdown document and return 1 to 3 relevant topic tags and a 1-sentence summary (description) in JSON format.
CRITICAL RULES:
1. Write the tags and description in the EXACT SAME LANGUAGE as the document content (e.g., Korean for Korean notes, English for English notes).
2. Tags MUST be specific, meaningful keywords/topics derived directly from the document content (without a leading "#").
3. NEVER copy placeholder strings such as "tag1", "tag2", "tag", "example", or template descriptions verbatim.
4. Output ONLY a valid JSON object matching this schema with no additional text or markdown fences:
{"tags": ["<specific topic from note>"], "description": "<1-sentence summary in the note's language>"}${strictTagBlock ? `\n\n${strictTagBlock}` : ''}

Document Title: ${file.basename}
Document Content:
${trimmedBody.substring(0, 3000)}`;

	const { text, tokensUsed } = await callBatchLlm(
		plugin,
		options,
		file.path,
		'Frontmatter',
		prompt,
		signal,
		BATCH_DEFAULT_MAX_OUTPUT_TOKENS,
		{
			responseFormat: FRONTMATTER_RESPONSE_FORMAT,
			reasoning: { effort: 'off' },
		},
	);

	const parsed = extractJsonObject(text);
	const sanitized = sanitizeGeneratedFrontmatterData(
		parsed,
		useStrictTags ? { allowedTags: vaultTags } : undefined,
	);
	if (!sanitized) {
		return { proposed: null, skipReason: 'empty-generation', tokensUsed };
	}

	let afterTags = [...beforeTags];
	let afterDescription = beforeDescription;

	if (options.generateTags && sanitized.tags.length > 0) {
		if (options.fmMergeMode === 'empty-only') {
			if (beforeTags.length === 0) {
				afterTags = sanitized.tags;
			}
		} else if (options.fmMergeMode === 'merge') {
			afterTags = mergeTagLists(beforeTags, sanitized.tags);
		} else {
			afterTags = sanitized.tags;
		}
	}

	if (options.generateDescription && sanitized.description) {
		if (options.fmMergeMode === 'overwrite' || !beforeDescription) {
			afterDescription = sanitized.description;
		}
	}

	const tagsChanged = !areTagsEqual(beforeTags, afterTags);
	const descChanged = beforeDescription !== afterDescription;

	if (!tagsChanged && !descChanged) {
		return { proposed: null, skipReason: 'no-changes', tokensUsed };
	}

	const summaryParts: string[] = [];
	if (tagsChanged) {
		const diffCount = afterTags.length - beforeTags.length;
		summaryParts.push(diffCount > 0 ? `+${diffCount} tags` : `${afterTags.length} tags`);
	}
	if (descChanged) {
		summaryParts.push('description');
	}

	return {
		proposed: {
			kind: 'frontmatter',
			beforeTags,
			afterTags,
			beforeDescription,
			afterDescription,
			summaryText: summaryParts.join(' · '),
		},
		tokensUsed,
	};
}

/** 레시피 2: 볼트 내 노트 제목·별칭 기반 자동 위키링크([[...]]) 연결 */
async function runAutoLinkRecipe(
	app: App,
	file: TFile,
	overrideRawContent?: string,
): Promise<RecipeExecutionResult> {
	const rawContent = overrideRawContent ?? (await app.vault.read(file));
	const { newContent, linksAdded } = calculateAutoLinks(app, file, rawContent);

	if (linksAdded === 0 || newContent === rawContent) {
		return { proposed: null, skipReason: 'no-links', tokensUsed: 0 };
	}

	return {
		proposed: {
			kind: 'content',
			beforeContent: rawContent,
			afterContent: newContent,
			summaryText: `+${linksAdded} link${linksAdded > 1 ? 's' : ''}`,
		},
		tokensUsed: 0,
	};
}

/** 레시피 3: 본문 최상단 요약 콜아웃(> [!summary]) 생성 */
async function runSummaryCalloutRecipe(
	app: App,
	plugin: LuminaPlugin,
	file: TFile,
	options: BatchRecipeOptions,
	skipIfAlreadyHasTarget: boolean,
	minContentLength: number,
	signal?: AbortSignal,
	overrideRawContent?: string,
): Promise<RecipeExecutionResult> {
	const rawContent = overrideRawContent ?? (await app.vault.read(file));
	const { frontmatterBlock, body } = splitFrontmatterAndBody(rawContent);
	const trimmedBody = body.trim();

	if (isBodyTooShort(trimmedBody, minContentLength)) {
		return { proposed: null, skipReason: 'too-short', tokensUsed: 0 };
	}

	if (skipIfAlreadyHasTarget && /^>\s*\[!summary\]/im.test(trimmedBody)) {
		return { proposed: null, skipReason: 'already-has-callout', tokensUsed: 0 };
	}

	const prompt = `Summarize the following markdown note in 2 to 3 concise sentences.
CRITICAL RULES:
1. Write the summary in the EXACT SAME LANGUAGE as the note content.
2. Output ONLY plain summary sentences (no markdown callout syntax, no heading, no preamble).

Document Title: ${file.basename}
Document Content:
${trimmedBody.substring(0, 4000)}`;

	const { text, tokensUsed } = await callBatchLlm(
		plugin,
		options,
		file.path,
		'Summary Callout',
		prompt,
		signal,
	);

	if (!text) {
		return { proposed: null, skipReason: 'empty-generation', tokensUsed };
	}

	const calloutTitle = options.calloutTitle.trim() || 'Summary';
	const quotedBody = text
		.split(/\r?\n/)
		.map((line) => line.trim())
		.filter((line) => line.length > 0)
		.map((line) => `> ${line}`)
		.join('\n');

	const calloutBlock = `> [!summary] ${calloutTitle}\n${quotedBody}`;
	const prefix = frontmatterBlock
		? frontmatterBlock.endsWith('\n')
			? frontmatterBlock
			: `${frontmatterBlock}\n`
		: '';
	const rest = body.replace(/^\s+/, '');
	const afterContent = rest ? `${prefix}${calloutBlock}\n\n${rest}` : `${prefix}${calloutBlock}\n`;

	return {
		proposed: {
			kind: 'content',
			beforeContent: rawContent,
			afterContent,
			summaryText: '+summary',
		},
		tokensUsed,
	};
}

/** 레시피 4: 사용자 지정 템플릿 변수 기반 커스텀 프롬프트 */
async function runCustomPromptRecipe(
	app: App,
	plugin: LuminaPlugin,
	file: TFile,
	options: BatchRecipeOptions,
	minContentLength: number,
	signal?: AbortSignal,
	overrideRawContent?: string,
): Promise<RecipeExecutionResult> {
	const template = options.customPrompt.trim();
	if (!template) {
		throw new Error('Custom prompt is empty.');
	}

	const rawContent = overrideRawContent ?? (await app.vault.read(file));
	const { frontmatterBlock, body } = splitFrontmatterAndBody(rawContent);
	const trimmedBody = body.trim();
	if (isBodyTooShort(trimmedBody, minContentLength)) {
		return { proposed: null, skipReason: 'too-short', tokensUsed: 0 };
	}

	const lastSlash = file.path.lastIndexOf('/');
	const folderName = lastSlash > 0 ? file.path.slice(0, lastSlash) : '/';
	const contentExcerpt = trimmedBody.substring(0, 6000);
	const fmText = frontmatterBlock.trim() || '(none)';

	const hasExplicitContentVar = /\{\{\s*content\s*\}\}/i.test(template);
	const templateVars: Record<string, string> = {
		title: file.basename,
		folder: folderName,
		frontmatter: fmText,
		content: contentExcerpt,
	};
	// 단일 패스 함수 치환으로 $, $& 등 특수 패턴 깨짐과 변수 간 교차 치환을 방지합니다.
	let renderedPrompt = template.replace(
		/\{\{\s*(title|folder|frontmatter|content)\s*\}\}/gi,
		(match, key: string) => templateVars[key.toLowerCase()] ?? match,
	);

	if (!hasExplicitContentVar) {
		renderedPrompt = `${renderedPrompt}\n\nNote Title: ${file.basename}\nDocument Content:\n${contentExcerpt}`;
	}

	const { text, tokensUsed } = await callBatchLlm(
		plugin,
		options,
		file.path,
		'Custom Prompt',
		renderedPrompt,
		signal,
		1800,
	);

	if (!text) {
		return { proposed: null, skipReason: 'empty-generation', tokensUsed };
	}

	if (options.customOutputMode === 'frontmatter-key') {
		const key = options.customFrontmatterKey.trim() || 'ai_summary';
		const fm: Record<string, unknown> | undefined =
			app.metadataCache?.getFileCache(file)?.frontmatter;
		const prevRaw = fm?.[key];
		const beforeCustomFmVal =
			prevRaw === undefined || prevRaw === null
				? ''
				: Array.isArray(prevRaw)
					? prevRaw.join(', ')
					: String(prevRaw);

		if (beforeCustomFmVal === text) {
			return { proposed: null, skipReason: 'no-changes', tokensUsed };
		}

		return {
			proposed: {
				kind: 'frontmatter',
				customFmKey: key,
				beforeCustomFmVal,
				afterCustomFmVal: text,
				summaryText: key,
			},
			tokensUsed,
		};
	}

	let afterContent: string;
	const prefix = frontmatterBlock
		? frontmatterBlock.endsWith('\n')
			? frontmatterBlock
			: `${frontmatterBlock}\n`
		: '';

	if (options.customOutputMode === 'prepend') {
		const rest = body.replace(/^\s+/, '');
		afterContent = rest ? `${prefix}${text}\n\n${rest}` : `${prefix}${text}\n`;
	} else if (options.customOutputMode === 'append') {
		const trimmedRaw = rawContent.replace(/\s+$/, '');
		afterContent = `${trimmedRaw}\n\n${text}\n`;
	} else {
		// replace
		afterContent = `${prefix}${text}\n`;
	}

	if (afterContent === rawContent) {
		return { proposed: null, skipReason: 'no-changes', tokensUsed };
	}

	return {
		proposed: {
			kind: 'content',
			beforeContent: rawContent,
			afterContent,
			summaryText: options.customOutputMode,
		},
		tokensUsed,
	};
}

/** 레시피 5: 볼트 내 폴더 이동 (고정 / 태그 매핑 / AI 화이트리스트 분류) */
async function runFolderMoveRecipe(
	app: App,
	plugin: LuminaPlugin,
	file: TFile,
	options: BatchRecipeOptions,
	minContentLength: number,
	excludedPaths: string[],
	signal?: AbortSignal,
): Promise<RecipeExecutionResult> {
	const moveConfig = options.moveConfig ?? {
		mode: 'fixed',
		fixedTargetFolder: '',
		tagMappings: [],
		aiCandidateFolders: [],
		fallbackFolder: '',
		conflictPolicy: 'rename-suffix',
		createFolderIfMissing: true,
	};

	const res = await resolveMoveTargetPath(app, plugin, file, moveConfig, {
		excludedPaths,
		providerId: options.providerId,
		modelId: options.modelId,
		minContentLength,
		signal,
	});

	if (!res.targetPath) {
		return {
			proposed: null,
			skipReason: res.skipReason ?? 'no-move',
			tokensUsed: res.tokensUsed,
		};
	}

	const destFolder = getParentFolder(res.targetPath) || '/';
	return {
		proposed: {
			kind: 'move',
			moveFromPath: file.path,
			moveToPath: res.targetPath,
			moveReason: res.reason,
			summaryText: `→ ${destFolder}`,
		},
		tokensUsed: res.tokensUsed,
	};
}

/**
 * 단일 파일에 대해 선택된 배치 레시피를 실행하고 변경 제안을 계산합니다.
 */
export async function executeRecipeForFile(
	app: App,
	plugin: LuminaPlugin,
	file: TFile,
	recipeId: BatchRecipeId,
	options: BatchRecipeOptions,
	config?: {
		skipIfAlreadyHasTarget?: boolean;
		minContentLength?: number;
		excludedPaths?: string[];
		/** 디스크 대신 전달받은 누적 본문을 기준으로 실행 (auto-stage 다중 레시피 합성용) */
		overrideRawContent?: string;
	},
	signal?: AbortSignal,
): Promise<RecipeExecutionResult> {
	const skipIfAlready = config?.skipIfAlreadyHasTarget ?? true;
	const minChars = config?.minContentLength ?? 50;
	const overrideRawContent = config?.overrideRawContent;

	switch (recipeId) {
		case 'frontmatter':
			return runFrontmatterRecipe(
				app,
				plugin,
				file,
				options,
				minChars,
				signal,
				overrideRawContent,
			);
		case 'autolink':
			return runAutoLinkRecipe(app, file, overrideRawContent);
		case 'summary-callout':
			return runSummaryCalloutRecipe(
				app,
				plugin,
				file,
				options,
				skipIfAlready,
				minChars,
				signal,
				overrideRawContent,
			);
		case 'custom-prompt':
			return runCustomPromptRecipe(
				app,
				plugin,
				file,
				options,
				minChars,
				signal,
				overrideRawContent,
			);
		case 'folder-move':
			return runFolderMoveRecipe(
				app,
				plugin,
				file,
				options,
				minChars,
				config?.excludedPaths ?? [],
				signal,
			);
	}
}
