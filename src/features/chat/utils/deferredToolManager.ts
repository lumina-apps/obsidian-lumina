/**
 * deferredToolManager.ts
 * 대규모 MCP 도구 바인딩 시 코어 도구와 메타 도구(검색/호출)만 상시 노출하고,
 * 나머지 내장/Pro/외부 MCP 도구 스키마는 지연 로딩하여 입력 토큰과 오호출률을 절감합니다.
 */

import { debugLogger } from '../../../shared/debugLogger';
import type { ToolDefinition } from '../../../shared/types/llm.types';

/** 지연 도구 메타 핸들러 식별자 (toolServerMap 키 값) */
export const DEFERRED_TOOLS_SERVER_ID = '__deferred_tools__';
/** 지연 도구 스키마 검색 메타 도구명 */
export const SEARCH_TOOLS_TOOL_NAME = 'lumina_search_tools';
/** 지연 도구 위임 실행 메타 도구명 */
export const CALL_DEFERRED_TOOL_NAME = 'lumina_call_tool';

/** 내장 MCP 로컬 서버 ID (McpManager와 동일) */
const LOCAL_MCP_CLIENT_ID = '__lumina_local__';

/** 전체 MCP 도구 수가 이 값 이하이면 지연 로딩을 발동하지 않고 원본을 그대로 노출 */
export const DEFERRED_TOOL_THRESHOLD = 18;
/** 외부 MCP 도구 총합이 이 값 이하이면 즉시 사용 가능하도록 코어에 포함 */
export const EXTERNAL_INLINE_MAX_TOOLS = 8;

/** 검색 결과 기본/최대 반환 수 */
const DEFAULT_SEARCH_LIMIT = 10;
const MAX_SEARCH_LIMIT = 20;

/** 상시 노출할 코어 내장 MCP 도구 목록 (쓰기 도구는 read 모드에서 collectMcpTools가 사전 제거) */
export const CORE_MCP_TOOL_NAMES: ReadonlySet<string> = new Set([
	// 읽기 코어
	'read_active_note',
	'read_note',
	'search_notes',
	'list_notes',
	'grep_search',
	'glob_files',
	'rag_search',
	'read_daily_note',
	'get_note_metadata',
	// 쓰기 코어 (edit 모드에서만 존재)
	'create_note',
	'append_to_note',
	'patch_note',
	'replace_note',
	'append_to_daily_note',
	'update_frontmatter',
]);

interface CategoryInfo {
	id: string;
	summary: string;
}

const CATEGORY_DEFS: Readonly<Record<string, CategoryInfo>> = {
	vault_structure: {
		id: 'vault_structure',
		summary: 'Note delete/move, folders, tags, links, attachments, metadata queries, daily note ranges',
	},
	tasks_and_editing: {
		id: 'tasks_and_editing',
		summary: 'Task listing/toggling and inserting content under markdown headings',
	},
	canvas_and_moc: {
		id: 'canvas_and_moc',
		summary: 'Obsidian Canvas creation, MOC generation, and automatic note linking',
	},
	ui_and_system: {
		id: 'ui_and_system',
		summary: 'Active editor context, opening notes, notices, and shell commands',
	},
	vault_health: {
		id: 'vault_health',
		summary: 'Vault health diagnostics, broken links, orphans, duplicate merge, tag normalization, semantic graph (Pro)',
	},
	batch_studio: {
		id: 'batch_studio',
		summary: 'Batch job execution, history listing, and rollback (Pro)',
	},
	capture_and_voice: {
		id: 'capture_and_voice',
		summary: 'Web/document/YouTube extraction, source capture, and voice transcription (Pro)',
	},
	deep_research: {
		id: 'deep_research',
		summary: 'Deep research planning, evidence collection, report finalization, and sessions (Pro)',
	},
	daily_ai: {
		id: 'daily_ai',
		summary: 'AI morning/evening daily briefings and weekly/monthly periodic rollups (Pro)',
	},
	external: {
		id: 'external',
		summary: 'Tools provided by connected external MCP servers',
	},
};

