/** LLM 모델 옵션 빌드, 파싱, 임베딩 판별 유틸리티 */

import { Notice, Platform } from 'obsidian';
import { PROVIDER_LABELS, PROVIDER_CATEGORIES, VISION_UNSUPPORTED_PROVIDERS, isCliProvider } from '../types/settings.types';
import type { LLMProviderConfig, ProviderType, FavoriteModel } from '../types/settings.types';
import { t } from '../locales/helpers';

/** 기본 로컬 임베딩 모델명 (auto 모드). 다국어 지원. */
export const DEFAULT_EMBEDDING_MODEL = 'ibm-granite/granite-embedding-97m-multilingual-r2';

/** 임베딩 설정에서 현재 활성 모델명을 해석합니다. */
export function resolveActiveEmbeddingModelName(
	embedding?: { mode?: string; modelId?: string },
): string {
	return embedding?.mode === 'custom' && embedding.modelId
		? embedding.modelId
		: DEFAULT_EMBEDDING_MODEL;
}

/**
 * 데스크탑 전용 프로바이더 타입(로컬 LLM 서버 또는 CLI 에이전트)인지 판별합니다.
 */
export function isDesktopOnlyProviderType(providerType: ProviderType): boolean {
	const category = PROVIDER_CATEGORIES[providerType];
	return category === 'local' || category === 'cli';
}

/**
 * 현재 런타임이 모바일 환경인지 안전하게 판별합니다.
 * 일부 단위 테스트의 부분 obsidian mock에 Platform이 없는 경우에도 예외 없이 false를 반환합니다.
 */
function readIsMobilePlatform(): boolean {
	try {
		return typeof Platform !== 'undefined' && Boolean(Platform?.isMobile);
	} catch {
		return false;
	}
}

/**
 * 현재 플랫폼(데스크탑/모바일)에서 해당 프로바이더를 실행할 수 있는지 반환합니다.
 * 모바일 환경에서는 로컬(Ollama/LM Studio)과 CLI 프로바이더를 제외합니다.
 */
export function isProviderSupportedOnCurrentPlatform(providerType: ProviderType): boolean {
	const isMobile = readIsMobilePlatform();
	return !isMobile || !isDesktopOnlyProviderType(providerType);
}

/**
 * 프로바이더 목록에서 ID가 일치하고 현재 플랫폼에서 지원되는 프로바이더를 조회합니다.
 * 데스크탑 전용(로컬/CLI) 프로바이더가 동기화된 모바일 환경에서의 잘못된 호출을 차단할 때 사용합니다.
 */
export function findSupportedProvider(
	providers: readonly LLMProviderConfig[] | undefined,
	providerId?: string,
): LLMProviderConfig | undefined {
	if (!providerId || !providers || providers.length === 0) return undefined;
	const found = providers.find((p) => p.id === providerId);
	if (!found || !isProviderSupportedOnCurrentPlatform(found.type)) return undefined;
	return found;
}

/**
 * 현재 플랫폼 기준 RAG 런타임 실효 활성화 여부를 반환합니다.
 * 모바일에서 로컬 임베딩(`auto`)이거나 커스텀 임베딩 대상 프로바이더가 데스크탑 전용이면 false를 반환합니다.
 */
export function isRagEffectiveOnCurrentPlatform(
	connections: {
		ragEnabled: boolean;
		embedding: { mode: string; providerId: string; modelId: string };
		providers: readonly LLMProviderConfig[];
	} | undefined,
): boolean {
	if (!connections?.ragEnabled) return false;
	const isMobile = readIsMobilePlatform();
	if (!isMobile) return true;
	if (connections.embedding.mode === 'auto') {
		return false;
	}
	if (connections.embedding.mode === 'custom') {
		if (!connections.embedding.providerId || !connections.embedding.modelId) {
			return false;
		}
		return Boolean(findSupportedProvider(connections.providers, connections.embedding.providerId));
	}
	return false;
}

export interface ModelOption {
	value: string;
	label: string;
}

export type ModelFilterFn = (providerType: ProviderType, modelId: string) => boolean;

export interface ParsedProviderModel {
	providerId: string;
	modelId: string;
}

