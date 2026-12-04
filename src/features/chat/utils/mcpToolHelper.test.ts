import { describe, it, expect, vi } from 'vitest';
import { collectMcpTools, injectToolPrompts } from './mcpToolHelper';
import type { ChatMessage, ToolDefinition } from '../../../shared/types/llm.types';
import type { McpTool } from '../../../core/mcp/mcpClient';

describe('mcpToolHelper', () => {
	describe('collectMcpTools', () => {
		const sampleTools: McpTool[] = [
			{
				name: 'write_note',
				description: '노트 쓰기',
				inputSchema: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] },
				_serverId: 'local',
			},
			{
				name: 'read_note',
				description: '노트 읽기',
				inputSchema: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] },
				_serverId: 'local',
			},
			{
				name: 'search_notes',
				description: '노트 검색',
				inputSchema: { type: 'object', properties: {} },
				_serverId: 'ext-1',
			},
		];

		it('agentEnabled 또는 clientToolsEnabled가 false이거나 mcpManager가 null이면 빈 목록을 반환한다', () => {
			const mgr = { getAllTools: vi.fn(() => sampleTools) };
			expect(
				collectMcpTools({
					agentEnabled: false,
					clientToolsEnabled: true,
					mcpManager: mgr,
					agentExecutionMode: 'edit',
				}),
			).toEqual({ mcpTools: [], toolServerMap: {} });

			expect(
				collectMcpTools({
					agentEnabled: true,
					clientToolsEnabled: false,
					mcpManager: mgr,
					agentExecutionMode: 'edit',
				}),
			).toEqual({ mcpTools: [], toolServerMap: {} });

			expect(
				collectMcpTools({
					agentEnabled: true,
					clientToolsEnabled: true,
					mcpManager: null,
					agentExecutionMode: 'edit',
				}),
			).toEqual({ mcpTools: [], toolServerMap: {} });
		});

		it('read 모드에서는 위험(쓰기) 툴을 제외하고 이름순으로 결정적 정렬한다', () => {
			const mgr = { getAllTools: vi.fn(() => sampleTools) };
			const { mcpTools, toolServerMap } = collectMcpTools({
				agentEnabled: true,
				clientToolsEnabled: true,
				mcpManager: mgr,
				agentExecutionMode: 'read',
			});

			expect(mcpTools.map((t) => t.name)).toEqual(['read_note', 'search_notes']);
			expect(toolServerMap).toEqual({
				read_note: 'local',
				search_notes: 'ext-1',
			});
		});

		it('edit 모드에서는 모든 툴을 포함해 이름순으로 정렬한다', () => {
			const mgr = { getAllTools: vi.fn(() => sampleTools) };
			const { mcpTools, toolServerMap } = collectMcpTools({
				agentEnabled: true,
				clientToolsEnabled: true,
				mcpManager: mgr,
				agentExecutionMode: 'edit',
			});

			expect(mcpTools.map((t) => t.name)).toEqual(['read_note', 'search_notes', 'write_note']);
			expect(toolServerMap.write_note).toBe('local');
		});
	});

	describe('injectToolPrompts', () => {
		const tools: ToolDefinition[] = [
			{
				name: 'read_note',
				description: 'Read a note',
				inputSchema: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] },
			},
		];

		it('툴 목록이 비어 있으면 메시지를 변경하지 않는다', () => {
			const msgs: ChatMessage[] = [{ role: 'user', content: 'hi' }];
			expect(injectToolPrompts(msgs, [], false)).toBe(msgs);
			expect(msgs).toHaveLength(1);
		});

		it('system 메시지가 없으면 맨 앞에 툴 지침 system 메시지를 삽입한다', () => {
			const msgs: ChatMessage[] = [{ role: 'user', content: 'hi' }];
			injectToolPrompts(msgs, tools, false);
			expect(msgs[0].role).toBe('system');
			expect(msgs[0].content).toContain('[Tool Use Instruction]');
		});

		it('system 메시지에 <context>나 [이전 대화 요약]이 있으면 그 직전에 지침을 삽입한다', () => {
			const msgs: ChatMessage[] = [
				{
					role: 'system',
					content: '기본 시스템 프롬프트\n\n<context>\n노트 내용\n</context>',
				},
				{ role: 'user', content: '요약해줘' },
			];

			injectToolPrompts(msgs, tools, false);
			const content = msgs[0].content as string;
			const toolIdx = content.indexOf('[Tool Use Instruction]');
			const ctxIdx = content.indexOf('<context>\n');
			expect(toolIdx).toBeGreaterThan(0);
			expect(toolIdx).toBeLessThan(ctxIdx);
		});

		it('useTextTools=true이면 텍스트 기반 툴 프롬프트를 주입한다', () => {
			const msgs: ChatMessage[] = [{ role: 'system', content: 'Base prompt' }];
			injectToolPrompts(msgs, tools, true);
			expect(msgs[0].content as string).toContain('read_note');
		});

		it('네이티브 모드에서 lumina_web_search만 있으면 볼트 툴 지침을 주입하지 않는다', () => {
			const webOnly: ToolDefinition[] = [
				{
					name: 'lumina_web_search',
					description: 'Search web',
					inputSchema: { type: 'object', properties: { query: { type: 'string' } }, required: ['query'] },
				},
			];
			const msgs: ChatMessage[] = [{ role: 'system', content: 'Base prompt' }];
			injectToolPrompts(msgs, webOnly, false);
			expect(msgs[0].content).toBe('Base prompt');
		});

		it('텍스트 모드에서는 lumina_web_search만 있어도 텍스트 툴 프롬프트를 주입한다', () => {
			const webOnly: ToolDefinition[] = [
				{
					name: 'lumina_web_search',
					description: 'Search web',
					inputSchema: { type: 'object', properties: { query: { type: 'string' } }, required: ['query'] },
				},
			];
			const msgs: ChatMessage[] = [{ role: 'system', content: 'Base prompt' }];
			injectToolPrompts(msgs, webOnly, true);
			expect(msgs[0].content as string).toContain('lumina_web_search');
		});
	});
});
