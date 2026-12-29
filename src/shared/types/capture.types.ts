/**
 * capture.types.ts
 *
 * 멀티소스 노트화(Source-to-Note) 기능의 순수 타입 정의 모음.
 */

/** 지원하는 입력 소스 유형 */
export type CaptureSourceType = 'youtube' | 'web' | 'pdf' | 'document';

/** 노트 생성 출력 템플릿 ID */
export type CaptureTemplateId =
	| 'clipping'
	| 'summary'
	| 'lecture'
	| 'paper'
	| 'comparison'
	| 'action-items'
	| 'atomic'
	| 'custom';

/** 생성된 노트 저장 방식 */
export type CaptureOutputMode = 'new-note' | 'save-only' | 'daily-note';

/** 다중 소스 처리 모드 (통합 합성 / 개별 배치 생성) */
export type CaptureBatchMode = 'synthesize' | 'batch';

/** Pro 의미 기반 위키링크 추천 항목 */
export interface SemanticLinkSuggestion {
	/** 대상 볼트 파일 경로 */
	path: string;
	/** 링크에 사용할 노트 기본 이름 */
	basename: string;
	/** 유사도 점수 (0.0 ~ 1.0) */
	score: number;
	/** 추천 근거 스니펫 */
	snippet: string;
	/** 사용자 체크박스 선택 여부 */
	selected: boolean;
	/** 추천 산출 출처 (RAG 벡터 / 메타데이터 폴백) */
	source: 'rag' | 'metadata';
}

/** 기존 MOC/허브 노트 역링크 반영 대상 */
export interface MocBacklinkTarget {
	/** 대상 마크다운 파일 경로 */
	path: string;
	/** 파일 기본 이름 */
	basename: string;
	/** 링크를 삽입할 섹션 헤딩 (비우면 파일 끝에 추가) */
	sectionHeading: string;
}

/** 개별 소스 항목의 전처리(프리페치) 상태 */
export type CaptureSourceStatus =
	| 'pending'
	| 'prefetching'
	| 'ready'
	| 'needs-manual-input'
	| 'error';

/** 소스 실행 파이프라인 단계 */
export type CaptureRunPhase =
	| 'idle'
	| 'extracting'
	| 'linking'
	| 'generating'
	| 'review'
	| 'saving'
	| 'error';

/** YouTube 자막 트랙 언어 메타데이터 */
export interface CaptureCaptionLanguage {
	/** 언어 코드 (예: 'ko', 'en') */
	code: string;
	/** 사용자 표시용 언어 이름 */
	name: string;
	/** 자동 생성 자막 여부 */
	isAuto: boolean;
}

/** 프리페치 단계에서 수집한 소스 메타데이터 */
export interface CaptureSourceMetadata {
	/** 제목 */
	title?: string;
	/** 작성자 / 채널명 / 저자 */
	author?: string;
	/** 영상 길이 (초) */
	durationSec?: number;
	/** PDF 총 페이지 수 */
	numPages?: number;
	/** 예상 읽기 시간 (분) */
	readingTimeMin?: number;
	/** 발행일 / 게시일 */
	publishedAt?: string;
	/** 썸네일 URL */
	thumbnailUrl?: string;
	/** 사용 가능한 자막 트랙 목록 */
	captionLanguages?: CaptureCaptionLanguage[];
	/** 현재 선택된 자막 언어 코드 */
	selectedCaptionLang?: string;
	/** 추출 안내 또는 폴백 사유 코드 */
	fallbackReason?: 'no-captions' | 'blocked-or-paywall' | 'empty-spa' | 'pdf-url' | 'fetch-error';
	/** 추출 실패 시 HTTP 상태 코드 (429/403/5xx 등) */
	fallbackHttpStatus?: number;
	/** YouTube 등 영상 설명란·요약 정보 (자막 없음 시 대안 입력용) */
	description?: string;
	/** 볼트 내에 동일 출처로 이미 저장된 기존 노트 경로 */
	existingNotePath?: string;
	/** 추출 시 길이 상한으로 본문 일부가 생략되었는지 여부 */
	truncated?: boolean;
}

