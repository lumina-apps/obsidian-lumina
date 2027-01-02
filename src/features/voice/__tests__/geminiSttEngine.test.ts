import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { requestUrl } from 'obsidian';
import type { LLMProviderConfig } from '../../../shared/types/settings.types';
import { GeminiSttEngine, resolveGeminiSttModel } from '../stt/geminiSttEngine';

describe('geminiSttEngine', () => {
	const mockRequestUrl = requestUrl as unknown as ReturnType<typeof vi.fn>;

	beforeEach(() => {
		mockRequestUrl.mockReset();
	});

	afterEach(() => {
		vi.restoreAllMocks();
	});

	it('Gemini API 키 헤더로 오디오를 전송하고 타임스탬프 JSON 응답에 offsetSec을 반영한다', async () => {
		const config: LLMProviderConfig = {
			id: 'gem-1',
			type: 'google',
			credential: 'AIza-test-key',
			availableModels: ['gemini-2.5-pro', 'gemini-2.5-flash'],
			isVerified: true,
		};

		mockRequestUrl.mockResolvedValue({
			status: 200,
			text: '',
			json: {
				candidates: [
					{
						content: {
							parts: [
								{
									text: JSON.stringify({
										text: '회의 시작합니다.',
										segments: [{ startSec: 1, endSec: 4, text: '회의 시작합니다.' }],
									}),
								},
							],
						},
					},
				],
			},
		});

		const engine = new GeminiSttEngine(config);
		const blob = new Blob([new Uint8Array([10, 20, 30])], { type: 'audio/mp4' });
		const res = await engine.transcribe(blob, 'rec.m4a', { offsetSec: 60, language: 'ko' });

		expect(mockRequestUrl).toHaveBeenCalledTimes(1);
		const callArg = mockRequestUrl.mock.calls[0][0] as {
			url: string;
			headers: Record<string, string>;
		};
		expect(callArg.url).toContain('gemini-2.5-flash:generateContent');
		expect(callArg.headers['x-goog-api-key']).toBe('AIza-test-key');

		expect(res.text).toBe('회의 시작합니다.');
		expect(res.segments).toEqual([{ startSec: 61, endSec: 64, text: '회의 시작합니다.' }]);
	});

	it('비-JSON 응답이 반환되어도 일반 텍스트 세그먼트로 안전하게 폴백한다', async () => {
		const config: LLMProviderConfig = {
			id: 'gem-1',
			type: 'google',
			credential: 'AIza-test-key',
			availableModels: ['gemini-2.5-flash'],
			isVerified: true,
		};

		mockRequestUrl.mockResolvedValue({
			status: 200,
			text: '',
			json: {
				candidates: [
					{
						content: {
							parts: [{ text: '일반 텍스트로 반환된 전사 내용' }],
						},
					},
				],
			},
		});

		const engine = new GeminiSttEngine(config);
		const blob = new Blob([new Uint8Array([1, 2])], { type: 'audio/webm' });
		const res = await engine.transcribe(blob, 'rec.webm', { offsetSec: 5 });

		expect(res.text).toBe('일반 텍스트로 반환된 전사 내용');
		expect(res.segments).toEqual([
			{ startSec: 5, endSec: 5, text: '일반 텍스트로 반환된 전사 내용' },
		]);
	});

	it('resolveGeminiSttModel은 TTS·이미지·Live·Native Audio 등 비전사 전용 모델을 제외하고 안정 Flash 모델을 우선 선택한다', () => {
		const config: LLMProviderConfig = {
			id: 'gem-1',
			type: 'google',
			credential: 'AIza-test-key',
			availableModels: [
				'gemini-embedding-001',
				'gemini-2.5-flash-preview-tts',
				'gemini-2.5-flash-image-preview',
				'gemini-2.5-flash-native-audio-preview-12-2025',
				'gemini-live-2.5-flash-preview',
				'gemini-1.0-pro-vision',
				'gemini-2.5-flash-lite',
				'gemini-2.5-flash',
			],
			isVerified: true,
		};

		expect(resolveGeminiSttModel(config)).toBe('gemini-2.5-flash');

		// 적격 모델이 전혀 없고 특수 전용 모델만 있는 경우에도 안전한 기본값으로 폴백
		const onlySpecial: LLMProviderConfig = {
			...config,
			availableModels: [
				'gemini-2.5-flash-preview-tts',
				'gemini-2.5-pro-preview-tts',
				'gemini-2.0-flash-preview-image-generation',
			],
		};
		expect(resolveGeminiSttModel(onlySpecial)).toBe('gemini-2.5-flash');
	});

	it('마지막 세그먼트의 startSec이 누락되거나 0으로 리셋·문자열 타임스탬프여도 단조 증가로 보정한다', async () => {
		const config: LLMProviderConfig = {
			id: 'gem-1',
			type: 'google',
			credential: 'AIza-test-key',
			availableModels: ['gemini-2.5-flash'],
			isVerified: true,
		};

		mockRequestUrl.mockResolvedValue({
			status: 200,
			text: '',
			json: {
				candidates: [
					{
						content: {
							parts: [
								{
									text: JSON.stringify({
										text: '시작 중간 마무리',
										segments: [
											{ startSec: 0, endSec: 8, text: '시작' },
											{ startSec: '00:10', endSec: '00:15', text: '중간' },
											{ startSec: 0, endSec: null, text: '마무리' },
										],
									}),
								},
							],
						},
					},
				],
			},
		});

		const engine = new GeminiSttEngine(config);
		const blob = new Blob([new Uint8Array([1, 2])], { type: 'audio/webm' });
		const res = await engine.transcribe(blob, 'rec.webm', { offsetSec: 0 });

		expect(res.segments).toEqual([
			{ startSec: 0, endSec: 8, text: '시작' },
			{ startSec: 10, endSec: 15, text: '중간' },
			{ startSec: 15, endSec: 15, text: '마무리' },
		]);
	});

	it('maxDirectAudioBytes가 Gemini 인라인 base64 한도를 고려한 14MB로 설정된다', () => {
		const engine = new GeminiSttEngine({
			id: 'gem-1',
			type: 'google',
			credential: 'AIza-test-key',
			availableModels: ['gemini-2.5-flash'],
			isVerified: true,
		});
		expect(engine.maxDirectAudioBytes).toBe(14 * 1024 * 1024);
	});
});
