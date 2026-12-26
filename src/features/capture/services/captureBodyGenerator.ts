/**
 * captureBodyGenerator.ts
 *
 * Source-to-Note 본문 마크다운 생성기 (Clipping 조립 / Map-Reduce 요약 / 단일 LLM 스트리밍).
 * UI 서비스와 헤드리스 MCP 핸들러가 공용으로 사용하며 `captureStore`에 직접 의존하지 않습니다.
 */

import type { App } from 'obsidian';
import type LuminaPlugin from '../../../main';
import { createProvider, isLocalProvider } from '../../../core/llm-providers';
import {
	resolveSafeMaxOutputTokens,
	streamWithTruncationRetry,
} from '../../../core/llm-providers/reasoningSafeCall';
import { debugLogger } from '../../../shared/debugLogger';
import { t } from '../../../shared/locales/helpers';
import type {
	CaptureTemplateId,
	ExtractedSourcePayload,
} from '../../../shared/types/capture.types';
import { isTruncatedFinishReason } from '../../../shared/utils/llmTextSanitizer';
import {
	resolveCaptureLlmProviderAndModel,
	resolveSourceCapturePreferences,
} from '../capturePreferences';
import { CaptureAbortError } from '../extractors/sourceDetector';
import { selectPromptVaultNoteTitles } from '../linking/captureLinkSuggester';
import {
	buildCaptureMessages,
	buildClippingMarkdownBody,
	cleanCaptureLlmOutput,
} from '../synthesis/capturePromptBuilder';
import {
	type SourceChunk,
	runMapReduceSynthesis,
	shouldUseMapReduce,
} from '../synthesis/mapReduceSummarizer';
import type { CaptureTemplateDefinition } from '../templates/captureTemplates';

/** 단일 패스 스트리밍 최소 출력 토큰 상한 (추론 토큰 소진 방지) */
const CAPTURE_STREAM_MIN_OUTPUT_TOKENS = 8192;

/** LLM 프로바이더/모델 미설정 시 던지는 구분용 오류 */
export class CaptureNoLlmProviderError extends Error {
	constructor(message: string) {
		super(message);
		this.name = 'CaptureNoLlmProviderError';
	}
}

/** 본문 마크다운 생성 입력 파라미터 */
export interface GenerateCaptureBodyParams {
	app: App;
	plugin: LuminaPlugin;
	templateId: CaptureTemplateId;
	templateDef: CaptureTemplateDefinition;
	isPro: boolean;
	payloads: readonly ExtractedSourcePayload[];
	customTemplateContent?: string;
	refinementInstruction?: string;
	signal?: AbortSignal;
	/** Map-Reduce 호출 시에도 최소 출력 토큰 하한(8192)을 강제할지 여부 */
	enforceMinMapReduceTokens?: boolean;
	/** LLM 미설정 시 사용할 사용자 정의 오류 메시지 */
	noLlmProviderErrorMessage?: string;
	onClippingStart?: () => void;
	onStreamStart?: (modelId: string) => void;
	onStreamChunk?: (cleanedAccumulated: string) => void;
	onMapProgress?: (current: number, total: number, chunk: SourceChunk) => void;
	onIntermediateReduceProgress?: (current: number, total: number) => void;
	onReduceStart?: () => void;
	onReduceChunk?: (accumulated: string) => void;
}

/** 본문 마크다운 생성 결과 */
export interface GenerateCaptureBodyResult {
	bodyMarkdown: string;
	usedLlm: boolean;
	usedMapReduce: boolean;
	mapReduceChunks: number;
	hasTruncatedSource: boolean;
	omittedMapReduceChunks: number;
}

/**
 * 추출된 페이로드와 템플릿 설정에 따라 본문 마크다운을 생성합니다.
 */
