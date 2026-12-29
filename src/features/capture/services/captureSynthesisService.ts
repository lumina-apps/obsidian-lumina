/**
 * captureSynthesisService.ts
 *
 * Source-to-Note 추출 및 초안 합성 오케스트레이션 서비스.
 * 권한 검사, Abort/오류 복구, 배치 루프 및 `captureStore` 상태 동기화를 담당하며
 * 세부 추출·생성·조립 로직은 공용 헤드리스 서비스 모듈에 위임합니다.
 */

import { Notice, type App } from 'obsidian';
import type LuminaPlugin from '../../../main';
import { FREE_MAX_CAPTURE_SOURCES, canUseProFeature } from '../../../core/store/entitlementStore';
import {
	type CaptureRuntimeState,
	getCaptureState,
	patchCaptureState,
} from '../../../core/store/captureStore';
import { debugLogger } from '../../../shared/debugLogger';
import { t } from '../../../shared/locales/helpers';
import type {
	CaptureDraftResult,
	CaptureSourceItem,
	ExtractedSourcePayload,
} from '../../../shared/types/capture.types';
import { normalizeError } from '../../../shared/utils/errorUtils';
import { requestProUpgrade } from '../../../shared/utils/proUpgradeModal';
import { computeCaptureSourcesSignature } from '../captureDirtyState';
import {
	recomputeFreeTierLocks,
	validateCaptureEntitlement,
	validatePdfPageRange,
} from '../captureProGuard';
import { CaptureAbortError } from '../extractors/sourceDetector';
import { YouTubeCaptionFetchError } from '../extractors/youtubeExtractor';
import { getCaptureTemplateDefinition } from '../templates/captureTemplates';
import { loadVaultTemplateContent } from '../templates/customTemplateResolver';
import { generateCaptureBodyMarkdown } from './captureBodyGenerator';
import {
	type ResolvedCustomTemplateContext,
	createEmptyCustomTemplateContext,
	enrichAndAssembleCaptureDraft,
	resolveLoadedCustomTemplate,
} from './captureDraftAssembler';
import {
	SourceExtractionError,
	extractSingleCaptureSource,
} from './captureSourceExtractor';

/** CaptureSynthesisService 생성 의존성 */
export interface CaptureSynthesisServiceDeps {
	plugin: LuminaPlugin;
	app: App;
	isDestroyed: () => boolean;
	getLastPayloads: () => ExtractedSourcePayload[];
	setLastPayloads: (payloads: ExtractedSourcePayload[]) => void;
}

/**
 * 소스 본문 추출·LLM/Map-Reduce 초안 생성·위키링크/RAG 보강 오케스트레이션 서비스.
 */
export class CaptureSynthesisService {
	private readonly deps: CaptureSynthesisServiceDeps;
	private runAbortController: AbortController | null = null;

	constructor(deps: CaptureSynthesisServiceDeps) {
		this.deps = deps;
	}

