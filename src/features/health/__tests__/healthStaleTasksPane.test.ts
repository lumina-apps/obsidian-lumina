import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';
import { TFile, type App } from 'obsidian';
import type LuminaPlugin from '../../../main';
import { DEFAULT_SETTINGS } from '../../../core/settings/defaultSettings';
import { getBatchState, resetBatchStore } from '../../../core/store/batchStore';
import { resetEntitlementState, setEntitlementState } from '../../../core/store/entitlementStore';
import { initProjectStore, setActiveProject } from '../../../core/store/projectStore';
import * as viewHelper from '../../../core/views/viewHelper';
import { BATCH_STUDIO_VIEW_TYPE } from '../../../shared/constants/viewTypes';
import { debugLogger } from '../../../shared/debugLogger';
import { t } from '../../../shared/locales/helpers';
import type { StaleTaskFileItem } from '../../../shared/types/health.types';
import { DEFAULT_PROJECT_ID, type ProjectConfig } from '../../../shared/types/project.types';
import * as gardenerReportService from '../fixers/gardenerReportService';
import HealthStaleTasksPane from '../ui/HealthStaleTasksPane.svelte';

function makeStaleItem(path: string, isInboxNote = true): StaleTaskFileItem {
	const basename = (path.split('/').pop() ?? path).replace(/\.md$/i, '');
	return {
		path,
		basename,
		folder: 'Inbox',
		ageDays: 45,
		mtime: Date.now() - 45 * 86_400_000,
		pendingTaskCount: 1,
		taskLines: [1],
		isInboxNote,
	};
}

function makeProject(id: string, name: string): ProjectConfig {
	return {
		id,
		name,
		ragIncludedPaths: [],
		ragExcludedPaths: [],
		historySubfolder: '',
		defaultProviderId: '',
		defaultModelId: '',
		systemPromptId: '',
		createdAt: 0,
	};
}

