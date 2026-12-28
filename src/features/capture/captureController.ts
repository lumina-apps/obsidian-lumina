/**
 * captureController.ts
 *
 * Source-to-Note(멀티소스 노트화) 파이프라인 파사드 컨트롤러.
 * 대기열·추출/합성·저장/MOC 서비스에 실행을 위임하며 공개 API와 세션 상태를 조율합니다.
 */

import { Notice, TFile, type App } from 'obsidian';
import type LuminaPlugin from '../../main';
import { PRO_MAX_CAPTURE_SOURCES, canUseProFeature } from '../../core/store/entitlementStore';
import {
	type CaptureRuntimeState,
	getCaptureState,
	patchCaptureState,
	resetCaptureStore,
} from '../../core/store/captureStore';
import { t } from '../../shared/locales/helpers';
import type {
	CaptureBatchMode,
	CaptureDraftResult,
	CaptureOutputMode,
	CaptureTemplateId,
	ExtractedSourcePayload,
	SemanticLinkSuggestion,
} from '../../shared/types/capture.types';
import { requestProUpgrade } from '../../shared/utils/proUpgradeModal';
import { resolveSourceCapturePreferences } from './capturePreferences';
import { hasAnyDirtyBatchDraft, isCaptureBusyPhase } from './captureDirtyState';
import { syncRelatedNotesSection } from './linking/captureLinkSuggester';
import { CapturePersistenceService } from './services/capturePersistenceService';
import { CaptureQueueService } from './services/captureQueueService';
import { CaptureSynthesisService } from './services/captureSynthesisService';
import { getCaptureTemplateDefinition } from './templates/captureTemplates';
import { assembleCaptureMarkdown } from './writer/captureNoteWriter';

/**
 * Source-to-Note 실행과 UI 상태를 제어하는 파사드 컨트롤러.
 */
export class CaptureController {
	private readonly plugin: LuminaPlugin;
	private readonly app: App;
	private readonly queueService: CaptureQueueService;
	private readonly synthesisService: CaptureSynthesisService;
	private readonly persistenceService: CapturePersistenceService;
	private lastPayloads: ExtractedSourcePayload[] = [];
	private destroyed = false;

	constructor(plugin: LuminaPlugin) {
		this.plugin = plugin;
		this.app = plugin.app;
		const isDestroyed = () => this.destroyed;

		this.queueService = new CaptureQueueService({
			plugin: this.plugin,
			app: this.app,
			isDestroyed,
			onInvalidatePayloads: () => {
				this.lastPayloads = [];
			},
		});
		this.synthesisService = new CaptureSynthesisService({
			plugin: this.plugin,
			app: this.app,
			isDestroyed,
			getLastPayloads: () => this.lastPayloads,
			setLastPayloads: (payloads) => {
				this.lastPayloads = payloads;
			},
		});
		this.persistenceService = new CapturePersistenceService({
			plugin: this.plugin,
			app: this.app,
			isDestroyed,
		});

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
		const state = getCaptureState();
		if (
			state.phase === 'extracting' ||
			state.phase === 'linking' ||
			state.phase === 'generating' ||
			state.phase === 'saving'
		) {
			return;
		}
		if (batchMode === 'batch' && !canUseProFeature('source-capture')) {
			requestProUpgrade(this.app, {
				focusFeature: 'source-capture',
				reasonMessage: t('proUpgrade.contextCaptureMultiSource', {
					count: Math.min(PRO_MAX_CAPTURE_SOURCES, Math.max(2, state.sources.length)),
				}),
			});
			return;
		}
		patchCaptureState({ batchMode });
	}

	/** 볼트 커스텀 템플릿 경로 설정 */
	public setCustomTemplatePath(customTemplatePath: string): void {
		const trimmed = customTemplatePath.trim();
		if (trimmed && !canUseProFeature('source-capture')) {
			requestProUpgrade(this.app, {
				focusFeature: 'source-capture',
				reasonMessage: t('proUpgrade.contextCaptureTemplate'),
			});
			return;
		}
		const current = getCaptureState();
		patchCaptureState(
			current.phase === 'error'
				? {
						customTemplatePath: trimmed,
						phase: current.draft ? 'review' : 'idle',
						errorMessage: null,
					}
				: { customTemplatePath: trimmed },
		);
	}

