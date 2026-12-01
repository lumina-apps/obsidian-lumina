/**
 * Agent Skills (SKILL.md 표준) 관련 공용 타입 정의.
 */

/** Agent Skills 사용자 설정 */
export interface AgentSkillsPreferences {
	/** Agent Skills 기능 활성화 여부 (기본값: false) */
	enabled: boolean;
	/** 볼트 내 스킬 탐색 루트 경로 목록 (첫 번째 경로가 새 스킬 기본 생성 위치) */
	paths: string[];
	/** 사용자가 개별 비활성화한 스킬 이름(name) 목록 */
	disabledSkills: string[];
}

/** SKILL.md 파싱/검증 경고 코드 */
export type SkillValidationWarningCode =
	| 'missing_name'
	| 'missing_description'
	| 'invalid_name_format'
	| 'description_too_long'
	| 'file_too_large'
	| 'duplicate_name';

/** SKILL.md 파싱/검증 경고 정보 */
export interface SkillValidationWarning {
	code: SkillValidationWarningCode;
	message: string;
}

/** 스캔 단계에서 수집되는 경량 스킬 메타데이터 */
export interface SkillMetadata {
	/** 스킬 고유 식별자 (표준 kebab-case 권장) */
	name: string;
	/** 스킬 설명 및 자동 트리거 조건 (최대 1024자) */
	description: string;
	/** 볼트 루트 기준 SKILL.md 상대 경로 */
	skillFilePath: string;
	/** 볼트 루트 기준 스킬 폴더 상대 경로 */
	skillDirPath: string;
	/** 소속 탐색 루트 경로 */
	sourceRootPath: string;
	/** 점(.)으로 시작하는 숨김 폴더 경로 여부 (Obsidian TFile 인덱싱 제외 대상) */
	isHiddenPath: boolean;
	/** 라이선스 정보 (선택) */
	license?: string;
	/** 호환 환경 정보 (선택) */
	compatibility?: string;
	/** 권장/허용 도구 목록 (선택) */
	allowedTools?: string[];
	/** 추가 메타데이터 키-값 쌍 (선택) */
	metadata?: Record<string, string>;
	/** 파싱 및 스펙 검증 경고 목록 */
	warnings: SkillValidationWarning[];
}

/** 온디맨드 로드된 전체 스킬 문서 */
export interface SkillDocument {
	meta: SkillMetadata;
	/** frontmatter를 제외한 SKILL.md 마크다운 본문 */
	body: string;
	/** skillDirPath 기준 번들 리소스 상대 경로 목록 (정렬됨) */
	resources: string[];
}

/** 스킬 스캔 시 건너뛴 파일 정보 */
export interface SkillSkippedEntry {
	path: string;
	reason: string;
}

/** 볼트 스킬 스캔 결과 */
export interface SkillScanResult {
	skills: SkillMetadata[];
	skipped: SkillSkippedEntry[];
	scannedAt: number;
}