	/** 대기열 소스를 추출하고 템플릿 기반 노트 초안을 생성합니다. */
	public async generateDraft(options?: {
		refinementInstruction?: string;
		firstSourceOnly?: boolean;
		freeLimitOnly?: boolean;
		readyOnly?: boolean;
	}): Promise<void> {
		const state = getCaptureState();
		if (state.sources.length === 0) {
			new Notice(t('sourceCapture.errors.emptySources'));
			return;
		}

		let targetSources: CaptureSourceItem[];
		if (options?.firstSourceOnly) {
			targetSources = state.sources.slice(0, 1);
		} else if (options?.freeLimitOnly) {
			const unlocked = state.sources
				.slice(0, FREE_MAX_CAPTURE_SOURCES)
				.filter((s) => !s.lockedByFreeTier && (!options?.readyOnly || s.status === 'ready'));
			targetSources = options?.readyOnly
				? unlocked
				: unlocked.length > 0
					? unlocked
					: state.sources.slice(0, FREE_MAX_CAPTURE_SOURCES);
		} else if (options?.readyOnly) {
			targetSources = state.sources.filter((s) => !s.lockedByFreeTier && s.status === 'ready');
		} else {
			targetSources = state.sources;
		}

		if (targetSources.length === 0) {
			new Notice(t('sourceCapture.errors.emptySources'));
			return;
		}

		await this.runWithEntitlementAndAbort(
			targetSources,
			{
				phase: 'extracting',
				progressMessage: t('sourceCapture.progress.extracting'),
				streamingMarkdown: '',
				errorMessage: null,
				lastSaved: null,
				mocApplyStatus: null,
			},
			async (signal, isPro) => {
				const preloadedCustomTemplate = await this.loadRawCustomTemplate(state);
				const payloads: ExtractedSourcePayload[] = [];
				for (let i = 0; i < targetSources.length; i++) {
					if (signal.aborted) throw new CaptureAbortError();
					const src = targetSources[i];
					patchCaptureState({
						progressMessage: t('sourceCapture.progress.extractingItem', {
							current: i + 1,
							total: targetSources.length,
							title: src.label,
						}),
					});

					let payload: ExtractedSourcePayload;
					try {
						payload = await extractSingleCaptureSource({
							app: this.deps.app,
							plugin: this.deps.plugin,
							src,
							signal,
						});
					} catch (err) {
						if (err instanceof CaptureAbortError || signal.aborted) {
							throw err;
						}
						if (err instanceof YouTubeCaptionFetchError) {
							throw new SourceExtractionError(
								src.id,
								'fetch-error',
								err.message,
								err.status,
							);
						}
						const norm = normalizeError(err, String(err));
						throw new SourceExtractionError(
							src.id,
							src.metadata.fallbackReason ?? 'fetch-error',
							norm.message,
						);
					}
					if (!payload.text.trim()) {
						if (src.type === 'youtube') {
							throw new SourceExtractionError(
								src.id,
								'no-captions',
								t('sourceCapture.fallback.noCaptions'),
							);
						}
						throw new SourceExtractionError(
							src.id,
							src.metadata.fallbackReason ?? 'fetch-error',
							t('sourceCapture.errors.emptyExtractedText', { title: src.label }),
						);
					}
					payloads.push(payload);
				}

				const syncedSources = this.syncExtractedSourceMetadata(payloads);

				// 길이 기준 Free 재검증 (lengthSeconds가 0이었던 YouTube 자막 폴백 대응)
				const postCheck = validateCaptureEntitlement({
					sources: targetSources.map((src) => syncedSources.get(src.id) ?? src),
					templateId: state.templateId,
					batchMode: state.batchMode,
					isPro,
				});
				if (!postCheck.allowed) {
					patchCaptureState({
						phase: getCaptureState().draft ? 'review' : 'idle',
						progressMessage: '',
					});
					requestProUpgrade(this.deps.app, {
						focusFeature: 'source-capture',
						reasonMessage: postCheck.reasonMessage,
					});
					return;
				}

				this.deps.setLastPayloads(payloads);
				const resolvedTargetSources = targetSources.map((src) => syncedSources.get(src.id) ?? src);
				await this.synthesizeFromPayloads(
					payloads,
					options?.refinementInstruction,
					signal,
					undefined,
					preloadedCustomTemplate,
					computeCaptureSourcesSignature(resolvedTargetSources),
				);
			},
		);
	}

	/** 이미 추출된 페이로드를 재사용해 템플릿 변경·재정리만 빠르게 재실행합니다. */
	public async regenerateWithInstruction(refinementInstruction?: string): Promise<void> {
		const lastPayloads = this.deps.getLastPayloads();
		if (lastPayloads.length === 0) {
			await this.generateDraft({ refinementInstruction });
			return;
		}

		const state = getCaptureState();
		const prevSnapshot = state.draft
			? {
					title: state.draft.title,
					frontmatter: { ...state.draft.frontmatter },
					bodyMarkdown: state.draft.bodyMarkdown,
					fullMarkdown: state.draft.fullMarkdown,
				}
			: undefined;

		const payloadIds = new Set(lastPayloads.map((p) => p.sourceId));
		const matchedSources = state.sources.filter((s) => payloadIds.has(s.id));
		const sourcesForCheck =
			matchedSources.length > 0 ? matchedSources : state.sources.slice(0, lastPayloads.length);

		await this.runWithEntitlementAndAbort(
			sourcesForCheck,
			{
				errorMessage: null,
				lastSaved: null,
				mocApplyStatus: null,
			},
			async (signal, isPro) => {
				const preloadedCustomTemplate = await this.loadRawCustomTemplate(state);
				const isSingleBatchRegen =
					isPro &&
					state.batchMode === 'batch' &&
					state.batchDrafts.length > 1 &&
					state.activeBatchIndex >= 0 &&
					state.activeBatchIndex < state.batchDrafts.length;

				if (isSingleBatchRegen) {
					const targetIndex = state.activeBatchIndex;
					const targetPayload = lastPayloads[targetIndex] ?? state.draft?.sources?.[0];
					if (targetPayload) {
						const synthesized = await this.synthesizeSingleDraft(
							[targetPayload],
							refinementInstruction,
							signal,
							`${targetIndex + 1}/${state.batchDrafts.length}`,
							preloadedCustomTemplate,
						);
						const updatedDraft: CaptureDraftResult = {
							...synthesized,
							previousDraftSnapshot: prevSnapshot,
						};
						const latest = getCaptureState();
						const nextBatchDrafts = latest.batchDrafts.map((d, idx) =>
							idx === targetIndex ? updatedDraft : d,
						);
						patchCaptureState({
							phase: 'review',
							progressMessage: '',
							streamingMarkdown: '',
							batchDrafts: nextBatchDrafts,
							activeBatchIndex: targetIndex,
							draft: updatedDraft,
						});
						return;
					}
				}

				await this.synthesizeFromPayloads(
					lastPayloads,
					refinementInstruction,
					signal,
					prevSnapshot,
					preloadedCustomTemplate,
				);
			},
		);
	}

