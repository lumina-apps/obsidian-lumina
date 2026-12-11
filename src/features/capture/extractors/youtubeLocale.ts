/**
 * youtubeLocale.ts
 *
 * YouTube HTML/API 요청에 사용할 `hl` 및 `Accept-Language` 헤더를 결정합니다.
 */

import { get } from 'svelte/store';
import { currentLanguageStore } from '../../../shared/locales/helpers';

/**
 * 선호 언어 또는 현재 UI 언어로부터 YouTube 요청에 사용할 `hl` 및 `Accept-Language` 헤더를 결정합니다.
 */
export function resolveYouTubeLocale(preferredLangs?: readonly string[]): {
	hl: string;
	acceptLanguage: string;
} {
	const uiLang = get(currentLanguageStore);
	const fallbackUi = uiLang && uiLang !== 'system' ? uiLang : 'en';
	const candidates = [...(preferredLangs ?? []), fallbackUi, 'en'];
	const firstValid =
		candidates
			.map((l) => l?.trim())
			.find((l): l is string => Boolean(l && l !== 'auto' && l !== 'system')) ?? 'en';
	const normalized = firstValid.toLowerCase();
	if (normalized.startsWith('en')) {
		return { hl: 'en', acceptLanguage: 'en-US,en;q=0.9' };
	}
	const region = normalized === 'ko' ? 'ko-KR' : normalized === 'ja' ? 'ja-JP' : firstValid;
	return {
		hl: firstValid,
		acceptLanguage: `${region},${firstValid};q=0.9,en-US;q=0.8,en;q=0.7`,
	};
}