/** 대기열에 등록된 단일 입력 소스 항목 */
export interface CaptureSourceItem {
	/** 고유 항목 식별자 */
	id: string;
	/** 소스 유형 */
	type: CaptureSourceType;
	/** 원본 입력 문자열 (URL 또는 파일명/경로) */
	input: string;
	/** 화면 표시용 라벨 */
	label: string;
	/** 볼트 내부 파일 경로 (볼트 PDF인 경우) */
	vaultPath?: string;
	/** 외부 드롭/선택 파일 참조 (ArrayBuffer 장기 상주 방지용) */
	externalFile?: File;
	/** 현재 프리페치/준비 상태 */
	status: CaptureSourceStatus;
	/** 프리페치 메타데이터 */
	metadata: CaptureSourceMetadata;
	/** 자막 없음·차단 시 사용자가 직접 붙여넣은 본문 */
	manualText?: string;
	/** 수동 복구 텍스트 출처 (배지 문구 및 설명란 프롬프트 힌트 구분용) */
	manualTextOrigin?: 'manual' | 'description' | 'clipboard';
	/** PDF 추출 시작 페이지 (1 기반) */
	startPage?: number;
	/** PDF 추출 종료 페이지 (1 기반) */
	endPage?: number;
	/** 오류 메시지 */
	errorMessage?: string;
	/** 무료 티어 제한으로 잠긴 상태 여부 */
	lockedByFreeTier?: boolean;
}

/** 타임스탬프가 포함된 자막 세그먼트 */
export interface TranscriptSegment {
	/** 시작 시각 (초) */
	startSec: number;
	/** 종료 시각 (초) */
	endSec: number;
	/** 자막 텍스트 */
	text: string;
}

/** 추출 단계 완료 후 LLM 합성/클리핑에 전달되는 정규화 페이로드 */
export interface ExtractedSourcePayload {
	/** 소스 항목 ID */
	sourceId: string;
	/** 소스 유형 */
	type: CaptureSourceType;
	/** 소스 제목 */
	title: string;
	/** 원본 참조 URL 또는 볼트 경로 */
	sourceRef: string;
	/** 작성자 / 채널명 */
	author?: string;
	/** 발행일 */
	publishedAt?: string;
	/** 영상 길이 (초) */
	durationSec?: number;
	/** PDF 페이지 수 */
	numPages?: number;
	/** 추출된 본문 텍스트 (또는 타임스탬프 포함 전사문) */
	text: string;
	/** YouTube 자막 세그먼트 목록 */
	segments?: TranscriptSegment[];
	/** 길이 상한으로 일부가 생략되었는지 여부 */
	truncated?: boolean;
	/** 썸네일 이미지 URL */
	thumbnailUrl?: string;
	/** 추출된 본문 출처 (설명란 폴백 시 환각 방지 프롬프트 힌트 전달용) */
	contentOrigin?: 'transcript' | 'description' | 'manual';
}

