import { describe, it, expect } from 'vitest';
import type { ChatMessage } from '../../../shared/types/llm.types';
import {
	ANTHROPIC_TOOL_SYSTEM_OVERHEAD_TOKENS,
	ESTIMATED_TOKENS_PER_IMAGE,
	MAX_LOOP_INPUT_TOKEN_BUDGET,
	applyAgentLoopTokenBudget,
	applyNonToolTokenBudget,
	calculateHardInputTokenLimit,
	calculateLoopInputTokenBudget,
	estimateMessagesTokens,
	pruneMessagesToTokenBudget,
	pruneNonToolMessagesToTokenBudget,
	truncateOversizedCurrentContext,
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

		const estimatedOpenAi = estimateMessagesTokens(msgs, 'openai');
		expect(estimatedOpenAi).toBeGreaterThanOrEqual(765);
		expect(estimatedOpenAi).toBeLessThan(765 + 200);

		const estimatedGoogle = estimateMessagesTokens(msgs, 'google');
		expect(estimatedGoogle).toBeGreaterThanOrEqual(1120);
		expect(estimatedGoogle).toBeLessThan(1120 + 200);

		const estimatedClaude55 = estimateMessagesTokens(msgs, 'anthropic', undefined, false, 'claude-opus-5-5');
		expect(estimatedClaude55).toBeGreaterThanOrEqual(3000);
		expect(estimatedClaude55).toBeLessThan(3000 + 200);

		const estimatedGpt6 = estimateMessagesTokens(msgs, 'openai', undefined, false, 'gpt-6-astra');
		expect(estimatedGpt6).toBeGreaterThanOrEqual(2500);
		expect(estimatedGpt6).toBeLessThan(2500 + 200);

		const estimatedAnthropic = estimateMessagesTokens(msgs, 'anthropic');
		expect(estimatedAnthropic).toBeGreaterThanOrEqual(ESTIMATED_TOKENS_PER_IMAGE);
		expect(estimatedAnthropic).toBeLessThan(ESTIMATED_TOKENS_PER_IMAGE + 200);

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

	it('estimateMessagesTokens()는 tool_calls 인자, reasoningContent, thinkingBlocks를 반영하고 서명 문자열은 제외한다', () => {
		const base: ChatMessage[] = [
			{ role: 'user', content: 'hello' },
		];
		const withToolArgs: ChatMessage[] = [
			...base,
			{
				role: 'assistant',
				content: 'Calling tool: write_note',
				tool_calls: [
					{
						id: 'tc-1',
						name: 'write_note',
						arguments: { path: 'big.md', content: 'A'.repeat(4000) },
						thoughtSignature: 'S'.repeat(2000),
					},
				],
			},
		];
		const withoutSig: ChatMessage[] = [
			...base,
			{
				role: 'assistant',
				content: 'Calling tool: write_note',
				tool_calls: [
					{
						id: 'tc-1',
						name: 'write_note',
						arguments: { path: 'big.md', content: 'A'.repeat(4000) },
					},
				],
			},
		];
		const toolTokens = estimateMessagesTokens(withToolArgs, 'openai');
		expect(toolTokens).toBeGreaterThan(estimateMessagesTokens(base, 'openai') + 900);
		expect(toolTokens).toBe(estimateMessagesTokens(withoutSig, 'openai'));

		const withReasoning: ChatMessage[] = [
			...base,
			{
				role: 'assistant',
				content: 'ok',
				reasoningContent: 'R'.repeat(2000),
				thinkingBlocks: [
					{ type: 'thinking', thinking: 'T'.repeat(2000), signature: 'G'.repeat(4000) },
					{ type: 'redacted_thinking', data: 'D'.repeat(400) },
				],
			},
		];
		const reasoningTokens = estimateMessagesTokens(withReasoning, 'anthropic');
		expect(reasoningTokens).toBeGreaterThan(estimateMessagesTokens(base, 'anthropic') + 1000);
		expect(reasoningTokens).toBeLessThan(estimateMessagesTokens(base, 'anthropic') + 1800);

		// 초대형 redacted_thinking.data는 상한(4,000토큰)으로 캡핑
		const withHugeRedacted: ChatMessage[] = [
			...base,
			{
				role: 'assistant',
				content: 'ok',
				thinkingBlocks: [
					{ type: 'redacted_thinking', data: 'D'.repeat(40_000) },
				],
			},
		];
		const redactedDiff = estimateMessagesTokens(withHugeRedacted, 'anthropic') - estimateMessagesTokens(base, 'anthropic');
		expect(redactedDiff).toBeLessThan(4100);
		expect(redactedDiff).toBeGreaterThanOrEqual(4000);
	});

	it('estimateMessagesTokens()는 Anthropic 네이티브 도구 사용 시 고정 시스템 오버헤드(+500)를 가산한다', () => {
		const msgs: ChatMessage[] = [{ role: 'user', content: 'hello' }];
		const tools = [{ name: 'read_note', description: 'Read a note', inputSchema: { type: 'object' as const, properties: {} } }];

		const baseAnthropic = estimateMessagesTokens(msgs, 'anthropic');
		const withNativeTools = estimateMessagesTokens(msgs, 'anthropic', tools, false);
		const withTextTools = estimateMessagesTokens(msgs, 'anthropic', tools, true);
		expect(withNativeTools - baseAnthropic).toBeGreaterThan(ANTHROPIC_TOOL_SYSTEM_OVERHEAD_TOKENS);
		expect(withTextTools).toBe(baseAnthropic);

		const baseOpenAi = estimateMessagesTokens(msgs, 'openai');
		const withOpenAiTools = estimateMessagesTokens(msgs, 'openai', tools, false);
		expect(withOpenAiTools - baseOpenAi).toBeLessThan(ANTHROPIC_TOOL_SYSTEM_OVERHEAD_TOKENS);

		// OpenRouter 경유 Claude도 동일하게 고정 오버헤드 적용
		const baseOrClaude = estimateMessagesTokens(msgs, 'openrouter', undefined, false, 'anthropic/claude-opus-5-5');
		const withOrClaudeTools = estimateMessagesTokens(msgs, 'openrouter', tools, false, 'anthropic/claude-opus-5-5');
		expect(withOrClaudeTools - baseOrClaude).toBeGreaterThan(ANTHROPIC_TOOL_SYSTEM_OVERHEAD_TOKENS);
	});

	it('2단계: 과거 히스토리 제거 시 단독 user만 지우지 않고 user+assistant 쌍으로 삭제한다', () => {
		const messages: ChatMessage[] = [
			{ role: 'system', content: 'sys' },
			{ role: 'user', content: makeBigText('old-u1', 4000) },
			{ role: 'assistant', content: 'old-a1' },
			{ role: 'user', content: 'current-q' },
			{ role: 'assistant', content: 'r1' },
			{ role: 'tool', content: 'ok', tool_call_id: 'c1' },
		];
		const budget = estimateMessagesTokens(
			[messages[0], messages[2], messages[3], messages[4], messages[5]],
			'anthropic',
		) + 10;

		const res = pruneMessagesToTokenBudget(messages, 4, budget, 'anthropic', undefined, false);
		expect(res.pruned).toBe(true);
		expect(res.messages[0].role).toBe('system');
		expect(res.messages[1].role).toBe('user');
		expect(res.messages[1].content).toBe('current-q');
		expect(res.messages.some((m) => m.content === 'old-a1')).toBe(false);
		expect(res.loopStartIdx).toBe(2);
	});

	it('다회차 프루닝에서 반환된 loopStartIdx를 재전달하면 assistant↔tool 쌍이 파괴되지 않는다', () => {
		const initial: ChatMessage[] = [
			{ role: 'system', content: 'sys' },
			{ role: 'user', content: makeBigText('old-u1', 3000) },
			{ role: 'assistant', content: makeBigText('old-a1', 3000) },
			{ role: 'user', content: 'latest-q' },
			{ role: 'assistant', content: '', tool_calls: [{ id: 'c1', name: 'read_note', arguments: {} }] },
			{ role: 'tool', name: 'read_note', tool_call_id: 'c1', content: makeBigText('tool1', 2000) },
		];

		// 1차 프루닝: 과거 u1+a1 제거
		const budget1 = estimateMessagesTokens(
			[initial[0], initial[3], initial[4], initial[5]],
			'openai',
		) + 10;
		const r1 = pruneMessagesToTokenBudget(initial, 4, budget1, 'openai', undefined, false);
		expect(r1.pruned).toBe(true);
		expect(r1.loopStartIdx).toBe(2);

		// 2차 라운드 메시지 추가 후 재프루닝 (반환된 loopStartIdx 사용)
		const round2Msgs: ChatMessage[] = [
			...r1.messages,
			{ role: 'assistant', content: '', tool_calls: [{ id: 'c2', name: 'read_note', arguments: {} }] },
			{ role: 'tool', name: 'read_note', tool_call_id: 'c2', content: makeBigText('tool2', 2000) },
		];
		const r2 = pruneMessagesToTokenBudget(round2Msgs, r1.loopStartIdx, budget1, 'openai', undefined, false);
		expect(r2.pruned).toBe(true);
		expect(r2.loopStartIdx).toBe(2);

		// 모든 tool 메시지 직전에 유효한 tool_calls를 가진 assistant가 존재해야 함
		for (let i = 0; i < r2.messages.length; i++) {
			if (r2.messages[i].role === 'tool') {
				const prev = r2.messages[i - 1];
				expect(prev?.role).toBe('assistant');
				expect(prev?.tool_calls?.[0]?.id).toBe(r2.messages[i].tool_call_id);
			}
		}
	});

	it('applyNonToolTokenBudget()은 예산 미초과 시 원본을 유지하고, 초과 프루닝 시 폴백 첨부 복구 및 비활성 옵션을 존중한다', () => {
		const small: ChatMessage[] = [
			{ role: 'system', content: 'sys' },
			{ role: 'user', content: 'hello' },
		];
		const untouched = applyNonToolTokenBudget({
			messages: small,
			modelId: 'gpt-4o',
			providerType: 'openai',
			maxOutputTokens: 2048,
			dedupedFallbacks: [{ sourceTurnId: 't1', text: 'DOC_CONTENT' }],
		});
		expect(untouched.pruned).toBe(false);
		expect(untouched.stillOverBudget).toBe(false);
		expect(untouched.messages).toBe(small);

		// 계산된 입력 예산보다 확실히 큰 과거 턴을 동적으로 생성
		const budget = calculateLoopInputTokenBudget('unknown-local', 'ollama', 4096);
		const over: ChatMessage[] = [
			{ role: 'system', content: 'sys' },
			{ role: 'user', content: makeBigText('DOC_CONTENT', budget * 4 + 2_000) },
			{ role: 'assistant', content: 'ack' },
			{ role: 'user', content: 'followup question' },
		];
		const recovered = applyNonToolTokenBudget({
			messages: over,
			modelId: 'unknown-local',
			providerType: 'ollama',
			maxOutputTokens: 4096,
			dedupedFallbacks: [{ sourceTurnId: 't1', text: 'RECOVERED_DOC_BODY' }],
		});
		expect(recovered.pruned).toBe(true);
		expect(String(recovered.messages[recovered.messages.length - 1].content)).toContain(
			'RECOVERED_DOC_BODY',
		);

		const skippedRecovery = applyNonToolTokenBudget({
			messages: over,
			modelId: 'unknown-local',
			providerType: 'ollama',
			maxOutputTokens: 4096,
			dedupedFallbacks: [{ sourceTurnId: 't1', text: 'RECOVERED_DOC_BODY' }],
			allowFallbackRecovery: false,
		});
		expect(skippedRecovery.pruned).toBe(true);
		expect(String(skippedRecovery.messages[skippedRecovery.messages.length - 1].content)).not.toContain(
			'RECOVERED_DOC_BODY',
		);
	});

	it('applyNonToolTokenBudget()은 폴백 복구 후 예산 재초과 시 재프루닝하고 stillOverBudget을 최종 기준으로 갱신한다', () => {
		const budget = calculateLoopInputTokenBudget('unknown-local', 'ollama', 4096);
		// 첫 프루닝에서 가장 오래된 턴(t0)만 제거하면 예산 내로 들어오지만,
		// 폴백 첨부가 현재 user에 복구되면 예산이 다시 초과되어 남은 과거 턴(t1)까지 재프루닝되어야 함
		const over: ChatMessage[] = [
			{ role: 'system', content: 'sys' },
			{ role: 'user', content: makeBigText('t0', Math.floor(budget * 2)) },
			{ role: 'assistant', content: 't0-a' },
			{ role: 'user', content: makeBigText('t1', Math.floor(budget * 2)) },
			{ role: 'assistant', content: 't1-a' },
			{ role: 'user', content: 'followup' },
		];
		const recoveredFallback = makeBigText('FALLBACK_DOC', Math.floor(budget * 2.5));
		const res = applyNonToolTokenBudget({
			messages: over,
			modelId: 'unknown-local',
			providerType: 'ollama',
			maxOutputTokens: 4096,
			dedupedFallbacks: [{ sourceTurnId: 't0', text: recoveredFallback }],
		});
		expect(res.pruned).toBe(true);
		expect(res.messages.some((m) => String(m.content).startsWith('t1:'))).toBe(false);
		expect(String(res.messages[res.messages.length - 1].content)).toContain('FALLBACK_DOC');
		expect(res.stillOverBudget).toBe(res.estimatedInputTokens > res.inputTokenBudget);

		// 과거 턴이 없어도 폴백 복구만으로 예산을 넘으면 stillOverBudget이 true여야 함
		const hugeFallbackRes = applyNonToolTokenBudget({
			messages: [
				{ role: 'system', content: 'sys' },
				{ role: 'user', content: makeBigText('t0', budget * 4 + 2_000) },
				{ role: 'assistant', content: 'ack' },
				{ role: 'user', content: 'q' },
			],
			modelId: 'unknown-local',
			providerType: 'ollama',
			maxOutputTokens: 4096,
			dedupedFallbacks: [{ sourceTurnId: 't0', text: makeBigText('HUGE_FB', budget * 4 + 2_000) }],
		});
		expect(hugeFallbackRes.stillOverBudget).toBe(true);
		expect(hugeFallbackRes.estimatedInputTokens).toBeGreaterThan(hugeFallbackRes.inputTokenBudget);
	});

	it('물리 한도(hardInputLimit) 초과 시에만 현재 턴 <context>를 하드 절단하고 질문·이미지를 보존하며, 1M 모델은 160K 초과도 보존한다', () => {
		const smallHard = calculateHardInputTokenLimit('unknown-local', 'ollama', 4096);
		const hugeContext = '가'.repeat(smallHard * 2);
		const messages: ChatMessage[] = [
			{ role: 'system', content: 'sys-rule' },
			{
				role: 'user',
				content: [
					{
						type: 'text',
						text: `<context>\n${hugeContext}\n</context>\n\nUser Question: 핵심만 알려줘\n\n<instruction>\nBe concise.\n</instruction>`,
					},
					{ type: 'image_url', image_url: { url: 'data:image/png;base64,AAA' } },
				],
			},
		];
		const cut = truncateOversizedCurrentContext({
			messages,
			hardLimitTokens: smallHard,
			providerType: 'ollama',
		});
		expect(cut.truncated).toBe(true);
		expect(cut.estimatedTokens).toBeLessThanOrEqual(smallHard);
		const parts = cut.messages[1].content as Array<{ type: string; text?: string }>;
		expect(parts[0].text).toContain('User Question: 핵심만 알려줘');
		expect(parts[0].text).toContain('[... truncated to fit model context limit ...]');
		expect(parts[1].type).toBe('image_url');

		// 1M 모델(gemini-2.5-pro)에서 180K 토큰 첨부는 160K 입력 예산을 넘더라도 hardInputLimit 이하이므로 비절단
		const largeRes = applyNonToolTokenBudget({
			messages: [
				{ role: 'system', content: 'sys' },
				{ role: 'user', content: `<context>\n${'a'.repeat(180_000 * 4)}\n</context>\n\nUser Question: summarize` },
			],
			modelId: 'gemini-2.5-pro',
			providerType: 'google',
			maxOutputTokens: 8192,
		});
		expect(largeRes.inputTokenBudget).toBe(MAX_LOOP_INPUT_TOKEN_BUDGET);
		expect(largeRes.hardInputLimit).toBeGreaterThan(800_000);
		expect(largeRes.stillOverBudget).toBe(true);
		expect(largeRes.hardTruncated).toBe(false);
	});

	it('truncateOversizedCurrentContext()는 첨부·질문·시스템 본문 내 </context> 오탐 없이 실제 래퍼 경계만 절단한다', () => {
		// 1) 첨부 본문 안에 \n</context>가 포함되어 있어도 User Question과 <instruction>을 보존
		const docWithTag = `intro\n</context>\n${'X'.repeat(20_000)}`;
		const userMsgWithTag: ChatMessage[] = [
			{ role: 'system', content: 'sys' },
			{
				role: 'user',
				content: `<context>\n${docWithTag}\n</context>\n\nUser Question: 진짜 질문입니다\n\n<instruction>\nStay grounded.\n</instruction>`,
			},
		];
		const cut1 = truncateOversizedCurrentContext({
			messages: userMsgWithTag,
			hardLimitTokens: 500,
			providerType: 'openai',
		});
		expect(cut1.truncated).toBe(true);
		const out1 = String(cut1.messages[1].content);
		expect(out1).toContain('User Question: 진짜 질문입니다');
		expect(out1).toContain('<instruction>\nStay grounded.\n</instruction>');
		expect(out1).toContain('[... truncated to fit model context limit ...]');

		// 2) 질문 본문 안에 \n</context>가 포함되어 있어도 질문 영역을 침범하지 않음
		const questionWithTag = '이 예시 확인해줘\n```xml\n<context>\nfoo\n</context>\n```';
		const msgQuestionTag: ChatMessage[] = [
			{ role: 'system', content: 'sys' },
			{
				role: 'user',
				content: `<context>\n${'Y'.repeat(20_000)}\n</context>\n\nUser Question: ${questionWithTag}\n\n<instruction>\nStay grounded.\n</instruction>`,
			},
		];
		const cut2 = truncateOversizedCurrentContext({
			messages: msgQuestionTag,
			hardLimitTokens: 500,
			providerType: 'openai',
		});
		expect(cut2.truncated).toBe(true);
		expect(String(cut2.messages[1].content)).toContain(questionWithTag);

		// 3) system 메시지 <context> 내부에 \n</context>가 있어도 뒤의 <instruction>을 보존
		const sysMsgWithTag: ChatMessage[] = [
			{
				role: 'system',
				content: `System\n\n<context>\npart1\n</context>\n${'Z'.repeat(20_000)}\n</context>\n\n<instruction>\nUse context.\n</instruction>`,
			},
			{ role: 'user', content: '질문' },
		];
		const cut3 = truncateOversizedCurrentContext({
			messages: sysMsgWithTag,
			hardLimitTokens: 500,
			providerType: 'openai',
		});
		expect(cut3.truncated).toBe(true);
		expect(String(cut3.messages[0].content)).toContain('<instruction>\nUse context.\n</instruction>');
	});

	it('applyAgentLoopTokenBudget()은 다회전 복구-재프루닝으로 연쇄 탈락한 첨부를 모두 복구하고 loopStartIdx를 갱신한다', () => {
		const messages: ChatMessage[] = [
			{ role: 'system', content: 'sys' },
			{ role: 'user', content: makeBigText('A_BODY', 4000) },
			{ role: 'assistant', content: 'a-ack' },
			{ role: 'user', content: makeBigText('B_BODY', 3000) },
			{ role: 'assistant', content: 'b-ack' },
			{ role: 'user', content: 'current question' },
			{ role: 'assistant', content: '', tool_calls: [{ id: 'c1', name: 'read_note', arguments: {} }] },
			{ role: 'tool', name: 'read_note', tool_call_id: 'c1', content: 'tool result' },
		];
		// 1차 프루닝: A만 제거하면 들어오지만, A 복구(2200자) 후 예산 초과 -> 2차 프루닝으로 B 제거 -> B 복구
		const budget =
			estimateMessagesTokens(
				[messages[0], messages[3], messages[4], messages[5], messages[6], messages[7]],
				'openai',
			) + 50;
		const fallbackA = makeBigText('FALLBACK_A', 2200);
		const fallbackB = 'FALLBACK_B_TEXT';

		const res = applyAgentLoopTokenBudget({
			messages,
			initialMessageCount: 6,
			budgetTokens: budget,
			providerType: 'openai',
			dedupedFallbacks: [
				{ sourceTurnId: 'tA', text: fallbackA },
				{ sourceTurnId: 'tB', text: fallbackB },
			],
		});

		expect(res.pruned).toBe(true);
		expect(res.loopStartIdx).toBe(2);
		expect(String(res.messages[1].content)).toContain('FALLBACK_A');
		expect(String(res.messages[1].content)).toContain('FALLBACK_B_TEXT');
		expect(res.messages[2].role).toBe('assistant');
		expect(res.messages[3].role).toBe('tool');
	});
});
