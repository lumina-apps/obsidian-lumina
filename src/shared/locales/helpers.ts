import { writable, derived } from 'svelte/store';
import type { Translation, DeepPartial, TranslationKeys } from './locale.types';
import { debugLogger } from '../debugLogger';
import { decompressWorkerCode } from '../utils/workerCodec';

// 동적 JSON import 로더. esbuild에서 코드 스플리팅으로 별도 청크 분리
const localeLoaders: Record<string, () => Promise<{ default: DeepPartial<Translation> }>> = {
  ko: () => import('./ko.json'),
  ja: () => import('./ja.json'),
  zh: () => import('./zh.json'),
  'zh-tw': () => import('./zh-tw.json'),
  es: () => import('./es.json'),
  pt: () => import('./pt.json'),
  it: () => import('./it.json'),
  de: () => import('./de.json'),
  fr: () => import('./fr.json'),
  ru: () => import('./ru.json'),
};

import enJson from './en.json';

export type Language = 'en' | 'ko' | 'ja' | 'zh' | 'zh-tw' | 'es' | 'pt' | 'it' | 'de' | 'fr' | 'ru';

const rawEn = enJson as unknown as DeepPartial<Translation> & { __compressedLocaleBase64?: string };
// 프로덕션 번들에서는 en.json도 deflate+base64 모듈로 치환되므로 ensureEnLocaleLoaded()에서 1회 해제합니다.
let baseEnLocale: DeepPartial<Translation> = typeof rawEn.__compressedLocaleBase64 === 'string' ? {} : rawEn;
let enDecompressPromise: Promise<void> | null = null;

// 로드된 로캘 캐시 (baseEnLocale과 분리해 addDynamicLocale('en', mock) 후 getEnLocale()로 원본 복원 가능)
const loadedLocales: Record<string, DeepPartial<Translation>> = {
  en: baseEnLocale
};

/** 압축된 en.json이 아직 해제되지 않은 경우 1회 비동기 해제하여 캐시합니다. */
export async function ensureEnLocaleLoaded(): Promise<void> {
  const compressed = rawEn.__compressedLocaleBase64;
  if (typeof compressed !== 'string' || Object.keys(baseEnLocale).length > 0) {
    return;
  }
  if (!enDecompressPromise) {
    enDecompressPromise = (async () => {
      try {
        const jsonText = await decompressWorkerCode(compressed);
        const parsed = JSON.parse(jsonText) as DeepPartial<Translation>;
        baseEnLocale = parsed;
        if (!loadedLocales['en'] || Object.keys(loadedLocales['en']).length === 0) {
          loadedLocales['en'] = parsed;
        }
      } catch (e) {
        enDecompressPromise = null;
        debugLogger.logError('locale', e instanceof Error ? e : new Error(String(e)));
        throw e;
      }
    })();
  }
  await enDecompressPromise;
}

/**
 * en 트리 구조의 결정적 Object.keys() 순서를 따라 값 배열을 중첩 번역 객체로 복원합니다.
 * null/undefined 항목은 생략하여 기존 en 폴백 동작을 유지합니다.
 */
export function unflattenLocaleValues(
  enTemplate: Record<string, unknown>,
  values: unknown[],
): DeepPartial<Translation> {
  let cursor = 0;

  const rebuild = (node: Record<string, unknown>): Record<string, unknown> => {
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(node)) {
      const child = node[key];
      if (child !== null && typeof child === 'object' && !Array.isArray(child)) {
        const nested = rebuild(child as Record<string, unknown>);
        if (Object.keys(nested).length > 0) {
          out[key] = nested;
        }
      } else {
        const val = values[cursor++];
        if (val !== null && val !== undefined) {
          out[key] = val;
        }
      }
    }
    return out;
  };

  return rebuild(enTemplate) as DeepPartial<Translation>;
}

let currentLanguage: Language | 'system' = 'en';

export const currentLanguageStore = writable<Language | 'system'>('en');

export const tStore = derived(currentLanguageStore, () => {
  return (path: TranslationKeys, params?: Record<string, string | number>) => {
    return t(path, params);
  };
});

/** 런타임에 동적 로캘 추가 */
export function addDynamicLocale(lang: string, translation: DeepPartial<Translation>) {
  loadedLocales[lang] = translation;
}

/** 런타임에 등록된 동적 로캘 제거 (예: 시스템 번역 캐시 삭제 시) */
export function removeDynamicLocale(lang: string): void {
  if (lang !== 'en') {
    delete loadedLocales[lang];
  }
}

/** 현재 로드된 로캘 객체 반환 */
export function getCurrentLoadedLocale(): DeepPartial<Translation> {
  const lang = currentLanguage;
  if (lang !== 'en' && lang !== 'system' && loadedLocales[lang]) {
    return loadedLocales[lang];
  }
  return loadedLocales['en'] || baseEnLocale;
}

