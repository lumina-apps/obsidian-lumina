/**
 * captureQueueService.ts
 *
 * Source-to-Note 대기열 관리(URL/재생목록/볼트·외부 파일 추가, 중복 검사, 프리페치, Free 잠금 갱신) 서비스.
 */

import { Notice, TFile, type App } from 'obsidian';
import type LuminaPlugin from '../../../main';
import {
	PRO_MAX_CAPTURE_SOURCES,
	canUseProFeature,
} from '../../../core/store/entitlementStore';
import { getCaptureState, patchCaptureState } from '../../../core/store/captureStore';
import { debugLogger } from '../../../shared/debugLogger';
import { t } from '../../../shared/locales/helpers';
import type { CaptureSourceItem } from '../../../shared/types/capture.types';
import { normalizeError } from '../../../shared/utils/errorUtils';
import { notifyProFeatureLocked, requestProUpgrade } from '../../../shared/utils/proUpgradeModal';
import { recomputeFreeTierLocks } from '../captureProGuard';
import {
	ALL_CAPTURE_DOCUMENT_EXTENSIONS,
	EXTENDED_DOCUMENT_EXTENSIONS,
	prefetchPdfSource,
} from '../extractors/documentExtractor';
import {
	CaptureAbortError,
	detectUrlSourceType,
	parseUrlLines,
} from '../extractors/sourceDetector';
import { fetchAndExtractWebPage } from '../extractors/webExtractor';
import {
	fetchYouTubePlaylistVideos,
	prefetchYouTubeMeta,
} from '../extractors/youtubeExtractor';
import { findExistingCapturedNote, normalizeSourceKey } from '../writer/duplicateSourceChecker';