export async function generateCaptureBodyMarkdown(
	params: GenerateCaptureBodyParams,
): Promise<GenerateCaptureBodyResult> {
	const {
		app,
		plugin,
		templateId,
		templateDef,
		isPro,
		payloads,
		customTemplateContent,
		refinementInstruction,
		signal,
		enforceMinMapReduceTokens,
		noLlmProviderErrorMessage,
		onClippingStart,
		onStreamStart,
		onStreamChunk,
		onMapProgress,
		onIntermediateReduceProgress,
		onReduceStart,
		onReduceChunk,
	} = params;

	let hasTruncatedSource = payloads.some((p) => Boolean(p.truncated));

	if (!templateDef.usesLlm) {
		onClippingStart?.();
		return {
			bodyMarkdown: buildClippingMarkdownBody(payloads),
			usedLlm: false,
			usedMapReduce: false,
			mapReduceChunks: 0,
			hasTruncatedSource,
			omittedMapReduceChunks: 0,
		};
	}

	const prefs = resolveSourceCapturePreferences(plugin.settings);
	const resolved = resolveCaptureLlmProviderAndModel(plugin, prefs);
	if (!resolved) {
		throw new CaptureNoLlmProviderError(
			noLlmProviderErrorMessage ?? t('sourceCapture.errors.noLlmProvider'),
		);
	}

	const vaultTitles = selectPromptVaultNoteTitles(app, plugin, payloads, 40);
	const provider = createProvider(resolved.providerConfig);
	const isLocal = isLocalProvider(resolved.providerConfig.type, resolved.providerConfig.baseUrl);
	const responseLanguage = plugin.settings?.chat?.responseLanguage ?? 'auto';
	const rawMaxTokens = plugin.settings?.chat?.maxOutputTokens;
	const streamMaxTokens = resolveSafeMaxOutputTokens(
		rawMaxTokens,
		CAPTURE_STREAM_MIN_OUTPUT_TOKENS,
	);
	const mapReduceMaxTokens = enforceMinMapReduceTokens ? streamMaxTokens : rawMaxTokens;
	const ttftTimeoutMs = plugin.settings?.chat?.ttftTimeoutMs;
	const interTokenTimeoutMs = plugin.settings?.chat?.interTokenTimeoutMs;

	if (shouldUseMapReduce(payloads, isPro)) {
		const mrResult = await runMapReduceSynthesis({
			provider,
			modelId: resolved.modelId,
			payloads,
			templateId,
			customTemplateContent,
			vaultNoteTitles: vaultTitles,
			responseLanguage,
			refinementInstruction,
			maxOutputTokens: mapReduceMaxTokens,
			...(isLocal ? { reduceReasoning: { effort: 'off' as const } } : {}),
			ttftTimeoutMs,
			interTokenTimeoutMs,
			signal,
			onMapProgress,
			onIntermediateReduceProgress,
			onReduceStart,
			onReduceChunk,
		});
		if (mrResult.hasTruncatedSource) {
			hasTruncatedSource = true;
		}
		return {
			bodyMarkdown: mrResult.bodyMarkdown,
			usedLlm: true,
			usedMapReduce: true,
			mapReduceChunks: mrResult.totalChunks,
			hasTruncatedSource,
			omittedMapReduceChunks: mrResult.omittedChunks,
		};
	}

	onStreamStart?.(resolved.modelId);

	const { messages, hasTruncatedSource: promptTruncated } = buildCaptureMessages({
		templateId,
		sources: payloads,
		vaultNoteTitles: vaultTitles,
		responseLanguage,
		refinementInstruction,
		customTemplateContent,
	});
	if (promptTruncated) {
		hasTruncatedSource = true;
	}

	const streamResult = await streamWithTruncationRetry({
		provider,
		messages,
		options: {
			model: resolved.modelId,
			temperature: 0.3,
			maxOutputTokens: streamMaxTokens,
			...(isLocal ? { reasoning: { effort: 'off' as const } } : {}),
			signal,
			ttftTimeoutMs,
			interTokenTimeoutMs,
		},
		cleanOutput: cleanCaptureLlmOutput,
		onChunk: onStreamChunk,
	});

	if (signal?.aborted) {
		throw new CaptureAbortError();
	}

	if (!streamResult.cleanedContent) {
		if (streamResult.hadOnlyReasoning || isTruncatedFinishReason(streamResult.finishReason)) {
			throw new Error(
				'The model spent its output limit on reasoning/thinking tokens and produced no note body. Try increasing max output tokens, disabling thinking mode, or switching models.',
			);
		}
		throw new Error('The model returned an empty note body. Check your model server logs or try another model.');
	}

	if (streamResult.truncated) {
		hasTruncatedSource = true;
		debugLogger.logWarn(
			'capture',
			`Capture single-pass stream remained truncated after retry (finishReason: ${streamResult.finishReason ?? 'unknown'})`,
		);
	}

	return {
		bodyMarkdown: streamResult.cleanedContent,
		usedLlm: true,
		usedMapReduce: false,
		mapReduceChunks: 0,
		hasTruncatedSource,
		omittedMapReduceChunks: 0,
	};
}
