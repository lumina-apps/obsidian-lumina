/**
 * 단일 MCP tool call을 실행하고 결과 ChatMessage를 반환. 실패 시에도 오류 메시지 반환.
 */

import { t } from '../../../shared/locales/helpers';
import { debugLogger } from '../../../shared/debugLogger';
import { extractToolResultText, truncateToolResult } from '../../../shared/utils/toolResultFormatter';
import type { ChatMessage, ToolCall } from '../../../shared/types/llm.types';
import type { McpManager } from '../../../core/mcp/mcpManager';
import { executeWebSearch } from '../../web-search/webSearchTool';
import type { WebSearchSettings } from '../../../core/settings/settings.types';
import {
	AGENT_SKILLS_SERVER_ID,
	executeAgentSkillTool,
} from '../../../core/skills/skillTool';
import type { SkillManager } from '../../../core/skills/skillManager';
import {
	LONG_TERM_MEMORY_SERVER_ID,
	executeLongTermMemoryTool,
} from '../../../core/memory/memoryTool';
import type { MemoryManager } from '../../../core/memory/memoryManager';
import type { ChatMemoryEvent, MemoryWriteMode } from '../../../shared/types/memory.types';

export interface ToolMemoryExecutionContext {
	memoryManager: MemoryManager | null;
	writeMode: MemoryWriteMode;
	projectId?: string;
	projectName?: string;
	onMemoryEvent?: (event: ChatMemoryEvent) => void;
}

/** 단일 tool call 실행 → tool result ChatMessage 반환 */
export async function executeToolCall(
	tc: ToolCall,
	mcpManager: McpManager | null,
	toolServerMap: Record<string, string>,
	useTextTools: boolean,
	webSearchSettings?: WebSearchSettings,
	signal?: AbortSignal,
	skillManager?: SkillManager | null,
	memoryCtx?: ToolMemoryExecutionContext,
): Promise<ChatMessage> {
	const toolMsgRole = useTextTools ? 'user' : 'tool';
	const toolStart = Date.now();

	try {
		// _serverId를 제거한 인자로 실행
		const serverId = (tc.arguments as { _serverId?: string })._serverId;
		const cleanArgs = { ...tc.arguments } as Record<string, unknown> & { _serverId?: unknown };
		delete cleanArgs._serverId;

		const resolvedServerId = toolServerMap[tc.name] || serverId;
		debugLogger.logMcp('Tool Execute', `▶️ 툴 실행: ${tc.name}`, {
			serverId: resolvedServerId,
			args: cleanArgs,
		});

		let toolResult: unknown;
		if (resolvedServerId === '__web_search__') {
			if (!webSearchSettings) throw new Error('Web search settings not provided.');
			const resStr = await executeWebSearch(cleanArgs, webSearchSettings, signal);
			toolResult = { content: [{ type: 'text', text: resStr }] };
		} else if (resolvedServerId === AGENT_SKILLS_SERVER_ID) {
			const resStr = await executeAgentSkillTool(
				tc.name,
				cleanArgs,
				skillManager ?? null,
				signal,
			);
			toolResult = { content: [{ type: 'text', text: resStr }] };
		} else if (resolvedServerId === LONG_TERM_MEMORY_SERVER_ID) {
			const res = await executeLongTermMemoryTool(tc.name, cleanArgs, {
				memoryManager: memoryCtx?.memoryManager ?? null,
				writeMode: memoryCtx?.writeMode ?? 'auto',
				projectId: memoryCtx?.projectId,
				projectName: memoryCtx?.projectName,
				signal,
			});
			if (res.event) {
				memoryCtx?.onMemoryEvent?.(res.event);
			}
			toolResult = { content: [{ type: 'text', text: res.text }] };
		} else if (resolvedServerId && mcpManager) {
			toolResult = await mcpManager.callTool(resolvedServerId, tc.name, cleanArgs, signal);
		} else {
			toolResult = {
				isError: true,
				content: [
					{
						type: 'text',
						text: t('uiMessages.agentToolNotFound', { name: tc.name }),
					},
				],
			};
		}

		const durationMs = Date.now() - toolStart;
		const isToolError = Boolean(
			typeof toolResult === 'object' &&
				toolResult !== null &&
				'isError' in toolResult &&
				(toolResult as { isError?: unknown }).isError,
		);
		const resultText = truncateToolResult(extractToolResultText(toolResult), tc.name);
		debugLogger.logMcp(
			'Tool Result',
			`◀️ 툴 결과: ${tc.name} → ${resultText.length}자 (${durationMs}ms${isToolError ? ', isError=true' : ''})`,
			{
				durationMs,
				isError: isToolError,
				result: resultText,
			},
		);

		return {
			role: toolMsgRole,
			name: tc.name,
			content: useTextTools
				? t('uiMessages.agentToolResultFor', { name: tc.name }) + '\n' + resultText
				: resultText,
			...(useTextTools ? {} : { tool_call_id: tc.id }),
			thoughtSignature: tc.thoughtSignature,
		};
	} catch (e) {
		const durationMs = Date.now() - toolStart;
		debugLogger.logMcp('Tool Error', `❌ 툴 실행 오류 ${tc.name} (${durationMs}ms)`, {
			durationMs,
			error: (e as Error).message,
		});

		return {
			role: toolMsgRole,
			name: tc.name,
			content: useTextTools
				? t('uiMessages.agentToolError', {
						name: tc.name,
						error: (e as Error).message,
					})
				: t('uiMessages.agentToolExecuteError', { error: (e as Error).message }),
			...(useTextTools ? {} : { tool_call_id: tc.id }),
			thoughtSignature: tc.thoughtSignature,
		};
	}
}