export interface FlattenedModel {
	providerId: string;
	providerType: ProviderType;
	providerName: string;
	modelId: string;
	label: string;
	value: string;
	isFavorite?: boolean;
}

/** PROVIDER_LABELS에서 괄호 설명 제거 */
export function stripProviderSuffix(label: string): string {
	return label.replace(/\s*\(.*\)\s*/, '');
}

/** 모델이 임베딩 전용인지 판별 */
export function isEmbeddingModel(providerType: ProviderType, modelId?: string): boolean {
	if (!modelId) {
		const category = PROVIDER_CATEGORIES[providerType];
		return category === 'local' || providerType === 'custom';
	}

	switch (providerType) {
		case 'anthropic':
		case 'xai':
		case 'groq':
			return false; // 임베딩 모델 없음
		default: {
			const lower = modelId.toLowerCase();
			return lower.includes('embed') || lower.includes('bge-') || lower.includes('gte-');
		}
	}
}

/** 모델이 리랭커 전용인지 판별 */
export function isRerankerModel(modelId?: string): boolean {
	if (!modelId) return false;
	return modelId.toLowerCase().includes('rerank');
}

/**
 * 모델이 일반 텍스트 채팅·생성에 사용할 수 없는 비-채팅 전용 모델(임베딩·리랭커·Google 비텍스트 모델)인지 판별합니다.
 */
export function isNonChatModel(providerType: ProviderType, modelId?: string): boolean {
	if (!modelId) return false;
	return (
		isEmbeddingModel(providerType, modelId) ||
		isRerankerModel(modelId) ||
		(providerType === 'google' && isGoogleNonTextModel(modelId))
	);
}

/**
 * Google Gemini 모델 중 일반 텍스트 채팅·오디오 전사(`generateContent` 텍스트/JSON 응답)에
 * 사용할 수 없는 특수 전용 모델(TTS·이미지 생성·Live/Native Audio·Robotics·Computer Use 등)인지 판별합니다.
 */
export function isGoogleNonTextModel(modelId?: string): boolean {
	if (!modelId) return false;
	const lower = modelId.toLowerCase();
	return (
		/(?:^|[-_/])tts(?:$|[-_/])/.test(lower) ||
		/(?:^|[-_/])image(?:$|[-_/])/.test(lower) ||
		lower.includes('image-generation') ||
		lower.includes('native-audio') ||
		/(?:^|[-_/])live(?:$|[-_/])/.test(lower) ||
		lower.includes('computer-use') ||
		lower.includes('robotics') ||
		/(?:^|[-_/])aqa(?:$|[-_/])/.test(lower) ||
		lower.includes('imagen') ||
		/(?:^|[-_/])veo(?:$|[-_/])/.test(lower)
	);
}

/** 검증된 프로바이더에서 모델 옵션 배열 생성 */
export function buildProviderModelOptions(
	providers: LLMProviderConfig[],
	filter: ModelFilterFn,
	localWarning: string = '',
): ModelOption[] {
	const options: ModelOption[] = [];
	const verified = providers.filter(
		p => p.isVerified && p.availableModels.length > 0 && isProviderSupportedOnCurrentPlatform(p.type),
	);

	for (const p of verified) {
		const isLocal = PROVIDER_CATEGORIES[p.type] === 'local' || p.type === 'custom';
		const providerLabel = PROVIDER_LABELS[p.type] || p.type;
		for (const model of p.availableModels) {
			if (!filter(p.type, model)) continue;
			const label = isLocal
				? `[${providerLabel}] ${model}${localWarning}`
				: `[${providerLabel}] ${model}`;
			options.push({ value: `${p.id}::${model}`, label });
		}
	}

	return options;
}

/** 채팅용 모델 옵션 생성 (임베딩·리랭커·비텍스트 모델 제외) */
export function buildChatModelOptions(providers: LLMProviderConfig[]): ModelOption[] {
	return buildProviderModelOptions(providers, (type, modelId) => {
		if (isRerankerModel(modelId)) return false;
		const isLocal = PROVIDER_CATEGORIES[type] === 'local' || type === 'custom';
		if (isLocal) return true;
		return !isNonChatModel(type, modelId);
	});
}

