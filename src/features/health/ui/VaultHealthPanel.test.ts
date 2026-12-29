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
import { t } from '../../../shared/locales/helpers';
import { DEFAULT_PROJECT_ID } from '../../../shared/types/project.types';
import type { HealthScanReport } from '../../../shared/types/health.types';
import * as duplicateMergeFixer from '../fixers/duplicateMergeFixer';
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
		// Overview 탭에서도 대기 안내를 표시하고 수동 재스캔 버튼을 비활성화해야 함
		expect(container.querySelector('.lumina-health-hero__sub')?.textContent).toContain(
			'Waiting for Obsidian link index',
		);
		expect(
			(container.querySelector('.lumina-health-rescan-btn') as HTMLButtonElement).disabled,
		).toBe(true);

		// 링크 해석 완료('resolved') 시 스캔 실행 및 디스크 캐시 저장
		metadataCache.initialized = true;
		resolvedHolder.cb?.();
		await new Promise((r) => setTimeout(r, 10));
		flushSync();

		expect(scanSpy).toHaveBeenCalledTimes(1);
		expect(saveSpy).toHaveBeenCalledTimes(1);
		expect(
			(container.querySelector('.lumina-health-rescan-btn') as HTMLButtonElement).disabled,
		).toBe(false);
	});

	it('히스토리 롤백 후 즉시 재스캔하지 않고 metadataCache resolved 이벤트 이후 재스캔과 캐시 저장을 수행한다', async () => {
		const rollbackMod = await import('../../../core/vault/snapshotRollback');
		vi.spyOn(rollbackMod, 'rollbackHistoryEntryById').mockResolvedValue(1);
		vi.spyOn(healthPersistence, 'hydrateHealthReportFromDisk').mockResolvedValue(true);
		const saveSpy = vi.spyOn(healthPersistence, 'saveHealthReportCache').mockResolvedValue(undefined);
		const scanSpy = vi.spyOn(healthScanner, 'runVaultHealthScan').mockResolvedValue(createSampleReport());

		const { addBatchHistoryEntry } = await import('../../../core/store/batchStore');
		addBatchHistoryEntry({
			id: 'h-post-mutation',
			timestamp: Date.now(),
			recipeId: 'autolink',
			appliedCount: 1,
			rolledBack: false,
			source: 'health',
			actionLabel: 'Fix link',
			snapshots: [{ path: 'Notes/Alpha.md', originalRawContent: 'old' }],
		});

		const resolvedListeners: Array<() => void> = [];
		const metadataCache: Record<string, unknown> = {
			initialized: true,
			on: vi.fn((event: string, cb: () => void) => {
				if (event === 'resolved') resolvedListeners.push(cb);
				return { event, cb };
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
				workspace: { onLayoutReady: vi.fn() },
			},
			settings,
		} as unknown as LuminaPlugin;

		setHealthReport(createSampleReport(), DEFAULT_PROJECT_ID);
		setHealthActiveTab('history');

		mounted = mount(VaultHealthPanel, { target: container, props: { plugin } });
		flushSync();

		const rollbackBtn = container.querySelector('.lumina-batch-btn') as HTMLButtonElement;
		rollbackBtn.click();
		flushSync();
		const confirmBtn = container.querySelector(
			'.lumina-batch-confirm-inline button.mod-warning',
		) as HTMLButtonElement;
		confirmBtn.click();
		await new Promise((r) => setTimeout(r, 10));
		flushSync();

		// 롤백 직후 0ms 시점에는 아직 스캔이 실행되지 않아야 함
		expect(scanSpy).not.toHaveBeenCalled();
		expect(resolvedListeners.length).toBeGreaterThan(0);

		// resolved 이벤트 수신 후 재스캔 및 캐시 저장 실행
		resolvedListeners[0]();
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

		expect(container.querySelector('.lumina-health-pane-state')?.textContent).toContain('80%');
		expect(container.querySelector('.lumina-health-status-banner')).toBeNull();
		expect(container.querySelector('.lumina-health-scan-chip')).toBeNull();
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

	it('중복 노트 탭에서 생성한 지능형 통합 초안과 옵션은 개요 탭 이동 후 복귀해도 유지된다', async () => {
		vi.spyOn(healthPersistence, 'hydrateHealthReportFromDisk').mockResolvedValue(true);
		vi.spyOn(healthPersistence, 'saveHealthReportCache').mockResolvedValue(undefined);
		vi.spyOn(duplicateMergeFixer, 'proposeDuplicateMerge').mockResolvedValue({
			pairId: 'dup-1',
			keepPath: 'Notes/Alpha.md',
			archivePath: 'Notes/Beta.md',
			archiveFolder: 'Archive/Duplicates',
			originalKeepContent: 'alpha',
			mergedContent: 'alpha + beta',
			diffLines: [{ type: 'added', text: 'alpha + beta' }],
			backlinkPaths: [],
			tokensUsed: 20,
			cleanupMode: 'archive',
			preserveContextAlias: false,
			baselineKeepMtime: 1000,
			baselineArchiveMtime: 1000,
		});

		const report = createSampleReport();
		report.duplicates[0].mtimeA = 1000;
		report.duplicates[0].mtimeB = 1000;
		setHealthReport(report, DEFAULT_PROJECT_ID);
		setHealthActiveTab('duplicates');

		const plugin = createMockPlugin();
		mounted = mount(VaultHealthPanel, { target: container, props: { plugin } });
		flushSync();

		(container.querySelector('.is-pro-action') as HTMLButtonElement).click();
		flushSync();

		const draftBtn = Array.from(container.querySelectorAll('button')).find((b) =>
			b.textContent?.includes(t('vaultHealth.mergeDraftBtn')),
		) as HTMLButtonElement;
		draftBtn.click();
		await vi.waitFor(() => {
			flushSync();
			expect(container.querySelector('.lumina-health-merge-preview')).not.toBeNull();
		});

		const aliasCheckbox = container.querySelector<HTMLInputElement>(
			'.lumina-health-checkbox-label input[type="checkbox"]',
		)!;
		aliasCheckbox.click();
		flushSync();
		expect(aliasCheckbox.checked).toBe(true);

		// 개요 탭으로 이동 후 다시 중복 노트 탭으로 복귀
		const overviewTab = container.querySelector(
			'.lumina-health-tab[data-tab="overview"]',
		) as HTMLButtonElement;
		overviewTab.click();
		flushSync();
		expect(container.querySelector('.lumina-health-merge-preview')).toBeNull();

		const dupTab = container.querySelector(
			'.lumina-health-tab[data-tab="duplicates"]',
		) as HTMLButtonElement;
		dupTab.click();
		flushSync();

		// 초안 미리보기와 체크박스 상태가 그대로 복원되어야 함
		expect(container.querySelector('.lumina-health-merge-preview')).not.toBeNull();
		expect(container.textContent).toContain('alpha + beta');
		const restoredCheckbox = container.querySelector<HTMLInputElement>(
			'.lumina-health-checkbox-label input[type="checkbox"]',
		)!;
		expect(restoredCheckbox.checked).toBe(true);
	});

	it('totalDuplicates가 표시 상한(duplicates.length)보다 크면 개요·탭에 실제 전체 개수를 표시하고 중복 탭에 상한 안내를 렌더링한다', () => {
		vi.spyOn(healthPersistence, 'hydrateHealthReportFromDisk').mockResolvedValue(true);
		vi.spyOn(healthPersistence, 'saveHealthReportCache').mockResolvedValue(undefined);

		const report = createSampleReport();
		report.totalDuplicates = 142;
		setHealthReport(report, DEFAULT_PROJECT_ID);

		const plugin = createMockPlugin();
		mounted = mount(VaultHealthPanel, { target: container, props: { plugin } });
		flushSync();

		const dupCardPill = container.querySelector(
			'.lumina-health-card[data-category="duplicates"] .lumina-health-pill',
		);
		expect(dupCardPill?.textContent?.trim()).toBe('142');

		const dupTab = container.querySelector(
			'.lumina-health-tab[data-tab="duplicates"]',
		) as HTMLButtonElement;
		expect(dupTab.textContent).toContain('(142)');

		dupTab.click();
		flushSync();

		const limitHint = container.querySelector('.lumina-health-limit-hint');
		expect(limitHint?.textContent).toContain('142');
		expect(limitHint?.textContent).toContain('1');
	});

	it('350ms 이내에 끝나는 빠른 백그라운드 재스캔에서는 진행 인디케이터를 표시하지 않는다', () => {
		vi.useFakeTimers();
		try {
			vi.spyOn(healthPersistence, 'hydrateHealthReportFromDisk').mockResolvedValue(true);
			vi.spyOn(healthPersistence, 'saveHealthReportCache').mockResolvedValue(undefined);

			setHealthReport(createSampleReport(), DEFAULT_PROJECT_ID);
			setHealthActiveTab('history');

			const plugin = createMockPlugin();
			mounted = mount(VaultHealthPanel, { target: container, props: { plugin } });
			flushSync();

			const scanId = beginHealthScan({ phase: 'orphans', percent: 25 });
			flushSync();

			vi.advanceTimersByTime(300);
			flushSync();
			expect(container.querySelector('.lumina-health-scan-progress')).toBeNull();
			expect(container.querySelector('.lumina-health-scan-chip')).toBeNull();
			expect(container.querySelector('.lumina-health-status-banner')).toBeNull();

			finishHealthScan(scanId);
			vi.advanceTimersByTime(500);
			flushSync();
			expect(container.querySelector('.lumina-health-scan-progress')).toBeNull();
			expect(container.querySelector('.lumina-health-scan-chip')).toBeNull();
		} finally {
			vi.useRealTimers();
		}
	});

	it('350ms 이상 지속되는 스캔에서는 비-개요 탭에 레이아웃 비간섭 진행 바와 오버레이 칩을 표시하고 완료 시 제거한다', () => {
		vi.useFakeTimers();
		try {
			vi.spyOn(healthPersistence, 'hydrateHealthReportFromDisk').mockResolvedValue(true);
			vi.spyOn(healthPersistence, 'saveHealthReportCache').mockResolvedValue(undefined);

			setHealthReport(createSampleReport(), DEFAULT_PROJECT_ID);
			setHealthActiveTab('history');

			const plugin = createMockPlugin();
			mounted = mount(VaultHealthPanel, { target: container, props: { plugin } });
			flushSync();

			const scanId = beginHealthScan({ phase: 'duplicates', percent: 60 });
			flushSync();
			expect(container.querySelector('.lumina-health-scan-chip')).toBeNull();

			vi.advanceTimersByTime(350);
			flushSync();

			const progressBar = container.querySelector<HTMLElement>('.lumina-health-scan-progress__bar');
			const chip = container.querySelector('.lumina-health-scan-chip');
			expect(progressBar?.style.width).toBe('60%');
			expect(chip?.textContent).toContain('60%');
			expect(container.querySelector('.lumina-health-status-banner')).toBeNull();

			// 개요 탭에서는 오버레이를 중복 표시하지 않음
			setHealthActiveTab('overview');
			flushSync();
			expect(container.querySelector('.lumina-health-scan-chip')).toBeNull();

			// 다시 히스토리 탭 복귀 시 표시되고, 스캔 완료 시 즉시 제거됨
			setHealthActiveTab('history');
			flushSync();
			expect(container.querySelector('.lumina-health-scan-chip')).not.toBeNull();

			finishHealthScan(scanId);
			flushSync();
			expect(container.querySelector('.lumina-health-scan-progress')).toBeNull();
			expect(container.querySelector('.lumina-health-scan-chip')).toBeNull();
		} finally {
			vi.useRealTimers();
		}
	});
});
