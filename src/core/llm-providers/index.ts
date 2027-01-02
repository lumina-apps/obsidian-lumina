/**
 * index.ts — llm-providers 진입점
 *
 * - ILLMProvider 인터페이스 재내보내기
 * - createProvider(): LLMProviderConfig → ILLMProvider 팩토리
 * - isLocalProvider(): 로컬/클라우드 구분 헬퍼
 */

export type { ILLMProvider } from '../../shared/types/llm.types';

import { PROVIDER_CATEGORIES, PROVIDER_BASE_URLS } from '../../shared/types/settings.types';
import type { LLMProviderConfig, ProviderType } from '../../shared/types/settings.types';
import type { ILLMProvider } from '../../shared/types/llm.types';
import { OpenAIProvider } from './cloud/openai.provider';
import { AnthropicProvider } from './cloud/anthropic.provider';
import { GoogleProvider } from './cloud/google.provider';
import { OpenAICompatProvider } from './local/openaiCompat.provider';
import { CliAgentProvider } from './cli/cli-agent.provider';
import { t } from '../../shared/locales/helpers';
import { Platform } from 'obsidian';

/** URL이 로컬/사설 네트워크 엔드포인트인지 판별 */
export function isLocalEndpointUrl(baseUrl?: string): boolean {
	if (!baseUrl || !baseUrl.trim()) return true;
	try {
		const url = new URL(baseUrl.trim());
		const host = url.hostname.toLowerCase();
		return (
			host === 'localhost' ||
			host === '127.0.0.1' ||
			host === '0.0.0.0' ||
			host === '::1' ||
			host === '[::1]' ||
			host.endsWith('.local') ||
			host.startsWith('192.168.') ||
			host.startsWith('10.') ||
			/^172\.(1[6-9]|2\d|3[0-1])\./.test(host)
		);
	} catch {
		return true;
	}
}

/** 로컬/커스텀 LLM 여부 */
export function isLocalProvider(type: ProviderType, baseUrl?: string): boolean {
	if (PROVIDER_CATEGORIES[type] === 'local') return true;
	if (type === 'custom') return isLocalEndpointUrl(baseUrl);
	return false;
}

import { isCliProvider } from '../../shared/types/settings.types';
export { isCliProvider };

/**
 * LLMProviderConfig 에서 ILLMProvider 인스턴스를 생성합니다.
 *
 * @throws {Error} credential이 비어있거나 baseUrl이 비어있으면 에러
 */
export function createProvider(config: LLMProviderConfig): ILLMProvider {
	const { id, type } = config;
	const credential = config.credential?.trim() ?? '';
	const baseUrl = config.baseUrl?.trim();

	const category = PROVIDER_CATEGORIES[type];

	// 로컬이나 커스텀의 경우 URL이 필수
	if (category === 'local' || category === 'custom') {
		if (!baseUrl) {
			throw new Error(t('settings.providerErrors.missingUrl'));
		}
	} else if (category !== 'cli') {
		// 클라우드/애그리게이터의 경우 API Key가 필수 (CLI 제외)
		if (!credential) {
			throw new Error(t('settings.providerErrors.missingKey'));
		}
	}

	switch (type) {
		case 'cli-claude-code':
		case 'cli-codex':
		case 'cli-opencode':
		case 'cli-antigravity':
			if (Platform.isMobile) {
				throw new Error(t('settings.providerErrors.cliDesktopOnly'));
			}
			return new CliAgentProvider({
				...config,
				binaryPath: config.binaryPath?.trim(),
			});

		case 'openai':
			return new OpenAIProvider(id, credential);
		case 'anthropic':
			return new AnthropicProvider(id, credential, baseUrl);
		case 'google':
			return new GoogleProvider(id, credential, baseUrl);

		// OpenAI 호환 고정 URL 클라우드 서비스
		case 'xai':
		case 'deepseek':
		case 'groq':
		case 'openrouter': {
			const url = PROVIDER_BASE_URLS[type]!;
			return new OpenAICompatProvider(id, type, url, credential);
		}

		// 로컬 및 커스텀
		case 'ollama':
		case 'lmstudio':
			if (typeof Platform !== 'undefined' && Boolean(Platform?.isMobile)) {
				throw new Error(t('settings.connections.apiKey.mobileLocalWarning'));
			}
			return new OpenAICompatProvider(id, type, baseUrl!, credential || 'ollama');

		case 'custom': {
			return new OpenAICompatProvider(id, type, baseUrl!, credential || 'ollama');
		}

		default:
			throw new Error(t('settings.providerErrors.unknownType', { type: type }));
	}
}
