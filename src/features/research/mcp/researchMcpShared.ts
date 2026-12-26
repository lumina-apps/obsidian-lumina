/**
 * researchMcpShared.ts
 *
 * Deep Research Pro MCP 핸들러 공용 검증·보안·리소스 해석·응답 직렬화 유틸리티.
 */

import { createProvider, isLocalProvider } from '../../../core/llm-providers';
import { getStringOptArg } from '../../../core/mcp/server/handlerHelpers';
import { registerProToolCleanup } from '../../../core/mcp/server/handlerRegistry';
import { isProtectedWritePath } from '../../../core/mcp/server/handlers/utils/writeHandlerUtils';
import type { PathGuard } from '../../../core/mcp/server/pathGuard';
import type { ToolArguments, ToolHandlerContext, ToolResult } from '../../../core/mcp/server/toolTypes';
import type LuminaPlugin from '../../../main';
import type { ILLMProvider } from '../../../shared/types/llm.types';
import type {
	DeepResearchPreferences,
	ResearchDepth,
	ResearchEvidenceItem,
	ResearchScope,
	ResearchTemplateId,
} from '../../../shared/types/research.types';
import type { LLMProviderConfig } from '../../../shared/types/settings.types';
import { isSensitiveConfigPath } from '../../../shared/utils/exclusions';
import { sanitizeFilePath } from '../../../shared/utils/fileUtils';
import { findSupportedProvider } from '../../../shared/utils/modelUtils';
import { isWebSearchProviderConfigured } from '../../../shared/utils/webSearchConfig';
import {
	resolveAllowedPathsForFolder,
	type ResearchRerankerConfig,
} from '../engine/researchCollector';
import {
	resolveDeepResearchPreferences,
	resolveResearchLlmProviderAndModel,
} from '../researchPreferences';
import { loadCustomResearchTemplate } from '../templates/researchTemplates';

/** 허용 검색 범위 집합 */
export const VALID_RESEARCH_SCOPES: ReadonlySet<ResearchScope> = new Set([
	'vault',
	'vault-web',
	'web',
]);

/** 허용 리서치 깊이 집합 */
export const VALID_RESEARCH_DEPTHS: ReadonlySet<ResearchDepth> = new Set([
	'quick',
	'standard',
	'deep',
]);

/** 허용 보고서 템플릿 집합 */
export const VALID_RESEARCH_TEMPLATES: ReadonlySet<ResearchTemplateId> = new Set([
	'briefing',
	'comprehensive',
	'comparison',
	'literature-review',
	'decision-memo',
	'custom',
]);

/** 입력 크기·시간 예산 제한 상수 */
export const MAX_TOPIC_CHARS = 1000;
export const MAX_CUSTOM_INSTRUCTIONS_CHARS = 2000;
export const MAX_MANUAL_SUBQUESTIONS = 8;
export const MAX_DRAFT_MARKDOWN_CHARS = 200_000;
export const REMOTE_DEFAULT_MAX_DURATION_MS = 45_000;
export const MIN_MAX_DURATION_MS = 10_000;
export const MAX_MAX_DURATION_MS = 600_000;
export const SYNTHESIS_RESERVE_MS = 15_000;
export const MIN_RESPONSE_MAX_CHARS = 1000;
export const MAX_RESPONSE_MAX_CHARS = 80_000;

/** MCP 근거 응답 항목 구조 */
export interface McpEvidenceResponseItem {
	id: string;
	sourceType: ResearchEvidenceItem['sourceType'];
	title: string;
	path?: string;
	url?: string;
	domain?: string;
	score?: number;
	mtime?: number;
	extractStatus: ResearchEvidenceItem['extractStatus'];
	subQuestionIds: string[];
	selected: boolean;
	snippet: string;
	content?: string;
	/** 웹 출처 프롬프트 인젝션 주의 플래그 */
	untrusted?: boolean;
	truncated?: boolean;
}

/** 활성 MCP 리서치 실행 슬롯 (동시 1건 제한) */
let activeMcpResearchAbort: AbortController | null = null;

