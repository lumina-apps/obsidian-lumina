import { describe, it, expect } from 'vitest';
import { Platform } from 'obsidian';
import {
	buildChatModelOptions,
	buildEmbeddingModelOptions,
	buildDedicatedModelOptions,
	parseProviderModelValue,
	toProviderModelValue,
	flattenProviderModels,
	isFavoriteModel,
	toggleFavoriteModel,
	sortWithFavorites,
	sortModelOptionsWithFavorites,
	isEmbeddingModel,
	isRerankerModel,
	isNonChatModel,
	isDesktopOnlyProviderType,
	isProviderSupportedOnCurrentPlatform,
	findSupportedProvider,
	isRagEffectiveOnCurrentPlatform,
	warnIfReasoningModel,
	getModelContextLimit,
	getEffectiveContextLimit,
	isVisionUnsupportedModel,
} from './modelUtils';
import type { LLMProviderConfig, FavoriteModel } from '../types/settings.types';

describe('modelUtils', () => {
	const mockProviders: LLMProviderConfig[] = [
		{
			id: 'openai-1',
			type: 'openai',
			credential: 'key',
			availableModels: ['gpt-4o', 'text-embedding-3-small'],
			isVerified: true,
		},
		{
			id: 'anthropic-1',
			type: 'anthropic',
			credential: 'key',
			availableModels: ['claude-3-7-sonnet'],
			isVerified: true,
		},
		{
			id: 'claude-cli-1',
			type: 'cli-claude-code',
			credential: '',
			availableModels: ['claude-3-7-sonnet', 'claude-3-5-haiku'],
			isVerified: true,
		},
		{
			id: 'antigravity-cli-1',
			type: 'cli-antigravity',
			credential: '',
			availableModels: ['gemini-2.5-pro'],
			isVerified: true,
		},
		{
			id: 'ollama-1',
			type: 'ollama',
			credential: '',
			availableModels: ['llama3:latest', 'nomic-embed-text:latest'],
			isVerified: true,
		},
	];

	describe('buildChatModelOptions', () => {
		it('채팅용 모델 목록에는 CLI 프로바이더와 일반 LLM이 모두 포함된다', () => {
			const options = buildChatModelOptions(mockProviders);
			const values = options.map(o => o.value);
			expect(values).toContain('openai-1::gpt-4o');
			expect(values).toContain('anthropic-1::claude-3-7-sonnet');
			expect(values).toContain('claude-cli-1::claude-3-7-sonnet');
			expect(values).toContain('antigravity-cli-1::gemini-2.5-pro');
			expect(values).toContain('ollama-1::llama3:latest');
			// 로컬 모델 라벨에는 오해를 유발하는 경고 이모지(⚠️)가 붙지 않아야 함
			const ollamaOpt = options.find(o => o.value === 'ollama-1::llama3:latest');
			expect(ollamaOpt?.label).toBe('[Ollama] llama3:latest');
			expect(ollamaOpt?.label).not.toContain('⚠️');
			// 임베딩 전용 모델은 제외됨
			expect(values).not.toContain('openai-1::text-embedding-3-small');
		});

		it('리랭커 모델과 Google 비텍스트 모델은 채팅용 모델 목록에서 제외된다', () => {
			const providersWithNonChat: LLMProviderConfig[] = [
				{
					id: 'local-1',
					type: 'ollama',
					credential: '',
					availableModels: ['bge-reranker-v2-m3:latest', 'qwen3-reranker-0.6b', 'llama3:latest'],
					isVerified: true,
				},
				{
					id: 'google-1',
					type: 'google',
					credential: 'k',
					availableModels: ['gemini-2.5-flash-tts', 'imagen-3.0', 'gemini-2.5-flash'],
					isVerified: true,
				},
			];
			const values = buildChatModelOptions(providersWithNonChat).map(o => o.value);
			expect(values).toEqual(['local-1::llama3:latest', 'google-1::gemini-2.5-flash']);
		});
	});

	describe('buildEmbeddingModelOptions', () => {
		it('임베딩 모델 목록에서는 CLI 프로바이더가 무조건 제외된다', () => {
			const options = buildEmbeddingModelOptions(mockProviders);
			const values = options.map(o => o.value);
			expect(values).toContain('openai-1::text-embedding-3-small');
			expect(values).not.toContain('claude-cli-1::claude-3-7-sonnet');
			expect(values).not.toContain('antigravity-cli-1::gemini-2.5-pro');
		});
	});

	describe('buildDedicatedModelOptions (퀵액션, 태스크, 리랭커)', () => {
		it('보조 태스크 전용 모델 목록에서는 CLI 프로바이더가 제외된다', () => {
			const options = buildDedicatedModelOptions(mockProviders);
			const values = options.map(o => o.value);
			expect(values).toContain('openai-1::gpt-4o');
			expect(values).toContain('anthropic-1::claude-3-7-sonnet');
			expect(values).toContain('ollama-1::llama3:latest');
			// CLI 프로바이더는 완전히 제외됨
			expect(values).not.toContain('claude-cli-1::claude-3-7-sonnet');
			expect(values).not.toContain('claude-cli-1::claude-3-5-haiku');
			expect(values).not.toContain('antigravity-cli-1::gemini-2.5-pro');
			// 임베딩 모델도 제외됨
			expect(values).not.toContain('openai-1::text-embedding-3-small');
		});
	});

	describe('parseProviderModelValue & toProviderModelValue', () => {
		it('providerId와 modelId를 조합하고 파싱한다', () => {
			const val = toProviderModelValue('test-p', 'gpt-4o');
			expect(val).toBe('test-p::gpt-4o');

			const parsed = parseProviderModelValue(val);
			expect(parsed).toEqual({ providerId: 'test-p', modelId: 'gpt-4o' });
		});

		it('유효하지 않은 문자열은 null을 반환한다', () => {
			expect(parseProviderModelValue('invalid-value')).toBeNull();
		});
	});

	describe('favorite models utilities', () => {
		const favorites: FavoriteModel[] = [
			{ providerId: 'openai-1', modelId: 'gpt-4o' },
			{ providerId: 'anthropic-1', modelId: 'claude-3-7-sonnet' },
		];

		it('isFavoriteModel이 올바르게 즐겨찾기 여부를 판정한다', () => {
			expect(isFavoriteModel(favorites, 'openai-1', 'gpt-4o')).toBe(true);
			expect(isFavoriteModel(favorites, 'openai-1', 'other-model')).toBe(false);
			expect(isFavoriteModel(favorites, 'other-provider', 'gpt-4o')).toBe(false);
			expect(isFavoriteModel(undefined, 'openai-1', 'gpt-4o')).toBe(false);
			expect(isFavoriteModel([], 'openai-1', 'gpt-4o')).toBe(false);
		});

		it('toggleFavoriteModel이 즐겨찾기를 추가하거나 삭제한다', () => {
			// 추가
			const added = toggleFavoriteModel(favorites, 'ollama-1', 'llama3:latest');
			expect(added).toHaveLength(3);
			expect(added.some(f => f.providerId === 'ollama-1' && f.modelId === 'llama3:latest')).toBe(true);

			// 삭제
			const removed = toggleFavoriteModel(added, 'openai-1', 'gpt-4o');
			expect(removed).toHaveLength(2);
			expect(removed.some(f => f.providerId === 'openai-1' && f.modelId === 'gpt-4o')).toBe(false);

			// undefined에서 시작
			const fromEmpty = toggleFavoriteModel(undefined, 'openai-1', 'gpt-4o');
			expect(fromEmpty).toEqual([{ providerId: 'openai-1', modelId: 'gpt-4o' }]);
		});

		it('flattenProviderModels가 favoriteModels를 받아 isFavorite를 올바르게 설정한다', () => {
			const models = flattenProviderModels(mockProviders, favorites);
			const gpt4o = models.find(m => m.providerId === 'openai-1' && m.modelId === 'gpt-4o');
			const embedding = models.find(m => m.providerId === 'openai-1' && m.modelId === 'text-embedding-3-small');

			expect(gpt4o?.isFavorite).toBe(true);
			expect(embedding?.isFavorite).toBe(false);
		});

		it('sortWithFavorites가 즐겨찾기 모델을 맨 앞으로 정렬한다', () => {
			const models = flattenProviderModels(mockProviders, favorites);
			const sorted = sortWithFavorites(models);

			// 상위 2개가 즐겨찾기 모델이어야 함
			expect(sorted[0].isFavorite).toBe(true);
			expect(sorted[1].isFavorite).toBe(true);
			// 3번째부터는 일반 모델
			expect(sorted[2].isFavorite).toBe(false);
		});

		it('sortModelOptionsWithFavorites가 ModelOption 목록에서 즐겨찾기를 상단으로 정렬하고 별 표시를 추가한다', () => {
			const options = buildChatModelOptions(mockProviders);
			const sorted = sortModelOptionsWithFavorites(options, favorites);

			expect(sorted[0].value).toBe('openai-1::gpt-4o');
			expect(sorted[0].label).toContain('★');
			expect(sorted[1].value).toBe('anthropic-1::claude-3-7-sonnet');
			expect(sorted[1].label).toContain('★');
			expect(sorted[2].label).not.toContain('★');
		});
	});

	describe('isEmbeddingModel & warnIfReasoningModel undefined safety', () => {
		it('isEmbeddingModel은 modelId가 undefined/빈값이어도 오류 없이 안전하게 판정한다', () => {
			expect(isEmbeddingModel('openai', undefined)).toBe(false);
			expect(isEmbeddingModel('openai', '')).toBe(false);
			expect(isEmbeddingModel('custom', undefined)).toBe(true);
			expect(isEmbeddingModel('ollama', undefined)).toBe(true);
			expect(isEmbeddingModel('openai', 'text-embedding-3-large')).toBe(true);
			expect(isEmbeddingModel('openai', 'gpt-4o')).toBe(false);
			expect(isEmbeddingModel('ollama', 'nomic-embed-text:latest')).toBe(true);
			expect(isEmbeddingModel('ollama', 'bge-m3:latest')).toBe(true);
			expect(isEmbeddingModel('ollama', 'llama3:latest')).toBe(false);
		});

		it('isRerankerModel과 isNonChatModel은 리랭커·임베딩·Google 비텍스트 모델을 정확히 판정한다', () => {
			expect(isRerankerModel(undefined)).toBe(false);
			expect(isRerankerModel('')).toBe(false);
			expect(isRerankerModel('bge-reranker-v2-m3')).toBe(true);
			expect(isRerankerModel('jina-reranker-v2-base-multilingual')).toBe(true);
			expect(isRerankerModel('cohere/rerank-3.5')).toBe(true);
			expect(isRerankerModel('gpt-4o-mini')).toBe(false);

			expect(isNonChatModel('openai', undefined)).toBe(false);
			expect(isNonChatModel('ollama', 'bge-reranker-v2-m3')).toBe(true);
			expect(isNonChatModel('ollama', 'nomic-embed-text:latest')).toBe(true);
			expect(isNonChatModel('google', 'gemini-2.5-flash-tts')).toBe(true);
			expect(isNonChatModel('google', 'gemini-2.5-flash')).toBe(false);
			expect(isNonChatModel('openai', 'gpt-4o-mini')).toBe(false);
		});

		it('warnIfReasoningModel은 modelId가 undefined/빈값이어도 예외 없이 안전하게 동작한다', () => {
			expect(() => warnIfReasoningModel(undefined)).not.toThrow();
			expect(() => warnIfReasoningModel('')).not.toThrow();
			expect(() => warnIfReasoningModel('server1')).not.toThrow();
			expect(() => warnIfReasoningModel('deepseek-r1')).not.toThrow();
		});

		describe('getModelContextLimit', () => {
			it('알려진 모델 패턴에 대해 올바른 컨텍스트 윈도우를 반환한다', () => {
				expect(getModelContextLimit('gpt-4o')).toBe(128000);
				expect(getModelContextLimit('gpt-4o-mini')).toBe(128000);
				expect(getModelContextLimit('gpt-4.1')).toBe(1000000);
				expect(getModelContextLimit('gpt-4.1-mini')).toBe(1000000);
				expect(getModelContextLimit('gpt-4.5-preview')).toBe(128000);
				expect(getModelContextLimit('gpt-5')).toBe(400000);
				expect(getModelContextLimit('gpt-6-astra')).toBe(1050000);
				expect(getModelContextLimit('gpt-6.2-sol')).toBe(1050000);
				expect(getModelContextLimit('o4-mini')).toBe(128000);
				expect(getModelContextLimit('gpt-4')).toBe(8192);
				expect(getModelContextLimit('claude-3-5-sonnet-20241022')).toBe(200000);
				expect(getModelContextLimit('claude-3-7-sonnet')).toBe(200000);
				expect(getModelContextLimit('claude-sonnet-4-5')).toBe(200000);
				expect(getModelContextLimit('claude-opus-5-5')).toBe(1000000);
				expect(getModelContextLimit('claude-sonnet-5-6')).toBe(1000000);
				expect(getModelContextLimit('gemini-1.5-pro')).toBe(1000000);
				expect(getModelContextLimit('gemini-2.0-flash')).toBe(1000000);
				expect(getModelContextLimit('gemini-3')).toBe(1000000);
				expect(getModelContextLimit('gemini-helium')).toBe(1000000);
				expect(getModelContextLimit('google/gemini-helium')).toBe(1000000);
				expect(getModelContextLimit('gemini-carbon')).toBe(1000000);
				expect(getModelContextLimit('qwen/qwen3.8-27b')).toBe(128000);
				expect(getModelContextLimit('deepseek-chat')).toBe(128000);
				expect(getModelContextLimit('deepseek-v4-pro')).toBe(1000000);
				expect(getModelContextLimit('deepseek-flash')).toBe(1000000);
				expect(getModelContextLimit('grok-4.3')).toBe(1000000);
				expect(getModelContextLimit('grok-4.20')).toBe(1000000);
				expect(getModelContextLimit('grok-4.7')).toBe(500000);
				expect(getModelContextLimit('grok-4')).toBe(256000);
				expect(getModelContextLimit('grok-3')).toBe(131072);
				expect(getModelContextLimit('llama-3.1-70b')).toBe(128000);
				expect(getModelContextLimit('llama-3-8b')).toBe(8192);
				expect(getModelContextLimit('unknown-local-model', 'ollama')).toBe(32768);
				expect(getModelContextLimit('some-random-model')).toBe(128000);
				expect(getModelContextLimit(undefined)).toBe(128000);
			});
		});

		describe('getEffectiveContextLimit', () => {
			it('memoryMethod가 tokens인 경우 사용자의 maxContextTokens를 최우선 적용한다', () => {
				const limit = getEffectiveContextLimit('gpt-4o', {
					memoryMethod: 'tokens',
					maxContextTokens: 4000,
				});
				expect(limit).toBe(4000);
			});

			it('memoryMethod가 turns 또는 auto_summary인 경우 모델의 실제 한도를 적용한다', () => {
				const turnsLimit = getEffectiveContextLimit('gpt-4o', {
					memoryMethod: 'turns',
					maxContextTokens: 4000,
				});
				expect(turnsLimit).toBe(128000);

				const summaryLimit = getEffectiveContextLimit('claude-3-5-sonnet', {
					memoryMethod: 'auto_summary',
					maxContextTokens: 8000,
				});
				expect(summaryLimit).toBe(200000);
			});
		});
	});

	describe('Platform-aware provider filtering', () => {
		it('모바일 환경에서는 ollama, lmstudio, cli-* 프로바이더를 모델 목록에서 제외하고 데스크탑에서는 유지한다', () => {
			const origIsMobile = Platform.isMobile;
			const providersWithLmStudio: LLMProviderConfig[] = [
				...mockProviders,
				{
					id: 'lmstudio-1',
					type: 'lmstudio',
					credential: '',
					availableModels: ['qwen2.5-coder'],
					isVerified: true,
				},
			];

			try {
				expect(isDesktopOnlyProviderType('ollama')).toBe(true);
				expect(isDesktopOnlyProviderType('lmstudio')).toBe(true);
				expect(isDesktopOnlyProviderType('cli-claude-code')).toBe(true);
				expect(isDesktopOnlyProviderType('openai')).toBe(false);

				// 데스크탑: 모두 포함
				(Platform as { isMobile: boolean }).isMobile = false;
				expect(isProviderSupportedOnCurrentPlatform('ollama')).toBe(true);
				expect(buildChatModelOptions(providersWithLmStudio).map(o => o.value)).toEqual(
					expect.arrayContaining([
						'openai-1::gpt-4o',
						'ollama-1::llama3:latest',
						'lmstudio-1::qwen2.5-coder',
						'claude-cli-1::claude-3-7-sonnet',
					]),
				);

				// 모바일: 클라우드/커스텀만 남고 로컬/CLI 제외
				(Platform as { isMobile: boolean }).isMobile = true;
				expect(isProviderSupportedOnCurrentPlatform('ollama')).toBe(false);
				expect(isProviderSupportedOnCurrentPlatform('cli-claude-code')).toBe(false);
				expect(isProviderSupportedOnCurrentPlatform('openai')).toBe(true);

				const mobileChat = buildChatModelOptions(providersWithLmStudio).map(o => o.value);
				expect(mobileChat).toEqual(['openai-1::gpt-4o', 'anthropic-1::claude-3-7-sonnet']);

				const mobileEmbed = buildEmbeddingModelOptions(providersWithLmStudio).map(o => o.value);
				expect(mobileEmbed).toEqual(['openai-1::text-embedding-3-small']);

				const mobileDedicated = buildDedicatedModelOptions(providersWithLmStudio).map(o => o.value);
				expect(mobileDedicated).toEqual(['openai-1::gpt-4o', 'anthropic-1::claude-3-7-sonnet']);

				const mobileFlat = flattenProviderModels(providersWithLmStudio).map(m => m.providerId);
				expect(mobileFlat).toEqual(['openai-1', 'openai-1', 'anthropic-1']);

				expect(findSupportedProvider(providersWithLmStudio, 'ollama-1')).toBeUndefined();
				expect(findSupportedProvider(providersWithLmStudio, 'claude-cli-1')).toBeUndefined();
				expect(findSupportedProvider(providersWithLmStudio, 'openai-1')?.id).toBe('openai-1');

				expect(
					isRagEffectiveOnCurrentPlatform({
						ragEnabled: true,
						embedding: { mode: 'auto', providerId: '', modelId: '' },
						providers: providersWithLmStudio,
					}),
				).toBe(false);
				expect(
					isRagEffectiveOnCurrentPlatform({
						ragEnabled: true,
						embedding: { mode: 'custom', providerId: 'ollama-1', modelId: 'nomic-embed' },
						providers: providersWithLmStudio,
					}),
				).toBe(false);
				expect(
					isRagEffectiveOnCurrentPlatform({
						ragEnabled: true,
						embedding: { mode: 'custom', providerId: 'openai-1', modelId: 'text-embedding-3-small' },
						providers: providersWithLmStudio,
					}),
				).toBe(true);
			} finally {
				(Platform as { isMobile: boolean }).isMobile = origIsMobile;
			}
		});
	});

	describe('isVisionUnsupportedModel', () => {
		it('DeepSeek과 Groq은 모델 단위로 비전 지원 여부를 판별한다', () => {
			// DeepSeek 비전 모델 허용 / 미지원 모델 차단
			expect(isVisionUnsupportedModel('deepseek', 'deepseek-flash')).toBe(false);
			expect(isVisionUnsupportedModel('deepseek', 'deepseek-v4-flash')).toBe(false);
			expect(isVisionUnsupportedModel('deepseek', 'deepseek-v4.1-flash')).toBe(false);
			expect(isVisionUnsupportedModel('deepseek', 'deepseek-vl')).toBe(false);
			expect(isVisionUnsupportedModel('deepseek', 'deepseek-v4-pro')).toBe(true);
			expect(isVisionUnsupportedModel('deepseek', 'deepseek-chat')).toBe(true);
			expect(isVisionUnsupportedModel('deepseek', 'deepseek-reasoner')).toBe(true);
			expect(isVisionUnsupportedModel('deepseek', undefined)).toBe(true);
			expect(isVisionUnsupportedModel('openai', 'gpt-4o')).toBe(false);

			// Groq 비전 모델 허용
			expect(isVisionUnsupportedModel('groq', 'qwen/qwen3.6-27b')).toBe(false);
			expect(isVisionUnsupportedModel('groq', 'qwen/qwen3.8-27b')).toBe(false);
			expect(isVisionUnsupportedModel('groq', 'meta-models/muse-spark-open')).toBe(false);
			expect(isVisionUnsupportedModel('groq', 'meta-llama/llama-4-scout-17b-16e-instruct')).toBe(false);
			expect(isVisionUnsupportedModel('groq', 'meta-llama/llama-4-maverick-17b-128e-instruct')).toBe(false);

			// Groq 텍스트 전용 모델 차단
			expect(isVisionUnsupportedModel('groq', 'llama-3.3-70b-versatile')).toBe(true);
			expect(isVisionUnsupportedModel('groq', undefined)).toBe(true);
		});
	});
});