	/** 진행 중인 추출·생성 요청 즉시 취소 */
	public cancelActiveRun(): void {
		if (this.runAbortController) {
			this.runAbortController.abort();
			this.runAbortController = null;
		}
	}

	/**
	 * 권한 검사 → AbortController 준비 → 실행 → 중단/오류 복구 공통 래퍼.
	 */
	private async runWithEntitlementAndAbort(
		sourcesForCheck: readonly CaptureSourceItem[],
		initialPatch: Partial<CaptureRuntimeState>,
		task: (signal: AbortSignal, isPro: boolean) => Promise<void>,
	): Promise<void> {
		const state = getCaptureState();
		for (const src of sourcesForCheck) {
			const pageRange = validatePdfPageRange(src);
			if (!pageRange.valid) {
				new Notice(
					t('sourceCapture.errors.invalidPdfPageRange', {
						start: pageRange.startPage,
						end: pageRange.effectiveEnd,
					}),
				);
				return;
			}
		}

		const isPro = canUseProFeature('source-capture');
		const check = validateCaptureEntitlement({
			sources: sourcesForCheck,
			templateId: state.templateId,
			batchMode: state.batchMode,
			isPro,
		});
		if (!check.allowed) {
			if (check.isHardCap) {
				new Notice(check.reasonMessage);
				return;
			}
			requestProUpgrade(this.deps.app, {
				focusFeature: 'source-capture',
				reasonMessage: check.reasonMessage,
			});
			return;
		}

		this.cancelActiveRun();
		const ac = new AbortController();
		this.runAbortController = ac;
		patchCaptureState(initialPatch);

		try {
			await task(ac.signal, isPro);
		} catch (err) {
			if (err instanceof CaptureAbortError || ac.signal.aborted || this.deps.isDestroyed()) {
				patchCaptureState({
					phase: getCaptureState().draft ? 'review' : 'idle',
					progressMessage: '',
				});
				return;
			}
			if (err instanceof SourceExtractionError) {
				const norm = normalizeError(err, err.message);
				debugLogger.logError('capture', norm);
				const nextStatus =
					err.fallbackReason === 'no-captions'
						? ('needs-manual-input' as const)
						: ('error' as const);
				const updatedSources = recomputeFreeTierLocks(
					getCaptureState().sources.map((src) =>
						src.id === err.sourceId
							? {
									...src,
									status: nextStatus,
									errorMessage: err.message,
									metadata: {
										...src.metadata,
										fallbackReason: err.fallbackReason,
										...(err.httpStatus !== undefined
											? { fallbackHttpStatus: err.httpStatus }
											: {}),
									},
								}
							: src,
					),
				);
				patchCaptureState({
					sources: updatedSources,
					phase: getCaptureState().draft ? 'review' : 'idle',
					progressMessage: '',
					errorMessage: null,
				});
				return;
			}
			const norm = normalizeError(err, String(err));
			debugLogger.logError('capture', norm);
			patchCaptureState({
				phase: 'error',
				progressMessage: '',
				errorMessage: norm.message,
			});
		} finally {
			if (this.runAbortController === ac) {
				this.runAbortController = null;
			}
		}
	}

