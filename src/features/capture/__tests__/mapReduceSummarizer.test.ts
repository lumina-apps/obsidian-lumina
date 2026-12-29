import { describe, it, expect, vi } from 'vitest';
import type { ILLMProvider } from '../../../core/llm-providers';
import type { ExtractedSourcePayload } from '../../../shared/types/capture.types';
import { CaptureAbortError } from '../extractors/sourceDetector';
import {
	MAP_REDUCE_THRESHOLD_CHARS,
	buildMapTemplateHint,
	runMapReduceSynthesis,
	shouldUseMapReduce,
	splitSourceIntoChunks,
} from '../synthesis/mapReduceSummarizer';

describe('mapReduceSummarizer', () => {
	it('shouldUseMapReduce는 Pro 티어이면서 임계치 초과일 때만 true를 반환한다', () => {
		const bigPayload: ExtractedSourcePayload = {
			sourceId: 's1',
			type: 'pdf',
			title: 'Long Paper',
			sourceRef: 'paper.pdf',
			text: 'a'.repeat(MAP_REDUCE_THRESHOLD_CHARS + 10),
		};
		expect(shouldUseMapReduce([bigPayload], false)).toBe(false);
		expect(shouldUseMapReduce([bigPayload], true)).toBe(true);
		expect(
			shouldUseMapReduce([{ ...bigPayload, text: 'short text' }], true),
		).toBe(false);
	});

	it('YouTube 세그먼트를 15분(900초) 단위로 타임스탬프를 보존해 분할한다', () => {
		const ytPayload: ExtractedSourcePayload = {
			sourceId: 'yt1',
			type: 'youtube',
			title: 'Lecture',
			sourceRef: 'https://youtu.be/abc',
			text: 'full',
			segments: [
				{ startSec: 10, endSec: 20, text: 'Intro' },
				{ startSec: 800, endSec: 810, text: 'Part 1 end' },
				{ startSec: 950, endSec: 960, text: 'Part 2 start' },
				{ startSec: 1900, endSec: 1910, text: 'Part 3 start' },
			],
		};

		const chunks = splitSourceIntoChunks(ytPayload, 12_000, 900);
		expect(chunks).toHaveLength(3);
		expect(chunks[0].text).toContain('[00:10] Intro');
		expect(chunks[1].text).toContain('[15:50] Part 2 start');
		expect(chunks[2].text).toContain('[31:40] Part 3 start');
	});

	it('일반 장문 텍스트를 단락 경계 기준으로 청크 분할한다', () => {
		const para = 'Paragraph sentence content. '.repeat(20);
		const longText = [para, para, para, para].join('\n\n');
		const chunks = splitSourceIntoChunks(
			{
				sourceId: 'w1',
				type: 'web',
				title: 'Essay',
				sourceRef: 'https://example.com',
				text: longText,
			},
			para.length + 50,
		);
		expect(chunks.length).toBeGreaterThanOrEqual(4);
		expect(chunks[0].rangeLabel).toBe(`Part 1/${chunks.length}`);
	});

	it('runMapReduceSynthesis는 Map 순차 요약 후 Reduce 스트리밍을 수행하고 AbortSignal에 즉시 중단한다', async () => {
		const chatSpy = vi.fn().mockResolvedValue({ content: 'Chunk summary' });
		const streamSpy = vi.fn(
			async (
				_msgs: unknown,
				_opts: unknown,
				onChunk: (chunk: string) => void,
			) => {
				onChunk('# Final ');
				onChunk('Synthesis');
				return {};
			},
		);

		const provider = {
			providerId: 'openai',
			listModels: vi.fn(),
			chat: chatSpy,
			stream: streamSpy,
			embed: vi.fn(),
		} as unknown as ILLMProvider;

		const payload: ExtractedSourcePayload = {
			sourceId: 'p1',
			type: 'pdf',
			title: 'Long Doc',
			sourceRef: 'doc.pdf',
			text: `${'A'.repeat(2000)}\n\n${'B'.repeat(2000)}`,
		};

		const chunks = splitSourceIntoChunks(payload, 2100);
		expect(chunks).toHaveLength(2);

		// 직접 runMapReduceSynthesis 호출 (내부 split은 12000자 기준이므로 큰 텍스트 사용)
		const largePayload: ExtractedSourcePayload = {
			...payload,
			text: `${'Alpha paragraph. '.repeat(900)}\n\n${'Beta paragraph. '.repeat(900)}`,
		};
		const progress: number[] = [];
		const streamChunks: string[] = [];

		const res = await runMapReduceSynthesis({
			provider,
			modelId: 'gpt-4o-mini',
			payloads: [largePayload],
			templateId: 'summary',
			onMapProgress: (cur) => progress.push(cur),
			onReduceChunk: (acc) => streamChunks.push(acc),
		});

		expect(res.totalChunks).toBeGreaterThanOrEqual(2);
		expect(chatSpy).toHaveBeenCalledTimes(res.totalChunks);
		expect(streamSpy).toHaveBeenCalledTimes(1);
		expect(progress).toHaveLength(res.totalChunks);
		expect(res.bodyMarkdown).toBe('# Final Synthesis');
		expect(streamChunks[streamChunks.length - 1]).toBe('# Final Synthesis');

		// AbortSignal 중단 검증
		const ac = new AbortController();
		ac.abort();
		await expect(
			runMapReduceSynthesis({
				provider,
				modelId: 'gpt-4o-mini',
				payloads: [largePayload],
				templateId: 'summary',
				signal: ac.signal,
			}),
		).rejects.toBeInstanceOf(CaptureAbortError);
	});

	it('maxChunks 초과 시 멀티소스에서 균등 배분으로 청크 수를 제한하고 hasTruncatedSource·omittedChunks를 반환한다', async () => {
		const chatSpy = vi.fn().mockResolvedValue({ content: 'Summary chunk' });
		const streamSpy = vi.fn(
			async (
				_msgs: unknown,
				_opts: unknown,
				onChunk: (chunk: string) => void,
			) => {
				onChunk('# Final');
				return {};
			},
		);

		const provider = {
			providerId: 'openai',
			listModels: vi.fn(),
			chat: chatSpy,
			stream: streamSpy,
			embed: vi.fn(),
		} as unknown as ILLMProvider;

		const makeLongPayload = (id: string, title: string): ExtractedSourcePayload => ({
			sourceId: id,
			type: 'pdf',
			title,
			sourceRef: `${id}.pdf`,
			text: Array.from({ length: 4 }, (_, i) => `${title} para ${i} ` + 'x'.repeat(11_000)).join('\n\n'),
		});

		const p1 = makeLongPayload('doc1', 'Doc 1');
		const p2 = makeLongPayload('doc2', 'Doc 2');
		const totalRaw = splitSourceIntoChunks(p1).length + splitSourceIntoChunks(p2).length;
		expect(totalRaw).toBeGreaterThan(4);

		const seenSources: string[] = [];
		const res = await runMapReduceSynthesis({
			provider,
			modelId: 'gpt-4o-mini',
			payloads: [p1, p2],
			templateId: 'summary',
			maxChunks: 4,
			onMapProgress: (_cur, _total, chunk) => seenSources.push(chunk.sourceId),
		});

		expect(res.totalChunks).toBe(4);
		expect(res.omittedChunks).toBe(totalRaw - 4);
		expect(res.hasTruncatedSource).toBe(true);
		expect(chatSpy).toHaveBeenCalledTimes(4);
		// 멀티소스 균등 배분 검증 (doc1 2개, doc2 2개)
		expect(seenSources.filter((id) => id === 'doc1')).toHaveLength(2);
		expect(seenSources.filter((id) => id === 'doc2')).toHaveLength(2);
	});

	it('Map 요약 합계가 maxReduceInputChars를 초과하면 계층적 중간 Reduce를 거쳐 예산을 맞춘다', async () => {
		let reduceUserPrompt = '';
		const chatSpy = vi.fn().mockImplementation(async (messages: Array<{ content: string }>) => {
			const userText = messages[1]?.content ?? '';
			if (userText.startsWith('Condense the following')) {
				return { content: 'Condensed group summary' };
			}
			return {
				content: Array.from({ length: 75 }, (_, i) => `Summary point ${i + 1}. `).join(''),
			};
		});
		const streamSpy = vi.fn(
			async (
				messages: Array<{ content: string }>,
				_opts: unknown,
				onChunk: (chunk: string) => void,
			) => {
				reduceUserPrompt = messages[1]?.content ?? '';
				onChunk('# Condensed Final');
				return {};
			},
		);

		const provider = {
			providerId: 'openai',
			listModels: vi.fn(),
			chat: chatSpy,
			stream: streamSpy,
			embed: vi.fn(),
		} as unknown as ILLMProvider;

		const bigPayload: ExtractedSourcePayload = {
			sourceId: 'big',
			type: 'pdf',
			title: 'Huge Book',
			sourceRef: 'book.pdf',
			text: Array.from({ length: 4 }, () => 'Y'.repeat(11_000)).join('\n\n'),
		};

		const intermediateEvents: Array<[number, number]> = [];
		const res = await runMapReduceSynthesis({
			provider,
			modelId: 'gpt-4o-mini',
			payloads: [bigPayload],
			templateId: 'summary',
			maxReduceInputChars: 2_500,
			onIntermediateReduceProgress: (cur, total) => intermediateEvents.push([cur, total]),
		});

		expect(res.intermediateReduceCount).toBeGreaterThan(0);
		expect(intermediateEvents.length).toBe(res.intermediateReduceCount);
		expect(res.bodyMarkdown).toBe('# Condensed Final');
		expect(reduceUserPrompt).toContain('Condensed group summary');
		expect(reduceUserPrompt.length).toBeLessThanOrEqual(2_700);
	});

	it('buildMapTemplateHint는 comparison 및 paper 템플릿일 때 Map 시스템 프롬프트에 축 보존 힌트를 주입한다', async () => {
		expect(buildMapTemplateHint('comparison')).toContain('Comparison preservation focus');
		expect(buildMapTemplateHint('paper')).toContain('Paper review preservation focus');
		expect(buildMapTemplateHint('summary')).toBeNull();

		let capturedMapSystem = '';
		const chatSpy = vi.fn().mockImplementation(async (messages: Array<{ content: string }>) => {
			if (!capturedMapSystem) {
				capturedMapSystem = messages[0]?.content ?? '';
			}
			return { content: 'Chunk summary' };
		});
		const streamSpy = vi.fn(
			async (
				_messages: unknown,
				_opts: unknown,
				onChunk: (chunk: string) => void,
			) => {
				onChunk('# Final');
				return {};
			},
		);

		const provider = {
			providerId: 'openai',
			listModels: vi.fn(),
			chat: chatSpy,
			stream: streamSpy,
			embed: vi.fn(),
		} as unknown as ILLMProvider;

		await runMapReduceSynthesis({
			provider,
			modelId: 'gpt-4o-mini',
			payloads: [
				{
					sourceId: 's1',
					type: 'web',
					title: 'Source A',
					sourceRef: 'https://example.com/a',
					text: 'Alpha content.',
				},
			],
			templateId: 'comparison',
		});

		expect(capturedMapSystem).toContain('Comparison preservation focus');
	});

	it('Map/중간 Reduce에 reasoning: off 및 4096 토큰을 전달하고 잘림/빈 응답을 재시도하며 최종 Reduce 비표준 추론 태그를 제거한다', async () => {
		const chatSpy = vi
			.fn()
			.mockResolvedValueOnce({ content: '<|channel>thought only<channel|>', finishReason: 'MAX_TOKENS' })
			.mockResolvedValueOnce({ content: 'Recovered chunk summary', finishReason: 'stop' });
		const streamSpy = vi
			.fn()
			.mockImplementationOnce(async (_m: unknown, _o: unknown, onChunk: (c: string) => void) => {
				onChunk('<|channel>thought hidden<channel|># Partial');
				return { finishReason: 'MAX_TOKENS' };
			})
			.mockImplementationOnce(async (_m: unknown, _o: unknown, onChunk: (c: string) => void) => {
				onChunk('&lt;think&gt;brief&lt;/think&gt;# Complete Note');
				return { finishReason: 'stop' };
			});

		const provider = {
			providerId: 'google',
			listModels: vi.fn(),
			chat: chatSpy,
			stream: streamSpy,
			embed: vi.fn(),
		} as unknown as ILLMProvider;

		const res = await runMapReduceSynthesis({
			provider,
			modelId: 'gemini-2.5-flash',
			payloads: [
				{
					sourceId: 's1',
					type: 'web',
					title: 'Source A',
					sourceRef: 'https://example.com/a',
					text: 'Alpha content.',
				},
			],
			templateId: 'summary',
			maxOutputTokens: 1500,
		});

		expect(chatSpy).toHaveBeenCalledTimes(2);
		expect(chatSpy.mock.calls[0][1]).toMatchObject({
			maxOutputTokens: 4096,
			reasoning: { effort: 'off' },
		});
		expect(streamSpy).toHaveBeenCalledTimes(2);
		expect(streamSpy.mock.calls[0][1].maxOutputTokens).toBe(8192);
		expect(streamSpy.mock.calls[1][1]).toMatchObject({ reasoning: { effort: 'off' } });
		expect(res.bodyMarkdown).toBe('# Complete Note');
		expect(res.hasTruncatedSource).toBe(false);
	});

	it('reduceReasoning 옵션이 주어지면 최종 Reduce 스트리밍 1차 호출에 전달한다', async () => {
		const chatSpy = vi.fn().mockResolvedValue({
			content: 'Chunk summary',
			finishReason: 'stop',
		});
		const streamSpy = vi.fn(async (_m: unknown, _o: unknown, onChunk: (c: string) => void) => {
			onChunk('# Local Reduce Note');
			return { finishReason: 'stop' };
		});
		const provider = {
			providerId: 'ollama',
			listModels: vi.fn(),
			chat: chatSpy,
			stream: streamSpy,
			embed: vi.fn(),
		} as unknown as ILLMProvider;

		const res = await runMapReduceSynthesis({
			provider,
			modelId: 'qwen4:35b-a3b',
			payloads: [
				{
					sourceId: 's1',
					type: 'web',
					title: 'Source A',
					sourceRef: 'https://example.com/a',
					text: 'Alpha content.',
				},
			],
			templateId: 'summary',
			reduceReasoning: { effort: 'off' },
		});

		expect(streamSpy).toHaveBeenCalledTimes(1);
		expect(streamSpy.mock.calls[0][1]).toMatchObject({ reasoning: { effort: 'off' } });
		expect(res.bodyMarkdown).toBe('# Local Reduce Note');
	});
});
