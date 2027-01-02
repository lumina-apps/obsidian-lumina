/**
 * voiceStore.ts
 *
 * AI Voice-to-Note 기능의 전역 런타임 상태 스토어.
 * 녹음/변환/검토 UI 상태 관리 및 플러그인 언로드·권한 해제 시 상태 초기화를 지원합니다.
 */

import { get, writable } from 'svelte/store';
import type {
	PendingVoiceItem,
	TranscriptSegment,
	VoiceOutputTarget,
	VoiceRecordMode,
	VoiceReviewResult,
	VoiceSessionMode,
	VoiceSessionStatus,
	VoiceStudioDraft,
	VoiceStudioSaveMode,
	VoiceStudioSavedRecord,
	VoiceTemplateId,
} from '../../shared/types/voice.types';

/** Voice-to-Note 런타임 상태 구조 */
export interface VoiceRuntimeState {
	/** 현재 세션 상태 */
	status: VoiceSessionStatus;
	/** 현재 세션 모드 (빠른 삽입 / 스튜디오 초안) */
	sessionMode: VoiceSessionMode;
	/** 녹음 경과 시간 (초) */
	elapsedSec: number;
	/** 실시간 오디오 입력 레벨 (0.0 ~ 1.0) */
	audioLevel: number;
	/** 현재 선택된 출력 템플릿 */
	templateId: VoiceTemplateId;
	/** 현재 녹음 및 반영 모드 */
	recordMode: VoiceRecordMode;
	/** 녹음 중 누적된 준실시간 전사 세그먼트 목록 */
	liveSegments: TranscriptSegment[];
	/** 녹음 중 실시간 자막(STT) 청크 처리 실패 시 표시할 오류 메시지 */
	liveSttError: string | null;
	/** 현재 처리 단계 (1~3) */
	progressStep: number;
	/** 처리 단계 상세 메시지 */
	progressDetail: string;
	/** 오류 발생 시 사용자 표시 메시지 */
	errorMessage: string | null;
	/** 생성 직후 검토 결과 (후처리 액션 바용) */
	reviewResult: VoiceReviewResult | null;
	/** 스튜디오 초안 모드 미저장 결과 */
	draft: VoiceStudioDraft | null;
	/** 스튜디오 초안 저장 직후 완료 배너용 최근 저장 결과 */
	lastSavedNote: VoiceStudioSavedRecord | null;
	/** Voice Studio 전용 탭의 실제 화면 표시 여부 */
	isStudioVisible: boolean;
	/** 검토 대상 마크다운 노트가 현재 화면에 표시 중인지 여부 */
	isReviewTargetVisible: boolean;
	/** 직전에 활성화되었던 마크다운 노트 경로 */
	lastActiveMarkdownPath: string | null;
	/** 실시간 자막 활성화 여부 (스튜디오 ↔ 플로팅 필 공유) */
	captionsEnabled: boolean;
	/** 스튜디오 녹음 중 사용자가 입력한 키워드 메모 */
	studioMemo: string;
	/** 스튜디오 저장 대상 방식 */
	studioSaveMode: VoiceStudioSaveMode;
	/** 스튜디오 새 노트 사용자 지정 제목 */
	studioNoteTitle: string;
	/** 스튜디오 기존 노트 추가 대상 경로 */
	studioTargetNotePath: string | null;
	/** 빠른 삽입 진행 시 실제 대상 마크다운 노트 경로 */
	quickInsertTargetPath: string | null;
	/** 빠른 삽입 출력 대상 ('auto' | 'daily-note') */
	quickInsertOutputTarget: VoiceOutputTarget;
	/** 비정상 종료로 복구 가능한 녹음 백업 존재 여부 */
	hasRecoverableSession: boolean;
	/** 현재 녹음 세션이 모바일 지연 캡처(볼트 저장 전용)인지 여부 */
	isDeferredCapture: boolean;
	/** 데스크톱에서 감지된 동기화 대기 음성 항목 목록 */
	pendingItems: PendingVoiceItem[];
	/** 사용자가 대기 항목 배너를 닫았는지 여부 */
	pendingBannerDismissed: boolean;
	/** 무료 5분 녹음 제한을 초과해 원본 안전 연장 녹음 중인지 여부 */
	freeLimitExceeded: boolean;
	/** 화면 잠금·통화·트랙 종료 등 외부 요인으로 녹음이 중단되었는지 여부 */
	recordingInterrupted: boolean;
	/** 무료 5분 녹음 제한 도달로 앞부분만 변환되었는지 여부 */
	stoppedByFreeLimit: boolean;
	/** 검토 바의 무료 위키링크 힌트 배너 닫힘 여부 */
	wikiLinkHintDismissed: boolean;
}

function createInitialVoiceState(): VoiceRuntimeState {
	return {
		status: 'idle',
		sessionMode: 'quick-insert',
		elapsedSec: 0,
		audioLevel: 0,
		templateId: 'clean',
		recordMode: 'post-process',
		liveSegments: [],
		liveSttError: null,
		progressStep: 0,
		progressDetail: '',
		errorMessage: null,
		reviewResult: null,
		draft: null,
		lastSavedNote: null,
		isStudioVisible: false,
		isReviewTargetVisible: true,
		lastActiveMarkdownPath: null,
		captionsEnabled: false,
		studioMemo: '',
		studioSaveMode: 'new-note',
		studioNoteTitle: '',
		studioTargetNotePath: null,
		quickInsertTargetPath: null,
		quickInsertOutputTarget: 'auto',
		hasRecoverableSession: false,
		isDeferredCapture: false,
		pendingItems: [],
		pendingBannerDismissed: false,
		freeLimitExceeded: false,
		recordingInterrupted: false,
		stoppedByFreeLimit: false,
		wikiLinkHintDismissed: false,
	};
}

/** Voice-to-Note 런타임 상태 스토어 */
export const voiceStore = writable<VoiceRuntimeState>(createInitialVoiceState());

/** 현재 Voice-to-Note 런타임 상태 스냅샷 반환 */
export function getVoiceState(): VoiceRuntimeState {
	return get(voiceStore);
}

/** Voice-to-Note 런타임 상태 부분 업데이트 */
export function patchVoiceState(patch: Partial<VoiceRuntimeState>): void {
	voiceStore.update((state) => ({
		...state,
		...patch,
	}));
}

/** 실시간 전사 세그먼트 추가 */
export function appendLiveSegment(segment: TranscriptSegment): void {
	if (!segment.text.trim()) return;
	voiceStore.update((state) => ({
		...state,
		liveSegments: [...state.liveSegments, segment],
		liveSttError: null,
	}));
}

/** Voice-to-Note 런타임 상태 완전 초기화 */
export function resetVoiceStore(): void {
	voiceStore.set(createInitialVoiceState());
}
