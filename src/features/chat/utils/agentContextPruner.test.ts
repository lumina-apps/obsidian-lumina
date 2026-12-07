import { describe, it, expect } from 'vitest';
import type { ChatMessage } from '../../../shared/types/llm.types';
import {
	calculateLoopInputTokenBudget,
	estimateMessagesTokens,
	pruneMessagesToTokenBudget,
} from './agentContextPruner';

function makeBigText(label: string, len = 4000): string {
	return `${label}:${'a'.repeat(len)}`;
}

describe('agentContextPruner', () => {
	it('calculateLoopInputTokenBudget()은 최소 하한(4096)을 보장하고 컨텍스트 크기에 비례해 예산을 계산한다', () => {
		expect(calculateLoopInputTokenBudget('unknown-local', 'ollama', 4096)).toBeGreaterThanOrEqual(4096);
		expect(calculateLoopInputTokenBudget('claude-3-5-sonnet', 'anthropic', 4096)).toBeGreaterThan(100_000);
	});

	it('예산 이하이면 원본 배열 참조를 그대로 반환하고 pruned=false를 반환한다', () => {
		const messages: ChatMessage[] = [
			{ role: 'system', content: 'sys' },
			{ role: 'user', content: 'hello' },
		];
		const res = pruneMessagesToTokenBudget(messages, 2, 100_000, 'openai', undefined, false);

		expect(res.pruned).toBe(false);
		expect(res.messages).toBe(messages);
	});

	it('1단계: 오래된 라운드의 초대형 툴 결과만 축약하고 최근 라운드는 보존한다', () => {
		const messages: ChatMessage[] = [
			{ role: 'system', content: 'sys' },
			{ role: 'user', content: 'question' },
			{ role: 'assistant', content: 'r1' },
			{ role: 'tool', content: makeBigText('R1', 4000), tool_call_id: 'c1' },
			{ role: 'assistant', content: 'r2' },
			{ role: 'tool', content: makeBigText('R2', 1600), tool_call_id: 'c2' },
			{ role: 'assistant', content: 'r3' },
			{ role: 'tool', content: makeBigText('R3', 1600), tool_call_id: 'c3' },
		];
		// R1 축약 후에는 예산 이하로 들어오는 수준
		const afterR1Compacted = estimateMessagesTokens(
			[
				...messages.slice(0, 3),
				{ role: 'tool', content: 'x'.repeat(680), tool_call_id: 'c1' },
				...messages.slice(4),
			],
			'openai',
		);

		const res = pruneMessagesToTokenBudget(messages, 2, afterR1Compacted + 100, 'openai', undefined, false);
		expect(res.pruned).toBe(true);
		expect(String(res.messages[3].content)).toContain('chars omitted to stay within context budget');
		// R3는 축약되지 않고 보존
		expect(String(res.messages[7].content)).not.toContain('chars omitted');
	});

	it('2단계: 과거 히스토리 제거 시 system 메시지와 최초 user 질문(initialUserIdx)은 보호한다', () => {
		const messages: ChatMessage[] = [
			{ role: 'system', content: 'sys-keep' },
			{ role: 'user', content: makeBigText('old-user', 2000) },
			{ role: 'assistant', content: makeBigText('old-assistant', 2000) },
			{ role: 'user', content: 'latest-question-keep' },
			{ role: 'assistant', content: 'r1' },
			{ role: 'tool', content: 'short-tool', tool_call_id: 'c1' },
		];

		const budget = estimateMessagesTokens(
			[messages[0], messages[3], messages[4], messages[5]],
			'openai',
		) + 50;

		const res = pruneMessagesToTokenBudget(messages, 4, budget, 'openai', undefined, false);
		expect(res.pruned).toBe(true);
		const contents = res.messages.map((m) => String(m.content));
		expect(contents).toContain('sys-keep');
		expect(contents).toContain('latest-question-keep');
		expect(contents.some((c) => c.startsWith('old-assistant'))).toBe(false);
	});

	it('3단계 및 4단계: 오래된 루프 라운드를 원자적으로 제거하고 최소 최근 1라운드는 남기며 초대형 툴 결과는 축약한다', () => {
		const messages: ChatMessage[] = [
			{ role: 'system', content: 'sys' },
			{ role: 'user', content: 'q' },
			{ role: 'assistant', content: makeBigText('r1-asst', 2000) },
			{ role: 'tool', content: makeBigText('r1-tool', 2000), tool_call_id: 'c1' },
			{ role: 'assistant', content: 'r2-latest' },
			{ role: 'tool', content: makeBigText('r2-tool', 3000), tool_call_id: 'c2' },
		];

		// 매우 작은 예산으로 3단계(r1 제거) + 4단계(r2-tool 축약) 모두 유도
		const res = pruneMessagesToTokenBudget(messages, 2, 100, 'openai', undefined, false);
		expect(res.pruned).toBe(true);
		expect(res.messages.some((m) => String(m.content).startsWith('r1-asst'))).toBe(false);
		expect(res.messages.some((m) => m.content === 'r2-latest')).toBe(true);
		const lastTool = res.messages.find((m) => m.tool_call_id === 'c2');
		expect(String(lastTool?.content)).toContain('chars omitted to stay within context budget');
	});

	it('useTextTools가 true이면 루프 내 user 역할의 툴 결과 메시지도 축약 대상에 포함한다', () => {
		const messages: ChatMessage[] = [
			{ role: 'user', content: 'init' },
			{ role: 'assistant', content: 'call' },
			{ role: 'user', content: makeBigText('text-tool-res', 3000) },
		];

		const res = pruneMessagesToTokenBudget(messages, 1, 100, 'ollama', undefined, true);
		expect(res.pruned).toBe(true);
		expect(String(res.messages[2].content)).toContain('chars omitted to stay within context budget');
	});
});
