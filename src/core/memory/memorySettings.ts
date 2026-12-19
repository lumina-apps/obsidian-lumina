/**
 * 크로스세션 장기메모리 설정 정규화, 파일 경로 해석 및 RAG 제외 경로 계산 헬퍼.
 */

import { normalizePath } from 'obsidian';
import type {
	LongTermMemoryPreferences,
	MemoryScope,
	MemoryWriteMode,
} from '../../shared/types/memory.types';
import { DEFAULT_PROJECT_ID } from '../../shared/types/project.types';
import { sanitizeFilename } from '../../shared/utils/fileUtils';

/** 기본 장기메모리 루트 폴더 경로 (보이는 폴더) */
export const DEFAULT_MEMORY_ROOT_PATH = 'Lumina/Memory';

/** 기본 프롬프트 주입 최대 토큰 예산 */
export const DEFAULT_MEMORY_MAX_TOKENS = 1500;
export const MIN_MEMORY_MAX_TOKENS = 200;
export const MAX_MEMORY_MAX_TOKENS = 8000;

/** 기본 장기메모리 설정 (Opt-In: 비활성 상태) */
export const DEFAULT_LONG_TERM_MEMORY_PREFERENCES: LongTermMemoryPreferences = {
	enabled: false,
	rootPath: DEFAULT_MEMORY_ROOT_PATH,
	writeMode: 'auto',
	maxTotalTokens: DEFAULT_MEMORY_MAX_TOKENS,
};