	/** 추출 단계에서 새로 확인된 영상 길이·PDF 페이지 수를 대기열 상태 및 Free 잠금 배지에 동기화 */
	private syncExtractedSourceMetadata(
		payloads: readonly ExtractedSourcePayload[],
	): Map<string, CaptureSourceItem> {
		const payloadBySourceId = new Map<string, ExtractedSourcePayload>();
		for (const p of payloads) {
			payloadBySourceId.set(p.sourceId, p);
		}
		const syncedSources = recomputeFreeTierLocks(
			getCaptureState().sources.map((src) => {
				const matched = payloadBySourceId.get(src.id);
				if (!matched) return src;
				const nextDurationSec =
					typeof matched.durationSec === 'number' && matched.durationSec > 0
						? matched.durationSec
						: src.metadata.durationSec;
				const nextNumPages =
					typeof matched.numPages === 'number' && matched.numPages > 0
						? matched.numPages
						: src.metadata.numPages;
				return {
					...src,
					metadata: {
						...src.metadata,
						durationSec: nextDurationSec,
						numPages: nextNumPages,
					},
				};
			}),
		);
		patchCaptureState({ sources: syncedSources });

		const syncedById = new Map<string, CaptureSourceItem>();
		for (const src of syncedSources) {
			syncedById.set(src.id, src);
		}
		return syncedById;
	}

	private async synthesizeFromPayloads(
		payloads: readonly ExtractedSourcePayload[],
		refinementInstruction: string | undefined,
		signal: AbortSignal,
		previousDraftSnapshot?: CaptureDraftResult['previousDraftSnapshot'],
		preloadedCustomTemplate?: string,
		sourcesSignature?: string,
	): Promise<void> {
		const state = getCaptureState();
		const isPro = canUseProFeature('source-capture');
		const nextDraftSourcesSignature = sourcesSignature ?? state.draftSourcesSignature;

		if (isPro && state.batchMode === 'batch' && payloads.length > 1) {
			const drafts: CaptureDraftResult[] = [];
			for (let i = 0; i < payloads.length; i++) {
				if (signal.aborted) throw new CaptureAbortError();
				const draft = await this.synthesizeSingleDraft(
					[payloads[i]],
					refinementInstruction,
					signal,
					`${i + 1}/${payloads.length}`,
					preloadedCustomTemplate,
				);
				drafts.push(draft);
			}
			patchCaptureState({
				phase: 'review',
				progressMessage: '',
				streamingMarkdown: '',
				batchDrafts: drafts,
				activeBatchIndex: 0,
				draft: drafts[0] ?? null,
				draftSourcesSignature: nextDraftSourcesSignature,
			});
			return;
		}

		const synthesized = await this.synthesizeSingleDraft(
			payloads,
			refinementInstruction,
			signal,
			undefined,
			preloadedCustomTemplate,
		);
		const draft: CaptureDraftResult = previousDraftSnapshot
			? { ...synthesized, previousDraftSnapshot }
			: synthesized;
		patchCaptureState({
			phase: 'review',
			progressMessage: '',
			streamingMarkdown: '',
			batchDrafts: [draft],
			activeBatchIndex: 0,
			draft,
			draftSourcesSignature: nextDraftSourcesSignature,
		});
	}