describe('HealthStaleTasksPane 섹션 분리 및 수명주기', () => {
	let container: HTMLDivElement;

	beforeEach(() => {
		resetBatchStore();
		setEntitlementState({
			tier: 'pro',
			status: 'active',
			enabledFeatures: new Set(['vault-health']),
		});
		initProjectStore(
			[
				makeProject(DEFAULT_PROJECT_ID, 'Default'),
				makeProject('proj-2', 'Project 2'),
			],
			DEFAULT_PROJECT_ID,
		);
		container = document.createElement('div');
		document.body.appendChild(container);
	});

	afterEach(() => {
		container.remove();
		resetBatchStore();
		resetEntitlementState();
		initProjectStore([], DEFAULT_PROJECT_ID);
		vi.restoreAllMocks();
	});

	function createPlugin(saveSettings = vi.fn(async () => undefined)) {
		const inboxFile = Object.assign(new TFile(), {
			path: 'Inbox/stale.md',
			name: 'stale.md',
			basename: 'stale',
			extension: 'md',
			stat: { ctime: 0, mtime: 0, size: 100 },
		});
		const settings = JSON.parse(JSON.stringify(DEFAULT_SETTINGS)) as typeof DEFAULT_SETTINGS;
		const app = {
			vault: {
				getMarkdownFiles: () => [inboxFile],
				getAllLoadedFiles: () => [inboxFile],
				getAbstractFileByPath: (p: string) => (p === inboxFile.path ? inboxFile : null),
				read: vi.fn(async () => '- [ ] 오래된 태스크'),
			},
			workspace: {},
		} as unknown as App;
		return {
			app,
			settings,
			saveSettings,
		} as unknown as LuminaPlugin;
	}

	it('리포트 생성 중 패널을 닫으면 진행 중 요청이 silent abort되고 오류 로깅이나 제안 노출이 발생하지 않는다', async () => {
		let capturedSignal: AbortSignal | undefined;
		let rejectReport!: (err: unknown) => void;
		vi.spyOn(gardenerReportService, 'proposeWeeklyGardenerReport').mockImplementation(
			(_app, _plugin, opts) => {
				capturedSignal = opts?.signal;
				return new Promise((_resolve, reject) => {
					rejectReport = reject;
				});
			},
		);
		const logErrorSpy = vi.spyOn(debugLogger, 'logError');

		const plugin = createPlugin();
		const items = [makeStaleItem('Inbox/stale.md')];
		const component = mount(HealthStaleTasksPane, {
			target: container,
			props: { plugin, report: null, items },
		});
		flushSync();

		const weeklyBtn = Array.from(container.querySelectorAll('button')).find((b) =>
			b.textContent?.includes(t('vaultHealth.proWeeklyReportBtn')),
		) as HTMLButtonElement;
		weeklyBtn.click();
		flushSync();

		const draftBtn = Array.from(container.querySelectorAll('button')).find((b) =>
			b.textContent?.includes(t('vaultHealth.gardenerDraftBtn')),
		) as HTMLButtonElement;
		draftBtn.click();
		flushSync();

		expect(capturedSignal).toBeDefined();
		expect(capturedSignal?.aborted).toBe(false);

		// 패널 닫기 -> onDestroy에서 silent abort
		weeklyBtn.click();
		flushSync();
		expect(capturedSignal?.aborted).toBe(true);

		rejectReport(new DOMException('Aborted', 'AbortError'));
		await Promise.resolve();
		await Promise.resolve();

		expect(logErrorSpy).not.toHaveBeenCalled();
		expect(container.querySelector('.lumina-health-preview-wrap')).toBeNull();

		await unmount(component);
	});

	it('프로젝트 전환 시 진행 중 정원사 리포트 요청을 취소하고 선택·제안을 초기화한다', async () => {
		let capturedSignal: AbortSignal | undefined;
		vi.spyOn(gardenerReportService, 'proposeWeeklyGardenerReport').mockImplementation(
			(_app, _plugin, opts) => {
				capturedSignal = opts?.signal;
				return new Promise(() => undefined);
			},
		);

		const plugin = createPlugin();
		const items = [makeStaleItem('Inbox/stale.md')];
		const component = mount(HealthStaleTasksPane, {
			target: container,
			props: { plugin, report: null, items },
		});
		flushSync();

		// 인박스 체크박스 선택 + 리포트 생성 시작
		const cb = container.querySelector('.lumina-health-checkbox') as HTMLInputElement;
		cb.checked = true;
		cb.dispatchEvent(new Event('change', { bubbles: true }));
		flushSync();

		const weeklyBtn = Array.from(container.querySelectorAll('button')).find((b) =>
			b.textContent?.includes(t('vaultHealth.proWeeklyReportBtn')),
		) as HTMLButtonElement;
		weeklyBtn.click();
		flushSync();

		const draftBtn = Array.from(container.querySelectorAll('button')).find((b) =>
			b.textContent?.includes(t('vaultHealth.gardenerDraftBtn')),
		) as HTMLButtonElement;
		draftBtn.click();
		flushSync();

		expect(capturedSignal?.aborted).toBe(false);

		// 프로젝트 전환
		setActiveProject('proj-2');
		flushSync();

		expect(capturedSignal?.aborted).toBe(true);
		expect((container.querySelector('.lumina-health-checkbox') as HTMLInputElement).checked).toBe(
			false,
		);

		await unmount(component);
	});

	it('설정 섹션에서 방치 일수 변경과 인박스 폴더 추가/제거 시 설정 저장 및 onRescan이 호출된다', async () => {
		const saveSettings = vi.fn(async () => undefined);
		const onRescan = vi.fn();
		const plugin = createPlugin(saveSettings);
		const component = mount(HealthStaleTasksPane, {
			target: container,
			props: { plugin, report: null, items: [makeStaleItem('Inbox/stale.md')], onRescan },
		});
		flushSync();

		const settingsBtn = Array.from(container.querySelectorAll('button')).find((b) =>
			b.textContent?.includes(t('vaultHealth.settingsToggleBtn')),
		) as HTMLButtonElement;
		settingsBtn.click();
		flushSync();

		const daysInput = container.querySelector('input.lumina-health-number-input') as HTMLInputElement;
		daysInput.value = '45';
		daysInput.dispatchEvent(new Event('input', { bubbles: true }));
		daysInput.dispatchEvent(new Event('change', { bubbles: true }));

		await vi.waitFor(() => {
			expect(plugin.settings.vaultHealth?.staleTaskDays).toBe(45);
			expect(saveSettings).toHaveBeenCalledTimes(1);
			expect(onRescan).toHaveBeenCalledTimes(1);
		});

		const folderInput = container.querySelector(
			'.lumina-health-inline-add .lumina-folder-select__input',
		) as HTMLInputElement;
		folderInput.value = 'Capture';
		folderInput.dispatchEvent(new Event('input', { bubbles: true }));
		flushSync();

		const addBtn = Array.from(container.querySelectorAll('.lumina-health-inline-add button')).find(
			(b) => b.textContent?.includes(t('common.add')),
		) as HTMLButtonElement;
		addBtn.click();

		await vi.waitFor(() => {
			flushSync();
			expect(plugin.settings.vaultHealth?.inboxFolders).toContain('Capture');
			expect(onRescan).toHaveBeenCalledTimes(2);
		});

		const removeBtns = container.querySelectorAll('.lumina-health-chip__remove');
		const lastRemoveBtn = removeBtns[removeBtns.length - 1] as HTMLButtonElement;
		lastRemoveBtn.click();

		await vi.waitFor(() => {
			expect(plugin.settings.vaultHealth?.inboxFolders).not.toContain('Capture');
			expect(onRescan).toHaveBeenCalledTimes(3);
		});

		await unmount(component);
	});

	it('Watch 규칙 생성 클릭 시 draftWatchRule을 설정하고 Batch Studio 뷰를 연다', async () => {
		const activateSpy = vi.spyOn(viewHelper, 'activateMainView').mockResolvedValue(undefined);
		const plugin = createPlugin();
		const component = mount(HealthStaleTasksPane, {
			target: container,
			props: { plugin, report: null, items: [makeStaleItem('Inbox/stale.md')] },
		});
		flushSync();

		const watchBtn = Array.from(container.querySelectorAll('button')).find((b) =>
			b.textContent?.includes(t('vaultHealth.inboxWatchRuleBtn')),
		) as HTMLButtonElement;
		watchBtn.click();
		flushSync();

		const batchState = getBatchState();
		expect(batchState.activeMainTab).toBe('watch');
		expect(batchState.draftWatchRule?.sourceFolder).toBe('Inbox');
		expect(activateSpy).toHaveBeenCalledWith(plugin.app.workspace, BATCH_STUDIO_VIEW_TYPE);

		await unmount(component);
	});

	it('방치된 할 일이 0건이어도 AI 주간 정리 리포트 버튼과 섹션에 접근할 수 있다', async () => {
		const plugin = createPlugin();
		const component = mount(HealthStaleTasksPane, {
			target: container,
			props: { plugin, report: null, items: [] },
		});
		flushSync();

		const weeklyBtn = Array.from(container.querySelectorAll('button')).find((b) =>
			b.textContent?.includes(t('vaultHealth.proWeeklyReportBtn')),
		) as HTMLButtonElement | undefined;
		expect(weeklyBtn).toBeDefined();

		weeklyBtn?.click();
		flushSync();

		const draftBtn = Array.from(container.querySelectorAll('button')).find((b) =>
			b.textContent?.includes(t('vaultHealth.gardenerDraftBtn')),
		) as HTMLButtonElement | undefined;
		expect(draftBtn).toBeDefined();

		await unmount(component);
	});

	it('인박스 전체 선택/해제 체크박스로 모든 방치 인박스 노트를 한 번에 선택/해제한다', async () => {
		const plugin = createPlugin();
		const items = [makeStaleItem('Inbox/a.md', true), makeStaleItem('Inbox/b.md', true)];
		const component = mount(HealthStaleTasksPane, {
			target: container,
			props: { plugin, report: null, items },
		});
		flushSync();

		const selectAllCb = container.querySelector(
			'.lumina-health-select-all input[type="checkbox"]',
		) as HTMLInputElement;
		expect(selectAllCb).not.toBeNull();
		expect(selectAllCb.checked).toBe(false);

		selectAllCb.checked = true;
		selectAllCb.dispatchEvent(new Event('change', { bubbles: true }));
		flushSync();

		const itemCbs = Array.from(
			container.querySelectorAll<HTMLInputElement>('.lumina-health-item .lumina-health-checkbox'),
		);
		expect(itemCbs).toHaveLength(2);
		expect(itemCbs.every((cb) => cb.checked)).toBe(true);

		selectAllCb.checked = false;
		selectAllCb.dispatchEvent(new Event('change', { bubbles: true }));
		flushSync();
		expect(itemCbs.every((cb) => !cb.checked)).toBe(true);

		await unmount(component);
	});
});
