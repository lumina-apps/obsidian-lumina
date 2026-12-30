/**
 * 크로스세션 장기메모리 내장 도구 정의 및 실행기.
 * 자동 저장('auto') 및 승인 후 저장('approval') 모드를 모두 지원합니다.
 */

import type { ToolDefinition } from '../../shared/types/llm.types';
import type {
	ChatMemoryEvent,
	MemoryScope,
	MemoryWriteMode,
} from '../../shared/types/memory.types';
import { withAbort } from '../../shared/utils/asyncUtils';
import { approvalManager } from '../store/approvalStore';
import type { MemoryManager } from './memoryManager';
import { normalizeMemoryContent } from './memoryParser';
import {
	findConflictingMemoryCandidates,
	findMatchingMemoryEntry,
} from './memorySimilarity';

/** toolServerMap 식별자 */
export const LONG_TERM_MEMORY_SERVER_ID = '__long_term_memory__';
export const SAVE_MEMORY_TOOL_NAME = 'lumina_save_memory';
export const UPDATE_MEMORY_TOOL_NAME = 'lumina_update_memory';
export const DELETE_MEMORY_TOOL_NAME = 'lumina_delete_memory';
export const SEARCH_MEMORY_TOOL_NAME = 'lumina_search_memory';

const MEMORY_TOOL_NAMES = new Set([
	SAVE_MEMORY_TOOL_NAME,
	UPDATE_MEMORY_TOOL_NAME,
	DELETE_MEMORY_TOOL_NAME,
	SEARCH_MEMORY_TOOL_NAME,
]);

/** 도구 이름이 장기메모리 내장 도구인지 확인합니다. */
export function isMemoryToolName(name: string): boolean {
	return MEMORY_TOOL_NAMES.has(name);
}

/** 장기메모리 내장 도구 3종 정의 반환 */
export function getLongTermMemoryToolDefinitions(): ToolDefinition[] {
	return [
		{
			name: SAVE_MEMORY_TOOL_NAME,
			description:
				'Save a durable fact, user preference, or persistent project context to cross-session long-term memory. Avoid saving transient or one-off details.',
			inputSchema: {
				type: 'object',
				properties: {
					scope: {
						type: 'string',
						enum: ['global', 'project'],
						description:
							'"global" for preferences/facts across all projects; "project" for context specific to the current project.',
					},
					content: {
						type: 'string',
						description: 'Concise single-line memory fact to store (max 500 chars).',
					},
				},
				required: ['scope', 'content'],
			},
		},
		{
			name: UPDATE_MEMORY_TOOL_NAME,
			description:
				'Update an existing long-term memory entry by its ID (e.g., m1) when a fact changes or needs correction.',
			inputSchema: {
				type: 'object',
				properties: {
					scope: {
						type: 'string',
						enum: ['global', 'project'],
						description: 'Scope containing the memory entry.',
					},
					id: {
						type: 'string',
						description: 'Exact entry ID from <long_term_memory> (e.g., "m1").',
					},
					content: {
						type: 'string',
						description: 'Updated concise single-line memory text.',
					},
				},
				required: ['scope', 'id', 'content'],
			},
		},
		{
			name: DELETE_MEMORY_TOOL_NAME,
			description:
				'Delete an outdated or no-longer-valid long-term memory entry by its ID.',
			inputSchema: {
				type: 'object',
				properties: {
					scope: {
						type: 'string',
						enum: ['global', 'project'],
						description: 'Scope containing the memory entry.',
					},
					id: {
						type: 'string',
						description: 'Exact entry ID from <long_term_memory> to remove (e.g., "m1").',
					},
				},
				required: ['scope', 'id'],
			},
		},
	];
}