/** 임베딩용 모델 옵션 생성 (CLI 프로바이더 제외) */
export function buildEmbeddingModelOptions(providers: LLMProviderConfig[]): ModelOption[] {
	return buildProviderModelOptions(providers, (type, modelId) => {
		if (isCliProvider(type)) return false;
		if (PROVIDER_CATEGORIES[type] === 'local' || type === 'custom') return true;
		if (type === 'anthropic') return false;
		return isEmbeddingModel(type, modelId);
	});
}

/** 퀵액션, 태스크, 리랭커 등 보조 태스크용 경량 모델 옵션 생성 (CLI 에이전트 및 임베딩 모델 제외) */
export function buildDedicatedModelOptions(providers: LLMProviderConfig[]): ModelOption[] {
	return buildProviderModelOptions(providers, (type, modelId) => {
		if (isCliProvider(type)) return false;
		const isLocal = PROVIDER_CATEGORIES[type] === 'local' || type === 'custom';
		if (isLocal) return true;
		return !isEmbeddingModel(type, modelId);
	});
}

/** "providerId::modelId" 문자열 파싱 */
export function parseProviderModelValue(raw: string): ParsedProviderModel | null {
	const sepIdx = raw.indexOf('::');
	if (sepIdx === -1) return null;
	return {
		providerId: raw.slice(0, sepIdx),
		modelId: raw.slice(sepIdx + 2),
	};
}

/** providerId + modelId → "providerId::modelId" */
export function toProviderModelValue(providerId: string, modelId: string): string {
	return `${providerId}::${modelId}`;
}

/**
 * 현재 플랫폼 옵션 목록에 없는 모델의 사용자 친화적 라벨을 반환합니다.
 * 프로바이더가 존재하지만 데스크탑 전용(로컬/CLI)이면 데스크탑 전용으로 구분 표시하고,
 * 실제로 삭제된 경우에만 삭제됨 라벨을 반환합니다.
 */
export function resolveUnavailableModelLabel(
	providers: readonly LLMProviderConfig[],
	providerId: string,
	modelId: string,
): string {
	const provider = providers.find((p) => p.id === providerId);
	if (provider && !isProviderSupportedOnCurrentPlatform(provider.type)) {
		const providerName = stripProviderSuffix(PROVIDER_LABELS[provider.type] || provider.type);
		return `[${t('projects.settings.desktopOnlyModel')}] ${providerName} · ${modelId}`;
	}
	return `${t('projects.settings.deletedModel')} (${modelId})`;
}

/**
 * 드롭다운/FuzzyModal 옵션 목록에 현재 선택 값이 없을 때 라벨과 함께 현재 항목을 보존 삽입합니다.
 * 선두의 빈 값('') 또는 'auto' 옵션이 있으면 그 직후에 삽입합니다.
 */
export function ensureCurrentModelOption(
	options: ModelOption[],
	currentValue: string,
	currentLabel: string,
): ModelOption[] {
	if (currentValue === '' || options.some((opt) => opt.value === currentValue)) {
		return options;
	}
	const insertIdx = options[0]?.value === '' || options[0]?.value === 'auto' ? 1 : 0;
	return [
		...options.slice(0, insertIdx),
		{ value: currentValue, label: currentLabel },
		...options.slice(insertIdx),
	];
}

/** 모델이 즐겨찾기에 포함되어 있는지 확인 */
export function isFavoriteModel(
	favoriteModels: FavoriteModel[] | undefined,
	providerId: string,
	modelId: string,
): boolean {
	if (!favoriteModels || favoriteModels.length === 0) return false;
	return favoriteModels.some(f => f.providerId === providerId && f.modelId === modelId);
}

/** 즐겨찾기 목록을 토글(추가/제거) 후 새 배열 반환 */
export function toggleFavoriteModel(
	favoriteModels: FavoriteModel[] | undefined,
	providerId: string,
	modelId: string,
): FavoriteModel[] {
	const list = favoriteModels ?? [];
	const exists = list.some(f => f.providerId === providerId && f.modelId === modelId);
	if (exists) {
		return list.filter(f => !(f.providerId === providerId && f.modelId === modelId));
	}
	return [...list, { providerId, modelId }];
}