/** 내장 도구별 카테고리 매핑 */
const BUILTIN_TOOL_CATEGORY_ID: Readonly<Record<string, string>> = {
	delete_note: 'vault_structure',
	move_note: 'vault_structure',
	list_folders: 'vault_structure',
	list_tags: 'vault_structure',
	get_backlinks: 'vault_structure',
	get_outgoing_links: 'vault_structure',
	list_attachments: 'vault_structure',
	save_attachment: 'vault_structure',
	query_metadata: 'vault_structure',
	read_daily_notes_range: 'vault_structure',

	list_tasks: 'tasks_and_editing',
	toggle_task: 'tasks_and_editing',
	insert_under_heading: 'tasks_and_editing',

	create_canvas: 'canvas_and_moc',
	generate_moc: 'canvas_and_moc',
	auto_link_note: 'canvas_and_moc',

	get_editor_context: 'ui_and_system',
	open_note: 'ui_and_system',
	show_notice: 'ui_and_system',
	run_shell_command: 'ui_and_system',

	get_vault_health_summary: 'vault_health',
	query_vault_health_issues: 'vault_health',
	get_broken_link_candidates: 'vault_health',
	get_orphan_link_suggestions: 'vault_health',
	get_semantic_neighbors: 'vault_health',
	export_semantic_graph_canvas: 'vault_health',
	normalize_tag_group: 'vault_health',
	fix_broken_links: 'vault_health',
	merge_duplicate_notes: 'vault_health',

	queue_batch_job: 'batch_studio',
	list_batch_history: 'batch_studio',
	rollback_batch_run: 'batch_studio',

	extract_source_content: 'capture_and_voice',
	capture_sources_to_note: 'capture_and_voice',
	transcribe_audio_to_note: 'capture_and_voice',
	list_pending_voice_notes: 'capture_and_voice',

	plan_deep_research: 'deep_research',
	collect_research_evidence: 'deep_research',
	finalize_research_report: 'deep_research',
	run_deep_research: 'deep_research',
	list_research_sessions: 'deep_research',
	get_research_session: 'deep_research',

	run_daily_briefing: 'daily_ai',
	run_periodic_rollup: 'daily_ai',
};

/** 도구의 서버 ID와 이름을 기준으로 카테고리 정보를 반환합니다. */
function resolveToolCategory(toolName: string, serverId?: string): CategoryInfo {
	const mappedId = BUILTIN_TOOL_CATEGORY_ID[toolName];
	if (mappedId && CATEGORY_DEFS[mappedId]) {
		return CATEGORY_DEFS[mappedId];
	}
	if (serverId && serverId !== LOCAL_MCP_CLIENT_ID) {
		return CATEGORY_DEFS.external;
	}
	return CATEGORY_DEFS.vault_structure;
}

/** 외부 MCP 서버에서 제공된 도구인지 판별합니다. */
function isExternalToolServer(serverId: string | undefined): boolean {
	return Boolean(serverId && serverId !== LOCAL_MCP_CLIENT_ID);
}

/** 지연 도구 검색 및 실행에 사용하는 메타 도구 2종 정의를 반환합니다. */
export function getDeferredMetaToolDefinitions(): ToolDefinition[] {
	return [
		{
			name: SEARCH_TOOLS_TOOL_NAME,
			description:
				'Search deferred Obsidian/Pro/external MCP tools listed in <deferred_tools> and inspect their full inputSchema before calling them with lumina_call_tool.',
			inputSchema: {
				type: 'object',
				properties: {
					query: {
						type: 'string',
						description: 'Keywords matching tool names, purposes, or categories (e.g., "broken link", "canvas", "batch").',
					},
					category: {
						type: 'string',
						description: 'Optional exact category name from <deferred_tools> (e.g., "vault_health", "deep_research", "external").',
					},
					limit: {
						type: 'number',
						description: 'Maximum number of matching tool schemas to return (default 10, max 20).',
					},
				},
				required: [],
			},
		},
		{
			name: CALL_DEFERRED_TOOL_NAME,
			description:
				'Execute a deferred tool discovered via <deferred_tools> / lumina_search_tools. Always inspect the tool schema first if unsure about its arguments.',
			inputSchema: {
				type: 'object',
				properties: {
					name: {
						type: 'string',
						description: 'Exact name of the deferred tool to execute.',
					},
					arguments: {
						type: 'object',
						description: 'Arguments object matching the target tool inputSchema.',
					},
				},
				required: ['name'],
			},
		},
	];
}

