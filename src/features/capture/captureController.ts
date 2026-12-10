/**
 * captureController.ts
 *
 * Source-to-Note(멀티소스 노트화) 파이프라인 오케스트레이터.
 * 소스 추가·프리페치·Pro 권한 검증·추출·LLM 스트리밍·결정론적 위키링크·저장·Undo를 조율합니다.
 */

import { MarkdownView, Notice, TFile, type App } from 'obsidian';
import type LuminaPlugin from '../../main';
import {
	FREE_MAX_CAPTURE_PDF_PAGES,
	FREE_MAX_CAPTURE_SOURCES,
	FREE_MAX_CAPTURE_YOUTUBE_SEC,
	PRO_MAX_CAPTURE_SOURCES,
	canUseProFeature,
} from '../../core/store/entitlementStore';
import {
	getCaptureState,
	patchCaptureState,
	resetCaptureStore,
} from '../../core/store/captureStore';
import { activeSidebarTab, addPendingAttachment } from '../../core/store/chatStore';
import { activateView } from '../../core/views/viewHelper';
import { CHAT_VIEW_TYPE } from '../../shared/constants/viewTypes';
import { createProvider } from '../../core/llm-providers';
import { debugLogger } from '../../shared/debugLogger';
import { t } from '../../shared/locales/helpers';
import type {
	CaptureBatchMode,
	CaptureDraftResult,
	CaptureOutputMode,
	CaptureSavedRecord,
	CaptureSourceItem,
	CaptureTemplateId,
	ExtractedSourcePayload,
	SemanticLinkSuggestion,
} from '../../shared/types/capture.types';
import { normalizeError } from '../../shared/utils/errorUtils';
import { notifyProFeatureLocked, requestProUpgrade } from '../../shared/utils/proUpgradeModal';
import {
	resolveCaptureLlmProviderAndModel,
	resolveSourceCapturePreferences,
} from './capturePreferences';
import { validateCaptureEntitlement } from './captureProGuard';
import {
	ALL_CAPTURE_DOCUMENT_EXTENSIONS,
	EXTENDED_DOCUMENT_EXTENSIONS,
	extractDocumentSource,
	extractPdfSourceWithMeta,
	prefetchPdfSource,
} from './extractors/documentExtractor';
import {
	CaptureAbortError,
	detectUrlSourceType,
	parseUrlLines,
} from './extractors/sourceDetector';
import { fetchAndExtractWebPage } from './extractors/webExtractor';
import {
	extractYouTubeTranscript,
	fetchYouTubePlaylistVideos,
	prefetchYouTubeMeta,
} from './extractors/youtubeExtractor';
import { applyMocBacklinksWithApproval } from './linking/backlinkAppender';
import {
	applyDeterministicWikiLinks,
	estimateRelatedNotesHintFree,
	selectPromptVaultNoteTitles,
	suggestSemanticRelatedNotesPro,
	syncRelatedNotesSection,
} from './linking/captureLinkSuggester';
import {
	buildCaptureMessages,
	buildClippingMarkdownBody,
	cleanCaptureLlmOutput,
} from './synthesis/capturePromptBuilder';
import {
	runMapReduceSynthesis,
	shouldUseMapReduce,
} from './synthesis/mapReduceSummarizer';
import { getCaptureTemplateDefinition } from './templates/captureTemplates';
import {
	buildTemplateVarsFromPayloads,
	loadVaultTemplateContent,
	renderCustomTemplateVariables,
} from './templates/customTemplateResolver';
import {
	assembleCaptureMarkdown,
	buildCaptureFrontmatter,
	saveCaptureNote,
	undoSavedCapture,
} from './writer/captureNoteWriter';
import { findExistingCapturedNote } from './writer/duplicateSourceChecker';