/** 프로바이더 배열을 평탄화된 모델 목록으로 변환 */
export function flattenProviderModels(
	providers: LLMProviderConfig[],
	favoriteModels?: FavoriteModel[],
): FlattenedModel[] {
	return providers
		.filter((p) => isProviderSupportedOnCurrentPlatform(p.type))
		.flatMap((p) =>
			p.availableModels.map((m) => ({
				providerId: p.id,
				providerType: p.type,
				providerName: PROVIDER_LABELS[p.type] || p.type,
				modelId: m,
				label: m,
				value: `${p.id}::${m}`,
				isFavorite: isFavoriteModel(favoriteModels, p.id, m),
			})),
		);
}

/** 즐겨찾기 모델을 상단으로 정렬한 평탄화 모델 목록 반환 */
export function sortWithFavorites(models: FlattenedModel[]): FlattenedModel[] {
	return [...models].sort((a, b) => {
		const aFav = a.isFavorite ? 1 : 0;
		const bFav = b.isFavorite ? 1 : 0;
		return bFav - aFav;
	});
}

/** 즐겨찾기 모델을 상단으로 정렬하고 ★ 접두사를 붙인 ModelOption 목록 반환 (설정 탭 등에서 활용) */
export function sortModelOptionsWithFavorites(
	options: ModelOption[],
	favoriteModels?: FavoriteModel[],
): ModelOption[] {
	if (!favoriteModels || favoriteModels.length === 0) return options;
	const favSet = new Set(favoriteModels.map(f => `${f.providerId}::${f.modelId}`));
	return [...options]
		.sort((a, b) => {
			const aFav = favSet.has(a.value) ? 1 : 0;
			const bFav = favSet.has(b.value) ? 1 : 0;
			return bFav - aFav;
		})
		.map(opt => {
			if (favSet.has(opt.value) && !opt.label.startsWith('★ ')) {
				return { ...opt, label: `★ ${opt.label}` };
			}
			return opt;
		});
}

export const REASONING_MODEL_NOTICE_DURATION = 10000;

/** 추론형 모델 경고 */
export function warnIfReasoningModel(modelId?: string): void {
	if (!modelId) return;
	const lower = modelId.toLowerCase();
	if (/(?:^|[_\W/-])r1(?:$|[_\W/-])/.test(lower) || lower.includes('qwq') || lower.includes('reasoning') || lower.includes('thinking')) {
		new Notice(t('settings.connections.quickActionModel.reasoningWarning'), REASONING_MODEL_NOTICE_DURATION);
	}
}

const GEMINI_4_CODENAME_REGEX = /(?:^|\/)gemini-(?:helium|carbon|neon|hydrogen)(?:[-._]|$)/i;

/**
 * 알려진 모델명 패턴을 기반으로 물리적 컨텍스트 윈도우(토큰 한도)를 추정합니다.
 * 미확인 모델의 경우 안전 기본값 128,000을 반환합니다.
 */