export interface PartitionDeferredToolsResult {
	activeTools: ToolDefinition[];
	deferredToolsMap: Record<string, ToolDefinition>;
	catalogBlock: string;
	toolServerMap: Record<string, string>;
}

/** 지연 도구 목록을 카테고리별 결정적 요약 XML 블록으로 직렬화합니다. */
function buildDeferredCatalogBlock(
	deferredTools: readonly ToolDefinition[],
	toolServerMap: Record<string, string>,
): string {
	const grouped = new Map<string, { info: CategoryInfo; names: string[] }>();

	for (const tool of deferredTools) {
		const info = resolveToolCategory(tool.name, toolServerMap[tool.name]);
		const existing = grouped.get(info.id);
		if (existing) {
			existing.names.push(tool.name);
		} else {
			grouped.set(info.id, { info, names: [tool.name] });
		}
	}

	// 프롬프트 캐시 적중률 유지를 위해 카테고리 ID와 도구명을 알파벳순으로 정렬
	const sortedGroups = Array.from(grouped.values()).sort((a, b) =>
		a.info.id.localeCompare(b.info.id),
	);

	const lines: string[] = [
		'<deferred_tools>',
		`Additional tools are deferred to save context tokens. To use any tool below, call \`${SEARCH_TOOLS_TOOL_NAME}\` first to get its inputSchema, then call \`${CALL_DEFERRED_TOOL_NAME}\` with \`name\` and \`arguments\`.`,
	];

	for (const group of sortedGroups) {
		group.names.sort((a, b) => a.localeCompare(b));
		lines.push(`- ${group.info.id} (${group.info.summary}): ${group.names.join(', ')}`);
	}

	lines.push('</deferred_tools>');
	return lines.join('\n');
}

/**
 * MCP 도구 목록을 코어 상시 노출 도구와 지연 도구로 분리합니다.
 * - 전체 도구가 임계치 이하이면 지연 없이 원본을 그대로 반환합니다.
 * - 소규모 외부 MCP 서버 도구(<= EXTERNAL_INLINE_MAX_TOOLS)는 코어에 포함해 즉시 호출을 보장합니다.
 * - 반환되는 toolServerMap은 직접 호출 안전망을 위해 Core + Deferred 전체 매핑을 유지합니다.
 */
