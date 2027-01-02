/**
 * voicePreferences.ts
 *
 * 사용자 설정(plugin.settings.voiceNote)의 기본값 머지 및 안전 저장 헬퍼.
 * 기존 사용자의 data.json을 오염시키지 않기 위해 사용자가 명시적으로 변경할 때만
 * settings.voiceNote 필드를 생성하여 저장합니다.
 */

import { normalizePath, Platform, TFile, type App } from 'obsidian';
import type LuminaPlugin from '../../main';
import type { LuminaSettings } from '../../core/settings/settings.types';
import { syncSettingsStore } from '../../core/store/settingsStore';
import { getLanguage, t } from '../../shared/locales/helpers';
import type { TranslationKeys } from '../../shared/locales/locale.types';
import {
	PROVIDER_LABELS,
	type LLMProviderConfig,
	type ProviderType,
} from '../../shared/types/settings.types';
import type {
	ResolvedVoiceSttInfo,
	VoiceNotePreferences,
	VoiceStudioSaveMode,
	VoiceTemplateId,
} from '../../shared/types/voice.types';
import {
	isEmbeddingModel,
	isGoogleNonTextModel,
	isProviderSupportedOnCurrentPlatform,
} from '../../shared/utils/modelUtils';

export {
	createStarterVoiceTemplateFile,
	validateVoiceCustomTemplatePath,
} from './llm/voiceCustomTemplate';

/** 음성 노트 출력 템플릿 메타데이터 항목 */
export interface VoiceTemplateSpec {
	id: VoiceTemplateId;
	shortLabelKey: TranslationKeys;
	longLabelKey: TranslationKeys;
	proOnly: boolean;
}

/** UI·설정에서 공용으로 사용하는 음성 노트 출력 템플릿 5종 정의 */
export const VOICE_TEMPLATE_SPECS: readonly VoiceTemplateSpec[] = [
	{
		id: 'verbatim',
		shortLabelKey: 'voiceNote.templates.verbatim',
		longLabelKey: 'voiceNote.settings.defaultTemplate.verbatim',
		proOnly: false,
	},
	{
		id: 'clean',
		shortLabelKey: 'voiceNote.templates.clean',
		longLabelKey: 'voiceNote.settings.defaultTemplate.clean',
		proOnly: false,
	},
	{
		id: 'daily-journal',
		shortLabelKey: 'voiceNote.templates.dailyJournal',
		longLabelKey: 'voiceNote.settings.defaultTemplate.dailyJournal',
		proOnly: false,
	},
	{
		id: 'meeting',
		shortLabelKey: 'voiceNote.templates.meeting',
		longLabelKey: 'voiceNote.settings.defaultTemplate.meeting',
		proOnly: true,
	},
	{
		id: 'custom',
		shortLabelKey: 'voiceNote.templates.custom',
		longLabelKey: 'voiceNote.settings.defaultTemplate.custom',
		proOnly: true,
	},
];

/** UI 드롭다운·칩 버튼 렌더링용 음성 노트 템플릿 옵션 */
export interface VoiceTemplateOption {
	id: VoiceTemplateId;
	label: string;
	dropdownLabel: string;
	locked: boolean;
}

/**
 * 지정한 음성 노트 템플릿의 로케일 라벨 키를 반환합니다.
 */
export function getVoiceTemplateLabelKey(
	templateId: VoiceTemplateId,
	labelStyle: 'short' | 'long' = 'short',
): TranslationKeys {
	const spec =
		VOICE_TEMPLATE_SPECS.find((item) => item.id === templateId) ??
		VOICE_TEMPLATE_SPECS.find((item) => item.id === 'clean');
	if (!spec) {
		return labelStyle === 'long'
			? 'voiceNote.settings.defaultTemplate.clean'
			: 'voiceNote.templates.clean';
	}
	return labelStyle === 'long' ? spec.longLabelKey : spec.shortLabelKey;
}

/**
 * 라이선스 등급(Pro/무료)에 맞게 정렬된 음성 노트 템플릿 옵션 목록을 생성합니다.
 * Svelte 컴포넌트에서는 언어 전환 반응성을 위해 `translate: $tStore`를 전달하세요.
 */
