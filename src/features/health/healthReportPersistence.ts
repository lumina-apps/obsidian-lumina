/**
 * healthReportPersistence.ts
 *
 * 볼트 건강검진(Vault Health) 스캔 리포트 및 깨진 링크 RAG 후보 캐시의 디스크 영속화 담당.
 * - `${configDir}/plugins/lumina/storage/health_report[_<projectId>].json`에 원자적 저장
 * - 옵시디언 재시작 시 이전 스캔 결과(중복 노트·깨진 링크 포함)를 즉시 복원해 재스캔 부담 방지
 */

import { App, normalizePath } from 'obsidian';
import type LuminaPlugin from '../../main';
import {
	getHealthState,
	hydrateHealthReport,
	setHealthReport,
} from '../../core/store/healthStore';
import { debugLogger } from '../../shared/debugLogger';
import {
	resolveVaultHealthPreferences,
	type BrokenLinkCandidate,
	type DuplicateNotePair,
	type HealthScanReport,
} from '../../shared/types/health.types';
import { normalizeError } from '../../shared/utils/errorUtils';
import { resolveOrphanPreferences } from '../../shared/utils/orphanUtils';

/** 플러그인 스토리지 경로 (RAG indexPersistence와 동일 위치) */
const STORAGE_SUBPATH = 'plugins/lumina/storage';

/** 캐시 포맷 스키마 버전 */
export const HEALTH_REPORT_CACHE_VERSION = 1;

/** 디스크에 직렬화되는 볼트 건강검진 스캔 캐시 구조 */
export interface PersistedHealthReport {
	version: number;
	report: HealthScanReport;
	brokenLinkRagCandidates?: Record<string, BrokenLinkCandidate[]>;
	/** 캐시 생성 시점의 진단 필터·제외 경로 설정 서명 (변경 시 자동 무효화용) */
	settingsSignature?: string;
}

function normalizeUniqueSorted(values: readonly string[] | undefined): string[] {
	if (!Array.isArray(values) || values.length === 0) return [];
	const seen = new Set<string>();
	const out: string[] = [];
	for (const raw of values) {
		if (typeof raw !== 'string') continue;
		const trimmed = raw.trim();
		if (!trimmed || seen.has(trimmed)) continue;
		seen.add(trimmed);
		out.push(trimmed);
	}
	return out.sort((a, b) => a.localeCompare(b));
}

/**
 * 볼트 건강검진 스캔 결과에 영향을 주는 필터·제외 경로 설정의 결정적 서명을 생성합니다.
 * 제외 경로·무시 폴더/태그·건강검진 기준 변경 시 오래된 캐시를 자동 무효화하는 데 사용합니다.
 */
export function computeHealthSettingsSignature(
	plugin: Pick<LuminaPlugin, 'settings'>,
): string {
	const activeProjectId = plugin.settings?.projects?.activeProjectId;
	const activeProj = plugin.settings?.projects?.list?.find((p) => p.id === activeProjectId);
	const excludedPaths = normalizeUniqueSorted(activeProj?.ragExcludedPaths);
	const orphanPrefs = resolveOrphanPreferences(plugin.settings?.orphanNotes);
	const healthPrefs = resolveVaultHealthPreferences(plugin.settings?.vaultHealth);
	const activeWatchFolders = normalizeUniqueSorted(
		(plugin.settings?.batchWatch?.rules ?? [])
			.filter((r) => r?.enabled && typeof r.sourceFolder === 'string')
			.map((r) => r.sourceFolder),
	);

	return JSON.stringify({
		excludedPaths,
		orphanMode: orphanPrefs.mode,
		gracePeriodDays: orphanPrefs.gracePeriodDays,
		includeCanvasRefs: orphanPrefs.includeCanvasRefs,
		archiveFolder: orphanPrefs.archiveFolder,
		ignoredPaths: normalizeUniqueSorted(orphanPrefs.ignoredPaths),
		ignoredFolders: normalizeUniqueSorted(orphanPrefs.ignoredFolders),
		ignoredTags: normalizeUniqueSorted(orphanPrefs.ignoredTags),
		staleTaskDays: healthPrefs.staleTaskDays,
		inboxFolders: normalizeUniqueSorted(healthPrefs.inboxFolders),
		requiredFrontmatterKeys: normalizeUniqueSorted(healthPrefs.requiredFrontmatterKeys),
		activeWatchFolders,
	});
}