function createSourceId(): string {
	if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
		return crypto.randomUUID();
	}
	return `src-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

/** CaptureQueueService 생성 의존성 */
export interface CaptureQueueServiceDeps {
	plugin: LuminaPlugin;
	app: App;
	isDestroyed: () => boolean;
	onInvalidatePayloads: () => void;
}

/**
 * 소스 대기열 추가·정렬·수동 입력·자막 언어·PDF 페이지 범위·프리페치를 담당하는 서비스.
 */
export class CaptureQueueService {
	private readonly deps: CaptureQueueServiceDeps;
	private playlistAbortController: AbortController | null = null;
	private prefetchAbortControllers = new Map<string, AbortController>();

	constructor(deps: CaptureQueueServiceDeps) {
		this.deps = deps;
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
					requestProUpgrade(this.deps.app, {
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
						preferredLangs: [this.deps.plugin.settings.connections.language || 'en', 'en'],
						signal: playlistAc.signal,
					});
				} catch (err) {
					if (err instanceof CaptureAbortError || playlistAc.signal.aborted || this.deps.isDestroyed()) {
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
					if (this.hasQueuedSourceKey(video.url)) {
						duplicateCount++;
						continue;
					}
					const existingNote = findExistingCapturedNote(this.deps.app, video.url);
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

			if (this.hasQueuedSourceKey(detected.normalizedUrl)) {
				duplicateCount++;
				continue;
			}

			const existingNote = findExistingCapturedNote(this.deps.app, detected.normalizedUrl);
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
		const existingNote = findExistingCapturedNote(this.deps.app, file.path);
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

	/** 대기열에서 소스 제거 (마지막 소스 제거 시 잔여 초안·배너도 함께 정리) */
	public removeSource(id: string): void {
		this.prefetchAbortControllers.get(id)?.abort();
		this.prefetchAbortControllers.delete(id);
		this.deps.onInvalidatePayloads();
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
		patchCaptureState({ sources: recomputeFreeTierLocks(next) });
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
		this.deps.onInvalidatePayloads();
		patchCaptureState({ sources: recomputeFreeTierLocks(next) });
	}

	/** 자막 없음/페이월 등으로 수동 입력된 본문을 반영합니다. */
	public updateManualText(id: string, manualText: string): void {
		const trimmed = manualText.trim();
		this.deps.onInvalidatePayloads();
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
		patchCaptureState({ sources: recomputeFreeTierLocks(next) });
	}

	/** YouTube 자막 언어 선택 변경 */
	public selectCaptionLang(id: string, langCode: string): void {
		this.deps.onInvalidatePayloads();
		const next = getCaptureState().sources.map((s) =>
			s.id === id
				? { ...s, metadata: { ...s.metadata, selectedCaptionLang: langCode } }
				: s,
		);
		patchCaptureState({ sources: next });
	}

	/** PDF 추출 페이지 범위 설정 (Pro 전용) */
	public setPdfPageRange(id: string, startPage?: number, endPage?: number): void {
		if ((startPage !== undefined || endPage !== undefined) && !canUseProFeature('source-capture')) {
			notifyProFeatureLocked(this.deps.app, 'source-capture', t('proUpgrade.contextCapturePdfRange'));
			return;
		}
		this.deps.onInvalidatePayloads();
		this.updateSourceById(id, (s) => ({
			...s,
			startPage: typeof startPage === 'number' && startPage > 0 ? Math.floor(startPage) : undefined,
			endPage: typeof endPage === 'number' && endPage > 0 ? Math.floor(endPage) : undefined,
		}));
	}

	/** Free 티어 제한 잠금 배지 재계산 */
	public refreshFreeLockFlags(): void {
		const current = getCaptureState().sources;
		const next = recomputeFreeTierLocks(current);
		const changed = next.some(
			(item, idx) => Boolean(item.lockedByFreeTier) !== Boolean(current[idx]?.lockedByFreeTier),
		);
		if (changed) {
			patchCaptureState({ sources: next });
		}
	}

	/** 진행 중인 재생목록 및 프리페치 요청 일괄 취소 */
	public abortAll(): void {
		this.playlistAbortController?.abort();
		this.playlistAbortController = null;
		for (const ac of this.prefetchAbortControllers.values()) {
			ac.abort();
		}
		this.prefetchAbortControllers.clear();
	}

	private hasQueuedSourceKey(rawRef: string): boolean {
		const targetKey = normalizeSourceKey(rawRef);
		if (!targetKey) return false;
		return getCaptureState().sources.some((s) => normalizeSourceKey(s.input) === targetKey);
	}

	private appendSourceItem(item: CaptureSourceItem): void {
		this.deps.onInvalidatePayloads();
		const next = recomputeFreeTierLocks([...getCaptureState().sources, item]);
		patchCaptureState({ sources: next, errorMessage: null });
	}

	private updateSourceById(
		id: string,
		updater: (item: CaptureSourceItem) => CaptureSourceItem,
	): void {
		const updated = getCaptureState().sources.map((s) => (s.id === id ? updater(s) : s));
		patchCaptureState({ sources: recomputeFreeTierLocks(updated) });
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
				const preferredLang = this.deps.plugin.settings.connections.language || 'en';
				const res = await prefetchYouTubeMeta(detected.videoId, {
					preferredLangs: [preferredLang, 'en'],
					signal: ac.signal,
				});
				if (ac.signal.aborted || this.deps.isDestroyed()) return;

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
				if (ac.signal.aborted || this.deps.isDestroyed()) return;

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
						truncated: webRes.truncated,
						existingNotePath: s.metadata.existingNotePath,
					},
					manualText: webRes.ok ? webRes.markdownText : s.manualText,
					errorMessage: webRes.ok ? undefined : webRes.message,
				}));
				return;
			}

			if (target.type === 'pdf') {
				const meta = await prefetchPdfSource(this.deps.app, target);
				if (ac.signal.aborted || this.deps.isDestroyed()) return;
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
			if (err instanceof CaptureAbortError || ac.signal.aborted || this.deps.isDestroyed()) {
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
}