export function getVoiceTemplateOptions(
	isPro: boolean,
	options?: {
		labelStyle?: 'short' | 'long';
		translate?: (key: TranslationKeys) => string;
	},
): VoiceTemplateOption[] {
	const labelStyle = options?.labelStyle ?? 'short';
	const translate = options?.translate ?? ((key: TranslationKeys) => t(key));
	return VOICE_TEMPLATE_SPECS.map((spec) => {
		const locked = spec.proOnly && !isPro;
		const label = translate(labelStyle === 'long' ? spec.longLabelKey : spec.shortLabelKey);
		return {
			id: spec.id,
			label,
			dropdownLabel: locked ? `${label} 🔒 PRO` : label,
			locked,
		};
	});
}

/**
 * 주어진 볼트 파일 경로가 설정된 커스텀 음성 템플릿 파일 경로와 동일한지 판별합니다.
 */
export function isVoiceCustomTemplatePath(
	path: string | null | undefined,
	customTemplatePath: string | null | undefined,
): boolean {
	const trimmedPath = path?.trim();
	const trimmedTemplate = customTemplatePath?.trim();
	if (!trimmedPath || !trimmedTemplate) return false;
	return normalizePath(trimmedPath) === normalizePath(trimmedTemplate);
}

/**
 * 스튜디오 existing-note 저장 모드에서 사용할 대상 마크다운 노트 경로를 해석합니다.
 * `lastActiveMarkdownPath` 폴백 시에는 커스텀 템플릿 파일을 제외하며,
 * `excludeCustomTemplateTarget` 지정 시 명시적 `studioTargetNotePath`도 커스텀 템플릿이면 제외합니다.
 */
export function resolveVoiceStudioExistingTargetPath(
	state: {
		studioTargetNotePath: string | null;
		lastActiveMarkdownPath: string | null;
	},
	customTemplatePath: string | null | undefined,
	options?: { excludeCustomTemplateTarget?: boolean },
): string | null {
	if (state.studioTargetNotePath) {
		if (
			!options?.excludeCustomTemplateTarget ||
			!isVoiceCustomTemplatePath(state.studioTargetNotePath, customTemplatePath)
		) {
			return state.studioTargetNotePath;
		}
	}
	if (
		state.lastActiveMarkdownPath &&
		!isVoiceCustomTemplatePath(state.lastActiveMarkdownPath, customTemplatePath)
	) {
		return state.lastActiveMarkdownPath;
	}
	return null;
}

/**
 * 스튜디오 초안 모드의 저장 대상 설정에서 템플릿 `{{title}}` 및 문맥 제목을 계산합니다.
 */
export function resolveVoiceStudioDraftTitle(
	app: App,
	state: {
		studioSaveMode: VoiceStudioSaveMode;
		studioNoteTitle: string;
		studioTargetNotePath: string | null;
		lastActiveMarkdownPath: string | null;
	},
	customTemplatePath: string | null | undefined,
): string | undefined {
	if (state.studioSaveMode === 'new-note') {
		return state.studioNoteTitle.trim() || undefined;
	}
	if (state.studioSaveMode === 'existing-note') {
		const candidatePath = resolveVoiceStudioExistingTargetPath(state, customTemplatePath);
		const abs = candidatePath ? app.vault.getAbstractFileByPath(candidatePath) : null;
		if (abs instanceof TFile) {
			return abs.basename;
		}
	}
	return undefined;
}

/** 무료(Freemium) 티어에서 허용되는 음성 노트 출력 템플릿 목록 */
export const FREE_VOICE_TEMPLATES: ReadonlySet<VoiceTemplateId> = new Set([
	'verbatim',
	'clean',
	'daily-journal',
]);

/**
 * 지정한 음성 노트 템플릿이 무료(Freemium) 티어에서 허용되는지 판별합니다.
 */
export function isFreeVoiceTemplate(templateId: VoiceTemplateId): boolean {
	return FREE_VOICE_TEMPLATES.has(templateId);
}

/**
 * 현재 라이선스 등급(Pro/무료)에 맞게 유효한 음성 노트 템플릿을 결정합니다.
 * 무료 티어에서 Pro 전용 템플릿(예: 'meeting')이 지정된 경우 'clean'으로 안전 폴백합니다.
 */
export function resolveEffectiveVoiceTemplate(
	templateId: VoiceTemplateId,
	isPro: boolean,
): VoiceTemplateId {
	if (isPro || isFreeVoiceTemplate(templateId)) {
		return templateId;
	}
	return 'clean';
}