	private async synthesizeSingleDraft(
		payloads: readonly ExtractedSourcePayload[],
		refinementInstruction: string | undefined,
		signal: AbortSignal,
		batchPrefix?: string,
		preloadedCustomTemplate?: string,
	): Promise<CaptureDraftResult> {
		const state = getCaptureState();
		const templateDef = getCaptureTemplateDefinition(state.templateId);
		const isPro = canUseProFeature('source-capture');
		const primaryTitle = payloads[0]?.title || 'Captured Note';
		const prefixText = batchPrefix ? `[${batchPrefix}] ` : '';

		const customCtx = await this.resolveCustomTemplate(
			state,
			primaryTitle,
			payloads,
			preloadedCustomTemplate,
		);

		const generated = await generateCaptureBodyMarkdown({
			app: this.deps.app,
			plugin: this.deps.plugin,
			templateId: state.templateId,
			templateDef,
			isPro,
			payloads,
			customTemplateContent: customCtx.customTemplateContent,
			refinementInstruction,
			signal,
			enforceMinMapReduceTokens: false,
			onClippingStart: () => {
				patchCaptureState({
					phase: 'generating',
					progressMessage: `${prefixText}${t('sourceCapture.progress.assembling')}`,
				});
			},
			onMapProgress: (cur, total, chunk) => {
				patchCaptureState({
					phase: 'generating',
					progressMessage: `${prefixText}${t('sourceCapture.progress.mapProgress', {
						current: cur,
						total,
						range: chunk.rangeLabel,
					})}`,
				});
			},
			onIntermediateReduceProgress: (cur, total) => {
				patchCaptureState({
					phase: 'generating',
					progressMessage: `${prefixText}${t('sourceCapture.progress.reduceCondensing', {
						current: cur,
						total,
					})}`,
				});
			},
			onReduceStart: () => {
				patchCaptureState({
					phase: 'generating',
					progressMessage: `${prefixText}${t('sourceCapture.progress.reduceGenerating')}`,
					streamingMarkdown: '',
				});
			},
			onReduceChunk: (acc) => {
				patchCaptureState({ streamingMarkdown: acc });
			},
			onStreamStart: (modelId) => {
				patchCaptureState({
					phase: 'generating',
					progressMessage: `${prefixText}${t('sourceCapture.progress.generating', { model: modelId })}`,
					streamingMarkdown: '',
				});
			},
			onStreamChunk: (cleanedAccumulated) => {
				patchCaptureState({ streamingMarkdown: cleanedAccumulated });
			},
		});

		// 위키링크 및 연관 노트 탐색 (Free는 비용 0원 BM25/토큰 힌트, Pro는 RAG 의미 기반 추천)
		patchCaptureState({
			phase: 'linking',
			progressMessage: `${prefixText}${t('sourceCapture.progress.linking')}`,
		});

		const assembled = await enrichAndAssembleCaptureDraft({
			app: this.deps.app,
			plugin: this.deps.plugin,
			isPro,
			templateId: state.templateId,
			autoWikiLink: state.autoWikiLink,
			primaryTitle,
			payloads,
			bodyMarkdown: generated.bodyMarkdown,
			customTemplateFrontmatter: customCtx.customTemplateFrontmatter,
			hasContentSlot: customCtx.hasContentSlot,
			hasLinksSlot: customCtx.hasLinksSlot,
			rawContent: customCtx.rawContent,
			signal,
			suggestSemanticWhenAutoWikiLinkDisabled: true,
		});

		return {
			title: assembled.title,
			frontmatter: assembled.frontmatter,
			bodyMarkdown: assembled.bodyMarkdown,
			fullMarkdown: assembled.fullMarkdown,
			autoLinkedCount: assembled.autoLinkedCount,
			ragHintCount: assembled.ragHintCount,
			usedLlm: generated.usedLlm,
			sources: [...payloads],
			semanticSuggestions: assembled.semanticSuggestions,
			usedMapReduce: generated.usedMapReduce,
			mapReduceChunks: generated.mapReduceChunks,
			hasTruncatedSource: generated.hasTruncatedSource,
			omittedMapReduceChunks:
				generated.omittedMapReduceChunks > 0 ? generated.omittedMapReduceChunks : undefined,
			initialBodyMarkdown: assembled.bodyMarkdown,
			templateId: state.templateId,
			customLinksMarker: assembled.customLinksInjected || undefined,
			templateFolderOverride: customCtx.templateFolderOverride,
			templateFilenamePatternOverride: customCtx.templateFilenamePatternOverride,
		};
	}

	/** 커스텀 템플릿 선택 시 경로·파일 존재 여부를 사전 검증하고 원문을 로드합니다. */
	private async loadRawCustomTemplate(state: CaptureRuntimeState): Promise<string | undefined> {
		if (state.templateId !== 'custom') {
			return undefined;
		}
		const trimmedPath = state.customTemplatePath.trim();
		if (!trimmedPath) {
			throw new Error(t('sourceCapture.errors.customTemplateMissing'));
		}
		const loaded = await loadVaultTemplateContent(this.deps.app, trimmedPath);
		if (!loaded) {
			throw new Error(
				t('sourceCapture.errors.customTemplateNotFound', { path: trimmedPath }),
			);
		}
		return loaded;
	}

	private async resolveCustomTemplate(
		state: CaptureRuntimeState,
		primaryTitle: string,
		payloads: readonly ExtractedSourcePayload[],
		preloadedCustomTemplate?: string,
	): Promise<ResolvedCustomTemplateContext> {
		if (state.templateId !== 'custom') {
			return createEmptyCustomTemplateContext();
		}
		const loaded =
			preloadedCustomTemplate !== undefined
				? preloadedCustomTemplate
				: await this.loadRawCustomTemplate(state);
		if (!loaded) {
			return createEmptyCustomTemplateContext();
		}
		return resolveLoadedCustomTemplate(this.deps.app, loaded, primaryTitle, payloads);
	}
}