/** 장기메모리 읽기 전용 검색 도구 정의 반환 (read/edit 모드 공통) */
export function getLongTermMemoryReadToolDefinitions(): ToolDefinition[] {
	return [
		{
			name: SEARCH_MEMORY_TOOL_NAME,
			description:
				'Search all stored cross-session long-term memories (including older entries omitted from the prompt due to token budget).',
			inputSchema: {
				type: 'object',
				properties: {
					query: {
						type: 'string',
						description: 'Keywords or phrase to search for in long-term memories.',
					},
					scope: {
						type: 'string',
						enum: ['all', 'global', 'project'],
						description: 'Optional memory scope to search (default: "all").',
					},
					limit: {
						type: 'number',
						description: 'Optional maximum number of matching entries to return (default: 10, max: 20).',
					},
				},
				required: ['query'],
			},
		},
	];
}

/** scope 인자 검증 및 정규화 */
function parseScopeArg(raw: unknown): MemoryScope {
	if (raw === 'global' || raw === 'project') {
		return raw;
	}
	throw new Error('Invalid or missing "scope": must be "global" or "project".');
}

export interface ExecuteMemoryToolContext {
	memoryManager: MemoryManager | null;
	writeMode: MemoryWriteMode;
	projectId?: string;
	projectName?: string;
	signal?: AbortSignal;
}

export interface ExecuteMemoryToolResult {
	text: string;
	event?: ChatMemoryEvent;
}