/**
 * 현재 라이선스 등급(Pro/무료)에 맞게 Voice-to-Note 유효 설정을 정제합니다.
 * 무료 티어에서는 BYOK 비용 통제를 위한 전용 LLM 모델 지정은 유지하되, Pro 전용 자동 위키링크·고유명사 사전은 비활성화합니다.
 */
export function resolveEffectiveVoicePreferences(
	prefs: Required<VoiceNotePreferences>,
	isPro: boolean,
): Required<VoiceNotePreferences> {
	if (isPro) {
		return prefs;
	}
	return {
		...prefs,
		defaultTemplate: resolveEffectiveVoiceTemplate(prefs.defaultTemplate, false),
		customTemplatePath: '',
		autoWikiLink: false,
		customVocabulary: [],
	};
}

/** 로컬 온디바이스 Whisper 스튜디오 드롭다운용 주요 언어 프리셋 (자국어 표기) */
export const LOCAL_WHISPER_LANGUAGE_PRESETS: ReadonlyArray<{ code: string; label: string }> = [
	{ code: 'ko', label: '한국어 (ko)' },
	{ code: 'en', label: 'English (en)' },
	{ code: 'ja', label: '日本語 (ja)' },
	{ code: 'zh', label: '中文 (zh)' },
	{ code: 'de', label: 'Deutsch (de)' },
	{ code: 'es', label: 'Español (es)' },
	{ code: 'fr', label: 'Français (fr)' },
	{ code: 'it', label: 'Italiano (it)' },
	{ code: 'pt', label: 'Português (pt)' },
	{ code: 'nl', label: 'Nederlands (nl)' },
	{ code: 'pl', label: 'Polski (pl)' },
	{ code: 'sv', label: 'Svenska (sv)' },
	{ code: 'no', label: 'Norsk (no)' },
	{ code: 'da', label: 'Dansk (da)' },
	{ code: 'fi', label: 'Suomi (fi)' },
	{ code: 'cs', label: 'Čeština (cs)' },
	{ code: 'hu', label: 'Magyar (hu)' },
	{ code: 'ro', label: 'Română (ro)' },
	{ code: 'el', label: 'Ελληνικά (el)' },
	{ code: 'uk', label: 'Українська (uk)' },
	{ code: 'ru', label: 'Русский (ru)' },
	{ code: 'tr', label: 'Türkçe (tr)' },
	{ code: 'ar', label: 'العربية (ar)' },
	{ code: 'he', label: 'עברית (he)' },
	{ code: 'hi', label: 'हिन्दी (hi)' },
	{ code: 'vi', label: 'Tiếng Việt (vi)' },
	{ code: 'th', label: 'ไทย (th)' },
	{ code: 'id', label: 'Bahasa Indonesia (id)' },
];

/**
 * 로컬 Whisper에 전달할 ISO-639-1/2 언어 코드를 정규화합니다. (예: 'ko-KR' -> 'ko', 'auto'/잘못된 값 -> '')
 */
export function normalizeWhisperLanguageCode(raw?: string): string {
	const trimmed = (raw ?? '').trim().toLowerCase();
	if (!trimmed || trimmed === 'auto') return '';
	const base = trimmed.split(/[-_]/)[0] ?? '';
	return /^[a-z]{2,3}$/.test(base) ? base : '';
}

/**
 * 로컬 Whisper 실행 시 실제 적용할 언어 코드를 결정합니다.
 * 우선순위: `localWhisperLanguage` → 기존 수동 지정 `language`(`auto` 제외) → 현재 UI 언어 → `'en'`
 */
export function resolveEffectiveLocalWhisperLanguage(
	prefs: Pick<Required<VoiceNotePreferences>, 'localWhisperLanguage' | 'language'>,
	uiLanguage?: string,
): string {
	const explicitLocal = normalizeWhisperLanguageCode(prefs.localWhisperLanguage);
	if (explicitLocal) return explicitLocal;

	const legacyExplicit = normalizeWhisperLanguageCode(prefs.language);
	if (legacyExplicit) return legacyExplicit;

	return normalizeWhisperLanguageCode(uiLanguage ?? getLanguage()) || 'en';
}

