/**
 * captureStore.ts
 *
 * Source-to-Note(멀티소스 노트화) 기능의 전역 런타임 상태 스토어.
 * 소스 대기열, 추출·생성 파이프라인 단계, 스트리밍 초안, Undo 기록을 관리합니다.
 */

import { get, writable } from 'svelte/store';
import type {
	CaptureBatchMode,
	CaptureDraftResult,
	CaptureOutputMode,
	CaptureRunPhase,
	CaptureSavedRecord,
	CaptureSourceItem,
	CaptureTemplateId,
	MocBacklinkTarget,
} from '../../shared/types/capture.types';

/** Source-to-Note 런타임 상태 구조 */
export interface CaptureRuntimeState {
	/** 대기열에 추가된 소스 항목 목록 */
	sources: CaptureSourceItem[];
	/** 선택된 출력 템플릿 ID */
	templateId: CaptureTemplateId;
	/** 저장 대상 폴더 경로 (빈 문자열이면 볼트 루트) */
	targetFolder: string;
	/** 저장 방식 */
	outputMode: CaptureOutputMode;
	/** 자동 [[위키링크]] 적용 여부 */
	autoWikiLink: boolean;
	/** 다중 소스 처리 모드 (통합 합성 vs 개별 생성) */
	batchMode: CaptureBatchMode;
	/** 볼트 커스텀 템플릿 파일 경로 (templateId === 'custom'일 때 사용) */
	customTemplatePath: string;
	/** 현재 실행 단계 */
	phase: CaptureRunPhase;
	/** 사용자 표시용 진행 상태 메시지 */
	progressMessage: string;
	/** LLM 스트리밍 중 누적 마크다운 */
	streamingMarkdown: string;
	/** 생성 완료된 검수용 초안 결과 */
	draft: CaptureDraftResult | null;
	/** 현재 초안이 생성된 시점의 소스 대기열 시그니처 (소스 변경 여부 판별용) */
	draftSourcesSignature: string | null;
	/** 개별 배치 모드 생성 시 초안 목록 */
	batchDrafts: CaptureDraftResult[];
	/** 현재 검수 중인 배치 초안 인덱스 */
	activeBatchIndex: number;
	/** 저장 후 역링크를 추가할 MOC 노트 목록 */
	mocTargets: MocBacklinkTarget[];
	/** MOC 역링크 반영 승인 진행 중 여부 */
	isApplyingMoc: boolean;
	/** MOC 역링크 반영 결과 메시지 */
	mocApplyStatus: string | null;
	/** 직전 저장 기록 (Undo 지원용) */
	lastSaved: CaptureSavedRecord | null;
	/** 오류 발생 시 메시지 */
	errorMessage: string | null;
	/** YouTube 재생목록 불러오기 진행 중 여부 */
	isLoadingPlaylist: boolean;
}

function createInitialCaptureState(): CaptureRuntimeState {
	return {
		sources: [],
		templateId: 'summary',
		targetFolder: '',
		outputMode: 'save-only',
		autoWikiLink: true,
		batchMode: 'synthesize',
		customTemplatePath: '',
		phase: 'idle',
		progressMessage: '',
		streamingMarkdown: '',
		draft: null,
		draftSourcesSignature: null,
		batchDrafts: [],
		activeBatchIndex: 0,
		mocTargets: [],
		isApplyingMoc: false,
		mocApplyStatus: null,
		lastSaved: null,
		errorMessage: null,
		isLoadingPlaylist: false,
	};
}

/** Source-to-Note 전역 런타임 스토어 */
export const captureStore = writable<CaptureRuntimeState>(createInitialCaptureState());

/** 현재 캡처 상태 스냅샷 반환 */
export function getCaptureState(): CaptureRuntimeState {
	return get(captureStore);
}

/** 캡처 상태 부분 갱신 */
export function patchCaptureState(patch: Partial<CaptureRuntimeState>): void {
	captureStore.update((state) => ({
		...state,
		...patch,
	}));
}

/** 캡처 런타임 상태 전체 초기화 */
export function resetCaptureStore(): void {
	captureStore.set(createInitialCaptureState());
}