/** 생성 완료 후 검수 단계에 보관되는 초안 결과 */
export interface CaptureDraftResult {
	/** 최종 노트 제목 */
	title: string;
	/** YAML 프론트매터 속성 맵 */
	frontmatter: Record<string, unknown>;
	/** 프론트매터를 제외한 본문 마크다운 */
	bodyMarkdown: string;
	/** 프론트매터가 결합된 전체 마크다운 */
	fullMarkdown: string;
	/** 결정론적 자동 위키링크 적용 개수 */
	autoLinkedCount: number;
	/** 무료 BM25/메타데이터 기반으로 발견된 연관 노트 힌트 개수 */
	ragHintCount: number;
	/** LLM 호출 여부 (clipping 모드는 false) */
	usedLlm: boolean;
	/** 추출에 사용된 소스 페이로드 목록 */
	sources: ExtractedSourcePayload[];
	/** Pro 의미 기반 위키링크 추천 목록 */
	semanticSuggestions?: SemanticLinkSuggestion[];
	/** 대용량 Map-Reduce 파이프라인 사용 여부 */
	usedMapReduce?: boolean;
	/** Map-Reduce 처리 청크 수 */
	mapReduceChunks?: number;
	/** 프롬프트 길이 제한 또는 Map-Reduce 상한으로 원문 일부가 생략되었는지 여부 */
	hasTruncatedSource?: boolean;
	/** Map-Reduce 청크 상한으로 생략된 청크 수 */
	omittedMapReduceChunks?: number;
	/** 이 초안이 볼트에 저장된 기록 (배치 개별 저장 상태 유지 및 중복 저장 방지용) */
	savedRecord?: CaptureSavedRecord;
	/** 최초 생성 시점의 본문 마크다운 (수동 편집 감지용) */
	initialBodyMarkdown?: string;
	/** 초안 생성 시점에 사용된 출력 템플릿 ID */
	templateId?: CaptureTemplateId;
	/** 커스텀 `{{links}}` 슬롯 마커가 본문에 삽입되었는지 여부 */
	customLinksMarker?: boolean;
	/** 커스텀 템플릿 프론트매터 `lumina_folder` 오버라이드 */
	templateFolderOverride?: string;
	/** 커스텀 템플릿 프론트매터 `lumina_filename` 오버라이드 */
	templateFilenamePatternOverride?: string;
	/** 재정리(Refine) 실행 직전 초안 스냅샷 (1단계 되돌리기 복원용) */
	previousDraftSnapshot?: {
		title: string;
		frontmatter: Record<string, unknown>;
		bodyMarkdown: string;
		fullMarkdown: string;
	};
}

/** 저장 직후 Undo(되돌리기)를 위한 기록 */
export interface CaptureSavedRecord {
	/** 저장된 대상 파일 경로 */
	filePath: string;
	/** 저장 모드 */
	outputMode: CaptureOutputMode;
	/** 새로 생성된 파일 여부 (true면 Undo 시 휴지통 이동) */
	createdNewFile: boolean;
	/** 데일리노트 추가 시 삽입된 원문 블록 (CRLF 보존 되돌리기용) */
	insertedBlock?: string;
	/** 일괄 저장 시 함께 생성된 전체 배치 저장 기록 */
	batchRecords?: CaptureSavedRecord[];
	/** 저장 시점의 초안 제목 스냅샷 (저장 후 재편집 감지용) */
	savedTitle?: string;
	/** 저장 시점의 본문 마크다운 스냅샷 (데일리노트 저장 후 재편집 감지용) */
	savedBodyMarkdown?: string;
	/** 저장 시점의 전체 마크다운 스냅샷 (저장 후 재편집 감지용) */
	savedFullMarkdown?: string;
}

/** 사용자 설정에 선택적으로 저장되는 Source-to-Note 선호 설정 */
export interface SourceCapturePreferences {
	/** 기본 저장 폴더 경로 */
	defaultFolder?: string;
	/** 기본 출력 템플릿 ID */
	defaultTemplate?: CaptureTemplateId;
	/** 자동 위키링크 적용 여부 */
	autoWikiLink?: boolean;
	/** 전용 LLM 프로바이더 ID (비어 있으면 자동 선택) */
	llmProviderId?: string;
	/** 전용 LLM 모델 ID */
	llmModelId?: string;
	/** 좌측 리본에 Source-to-Note 아이콘 표시 여부 (기본 false) */
	showRibbonIcon?: boolean;
	/** 볼트 내 커스텀 템플릿 마크다운 파일 경로 (Pro) */
	customTemplatePath?: string;
	/** 볼트 내 커스텀 템플릿 폴더 경로 (Pro, 폴더 내 .md 목록 드롭다운 노출) */
	customTemplateFolder?: string;
	/** 커스텀 템플릿 프론트매터 병합 모드 (`merge`: 기본 속성 병합 / `template-only`: 템플릿 속성만 사용) */
	customFrontmatterMode?: 'merge' | 'template-only';
	/** 파일명 생성 패턴 (예: {{date}} - {{title}}) (Pro) */
	filenamePattern?: string;
	/** 데일리노트 저장 시 삽입할 대상 헤딩 (비우면 파일 끝 추가) */
	dailyNoteHeading?: string;
}
