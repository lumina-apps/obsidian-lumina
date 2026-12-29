/**
 * voice.types.ts
 *
 * AI Voice-to-Note(스마트 음성 노트) 기능의 순수 타입 정의 모음.
 */

import type { LocalInferenceDevicePreference } from './settings.types';

/** 녹음 및 텍스트 반영 방식 */
export type VoiceRecordMode = 'post-process' | 'live-insert';

/** 원본 오디오 파일 보관 방식 */
export type VoiceAudioStorageMode = 'vault' | 'discard';

/** 노트 정리 출력 템플릿 프리셋 */
export type VoiceTemplateId = 'clean' | 'meeting' | 'verbatim' | 'daily-journal' | 'custom';

/** 음성 정리 결과 기본 출력 대상 */
export type VoiceOutputTarget = 'auto' | 'daily-note';

/** STT 엔진 선택 모드 */
export type VoiceSttEngineMode = 'auto' | 'provider' | 'local-whisper';

/** 모바일 녹음 캡처 방식 (자동 / 항상 저장 후 데스크톱에서 변환) */
export type VoiceMobileCaptureMode = 'auto' | 'defer-to-desktop';

/** 데스크톱 동기화 후 변환 대기 중인 음성 항목 상태 */
export type PendingVoiceStatus = 'ready' | 'waiting-audio';

/** 마크다운 노트에 기록된 데스크톱 변환 대기 음성 항목 */
export interface PendingVoiceItem {
	/** 마커 고유 식별자 */
	id: string;
	/** 대기 마커가 포함된 마크다운 노트 경로 */
	notePath: string;
	/** 볼트에 저장된 오디오 파일 경로 */
	audioPath: string;
	/** 변환 시 적용할 출력 템플릿 ID */
	templateId: VoiceTemplateId;
	/** 오디오 파일 동기화 완료 여부 */
	status: PendingVoiceStatus;
}

/** 사용자 설정에 선택적으로 저장되는 Voice-to-Note 선호 설정 */
export interface VoiceNotePreferences {
	/** 녹음 및 텍스트 반영 방식 (종료 후 AI 정리 / 실시간 커서 입력) */
	recordMode?: VoiceRecordMode;
	/** 원본 오디오 파일 보관 방식 (볼트 저장 / 변환 후 삭제) */
	audioStorageMode?: VoiceAudioStorageMode;
	/** 오디오 파일 볼트 저장 폴더 경로 */
	audioFolder?: string;
	/** 스튜디오에서 생성되는 음성 노트 기본 저장 폴더 경로 (비우면 볼트 루트) */
	noteFolder?: string;
	/** 기본 출력 템플릿 ID */
	defaultTemplate?: VoiceTemplateId;
	/** 볼트 내 커스텀 마크다운(`.md`) 음성 템플릿 경로 (Pro 전용) */
	customTemplatePath?: string;
	/** STT 엔진 동작 모드 */
	sttMode?: VoiceSttEngineMode;
	/** 수동 지정 STT 프로바이더 ID (sttMode === 'provider'일 때 사용) */
	sttProviderId?: string;
	/** 수동 지정 STT 모델 ID */
	sttModelId?: string;
	/** 노트 후처리용 LLM 프로바이더 ID (비어 있으면 자동 선택) */
	llmProviderId?: string;
	/** 노트 후처리용 LLM 모델 ID */
	llmModelId?: string;
	/** 로컬 온디바이스 Whisper 모델 ID */
	localWhisperModel?: string;
	/** 로컬 온디바이스 Whisper 실행 백엔드 설정 ('auto' | 'wasm' | 'webgpu') */
	localWhisperDevice?: LocalInferenceDevicePreference;
	/** 노트 하단에 원본 타임라인 스크립트 접기 콜아웃 포함 여부 */
	includeRawTranscript?: boolean;
	/** 볼트 내 노트 제목/별칭 기반 자동 위키링크([[...]]) 적용 여부 */
	autoWikiLink?: boolean;
	/** 고유명사/전문용어 인식 힌트 목록 */
	customVocabulary?: string[];
	/** 음성 인식 언어 힌트 — 클라우드 STT용 (예: 'auto', 'ko', 'en', 'ja') */
	language?: string;
	/** 로컬 온디바이스 Whisper 전용 음성 언어 코드 (예: 'ko', 'en', 'nl'; 비우면 현재 UI 언어 사용) */
	localWhisperLanguage?: string;
	/** 좌측 리본에 Voice-to-Note 마이크 아이콘 표시 여부 */
	showRibbonIcon?: boolean;
	/** 모바일 환경 녹음 캡처 방식 */
	mobileCaptureMode?: VoiceMobileCaptureMode;
	/** 음성 노트 기본 출력 대상 (자동: 현재 노트/새 노트, daily-note: 오늘 데일리노트) */
	outputTarget?: VoiceOutputTarget;
	/** 데일리노트 출력 시 삽입할 대상 헤딩 (비우면 파일 끝 추가) */
	dailyNoteHeading?: string;
}

/** 타임스탬프가 포함된 단일 전사 세그먼트 */
export interface TranscriptSegment {
	/** 시작 시각 (초) */
	startSec: number;
	/** 종료 시각 (초) */
	endSec: number;
	/** 전사된 텍스트 */
	text: string;
}