	/** PDF 추출 페이지 범위 설정 */
	public setPdfPageRange(id: string, startPage?: number, endPage?: number): void {
		this.queueService.setPdfPageRange(id, startPage, endPage);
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

	/** 현재 캡처 파이프라인이 추출·링크·생성·저장 중인지 확인합니다. */
	public isBusy(): boolean {
		return isCaptureBusyPhase(getCaptureState().phase);
	}

	/** 현재 세션이 저장까지 완료된 유휴 상태인지 확인 (외부 진입 시 자동 초기화 판단용) */
	public isSessionCompletedIdle(): boolean {
		const state = getCaptureState();
		if (
			isCaptureBusyPhase(state.phase) ||
			state.isLoadingPlaylist ||
			state.isApplyingMoc
		) {
			return false;
		}
		if (state.sources.length === 0) return false;
		// 저장 후 재편집된 초안이 하나라도 있으면 자동 초기화를 막아 데이터 유실을 방지합니다.
		if (hasAnyDirtyBatchDraft(state)) return false;
		if (state.batchDrafts.length > 1) {
			return state.batchDrafts.every((d) => Boolean(d.savedRecord));
		}
		return Boolean(state.lastSaved);
	}

	/** 현재 캡처 세션을 완전히 초기화하고 기본 환경설정을 재동기화합니다 ("새 캡처"). */
	public resetSession(): void {
		this.synthesisService.cancelActiveRun();
		this.queueService.abortAll();
		this.persistenceService.abortAll();
		this.lastPayloads = [];
		resetCaptureStore();
		this.syncInitialPreferences();
	}

	/** Pro 의미 기반 위키링크 추천 항목 선택 토글 및 본문 관련 노트 섹션 즉시 동기화 */
	public toggleSemanticSuggestion(path: string): void {
		this.patchActiveDraft((draft) => {
			if (!draft.semanticSuggestions) return null;
			const nextSuggestions: SemanticLinkSuggestion[] = draft.semanticSuggestions.map((item) =>
				item.path === path ? { ...item, selected: !item.selected } : item,
			);
			const selectedNames = nextSuggestions
				.filter((item) => item.selected)
				.map((item) => item.basename);
			const nextBody = syncRelatedNotesSection(
				draft.bodyMarkdown,
				selectedNames,
				t('sourceCapture.review.relatedNotesHeading'),
			);
			return {
				...draft,
				semanticSuggestions: nextSuggestions,
				bodyMarkdown: nextBody,
				fullMarkdown: assembleCaptureMarkdown(draft.frontmatter, nextBody),
			};
		});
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
		await this.queueService.addUrlInput(rawText);
	}

	/** 진행 중인 YouTube 재생목록 불러오기 취소 */
	public cancelPlaylistLoad(): void {
		this.queueService.cancelPlaylistLoad();
	}

	/** 볼트 내 문서(PDF 또는 Pro DOCX/EPUB/PPTX) 파일을 대기열에 추가합니다. */
	public async addVaultFile(file: TFile): Promise<void> {
		await this.queueService.addVaultFile(file);
	}

	/** 볼트 내 PDF 파일을 대기열에 추가합니다 (`addVaultFile` 위임). */
	public async addVaultPdf(file: TFile): Promise<void> {
		await this.queueService.addVaultFile(file);
	}

	/** 외부에서 선택/드롭한 문서(PDF 또는 Pro DOCX/EPUB/PPTX) File 객체를 추가합니다. */
	public async addExternalFile(file: File): Promise<void> {
		await this.queueService.addExternalFile(file);
	}

	/** 외부 PDF 파일을 대기열에 추가합니다 (`addExternalFile` 위임). */
	public async addExternalPdf(file: File): Promise<void> {
		await this.queueService.addExternalFile(file);
	}

	/** 대기열에서 소스 제거 (마지막 소스 제거 시 잔여 초안·배너도 함께 정리) */
	public removeSource(id: string): void {
		this.queueService.removeSource(id);
	}

	/** 대기열 내 소스 순서를 위/아래로 이동하고 Free 잠금 상태·추출 캐시를 갱신합니다. */
	public moveSource(id: string, direction: -1 | 1): void {
		this.queueService.moveSource(id, direction);
	}

	/** 자막 없음/페이월 등으로 수동 입력된 본문을 반영합니다. */
	public updateManualText(
		id: string,
		manualText: string,
		origin: 'manual' | 'description' | 'clipboard' = 'manual',
	): void {
		this.queueService.updateManualText(id, manualText, origin);
	}

	/** YouTube 영상 설명란(description)을 본문 대안으로 즉시 적용합니다. */
	public applyDescriptionFallback(id: string): boolean {
		return this.queueService.applyDescriptionFallback(id);
	}

	/** 실패하거나 차단된 단일 소스의 메타데이터·추출 프리페치를 강제 재시도합니다. */
	public async retryPrefetchSource(id: string): Promise<void> {
		await this.queueService.retryPrefetchSource(id);
	}

	/** YouTube 자막 언어 선택 변경 */
	public selectCaptionLang(id: string, langCode: string): void {
		this.queueService.selectCaptionLang(id, langCode);
	}

	/** Free 티어 제한 잠금 배지 재계산 및 다운그레이드 시 Pro 전용 옵션 클램핑 */
	public refreshFreeLockFlags(): void {
		this.queueService.refreshFreeLockFlags();
		if (canUseProFeature('source-capture')) return;

		const state = getCaptureState();
		const isBusy =
			state.phase === 'extracting' ||
			state.phase === 'linking' ||
			state.phase === 'generating' ||
			state.phase === 'saving';
		if (isBusy) return;

		const patch: Partial<CaptureRuntimeState> = {};
		if (state.batchMode === 'batch') {
			patch.batchMode = 'synthesize';
		}
		if (getCaptureTemplateDefinition(state.templateId).isPro) {
			patch.templateId = 'summary';
		}
		if (state.customTemplatePath !== '') {
			patch.customTemplatePath = '';
		}
		if (Object.keys(patch).length > 0) {
			patchCaptureState(patch);
		}
	}

	/** 대기열 소스를 추출하고(또는 세션 캐시 재사용) 템플릿 기반 노트 초안을 생성합니다. */
	public async generateDraft(options?: {
		refinementInstruction?: string;
		firstSourceOnly?: boolean;
		freeLimitOnly?: boolean;
		readyOnly?: boolean;
	}): Promise<void> {
		await this.synthesisService.generateDraft(options);
	}

	/** 이미 추출된 페이로드를 재사용해 템플릿 변경·재정리만 빠르게 재실행합니다. */
	public async regenerateWithInstruction(refinementInstruction?: string): Promise<void> {
		await this.synthesisService.regenerateWithInstruction(refinementInstruction);
	}

	/** 검수 화면에서 편집한 본문 반영 */
	public updateDraftBody(bodyMarkdown: string): void {
		this.patchActiveDraft((draft) => ({
			...draft,
			bodyMarkdown,
			fullMarkdown: assembleCaptureMarkdown(draft.frontmatter, bodyMarkdown),
		}));
	}

	/** 검수 화면에서 편집한 노트 제목(파일명·프론트매터) 반영 */
	public updateDraftTitle(title: string): void {
		this.patchActiveDraft((draft) => {
			const nextFrontmatter = { ...draft.frontmatter, title };
			return {
				...draft,
				title,
				frontmatter: nextFrontmatter,
				fullMarkdown: assembleCaptureMarkdown(nextFrontmatter, draft.bodyMarkdown),
			};
		});
	}

	/** 검수 화면에서 편집한 YAML 프론트매터를 반영하고 제목·전체 마크다운을 동기화 */
	public updateDraftFrontmatter(frontmatter: Record<string, unknown>): void {
		this.patchActiveDraft((draft) => {
			const nextFrontmatter = { ...frontmatter };
			const nextTitle =
				typeof nextFrontmatter.title === 'string' && nextFrontmatter.title.trim()
					? nextFrontmatter.title.trim()
					: draft.title;
			return {
				...draft,
				title: nextTitle,
				frontmatter: nextFrontmatter,
				fullMarkdown: assembleCaptureMarkdown(nextFrontmatter, draft.bodyMarkdown),
			};
		});
	}

	/** 재정리(Refine) 직전에 보관해 둔 이전 초안으로 1단계 복원 */
	public restorePreviousDraft(): void {
		const restored = this.patchActiveDraft((draft) => {
			const snap = draft.previousDraftSnapshot;
			if (!snap) return null;
			return {
				...draft,
				title: snap.title,
				frontmatter: { ...snap.frontmatter },
				bodyMarkdown: snap.bodyMarkdown,
				fullMarkdown: snap.fullMarkdown,
				previousDraftSnapshot: undefined,
			};
		});
		if (restored) {
			new Notice(t('sourceCapture.notices.restoredPreviousDraft'));
		}
	}

	/** 현재 초안을 볼트에 저장(새 노트 생성 또는 데일리노트 추가) */
	public async saveCurrentDraft(outputModeOverride?: CaptureOutputMode): Promise<void> {
		await this.persistenceService.saveCurrentDraft(outputModeOverride);
	}

	/** 배치 생성 모드에서 모든 초안을 볼트에 일괄 저장 (Pro 전용) */
	public async saveAllBatchDrafts(): Promise<void> {
		await this.persistenceService.saveAllBatchDrafts();
	}

	/** A안: 새 노트 저장 완료 후 사용자가 클릭했을 때만 선택한 MOC 노트들에 승인 기반 역링크를 반영 */
	public async applySelectedMocBacklinks(
		scope?: 'last-saved' | 'all-batch',
	): Promise<void> {
		await this.persistenceService.applySelectedMocBacklinks(scope);
	}

	/** 저장된 캡처 노트(배치 저장 시 또는 all-batch 범위 시 전체 노트)를 채팅 컨텍스트에 첨부하고 채팅 패널을 엽니다. */
	public async askSavedNoteInChat(
		scope?: 'last-saved' | 'all-batch',
	): Promise<void> {
		await this.persistenceService.askSavedNoteInChat(scope);
	}

	/** 직전 저장을 단일 파일 기준으로 되돌립니다 (새 노트 휴지통 이동 또는 데일리노트 삽입 제거). */
	public async undoLastSave(): Promise<void> {
		await this.persistenceService.undoLastSave();
	}

	/** 진행 중인 추출·생성 요청 즉시 취소 */
	public cancelActiveRun(): void {
		this.synthesisService.cancelActiveRun();
	}

	/** 컨트롤러 파괴 및 모든 비동기 작업 정리 */
	public destroy(): void {
		this.destroyed = true;
		this.synthesisService.cancelActiveRun();
		this.queueService.abortAll();
		this.persistenceService.abortAll();
		this.lastPayloads = [];
	}

	/** 현재 활성 초안과 배치 초안 배열의 해당 슬롯을 함께 갱신 */
	private patchActiveDraft(
		updater: (draft: CaptureDraftResult) => CaptureDraftResult | null,
	): boolean {
		const state = getCaptureState();
		const draft = state.draft;
		if (!draft) return false;
		const updated = updater(draft);
		if (!updated) return false;
		patchCaptureState({
			draft: updated,
			batchDrafts: state.batchDrafts.map((d, idx) =>
				idx === state.activeBatchIndex ? updated : d,
			),
		});
		return true;
	}
}
