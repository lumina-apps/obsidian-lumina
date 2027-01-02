import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { requestUrl } from 'obsidian';
import type { LLMProviderConfig } from '../../../shared/types/settings.types';
import { OpenAiSttEngine, resolveDefaultOpenAiSttModel, resolveOpenAiTranscriptionUrl } from '../stt/openaiSttEngine';

describe('openaiSttEngine', () => {
	const mockRequestUrl = requestUrl as unknown as ReturnType<typeof vi.fn>;

	beforeEach(() => {
		mockRequestUrl.mockReset();
	});

	afterEach(() => {
		vi.restoreAllMocks();
	});

	it('프로바이더 타입별 올바른 전사 URL을 계산한다', () => {
		expect(
			resolveOpenAiTranscriptionUrl({
				id: '1',
				type: 'openai',
				credential: 'sk',
				availableModels: [],
				isVerified: true,
			}),
		).toBe('https://api.openai.com/v1/audio/transcriptions');

		expect(
			resolveOpenAiTranscriptionUrl({
				id: '2',
				type: 'groq',
				credential: 'gsk',
				availableModels: [],
				isVerified: true,
			}),
		).toBe('https://api.groq.com/openai/v1/audio/transcriptions');

		expect(
			resolveOpenAiTranscriptionUrl({
				id: '3',
				type: 'custom',
				credential: '',
				baseUrl: 'http://localhost:8000/v1/',
				availableModels: [],
				isVerified: true,
			}),
		).toBe('http://localhost:8000/v1/audio/transcriptions');
	});

	it('verbose_json 응답의 타임스탬프 세그먼트에 offsetSec을 정확히 가산한다', async () => {
		const config: LLMProviderConfig = {
			id: 'g1',
			type: 'groq',
			credential: 'gsk-secret',
			availableModels: ['whisper-large-v3-turbo'],
			isVerified: true,
		};

		mockRequestUrl.mockResolvedValue({
			status: 200,
			text: '',
			json: {
				text: '첫 번째 문장 두 번째 문장',
				duration: 12,
				segments: [
					{ start: 0.5, end: 4.0, text: '첫 번째 문장' },
					{ start: 4.5, end: 11.0, text: '두 번째 문장' },
				],
			},
		});

		const engine = new OpenAiSttEngine(config);
		const blob = new Blob([new Uint8Array([1, 2, 3])], { type: 'audio/wav' });
		const res = await engine.transcribe(blob, 'chunk.wav', {
			offsetSec: 300,
			language: 'ko',
			promptHint: 'Lumina, Obsidian',
		});

		expect(mockRequestUrl).toHaveBeenCalledTimes(1);
		const callArg = mockRequestUrl.mock.calls[0][0] as {
			url: string;
			headers: Record<string, string>;
		};
		expect(callArg.url).toBe('https://api.groq.com/openai/v1/audio/transcriptions');
		expect(callArg.headers.Authorization).toBe('Bearer gsk-secret');

		expect(res.text).toBe('첫 번째 문장 두 번째 문장');
		expect(res.segments).toEqual([
			{ startSec: 300.5, endSec: 304, text: '첫 번째 문장' },
			{ startSec: 304.5, endSec: 311, text: '두 번째 문장' },
		]);
	});

	it('기본 STT 모델은 OpenAI는 gpt-transcribe, Groq은 whisper-large-v3-turbo, custom은 whisper-1을 반환한다', () => {
		expect(
			resolveDefaultOpenAiSttModel({
				id: 'o1',
				type: 'openai',
				credential: 'sk',
				availableModels: [],
				isVerified: true,
			}),
		).toBe('gpt-transcribe');
		expect(
			resolveDefaultOpenAiSttModel({
				id: 'g1',
				type: 'groq',
				credential: 'gsk',
				availableModels: [],
				isVerified: true,
			}),
		).toBe('whisper-large-v3-turbo');
		expect(
			resolveDefaultOpenAiSttModel({
				id: 'c1',
				type: 'custom',
				credential: '',
				baseUrl: 'http://localhost:8000',
				availableModels: [],
				isVerified: true,
			}),
		).toBe('whisper-1');
		expect(
			resolveDefaultOpenAiSttModel(
				{
					id: 'o1',
					type: 'openai',
					credential: 'sk',
					availableModels: [],
					isVerified: true,
				},
				'whisper-1',
			),
		).toBe('whisper-1');
	});

	it('OpenAI 기본 모델(gpt-transcribe)은 verbose_json을 건너뛰고 json 포맷으로 직접 요청한다', async () => {
		const config: LLMProviderConfig = {
			id: 'o1',
			type: 'openai',
			credential: 'sk-oai',
			availableModels: ['gpt-transcribe'],
			isVerified: true,
		};

		mockRequestUrl.mockResolvedValue({
			status: 200,
			text: '',
			json: { text: '최신 모델 전사 결과' },
		});

		const engine = new OpenAiSttEngine(config);
		const blob = new Blob([new Uint8Array([1, 2, 3])], { type: 'audio/webm' });
		const res = await engine.transcribe(blob, 'audio.webm', { offsetSec: 5 });

		expect(mockRequestUrl).toHaveBeenCalledTimes(1);
		const callArg = mockRequestUrl.mock.calls[0][0] as { body: ArrayBuffer };
		const bodyText = new TextDecoder().decode(callArg.body);
		expect(bodyText).toContain('gpt-transcribe');
		expect(bodyText).toContain('name="response_format"\r\n\r\njson');
		expect(bodyText).not.toContain('verbose_json');
		expect(res.text).toBe('최신 모델 전사 결과');
		expect(res.segments).toEqual([{ startSec: 5, endSec: 5, text: '최신 모델 전사 결과' }]);
	});

	it('verbose_json이 400으로 거부되면 json 포맷으로 1회 자동 폴백한다', async () => {
		const config: LLMProviderConfig = {
			id: 'o1',
			type: 'openai',
			credential: 'sk-oai',
			availableModels: ['whisper-1'],
			isVerified: true,
		};

		mockRequestUrl
			.mockRejectedValueOnce({ status: 400, message: 'verbose_json not supported' })
			.mockResolvedValueOnce({
				status: 200,
				text: '',
				json: { text: '폴백 전사 결과' },
			});

		const engine = new OpenAiSttEngine(config, 'whisper-1');
		const blob = new Blob([new Uint8Array([1, 2, 3])], { type: 'audio/webm' });
		const res = await engine.transcribe(blob, 'audio.webm', { offsetSec: 10 });

		expect(mockRequestUrl).toHaveBeenCalledTimes(2);
		expect(res.text).toBe('폴백 전사 결과');
		expect(res.segments).toEqual([{ startSec: 10, endSec: 10, text: '폴백 전사 결과' }]);
	});

	it('HTTP 429 일시 오류 시 지수 백오프 후 재시도해 전사에 성공한다', async () => {
		vi.useFakeTimers();
		try {
			const config: LLMProviderConfig = {
				id: 'o1',
				type: 'openai',
				credential: 'sk-oai',
				availableModels: ['whisper-1'],
				isVerified: true,
			};

			mockRequestUrl
				.mockRejectedValueOnce({ status: 429, headers: { 'Retry-After': '1' }, message: 'Rate limit' })
				.mockResolvedValueOnce({
					status: 200,
					text: '',
					json: { text: '재시도 전사 성공' },
				});

			const engine = new OpenAiSttEngine(config);
			const blob = new Blob([new Uint8Array([1, 2, 3])], { type: 'audio/wav' });
			const promise = engine.transcribe(blob, 'a.wav');

			await vi.advanceTimersByTimeAsync(1100);
			const res = await promise;
			expect(mockRequestUrl).toHaveBeenCalledTimes(2);
			expect(res.text).toBe('재시도 전사 성공');
		} finally {
			vi.useRealTimers();
		}
	});

	it('AbortSignal이 이미 중단된 상태면 요청을 보내지 않고 AbortError를 던진다', async () => {
		const config: LLMProviderConfig = {
			id: 'o1',
			type: 'openai',
			credential: 'sk-oai',
			availableModels: ['whisper-1'],
			isVerified: true,
		};
		const controller = new AbortController();
		controller.abort();

		const engine = new OpenAiSttEngine(config);
		const blob = new Blob([new Uint8Array([1, 2])], { type: 'audio/wav' });
		await expect(
			engine.transcribe(blob, 'a.wav', { signal: controller.signal }),
		).rejects.toThrow();
		expect(mockRequestUrl).not.toHaveBeenCalled();
	});

	it('후속 세그먼트의 start가 누락되거나 0으로 리셋되어도 00:00으로 튀지 않고 직전 종료 시각으로 보정한다', async () => {
		const config: LLMProviderConfig = {
			id: 'g1',
			type: 'groq',
			credential: 'gsk-secret',
			availableModels: ['whisper-large-v3-turbo'],
			isVerified: true,
		};

		mockRequestUrl.mockResolvedValue({
			status: 200,
			text: '',
			json: {
				text: '앞 문장 마지막 문장',
				duration: 20,
				segments: [
					{ start: 0, end: 14.5, text: '앞 문장' },
					{ start: 0, text: '마지막 문장' },
				],
			},
		});

		const engine = new OpenAiSttEngine(config);
		const blob = new Blob([new Uint8Array([1, 2])], { type: 'audio/wav' });
		const res = await engine.transcribe(blob, 'clip.wav', { offsetSec: 0 });

		expect(res.segments).toEqual([
			{ startSec: 0, endSec: 14.5, text: '앞 문장' },
			{ startSec: 14.5, endSec: 14.5, text: '마지막 문장' },
		]);
	});

	it('maxDirectAudioBytes가 OpenAI/Groq 25MB 제한을 고려한 24MB로 설정된다', () => {
		const engine = new OpenAiSttEngine({
			id: 'o1',
			type: 'openai',
			credential: 'sk-oai',
			availableModels: ['whisper-1'],
			isVerified: true,
		});
		expect(engine.maxDirectAudioBytes).toBe(24 * 1024 * 1024);
	});
});