/** STT 엔진 전사 결과 */
export interface SttTranscriptionResult {
	/** 전체 전사 원문 */
	text: string;
	/** 타임스탬프 포함 세그먼트 목록 */
	segments: TranscriptSegment[];
	/** 사용된 STT 엔진 표시명 */
	engineLabel: string;
	/** 전체 오디오 길이 (초) */
	durationSec?: number;
}

/** 음성 노트 세션 진행 상태 */
export type VoiceSessionStatus =
	| 'idle'
	| 'recording'
	| 'paused'
	| 'transcribing'
	| 'processing'
	| 'review'
	| 'error';

/** 에디터 문서 위치 좌표 */
export interface VoiceEditorPosition {
	/** 0 기반 줄 번호 */
	line: number;
	/** 줄 내 문자 오프셋 */
	ch: number;
}

/** 음성 노트 세션 모드 (빠른 즉시 삽입 / 스튜디오 초안 검토) */
export type VoiceSessionMode = 'quick-insert' | 'studio-draft';

/** 스튜디오 저장 대상 방식 */
export type VoiceStudioSaveMode = 'new-note' | 'daily-note' | 'existing-note';

/** 헤더 칩 및 미설정 경고 배너용 STT 엔진 요약 정보 */
export interface ResolvedVoiceSttInfo {
	/** 사용 엔진 구분 */
	mode: 'provider' | 'local-whisper';
	/** 프로바이더 표시 라벨 (예: 'Groq', 'OpenAI', 'Local Whisper') */
	providerLabel: string;
	/** 모델 또는 엔진 표시 라벨 */
	modelLabel: string;
	/** 온디바이스 로컬 Whisper 여부 */
	isLocal: boolean;
}

/** 헤더 칩 및 미설정 경고 배너용 후처리 LLM 요약 정보 */
export interface ResolvedVoiceLlmInfo {
	/** 프로바이더 표시명 */
	providerName: string;
	/** 모델 ID */
	modelId: string;
}

/** 스튜디오 초안 모드에서 저장 전 검토 중인 미저장 결과 */
export interface VoiceStudioDraft {
	/** 원본 전사 텍스트 */
	rawTranscript: string;
	/** 타임스탬프 포함 세그먼트 목록 */
	segments: TranscriptSegment[];
	/** 프론트매터를 제외한 정리 본문 */
	formattedBody: string;
	/** 새 노트 저장 시 결합할 YAML 프론트매터 (없으면 null) */
	frontmatter: Record<string, unknown> | null;
	/** 템플릿 내 `{{audio}}` 포함 시 상단 자동 오디오 임베드 억제 여부 */
	suppressAudioEmbed?: boolean;
	/** 템플릿 내 `{{transcript}}`/`{{timeline}}` 포함 시 하단 자동 원본 콜아웃 억제 여부 */
	suppressRawTranscript?: boolean;
	/** 적용된 출력 템플릿 ID */
	templateId: VoiceTemplateId;
	/** 녹음 중 사용자가 입력한 키워드 메모 */
	userMemoSnapshot: string;
	/** 아직 볼트에 기록하지 않은 녹음/업로드 오디오 Blob */
	pendingAudioBlob: Blob | null;
	/** 대기 중인 오디오 저장 파일명 */
	pendingAudioFilename: string | null;
	/** 이미 볼트에 존재하는 오디오 파일 경로 (볼트 선택 / 무료 5분 초과 선저장) */
	existingAudioVaultPath: string | null;
	/** 무료 티어 검토 화면에서 안내할 잠재 위키링크 연결 가능 노트 수 */
	potentialWikiLinkCount: number;
}

/** 스튜디오 초안 저장 직후 배너로 표시할 최근 저장 결과 */
export interface VoiceStudioSavedRecord {
	/** 저장된 마크다운 노트 경로 */
	filePath: string;
	/** 저장 당시 선택된 저장 방식 */
	saveMode: VoiceStudioSaveMode;
	/** 저장 완료 시각 (epoch ms) */
	savedAt: number;
}

/** 생성 직후 후처리(재정리/적용/되돌리기)에 필요한 검토 결과 */
export interface VoiceReviewResult {
	/** 반영된 대상 마크다운 파일 경로 */
	targetFilePath: string | null;
	/** 원본 전사 텍스트 */
	rawTranscript: string;
	/** 타임스탬프 포함 세그먼트 목록 */
	segments: TranscriptSegment[];
	/** 최종 조립된 마크다운 결과 */
	formattedMarkdown: string;
	/** 볼트에 저장된 오디오 파일 경로 (미저장 시 null) */
	audioVaultPath: string | null;
	/** 적용된 출력 템플릿 ID */
	templateId: VoiceTemplateId;
	/** 녹음 중 사용자가 노트에 직접 작성한 메모 변경분 */
	userMemoSnapshot: string;
	/** 현재 에디터에 삽입된 문서 범위 (되돌리기/교체용) */
	insertedRange?: {
		from: VoiceEditorPosition;
		to: VoiceEditorPosition;
	};
	/** 새 노트 생성으로 반영된 경우 true */
	createdNewFile?: boolean;
	/** 무료 티어 후처리 바에서 안내할 잠재적 자동 위키링크 연결 가능 노트 수 */
	potentialWikiLinkCount?: number;
}
