import { describe, it, expect } from 'vitest';
import type { ChatMessage } from '../../../shared/types/llm.types';
import {
	ESTIMATED_TOKENS_PER_IMAGE,
	MAX_LOOP_INPUT_TOKEN_BUDGET,
	calculateLoopInputTokenBudget,
	estimateMessagesTokens,
	pruneMessagesToTokenBudget,
	pruneNonToolMessagesToTokenBudget,
} from './agentContextPruner';

function makeBigText(label: string, len = 4000): string {
	return `${label}:${'a'.repeat(len)}`;
}

describe('agentContextPruner', () => {
	it('calculateLoopInputTokenBudget()은 최소 하한(4096)과 절대 상한(160K)을 보장한다', () => {
		expect(calculateLoopInputTokenBudget('unknown-local', 'ollama', 4096)).toBeGreaterThanOrEqual(4096);
		expect(calculateLoopInputTokenBudget('claude-3-5-sonnet', 'anthropic', 4096)).toBeGreaterThan(100_000);
		expect(calculateLoopInputTokenBudget('gpt-4.1', 'openai', 4096)).toBe(MAX_LOOP_INPUT_TOKEN_BUDGET);
		expect(calculateLoopInputTokenBudget('gemini-2.5-pro', 'google', 8192)).toBe(MAX_LOOP_INPUT_TOKEN_BUDGET);
	});

	it('pruneNonToolMessagesToTokenBudget()은 예산 이하이면 원본 참조를 유지하고, 초과 시 system과 마지막 user를 보호한다', () => {
		const small: ChatMessage[] = [
			{ role: 'system', content: 'sys' },
			{ role: 'user', content: 'hello' },
		];
		const ok = pruneNonToolMessagesToTokenBudget(small, 1000, 'openai');
		expect(ok.pruned).toBe(false);
		expect(ok.stillOverBudget).toBe(false);
		expect(ok.messages).toBe(small);

		const over: ChatMessage[] = [
			{ role: 'system', content: 'sys-keep' },
			{ role: 'user', content: makeBigText('old-u1', 2000) },
			{ role: 'assistant', content: makeBigText('old-a1', 2000) },
			{ role: 'user', content: 'latest-keep' },
		];
		const tightBudget = estimateMessagesTokens([over[0], over[3]], 'openai') + 10;
		const trimmed = pruneNonToolMessagesToTokenBudget(over, tightBudget, 'openai');
		expect(trimmed.pruned).toBe(true);
		expect(trimmed.stillOverBudget).toBe(false);
		expect(trimmed.messages.map((m) => m.content)).toEqual(['sys-keep', 'latest-keep']);

		const hugeSingle: ChatMessage[] = [
			{ role: 'system', content: 'sys' },
			{ role: 'user', content: makeBigText('huge-att', 5000) },
		];
		const stillOver = pruneNonToolMessagesToTokenBudget(hugeSingle, 100, 'openai');
		expect(stillOver.stillOverBudget).toBe(true);
		expect(stillOver.messages).toHaveLength(2);
	});

	it('멀티모달 이미지(대용량 Base64)는 문자열 길이가 아닌 고정 비전 토큰으로 추정해 오탐 프루닝을 방지한다', () => {
		const bigBase64 = `data:image/png;base64,${'A'.repeat(300_000)}`;
		const msgs: ChatMessage[] = [
			{ role: 'system', content: 'sys' },
			{ role: 'user', content: '이전 질문' },
			{ role: 'assistant', content: '이전 답변' },
			{
				role: 'user',
				content: [
					{ type: 'text', text: '이 이미지 설명해줘' },
					{ type: 'image_url', image_url: { url: bigBase64 } },
				],
			},
		];

		const estimated = estimateMessagesTokens(msgs, 'openai');
		expect(estimated).toBeGreaterThanOrEqual(ESTIMATED_TOKENS_PER_IMAGE);
		expect(estimated).toBeLessThan(ESTIMATED_TOKENS_PER_IMAGE + 200);

		const res = pruneNonToolMessagesToTokenBudget(msgs, 19_000, 'ollama');
		expect(res.pruned).toBe(false);
		expect(res.stillOverBudget).toBe(false);
		expect(res.messages).toBe(msgs);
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