/**
 * 현재 STT 엔진 종류(로컬 Whisper vs 클라우드 API)에 맞는 언어 인자를 결정합니다.
 * - 로컬 Whisper: 자동 감지를 지원하지 않으므로 스튜디오 선택 언어(미지정 시 기존 레거시 값·UI 언어)를 반환합니다.
 * - 클라우드 STT(OpenAI/Groq/Gemini): 다국어 자동 감지를 위해 항상 `'auto'`를 반환합니다.
 */
export function resolveSttLanguageForEngine(
	engineId: string,
	prefs: Pick<Required<VoiceNotePreferences>, 'localWhisperLanguage' | 'language'>,
	uiLanguage?: string,
): string {
	if (engineId === 'stt-local-whisper') {
		return resolveEffectiveLocalWhisperLanguage(prefs, uiLanguage);
	}
	return 'auto';
}

/** Voice-to-Note 기본 설정값 (메모리 머지 전용, data.json에 자동 주입하지 않음) */
export const DEFAULT_VOICE_PREFERENCES: Required<VoiceNotePreferences> = {
	recordMode: 'post-process',
	audioStorageMode: 'vault',
	audioFolder: 'Attachments/Voice',
	noteFolder: '',
	defaultTemplate: 'clean',
	customTemplatePath: '',
	sttMode: 'auto',
	sttProviderId: '',
	sttModelId: '',
	llmProviderId: '',
	llmModelId: '',
	localWhisperModel: 'Xenova/whisper-small',
	localWhisperDevice: 'auto',
	includeRawTranscript: true,
	autoWikiLink: true,
	customVocabulary: [],
	language: 'auto',
	localWhisperLanguage: '',
	showRibbonIcon: false,
	mobileCaptureMode: 'auto',
	outputTarget: 'auto',
	dailyNoteHeading: '',
};

/**
 * 현재 설정에서 Voice-to-Note 유효 설정을 복사본으로 반환합니다.
 * 원본 settings 객체는 절대 변경하지 않습니다.
 */
export function getVoicePreferences(settings: LuminaSettings): Required<VoiceNotePreferences> {
	const saved = settings.voiceNote;
	if (!saved) {
		return {
			...DEFAULT_VOICE_PREFERENCES,
			customVocabulary: [...DEFAULT_VOICE_PREFERENCES.customVocabulary],
		};
	}

	return {
		recordMode: saved.recordMode ?? DEFAULT_VOICE_PREFERENCES.recordMode,
		audioStorageMode: saved.audioStorageMode ?? DEFAULT_VOICE_PREFERENCES.audioStorageMode,
		audioFolder: saved.audioFolder?.trim() || DEFAULT_VOICE_PREFERENCES.audioFolder,
		noteFolder: saved.noteFolder?.trim() ?? DEFAULT_VOICE_PREFERENCES.noteFolder,
		defaultTemplate: saved.defaultTemplate ?? DEFAULT_VOICE_PREFERENCES.defaultTemplate,
		customTemplatePath:
			saved.customTemplatePath?.trim() ?? DEFAULT_VOICE_PREFERENCES.customTemplatePath,
		sttMode: saved.sttMode ?? DEFAULT_VOICE_PREFERENCES.sttMode,
		sttProviderId: saved.sttProviderId ?? DEFAULT_VOICE_PREFERENCES.sttProviderId,
		sttModelId: saved.sttModelId ?? DEFAULT_VOICE_PREFERENCES.sttModelId,
		llmProviderId: saved.llmProviderId ?? DEFAULT_VOICE_PREFERENCES.llmProviderId,
		llmModelId: saved.llmModelId ?? DEFAULT_VOICE_PREFERENCES.llmModelId,
		// 로컬 Whisper는 품질 편차가 큰 tiny/base 대신 whisper-small 단일 모델로 고정
		localWhisperModel: DEFAULT_VOICE_PREFERENCES.localWhisperModel,
		localWhisperDevice:
			saved.localWhisperDevice === 'webgpu' || saved.localWhisperDevice === 'wasm' || saved.localWhisperDevice === 'auto'
				? saved.localWhisperDevice
				: 'auto',
		includeRawTranscript: saved.includeRawTranscript ?? DEFAULT_VOICE_PREFERENCES.includeRawTranscript,
		autoWikiLink: saved.autoWikiLink ?? DEFAULT_VOICE_PREFERENCES.autoWikiLink,
		customVocabulary: Array.isArray(saved.customVocabulary)
			? [...saved.customVocabulary]
			: [...DEFAULT_VOICE_PREFERENCES.customVocabulary],
		language: saved.language ?? DEFAULT_VOICE_PREFERENCES.language,
		localWhisperLanguage:
			normalizeWhisperLanguageCode(saved.localWhisperLanguage) ||
			DEFAULT_VOICE_PREFERENCES.localWhisperLanguage,
		showRibbonIcon: saved.showRibbonIcon ?? DEFAULT_VOICE_PREFERENCES.showRibbonIcon,
		mobileCaptureMode: saved.mobileCaptureMode ?? DEFAULT_VOICE_PREFERENCES.mobileCaptureMode,
		outputTarget: saved.outputTarget === 'daily-note' ? 'daily-note' : DEFAULT_VOICE_PREFERENCES.outputTarget,
		dailyNoteHeading: saved.dailyNoteHeading?.trim() ?? DEFAULT_VOICE_PREFERENCES.dailyNoteHeading,
	};
}

