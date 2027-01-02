/**
 * google.types.ts
 * Google Gemini API 전용 타입과 상수
 */
import type { TokenUsage } from '../../../shared/types/llm.types';

export interface GeminiToolCallInfo {
	name: string;
	args: Record<string, unknown>;
	thoughtSignature?: string;
}

export interface GeminiStreamChunk {
	candidates?: Array<{
		content?: {
			parts?: Array<{
				text?: string;
				/** Gemini 사고 요약 파트 여부 (includeThoughts: true 시 반환) */
				thought?: boolean;
				functionCall?: {
					id?: string;
					name: string;
					args?: Record<string, unknown>;
				};
				thoughtSignature?: string;
			}>;
		};
		finishReason?: string;
	}>;
	usageMetadata?: {
		promptTokenCount?: number;
		candidatesTokenCount?: number;
		thoughtsTokenCount?: number;
		toolUsePromptTokenCount?: number;
		cachedContentTokenCount?: number;
		totalTokenCount?: number;
	};
}

export interface GeminiResponse {
	candidates?: Array<{
		content?: {
			parts?: Array<{
				text?: string;
				/** Gemini 사고 요약 파트 여부 (includeThoughts: true 시 반환) */
				thought?: boolean;
				functionCall?: {
					id?: string;
					name: string;
					args?: Record<string, unknown>;
				};
				thoughtSignature?: string;
			}>;
		};
		finishReason?: string;
	}>;
	usageMetadata?: {
		promptTokenCount?: number;
		candidatesTokenCount?: number;
		thoughtsTokenCount?: number;
		toolUsePromptTokenCount?: number;
		cachedContentTokenCount?: number;
		totalTokenCount?: number;
	};
}

/** Google Gemini 지원 모델 목록 (최신순) */
export const GOOGLE_MODELS = [
	'gemini-4-carbon',
	'gemini-4-neon',
	'gemini-helium',
	'gemini-4-hydrogen',
	'gemini-3.8-flash',
	'gemini-3.7-flash',
	'gemini-2.5-pro',
	'gemini-2.5-flash',
	'gemini-2.5-flash-lite',
	'gemini-embedding-2',
	'gemini-embedding-001',
];

/** Gemini usageMetadata → TokenUsage 매핑 (thoughtsTokenCount, toolUsePromptTokenCount, cachedContentTokenCount 포함) */
export function mapUsageMetadata(meta: GeminiStreamChunk['usageMetadata']): TokenUsage {
	const inputTokens = (meta?.promptTokenCount ?? 0) + (meta?.toolUsePromptTokenCount ?? 0);
	const outputTokens = (meta?.candidatesTokenCount ?? 0) + (meta?.thoughtsTokenCount ?? 0);
	const totalTokens = meta?.totalTokenCount ?? (inputTokens + outputTokens);
	const cacheReadTokens = meta?.cachedContentTokenCount ?? 0;
	return {
		inputTokens,
		outputTokens,
		totalTokens,
		...(cacheReadTokens > 0 ? { cacheReadTokens } : {}),
	};
}