/** en 기본 로케일 객체 반환 */
export function getEnLocale(): DeepPartial<Translation> {
  return baseEnLocale;
}

/** 언어 설정 및 해당 locale JSON 로드. 실패 시 en 폴백 */
export async function setLanguage(lang: string): Promise<void> {
  debugLogger.logDebug('locale', `setLanguage called with: ${lang}`);
  await ensureEnLocaleLoaded();

  if (lang === 'system') {
    currentLanguage = 'system';
    currentLanguageStore.set('system');
    return;
  }

  // 이미 캐시되어 있으면 즉시 설정
  if (loadedLocales[lang]) {
    currentLanguage = lang as Language;
    currentLanguageStore.set(currentLanguage);
    return;
  }

  // 동적 로드 (프로덕션/esbuild 번들에서는 deflate+base64 압축 모듈을 해제)
  const loader = localeLoaders[lang];
  if (loader) {
    try {
      const mod = await loader() as unknown as {
        default?: DeepPartial<Translation>;
        __compressedLocaleBase64?: string;
        __compressedLocaleValuesBase64?: string;
      };
      if (typeof mod.__compressedLocaleValuesBase64 === 'string') {
        const jsonText = await decompressWorkerCode(mod.__compressedLocaleValuesBase64);
        const values = JSON.parse(jsonText) as unknown[];
        loadedLocales[lang] = unflattenLocaleValues(
          baseEnLocale as Record<string, unknown>,
          values,
        );
      } else if (typeof mod.__compressedLocaleBase64 === 'string') {
        const jsonText = await decompressWorkerCode(mod.__compressedLocaleBase64);
        loadedLocales[lang] = JSON.parse(jsonText) as DeepPartial<Translation>;
      } else {
        loadedLocales[lang] = mod.default || (mod as unknown as DeepPartial<Translation>);
      }
      currentLanguage = lang as Language;
      debugLogger.logDebug('locale', `Loaded locale: ${lang}`);
    } catch (e) {
      debugLogger.logWarn('locale', `Failed to load locale "${lang}", falling back to en: ${e}`);
      currentLanguage = 'en';
    }
  } else {
    // 지원되지 않는 언어 → en 폴백
    debugLogger.logWarn('locale', `Unsupported language: "${lang}", falling back to en`);
    currentLanguage = 'en';
  }

  currentLanguageStore.set(currentLanguage);
}

export function getLanguage(): string {
  return currentLanguage;
}

/** 점 경로 키로 번역 텍스트 조회. 누락 시 en 폴백, {{key}} 치환 지원 */
export function t(path: TranslationKeys, params?: Record<string, string | number>): string {
  const keys = path.split('.') as string[];

  // 현재 언어로 먼저 시도
  const lang = currentLanguage;
  if (lang !== 'en' && lang !== 'system') {
    const locale = loadedLocales[lang];
    if (locale) {
      const val = resolvePath(locale, keys);
      if (typeof val === 'string') {
        return interpolate(val, params);
      }
    }
  }

  // system 언어 fallback
  if (lang === 'system') {
    const systemLocale = loadedLocales['system'];
    if (systemLocale) {
      const val = resolvePath(systemLocale, keys);
      if (typeof val === 'string') {
        return interpolate(val, params);
      }
    }
  }

  // en 폴백
  const enLocale = loadedLocales['en'];
  if (enLocale) {
    const val = resolvePath(enLocale, keys);
    if (typeof val === 'string') {
      return interpolate(val, params);
    }
  }

  // 어떤 로캘에도 없으면 키 경로 자체 반환
  return path;
}

/** 중첩 객체에서 점 경로로 값 조회 */
function resolvePath(obj: Record<string, unknown>, keys: string[]): unknown {
  let value: unknown = obj;
  for (const key of keys) {
    if (value && typeof value === 'object') {
      value = (value as Record<string, unknown>)[key];
    } else {
      return undefined;
    }
  }
  return value;
}

/** {{key}} 템플릿 변수 치환 */
function interpolate(template: string, params?: Record<string, string | number>): string {
  if (!params) return template;
  let result = template;
  for (const [k, v] of Object.entries(params)) {
    const replacement = String(v);
    result = result.replace(new RegExp(`{{${k}}}`, 'g'), () => replacement);
  }
  return result;
}

/** 브라우저 시스템 로케일 반환 */
export function getSystemLocale(): string {
	return navigator.language ?? 'Unknown';
}

/** README URL 언어 suffix 반환 */
export function getLangSuffix(language: string): string {
	if (language === 'system') {
		const navLang = (window.navigator.language || 'en').toLowerCase();
		if (navLang.startsWith('zh')) {
			return navLang === 'zh-tw' || navLang === 'zh-hk' ? 'ZH_TW' : 'ZH';
		}
		return navLang.split('-')[0].toUpperCase();
	}
	return language.toUpperCase().replace('-', '_');
}