/**
 * Voice-to-Note 설정 일부를 저장하고 반응형 스토어를 동기화합니다.
 */
export async function updateVoicePreferences(
	plugin: LuminaPlugin,
	patch: Partial<VoiceNotePreferences>,
): Promise<void> {
	const current = plugin.settings.voiceNote ? { ...plugin.settings.voiceNote } : {};
	const next: VoiceNotePreferences = {
		...current,
		...patch,
		...(patch.customVocabulary
			? { customVocabulary: [...patch.customVocabulary] }
			: current.customVocabulary
				? { customVocabulary: [...current.customVocabulary] }
				: {}),
	};

	plugin.settings.voiceNote = next;
	await plugin.saveSettings();
	syncSettingsStore(plugin.settings);
}

/**
 * 쉼표 또는 줄바꿈으로 구분된 고유명사 입력 문자열을 배열로 파싱합니다.
 */
export function parseCustomVocabulary(raw: string): string[] {
	const seen = new Set<string>();
	const result: string[] = [];
	for (const token of raw.split(/[,\n\r]+/)) {
		const trimmed = token.trim();
		if (!trimmed) continue;
		const key = trimmed.toLowerCase();
		if (seen.has(key)) continue;
		seen.add(key);
		result.push(trimmed);
	}
	return result;
}

/**
 * 고유명사 배열을 설정 텍스트 영역 표시용 문자열로 직렬화합니다.
 */
export function formatCustomVocabulary(terms: readonly string[]): string {
	return terms.join(', ');
}

/** 오디오 전사(STT) API를 지원하는 프로바이더 타입 목록 */
const STT_SUPPORTED_PROVIDER_TYPES: ReadonlySet<ProviderType> = new Set<ProviderType>([
	'groq',
	'openai',
	'google',
	'custom',
]);

/**
 * 연결된 프로바이더 목록에서 STT를 지원하는 검증 완료 프로바이더만 필터링합니다.
 */
export function getSttCapableProviders(
	providers: readonly LLMProviderConfig[],
): LLMProviderConfig[] {
	return providers.filter((p) => {
		if (!p.isVerified) return false;
		if (!STT_SUPPORTED_PROVIDER_TYPES.has(p.type)) return false;
		if (p.type === 'custom' && !p.baseUrl?.trim()) return false;
		if (p.type !== 'custom' && !p.credential?.trim()) return false;
		return true;
	});
}

/** 자동 탐색 시 STT 프로바이더 우선순위 (sttResolver.ts와 동일) */
const STT_AUTO_PROVIDER_PRIORITY: readonly ProviderType[] = [
	'groq',
	'openai',
	'google',
	'custom',
];

/**
 * 연결된 Google 프로바이더의 모델 목록에서 오디오 입력→텍스트 전사(STT)에 적합한 Gemini 모델을 선택합니다.
 * 임베딩 및 TTS·이미지 생성·Live/Native Audio 등 특수 전용 모델과 오디오 입력 미지원 구형(1.0) 모델은 제외하고,
 * 안정 버전 Flash 계열을 우선 선택합니다.
 */
