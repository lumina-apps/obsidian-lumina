import type { WebSearchProviderConfig } from '../types/settings.types';

/** http:// 또는 https:// 스킴을 가진 유효한 URL인지 판별합니다. */
export function isValidHttpUrl(rawUrl: string | undefined): boolean {
	const trimmed = rawUrl?.trim();
	if (!trimmed) return false;
	try {
		const parsed = new URL(trimmed);
		return parsed.protocol === 'http:' || parsed.protocol === 'https:';
	} catch {
		return false;
	}
}

/** 웹 검색 provider에 필요한 설정(키/URL/CX)이 채워져 있는지 판별합니다. */
export function isWebSearchProviderConfigured(config: WebSearchProviderConfig | undefined): boolean {
	if (!config) return false;
	const apiKey = config.apiKey?.trim();

	switch (config.type) {
		case 'searxng':
			return isValidHttpUrl(config.baseUrl);
		case 'google':
			return !!apiKey && !!config.googleSearchEngineId?.trim();
		default:
			return !!apiKey;
	}
}
