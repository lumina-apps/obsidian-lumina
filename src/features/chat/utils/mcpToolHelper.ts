/**
 * MCP 툴 수집 및 프롬프트 주입 헬퍼.
 */

import { debugLogger } from '../../../shared/debugLogger';
import { buildTextToolPrompt } from './textToolParser';
import type { ChatMessage, ToolDefinition } from '../../../shared/types/llm.types';
import type { McpTool } from '../../../core/mcp/mcpClient';
import { isDangerousTool } from '../../../shared/utils/mcpUtils';
import { WEB_SEARCH_TOOL_NAME } from '../../web-search/webSearchTool';

/** 툴 description 최대 길이 (스키마 토큰 오버헤드 절감용) */
const MAX_TOOL_DESCRIPTION_CHARS = 500;
/** JSON Schema에서 제거 가능한 불필요 메타데이터 키 목록 */
const STRIPPABLE_SCHEMA_META_KEYS = new Set([
	'$schema',
	'$id',
	'title',
	'examples',
]);

/** 툴 설명의 연속 공백/개행을 정리하고 최대 길이로 축약합니다. */
function compactToolDescription(description: string): string {
	const normalized = description.replace(/\s+/g, ' ').trim();
	if (normalized.length <= MAX_TOOL_DESCRIPTION_CHARS) {
		return normalized;
	}
	return `${normalized.slice(0, MAX_TOOL_DESCRIPTION_CHARS - 3).trimEnd()}...`;
}

/**
 * JSON Schema 노드를 재귀 순회하며 불필요한 메타 키를 제거합니다.
 * 단, `properties` 맵 내부의 실제 인자 이름(예: `title`)은 보존하고 각 인자 스키마 객체 내부만 정리합니다.
 */
function sanitizeSchemaNode(value: unknown): unknown {
	if (Array.isArray(value)) {
		return value.map((item) => sanitizeSchemaNode(item));
	}
	if (!value || typeof value !== 'object') {
		return value;
	}
	const result: Record<string, unknown> = {};
	for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
		if (STRIPPABLE_SCHEMA_META_KEYS.has(key)) {
			continue;
		}
		// boolean 메타(additionalProperties: false/true)만 제거하고 객체형 값 스키마(Record/Map)는 보존
		if (key === 'additionalProperties' && typeof entry === 'boolean') {
			continue;
		}
		if (key === 'properties' && entry && typeof entry === 'object' && !Array.isArray(entry)) {
			const sanitizedProps: Record<string, unknown> = {};
			for (const [propName, propSchema] of Object.entries(entry as Record<string, unknown>)) {
				sanitizedProps[propName] = sanitizeSchemaNode(propSchema);
			}
			result[key] = sanitizedProps;
			continue;
		}
		result[key] = sanitizeSchemaNode(entry);
	}
	return result;
}

/** MCP 툴 목록 수집 및 toolServerMap 구성 */
export function collectMcpTools(params: {
	agentEnabled: boolean;
	clientToolsEnabled: boolean;
	mcpManager: { getAllTools(): McpTool[] } | null;
	agentExecutionMode: 'read' | 'edit';
}): {
	mcpTools: ToolDefinition[];
	toolServerMap: Record<string, string>;
} {
	const { agentEnabled, clientToolsEnabled, mcpManager, agentExecutionMode } = params;
	const mcpTools: ToolDefinition[] = [];
	const toolServerMap: Record<string, string> = {};

	if (!agentEnabled || !mcpManager || !clientToolsEnabled) {
		// 프롬프트 캐시 적중률 유지를 위해 툴 목록을 이름순으로 결정적 정렬
	mcpTools.sort((a, b) => a.name.localeCompare(b.name));

	return { mcpTools, toolServerMap };
	}

	const rawTools = mcpManager.getAllTools();
	if (rawTools.length > 0) {
		debugLogger.logMcp('Tools Init', `MCP 툴 ${rawTools.length}개 수집 (mode=${agentExecutionMode})`, rawTools.map((t: McpTool) => t.name));
	}

	for (const tool of rawTools) {


		if (agentExecutionMode === 'read' && isDangerousTool(tool.name)) {
			continue;
		}

		const schema = tool.inputSchema ?? { type: 'object', properties: {} };
		const properties: Record<string, unknown> = {};
		for (const [propName, propSchema] of Object.entries(schema.properties ?? {})) {
			properties[propName] = sanitizeSchemaNode(propSchema);
		}
		mcpTools.push({
			name: tool.name,
			description: compactToolDescription(tool.description ?? ''),
			inputSchema: {
				type: 'object',
				properties: properties,
				required: schema.required ?? [],
			},
		});
		toolServerMap[tool.name] = tool._serverId ?? '';
	}

	// 프롬프트 캐시 적중률 유지를 위해 툴 목록을 이름순으로 결정적 정렬
	mcpTools.sort((a, b) => a.name.localeCompare(b.name));

	return { mcpTools, toolServerMap };
}

/** 시스템 프롬프트 내 `<context>` 또는 `[이전 대화 요약]` 마커 직전에 툴 사용 지침을 삽입합니다. */
function insertToolPromptBeforeDynamicSections(systemContent: string, toolPrompt: string): string {
	const contextIdx = systemContent.indexOf('<context>\n');
	const summaryIdx = systemContent.indexOf('[이전 대화 요약]\n');
	const candidates = [contextIdx, summaryIdx].filter((idx) => idx >= 0);
	if (candidates.length === 0) {
		return systemContent + toolPrompt;
	}
	const insertIdx = Math.min(...candidates);
	const before = systemContent.slice(0, insertIdx).replace(/\n+$/, '');
	const after = systemContent.slice(insertIdx);
	const trimmedTool = toolPrompt.replace(/^\n+/, '');
	return before ? `${before}\n\n${trimmedTool}\n\n${after}` : `${trimmedTool}\n\n${after}`;
}

/** 모델 타입에 따라 툴 사용 지침을 system 메시지에 주입 */
export function injectToolPrompts(
	llmMessages: ChatMessage[],
	mcpTools: ToolDefinition[],
	useTextTools: boolean,
): ChatMessage[] {
	if (mcpTools.length === 0) return llmMessages;
	// 네이티브 툴 모드에서 웹 검색 툴만 단독으로 활성화된 경우 볼트 툴 지침을 주입하지 않음
	if (!useTextTools && mcpTools.every((tool) => tool.name === WEB_SEARCH_TOOL_NAME)) {
		return llmMessages;
	}

	let systemContent: string | null = null;
	if (llmMessages.length > 0 && llmMessages[0].role === 'system') {
		systemContent = llmMessages[0].content as string;
	}

	const toolPrompt = useTextTools
		? buildTextToolPrompt(mcpTools)
		: `\n\n[Tool Use Instruction]\nYou have access to Obsidian vault tools. If the user asks you to do something that involves notes or files (e.g., summarizing, explaining, analyzing, reading, modifying, writing, appending, or searching), you MUST call the appropriate tool first (such as \`read_active_note\`, \`read_note\`, or search tools to retrieve content before summarizing or answering, and write tools to apply changes). Do not claim a task is unsupported just because there is no single-step tool for it (e.g., summarize by calling \`read_active_note\` or \`read_note\` first, then summarizing the retrieved text).`;

	if (systemContent !== null) {
		llmMessages[0].content = insertToolPromptBeforeDynamicSections(systemContent, toolPrompt);
	} else {
		llmMessages.unshift({ role: 'system', content: toolPrompt });
	}

	return llmMessages;
}