/** 활성 프로젝트 ID를 캐시 파일명 구분자로 안전하게 변환합니다. */
export function resolveHealthCacheProjectId(
	plugin: Pick<LuminaPlugin, 'settings'>,
): string {
	const raw = plugin.settings?.projects?.activeProjectId ?? '';
	return raw.trim().replace(/[^a-zA-Z0-9_-]/g, '_');
}

/** 건강검진 캐시 JSON의 볼트 내 상대 경로를 반환합니다. */
export function getHealthReportCachePath(app: App, projectId = ''): string {
	const safeId = projectId.trim().replace(/[^a-zA-Z0-9_-]/g, '_');
	const filename = safeId ? `health_report_${safeId}.json` : 'health_report.json';
	const configDir = app.vault.configDir;
	return normalizePath(`${configDir}/${STORAGE_SUBPATH}/${filename}`);
}

function isValidDuplicatePair(value: unknown): value is DuplicateNotePair {
	if (!value || typeof value !== 'object') return false;
	const pair = value as Partial<DuplicateNotePair>;
	return (
		typeof pair.id === 'string' &&
		typeof pair.pathA === 'string' &&
		typeof pair.pathB === 'string' &&
		typeof pair.basenameA === 'string' &&
		typeof pair.basenameB === 'string' &&
		typeof pair.similarity === 'number' &&
		Number.isFinite(pair.similarity)
	);
}

function isValidHealthScanReport(value: unknown): value is HealthScanReport {
	if (!value || typeof value !== 'object') return false;
	const r = value as Partial<HealthScanReport>;
	return (
		typeof r.scannedAt === 'number' &&
		Number.isFinite(r.scannedAt) &&
		typeof r.totalMarkdown === 'number' &&
		typeof r.score === 'number' &&
		typeof r.totalIssues === 'number' &&
		typeof r.ragAvailable === 'boolean' &&
		Array.isArray(r.duplicates) &&
		r.duplicates.every(isValidDuplicatePair) &&
		Array.isArray(r.orphans) &&
		Array.isArray(r.brokenLinks) &&
		Array.isArray(r.tagFragments) &&
		Array.isArray(r.missingFrontmatter) &&
		Array.isArray(r.staleTasks) &&
		Boolean(r.breakdown && typeof r.breakdown === 'object')
	);
}

function sanitizeBrokenLinkRagCandidates(
	value: unknown,
): Record<string, BrokenLinkCandidate[]> {
	if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
	const result: Record<string, BrokenLinkCandidate[]> = {};
	for (const [key, list] of Object.entries(value as Record<string, unknown>)) {
		if (!Array.isArray(list)) continue;
		const validItems = list.filter(
			(item): item is BrokenLinkCandidate =>
				Boolean(item) &&
				typeof item === 'object' &&
				typeof (item as BrokenLinkCandidate).path === 'string' &&
				typeof (item as BrokenLinkCandidate).basename === 'string' &&
				typeof (item as BrokenLinkCandidate).score === 'number',
		);
		if (validItems.length > 0) {
			result[key] = validItems;
		}
	}
	return result;
}

/**
 * 디스크에서 마지막 볼트 건강검진 스캔 캐시를 로드합니다.
 * 파일이 없거나 스키마가 일치하지 않거나 손상된 경우 null을 반환합니다.
 */
export async function loadHealthReportCache(
	app: App,
	projectId = '',
): Promise<PersistedHealthReport | null> {
	const adapter = app.vault?.adapter;
	if (!adapter || typeof adapter.exists !== 'function' || typeof adapter.read !== 'function') {
		return null;
	}

	const cachePath = getHealthReportCachePath(app, projectId);
	try {
		if (!(await adapter.exists(cachePath))) {
			return null;
		}
		const raw = await adapter.read(cachePath);
		const parsed = JSON.parse(raw) as Partial<PersistedHealthReport>;
		if (parsed.version !== HEALTH_REPORT_CACHE_VERSION) {
			return null;
		}
		if (!isValidHealthScanReport(parsed.report)) {
			return null;
		}
		return {
			version: HEALTH_REPORT_CACHE_VERSION,
			report: parsed.report,
			brokenLinkRagCandidates: sanitizeBrokenLinkRagCandidates(
				parsed.brokenLinkRagCandidates,
			),
			settingsSignature:
				typeof parsed.settingsSignature === 'string'
					? parsed.settingsSignature
					: undefined,
		};
	} catch (err) {
		debugLogger.logWarn(
			'health',
			`Failed to load health report cache (${cachePath}): ${normalizeError(err, String(err))}`,
		);
		return null;
	}
}