function abortActiveMcpResearch(): void {
	activeMcpResearchAbort?.abort();
	activeMcpResearchAbort = null;
}

// 플러그인 언로드 시 진행 중인 헤드리스 MCP 리서치 자동 중단
registerProToolCleanup(abortActiveMcpResearch);

/** 테스트 격리용 활성 실행 슬롯 초기화 */
export function resetMcpResearchRunSlotForTests(): void {
	abortActiveMcpResearch();
}

/** 오류 ToolResult를 간결하게 생성합니다. */
export function mcpErrorResult(message: string): ToolResult {
	return {
		isError: true,
		content: [{ type: 'text', text: message }],
	};
}

/** JSON 직렬화 성공 ToolResult를 생성합니다. */
export function mcpJsonResult(payload: unknown): ToolResult {
	return {
		content: [{ type: 'text', text: JSON.stringify(payload, null, 2) }],
	};
}

/** MCP 전용 리서치 세션 ID 생성 */
export function createMcpSessionId(): string {
	return `rs_mcp_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
}

/** 활성 MCP 리서치 실행 슬롯 획득 결과 */
export interface McpResearchRunSlot {
	controller: AbortController;
	release: () => void;
}

/**
 * 헤드리스 MCP 리서치 동시 실행 슬롯(최대 1건)을 획득합니다.
 * 외부 AbortSignal과 연동하며, 종료 시 반드시 `release()`를 호출해야 합니다.
 */
export function acquireMcpResearchRunSlot(
	externalSignal?: AbortSignal,
): { ok: true; slot: McpResearchRunSlot } | { ok: false; errorResult: ToolResult } {
	if (activeMcpResearchAbort) {
		return {
			ok: false,
			errorResult: mcpErrorResult(
				'Another Deep Research MCP run is already in progress. Wait for it to finish or cancel it first.',
			),
		};
	}
	const controller = new AbortController();
	activeMcpResearchAbort = controller;

	const onExternalAbort = () => controller.abort();
	if (externalSignal) {
		if (externalSignal.aborted) {
			controller.abort();
		} else {
			externalSignal.addEventListener('abort', onExternalAbort, { once: true });
		}
	}

	let released = false;
	const release = () => {
		if (released) return;
		released = true;
		if (externalSignal) {
			externalSignal.removeEventListener('abort', onExternalAbort);
		}
		if (activeMcpResearchAbort === controller) {
			activeMcpResearchAbort = null;
		}
	};

	return { ok: true, slot: { controller, release } };
}

/**
 * 인자의 `maxDurationMs`를 정규화하고, 미지정 시 `remote` 경로에만 기본 안전 예산을 부여합니다.
 */
export function resolveMaxDurationMs(
	rawValue: unknown,
	origin?: 'local' | 'remote',
): number | undefined {
	if (typeof rawValue === 'number' && Number.isFinite(rawValue)) {
		return Math.max(MIN_MAX_DURATION_MS, Math.min(MAX_MAX_DURATION_MS, Math.round(rawValue)));
	}
	if (typeof rawValue === 'string' && rawValue.trim() !== '') {
		const parsed = Number(rawValue);
		if (Number.isFinite(parsed)) {
			return Math.max(MIN_MAX_DURATION_MS, Math.min(MAX_MAX_DURATION_MS, Math.round(parsed)));
		}
	}
	return origin === 'remote' ? REMOTE_DEFAULT_MAX_DURATION_MS : undefined;
}

/** 응답 최대 글자 수를 안전 범위로 클램프합니다. */
export function resolveResponseMaxChars(rawValue: unknown, limitRead: number): number {
	const fallback = Math.max(MIN_RESPONSE_MAX_CHARS, Math.min(MAX_RESPONSE_MAX_CHARS, limitRead || 20_000));
	if (typeof rawValue === 'number' && Number.isFinite(rawValue)) {
		return Math.max(MIN_RESPONSE_MAX_CHARS, Math.min(MAX_RESPONSE_MAX_CHARS, Math.round(rawValue)));
	}
	return fallback;
}

/** 원문 경로에 상위 디렉터리 순회(`..`) 세그먼트가 포함되었는지 검사합니다. */
function hasParentTraversalSegment(rawPath: string): boolean {
	return rawPath
		.trim()
		.replace(/\\/g, '/')
		.split('/')
		.some((segment) => segment === '..');
}

/**
 * 에이전트 경로 정책에 따라 볼트 검색 허용 경로 목록과 사후 필터 콜백을 계산합니다.
 */
export function resolveAgentVaultScope(
	args: ToolArguments,
	ctx: ToolHandlerContext,
	pathGuard: PathGuard,
):
	| {
			ok: true;
			allowedPaths: string[] | null;
			filterVaultPath: (path: string) => boolean;
			/** 명시된 `folderPath` 인자에서 정규화된 볼트 상대 폴더 경로 */
			folderPath?: string;
	  }
	| { ok: false; errorResult: ToolResult } {
	const app = ctx.plugin.app;
	const configDir = app?.vault?.configDir;
	const filterVaultPath = (path: string): boolean => pathGuard.isAgentPathAllowed(path, ctx.plugin);

	const rawAllowedPaths = args.allowedPaths;
	if (rawAllowedPaths !== undefined) {
		if (!Array.isArray(rawAllowedPaths)) {
			return {
				ok: false,
				errorResult: mcpErrorResult('"allowedPaths" must be an array of vault-relative paths.'),
			};
		}
		const normalizedAllowed: string[] = [];
		const seen = new Set<string>();
		for (const entry of rawAllowedPaths) {
			if (typeof entry !== 'string') continue;
			const trimmed = entry.trim();
			if (!trimmed) continue;
			if (hasParentTraversalSegment(trimmed)) {
				return {
					ok: false,
					errorResult: mcpErrorResult(`Access to path in "allowedPaths" is not allowed: ${trimmed}`),
				};
			}
			const clean = sanitizeFilePath(trimmed, false, app);
			if (!clean || isSensitiveConfigPath(clean, configDir) || !filterVaultPath(clean)) {
				return {
					ok: false,
					errorResult: mcpErrorResult(`Access to path in "allowedPaths" is not allowed: ${trimmed}`),
				};
			}
			if (!seen.has(clean)) {
				seen.add(clean);
				normalizedAllowed.push(clean);
			}
		}
		if (normalizedAllowed.length === 0) {
			return {
				ok: false,
				errorResult: mcpErrorResult('"allowedPaths" must contain at least one allowed vault path.'),
			};
		}
		return { ok: true, allowedPaths: normalizedAllowed, filterVaultPath };
	}

	const rawFolderPath = getStringOptArg(args, 'folderPath')?.trim();
	if (rawFolderPath) {
		if (hasParentTraversalSegment(rawFolderPath)) {
			return {
				ok: false,
				errorResult: mcpErrorResult(`Invalid or protected "folderPath": ${rawFolderPath}`),
			};
		}
		const cleanFolder = sanitizeFilePath(rawFolderPath, false, app);
		if (!cleanFolder || isSensitiveConfigPath(cleanFolder, configDir)) {
			return {
				ok: false,
				errorResult: mcpErrorResult(`Invalid or protected "folderPath": ${rawFolderPath}`),
			};
		}
		const probePath = `${cleanFolder}/research-probe.md`;
		if (isSensitiveConfigPath(probePath, configDir) || !filterVaultPath(probePath)) {
			return {
				ok: false,
				errorResult: mcpErrorResult(`Access to "folderPath" is not allowed: ${rawFolderPath}`),
			};
		}
		const folderPaths = resolveAllowedPathsForFolder(app, cleanFolder).filter(filterVaultPath);
		return { ok: true, allowedPaths: folderPaths, filterVaultPath, folderPath: cleanFolder };
	}

	// 명시 범위가 없어도 인덱서에 차단 경로가 섞여 있으면 허용 경로만 사전 추출
	const chunks = ctx.plugin.indexer?.indexedParentChunks;
	if (chunks && chunks.length > 0) {
		const allowCache = new Map<string, boolean>();
		const allowedSet = new Set<string>();
		let hasDisallowed = false;
		for (const chunk of chunks) {
			let allowed = allowCache.get(chunk.path);
			if (allowed === undefined) {
				allowed = filterVaultPath(chunk.path);
				allowCache.set(chunk.path, allowed);
			}
			if (allowed) {
				allowedSet.add(chunk.path);
			} else {
				hasDisallowed = true;
			}
		}
		if (hasDisallowed) {
			return { ok: true, allowedPaths: Array.from(allowedSet), filterVaultPath };
		}
	}

	return { ok: true, allowedPaths: null, filterVaultPath };
}

/**
 * 저장 대상 폴더의 경로 정규화 및 보안 가드(`isProtectedWritePath`, `pathGuard`)를 검증합니다.
 */
export function validateMcpTargetFolder(
	rawFolder: string | undefined,
	dryRun: boolean,
	ctx: ToolHandlerContext,
	pathGuard: PathGuard,
): { ok: true; targetFolder: string } | { ok: false; errorResult: ToolResult } {
	const app = ctx.plugin.app;
	const trimmed = rawFolder?.trim() ?? '';
	let targetFolder = '';
	if (trimmed !== '' && trimmed !== '/' && trimmed !== '.') {
		if (hasParentTraversalSegment(trimmed)) {
			return {
				ok: false,
				errorResult: mcpErrorResult(`Invalid target folder path (parent traversal is not allowed): ${trimmed}`),
			};
		}
		targetFolder = sanitizeFilePath(trimmed, false, app);
		if (!targetFolder || targetFolder === '/' || targetFolder === '.') {
			return {
				ok: false,
				errorResult: mcpErrorResult(`Invalid target folder path: ${trimmed}`),
			};
		}
	}
	const probePath = targetFolder ? `${targetFolder}/research-probe.md` : 'research-probe.md';
	if (
		isProtectedWritePath(probePath, app) ||
		(!dryRun && !pathGuard.isAgentPathAllowed(probePath, ctx.plugin))
	) {
		return {
			ok: false,
			errorResult: mcpErrorResult(
				`Target folder is protected or excluded by path settings: ${targetFolder || '(root)'}`,
			),
		};
	}
	return { ok: true, targetFolder };
}

/**
 * 커스텀 리서치 템플릿 경로 보안 검증 및 파일 로드를 수행합니다.
 */
export async function resolveMcpCustomTemplate(
	templateId: ResearchTemplateId,
	rawCustomTemplatePath: string | undefined,
	prefs: Required<DeepResearchPreferences>,
	ctx: ToolHandlerContext,
	pathGuard: PathGuard,
): Promise<{ ok: true; content?: string; normalizedPath?: string } | { ok: false; errorResult: ToolResult }> {
	if (templateId !== 'custom') {
		return { ok: true, content: undefined, normalizedPath: undefined };
	}
	const rawPath = (rawCustomTemplatePath?.trim() || prefs.customTemplatePath || '').trim();
	if (!rawPath) {
		return {
			ok: false,
			errorResult: mcpErrorResult('"customTemplatePath" is required when templateId is "custom".'),
		};
	}
	if (hasParentTraversalSegment(rawPath)) {
		return {
			ok: false,
			errorResult: mcpErrorResult(`Access to custom template path is not allowed: ${rawPath}`),
		};
	}
	const app = ctx.plugin.app;
	const validatedPath = sanitizeFilePath(rawPath, true, app);
	if (
		!validatedPath ||
		isSensitiveConfigPath(validatedPath, app?.vault?.configDir) ||
		!pathGuard.isAgentPathAllowed(validatedPath, ctx.plugin)
	) {
		return {
			ok: false,
			errorResult: mcpErrorResult(`Access to custom template path is not allowed: ${rawPath}`),
		};
	}
	const loaded = await loadCustomResearchTemplate(app, validatedPath);
	if (loaded.error) {
		return {
			ok: false,
			errorResult: mcpErrorResult(`Custom template could not be loaded (${loaded.error}): ${validatedPath}`),
		};
	}
	return { ok: true, content: loaded.content, normalizedPath: validatedPath };
}

/**
 * 현재 설정에서 웹 검색 프로바이더가 활성화·연결되어 있는지 확인합니다.
 */
export function isMcpWebSearchReady(ctx: ToolHandlerContext): boolean {
	const ws = ctx.plugin.settings?.webSearch;
	const activeWeb = ws?.enabled
		? ws.providers.find((p) => p.type === ws.activeProviderId)
		: undefined;
	return Boolean(ws?.enabled && isWebSearchProviderConfigured(activeWeb));
}

/**
 * Notice를 띄우지 않고 MCP 전용 LLM 프로바이더와 모델 ID를 해석합니다.
 */
export function resolveMcpLlm(
	ctx: ToolHandlerContext,
): { provider: ILLMProvider; modelId: string; isLocal: boolean } | null {
	const prefs = resolveDeepResearchPreferences(ctx.plugin.settings);
	const resolved = resolveResearchLlmProviderAndModel(ctx.plugin, prefs);
	if (!resolved) return null;
	return {
		provider: createProvider(resolved.providerConfig),
		modelId: resolved.modelId,
		isLocal: isLocalProvider(resolved.providerConfig.type, resolved.providerConfig.baseUrl),
	};
}

/**
 * 설정된 리랭커 프로바이더/모델이 현재 플랫폼에서 지원되면 반환합니다.
 */
export function resolveMcpReranker(ctx: ToolHandlerContext): ResearchRerankerConfig | undefined {
	const connections = ctx.plugin.settings?.connections;
	if (!connections?.rerankerProviderId || !connections?.rerankerModelId) {
		return undefined;
	}
	const providerConfig: LLMProviderConfig | undefined = findSupportedProvider(
		connections.providers,
		connections.rerankerProviderId,
	);
	if (!providerConfig) return undefined;
	return { providerConfig, modelId: connections.rerankerModelId };
}

/**
 * 근거 배열에 `pathGuard` 사후 재필터링, 웹 출처 `untrusted: true` 태깅,
 * 응답 본문 크기 상한 절단을 적용합니다.
 */
export function formatEvidenceItemsForMcp(
	items: readonly ResearchEvidenceItem[],
	options: {
		includeContent: 'snippet' | 'full';
		maxChars: number;
		pathGuard: PathGuard;
		plugin: LuminaPlugin;
	},
): { formatted: McpEvidenceResponseItem[]; filteredOutVaultCount: number } {
	let filteredOutVaultCount = 0;
	const allowedItems: ResearchEvidenceItem[] = [];
	for (const item of items) {
		if (item.sourceType === 'vault') {
			if (!item.path || !options.pathGuard.isAgentPathAllowed(item.path, options.plugin)) {
				filteredOutVaultCount++;
				continue;
			}
		}
		allowedItems.push(item);
	}

	const perItemBudget = allowedItems.length > 0
		? Math.max(200, Math.floor(options.maxChars / allowedItems.length))
		: options.maxChars;

	const formatted: McpEvidenceResponseItem[] = allowedItems.map((item) => {
		const base: McpEvidenceResponseItem = {
			id: item.id,
			sourceType: item.sourceType,
			title: item.title,
			...(item.path ? { path: item.path } : {}),
			...(item.url ? { url: item.url } : {}),
			...(item.domain ? { domain: item.domain } : {}),
			...(typeof item.score === 'number' ? { score: item.score } : {}),
			...(typeof item.mtime === 'number' ? { mtime: item.mtime } : {}),
			extractStatus: item.extractStatus,
			subQuestionIds: [...item.subQuestionIds],
			selected: item.selected,
			snippet: item.snippet.length > 500 ? `${item.snippet.slice(0, 500)}…` : item.snippet,
			...(item.sourceType === 'web' ? { untrusted: true } : {}),
		};

		if (options.includeContent === 'full') {
			if (item.content.length > perItemBudget) {
				base.content = `${item.content.slice(0, perItemBudget)}…`;
				base.truncated = true;
			} else {
				base.content = item.content;
			}
		}
		return base;
	});

	return { formatted, filteredOutVaultCount };
}

/**
 * `scope` 인자를 검증하고 기본값을 반환합니다.
 */
export function parseScopeArg(
	args: ToolArguments,
	fallback: ResearchScope,
): { ok: true; scope: ResearchScope } | { ok: false; errorResult: ToolResult } {
	const raw = getStringOptArg(args, 'scope')?.trim() || fallback;
	if (!VALID_RESEARCH_SCOPES.has(raw as ResearchScope)) {
		return {
			ok: false,
			errorResult: mcpErrorResult('Invalid "scope". Expected one of: vault, vault-web, web.'),
		};
	}
	return { ok: true, scope: raw as ResearchScope };
}

/**
 * `depth` 인자를 검증하고 기본값을 반환합니다.
 */
export function parseDepthArg(
	args: ToolArguments,
	fallback: ResearchDepth,
): { ok: true; depth: ResearchDepth } | { ok: false; errorResult: ToolResult } {
	const raw = getStringOptArg(args, 'depth')?.trim() || fallback;
	if (!VALID_RESEARCH_DEPTHS.has(raw as ResearchDepth)) {
		return {
			ok: false,
			errorResult: mcpErrorResult('Invalid "depth". Expected one of: quick, standard, deep.'),
		};
	}
	return { ok: true, depth: raw as ResearchDepth };
}

/**
 * `templateId` 인자를 검증하고 기본값을 반환합니다.
 */
export function parseTemplateIdArg(
	args: ToolArguments,
	fallback: ResearchTemplateId,
): { ok: true; templateId: ResearchTemplateId } | { ok: false; errorResult: ToolResult } {
	const raw = getStringOptArg(args, 'templateId')?.trim() || fallback;
	if (!VALID_RESEARCH_TEMPLATES.has(raw as ResearchTemplateId)) {
		return {
			ok: false,
			errorResult: mcpErrorResult(
				'Invalid "templateId". Expected one of: briefing, comprehensive, comparison, literature-review, decision-memo, custom.',
			),
		};
	}
	return { ok: true, templateId: raw as ResearchTemplateId };
}

/**
 * `topic` 인자를 검증합니다.
 */
export function parseTopicArg(
	args: ToolArguments,
): { ok: true; topic: string } | { ok: false; errorResult: ToolResult } {
	const topic = getStringOptArg(args, 'topic')?.trim() ?? '';
	if (!topic) {
		return {
			ok: false,
			errorResult: mcpErrorResult('"topic" must be a non-empty string.'),
		};
	}
	if (topic.length > MAX_TOPIC_CHARS) {
		return {
			ok: false,
			errorResult: mcpErrorResult(`"topic" exceeds maximum length (${MAX_TOPIC_CHARS} characters).`),
		};
	}
	return { ok: true, topic };
}

/**
 * `customInstructions` 인자를 검증합니다.
 */
export function parseCustomInstructionsArg(
	args: ToolArguments,
): { ok: true; customInstructions?: string } | { ok: false; errorResult: ToolResult } {
	const raw = getStringOptArg(args, 'customInstructions')?.trim();
	if (!raw) return { ok: true, customInstructions: undefined };
	if (raw.length > MAX_CUSTOM_INSTRUCTIONS_CHARS) {
		return {
			ok: false,
			errorResult: mcpErrorResult(
				`"customInstructions" exceeds maximum length (${MAX_CUSTOM_INSTRUCTIONS_CHARS} characters).`,
			),
		};
	}
	return { ok: true, customInstructions: raw };
}
