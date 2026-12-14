/**
 * captureSynthesisService.ts
 *
 * Source-to-Note 추출 및 초안 합성(커스텀 템플릿 해석, LLM 스트리밍/Map-Reduce, 위키링크/RAG 보강) 서비스.
 */

import { Notice, type App } from 'obsidian';
import type LuminaPlugin from '../../../main';
import { FREE_MAX_CAPTURE_SOURCES, canUseProFeature } from '../../../core/store/entitlementStore';
import {
	type CaptureRuntimeState,
	getCaptureState,
	patchCaptureState,
} from '../../../core/store/captureStore';
import { createProvider } from '../../../core/llm-providers';
import { debugLogger } from '../../../shared/debugLogger';
import { t } from '../../../shared/locales/helpers';
import type {
	CaptureDraftResult,
	CaptureSourceItem,
	ExtractedSourcePayload,
	SemanticLinkSuggestion,
} from '../../../shared/types/capture.types';
import { normalizeError } from '../../../shared/utils/errorUtils';
import { requestProUpgrade } from '../../../shared/utils/proUpgradeModal';
import {
	resolveCaptureLlmProviderAndModel,
	resolveSourceCapturePreferences,
} from '../capturePreferences';
import { recomputeFreeTierLocks, validateCaptureEntitlement } from '../captureProGuard';
import {
	extractDocumentSource,
	extractPdfSourceWithMeta,
} from '../extractors/documentExtractor';
import { CaptureAbortError, detectUrlSourceType } from '../extractors/sourceDetector';
import { fetchAndExtractWebPage } from '../extractors/webExtractor';
import { extractYouTubeTranscript } from '../extractors/youtubeExtractor';
import {
	applyDeterministicWikiLinks,
	estimateRelatedNotesHintFree,
	selectPromptVaultNoteTitles,
	suggestSemanticRelatedNotesPro,
	syncRelatedNotesSection,
} from '../linking/captureLinkSuggester';
import {
	buildCaptureMessages,
	buildClippingMarkdownBody,
	cleanCaptureLlmOutput,
} from '../synthesis/capturePromptBuilder';
import {
	runMapReduceSynthesis,
	shouldUseMapReduce,
} from '../synthesis/mapReduceSummarizer';
import {
	type CaptureTemplateDefinition,
	getCaptureTemplateDefinition,
} from '../templates/captureTemplates';
import {
	buildTemplateVarsFromPayloads,
	extractCustomTemplateFrontmatter,
	loadVaultTemplateContent,
	mergeCaptureFrontmatter,
	renderCustomTemplateVariables,
} from '../templates/customTemplateResolver';
import {
	assembleCaptureMarkdown,
	buildCaptureFrontmatter,
} from '../writer/captureNoteWriter';

/** CaptureSynthesisService 생성 의존성 */
export interface CaptureSynthesisServiceDeps {
	plugin: LuminaPlugin;
	app: App;
	isDestroyed: () => boolean;
	getLastPayloads: () => ExtractedSourcePayload[];
	setLastPayloads: (payloads: ExtractedSourcePayload[]) => void;
}

