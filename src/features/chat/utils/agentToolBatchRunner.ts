/**
 * agentToolBatchRunner — 에이전트 루프 반복 호출 패턴 감지기 및 라운드 도구 배치 실행기
 */

import type { McpManager } from '../../../core/mcp/mcpManager';
import type { MemoryManager } from '../../../core/memory/memoryManager';
import type { WebSearchSettings } from '../../../core/settings/settings.types';
import type { SkillManager } from '../../../core/skills/skillManager';
import { LOAD_SKILL_TOOL_NAME } from '../../../core/skills/skillTool';
import {
	addExecutingTool,
	addMessageMemoryEvent,
	addMessageUsedSkill,
	removeExecutingTool,
} from '../../../core/store/chatStore';
import type { ChatMessage, ToolCall, ToolDefinition } from '../../../shared/types/llm.types';
import type { MemoryWriteMode } from '../../../shared/types/memory.types';
import { buildToolCallKey } from '../../../shared/utils/toolCallUtils';
import { CALL_DEFERRED_TOOL_NAME } from './deferredToolManager';
import { executeToolCall } from './toolExecutor';

/** 반복 호출 감지 결과 */
export type RepeatedToolPattern = 'none' | 'consecutive-3' | 'alternating-4';

/** 라운드 도구 배치 실행 옵션 */
export interface ExecuteAgentToolCallsOptions {
	assistantId: string;
	resolvedToolCalls: ToolCall[];
	mcpManager: McpManager | null;
	toolServerMap: Record<string, string>;
	/** 지연 로딩으로 분리된 도구 스키마 맵 */
	deferredToolsMap?: Record<string, ToolDefinition>;
	useTextTools: boolean;
	webSearchSettings?: WebSearchSettings;
	signal?: AbortSignal;
	skillManager?: SkillManager | null;
	memoryManager?: MemoryManager | null;
	memoryWriteMode?: MemoryWriteMode;
	activeProjectId?: string;
	activeProjectName?: string;
}

/**
 * 최근 툴 호출 키 윈도우를 갱신하고 무한 루프 패턴(3회 연속 동일 또는 A-B-A-B 교대 반복)을 감지합니다.
 */
export function detectRepeatedToolCallPattern(
	recentKeys: string[],
	resolvedToolCalls: ToolCall[],
): RepeatedToolPattern {
	const currentKey = buildToolCallKey(resolvedToolCalls);
	recentKeys.push(currentKey);

	if (recentKeys.length >= 3) {
		const last3 = recentKeys.slice(-3);
		if (last3[0] === last3[1] && last3[1] === last3[2]) {
			return 'consecutive-3';
		}
	}

	if (recentKeys.length >= 4) {
		const last4 = recentKeys.slice(-4);
		if (last4[0] === last4[2] && last4[1] === last4[3] && last4[0] !== last4[1]) {
			return 'alternating-4';
		}
	}

	if (recentKeys.length > 4) {
		recentKeys.shift();
	}

	return 'none';
}

/**
 * 한 라운드에 포함된 tool call들을 순차 실행하고 UI 실행 상태·스킬 배지·장기메모리 이벤트를 반영합니다.
 */
export async function executeAgentToolCalls(
	opts: ExecuteAgentToolCallsOptions,
): Promise<{ toolResultMessages: ChatMessage[]; aborted: boolean }> {
	const {
		assistantId,
		resolvedToolCalls,
		mcpManager,
		toolServerMap,
		useTextTools,
		signal,
	} = opts;

	const toolResultMessages: ChatMessage[] = [];
	let aborted = false;

	for (const tc of resolvedToolCalls) {
		if (signal?.aborted) {
			aborted = true;
			break;
		}
		const deferredTargetName =
			tc.name === CALL_DEFERRED_TOOL_NAME &&
			typeof tc.arguments?.name === 'string' &&
			tc.arguments.name.trim()
				? tc.arguments.name.trim()
				: tc.name;
		addExecutingTool(assistantId, { id: tc.id, name: deferredTargetName });
		try {
			// signal 전달 → 사용자 Stop 시 MCP/승인 대기 중단
			const toolResultMsg = await executeToolCall(
				tc,
				mcpManager,
				toolServerMap,
				useTextTools,
				opts.webSearchSettings,
				signal,
				opts.skillManager,
				opts.memoryManager
					? {
						memoryManager: opts.memoryManager,
						writeMode: opts.memoryWriteMode ?? 'auto',
						projectId: opts.activeProjectId,
						projectName: opts.activeProjectName,
						onMemoryEvent: (event) => addMessageMemoryEvent(assistantId, event),
					}
					: undefined,
				opts.deferredToolsMap,
			);
			toolResultMessages.push(toolResultMsg);

			// 에이전트가 lumina_load_skill로 스킬을 정상 로드한 경우 어시스턴트 말풍선 배지 기록
			if (tc.name === LOAD_SKILL_TOOL_NAME && typeof toolResultMsg.content === 'string') {
				const loadedMatch = toolResultMsg.content.match(/\[Skill Loaded:\s*([^\]]+)\]/);
				if (loadedMatch) {
					const skillName = loadedMatch[1].trim();
					const sourceMatch = toolResultMsg.content.match(/^Source:\s*(.+)$/m);
					const skillPath = sourceMatch?.[1]?.trim();
					addMessageUsedSkill(assistantId, {
						name: skillName,
						...(skillPath ? { path: skillPath } : {}),
					});
				}
			}
		} finally {
			// 예외 발생 시에도 실행 중 툴 표시가 남지 않도록 보장
			removeExecutingTool(assistantId, tc.id);
		}
	}

	return {
		toolResultMessages,
		aborted: aborted || Boolean(signal?.aborted),
	};
}
