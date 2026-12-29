import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { App } from 'obsidian';
import type LuminaPlugin from '../../../main';
import { getHealthState, resetHealthStore, setHealthReport } from '../../../core/store/healthStore';
import type { BrokenLinkCandidate, HealthScanReport } from '../../../shared/types/health.types';
import {
	HEALTH_REPORT_CACHE_VERSION,
	computeHealthSettingsSignature,
	getHealthReportCachePath,
	hydrateHealthReportFromDisk,
	loadHealthReportCache,
	saveHealthReportCache,
} from '../healthReportPersistence';

function createSampleReport(overrides: Partial<HealthScanReport> = {}): HealthScanReport {
	return {
		scannedAt: 1_700_000_123_456,
		totalMarkdown: 42,
		score: 82,
		totalIssues: 3,
		ragAvailable: true,
		duplicates: [
			{
				id: 'Notes/a.md::Notes/b.md',
				pathA: 'Notes/a.md',
				pathB: 'Notes/b.md',
				basenameA: 'a',
				basenameB: 'b',
				similarity: 0.93,
				sizeA: 420,
				sizeB: 380,
				mtimeA: 1000,
				mtimeB: 2000,
			},
		],
		orphans: [],
		brokenLinks: [
			{
				targetLink: 'Missing Note',
				sourcePaths: ['Notes/a.md'],
				count: 2,
				candidates: [
					{
						path: 'Notes/Existing.md',
						basename: 'Existing',
						score: 0.72,
						reason: 'fuzzy-name',
					},
				],
			},
		],
		tagFragments: [],
		missingFrontmatter: [],
		staleTasks: [],
		breakdown: {
			duplicates: { count: 1, penalty: 6, maxPenalty: 20 },
			orphans: { count: 0, penalty: 0, maxPenalty: 20 },
			brokenLinks: { count: 1, penalty: 12, maxPenalty: 20 },
			tagHygiene: { count: 0, penalty: 0, maxPenalty: 20 },
			staleTasks: { count: 0, penalty: 0, maxPenalty: 20 },
		},
		...overrides,
	};
}

function createMemoryApp(configDir = '.obsidian') {
	const files = new Map<string, string>();
	const dirs = new Set<string>();
	const adapter = {
		exists: vi.fn(async (p: string) => files.has(p) || dirs.has(p)),
		read: vi.fn(async (p: string) => {
			const content = files.get(p);
			if (content === undefined) throw new Error(`ENOENT: ${p}`);
			return content;
		}),
		write: vi.fn(async (p: string, data: string) => {
			files.set(p, data);
		}),
		mkdir: vi.fn(async (p: string) => {
			dirs.add(p);
		}),
		rename: vi.fn(async (from: string, to: string) => {
			const content = files.get(from);
			if (content === undefined) throw new Error(`ENOENT: ${from}`);
			files.delete(from);
			files.set(to, content);
		}),
		remove: vi.fn(async (p: string) => {
			files.delete(p);
		}),
	};

	const app = {
		vault: {
			configDir,
			adapter,
		},
	} as unknown as App;

	return { app, files, dirs, adapter };
}

