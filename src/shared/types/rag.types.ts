import type { LocalInferenceDevice } from './settings.types';

// ─── Document ────────────────────────────────────

export interface MarkdownFilterOptions {
	/** 펜스 코드 블록 (```...```, ~~~...~~~) 제거 여부 */
	excludeCodeBlocks?: boolean;
	/** 이미지 링크/임베드 (![...](...), ![[image.png]], <img>, [id]: data:image/...) 제거 여부 */
	excludeImages?: boolean;
	/** 옵시디언 주석 (%%...%%) 및 HTML 주석 (<!--...-->) 제거 여부 */
	excludeComments?: boolean;
	/** 사용자 정의 제외 정규식/문자열 패턴 목록 */
	excludeContentPatterns?: string[];
}

export interface RawDocument {
	path: string;
	content: string;
	mtime: number;
}

export interface DocumentMetadata {
	/** 노트 제목 (프론트매터 title 또는 파일명 기반) */
	title?: string;
	/** 정규화된 태그 목록 (# 제외) */
	tags?: string[];
	/** 노트 별칭 목록 */
	aliases?: string[];
}

export interface ParentChunk {
	id: string;
	path: string;
	text: string;
	chunkIndex: number;
	/** 마크다운 헤딩 계층 경로 (예: ['아키텍처', '검색 파이프라인']) */
	headingPath?: string[];
	/** 검색/임베딩 보강용 구조 컨텍스트 접두사 (원문 text와 분리 저장) */
	contextPrefix?: string;
}

export interface ChildChunk {
	id: string;
	parentId: string;
	path: string;
	text: string;
	chunkIndex: number;
	/** 마크다운 헤딩 계층 경로 */
	headingPath?: string[];
	/** 검색/임베딩 보강용 구조 컨텍스트 접두사 */
	contextPrefix?: string;
	embedding?: number[] | Float32Array;
}

// ─── Persistence ─────────────────────────────────

/** 스키마 버전. 청크 구조 변경 시 증가 → 기존 인덱스 자동 무효화 */
export const SCHEMA_VERSION = 7;

export interface ChunkConfig {
	parentChunkSize: number;
	parentChunkOverlap: number;
	childChunkSize: number;
	childChunkOverlap: number;
}

export interface PersistedIndex {
	version: number;
	modelName: string;
	chunks: ParentChunk[];
	childChunks?: ChildChunk[];
	fileMtimes: Record<string, number>;
	fileHashes?: Record<string, number>;
	/** 인덱싱 당시 청킹 파라미터 (설정 불일치 감지용, 하위 호환 optional) */
	chunkConfig?: ChunkConfig;
}

// ─── Search ──────────────────────────────────────

export interface SearchResult {
	chunk: ParentChunk;
	score: number;
	/** 랭킹용 벡터 점수 (child chunk 보너스 포함, 1.0 초과 가능). */
	vectorScore?: number;
	/** 표시/중복감지용 순수 코사인 유사도 (0~1). */
	rawVectorScore?: number;
	bm25Score?: number;
	bestChildText?: string;
	/** 위키링크 1-hop 확장을 통해 발굴된 결과 여부 */
	expandedViaLink?: boolean;
	/** 1-hop 확장의 출발지가 된 Seed 노트 경로 */
	linkedFromPath?: string;
}

// ─── Indexing State ──────────────────────────────

export type IndexingStatus =
	| 'idle'
	| 'loading-model'
	| 'indexing'
	| 'ready'
	| 'error';

export interface IndexingState {
	status: IndexingStatus;
	totalFiles: number;
	processedFiles: number;
	startTime?: number;
	errorMessage?: string;
	progressPct?: number;
	lastUpdateTime?: number;
	currentRateEMA?: number;
	/** 마지막 인덱싱에서 개별 실패한 파일 수 (부분 실패 표시용) */
	failedFilesCount?: number;
	/** 마지막 인덱싱에서 실패한 파일 경로 샘플 (최대 20개) */
	failedFilePaths?: string[];
	/** 재인덱싱/업데이트가 필요한 사유 (배너 표시용) */
	needsReindexReason?: 'paths-changed' | 'chunk-config-changed' | null;
}

// ─── Worker Message Protocol ─────────────────────

/** 메인 스레드 → 워커 */
export type WorkerRequest =
	| {
			type: 'init';
			cacheDir: string;
			modelName: string;
			pluginDir?: string;
			device?: LocalInferenceDevice;
	  }
	| {
			type: 'embed';
			requestId: string;
			texts: string[];
	  }
	| {
			type: 'whisper-init';
			cacheDir: string;
			modelName: string;
			pluginDir?: string;
			device?: LocalInferenceDevice;
	  }
	| {
			type: 'whisper-transcribe';
			requestId: string;
			audioData: Float32Array;
			language?: string;
	  }
	| { type: 'terminate' };

/** 워커 → 메인 스레드 */
export type WorkerResponse =
	| {
			type: 'ready';
			actualDevice?: LocalInferenceDevice;
			fallbackReason?: string;
	  }
	| {
			type: 'progress';
			progress: number;
			status: string;
	  }
	| {
			type: 'result';
			requestId: string;
			embeddings: number[][];
	  }
	| {
			type: 'whisper-ready';
			actualDevice?: LocalInferenceDevice;
			fallbackReason?: string;
	  }
	| {
			type: 'whisper-result';
			requestId: string;
			text: string;
			chunks: Array<{ timestamp: [number | null, number | null]; text: string }>;
	  }
	| {
			type: 'error';
			requestId: string;
			message: string;
			webgpuFallbackRequired?: boolean;
	  }
	| {
			type: 'terminated';
	  };

// ─── Indexing Checkpoint ─────────────────────────

export interface IndexingCheckpoint {
	processedPaths: string[];
	totalFiles: number;
	startedAt: number;
	lastSavedAt: number;
}

// ─── Worker Abstraction ──────────────────────────

export interface IWorker {
	addEventListener(type: string, listener: (evt: MessageEvent) => void): void;
	terminate(): void;
	postMessage(message: unknown, transfer?: Transferable[]): void;
}

// ─── Indexer Type Aliases ────────────────────────

export type EmbedFn = (texts: string[], signal?: AbortSignal) => Promise<number[][]>;

export type ParseBinaryFn = (buffer: ArrayBuffer, ext: string) => Promise<string>;

// ─── Indexer In-Memory State ─────────────────────

export interface IndexState {
	chunks: ParentChunk[];
	indexedPaths: Set<string>;
	fileMtimes: Record<string, number>;
	fileHashes: Record<string, number>;
}

