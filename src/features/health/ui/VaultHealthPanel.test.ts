import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';
import type { App } from 'obsidian';
import type LuminaPlugin from '../../../main';
import { DEFAULT_SETTINGS } from '../../../core/settings/defaultSettings';
import { resetBatchStore } from '../../../core/store/batchStore';
import { resetEntitlementState, setEntitlementState } from '../../../core/store/entitlementStore';
import {
	beginHealthScan,
	finishHealthScan,
	setHealthActiveTab,
	setHealthError,
	setHealthReport,
} from '../../../core/store/healthStore';
import { initProjectStore } from '../../../core/store/projectStore';
import { DEFAULT_PROJECT_ID } from '../../../shared/types/project.types';
import type { HealthScanReport } from '../../../shared/types/health.types';
import * as healthPersistence from '../healthReportPersistence';
import * as healthScanner from '../scanners/healthScanner';
import VaultHealthPanel from './VaultHealthPanel.svelte';

/**
 * VaultHealthPanel 및 하위 탭(Overview, BrokenLinks, Duplicates, TagHygiene) 렌더링/전환 단위 테스트.
 */
describe('VaultHealthPanel.svelte', () => {
	let container: HTMLDivElement;
	let mounted: Record<string, unknown> | null = null;

	beforeEach(() => {
		resetBatchStore();
		setHealthReport(null);
		setHealthActiveTab('overview');
		setHealthError(null);
		setEntitlementState({
			tier: 'pro',
			status: 'active',
			enabledFeatures: new Set(['vault-health']),
		});
		initProjectStore(
			[
				{
					id: DEFAULT_PROJECT_ID,
					name: 'Default',
					ragIncludedPaths: [],
					ragExcludedPaths: [],
					historySubfolder: '',
					defaultProviderId: '',
					defaultModelId: '',
					systemPromptId: '',
					createdAt: 0,
				},
			],
			DEFAULT_PROJECT_ID,
		);
		container = document.createElement('div');
		document.body.appendChild(container);
	});

	afterEach(() => {
		if (mounted) {
			void unmount(mounted);
			mounted = null;
		}
		setHealthReport(null);
		setHealthActiveTab('overview');
		setHealthError(null);
		resetBatchStore();
		resetEntitlementState();
		initProjectStore([], DEFAULT_PROJECT_ID);
		container.remove();
		vi.restoreAllMocks();
	});

	function createMockPlugin(): LuminaPlugin {
		const settings = JSON.parse(JSON.stringify(DEFAULT_SETTINGS)) as LuminaPlugin['settings'];
		const app = {
			vault: {
				getMarkdownFiles: vi.fn(() => []),
				getAllLoadedFiles: vi.fn(() => []),
				getAbstractFileByPath: vi.fn(() => null),
			},
			workspace: {
				onLayoutReady: vi.fn(),
			},
		} as unknown as App;
		return { app, settings } as unknown as LuminaPlugin;
	}

	function createSampleReport(): HealthScanReport {
		return {
			scannedAt: Date.now(),
			totalMarkdown: 12,
			score: 82,
			totalIssues: 3,
			ragAvailable: true,
			duplicates: [
				{
					id: 'dup-1',
					pathA: 'Notes/Alpha.md',
					pathB: 'Notes/Beta.md',
					basenameA: 'Alpha',
					basenameB: 'Beta',
					similarity: 0.93,
					sizeA: 512,
					sizeB: 480,
					mtimeA: Date.now(),
					mtimeB: Date.now(),
				},
			],
			orphans: [],
			brokenLinks: [
				{
					targetLink: 'MissingTarget',
					sourcePaths: ['Notes/Alpha.md'],
					count: 1,
					candidates: [],
				},
			],
			tagFragments: [
				{
					canonicalKey: 'project',
					variants: [
						{ tag: '#project', count: 3, files: ['Notes/Alpha.md'] },
						{ tag: '#projects', count: 1, files: ['Notes/Beta.md'] },
					],
					recommendedTag: '#project',
					totalOccurrences: 4,
					affectedFiles: ['Notes/Alpha.md', 'Notes/Beta.md'],
				},
			],
			missingFrontmatter: [],
			staleTasks: [],
			breakdown: {
				duplicates: { count: 1, penalty: 5, maxPenalty: 25 },
				orphans: { count: 0, penalty: 0, maxPenalty: 20 },
				brokenLinks: { count: 1, penalty: 6, maxPenalty: 25 },
				tagHygiene: { count: 1, penalty: 7, maxPenalty: 15 },
				staleTasks: { count: 0, penalty: 0, maxPenalty: 15 },
			},
		};
	}

	it('초기 빈 상태와 스캔 에러 배너를 렌더링한다', () => {
		vi.spyOn(healthPersistence, 'hydrateHealthReportFromDisk').mockResolvedValue(true);
		vi.spyOn(healthPersistence, 'saveHealthReportCache').mockResolvedValue(undefined);
		vi.spyOn(healthScanner, 'runVaultHealthScan').mockResolvedValue(createSampleReport());

		const plugin = createMockPlugin();
		mounted = mount(VaultHealthPanel, { target: container, props: { plugin } });
		flushSync();

		expect(container.querySelector('.lumina-health-score-ring__num')?.textContent?.trim()).toBe('–');
		expect(container.querySelector('.lumina-health-rescan-btn')).not.toBeNull();

		setHealthError('Vault health scan failed: disk error');
		flushSync();
		expect(container.querySelector('.lumina-health-hero__error')?.textContent).toContain('disk error');
	});

	it('리포트 주입 시 Overview, BrokenLinks, Duplicates, TagHygiene 탭으로 정확히 전환·렌더링한다', () => {
		vi.spyOn(healthPersistence, 'hydrateHealthReportFromDisk').mockResolvedValue(true);
		vi.spyOn(healthPersistence, 'saveHealthReportCache').mockResolvedValue(undefined);

		setHealthReport(createSampleReport(), DEFAULT_PROJECT_ID);

		const plugin = createMockPlugin();
		mounted = mount(VaultHealthPanel, { target: container, props: { plugin } });
		flushSync();

		// 1. Overview
		expect(container.querySelector('.lumina-health-score-ring__num')?.textContent?.trim()).toBe('82');
		expect(container.querySelectorAll('.lumina-health-card')).toHaveLength(5);

		// 2. Broken Links 탭 전환
		const brokenTab = container.querySelector('.lumina-health-tab[data-tab="broken-links"]') as HTMLButtonElement;
		brokenTab.click();
		flushSync();
		expect(container.querySelector('.lumina-health-broken-target')?.textContent).toContain('[[MissingTarget]]');

		// 3. Duplicates 탭 전환
		const dupTab = container.querySelector('.lumina-health-tab[data-tab="duplicates"]') as HTMLButtonElement;
		dupTab.click();
		flushSync();
		expect(container.textContent).toContain('Alpha');
		expect(container.textContent).toContain('Beta');

		// 4. Tags 탭 전환
		const tagsTab = container.querySelector('.lumina-health-tab[data-tab="tags"]') as HTMLButtonElement;
		tagsTab.click();
		flushSync();
		expect(container.textContent).toContain('#project');
		expect(container.textContent).toContain('#projects');
	});

	it('metadataCache 초기 링크 해석이 미완료(initialized=false)이면 resolved 이벤트 이후 첫 스캔과 캐시 저장을 수행한다', async () => {
		vi.spyOn(healthPersistence, 'hydrateHealthReportFromDisk').mockResolvedValue(false);
		const saveSpy = vi.spyOn(healthPersistence, 'saveHealthReportCache').mockResolvedValue(undefined);
		const scanSpy = vi.spyOn(healthScanner, 'runVaultHealthScan').mockResolvedValue(createSampleReport());

		const resolvedHolder: { cb: (() => void) | null } = { cb: null };
		const metadataCache: Record<string, unknown> = {
			initialized: false,
			on: vi.fn((event: string, cb: () => void) => {
				if (event === 'resolved') resolvedHolder.cb = cb;
				return { event };
			}),
			offref: vi.fn(),
		};

		const settings = JSON.parse(JSON.stringify(DEFAULT_SETTINGS)) as LuminaPlugin['settings'];
		const plugin = {
			app: {
				vault: {
					getMarkdownFiles: vi.fn(() => []),
					getAllLoadedFiles: vi.fn(() => []),
					getAbstractFileByPath: vi.fn(() => null),
				},
				metadataCache,
				workspace: {
					onLayoutReady: vi.fn((cb: () => void) => cb()),
				},
			},
			settings,
		} as unknown as LuminaPlugin;

		mounted = mount(VaultHealthPanel, { target: container, props: { plugin } });
		await new Promise((r) => setTimeout(r, 10));
		flushSync();

		// metadataCache.initialized === false 상태에서는 즉시 스캔하지 않고 대기
		expect(scanSpy).not.toHaveBeenCalled();
		expect(saveSpy).not.toHaveBeenCalled();
		expect(resolvedHolder.cb).not.toBeNull();

		// 링크 해석 완료('resolved') 시 스캔 실행 및 디스크 캐시 저장
		metadataCache.initialized = true;
		resolvedHolder.cb?.();
		await new Promise((r) => setTimeout(r, 10));
		flushSync();

		expect(scanSpy).toHaveBeenCalledTimes(1);
		expect(saveSpy).toHaveBeenCalledTimes(1);
	});

	it('report가 null이고 스캔 중/오류 상태일 때 비-개요 탭에서 RAG 비활성화·이슈 없음 오표시 대신 상태 화면과 배너를 표시한다', () => {
		vi.spyOn(healthPersistence, 'hydrateHealthReportFromDisk').mockResolvedValue(true);
		vi.spyOn(healthPersistence, 'saveHealthReportCache').mockResolvedValue(undefined);

		const plugin = createMockPlugin();
		mounted = mount(VaultHealthPanel, { target: container, props: { plugin } });
		flushSync();

		const scanId = beginHealthScan({ phase: 'duplicates', percent: 80 });
		setHealthActiveTab('duplicates');
		flushSync();

		expect(container.querySelector('.lumina-health-status-banner')?.textContent).toContain('80%');
		expect(container.querySelector('.lumina-health-pane-state')).not.toBeNull();
		expect(container.querySelector('.lumina-health-empty')).toBeNull();

		setHealthActiveTab('broken-links');
		flushSync();
		expect(container.querySelector('.lumina-health-pane-state')).not.toBeNull();
		expect(container.querySelector('.lumina-health-empty')).toBeNull();

		finishHealthScan(scanId);
		setHealthError('Scan exploded');
		flushSync();
		expect(container.querySelector('.lumina-health-status-banner.is-error')?.textContent).toContain(
			'Scan exploded',
		);
		expect(container.querySelector('.lumina-health-pane-state')?.textContent).toContain(
			'Scan exploded',
		);
	});
});