/**
 * 볼트 건강검진 스캔 리포트와 깨진 링크 RAG 후보를 디스크에 원자적으로 저장합니다.
 */
export async function saveHealthReportCache(
	app: App,
	report: HealthScanReport,
	brokenLinkRagCandidates: Record<string, BrokenLinkCandidate[]> = {},
	projectId = '',
	settingsSignature?: string,
): Promise<void> {
	const adapter = app.vault?.adapter;
	if (!adapter || typeof adapter.write !== 'function') {
		return;
	}

	const configDir = app.vault.configDir;
	const storageDirPath = normalizePath(`${configDir}/${STORAGE_SUBPATH}`);
	const cachePath = getHealthReportCachePath(app, projectId);

	try {
		if (
			typeof adapter.exists === 'function' &&
			typeof adapter.mkdir === 'function' &&
			!(await adapter.exists(storageDirPath))
		) {
			await adapter.mkdir(storageDirPath);
		}

		const payload: PersistedHealthReport = {
			version: HEALTH_REPORT_CACHE_VERSION,
			report,
			brokenLinkRagCandidates,
			...(typeof settingsSignature === 'string' ? { settingsSignature } : {}),
		};
		const serialized = JSON.stringify(payload);

		if (typeof adapter.rename === 'function') {
			const tmpPath = `${cachePath}.tmp`;
			await adapter.write(tmpPath, serialized);
			if (
				typeof adapter.exists === 'function' &&
				typeof adapter.remove === 'function' &&
				(await adapter.exists(cachePath))
			) {
				try {
					await adapter.remove(cachePath);
				} catch {
					// ignore removal errors before rename
				}
			}
			await adapter.rename(tmpPath, cachePath);
		} else {
			await adapter.write(cachePath, serialized);
		}
	} catch (err) {
		debugLogger.logError(
			'health',
			normalizeError(err, `Failed to save health report cache: ${err}`),
		);
	}
}

/**
 * 스토어에 현재 프로젝트의 리포트가 비어 있거나 다른 프로젝트 리포트가 남아 있을 때
 * 디스크 캐시를 읽어 `healthStore`에 복원합니다.
 * @returns 현재 프로젝트의 캐시 복원에 성공했거나 이미 유효한 리포트가 존재하면 true, 캐시가 없으면 false
 */
export async function hydrateHealthReportFromDisk(
	plugin: Pick<LuminaPlugin, 'app' | 'settings'>,
): Promise<boolean> {
	const projectId = resolveHealthCacheProjectId(plugin);
	const expectedSignature = computeHealthSettingsSignature(plugin);
	const current = getHealthState();
	const currentProjectMatches =
		current.reportProjectId === null || current.reportProjectId === projectId;
	const currentSignatureMatches =
		current.reportSettingsSignature === null ||
		current.reportSettingsSignature === expectedSignature;

	if (current.report && currentProjectMatches && currentSignatureMatches) {
		return true;
	}
	if (current.isScanning) return false;

	// 이전 프로젝트 또는 변경된 필터 설정의 캐시 리포트가 메모리에 남아 있으면 먼저 비워 오표시를 방지
	if (current.report && (!currentProjectMatches || !currentSignatureMatches)) {
		setHealthReport(null);
	}

	const cached = await loadHealthReportCache(plugin.app, projectId);
	if (!cached) return false;

	// 저장 당시 필터 설정 서명이 현재 설정과 다르면 오래된 캐시로 간주해 무효화
	if (
		typeof cached.settingsSignature === 'string' &&
		cached.settingsSignature !== expectedSignature
	) {
		return false;
	}

	// 비동기 읽기 도중 활성 프로젝트나 필터 설정이 다시 바뀌었으면 폐기
	if (
		resolveHealthCacheProjectId(plugin) !== projectId ||
		computeHealthSettingsSignature(plugin) !== expectedSignature
	) {
		return false;
	}

	// 비동기 읽기 도중 새 스캔이 시작되었거나 현재 프로젝트·설정의 리포트가 채워졌으면 덮어쓰지 않음
	const afterLoad = getHealthState();
	if (afterLoad.isScanning) return true;
	if (
		afterLoad.report &&
		(afterLoad.reportProjectId === null || afterLoad.reportProjectId === projectId) &&
		(afterLoad.reportSettingsSignature === null ||
			afterLoad.reportSettingsSignature === expectedSignature)
	) {
		return true;
	}

	hydrateHealthReport(
		cached.report,
		cached.brokenLinkRagCandidates,
		projectId,
		cached.settingsSignature ?? null,
	);
	return true;
}