export function getModelContextLimit(modelId?: string, providerType?: ProviderType): number {
	if (!modelId) return 128000;
	const lower = modelId.toLowerCase();

	// 1. Google Gemini (1M ~ 2M)
	if (lower.includes('gemini')) {
		if (
			lower.includes('1.5') ||
			lower.includes('2.0') ||
			lower.includes('2.5') ||
			lower.includes('3') ||
			lower.includes('4') ||
			lower.includes('pro') ||
			lower.includes('flash') ||
			GEMINI_4_CODENAME_REGEX.test(lower)
		) {
			return 1000000;
		}
		return 32768;
	}

	// 2. Anthropic Claude (5+: 1M, 3~4/2.1: 200k, legacy: 100k)
	if (lower.includes('claude')) {
		if (/claude-(?:(?:opus|sonnet|haiku)-)?[5-9](?:[-._]|$)/i.test(lower)) {
			return 1000000;
		}
		if (lower.includes('4') || lower.includes('3') || lower.includes('2.1')) {
			return 200000;
		}
		return 100000;
	}

	// 3. OpenAI GPT / Reasoning
	if (/gpt-(?:[6-9]|[1-9]\d)(?:[-._]|$)/i.test(lower)) {
		return 1050000;
	}
	if (lower.includes('gpt-4.1')) {
		return 1000000;
	}
	if (lower.includes('gpt-5')) {
		return 400000;
	}
	if (
		lower.includes('gpt-4o') ||
		lower.includes('gpt-4.5') ||
		lower.includes('gpt-4-turbo') ||
		/(?:^|[\s/_-])o[134](?:$|[\s/_-])/.test(lower)
	) {
		return 128000;
	}
	if (lower.includes('gpt-4-32k')) return 32768;
	if (lower.includes('gpt-4')) return 8192;
	if (lower.includes('gpt-3.5-turbo-16k')) return 16385;
	if (lower.includes('gpt-3.5')) return 16385;

	// 4. DeepSeek (V4/Flash: 1M, 기타: 128k)
	if (lower.includes('deepseek')) {
		if (/deepseek-(?:v4|flash)(?:[-._]|$)/i.test(lower)) {
			return 1000000;
		}
		return 128000;
	}

	// 4.5. xAI Grok
	if (lower.includes('grok')) {
		if (/grok-4[.-](?:20|3)(?:[-._]|$)/i.test(lower)) {
			return 1000000;
		}
		if (/grok-4[.-][5-9](?:[-._]|$)/i.test(lower)) {
			return 500000;
		}
		if (/grok-(?:[4-9]|\d{2})(?:[-._]|$)/i.test(lower)) {
			return 256000;
		}
		if (/grok-3(?:[-._]|$)/i.test(lower)) {
			return 131072;
		}
	}

	// 5. Meta Llama
	if (lower.includes('llama-3.1') || lower.includes('llama-3.2') || lower.includes('llama-3.3') || lower.includes('llama3.1') || lower.includes('llama3.2') || lower.includes('llama3.3')) {
		return 128000;
	}
	if (lower.includes('llama-3') || lower.includes('llama3')) {
		return 8192;
	}

	// 6. Mistral / Qwen
	if (lower.includes('mistral-large') || lower.includes('codestral')) {
		return 128000;
	}
	if (lower.includes('qwen-2.5') || lower.includes('qwen2.5') || /qwen[-._]?3(?:[-._]|$)/.test(lower)) {
		return 128000;
	}
	if (lower.includes('qwen')) {
		return 32768;
	}

	// 7. Provider 카테고리가 로컬인 경우 (기본 32k)
	if (providerType && PROVIDER_CATEGORIES[providerType] === 'local') {
		return 32768;
	}

	// 8. 기본 fallback
	return 128000;
}

const GROQ_VISION_MODEL_REGEX = /(?:^|\/)(?:qwen\/)?qwen3\.(?:[6-9]|\d{2})|muse-spark|llama-4|maverick|scout|vision/i;
const DEEPSEEK_VISION_MODEL_REGEX = /(?:^|\/)deepseek-(?:(?:v\d+(?:\.\d+)?-)?flash|vl)(?:[-._]|$)/i;

/**
 * 프로바이더 타입과 모델 ID 조합이 멀티모달 이미지(vision) 입력을 지원하지 않는지 판별합니다.
 */
export function isVisionUnsupportedModel(providerType: ProviderType, modelId?: string): boolean {
	if (VISION_UNSUPPORTED_PROVIDERS.has(providerType)) {
		return true;
	}
	if (providerType === 'groq') {
		if (!modelId) return true;
		return !GROQ_VISION_MODEL_REGEX.test(modelId.trim());
	}
	if (providerType === 'deepseek') {
		if (!modelId) return true;
		return !DEEPSEEK_VISION_MODEL_REGEX.test(modelId.trim());
	}
	return false;
}

/**
 * 대화 기억 방식(memoryMethod)과 모델 스펙을 종합하여 유효 컨텍스트 한도를 반환합니다.
 * - memoryMethod === 'tokens' 인 경우: 사용자가 지정한 maxContextTokens 우선 적용.
 * - memoryMethod === 'turns' 또는 'auto_summary' 인 경우: 모델의 실제 물리적 컨텍스트 윈도우 적용.
 */
export function getEffectiveContextLimit(
	modelId?: string,
	chatSettings?: { memoryMethod?: 'auto_summary' | 'turns' | 'tokens'; maxContextTokens?: number },
	providerType?: ProviderType,
): number {
	if (chatSettings?.memoryMethod === 'tokens' && chatSettings.maxContextTokens) {
		return chatSettings.maxContextTokens;
	}
	return getModelContextLimit(modelId, providerType);
}
