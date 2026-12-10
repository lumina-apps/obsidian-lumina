import { describe, it, expect, vi } from 'vitest';
import type { ILLMProvider } from '../../../core/llm-providers';
import type { ExtractedSourcePayload } from '../../../shared/types/capture.types';
import { CaptureAbortError } from '../extractors/sourceDetector';
import {
	MAP_REDUCE_THRESHOLD_CHARS,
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
});