describe('healthReportPersistence', () => {
	beforeEach(() => {
		resetHealthStore();
	});

	it('스캔 리포트와 깨진 링크 RAG 후보를 원자적으로 저장하고 그대로 복원한다', async () => {
		const { app, files } = createMemoryApp('.obsidian');
		const report = createSampleReport();
		const ragCandidates: Record<string, BrokenLinkCandidate[]> = {
			'Missing Note': [
				{
					path: 'Notes/SemanticMatch.md',
					basename: 'SemanticMatch',
					score: 0.89,
					reason: 'rag',
				},
			],
		};

		await saveHealthReportCache(app, report, ragCandidates, 'proj-1');

		const expectedPath = getHealthReportCachePath(app, 'proj-1');
		expect(expectedPath).toBe('.obsidian/plugins/lumina/storage/health_report_proj-1.json');
		expect(files.has(expectedPath)).toBe(true);
		expect(files.has(`${expectedPath}.tmp`)).toBe(false);

		const loaded = await loadHealthReportCache(app, 'proj-1');
		expect(loaded).not.toBeNull();
		expect(loaded?.version).toBe(HEALTH_REPORT_CACHE_VERSION);
		expect(loaded?.report.duplicates).toHaveLength(1);
		expect(loaded?.report.brokenLinks).toHaveLength(1);
		expect(loaded?.brokenLinkRagCandidates?.['Missing Note']?.[0]?.path).toBe(
			'Notes/SemanticMatch.md',
		);
	});

	it('버전이 다르거나 손상된 캐시 파일은 안전하게 null을 반환한다', async () => {
		const { app, files } = createMemoryApp();
		const cachePath = getHealthReportCachePath(app, '');

		files.set(cachePath, JSON.stringify({ version: 999, report: createSampleReport() }));
		expect(await loadHealthReportCache(app, '')).toBeNull();

		files.set(cachePath, '{invalid-json');
		expect(await loadHealthReportCache(app, '')).toBeNull();

		// NaN 유사도가 JSON 직렬화 시 null로 기록된 구 캐시는 자동 무효화해 재스캔 유도
		const poisoned = createSampleReport();
		poisoned.duplicates[0].similarity = Number.NaN;
		files.set(
			cachePath,
			JSON.stringify({ version: HEALTH_REPORT_CACHE_VERSION, report: poisoned }),
		);
		expect(await loadHealthReportCache(app, '')).toBeNull();
	});

	it('hydrateHealthReportFromDisk는 스토어가 비어 있을 때만 디스크 캐시를 복원한다', async () => {
		const { app } = createMemoryApp();
		const cachedReport = createSampleReport({ score: 77 });
		await saveHealthReportCache(app, cachedReport, {}, '');

		const plugin = {
			app,
			settings: { projects: { activeProjectId: '' } },
		} as unknown as LuminaPlugin;

		const hydrated = await hydrateHealthReportFromDisk(plugin);
		expect(hydrated).toBe(true);
		expect(getHealthState().report?.score).toBe(77);
		expect(getHealthState().report?.duplicates).toHaveLength(1);
		expect(getHealthState().report?.brokenLinks).toHaveLength(1);

		// 이미 최신 리포트가 메모리에 있으면 디스크 캐시로 덮어쓰지 않음
		setHealthReport(createSampleReport({ score: 95 }));
		const second = await hydrateHealthReportFromDisk(plugin);
		expect(second).toBe(true);
		expect(getHealthState().report?.score).toBe(95);
	});

	it('활성 프로젝트가 전환되면 이전 프로젝트 캐시를 비우고 새 프로젝트 디스크 캐시로 교체한다', async () => {
		const { app } = createMemoryApp();
		await saveHealthReportCache(app, createSampleReport({ score: 71 }), {}, 'proj-a');
		await saveHealthReportCache(app, createSampleReport({ score: 92 }), {}, 'proj-b');

		const plugin = {
			app,
			settings: { projects: { activeProjectId: 'proj-a' } },
		} as unknown as LuminaPlugin;

		expect(await hydrateHealthReportFromDisk(plugin)).toBe(true);
		expect(getHealthState().report?.score).toBe(71);
		expect(getHealthState().reportProjectId).toBe('proj-a');

		// 프로젝트 B로 전환 시 B 캐시로 교체
		plugin.settings.projects.activeProjectId = 'proj-b';
		expect(await hydrateHealthReportFromDisk(plugin)).toBe(true);
		expect(getHealthState().report?.score).toBe(92);
		expect(getHealthState().reportProjectId).toBe('proj-b');

		// 캐시가 없는 프로젝트 C로 전환 시 이전 프로젝트 B 리포트를 비우고 false 반환
		plugin.settings.projects.activeProjectId = 'proj-c';
		expect(await hydrateHealthReportFromDisk(plugin)).toBe(false);
		expect(getHealthState().report).toBeNull();
		expect(getHealthState().reportProjectId).toBeNull();
	});

	it('제외 경로·무시 폴더 등 필터 설정이 바뀌면 이전 설정 서명의 캐시를 무효화한다', async () => {
		const { app } = createMemoryApp();
		const plugin = {
			app,
			settings: {
				projects: {
					activeProjectId: 'proj-1',
					list: [{ id: 'proj-1', ragExcludedPaths: ['Archive'] }],
				},
				orphanNotes: {
					ignoredFolders: ['Drafts'],
					ignoredTags: [],
				},
			},
		} as unknown as LuminaPlugin;

		const sigBefore = computeHealthSettingsSignature(plugin);
		await saveHealthReportCache(app, createSampleReport({ score: 61 }), {}, 'proj-1', sigBefore);

		// 동일 설정이면 정상 복원
		expect(await hydrateHealthReportFromDisk(plugin)).toBe(true);
		expect(getHealthState().report?.score).toBe(61);
		expect(getHealthState().reportSettingsSignature).toBe(sigBefore);

		// 제외 경로가 변경되면 메모리 캐시를 비우고 디스크 캐시도 무효화해 재스캔을 유도
		plugin.settings.projects.list[0].ragExcludedPaths = ['Archive', 'Imported'];
		expect(await hydrateHealthReportFromDisk(plugin)).toBe(false);
		expect(getHealthState().report).toBeNull();
		expect(getHealthState().reportSettingsSignature).toBeNull();
	});
});