function createSourceId(): string {
	if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
		return crypto.randomUUID();
	}
	return `src-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

/**
 * Source-to-Note 실행과 UI 상태를 제어하는 컨트롤러.
 */
export class CaptureController {
	private readonly plugin: LuminaPlugin;
	private readonly app: App;
	private runAbortController: AbortController | null = null;
	private playlistAbortController: AbortController | null = null;
	private mocAbortController: AbortController | null = null;
	private prefetchAbortControllers = new Map<string, AbortController>();
	private lastPayloads: ExtractedSourcePayload[] = [];
	private destroyed = false;

	constructor(plugin: LuminaPlugin) {
		this.plugin = plugin;
		this.app = plugin.app;
		this.syncInitialPreferences();
	}

	/** 사용자 설정에서 기본 폴더·템플릿·위키링크 옵션을 초기 반영 */
	public syncInitialPreferences(): void {
		const prefs = resolveSourceCapturePreferences(this.plugin.settings);
		const isPro = canUseProFeature('source-capture');
		const tpl = getCaptureTemplateDefinition(prefs.defaultTemplate);
		const safeTemplate: CaptureTemplateId = !isPro && tpl.isPro ? 'summary' : tpl.id;
		const state = getCaptureState();
		if (state.sources.length === 0 && !state.draft) {
			patchCaptureState({
				targetFolder: prefs.defaultFolder,
				templateId: safeTemplate,
				autoWikiLink: prefs.autoWikiLink,
				customTemplatePath: isPro ? prefs.customTemplatePath : '',
			});
		}
	}

	/** 다중 소스 처리 모드 변경 (통합 합성 / 개별 생성) */
	public setBatchMode(batchMode: CaptureBatchMode): void {
		if (batchMode === 'batch' && !canUseProFeature('source-capture')) {
			requestProUpgrade(this.app, {
				focusFeature: 'source-capture',
				reasonMessage: t('proUpgrade.contextCaptureMultiSource', {
					count: Math.max(2, getCaptureState().sources.length),
				}),
			});
			return;
		}
		patchCaptureState({ batchMode });
	}

	/** 볼트 커스텀 템플릿 경로 설정 */
	public setCustomTemplatePath(customTemplatePath: string): void {
		patchCaptureState({ customTemplatePath: customTemplatePath.trim() });
	}

	/** PDF 추출 페이지 범위 설정 (Pro 전용) */
	public setPdfPageRange(id: string, startPage?: number, endPage?: number): void {
		if ((startPage !== undefined || endPage !== undefined) && !canUseProFeature('source-capture')) {
			notifyProFeatureLocked(this.app, 'source-capture', t('proUpgrade.contextCapturePdfRange'));
			return;
		}
		this.lastPayloads = [];
		this.updateSourceById(id, (s) => ({
			...s,
			startPage: typeof startPage === 'number' && startPage > 0 ? Math.floor(startPage) : undefined,
			endPage: typeof endPage === 'number' && endPage > 0 ? Math.floor(endPage) : undefined,
		}));
	}

	/** 배치 생성 모드에서 검수할 초안 탭 전환 */
	public setActiveBatchIndex(index: number): void {
		const state = getCaptureState();
		if (index < 0 || index >= state.batchDrafts.length) return;
		const target = state.batchDrafts[index];
		patchCaptureState({
			activeBatchIndex: index,
			draft: target,
			lastSaved: target.savedRecord ?? null,
			mocApplyStatus: null,
		});
	}

	/** 현재 세션이 저장까지 완료된 유휴 상태인지 확인 (외부 진입 시 자동 초기화 판단용) */
	public isSessionCompletedIdle(): boolean {
		const state = getCaptureState();
		if (
			state.phase === 'extracting' ||
			state.phase === 'linking' ||
			state.phase === 'generating' ||
			state.phase === 'saving' ||
			state.isLoadingPlaylist ||
			state.isApplyingMoc
		) {
			return false;
		}
		if (state.sources.length === 0) return false;
		if (state.batchDrafts.length > 1) {
			return (
				state.batchDrafts.every((d) => Boolean(d.savedRecord)) ||
				Boolean(
					state.lastSaved?.batchRecords &&
						state.lastSaved.batchRecords.length >= state.batchDrafts.length,
				)
			);
		}
		return Boolean(state.lastSaved);
	}

	/** 현재 캡처 세션을 완전히 초기화하고 기본 환경설정을 재동기화합니다 ("새 캡처"). */
	public resetSession(): void {
		this.cancelActiveRun();
		this.playlistAbortController?.abort();
		this.playlistAbortController = null;
		this.mocAbortController?.abort();
		this.mocAbortController = null;
		for (const ac of this.prefetchAbortControllers.values()) {
			ac.abort();
		}
		this.prefetchAbortControllers.clear();
		this.lastPayloads = [];
		resetCaptureStore();
		this.syncInitialPreferences();
	}

	/** Pro 의미 기반 위키링크 추천 항목 선택 토글 및 본문 관련 노트 섹션 즉시 동기화 */
	public toggleSemanticSuggestion(path: string): void {
		const state = getCaptureState();
		const draft = state.draft;
		if (!draft?.semanticSuggestions) return;

		const nextSuggestions: SemanticLinkSuggestion[] = draft.semanticSuggestions.map((item) =>
			item.path === path ? { ...item, selected: !item.selected } : item,
		);
		const selectedNames = nextSuggestions.filter((item) => item.selected).map((item) => item.basename);
		const nextBody = syncRelatedNotesSection(
			draft.bodyMarkdown,
			selectedNames,
			t('sourceCapture.review.relatedNotesHeading'),
		);
		const updatedDraft: CaptureDraftResult = {
			...draft,
			semanticSuggestions: nextSuggestions,
			bodyMarkdown: nextBody,
			fullMarkdown: assembleCaptureMarkdown(draft.frontmatter, nextBody),
		};

		const nextBatchDrafts = state.batchDrafts.map((d, idx) =>
			idx === state.activeBatchIndex ? updatedDraft : d,
		);
		patchCaptureState({ draft: updatedDraft, batchDrafts: nextBatchDrafts });
	}

	/** A안 MOC 역링크 대상 노트 추가 */
	public addMocTarget(file: TFile, sectionHeading: string = t('sourceCapture.review.defaultMocSection')): void {
		const current = getCaptureState().mocTargets;
		if (current.some((m) => m.path === file.path)) return;
		patchCaptureState({
			mocTargets: [
				...current,
				{
					path: file.path,
					basename: file.basename,
					sectionHeading,
				},
			],
		});
	}

	/** MOC 역링크 대상 제거 */
	public removeMocTarget(path: string): void {
		patchCaptureState({
			mocTargets: getCaptureState().mocTargets.filter((m) => m.path !== path),
		});
	}

	/** MOC 역링크 삽입 섹션 헤딩 수정 */
	public updateMocSectionHeading(path: string, sectionHeading: string): void {
		patchCaptureState({
			mocTargets: getCaptureState().mocTargets.map((m) =>
				m.path === path ? { ...m, sectionHeading } : m,
			),
		});
	}

	/** URL 문자열(여러 줄 가능)을 파싱해 대기열에 추가하고 즉시 프리페치를 시작합니다. */
	public async addUrlInput(rawText: string): Promise<void> {
		const lines = parseUrlLines(rawText);
		if (lines.length === 0) return;

		let duplicateCount = 0;
		for (const rawLine of lines) {
			const detected = detectUrlSourceType(rawLine);
			if (detected.kind === 'invalid') {
				new Notice(detected.errorReason ?? t('sourceCapture.errors.invalidUrl'));
				continue;
			}
			if (detected.kind === 'youtube-playlist' && detected.playlistId) {
				if (!canUseProFeature('source-capture')) {
					requestProUpgrade(this.app, {
						focusFeature: 'source-capture',
						reasonMessage: t('proUpgrade.contextCapturePlaylist'),
					});
					continue;
				}
				const remainingSlots = Math.max(0, PRO_MAX_CAPTURE_SOURCES - getCaptureState().sources.length);
				if (remainingSlots === 0) {
					new Notice(t('sourceCapture.errors.maxProSources', { max: PRO_MAX_CAPTURE_SOURCES }));
					continue;
				}
				this.playlistAbortController?.abort();
				const playlistAc = new AbortController();
				this.playlistAbortController = playlistAc;
				patchCaptureState({ isLoadingPlaylist: true });
				let videos: Awaited<ReturnType<typeof fetchYouTubePlaylistVideos>>;
				try {
					videos = await fetchYouTubePlaylistVideos(detected.playlistId, {
						maxItems: remainingSlots,
						preferredLangs: [this.plugin.settings.connections.language || 'en', 'en'],
						signal: playlistAc.signal,
					});
				} catch (err) {
					if (err instanceof CaptureAbortError || playlistAc.signal.aborted || this.destroyed) {
						return;
					}
					const norm = normalizeError(err, String(err));
					debugLogger.logError('capture', norm);
					new Notice(norm.message);
					continue;
				} finally {
					if (this.playlistAbortController === playlistAc) {
						this.playlistAbortController = null;
						patchCaptureState({ isLoadingPlaylist: false });
					}
				}
				if (videos.length === 0) {
					new Notice(t('sourceCapture.errors.playlistEmpty'));
					continue;
				}
				let addedCount = 0;
				for (const video of videos) {
					if (getCaptureState().sources.some((s) => s.input === video.url)) {
						duplicateCount++;
						continue;
					}
					const existingNote = findExistingCapturedNote(this.app, video.url);
					const id = createSourceId();
					this.appendSourceItem({
						id,
						type: 'youtube',
						input: video.url,
						label: video.title,
						status: 'prefetching',
						metadata: {
							title: video.title,
							existingNotePath: existingNote?.path,
						},
					});
					void this.prefetchItem(id);
					addedCount++;
				}
				if (addedCount > 0) {
					new Notice(t('sourceCapture.notices.playlistLoaded', { count: addedCount }));
				}
				continue;
			}

			const existing = getCaptureState().sources.some(
				(s) => s.input === detected.normalizedUrl,
			);
			if (existing) {
				duplicateCount++;
				continue;
			}

			const existingNote = findExistingCapturedNote(this.app, detected.normalizedUrl);
			const id = createSourceId();
			const item: CaptureSourceItem = {
				id,
				type: detected.kind === 'youtube' ? 'youtube' : 'web',
				input: detected.normalizedUrl,
				label: detected.normalizedUrl,
				status: 'prefetching',
				metadata: {
					existingNotePath: existingNote?.path,
				},
			};

			this.appendSourceItem(item);
			void this.prefetchItem(id);
		}

		if (duplicateCount > 0) {
			new Notice(t('sourceCapture.notices.duplicateSkipped', { count: duplicateCount }));
		}
	}

	/** 진행 중인 YouTube 재생목록 불러오기 취소 */
	public cancelPlaylistLoad(): void {
		if (this.playlistAbortController) {
			this.playlistAbortController.abort();
			this.playlistAbortController = null;
		}
		patchCaptureState({ isLoadingPlaylist: false });
	}

	/** 볼트 내 문서(PDF 또는 Pro DOCX/EPUB/PPTX) 파일을 대기열에 추가합니다. */
	public async addVaultFile(file: TFile): Promise<void> {
		const ext = file.extension.toLowerCase();
		if (!ALL_CAPTURE_DOCUMENT_EXTENSIONS.has(ext)) {
			new Notice(t('sourceCapture.errors.unsupportedFileExt', { ext }));
			return;
		}
		const exists = getCaptureState().sources.some((s) => s.vaultPath === file.path);
		if (exists) {
			new Notice(t('sourceCapture.notices.duplicateSkipped', { count: 1 }));
			return;
		}

		const isExtended = EXTENDED_DOCUMENT_EXTENSIONS.has(ext);
		const existingNote = findExistingCapturedNote(this.app, file.path);
		const id = createSourceId();
		const item: CaptureSourceItem = {
			id,
			type: isExtended ? 'document' : 'pdf',
			input: file.path,
			label: file.basename,
			vaultPath: file.path,
			status: isExtended ? 'ready' : 'prefetching',
			metadata: {
				title: file.basename,
				existingNotePath: existingNote?.path,
			},
		};
		this.appendSourceItem(item);
		if (!isExtended) {
			void this.prefetchItem(id);
		}
	}

	/** 볼트 내 PDF 파일을 대기열에 추가합니다 (`addVaultFile` 위임). */
	public async addVaultPdf(file: TFile): Promise<void> {
		await this.addVaultFile(file);
	}

	/** 외부에서 선택/드롭한 문서(PDF 또는 Pro DOCX/EPUB/PPTX) File 객체를 추가합니다. */
	public async addExternalFile(file: File): Promise<void> {
		const nameLower = file.name.toLowerCase();
		const dotIdx = nameLower.lastIndexOf('.');
		const ext = dotIdx >= 0 ? nameLower.slice(dotIdx + 1) : '';
		const resolvedExt = ext || (file.type === 'application/pdf' ? 'pdf' : '');
		if (!ALL_CAPTURE_DOCUMENT_EXTENSIONS.has(resolvedExt)) {
			new Notice(t('sourceCapture.errors.unsupportedFileExt', { ext: resolvedExt || file.name }));
			return;
		}

		const alreadyAdded = getCaptureState().sources.some(
			(s) =>
				s.externalFile &&
				s.externalFile.name === file.name &&
				s.externalFile.size === file.size &&
				s.externalFile.lastModified === file.lastModified,
		);
		if (alreadyAdded) {
			new Notice(t('sourceCapture.notices.duplicateSkipped', { count: 1 }));
			return;
		}

		const isExtended = EXTENDED_DOCUMENT_EXTENSIONS.has(resolvedExt);
		const id = createSourceId();
		const baseTitle = file.name.replace(/\.[^.]+$/, '');
		const item: CaptureSourceItem = {
			id,
			type: isExtended ? 'document' : 'pdf',
			input: file.name,
			label: baseTitle,
			externalFile: file,
			status: isExtended ? 'ready' : 'prefetching',
			metadata: { title: baseTitle },
		};
		this.appendSourceItem(item);
		if (!isExtended) {
			void this.prefetchItem(id);
		}
	}

	/** 외부 PDF 파일을 대기열에 추가합니다 (`addExternalFile` 위임). */
	public async addExternalPdf(file: File): Promise<void> {
		await this.addExternalFile(file);
	}

	/** 대기열에서 소스 제거 (마지막 소스 제거 시 잔여 초안·배너도 함께 정리) */
	public removeSource(id: string): void {
		this.prefetchAbortControllers.get(id)?.abort();
		this.prefetchAbortControllers.delete(id);
		this.lastPayloads = [];
		const next = getCaptureState().sources.filter((s) => s.id !== id);
		if (next.length === 0) {
			patchCaptureState({
				sources: [],
				draft: null,
				batchDrafts: [],
				activeBatchIndex: 0,
				lastSaved: null,
				mocTargets: [],
				mocApplyStatus: null,
				errorMessage: null,
				phase: 'idle',
				streamingMarkdown: '',
				progressMessage: '',
			});
			return;
		}
		patchCaptureState({ sources: this.recomputeFreeTierLocks(next) });
	}

	/** 대기열 내 소스 순서를 위/아래로 이동하고 Free 잠금 상태·추출 캐시를 갱신합니다. */
	public moveSource(id: string, direction: -1 | 1): void {
		const sources = getCaptureState().sources;
		const idx = sources.findIndex((s) => s.id === id);
		if (idx < 0) return;
		const nextIdx = idx + direction;
		if (nextIdx < 0 || nextIdx >= sources.length) return;
		const next = [...sources];
		const [moved] = next.splice(idx, 1);
		next.splice(nextIdx, 0, moved);
		this.lastPayloads = [];
		patchCaptureState({ sources: this.recomputeFreeTierLocks(next) });
	}

	/** 자막 없음/페이월 등으로 수동 입력된 본문을 반영합니다. */
	public updateManualText(id: string, manualText: string): void {
		const trimmed = manualText.trim();
		this.lastPayloads = [];
		const next = getCaptureState().sources.map((s) => {
			if (s.id !== id) return s;
			return {
				...s,
				manualText,
				status: trimmed.length > 0 ? ('ready' as const) : ('needs-manual-input' as const),
				metadata: s.metadata.fallbackReason
					? s.metadata
					: { ...s.metadata, fallbackReason: 'fetch-error' as const },
			};
		});
		patchCaptureState({ sources: this.recomputeFreeTierLocks(next) });
	}

	/** YouTube 자막 언어 선택 변경 */
	public selectCaptionLang(id: string, langCode: string): void {
		this.lastPayloads = [];
		const next = getCaptureState().sources.map((s) =>
			s.id === id
				? { ...s, metadata: { ...s.metadata, selectedCaptionLang: langCode } }
				: s,
		);
		patchCaptureState({ sources: next });
	}

	/** Free 티어 제한 잠금 배지 재계산 */
	public refreshFreeLockFlags(): void {
		const current = getCaptureState().sources;
		const next = this.recomputeFreeTierLocks(current);
		const changed = next.some(
			(item, idx) => Boolean(item.lockedByFreeTier) !== Boolean(current[idx]?.lockedByFreeTier),
		);
		if (changed) {
			patchCaptureState({ sources: next });
		}
	}

	private appendSourceItem(item: CaptureSourceItem): void {
		this.lastPayloads = [];
		const next = this.recomputeFreeTierLocks([...getCaptureState().sources, item]);
		patchCaptureState({ sources: next, errorMessage: null });
	}

	private recomputeFreeTierLocks(items: readonly CaptureSourceItem[]): CaptureSourceItem[] {
		const isPro = canUseProFeature('source-capture');
		return items.map((item, idx) => {
			if (isPro) {
				return item.lockedByFreeTier ? { ...item, lockedByFreeTier: false } : item;
			}
			const overCount = idx >= FREE_MAX_CAPTURE_SOURCES;
			const overYoutube =
				item.type === 'youtube' &&
				typeof item.metadata.durationSec === 'number' &&
				item.metadata.durationSec > FREE_MAX_CAPTURE_YOUTUBE_SEC;
			const overPdf =
				item.type === 'pdf' &&
				typeof item.metadata.numPages === 'number' &&
				item.metadata.numPages > FREE_MAX_CAPTURE_PDF_PAGES;
			const locked = overCount || overYoutube || overPdf || item.type === 'document';
			return { ...item, lockedByFreeTier: locked };
		});
	}

	private updateSourceById(
		id: string,
		updater: (item: CaptureSourceItem) => CaptureSourceItem,
	): void {
		const updated = getCaptureState().sources.map((s) => (s.id === id ? updater(s) : s));
		patchCaptureState({ sources: this.recomputeFreeTierLocks(updated) });
	}

	private async prefetchItem(id: string): Promise<void> {
		const target = getCaptureState().sources.find((s) => s.id === id);
		if (!target) return;

		const ac = new AbortController();
		this.prefetchAbortControllers.set(id, ac);

		try {
			if (target.type === 'youtube') {
				const detected = detectUrlSourceType(target.input);
				if (!detected.videoId) {
					this.updateSourceById(id, (s) => ({
						...s,
						status: 'error',
						metadata: {
							...s.metadata,
							fallbackReason: s.metadata.fallbackReason ?? 'fetch-error',
						},
						errorMessage: t('sourceCapture.errors.invalidUrl'),
					}));
					return;
				}
				const preferredLang = this.plugin.settings.connections.language || 'en';
				const res = await prefetchYouTubeMeta(detected.videoId, {
					preferredLangs: [preferredLang, 'en'],
					signal: ac.signal,
				});
				if (ac.signal.aborted || this.destroyed) return;

				this.updateSourceById(id, (s) => ({
					...s,
					label: res.metadata.title || s.label,
					status: res.hasCaptions ? 'ready' : 'needs-manual-input',
					metadata: {
						...res.metadata,
						existingNotePath: s.metadata.existingNotePath,
					},
					errorMessage: res.hasCaptions
						? undefined
						: t('sourceCapture.fallback.noCaptions'),
				}));
				return;
			}

			if (target.type === 'web') {
				const webRes = await fetchAndExtractWebPage(target.input, ac.signal);
				if (ac.signal.aborted || this.destroyed) return;

				this.updateSourceById(id, (s) => ({
					...s,
					label: webRes.metadata.title || s.label,
					status: webRes.ok
						? 'ready'
						: webRes.needsManualInput
							? 'needs-manual-input'
							: 'error',
					metadata: {
						...webRes.metadata,
						existingNotePath: s.metadata.existingNotePath,
					},
					manualText: webRes.ok ? webRes.markdownText : s.manualText,
					errorMessage: webRes.ok ? undefined : webRes.message,
				}));
				return;
			}

			if (target.type === 'pdf') {
				const meta = await prefetchPdfSource(this.app, target);
				if (ac.signal.aborted || this.destroyed) return;
				if (meta.numPages <= 0) {
					this.updateSourceById(id, (s) => ({
						...s,
						status: 'error',
						metadata: {
							...s.metadata,
							fallbackReason: s.metadata.fallbackReason ?? 'fetch-error',
						},
						errorMessage: t('sourceCapture.errors.pdfParseFailed'),
					}));
					return;
				}
				this.updateSourceById(id, (s) => ({
					...s,
					label: meta.title || s.label,
					status: 'ready',
					metadata: {
						...s.metadata,
						title: meta.title || s.metadata.title || s.label,
						author: meta.author,
						numPages: meta.numPages,
					},
				}));
			}
		} catch (err) {
			if (err instanceof CaptureAbortError || ac.signal.aborted || this.destroyed) {
				return;
			}
			const norm = normalizeError(err, String(err));
			debugLogger.logWarn('capture', `Prefetch failed (${target.input}): ${norm.message}`);
			this.updateSourceById(id, (s) => ({
				...s,
				status: 'needs-manual-input',
				metadata: {
					...s.metadata,
					fallbackReason: s.metadata.fallbackReason ?? 'fetch-error',
				},
				errorMessage: norm.message,
			}));
		} finally {
			this.prefetchAbortControllers.delete(id);
		}
	}

	/**
	 * 대기열 소스를 추출하고(또는 세션 캐시 재사용) 템플릿 기반 노트 초안을 생성합니다.
	 */
	public async generateDraft(options?: {
		refinementInstruction?: string;
		firstSourceOnly?: boolean;
	}): Promise<void> {
		const state = getCaptureState();
		if (state.sources.length === 0) {
			new Notice(t('sourceCapture.errors.emptySources'));
			return;
		}

		const targetSources = options?.firstSourceOnly
			? state.sources.slice(0, 1)
			: state.sources;

		const isPro = canUseProFeature('source-capture');
		const check = validateCaptureEntitlement({
			sources: targetSources,
			templateId: state.templateId,
			batchMode: state.batchMode,
			isPro,
		});
		if (!check.allowed) {
			if (check.isHardCap) {
				new Notice(check.reasonMessage);
				return;
			}
			requestProUpgrade(this.app, {
				focusFeature: 'source-capture',
				reasonMessage: check.reasonMessage,
			});
			return;
		}

		this.cancelActiveRun();
		const ac = new AbortController();
		this.runAbortController = ac;

		patchCaptureState({
			phase: 'extracting',
			progressMessage: t('sourceCapture.progress.extracting'),
			streamingMarkdown: '',
			errorMessage: null,
			lastSaved: null,
			mocApplyStatus: null,
		});

		try {
			// 1. 소스 텍스트 추출
			const payloads: ExtractedSourcePayload[] = [];
			for (let i = 0; i < targetSources.length; i++) {
				if (ac.signal.aborted) throw new CaptureAbortError();
				const src = targetSources[i];
				patchCaptureState({
					progressMessage: t('sourceCapture.progress.extractingItem', {
						current: i + 1,
						total: targetSources.length,
						title: src.label,
					}),
				});

				const payload = await this.extractSingleSource(src, ac.signal);
				if (!payload.text.trim()) {
					throw new Error(t('sourceCapture.errors.emptyExtractedText', { title: src.label }));
				}
				payloads.push(payload);
			}

			// 추출 단계에서 새로 확인된 영상 길이·PDF 페이지 수를 대기열 상태 및 Free 잠금 배지에 즉시 동기화
			const payloadBySourceId = new Map<string, ExtractedSourcePayload>();
			for (const p of payloads) {
				payloadBySourceId.set(p.sourceId, p);
			}
			const syncedSources = this.recomputeFreeTierLocks(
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

			// 길이 기준 Free 재검증 (lengthSeconds가 0이었던 YouTube 자막 폴백 대응)
			const postCheck = validateCaptureEntitlement({
				sources: targetSources.map((src) => syncedById.get(src.id) ?? src),
				templateId: state.templateId,
				batchMode: state.batchMode,
				isPro,
			});
			if (!postCheck.allowed) {
				patchCaptureState({
					phase: getCaptureState().draft ? 'review' : 'idle',
					progressMessage: '',
				});
				requestProUpgrade(this.app, {
					focusFeature: 'source-capture',
					reasonMessage: postCheck.reasonMessage,
				});
				return;
			}

			this.lastPayloads = payloads;
			await this.synthesizeFromPayloads(payloads, options?.refinementInstruction, ac.signal);
		} catch (err) {
			if (err instanceof CaptureAbortError || ac.signal.aborted || this.destroyed) {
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

	/**
	 * 이미 추출된 페이로드를 재사용해 템플릿 변경·재정리만 빠르게 재실행합니다.
	 */
	public async regenerateWithInstruction(refinementInstruction?: string): Promise<void> {
		const state = getCaptureState();
		if (this.lastPayloads.length === 0) {
			await this.generateDraft({ refinementInstruction });
			return;
		}

		const isPro = canUseProFeature('source-capture');
		const check = validateCaptureEntitlement({
			sources: state.sources.slice(0, this.lastPayloads.length),
			templateId: state.templateId,
			batchMode: state.batchMode,
			isPro,
		});
		if (!check.allowed) {
			if (check.isHardCap) {
				new Notice(check.reasonMessage);
				return;
			}
			requestProUpgrade(this.app, {
				focusFeature: 'source-capture',
				reasonMessage: check.reasonMessage,
			});
			return;
		}

		this.cancelActiveRun();
		const ac = new AbortController();
		this.runAbortController = ac;

		const prevSnapshot = state.draft
			? {
					title: state.draft.title,
					frontmatter: { ...state.draft.frontmatter },
					bodyMarkdown: state.draft.bodyMarkdown,
					fullMarkdown: state.draft.fullMarkdown,
				}
			: undefined;

		patchCaptureState({
			errorMessage: null,
			lastSaved: null,
			mocApplyStatus: null,
		});

		try {
			const isSingleBatchRegen =
				isPro &&
				state.batchMode === 'batch' &&
				state.batchDrafts.length > 1 &&
				state.activeBatchIndex >= 0 &&
				state.activeBatchIndex < state.batchDrafts.length;

			if (isSingleBatchRegen) {
				const targetIndex = state.activeBatchIndex;
				const targetPayload = this.lastPayloads[targetIndex] ?? state.draft?.sources?.[0];
				if (targetPayload) {
					const synthesized = await this.synthesizeSingleDraft(
						[targetPayload],
						refinementInstruction,
						ac.signal,
						`${targetIndex + 1}/${state.batchDrafts.length}`,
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
				this.lastPayloads,
				refinementInstruction,
				ac.signal,
				prevSnapshot,
			);
		} catch (err) {
			if (err instanceof CaptureAbortError || ac.signal.aborted || this.destroyed) {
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

	private async synthesizeFromPayloads(
		payloads: readonly ExtractedSourcePayload[],
		refinementInstruction: string | undefined,
		signal: AbortSignal,
		previousDraftSnapshot?: CaptureDraftResult['previousDraftSnapshot'],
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

		const synthesized = await this.synthesizeSingleDraft(payloads, refinementInstruction, signal);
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
	): Promise<CaptureDraftResult> {
		const state = getCaptureState();
		const templateDef = getCaptureTemplateDefinition(state.templateId);
		const isPro = canUseProFeature('source-capture');
		const primaryTitle = payloads[0]?.title || 'Captured Note';
		const prefixText = batchPrefix ? `[${batchPrefix}] ` : '';

		let customTemplateContent: string | undefined;
		if (state.templateId === 'custom') {
			if (!state.customTemplatePath) {
				throw new Error(t('sourceCapture.errors.customTemplateMissing'));
			}
			const loaded = await loadVaultTemplateContent(this.app, state.customTemplatePath);
			if (!loaded) {
				throw new Error(t('sourceCapture.errors.customTemplateNotFound', { path: state.customTemplatePath }));
			}
			const preVars = buildTemplateVarsFromPayloads(primaryTitle, payloads);
			customTemplateContent = renderCustomTemplateVariables(loaded, {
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
		}

		let bodyMarkdown: string;
		let usedLlm = false;
		let usedMapReduce = false;
		let mapReduceChunks = 0;

		if (!templateDef.usesLlm) {
			patchCaptureState({
				phase: 'generating',
				progressMessage: `${prefixText}${t('sourceCapture.progress.assembling')}`,
			});
			bodyMarkdown = buildClippingMarkdownBody(payloads);
		} else {
			const prefs = resolveSourceCapturePreferences(this.plugin.settings);
			const resolved = resolveCaptureLlmProviderAndModel(this.plugin, prefs);
			if (!resolved) {
				throw new Error(t('sourceCapture.errors.noLlmProvider'));
			}

			const vaultTitles = selectPromptVaultNoteTitles(this.app, this.plugin, payloads, 40);

			const provider = createProvider(resolved.providerConfig);

			if (shouldUseMapReduce(payloads, isPro)) {
				const mrResult = await runMapReduceSynthesis({
					provider,
					modelId: resolved.modelId,
					payloads,
					templateId: state.templateId,
					customTemplateContent,
					vaultNoteTitles: vaultTitles,
					responseLanguage: this.plugin.settings.chat.responseLanguage,
					refinementInstruction,
					maxOutputTokens: this.plugin.settings.chat.maxOutputTokens,
					ttftTimeoutMs: this.plugin.settings.chat.ttftTimeoutMs,
					interTokenTimeoutMs: this.plugin.settings.chat.interTokenTimeoutMs,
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
				bodyMarkdown = mrResult.bodyMarkdown;
				usedMapReduce = true;
				mapReduceChunks = mrResult.totalChunks;
			} else {
				patchCaptureState({
					phase: 'generating',
					progressMessage: `${prefixText}${t('sourceCapture.progress.generating', { model: resolved.modelId })}`,
					streamingMarkdown: '',
				});

				const { messages } = buildCaptureMessages({
					templateId: state.templateId,
					sources: payloads,
					vaultNoteTitles: vaultTitles,
					responseLanguage: this.plugin.settings.chat.responseLanguage,
					refinementInstruction,
					customTemplateContent,
				});

				let accumulated = '';
				await provider.stream(
					messages,
					{
						model: resolved.modelId,
						temperature: 0.3,
						maxOutputTokens: Math.max(2500, this.plugin.settings.chat.maxOutputTokens || 4000),
						signal,
						ttftTimeoutMs: this.plugin.settings.chat.ttftTimeoutMs,
						interTokenTimeoutMs: this.plugin.settings.chat.interTokenTimeoutMs,
					},
					(chunk) => {
						if (signal.aborted) return;
						accumulated += chunk;
						patchCaptureState({ streamingMarkdown: cleanCaptureLlmOutput(accumulated) });
					},
				);

				if (signal.aborted) throw new CaptureAbortError();
				bodyMarkdown = cleanCaptureLlmOutput(accumulated);
			}
			usedLlm = true;
		}

		// 위키링크 및 연관 노트 탐색 (Free는 비용 0원 BM25/토큰 힌트, Pro는 RAG 의미 기반 추천)
		patchCaptureState({
			phase: 'linking',
			progressMessage: `${prefixText}${t('sourceCapture.progress.linking')}`,
		});

		let autoLinkedCount = 0;
		if (state.autoWikiLink && bodyMarkdown) {
			const linked = applyDeterministicWikiLinks(
				this.app,
				this.plugin,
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
				this.app,
				this.plugin,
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
				this.app,
				this.plugin,
				primaryTitle,
				bodyMarkdown,
			);
		}

		if (signal.aborted) throw new CaptureAbortError();

		const frontmatter = buildCaptureFrontmatter(primaryTitle, payloads);
		const fullMarkdown = assembleCaptureMarkdown(frontmatter, bodyMarkdown);

		return {
			title: primaryTitle,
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
			};
		}

		if (src.type === 'youtube') {
			const detected = detectUrlSourceType(src.input);
			if (!detected.videoId) {
				throw new Error(t('sourceCapture.errors.invalidUrl'));
			}
			const yt = await extractYouTubeTranscript(detected.videoId, {
				langCode: src.metadata.selectedCaptionLang,
				preferredLangs: [this.plugin.settings.connections.language || 'en', 'en'],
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
			};
		}

		if (src.type === 'pdf') {
			const { text, numPages } = await extractPdfSourceWithMeta(this.app, src, { signal });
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
			const text = await extractDocumentSource(this.app, src, { signal });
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

	/** 검수 화면에서 편집한 본문 반영 */
	public updateDraftBody(bodyMarkdown: string): void {
		const state = getCaptureState();
		const draft = state.draft;
		if (!draft) return;
		const updated: CaptureDraftResult = {
			...draft,
			bodyMarkdown,
			fullMarkdown: assembleCaptureMarkdown(draft.frontmatter, bodyMarkdown),
		};
		patchCaptureState({
			draft: updated,
			batchDrafts: state.batchDrafts.map((d, idx) => (idx === state.activeBatchIndex ? updated : d)),
		});
	}

	/** 검수 화면에서 편집한 노트 제목(파일명·프론트매터) 반영 */
	public updateDraftTitle(title: string): void {
		const state = getCaptureState();
		const draft = state.draft;
		if (!draft) return;
		const nextFrontmatter = { ...draft.frontmatter, title };
		const updated: CaptureDraftResult = {
			...draft,
			title,
			frontmatter: nextFrontmatter,
			fullMarkdown: assembleCaptureMarkdown(nextFrontmatter, draft.bodyMarkdown),
		};
		patchCaptureState({
			draft: updated,
			batchDrafts: state.batchDrafts.map((d, idx) => (idx === state.activeBatchIndex ? updated : d)),
		});
	}

	/** 검수 화면에서 편집한 YAML 프론트매터를 반영하고 제목·전체 마크다운을 동기화 */
	public updateDraftFrontmatter(frontmatter: Record<string, unknown>): void {
		const state = getCaptureState();
		const draft = state.draft;
		if (!draft) return;
		const nextFrontmatter = { ...frontmatter };
		const nextTitle =
			typeof nextFrontmatter.title === 'string' && nextFrontmatter.title.trim()
				? nextFrontmatter.title.trim()
				: draft.title;
		const updated: CaptureDraftResult = {
			...draft,
			title: nextTitle,
			frontmatter: nextFrontmatter,
			fullMarkdown: assembleCaptureMarkdown(nextFrontmatter, draft.bodyMarkdown),
		};
		patchCaptureState({
			draft: updated,
			batchDrafts: state.batchDrafts.map((d, idx) => (idx === state.activeBatchIndex ? updated : d)),
		});
	}

	/** 재정리(Refine) 직전에 보관해 둔 이전 초안으로 1단계 복원 */
	public restorePreviousDraft(): void {
		const state = getCaptureState();
		const draft = state.draft;
		const snap = draft?.previousDraftSnapshot;
		if (!draft || !snap) return;
		const restored: CaptureDraftResult = {
			...draft,
			title: snap.title,
			frontmatter: { ...snap.frontmatter },
			bodyMarkdown: snap.bodyMarkdown,
			fullMarkdown: snap.fullMarkdown,
			previousDraftSnapshot: undefined,
		};
		patchCaptureState({
			draft: restored,
			batchDrafts: state.batchDrafts.map((d, idx) => (idx === state.activeBatchIndex ? restored : d)),
		});
		new Notice(t('sourceCapture.notices.restoredPreviousDraft'));
	}

	/** 현재 초안을 볼트에 저장(또는 에디터 커서 삽입) */
	public async saveCurrentDraft(outputModeOverride?: CaptureOutputMode): Promise<void> {
		const state = getCaptureState();
		if (!state.draft || state.phase === 'saving') return;

		const outputMode = outputModeOverride ?? state.outputMode;
		const activeView = this.app.workspace.getActiveViewOfType(MarkdownView);
		const rawActiveFile = activeView?.file ?? this.app.workspace.getActiveFile();
		const activeFile =
			rawActiveFile && rawActiveFile.extension?.toLowerCase() === 'md' ? rawActiveFile : null;
		const activeEditor = activeFile ? (activeView?.editor ?? null) : null;
		const prefs = resolveSourceCapturePreferences(this.plugin.settings);
		const isPro = canUseProFeature('source-capture');
		const sourceType =
			state.draft.sources.length > 1 ? 'multi-source' : state.draft.sources[0]?.type;

		const draftToSave = state.draft;
		patchCaptureState({ phase: 'saving' });
		try {
			const record = await saveCaptureNote({
				app: this.app,
				title: draftToSave.title,
				bodyMarkdown: draftToSave.bodyMarkdown,
				fullMarkdown: draftToSave.fullMarkdown,
				targetFolder: state.targetFolder,
				outputMode,
				filenamePattern: isPro ? prefs.filenamePattern : undefined,
				sourceType,
				activeEditor,
				activeFile,
			});

			const savedRecord: CaptureSavedRecord = {
				...record,
				savedTitle: draftToSave.title,
				savedFullMarkdown: draftToSave.fullMarkdown,
			};
			const updatedDraft: CaptureDraftResult = {
				...draftToSave,
				savedRecord,
			};
			const latestState = getCaptureState();
			const nextBatchDrafts = latestState.batchDrafts.map((d, idx) =>
				idx === latestState.activeBatchIndex ? updatedDraft : d,
			);

			patchCaptureState({
				phase: 'review',
				draft: updatedDraft,
				batchDrafts: nextBatchDrafts,
				lastSaved: savedRecord,
				mocApplyStatus: null,
			});

			if (outputMode === 'cursor-insert' && !activeEditor && !activeFile) {
				new Notice(t('sourceCapture.notices.cursorFallbackNewNote', { path: record.filePath }), 5000);
			} else {
				new Notice(t('sourceCapture.notices.saved', { path: record.filePath }), 5000);
			}
		} catch (err) {
			const norm = normalizeError(err, String(err));
			debugLogger.logError('capture', norm);
			patchCaptureState({
				phase: 'review',
				errorMessage: norm.message,
			});
			new Notice(norm.message);
		}
	}

	/** 배치 생성 모드에서 모든 초안을 볼트에 일괄 저장 (Pro 전용) */
	public async saveAllBatchDrafts(): Promise<void> {
		const state = getCaptureState();
		if (state.batchDrafts.length === 0 || state.phase === 'saving') return;

		if (!canUseProFeature('source-capture')) {
			requestProUpgrade(this.app, {
				focusFeature: 'source-capture',
				reasonMessage: t('proUpgrade.contextCaptureMultiSource', { count: state.batchDrafts.length }),
			});
			return;
		}

		const unsavedEntries = state.batchDrafts
			.map((item, idx) => ({ item, idx }))
			.filter(({ item }) => !item.savedRecord);
		if (unsavedEntries.length === 0) {
			new Notice(t('sourceCapture.notices.allBatchAlreadySaved'));
			return;
		}

		const prefs = resolveSourceCapturePreferences(this.plugin.settings);
		const activeDraftSnapshot = state.batchDrafts[state.activeBatchIndex] ?? state.draft;
		const nextBatchDrafts = [...state.batchDrafts];
		patchCaptureState({ phase: 'saving' });
		const savedRecords: CaptureSavedRecord[] = [];
		const buildBatchSavedRecord = (): CaptureSavedRecord | null => {
			if (!savedRecords[0]) return null;
			const allSaved = nextBatchDrafts
				.map((d) => d.savedRecord)
				.filter((r): r is CaptureSavedRecord => Boolean(r));
			const combinedRecords = allSaved.length > savedRecords.length ? allSaved : savedRecords;
			const primaryRecord = combinedRecords[0] ?? savedRecords[0];
			const base: CaptureSavedRecord =
				combinedRecords.length > 1
					? { ...primaryRecord, batchRecords: [...combinedRecords] }
					: { ...primaryRecord };
			const activeSaved = nextBatchDrafts[state.activeBatchIndex]?.savedRecord;
			if (activeSaved && activeDraftSnapshot) {
				base.savedTitle = activeDraftSnapshot.title;
				base.savedFullMarkdown = activeDraftSnapshot.fullMarkdown;
			}
			return base;
		};

		try {
			for (let i = 0; i < unsavedEntries.length; i++) {
				const { item, idx } = unsavedEntries[i];
				const rec = await saveCaptureNote({
					app: this.app,
					title: item.title,
					bodyMarkdown: item.bodyMarkdown,
					fullMarkdown: item.fullMarkdown,
					targetFolder: state.targetFolder,
					outputMode: i === 0 ? 'new-note' : 'save-only',
					filenamePattern: prefs.filenamePattern,
					sourceType: item.sources[0]?.type,
				});
				const itemSavedRecord: CaptureSavedRecord = {
					...rec,
					savedTitle: item.title,
					savedFullMarkdown: item.fullMarkdown,
				};
				nextBatchDrafts[idx] = {
					...item,
					savedRecord: itemSavedRecord,
				};
				savedRecords.push(itemSavedRecord);
			}
			patchCaptureState({
				phase: 'review',
				batchDrafts: nextBatchDrafts,
				draft: nextBatchDrafts[state.activeBatchIndex] ?? state.draft,
				lastSaved: buildBatchSavedRecord(),
			});
			new Notice(t('sourceCapture.notices.batchSaved', { count: savedRecords.length }), 5000);
		} catch (err) {
			const norm = normalizeError(err, String(err));
			debugLogger.logError('capture', norm);
			patchCaptureState({
				phase: 'review',
				...(savedRecords.length > 0
					? {
							batchDrafts: nextBatchDrafts,
							draft: nextBatchDrafts[state.activeBatchIndex] ?? state.draft,
							lastSaved: buildBatchSavedRecord(),
						}
					: {}),
				errorMessage: norm.message,
			});
			new Notice(norm.message);
		}
	}

	/** A안: 새 노트 저장 완료 후 사용자가 클릭했을 때만 선택한 MOC 노트들에 승인 기반 역링크를 반영 */
	public async applySelectedMocBacklinks(options?: {
		onApprovalStart?: () => void;
	}): Promise<void> {
		const state = getCaptureState();
		if (!state.lastSaved || state.isApplyingMoc) return;
		if (!canUseProFeature('source-capture')) {
			requestProUpgrade(this.app, {
				focusFeature: 'source-capture',
				reasonMessage: t('proUpgrade.contextCaptureMocBacklink'),
			});
			return;
		}
		if (state.mocTargets.length === 0) return;

		const records =
			state.lastSaved.batchRecords && state.lastSaved.batchRecords.length > 0
				? state.lastSaved.batchRecords
				: [state.lastSaved];
		const savedNames = records
			.map((r) => r.filePath.split('/').pop()?.replace(/\.md$/i, '') ?? '')
			.filter(Boolean);
		if (savedNames.length === 0 && state.draft?.title) {
			savedNames.push(state.draft.title);
		}
		if (savedNames.length === 0) return;

		this.mocAbortController?.abort();
		const mocAc = new AbortController();
		this.mocAbortController = mocAc;
		patchCaptureState({ isApplyingMoc: true });

		try {
			const res = await applyMocBacklinksWithApproval(
				this.app,
				state.mocTargets,
				savedNames,
				mocAc.signal,
				{
					onApprovalStart: () => {
						new Notice(t('sourceCapture.notices.mocApprovalOpened'), 5000);
						options?.onApprovalStart?.();
					},
				},
			);
			if (mocAc.signal.aborted || this.destroyed) return;
			const summary = t('sourceCapture.notices.mocBacklinkResult', {
				applied: res.applied.length,
				skipped: res.skipped.length,
				rejected: res.rejected.length,
			});
			patchCaptureState({ mocApplyStatus: summary });
			new Notice(summary, 5000);
		} catch (err) {
			if (mocAc.signal.aborted || this.destroyed) return;
			const norm = normalizeError(err, String(err));
			debugLogger.logError('capture', norm);
			new Notice(norm.message);
		} finally {
			if (this.mocAbortController === mocAc) {
				this.mocAbortController = null;
			}
			patchCaptureState({ isApplyingMoc: false });
		}
	}

	/** 저장된 캡처 노트를 채팅 컨텍스트에 첨부하고 채팅 패널을 엽니다. */
	public async askSavedNoteInChat(): Promise<void> {
		const record = getCaptureState().lastSaved;
		if (!record) return;

		const file = this.app.vault.getAbstractFileByPath(record.filePath);
		if (!(file instanceof TFile)) return;

		activeSidebarTab.set('chat');
		addPendingAttachment({
			type: 'file',
			path: file.path,
			name: file.name,
		});
		await activateView(this.app.workspace, CHAT_VIEW_TYPE);
	}

	/** 직전 저장을 단일 파일 기준으로 되돌립니다 (새 노트 휴지통 이동 또는 커서 삽입 제거). */
	public async undoLastSave(): Promise<void> {
		const record = getCaptureState().lastSaved;
		if (!record) return;

		try {
			const undone = await undoSavedCapture(this.app, record);
			if (undone) {
				const latest = getCaptureState();
				const undonePaths = new Set(
					(record.batchRecords && record.batchRecords.length > 0
						? record.batchRecords
						: [record]
					).map((r) => r.filePath),
				);
				const nextBatchDrafts = latest.batchDrafts.map((d) =>
					d.savedRecord && undonePaths.has(d.savedRecord.filePath)
						? { ...d, savedRecord: undefined }
						: d,
				);
				const nextDraft =
					latest.draft?.savedRecord && undonePaths.has(latest.draft.savedRecord.filePath)
						? { ...latest.draft, savedRecord: undefined }
						: latest.draft;
				patchCaptureState({
					lastSaved: null,
					batchDrafts: nextBatchDrafts,
					draft: nextDraft,
				});
				const count = record.batchRecords?.length ?? 1;
				const label = count > 1 ? `${record.filePath} (+${count - 1})` : record.filePath;
				new Notice(t('sourceCapture.notices.undone', { path: label }));
			}
		} catch (err) {
			const norm = normalizeError(err, String(err));
			debugLogger.logError('capture', norm);
			new Notice(norm.message);
		}
	}

	/** 진행 중인 추출·생성 요청 즉시 취소 */
	public cancelActiveRun(): void {
		if (this.runAbortController) {
			this.runAbortController.abort();
			this.runAbortController = null;
		}
	}

	/** 컨트롤러 파괴 및 모든 비동기 작업 정리 */
	public destroy(): void {
		this.destroyed = true;
		this.cancelActiveRun();
		this.playlistAbortController?.abort();
		this.playlistAbortController = null;
		this.mocAbortController?.abort();
		this.mocAbortController = null;
		for (const ac of this.prefetchAbortControllers.values()) {
			ac.abort();
		}
		this.prefetchAbortControllers.clear();
		this.lastPayloads = [];
	}
}
