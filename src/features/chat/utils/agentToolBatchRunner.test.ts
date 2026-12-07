import { describe, it, expect, vi, beforeEach } from 'vitest';
import { LOAD_SKILL_TOOL_NAME } from '../../../core/skills/skillTool';
import * as chatStore from '../../../core/store/chatStore';
import type { ToolCall } from '../../../shared/types/llm.types';
import {
	detectRepeatedToolCallPattern,
	executeAgentToolCalls,
} from './agentToolBatchRunner';
import * as toolExecutor from './toolExecutor';

describe('agentToolBatchRunner', () => {
	beforeEach(() => {
		vi.restoreAllMocks();
	});

	describe('detectRepeatedToolCallPattern', () => {
		it('동일한 툴 호출 3회 연속 시 consecutive-3을 반환한다', () => {
			const keys: string[] = [];
			const tc: ToolCall[] = [{ id: '1', name: 'read_note', arguments: { path: 'a.md' } }];

			expect(detectRepeatedToolCallPattern(keys, tc)).toBe('none');
			expect(detectRepeatedToolCallPattern(keys, tc)).toBe('none');
			expect(detectRepeatedToolCallPattern(keys, tc)).toBe('consecutive-3');
		});

		it('A-B-A-B 교대 반복 패턴 시 alternating-4를 반환한다', () => {
			const keys: string[] = [];
			const tcA: ToolCall[] = [{ id: '1', name: 'search', arguments: { q: 'a' } }];
			const tcB: ToolCall[] = [{ id: '2', name: 'read', arguments: { p: 'b' } }];

			expect(detectRepeatedToolCallPattern(keys, tcA)).toBe('none');
			expect(detectRepeatedToolCallPattern(keys, tcB)).toBe('none');
			expect(detectRepeatedToolCallPattern(keys, tcA)).toBe('none');
			expect(detectRepeatedToolCallPattern(keys, tcB)).toBe('alternating-4');
		});

		it('정상 호출이 계속되면 최근 키 윈도우 크기를 4 이하로 유지한다', () => {
			const keys: string[] = [];
			for (let i = 0; i < 6; i++) {
				const res = detectRepeatedToolCallPattern(keys, [
					{ id: `${i}`, name: `tool_${i}`, arguments: {} },
				]);
				expect(res).toBe('none');
			}
			expect(keys.length).toBe(4);
		});
	});

	describe('executeAgentToolCalls', () => {
		it('도구 호출을 순차 실행하고 add/removeExecutingTool 짝을 맞춘다', async () => {
			const addSpy = vi.spyOn(chatStore, 'addExecutingTool').mockImplementation(() => {});
			const removeSpy = vi.spyOn(chatStore, 'removeExecutingTool').mockImplementation(() => {});
			const execSpy = vi
				.spyOn(toolExecutor, 'executeToolCall')
				.mockResolvedValueOnce({ role: 'tool', content: 'res1', tool_call_id: 'c1' })
				.mockResolvedValueOnce({ role: 'tool', content: 'res2', tool_call_id: 'c2' });

			const res = await executeAgentToolCalls({
				assistantId: 'asst-1',
				resolvedToolCalls: [
					{ id: 'c1', name: 'toolA', arguments: {} },
					{ id: 'c2', name: 'toolB', arguments: {} },
				],
				mcpManager: null,
				toolServerMap: {},
				useTextTools: false,
			});

			expect(res.aborted).toBe(false);
			expect(res.toolResultMessages).toHaveLength(2);
			expect(execSpy).toHaveBeenCalledTimes(2);
			expect(addSpy).toHaveBeenCalledTimes(2);
			expect(removeSpy).toHaveBeenCalledWith('asst-1', 'c1');
			expect(removeSpy).toHaveBeenCalledWith('asst-1', 'c2');
		});

		it('실행 중 예외가 발생해도 removeExecutingTool이 반드시 호출된다', async () => {
			vi.spyOn(chatStore, 'addExecutingTool').mockImplementation(() => {});
			const removeSpy = vi.spyOn(chatStore, 'removeExecutingTool').mockImplementation(() => {});
			vi.spyOn(toolExecutor, 'executeToolCall').mockRejectedValueOnce(new Error('tool boom'));

			await expect(
				executeAgentToolCalls({
					assistantId: 'asst-1',
					resolvedToolCalls: [{ id: 'c1', name: 'toolA', arguments: {} }],
					mcpManager: null,
					toolServerMap: {},
					useTextTools: false,
				}),
			).rejects.toThrow('tool boom');

			expect(removeSpy).toHaveBeenCalledWith('asst-1', 'c1');
		});

		it('signal이 중단되면 남은 도구 호출을 건너뛰고 aborted=true를 반환한다', async () => {
			const ac = new AbortController();
			vi.spyOn(chatStore, 'addExecutingTool').mockImplementation(() => {});
			vi.spyOn(chatStore, 'removeExecutingTool').mockImplementation(() => {});
			const execSpy = vi
				.spyOn(toolExecutor, 'executeToolCall')
				.mockImplementationOnce(async () => {
					ac.abort();
					return { role: 'tool', content: 'partial', tool_call_id: 'c1' };
				});

			const res = await executeAgentToolCalls({
				assistantId: 'asst-1',
				resolvedToolCalls: [
					{ id: 'c1', name: 'toolA', arguments: {} },
					{ id: 'c2', name: 'toolB', arguments: {} },
				],
				mcpManager: null,
				toolServerMap: {},
				useTextTools: false,
				signal: ac.signal,
			});

			expect(execSpy).toHaveBeenCalledTimes(1);
			expect(res.toolResultMessages).toHaveLength(1);
			expect(res.aborted).toBe(true);
		});

		it('lumina_load_skill 성공 시 스킬 이름과 경로를 파싱해 addMessageUsedSkill을 호출한다', async () => {
			vi.spyOn(chatStore, 'addExecutingTool').mockImplementation(() => {});
			vi.spyOn(chatStore, 'removeExecutingTool').mockImplementation(() => {});
			const skillBadgeSpy = vi.spyOn(chatStore, 'addMessageUsedSkill').mockImplementation(() => {});
			vi.spyOn(toolExecutor, 'executeToolCall').mockResolvedValueOnce({
				role: 'tool',
				tool_call_id: 'c-skill',
				content: '[Skill Loaded: daily-review]\nSource: Lumina/Skills/daily-review/SKILL.md\n...',
			});

			await executeAgentToolCalls({
				assistantId: 'asst-1',
				resolvedToolCalls: [{ id: 'c-skill', name: LOAD_SKILL_TOOL_NAME, arguments: { name: 'daily-review' } }],
				mcpManager: null,
				toolServerMap: {},
				useTextTools: false,
			});

			expect(skillBadgeSpy).toHaveBeenCalledWith('asst-1', {
				name: 'daily-review',
				path: 'Lumina/Skills/daily-review/SKILL.md',
			});
		});
	});
});
