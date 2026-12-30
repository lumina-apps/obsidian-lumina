import { describe, expect, it, vi } from 'vitest';
import type { ToolDefinition } from '../../../shared/types/llm.types';
import {
	CALL_DEFERRED_TOOL_NAME,
	DEFERRED_TOOLS_SERVER_ID,
	DEFERRED_TOOL_THRESHOLD,
	EXTERNAL_INLINE_MAX_TOOLS,
	SEARCH_TOOLS_TOOL_NAME,
	executeSearchDeferredTools,
	partitionDeferredTools,
	resolveDeferredCallRequest,
} from './deferredToolManager';

function makeTool(name: string, description = `Description for ${name}`): ToolDefinition {
	return {
		name,
		description,
		inputSchema: {
			type: 'object',
			properties: {
				path: { type: 'string', description: 'Target path' },
			},
			required: ['path'],
		},
	};
}

describe('deferredToolManager', () => {
	it('전체 도구가 임계치 이하이면 지연 로딩 없이 원본을 그대로 반환한다', () => {
		const tools = Array.from({ length: DEFERRED_TOOL_THRESHOLD }, (_, i) =>
			makeTool(i === 0 ? 'read_note' : `custom_tool_${i}`),
		);
		const serverMap = Object.fromEntries(tools.map((t) => [t.name, '__lumina_local__']));

		const result = partitionDeferredTools(tools, serverMap);

		expect(result.activeTools).toBe(tools);
		expect(Object.keys(result.deferredToolsMap)).toHaveLength(0);
		expect(result.catalogBlock).toBe('');
		expect(result.toolServerMap).toBe(serverMap);
	});

	it('임계치 초과 시 코어 도구 + 메타 도구 2종만 상시 노출하고 직접 호출용 toolServerMap은 전체 유지한다', () => {
		const localNames = [
			'read_active_note',
			'read_note',
			'search_notes',
			'list_notes',
			'grep_search',
			'glob_files',
			'rag_search',
			'read_daily_note',
			'get_note_metadata',
			'create_note',
			'append_to_note',
			'patch_note',
			'replace_note',
			'append_to_daily_note',
			'update_frontmatter',
			'create_canvas',
			'generate_moc',
			'fix_broken_links',
			'run_deep_research',
		];
		const tools = localNames.map((name) => makeTool(name));
		const serverMap = Object.fromEntries(tools.map((t) => [t.name, '__lumina_local__']));

		const result = partitionDeferredTools(tools, serverMap);
		const activeNames = result.activeTools.map((t) => t.name);

		expect(activeNames).toContain('read_note');
		expect(activeNames).toContain(SEARCH_TOOLS_TOOL_NAME);
		expect(activeNames).toContain(CALL_DEFERRED_TOOL_NAME);
		expect(activeNames).not.toContain('create_canvas');
		expect(activeNames).not.toContain('fix_broken_links');
		expect(activeNames).not.toContain('run_deep_research');

		expect(Object.keys(result.deferredToolsMap).sort()).toEqual([
			'create_canvas',
			'fix_broken_links',
			'generate_moc',
			'run_deep_research',
		]);
		expect(result.catalogBlock).toContain('<deferred_tools>');
		expect(result.catalogBlock).toContain('canvas_and_moc');
		expect(result.catalogBlock).toContain('deep_research');
		expect(result.catalogBlock).toContain('vault_health');
		// 직접 호출 안전망 검증
		expect(result.toolServerMap['fix_broken_links']).toBe('__lumina_local__');
		expect(result.toolServerMap[SEARCH_TOOLS_TOOL_NAME]).toBe(DEFERRED_TOOLS_SERVER_ID);
		expect(result.toolServerMap[CALL_DEFERRED_TOOL_NAME]).toBe(DEFERRED_TOOLS_SERVER_ID);
	});

	it('외부 MCP 도구가 소수(<= EXTERNAL_INLINE_MAX_TOOLS)이면 코어에 포함한다', () => {
		const localTools = Array.from({ length: 17 }, (_, i) => makeTool(i < 5 ? ['read_note', 'search_notes', 'list_notes', 'grep_search', 'rag_search'][i] : `extra_local_${i}`));
		const extTools = Array.from({ length: EXTERNAL_INLINE_MAX_TOOLS }, (_, i) => makeTool(`ext_tool_${i}`));
		const tools = [...localTools, ...extTools];
		const serverMap: Record<string, string> = {};
		for (const t of localTools) serverMap[t.name] = '__lumina_local__';
		for (const t of extTools) serverMap[t.name] = 'github-server';

		const result = partitionDeferredTools(tools, serverMap);
		const activeNames = new Set(result.activeTools.map((t) => t.name));

		for (const ext of extTools) {
			expect(activeNames.has(ext.name)).toBe(true);
			expect(result.deferredToolsMap[ext.name]).toBeUndefined();
		}
		expect(result.deferredToolsMap['extra_local_5']).toBeDefined();
	});

	it('외부 MCP 도구가 임계치를 초과하면 지연 목록(external 카테고리)으로 분리한다', () => {
		const localTools = Array.from({ length: 12 }, (_, i) => makeTool(i === 0 ? 'read_note' : `local_${i}`));
		const extTools = Array.from({ length: EXTERNAL_INLINE_MAX_TOOLS + 1 }, (_, i) => makeTool(`gh_tool_${i}`));
		const tools = [...localTools, ...extTools];
		const serverMap: Record<string, string> = {};
		for (const t of localTools) serverMap[t.name] = '__lumina_local__';
		for (const t of extTools) serverMap[t.name] = 'github-server';

		const result = partitionDeferredTools(tools, serverMap);
		expect(result.deferredToolsMap['gh_tool_0']).toBeDefined();
		expect(result.catalogBlock).toContain('- external (');
		expect(result.catalogBlock).toContain('gh_tool_0');
	});

	it('lumina_search_tools는 키워드 및 카테고리로 스키마를 반환한다', () => {
		const deferred: Record<string, ToolDefinition> = {
			create_canvas: makeTool('create_canvas', 'Create an Obsidian canvas diagram'),
			fix_broken_links: makeTool('fix_broken_links', 'Repair broken wikilinks across vault'),
			gh_list_issues: makeTool('gh_list_issues', 'List GitHub issues'),
		};
		const serverMap = {
			create_canvas: '__lumina_local__',
			fix_broken_links: '__lumina_local__',
			gh_list_issues: 'github',
		};

		const byQuery = executeSearchDeferredTools({ query: 'broken link' }, deferred, serverMap);
		expect(byQuery).toContain('fix_broken_links');
		expect(byQuery).toContain('"inputSchema"');
		expect(byQuery).not.toContain('create_canvas');

		const byCat = executeSearchDeferredTools({ category: 'external' }, deferred, serverMap);
		expect(byCat).toContain('gh_list_issues');
		expect(byCat).not.toContain('fix_broken_links');

		const noMatch = executeSearchDeferredTools({ query: 'nonexistent_xyz' }, deferred, serverMap);
		expect(noMatch).toContain('No deferred tools matched');
		expect(noMatch).toContain('Available categories:');
	});

	it('lumina_call_tool 요청 검증은 재귀 호출을 차단하고 문자열 JSON 인자를 파싱한다', () => {
		const deferred: Record<string, ToolDefinition> = {
			create_canvas: makeTool('create_canvas'),
		};
		const serverMap = {
			create_canvas: '__lumina_local__',
			read_note: '__lumina_local__',
			[SEARCH_TOOLS_TOOL_NAME]: DEFERRED_TOOLS_SERVER_ID,
			[CALL_DEFERRED_TOOL_NAME]: DEFERRED_TOOLS_SERVER_ID,
		};

		expect(resolveDeferredCallRequest({ name: CALL_DEFERRED_TOOL_NAME }, deferred, serverMap).ok).toBe(false);
		expect(resolveDeferredCallRequest({ name: SEARCH_TOOLS_TOOL_NAME }, deferred, serverMap).ok).toBe(false);
		expect(resolveDeferredCallRequest({ name: 'delete_note' }, deferred, serverMap).ok).toBe(false);

		const parsed = resolveDeferredCallRequest(
			{ name: 'create_canvas', arguments: '{"path":"map.canvas"}' },
			deferred,
			serverMap,
		);
		expect(parsed).toEqual({
			ok: true,
			targetName: 'create_canvas',
			targetArgs: { path: 'map.canvas' },
		});

		const coreFallback = resolveDeferredCallRequest(
			{ name: 'read_note', arguments: { path: 'a.md' } },
			deferred,
			serverMap,
		);
		expect(coreFallback).toEqual({
			ok: true,
			targetName: 'read_note',
			targetArgs: { path: 'a.md' },
		});
	});

	it('toolExecutor는 lumina_call_tool을 mcpManager.callTool로 위임하고 원본 name/tool_call_id를 유지한다', async () => {
		const { executeToolCall } = await import('./toolExecutor');
		const callTool = vi.fn().mockResolvedValue({ content: [{ type: 'text', text: 'canvas created' }] });
		const mockMcp = { callTool } as unknown as Parameters<typeof executeToolCall>[1];
		const deferred: Record<string, ToolDefinition> = {
			create_canvas: makeTool('create_canvas'),
		};
		const serverMap = {
			create_canvas: '__lumina_local__',
			[SEARCH_TOOLS_TOOL_NAME]: DEFERRED_TOOLS_SERVER_ID,
			[CALL_DEFERRED_TOOL_NAME]: DEFERRED_TOOLS_SERVER_ID,
		};

		const msg = await executeToolCall(
			{
				id: 'tc-deferred-1',
				name: CALL_DEFERRED_TOOL_NAME,
				arguments: { name: 'create_canvas', arguments: { path: 'board.canvas' } },
			},
			mockMcp,
			serverMap,
			false,
			undefined,
			undefined,
			null,
			undefined,
			deferred,
		);

		expect(callTool).toHaveBeenCalledWith('__lumina_local__', 'create_canvas', { path: 'board.canvas' }, undefined);
		expect(msg.name).toBe(CALL_DEFERRED_TOOL_NAME);
		expect(msg.tool_call_id).toBe('tc-deferred-1');
		expect(msg.content).toContain('canvas created');
	});
});
