/**
 * captureDirtyState.ts
 *
 * Source-to-Note 실행 중(busy) 여부 및 저장 후 재편집(dirty) 여부를 판정하는 공용 순수 헬퍼.
 * 컨트롤러·서비스·UI 컴포넌트가 동일한 기준으로 초기화 보호와 미저장 배지를 판단하도록 통일합니다.
 */

import type { CaptureRuntimeState } from '../../core/store/captureStore';
import type { TranslationKeys } from '../../shared/locales/locale.types';
import type {
	CaptureDraftResult,
	CaptureRunPhase,
	CaptureSavedRecord,
	CaptureSourceItem,
} from '../../shared/types/capture.types';
import { sanitizeFilePath } from '../../shared/utils/fileUtils';

/**
 * 캡처 파이프라인이 외부 진입이나 대기열 변경을 차단해야 하는 진행 중 단계인지 확인합니다.
 */
export function isCaptureBusyPhase(phase: CaptureRunPhase): boolean {
	return (
		phase === 'extracting' ||
		phase === 'linking' ||
		phase === 'generating' ||
		phase === 'saving'
	);
}

/**
 * 초안의 템플릿 폴더 오버라이드와 사용자 선택 폴더를 반영해 실제 저장 대상 폴더를 계산합니다.
 */
export function resolveEffectiveCaptureFolder(
	draft: CaptureDraftResult | null | undefined,
	targetFolder: string,
	defaultFolder: string,
): string {
	return draft?.templateFolderOverride && targetFolder === defaultFolder
		? draft.templateFolderOverride
		: targetFolder;
}

/**
 * 새로 생성된 노트 저장 기록의 부모 폴더가 현재 선택된 저장 폴더와 달라졌는지 확인합니다.
 */
export function isSavedFileFolderChanged(
	record: CaptureSavedRecord | null | undefined,
	effectiveTargetFolder: string,
): boolean {
	if (!record || !record.createdNewFile) return false;
	const existingFolder = record.filePath.includes('/')
		? record.filePath.slice(0, record.filePath.lastIndexOf('/'))
		: '';
	const nextFolder = sanitizeFilePath(effectiveTargetFolder || '', false);
	return existingFolder !== nextFolder;
}

/**
 * 단일 초안이 직전 저장 스냅샷 대비 수정(dirty)되었는지 확인합니다.
 * 초안 자체의 `savedRecord`를 우선 사용하고, 없을 때만 `fallbackRecord`를 참조합니다.
 * 데일리노트 저장은 프론트매터를 제외하고 제목·본문만 삽입하므로 본문 스냅샷 기준으로 비교합니다.
 */
export function isDraftDirtyAfterSave(
	draft: CaptureDraftResult | null | undefined,
	fallbackRecord?: CaptureSavedRecord | null,
): boolean {
	const rec = draft?.savedRecord ?? fallbackRecord;
	if (!draft || !rec) return false;
	if (rec.savedTitle !== undefined && draft.title !== rec.savedTitle) {
		return true;
	}
	if (!rec.createdNewFile && rec.outputMode === 'daily-note') {
		if (rec.savedBodyMarkdown !== undefined) {
			return draft.bodyMarkdown !== rec.savedBodyMarkdown;
		}
		return rec.savedFullMarkdown !== undefined && draft.fullMarkdown !== rec.savedFullMarkdown;
	}
	return rec.savedFullMarkdown !== undefined && draft.fullMarkdown !== rec.savedFullMarkdown;
}

/**
 * 다건 배치 저장 결과를 저장 대상(단일 데일리노트 / 동일 폴더 / 복수 경로)에 맞춰 안내 문구로 포맷합니다.
 */
export function formatBatchSavedSummary(
	records: readonly CaptureSavedRecord[],
	translate: (key: TranslationKeys, params?: Record<string, string | number>) => string,
): string {
	if (records.length === 0) {
		return translate('sourceCapture.notices.batchSaved', { count: 0 });
	}
	const first = records[0];
	const allSameDailyNote = records.every(
		(r) => !r.createdNewFile && r.outputMode === 'daily-note' && r.filePath === first.filePath,
	);
	if (allSameDailyNote) {
		return translate('sourceCapture.notices.batchAppendedDailyNote', {
			count: records.length,
			path: first.filePath,
		});
	}

	const folders = new Set(
		records.map((r) => {
			const slashIdx = r.filePath.lastIndexOf('/');
			return slashIdx >= 0 ? r.filePath.slice(0, slashIdx) : '';
		}),
	);
	if (folders.size === 1) {
		const onlyFolder = Array.from(folders)[0];
		const folderLabel = onlyFolder
			? `${onlyFolder}/`
			: translate('sourceCapture.notices.vaultRootLabel');
		return translate('sourceCapture.notices.batchSavedInFolder', {
			count: records.length,
			folder: folderLabel,
		});
	}

	return translate('sourceCapture.notices.batchSavedMultiPath', {
		path: first.filePath,
		extra: records.length - 1,
	});
}

/**
 * 현재 세션의 단일 또는 배치 초안 중 저장 이후 수정된(dirty) 항목이 하나라도 있는지 확인합니다.
 */
export function hasAnyDirtyBatchDraft(state: CaptureRuntimeState): boolean {
	if (state.batchDrafts.length > 1) {
		return state.batchDrafts.some((d) => isDraftDirtyAfterSave(d));
	}
	return isDraftDirtyAfterSave(state.draft, state.lastSaved);
}

/**
 * 현재 활성(미잠금) 소스 대기열의 구성·순서·추출 옵션(페이지 범위·자막 언어·수동 입력)을 대표하는 시그니처를 계산합니다.
 */
export function computeCaptureSourcesSignature(sources: readonly CaptureSourceItem[]): string {
	return sources
		.filter((s) => !s.lockedByFreeTier)
		.map((s) =>
			[
				s.id,
				s.input,
				s.startPage ?? '',
				s.endPage ?? '',
				s.metadata.selectedCaptionLang ?? '',
				s.manualText ?? '',
			].join('\u001f'),
		)
		.join('\u001e');
}

/**
 * 검수 영역에 저장되지 않았거나 저장 후 재편집된 초안이 남아 있는지 확인합니다.
 */
export function hasUnsavedCaptureDraft(state: CaptureRuntimeState): boolean {
	if (state.batchDrafts.length > 1) {
		return state.batchDrafts.some((d) => !d.savedRecord || isDraftDirtyAfterSave(d));
	}
	if (!state.draft) return false;
	const savedRecord = state.draft.savedRecord ?? state.lastSaved;
	if (!savedRecord) return true;
	return isDraftDirtyAfterSave(state.draft, state.lastSaved);
}

/**
 * 초기화 확인이 필요한 미저장 작업(미저장 초안, 저장 후 재편집, 생성 전 수동 입력 본문)이 있는지 확인합니다.
 */
export function hasAnyUnsavedCaptureWork(state: CaptureRuntimeState): boolean {
	const hasUnsavedDraft =
		state.batchDrafts.length > 1
			? state.batchDrafts.some((d) => !d.savedRecord)
			: state.draft !== null && !state.lastSaved;
	const hasEditsAfterSave = hasAnyDirtyBatchDraft(state);
	const hasManualFallbackText =
		state.draft === null &&
		state.sources.some(
			(s) => Boolean(s.metadata.fallbackReason) && Boolean(s.manualText?.trim()),
		);
	return hasUnsavedDraft || hasEditsAfterSave || hasManualFallbackText;
}