export function resolveGeminiSttModel(
	config: LLMProviderConfig,
	explicitModel?: string,
): string {
	if (explicitModel?.trim()) {
		return explicitModel.trim();
	}
	const models = config.availableModels.filter((m) => {
		if (isEmbeddingModel('google', m) || isGoogleNonTextModel(m)) return false;
		// gemini-1.0 계열은 오디오 입력을 지원하지 않으므로 제외
		if (/^gemini-1\.0\b/i.test(m.trim())) return false;
		return true;
	});

	const flashModels = models.filter((m) => m.toLowerCase().includes('flash'));
	// 안정적인 최신 Flash 모델을 우선 선택 (preview/exp/lite보다 정식 flash 우선)
	const preferredExact = [
		'gemini-3.8-flash',
		'gemini-3.7-flash',
		'gemini-2.5-flash',
		'gemini-2.0-flash',
		'gemini-2.5-flash-lite',
	];
	for (const candidate of preferredExact) {
		const exact = flashModels.find((m) => m.toLowerCase() === candidate);
		if (exact) return exact;
	}
	const stableFlash = flashModels.find((m) => !/(?:preview|exp|experimental)/i.test(m));
	if (stableFlash) return stableFlash;
	if (flashModels[0]) return flashModels[0];

	return models[0] ?? 'gemini-2.5-flash';
}

function resolveSttModelLabel(config: LLMProviderConfig, explicitModel?: string): string {
	const trimmed = explicitModel?.trim();
	if (trimmed) return trimmed;
	if (config.type === 'google') {
		return resolveGeminiSttModel(config);
	}
	if (config.type === 'groq') return 'whisper-large-v3-turbo';
	if (config.type === 'openai') return 'gpt-transcribe';
	return 'whisper-1';
}

function buildSttInfo(config: LLMProviderConfig, explicitModel?: string): ResolvedVoiceSttInfo {
	const shortLabel = (PROVIDER_LABELS[config.type] ?? config.type).replace(/\s*\(.*\)\s*/, '').trim();
	return {
		mode: 'provider',
		providerLabel: shortLabel || config.type,
		modelLabel: resolveSttModelLabel(config, explicitModel),
		isLocal: false,
	};
}

/**
 * 스튜디오 헤더 칩 및 경고 배너용 무예외·무인스턴스 STT 엔진 요약 조회 헬퍼.
 * 현재 플랫폼·설정에서 사용 가능한 STT 엔진이 없으면 null을 반환합니다.
 */
export function getResolvedVoiceSttInfo(
	providers: readonly LLMProviderConfig[],
	prefs: Required<VoiceNotePreferences>,
): ResolvedVoiceSttInfo | null {
	if (prefs.sttMode === 'local-whisper') {
		if (Platform.isMobile) return null;
		return {
			mode: 'local-whisper',
			providerLabel: 'Local Whisper',
			modelLabel: 'whisper-small',
			isLocal: true,
		};
	}

	const capable = getSttCapableProviders(providers);

	if (prefs.sttMode === 'provider' && prefs.sttProviderId) {
		const target = capable.find((p) => p.id === prefs.sttProviderId);
		if (target) {
			return buildSttInfo(target, prefs.sttModelId);
		}
	}

	for (const type of STT_AUTO_PROVIDER_PRIORITY) {
		const found = capable.find((p) => p.type === type);
		if (found) {
			return buildSttInfo(found, prefs.sttModelId || undefined);
		}
	}

	if (!Platform.isMobile) {
		return {
			mode: 'local-whisper',
			providerLabel: 'Local Whisper',
			modelLabel: 'whisper-small',
			isLocal: true,
		};
	}

	return null;
}

/**
 * 후처리에 사용 가능한 검증 완료 LLM 프로바이더 목록을 반환합니다.
 */
export function getVoiceEligibleLlmProviders(
	providers: readonly LLMProviderConfig[],
): LLMProviderConfig[] {
	return providers
		.filter((p) => {
			if (!p.isVerified || p.availableModels.length === 0) return false;
			if (!isProviderSupportedOnCurrentPlatform(p.type)) return false;
			return true;
		})
		.map((p) => {
			const chatModels = p.availableModels.filter(
				(m) => !isEmbeddingModel(p.type, m) && (p.type !== 'google' || !isGoogleNonTextModel(m)),
			);
			return {
				...p,
				availableModels: chatModels.length > 0 ? chatModels : p.availableModels,
			};
		});
}