export function partitionDeferredTools(
	mcpTools: ToolDefinition[],
	toolServerMap: Record<string, string>,
): PartitionDeferredToolsResult {
	if (mcpTools.length <= DEFERRED_TOOL_THRESHOLD) {
		return {
			activeTools: mcpTools,
			deferredToolsMap: {},
			catalogBlock: '',
			toolServerMap,
		};
	}

	const externalCount = mcpTools.reduce(
		(acc, tool) => acc + (isExternalToolServer(toolServerMap[tool.name]) ? 1 : 0),
		0,
	);
	const inlineExternal = externalCount > 0 && externalCount <= EXTERNAL_INLINE_MAX_TOOLS;

	const coreTools: ToolDefinition[] = [];
	const deferredTools: ToolDefinition[] = [];
	const deferredToolsMap: Record<string, ToolDefinition> = {};

	for (const tool of mcpTools) {
		const isCore =
			CORE_MCP_TOOL_NAMES.has(tool.name) ||
			(inlineExternal && isExternalToolServer(toolServerMap[tool.name]));
		if (isCore) {
			coreTools.push(tool);
		} else {
			deferredTools.push(tool);
			deferredToolsMap[tool.name] = tool;
		}
	}

	if (deferredTools.length === 0) {
		return {
			activeTools: mcpTools,
			deferredToolsMap: {},
			catalogBlock: '',
			toolServerMap,
		};
	}

	const activeTools = [...coreTools, ...getDeferredMetaToolDefinitions()].sort((a, b) =>
		a.name.localeCompare(b.name),
	);

	// 직접 호출 안전망을 위해 기존 toolServerMap 전체 매핑을 유지하고 메타 도구 2종만 추가
	const nextToolServerMap: Record<string, string> = {
		...toolServerMap,
		[SEARCH_TOOLS_TOOL_NAME]: DEFERRED_TOOLS_SERVER_ID,
		[CALL_DEFERRED_TOOL_NAME]: DEFERRED_TOOLS_SERVER_ID,
	};

	const catalogBlock = buildDeferredCatalogBlock(deferredTools, toolServerMap);
	debugLogger.logMcp(
		'Deferred Tools',
		`지연 로딩 적용: Core ${coreTools.length}개 (+메타 2개) / Deferred ${deferredTools.length}개`,
		{
			coreCount: coreTools.length,
			deferredCount: deferredTools.length,
			inlineExternal,
			externalCount,
		},
	);

	return {
		activeTools,
		deferredToolsMap,
		catalogBlock,
		toolServerMap: nextToolServerMap,
	};
}

/** 검색 결과 limit 정규화 */
function clampSearchLimit(raw: unknown): number {
	const num = typeof raw === 'number' && Number.isFinite(raw) ? Math.floor(raw) : DEFAULT_SEARCH_LIMIT;
	return Math.max(1, Math.min(MAX_SEARCH_LIMIT, num));
}

/**
 * `lumina_search_tools` 실행기.
 * deferredToolsMap에서 키워드/카테고리로 검색하고 일치하는 도구의 전체 inputSchema를 반환합니다.
 */
export function executeSearchDeferredTools(
	args: Record<string, unknown>,
	deferredToolsMap: Record<string, ToolDefinition>,
	toolServerMap?: Record<string, string>,
): string {
	const allDeferred = Object.values(deferredToolsMap).sort((a, b) =>
		a.name.localeCompare(b.name),
	);
	if (allDeferred.length === 0) {
		return 'No deferred tools are currently available.';
	}

	const rawQuery = typeof args.query === 'string' ? args.query.trim().toLowerCase() : '';
	const rawCategory = typeof args.category === 'string' ? args.category.trim().toLowerCase() : '';
	const limit = clampSearchLimit(args.limit);

	const queryTokens = rawQuery
		? rawQuery.split(/\s+/).filter(Boolean)
		: [];

	const scored: Array<{ tool: ToolDefinition; category: CategoryInfo; score: number }> = [];

	for (const tool of allDeferred) {
		const category = resolveToolCategory(tool.name, toolServerMap?.[tool.name]);
		if (rawCategory && category.id.toLowerCase() !== rawCategory) {
			continue;
		}

		if (queryTokens.length === 0) {
			scored.push({ tool, category, score: 1 });
			continue;
		}

		const nameLower = tool.name.toLowerCase();
		const descLower = (tool.description ?? '').toLowerCase();
		const catWords = `${category.id} ${category.summary}`.toLowerCase().split(/[^a-z0-9_]+/).filter(Boolean);
		let score = 0;

		for (const token of queryTokens) {
			if (nameLower === token) {
				score += 10;
			} else if (nameLower.includes(token)) {
				score += 5;
			}
			if (descLower.includes(token)) {
				score += 2;
			}
			if (catWords.includes(token) || category.id.toLowerCase().includes(token)) {
				score += 1.5;
			}
		}

		if (score > 0) {
			scored.push({ tool, category, score });
		}
	}

	if (scored.length === 0) {
		const availableCategories = Array.from(
			new Set(allDeferred.map((t) => resolveToolCategory(t.name, toolServerMap?.[t.name]).id)),
		).sort((a, b) => a.localeCompare(b));
		return [
			`No deferred tools matched (query="${rawQuery}", category="${rawCategory}").`,
			`Available categories: ${availableCategories.join(', ')}`,
			`Available tools: ${allDeferred.map((t) => t.name).join(', ')}`,
		].join('\n');
	}

	scored.sort((a, b) => b.score - a.score || a.tool.name.localeCompare(b.tool.name));
	const selected = scored.slice(0, limit);

	const header = `Found ${scored.length} deferred tool(s)${scored.length > selected.length ? ` (showing top ${selected.length})` : ''}. Call them via \`${CALL_DEFERRED_TOOL_NAME}\` with { "name": "<tool>", "arguments": { ... } }:\n`;
	const formatted = selected.map(({ tool, category }) =>
		JSON.stringify({
			name: tool.name,
			category: category.id,
			description: tool.description,
			inputSchema: tool.inputSchema,
		}),
	);
	return `${header}\n${formatted.join('\n')}`;
}

