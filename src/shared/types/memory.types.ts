/**
 * 크로스세션 장기메모리(Long-Term Memory) 관련 공용 타입 정의.
 */

/** 메모리 적용 범위: 전역 또는 프로젝트별 */
export type MemoryScope = 'global' | 'project';

/** 메모리 쓰기 모드: 무승인 자동 저장 또는 실행 전 사용자 승인 */
export type MemoryWriteMode = 'auto' | 'approval';

/** 장기메모리 사용자 설정 (Opt-in) */
export interface LongTermMemoryPreferences {
	/** 장기메모리 기능 활성화 여부 (기본값: false) */
	enabled: boolean;
	/** 볼트 내 메모리 저장 루트 폴더 경로 (기본값: 'Lumina/Memory', 숨김 폴더 허용) */
	rootPath: string;
	/** 메모리 저장/수정/삭제 시 동작 방식 */
	writeMode: MemoryWriteMode;
	/** 시스템 프롬프트에 주입할 최대 총 토큰 예산 */
	maxTotalTokens: number;
}

/** 마크다운 메모리 파일의 단일 기억 항목 */
export interface MemoryEntry {
	/** 항목 고유 식별자 (예: m1, m2) */
	id: string;
	/** 기억 내용 한 줄 요약 */
	content: string;
	/** 소속 스코프 */
	scope: MemoryScope;
}

/** 단일 스코프(전역 또는 프로젝트)의 메모리 스냅샷 */
export interface MemoryScopeSnapshot {
	scope: MemoryScope;
	/** 볼트 루트 기준 마크다운 파일 경로 */
	filePath: string;
	projectId?: string;
	projectName?: string;
	/** 토큰 예산이 적용된 항목 목록 */
	entries: MemoryEntry[];
	/** 예상 토큰 수 */
	estimatedTokens: number;
}

/** 현재 컨텍스트에 주입될 전역 + 프로젝트 통합 스냅샷 */
export interface MemorySnapshot {
	globalScope: MemoryScopeSnapshot;
	projectScope: MemoryScopeSnapshot;
	/** 전역 + 프로젝트 합산 항목 수 */
	totalCount: number;
	/** 전역 + 프로젝트 합산 예상 토큰 수 */
	totalEstimatedTokens: number;
	/** 토큰 예산 초과로 일부 오래된 항목이 잘렸는지 여부 */
	truncated: boolean;
	/** 토큰 예산 초과로 생략된 전체 항목 수 (잘린 항목이 있을 때만 포함) */
	omittedCount?: number;
}

/** 채팅 메시지에 기록되는 메모리 변경 이벤트 */
export interface ChatMemoryEvent {
	/** 이벤트 고유 ID (Undo 식별용) */
	id: string;
	action: 'save' | 'update' | 'delete';
	scope: MemoryScope;
	/** 대상 메모리 항목 ID */
	entryId: string;
	/** 저장/수정된 내용 또는 삭제된 원문 내용 */
	content: string;
	/** update 시 변경 이전 내용 (Undo 복구용) */
	previousContent?: string;
	/** 대상 마크다운 파일 경로 */
	filePath: string;
	/** 프로젝트 스코프인 경우 해당 프로젝트 ID */
	projectId?: string;
	/** 프로젝트 이름 (Undo 복구 시 헤더 유지용) */
	projectName?: string;
	/** 사용자가 Undo로 되돌렸는지 여부 */
	undone?: boolean;
}