/**
 * 소스 본문 추출·LLM/Map-Reduce 초안 생성·위키링크/RAG 보강을 담당하는 서비스.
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
				.filter((s) => !s.lockedByFreeTier);
			targetSources =
				unlocked.length > 0 ? unlocked : state.sources.slice(0, FREE_MAX_CAPTURE_SOURCES);
		} else {
			targetSources = state.sources;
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

					const payload = await this.extractSingleSource(src, signal);
					if (!payload.text.trim()) {
						throw new Error(t('sourceCapture.errors.emptyExtractedText', { title: src.label }));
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
				await this.synthesizeFromPayloads(
					payloads,
					options?.refinementInstruction,
					signal,
					undefined,
					preloadedCustomTemplate,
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
	): Promise<void> {
		const state = getCaptureState();
		const isPro = canUseProFeature('source-capture');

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

		const { customTemplateContent, customTemplateFrontmatter } =
			await this.resolveCustomTemplate(state, primaryTitle, payloads, preloadedCustomTemplate);

		const generated = await this.generateBodyMarkdown({
			state,
			templateDef,
			isPro,
			payloads,
			customTemplateContent,
			refinementInstruction,
			signal,
			prefixText,
		});

		return this.enrichLinksAndAssembleDraft({
			state,
			isPro,
			primaryTitle,
			payloads,
			bodyMarkdown: generated.bodyMarkdown,
			customTemplateFrontmatter,
			signal,
			prefixText,
			usedLlm: generated.usedLlm,
			usedMapReduce: generated.usedMapReduce,
			mapReduceChunks: generated.mapReduceChunks,
			hasTruncatedSource: generated.hasTruncatedSource,
			omittedMapReduceChunks: generated.omittedMapReduceChunks,
		});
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
	): Promise<{
		customTemplateContent: string | undefined;
		customTemplateFrontmatter: Record<string, unknown> | null;
	}> {
		if (state.templateId !== 'custom') {
			return { customTemplateContent: undefined, customTemplateFrontmatter: null };
		}
		const loaded =
			preloadedCustomTemplate !== undefined
				? preloadedCustomTemplate
				: await this.loadRawCustomTemplate(state);
		if (!loaded) {
			return { customTemplateContent: undefined, customTemplateFrontmatter: null };
		}
		const preVars = buildTemplateVarsFromPayloads(primaryTitle, payloads);
		const customTemplateFrontmatter = extractCustomTemplateFrontmatter(loaded, {
			...preVars,
			tags: 'source-capture',
		});
		const customTemplateContent = renderCustomTemplateVariables(loaded, {
			title: preVars.title,
			source: preVars.source,
			author: preVars.author,
			date: preVars.date,
			timeline: preVars.timeline || '{{timeline}}',
			summary: '{{summary}}',
			quotes: '{{quotes}}',
			tags: '{{tags}}',
			links: '{{links}}',
		});
		return { customTemplateContent, customTemplateFrontmatter };
	}

	private async generateBodyMarkdown(params: {
		state: CaptureRuntimeState;
		templateDef: CaptureTemplateDefinition;
		isPro: boolean;
		payloads: readonly ExtractedSourcePayload[];
		customTemplateContent: string | undefined;
		refinementInstruction: string | undefined;
		signal: AbortSignal;
		prefixText: string;
	}): Promise<{
		bodyMarkdown: string;
		usedLlm: boolean;
		usedMapReduce: boolean;
		mapReduceChunks: number;
		hasTruncatedSource: boolean;
		omittedMapReduceChunks: number;
	}> {
		const {
			state,
			templateDef,
			isPro,
			payloads,
			customTemplateContent,
			refinementInstruction,
			signal,
			prefixText,
		} = params;

		let hasTruncatedSource = payloads.some((p) => Boolean(p.truncated));

		if (!templateDef.usesLlm) {
			patchCaptureState({
				phase: 'generating',
				progressMessage: `${prefixText}${t('sourceCapture.progress.assembling')}`,
			});
			return {
				bodyMarkdown: buildClippingMarkdownBody(payloads),
				usedLlm: false,
				usedMapReduce: false,
				mapReduceChunks: 0,
				hasTruncatedSource,
				omittedMapReduceChunks: 0,
			};
		}

		const prefs = resolveSourceCapturePreferences(this.deps.plugin.settings);
		const resolved = resolveCaptureLlmProviderAndModel(this.deps.plugin, prefs);
		if (!resolved) {
			throw new Error(t('sourceCapture.errors.noLlmProvider'));
		}

		const vaultTitles = selectPromptVaultNoteTitles(this.deps.app, this.deps.plugin, payloads, 40);
		const provider = createProvider(resolved.providerConfig);

		if (shouldUseMapReduce(payloads, isPro)) {
			const mrResult = await runMapReduceSynthesis({
				provider,
				modelId: resolved.modelId,
				payloads,
				templateId: state.templateId,
				customTemplateContent,
				vaultNoteTitles: vaultTitles,
				responseLanguage: this.deps.plugin.settings.chat.responseLanguage,
				refinementInstruction,
				maxOutputTokens: this.deps.plugin.settings.chat.maxOutputTokens,
				ttftTimeoutMs: this.deps.plugin.settings.chat.ttftTimeoutMs,
				interTokenTimeoutMs: this.deps.plugin.settings.chat.interTokenTimeoutMs,
				signal,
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

		patchCaptureState({
			phase: 'generating',
			progressMessage: `${prefixText}${t('sourceCapture.progress.generating', { model: resolved.modelId })}`,
			streamingMarkdown: '',
		});

		const { messages, hasTruncatedSource: promptTruncated } = buildCaptureMessages({
			templateId: state.templateId,
			sources: payloads,
			vaultNoteTitles: vaultTitles,
			responseLanguage: this.deps.plugin.settings.chat.responseLanguage,
			refinementInstruction,
			customTemplateContent,
		});
		if (promptTruncated) {
			hasTruncatedSource = true;
		}

		let accumulated = '';
		await provider.stream(
			messages,
			{
				model: resolved.modelId,
				temperature: 0.3,
				maxOutputTokens: Math.max(2500, this.deps.plugin.settings.chat.maxOutputTokens || 4000),
				signal,
				ttftTimeoutMs: this.deps.plugin.settings.chat.ttftTimeoutMs,
				interTokenTimeoutMs: this.deps.plugin.settings.chat.interTokenTimeoutMs,
			},
			(chunk) => {
				if (signal.aborted) return;
				accumulated += chunk;
				patchCaptureState({ streamingMarkdown: cleanCaptureLlmOutput(accumulated) });
			},
		);

		if (signal.aborted) throw new CaptureAbortError();
		return {
			bodyMarkdown: cleanCaptureLlmOutput(accumulated),
			usedLlm: true,
			usedMapReduce: false,
			mapReduceChunks: 0,
			hasTruncatedSource,
			omittedMapReduceChunks: 0,
		};
	}

	private async enrichLinksAndAssembleDraft(params: {
		state: CaptureRuntimeState;
		isPro: boolean;
		primaryTitle: string;
		payloads: readonly ExtractedSourcePayload[];
		bodyMarkdown: string;
		customTemplateFrontmatter: Record<string, unknown> | null;
		signal: AbortSignal;
		prefixText: string;
		usedLlm: boolean;
		usedMapReduce: boolean;
		mapReduceChunks: number;
		hasTruncatedSource: boolean;
		omittedMapReduceChunks: number;
	}): Promise<CaptureDraftResult> {
		const {
			state,
			isPro,
			primaryTitle,
			payloads,
			customTemplateFrontmatter,
			signal,
			prefixText,
			usedLlm,
			usedMapReduce,
			mapReduceChunks,
			hasTruncatedSource,
			omittedMapReduceChunks,
		} = params;
		let bodyMarkdown = params.bodyMarkdown;

		// 위키링크 및 연관 노트 탐색 (Free는 비용 0원 BM25/토큰 힌트, Pro는 RAG 의미 기반 추천)
		patchCaptureState({
			phase: 'linking',
			progressMessage: `${prefixText}${t('sourceCapture.progress.linking')}`,
		});

		let autoLinkedCount = 0;
		if (state.autoWikiLink && bodyMarkdown) {
			const linked = applyDeterministicWikiLinks(
				this.deps.app,
				this.deps.plugin,
				bodyMarkdown,
				primaryTitle,
			);
			bodyMarkdown = linked.newContent;
			autoLinkedCount = linked.linksAdded;
		}

		let ragHintCount = 0;
		let semanticSuggestions: SemanticLinkSuggestion[] | undefined;

		if (isPro) {
			const rawSuggestions = await suggestSemanticRelatedNotesPro(
				this.deps.app,
				this.deps.plugin,
				primaryTitle,
				bodyMarkdown,
				{ topK: 6, signal },
			);
			// 자동 위키링크가 꺼져 있으면 체크박스와 본문 상태가 일치하도록 초기 선택을 모두 해제
			semanticSuggestions = state.autoWikiLink
				? rawSuggestions
				: rawSuggestions.map((item) => ({ ...item, selected: false }));
			const preselected = semanticSuggestions
				.filter((item) => item.selected)
				.map((item) => item.basename);
			if (preselected.length > 0 && state.autoWikiLink) {
				bodyMarkdown = syncRelatedNotesSection(
					bodyMarkdown,
					preselected,
					t('sourceCapture.review.relatedNotesHeading'),
				);
			}
		} else {
			ragHintCount = await estimateRelatedNotesHintFree(
				this.deps.app,
				this.deps.plugin,
				primaryTitle,
				bodyMarkdown,
			);
		}

		if (signal.aborted) throw new CaptureAbortError();

		const baseFrontmatter = buildCaptureFrontmatter(primaryTitle, payloads);
		const frontmatter = mergeCaptureFrontmatter(baseFrontmatter, customTemplateFrontmatter);
		const draftTitle =
			typeof frontmatter.title === 'string' && frontmatter.title.trim()
				? frontmatter.title.trim()
				: primaryTitle;
		const fullMarkdown = assembleCaptureMarkdown(frontmatter, bodyMarkdown);

		return {
			title: draftTitle,
			frontmatter,
			bodyMarkdown,
			fullMarkdown,
			autoLinkedCount,
			ragHintCount,
			usedLlm,
			sources: [...payloads],
			semanticSuggestions,
			usedMapReduce,
			mapReduceChunks,
			hasTruncatedSource,
			omittedMapReduceChunks: omittedMapReduceChunks > 0 ? omittedMapReduceChunks : undefined,
			initialBodyMarkdown: bodyMarkdown,
		};
	}

	private async extractSingleSource(
		src: CaptureSourceItem,
		signal: AbortSignal,
	): Promise<ExtractedSourcePayload> {
		if (src.manualText && src.manualText.trim().length > 0) {
			return {
				sourceId: src.id,
				type: src.type,
				title: src.metadata.title || src.label,
				sourceRef: src.input,
				author: src.metadata.author,
				publishedAt: src.metadata.publishedAt,
				durationSec: src.metadata.durationSec,
				numPages: src.metadata.numPages,
				text: src.manualText.trim(),
				truncated: src.metadata.truncated,
			};
		}

		if (src.type === 'youtube') {
			const detected = detectUrlSourceType(src.input);
			if (!detected.videoId) {
				throw new Error(t('sourceCapture.errors.invalidUrl'));
			}
			const yt = await extractYouTubeTranscript(detected.videoId, {
				langCode: src.metadata.selectedCaptionLang,
				preferredLangs: [this.deps.plugin.settings.connections.language || 'en', 'en'],
				signal,
			});
			return {
				sourceId: src.id,
				type: 'youtube',
				title: yt.meta.title || src.label,
				sourceRef: src.input,
				author: yt.meta.author,
				durationSec: yt.effectiveDurationSec,
				text: yt.formattedText,
				segments: yt.segments,
			};
		}

		if (src.type === 'web') {
			const web = await fetchAndExtractWebPage(src.input, signal);
			if (!web.ok) {
				throw new Error(web.message ?? t('sourceCapture.errors.webFetchFailed'));
			}
			return {
				sourceId: src.id,
				type: 'web',
				title: web.metadata.title || src.label,
				sourceRef: src.input,
				author: web.metadata.author,
				publishedAt: web.metadata.publishedAt,
				text: web.markdownText,
				truncated: web.truncated,
			};
		}

		if (src.type === 'pdf') {
			const { text, numPages } = await extractPdfSourceWithMeta(this.deps.app, src, { signal });
			return {
				sourceId: src.id,
				type: 'pdf',
				title: src.metadata.title || src.label,
				sourceRef: src.vaultPath || src.input,
				author: src.metadata.author,
				numPages: numPages ?? src.metadata.numPages,
				text,
			};
		}

		if (src.type === 'document') {
			const text = await extractDocumentSource(this.deps.app, src, { signal });
			return {
				sourceId: src.id,
				type: 'document',
				title: src.metadata.title || src.label,
				sourceRef: src.vaultPath || src.input,
				author: src.metadata.author,
				text,
			};
		}

		throw new Error(t('sourceCapture.errors.unsupportedSource'));
	}
}