export type ResolveDeferredCallResult =
	| { ok: true; targetName: string; targetArgs: Record<string, unknown> }
	| { ok: false; error: string };

/** plain object 여부를 판별합니다. */
function isPlainObject(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * `lumina_call_tool` 요청 인자를 검증하고 실제 실행 대상 도구명과 인자 객체를 추출합니다.
 * - 자기 자신(메타 도구) 재귀 호출은 차단합니다.
 * - deferredToolsMap에 있거나, 실수로 감싼 기존 일반 도구(toolServerMap 내 비메타 도구)인 경우만 허용합니다.
 */
export function resolveDeferredCallRequest(
	args: Record<string, unknown>,
	deferredToolsMap: Record<string, ToolDefinition>,
	toolServerMap?: Record<string, string>,
): ResolveDeferredCallResult {
	const targetName = typeof args.name === 'string' ? args.name.trim() : '';
	if (!targetName) {
		return { ok: false, error: 'Missing required argument: "name".' };
	}

	if (targetName === SEARCH_TOOLS_TOOL_NAME || targetName === CALL_DEFERRED_TOOL_NAME) {
		return {
			ok: false,
			error: `Recursive invocation of meta tool "${targetName}" is not allowed.`,
		};
	}

	const inDeferred = Boolean(deferredToolsMap[targetName]);
	const fallbackServerId = toolServerMap?.[targetName];
	const inNonMetaServerMap = Boolean(
		fallbackServerId && fallbackServerId !== DEFERRED_TOOLS_SERVER_ID,
	);

	if (!inDeferred && !inNonMetaServerMap) {
		return {
			ok: false,
			error: `Deferred tool "${targetName}" is not available or not allowed in the current mode. Call \`${SEARCH_TOOLS_TOOL_NAME}\` to inspect available tools.`,
		};
	}

	const rawArgs = args.arguments;
	let targetArgs: Record<string, unknown> = {};
	if (rawArgs === undefined || rawArgs === null) {
		targetArgs = {};
	} else if (isPlainObject(rawArgs)) {
		targetArgs = { ...rawArgs };
	} else if (typeof rawArgs === 'string') {
		const trimmed = rawArgs.trim();
		if (!trimmed) {
			targetArgs = {};
		} else {
			try {
				const parsed: unknown = JSON.parse(trimmed);
				if (!isPlainObject(parsed)) {
					return { ok: false, error: 'Argument "arguments" must be a JSON object.' };
				}
				targetArgs = parsed;
			} catch {
				return { ok: false, error: 'Invalid JSON string passed in "arguments".' };
			}
		}
	} else {
		return { ok: false, error: 'Argument "arguments" must be an object.' };
	}

	return { ok: true, targetName, targetArgs };
}
