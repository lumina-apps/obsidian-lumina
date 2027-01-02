import { describe, it, expect } from 'vitest';
import {
	DEFAULT_IMAGE_TOKEN_ESTIMATE,
	estimateTokens,
	getCjkTokenWeight,
	getImageTokenEstimate,
	getNonCjkTokenWeight,
	resolveEffectiveVendor,
} from './tokenEstimator';

describe('tokenEstimator', () => {
	it('should return 0 for empty string or null/undefined-like input', () => {
		expect(estimateTokens('')).toBe(0);
	});

	it('should estimate English text at ~4 chars per token', () => {
		const text = 'This is a test message.'; // 23 chars -> 23 * 0.25 = 5.75 -> ceil = 6
		expect(estimateTokens(text)).toBe(6);
	});

	it('should estimate Korean text at ~1.5 tokens per char', () => {
		const text = '안녕하세요'; // 5 chars -> 5 * 1.5 = 7.5 -> ceil = 8
		expect(estimateTokens(text)).toBe(8);
	});

	it('should estimate mixed text correctly', () => {
		const text = '안녕하세요 Hello'; // 5 CJK, 6 other -> 7.5 + 1.5 = 9
		expect(estimateTokens(text)).toBe(9);
	});

	it('should correctly estimate Japanese and Chinese text', () => {
		const japanese = 'こんにちは世界'; // 7 chars CJK -> 7 * 1.5 = 10.5 -> ceil = 11
		expect(estimateTokens(japanese)).toBe(11);

		const chinese = '你好世界'; // 4 chars CJK -> 4 * 1.5 = 6
		expect(estimateTokens(chinese)).toBe(6);
	});

	it('should handle large text without errors', () => {
		const largeKorean = '가'.repeat(10000);
		expect(estimateTokens(largeKorean)).toBe(15000);

		const largeEnglish = 'a'.repeat(10000);
		expect(estimateTokens(largeEnglish)).toBe(2500);
	});

	it('should apply provider-specific CJK weights for OpenAI/Google/DeepSeek vs Anthropic/default', () => {
		const korean = '안녕하세요'; // 5 CJK chars
		// OpenAI / Google: 5 * 0.95 = 4.75 -> ceil = 5
		expect(estimateTokens(korean, 'openai')).toBe(5);
		expect(estimateTokens(korean, 'google')).toBe(5);
		expect(estimateTokens(korean, 'cli-codex')).toBe(5);
		// DeepSeek: CJK 0.9, 영문 0.3
		expect(getCjkTokenWeight('deepseek')).toBe(0.9);
		expect(getNonCjkTokenWeight('deepseek')).toBe(0.3);
		expect(estimateTokens(korean, 'deepseek')).toBe(5); // 5 * 0.9 = 4.5 -> ceil = 5
		expect(estimateTokens('a'.repeat(100), 'deepseek')).toBe(30); // 100 * 0.3 = 30
		// Anthropic / default: 5 * 1.5 = 7.5 -> ceil = 8
		expect(estimateTokens(korean, 'anthropic')).toBe(8);
		expect(estimateTokens(korean)).toBe(8);
	});

	it('should return provider-specific and model-generation image token estimates', () => {
		// 기본(modelId 미지정) 호환
		expect(getImageTokenEstimate('openai')).toBe(765);
		expect(getImageTokenEstimate('cli-codex')).toBe(765);
		expect(getImageTokenEstimate('google')).toBe(1_120);
		expect(getImageTokenEstimate('cli-antigravity')).toBe(1_120);
		expect(getImageTokenEstimate('anthropic')).toBe(DEFAULT_IMAGE_TOKEN_ESTIMATE);
		expect(getImageTokenEstimate()).toBe(DEFAULT_IMAGE_TOKEN_ESTIMATE);

		// OpenAI 세대별
		expect(getImageTokenEstimate('openai', 'gpt-5.4')).toBe(2_500);
		expect(getImageTokenEstimate('openai', 'gpt-6-astra')).toBe(2_500);
		expect(getImageTokenEstimate('openai', 'gpt-4.1-mini')).toBe(1_650);
		expect(getImageTokenEstimate('openai', 'gpt-5.1')).toBe(630);
		expect(getImageTokenEstimate('openai', 'gpt-4o')).toBe(765);

		// Anthropic 세대별
		expect(getImageTokenEstimate('anthropic', 'claude-opus-5-5')).toBe(3_000);
		expect(getImageTokenEstimate('anthropic', 'claude-sonnet-4-7')).toBe(3_000);
		expect(getImageTokenEstimate('anthropic', 'claude-fable-5-2')).toBe(3_000);
		expect(getImageTokenEstimate('anthropic', 'claude-sonnet-4-6')).toBe(1_600);

		// Google Gemini 세대별
		expect(getImageTokenEstimate('google', 'gemini-3.8-flash')).toBe(1_120);
		expect(getImageTokenEstimate('google', 'gemini-helium')).toBe(1_120);
		expect(getImageTokenEstimate('google', 'gemini-2.5-pro')).toBe(1_548);

		// Groq 비전 모델별
		expect(getImageTokenEstimate('groq', 'qwen/qwen3.8-27b')).toBe(2_048);
		expect(getImageTokenEstimate('groq', 'meta-models/muse-spark-open')).toBe(1_026);
		expect(getImageTokenEstimate('groq', 'llama-4-scout')).toBe(DEFAULT_IMAGE_TOKEN_ESTIMATE);
	});

	it('should infer effective vendor for multi-vendor providers like openrouter and cli-antigravity', () => {
		expect(resolveEffectiveVendor('openrouter', 'anthropic/claude-opus-5-5')).toBe('anthropic');
		expect(resolveEffectiveVendor('openrouter', 'openai/gpt-6-astra')).toBe('openai');
		expect(resolveEffectiveVendor('openrouter', 'google/gemini-3.8-flash')).toBe('google');
		expect(resolveEffectiveVendor('openrouter', 'deepseek/deepseek-chat')).toBe('deepseek');
		expect(resolveEffectiveVendor('cli-antigravity', 'claude-sonnet-5-5')).toBe('anthropic');

		expect(getImageTokenEstimate('openrouter', 'anthropic/claude-opus-5-5')).toBe(3_000);
		expect(getImageTokenEstimate('openrouter', 'openai/gpt-6-astra')).toBe(2_500);
		expect(getImageTokenEstimate('openrouter', 'google/gemini-3.8-flash')).toBe(1_120);
		expect(getImageTokenEstimate('cli-antigravity', 'claude-sonnet-5-5')).toBe(3_000);
		expect(getCjkTokenWeight('openrouter', 'deepseek/deepseek-chat')).toBe(0.9);
		expect(getCjkTokenWeight('cli-antigravity', 'claude-sonnet-5-5')).toBe(1.5);
	});
});

