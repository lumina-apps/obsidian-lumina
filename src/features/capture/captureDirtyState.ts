/**
 * captureDirtyState.ts
 *
 * Source-to-Note 실행 중(busy) 여부 및 저장 후 재편집(dirty) 여부를 판정하는 공용 순수 헬퍼.
 * 컨트롤러·서비스·UI 컴포넌트가 동일한 기준으로 초기화 보호와 미저장 배지를 판단하도록 통일합니다.
 */

import type { CaptureRuntimeState } from '../../core/store/captureStore';
import type {
	CaptureDraftResult,
	CaptureRunPhase,
	CaptureSavedRecord,
} from '../../shared/types/capture.types';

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
 * 단일 초안이 직전 저장 스냅샷 대비 수정(dirty)되었는지 확인합니다.
 * 초안 자체의 `savedRecord`를 우선 사용하고, 없을 때만 `fallbackRecord`를 참조합니다.
 */
export function isDraftDirtyAfterSave(
	draft: CaptureDraftResult | null | undefined,
	fallbackRecord?: CaptureSavedRecord | null,
): boolean {
	const rec = draft?.savedRecord ?? fallbackRecord;
	if (!draft || !rec) return false;
	return (
		(rec.savedTitle !== undefined && draft.title !== rec.savedTitle) ||
		(rec.savedFullMarkdown !== undefined && draft.fullMarkdown !== rec.savedFullMarkdown)
	);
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