/** 파일시스템 금지 문자 및 제어문자 패턴 */
const UNSAFE_PATH_CHARS_REGEX = /[:*?"<>|\r\n\t\p{Cc}]/u;

/**
 * 경로에 점(.)으로 시작하는 숨김 폴더/파일 세그먼트가 포함되어 있는지 확인합니다.
 */
export function isHiddenVaultPath(vaultPath: string): boolean {
	const segments = vaultPath.split('/').filter(Boolean);
	return segments.some((seg) => seg.startsWith('.'));
}

/**
 * 사용자 입력 메모리 루트 경로를 볼트 상대 경로로 안전하게 정규화합니다.
 * - 빈 문자열, 볼트 루트('.', '/'), 상위 경로 이동('..'), 금지 문자는 빈 문자열('')을 반환해 차단합니다.
 * - '.lumina/memory' 등 점(.)으로 시작하는 숨김 폴더 세그먼트는 허용합니다.
 */
export function normalizeMemoryRootPath(raw: string): string {
	if (typeof raw !== 'string') return '';
	const trimmed = raw.trim().replace(/\\/g, '/');
	if (!trimmed) return '';
	if (UNSAFE_PATH_CHARS_REGEX.test(trimmed)) return '';
	if (/^[a-zA-Z]:/.test(trimmed)) return '';

	const stripped = trimmed.replace(/^\/+|\/+$/g, '');
	if (!stripped || stripped === '.') return '';

	const rawSegments = stripped.split('/');
	if (rawSegments.some((seg) => seg === '' || seg === '.' || seg === '..')) {
		return '';
	}

	const normalized = normalizePath(stripped);
	if (!normalized || normalized === '.' || normalized === '/') {
		return '';
	}
	return normalized;
}

/**
 * 최대 토큰 예산을 허용 범위(200 ~ 8000) 내 정수로 정규화합니다.
 */
export function clampMemoryMaxTokens(raw: unknown): number {
	const num = typeof raw === 'number' && Number.isFinite(raw) ? Math.round(raw) : DEFAULT_MEMORY_MAX_TOKENS;
	return Math.max(MIN_MEMORY_MAX_TOKENS, Math.min(MAX_MEMORY_MAX_TOKENS, num));
}

/**
 * 저장된 장기메모리 설정을 기본값과 병합·정규화해 반환합니다.
 */
export function resolveMemoryPreferences(
	raw?: Partial<LongTermMemoryPreferences> | null,
): LongTermMemoryPreferences {
	const enabled = Boolean(raw?.enabled);
	const rootPath = normalizeMemoryRootPath(raw?.rootPath ?? '') || DEFAULT_MEMORY_ROOT_PATH;
	const writeMode: MemoryWriteMode = raw?.writeMode === 'approval' ? 'approval' : 'auto';
	const maxTotalTokens = clampMemoryMaxTokens(raw?.maxTotalTokens);

	return {
		enabled,
		rootPath,
		writeMode,
		maxTotalTokens,
	};
}

/**
 * RAG 인덱서에서 제외해야 할 유효 메모리 폴더 목록을 반환합니다.
 * - 장기메모리가 비활성화되어 있으면 빈 배열([])을 반환해 기존 RAG 동작에 영향을 주지 않습니다.
 */
export function getEffectiveMemoryExcludedPaths(
	raw?: Partial<LongTermMemoryPreferences> | null,
): string[] {
	if (!raw?.enabled) return [];
	const resolved = resolveMemoryPreferences(raw);
	return resolved.rootPath && resolved.rootPath !== '.' && resolved.rootPath !== '/'
		? [resolved.rootPath]
		: [];
}

/**
 * 스코프(전역/프로젝트)에 해당하는 볼트 내 마크다운 메모리 파일 경로를 반환합니다.
 * 프로젝트 ID는 sanitizeFilename 및 경로 탈출 검사를 거쳐 안전한 파일명으로 변환됩니다.
 */
export function resolveMemoryFilePath(
	rootPath: string,
	scope: MemoryScope,
	projectId?: string,
): string {
	const normalizedRoot = normalizeMemoryRootPath(rootPath) || DEFAULT_MEMORY_ROOT_PATH;
	if (scope === 'global') {
		return normalizePath(`${normalizedRoot}/global.md`);
	}

	const rawId = typeof projectId === 'string' && projectId.trim() ? projectId.trim() : DEFAULT_PROJECT_ID;
	const sanitized = sanitizeFilename(rawId)
		.replace(/^\.+/, '')
		.replace(/\.\./g, '_');
	const safeId = sanitized || DEFAULT_PROJECT_ID;
	const resolved = normalizePath(`${normalizedRoot}/projects/${safeId}.md`);

	if (!resolved.startsWith(`${normalizedRoot}/projects/`)) {
		return normalizePath(`${normalizedRoot}/projects/${DEFAULT_PROJECT_ID}.md`);
	}
	return resolved;
}

/** 장기메모리 토글 헬퍼가 요구하는 최소 플러그인 인터페이스 */
export interface MemoryTogglePluginLike {
	settings: {
		memory?: LongTermMemoryPreferences;
	};
	memoryManager?: {
		destroy: () => void;
	} | null;
	saveSettings: () => Promise<void>;
	ensureMemoryManager?: () => Promise<unknown>;
	syncMemoryExcludedPathsToRag?: () => void;
}

/**
 * 장기메모리 활성 상태를 설정하고 설정 저장·매니저 수명주기·RAG 제외 경로를 일괄 동기화합니다.
 */
export async function setLongTermMemoryEnabled(
	plugin: MemoryTogglePluginLike,
	enabled: boolean,
	saveFn?: () => Promise<void>,
): Promise<boolean> {
	const resolved = resolveMemoryPreferences(plugin.settings.memory);
	resolved.enabled = enabled;
	plugin.settings.memory = resolved;
	if (saveFn) {
		await saveFn();
	} else {
		await plugin.saveSettings();
	}
	if (enabled) {
		await plugin.ensureMemoryManager?.();
	} else {
		plugin.memoryManager?.destroy();
		plugin.memoryManager = null;
	}
	plugin.syncMemoryExcludedPathsToRag?.();
	return enabled;
}

/**
 * 장기메모리 활성 상태를 토글하고 변경된 상태를 반환합니다.
 */
export async function toggleLongTermMemoryEnabled(
	plugin: MemoryTogglePluginLike,
	saveFn?: () => Promise<void>,
): Promise<boolean> {
	const nextEnabled = !resolveMemoryPreferences(plugin.settings.memory).enabled;
	return setLongTermMemoryEnabled(plugin, nextEnabled, saveFn);
}