/** 장기메모리 내장 도구 실행기 */
export async function executeLongTermMemoryTool(
	toolName: string,
	args: Record<string, unknown>,
	ctx: ExecuteMemoryToolContext,
): Promise<ExecuteMemoryToolResult> {
	if (ctx.signal?.aborted) {
		await withAbort(Promise.resolve(), ctx.signal);
	}

	const manager = ctx.memoryManager;
	if (!manager) {
		throw new Error('Long-term memory manager is not initialized or disabled.');
	}

	if (toolName === SEARCH_MEMORY_TOOL_NAME) {
		const query = typeof args.query === 'string' ? args.query.trim() : '';
		if (!query) {
			throw new Error('Missing required argument: "query".');
		}
		const rawScope = args.scope;
		const searchScope: 'all' | MemoryScope =
			rawScope === 'global' || rawScope === 'project' || rawScope === 'all'
				? rawScope
				: 'all';
		const rawLimit = typeof args.limit === 'number' && Number.isFinite(args.limit) ? args.limit : undefined;

		const matches = await manager.searchMemories(query, {
			scope: searchScope,
			projectId: ctx.projectId,
			limit: rawLimit,
		});
		if (matches.length === 0) {
			return { text: `No matching long-term memories found for "${query}".` };
		}
		const lines = matches.map((m) => `- [${m.entry.id}] (${m.entry.scope}) ${m.entry.content}`);
		return {
			text: `[Long-Term Memory Search Results (${matches.length})]\n${lines.join('\n')}`,
		};
	}

	const scope = parseScopeArg(args.scope);

	if (toolName === SAVE_MEMORY_TOOL_NAME) {
		const rawContent = typeof args.content === 'string' ? args.content : '';
		const content = normalizeMemoryContent(rawContent);
		if (!content) {
			throw new Error('Missing required argument: "content".');
		}

		// 중복/유사 항목 여부는 승인 요청 전 먼저 확인해 불필요한 승인 팝업과 의미 중복 누적을 방지
		const currentScope = await manager.getScopeEntries(scope, ctx.projectId, true);
		const matched = findMatchingMemoryEntry(currentScope.entries, content);
		if (matched) {
			if (matched.matchType === 'exact') {
				return {
					text: `[Memory Already Exists: ${matched.entry.id} (${scope})] ${matched.entry.content}`,
				};
			}
			return {
				text: `[Memory Similar Entry Exists: ${matched.entry.id} (${scope})] ${matched.entry.content}\nUse ${UPDATE_MEMORY_TOOL_NAME} with id="${matched.entry.id}" if you want to refine or replace it.`,
			};
		}

		if (ctx.writeMode === 'approval') {
			const approved = await approvalManager.requestActionApproval(
				'memory',
				currentScope.filePath,
				{
					action: 'save',
					scope,
					projectName: ctx.projectName,
					content,
				},
				{ signal: ctx.signal },
			);
			if (!approved) {
				return { text: 'Memory save was rejected by the user.' };
			}
		}

		const result = await manager.saveMemory(scope, content, ctx.projectId, ctx.projectName);
		let responseText = `[Memory Saved: ${result.entry.id} (${scope})] ${result.entry.content}`;
		if (!result.deduplicated) {
			const conflicts = findConflictingMemoryCandidates(currentScope.entries, content, {
				excludeIds: new Set([result.entry.id]),
			});
			if (conflicts.length > 0) {
				const conflictLines = conflicts.map((c) => `- [${c.entry.id}] ${c.entry.content}`);
				responseText += [
					'',
					'[Potential Outdated/Conflicting Memories]',
					...conflictLines,
					`If any entry above is now outdated or contradicted, call \`${DELETE_MEMORY_TOOL_NAME}\` on that ID (or \`${UPDATE_MEMORY_TOOL_NAME}\` to consolidate).`,
				].join('\n');
			}
		}
		return {
			text: responseText,
			...(result.deduplicated ? {} : { event: result.event }),
		};
	}

	if (toolName === UPDATE_MEMORY_TOOL_NAME) {
		const entryId = typeof args.id === 'string' ? args.id.trim() : '';
		const rawContent = typeof args.content === 'string' ? args.content : '';
		const content = normalizeMemoryContent(rawContent);
		if (!entryId) throw new Error('Missing required argument: "id".');
		if (!content) throw new Error('Missing required argument: "content".');

		const currentScope = await manager.getScopeEntries(scope, ctx.projectId, true);
		const existing = currentScope.entries.find((e) => e.id === entryId);
		if (!existing) {
			throw new Error(`Memory entry "${entryId}" not found in ${scope} scope.`);
		}

		if (ctx.writeMode === 'approval') {
			const approved = await approvalManager.requestActionApproval(
				'memory',
				currentScope.filePath,
				{
					action: 'update',
					scope,
					projectName: ctx.projectName,
					entryId,
					content,
					previousContent: existing.content,
				},
				{ signal: ctx.signal },
			);
			if (!approved) {
				return { text: 'Memory update was rejected by the user.' };
			}
		}

		const result = await manager.updateMemory(
			scope,
			entryId,
			content,
			ctx.projectId,
			ctx.projectName,
		);
		return {
			text: `[Memory Updated: ${result.entry.id} (${scope})] ${result.entry.content}`,
			event: result.event,
		};
	}

	if (toolName === DELETE_MEMORY_TOOL_NAME) {
		const entryId = typeof args.id === 'string' ? args.id.trim() : '';
		if (!entryId) throw new Error('Missing required argument: "id".');

		const currentScope = await manager.getScopeEntries(scope, ctx.projectId, true);
		const existing = currentScope.entries.find((e) => e.id === entryId);
		if (!existing) {
			throw new Error(`Memory entry "${entryId}" not found in ${scope} scope.`);
		}

		if (ctx.writeMode === 'approval') {
			const approved = await approvalManager.requestActionApproval(
				'memory',
				currentScope.filePath,
				{
					action: 'delete',
					scope,
					projectName: ctx.projectName,
					entryId,
					content: existing.content,
				},
				{ signal: ctx.signal },
			);
			if (!approved) {
				return { text: 'Memory deletion was rejected by the user.' };
			}
		}

		const result = await manager.deleteMemory(scope, entryId, ctx.projectId, ctx.projectName);
		return {
			text: `[Memory Deleted: ${result.deleted.id} (${scope})] ${result.deleted.content}`,
			event: result.event,
		};
	}

	throw new Error(`Unknown long-term memory tool: "${toolName}".`);
}
