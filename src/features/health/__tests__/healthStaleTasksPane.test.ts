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
import { t } from '../../../shared/locales/helpers';
import type { StaleTaskFileItem } from '../../../shared/types/health.types';
import { DEFAULT_PROJECT_ID, type ProjectConfig } from '../../../shared/types/project.types';
import HealthStaleTasksPane from '../ui/HealthStaleTasksPane.svelte';

function makeStaleItem(
	path: string,
	isInboxNote = true,
	pendingTaskCount = 1,
): StaleTaskFileItem {
	const basename = (path.split('/').pop() ?? path).replace(/\.md$/i, '');
	const folder = path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '';
	return {
		path,
		basename,
		folder,
		ageDays: 45,
		mtime: Date.now() - 45 * 86_400_000,
		pendingTaskCount,
		taskLines: pendingTaskCount > 0 ? [1] : [],
		isInboxNote,
	};
}

function switchToSubTab(container: HTMLElement, subTab: 'tasks' | 'inbox'): void {
	const btn = container.querySelector(
		`.lumina-health-subtab[data-subtab="${subTab}"]`,
	) as HTMLButtonElement;
	expect(btn).not.toBeNull();
	btn.click();
	flushSync();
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

	it('미완료 태스크와 방치된 인박스 서브탭이 항목·액션·설정을 분리해 표시한다', async () => {
		const plugin = createPlugin();
		const items = [
			makeStaleItem('Projects/todo.md', false, 2),
			makeStaleItem('Inbox/memo.md', true, 0),
			makeStaleItem('Inbox/both.md', true, 1),
		];
		const component = mount(HealthStaleTasksPane, {
			target: container,
			props: { plugin, items },
		});
		flushSync();

		// 기본 서브탭(미완료 태스크): pendingTaskCount > 0인 2건만 표시, 인박스 이관 UI/체크박스 비노출
		const tasksTabBtn = container.querySelector(
			'.lumina-health-subtab[data-subtab="tasks"]',
		) as HTMLButtonElement;
		const inboxTabBtn = container.querySelector(
			'.lumina-health-subtab[data-subtab="inbox"]',
		) as HTMLButtonElement;
		expect(tasksTabBtn.textContent).toContain('(2)');
		expect(inboxTabBtn.textContent).toContain('(2)');
		expect(container.querySelectorAll('.lumina-health-item')).toHaveLength(2);
		expect(container.textContent).toContain('Projects/todo.md');
		expect(container.textContent).toContain('Inbox/both.md');
		expect(container.textContent).not.toContain('Inbox/memo.md');
		expect(container.querySelector('.lumina-health-checkbox')).toBeNull();
		expect(container.querySelector('.lumina-health-select-all')).toBeNull();

		// 태스크 서브탭: 방치 기준 입력은 툴바에 상시 노출되며, 인박스 폴더 토글·설정 영역은 숨김
		expect(container.querySelector('.lumina-health-toolbar input.lumina-health-number-input')).not.toBeNull();
		expect(container.querySelector('.lumina-health-inbox-folders-toggle')).toBeNull();
		expect(container.querySelector('.lumina-health-inline-add')).toBeNull();

		// 인박스 서브탭 전환: isInboxNote인 2건만 표시, 방치 기준 상시 노출 + 인박스 폴더 토글 버튼 노출
		switchToSubTab(container, 'inbox');
		expect(container.querySelectorAll('.lumina-health-item')).toHaveLength(2);
		expect(container.textContent).toContain('Inbox/memo.md');
		expect(container.textContent).toContain('Inbox/both.md');
		expect(container.textContent).not.toContain('Projects/todo.md');
		expect(container.querySelectorAll('.lumina-health-item .lumina-health-checkbox')).toHaveLength(2);
		expect(container.querySelector('.lumina-health-select-all')).not.toBeNull();
		expect(container.querySelector('.lumina-health-toolbar input.lumina-health-number-input')).not.toBeNull();

		const inboxFoldersToggleBtn = container.querySelector(
			'.lumina-health-inbox-folders-toggle',
		) as HTMLButtonElement;
		expect(inboxFoldersToggleBtn).not.toBeNull();
		expect(container.querySelector('.lumina-health-inline-add')).toBeNull();

		inboxFoldersToggleBtn.click();
		flushSync();
		expect(container.querySelector('.lumina-health-inline-add')).not.toBeNull();

		await unmount(component);
	});

	it('방치 할 일 탭에는 중복된 AI 정리 리포트 버튼이 노출되지 않는다', async () => {
		const plugin = createPlugin();
		const component = mount(HealthStaleTasksPane, {
			target: container,
			props: { plugin, items: [makeStaleItem('Inbox/stale.md')] },
		});
		flushSync();

		const weeklyBtn = Array.from(container.querySelectorAll('button')).find((b) =>
			b.textContent?.includes(t('vaultHealth.proWeeklyReportBtn')),
		);
		expect(weeklyBtn).toBeUndefined();

		await unmount(component);
	});

	it('프로젝트 전환 시 인박스 선택 상태를 초기화한다', async () => {
		const plugin = createPlugin();
		const items = [makeStaleItem('Inbox/stale.md')];
		const component = mount(HealthStaleTasksPane, {
			target: container,
			props: { plugin, items },
		});
		flushSync();
		switchToSubTab(container, 'inbox');

		const cb = container.querySelector('.lumina-health-checkbox') as HTMLInputElement;
		cb.checked = true;
		cb.dispatchEvent(new Event('change', { bubbles: true }));
		flushSync();
		expect(cb.checked).toBe(true);

		setActiveProject('proj-2');
		flushSync();

		expect((container.querySelector('.lumina-health-checkbox') as HTMLInputElement).checked).toBe(
			false,
		);

		await unmount(component);
	});

	it('툴바 방치 일수 변경과 인박스 폴더 토글 패널 추가/제거 시 설정 저장·배지 갱신 및 onRescan이 호출된다', async () => {
		const saveSettings = vi.fn(async () => undefined);
		const onRescan = vi.fn();
		const plugin = createPlugin(saveSettings);
		const component = mount(HealthStaleTasksPane, {
			target: container,
			props: { plugin, items: [makeStaleItem('Inbox/stale.md')], onRescan },
		});
		flushSync();
		switchToSubTab(container, 'inbox');

		// 방치 기준은 토글 없이 툴바에 상시 노출
		const daysInput = container.querySelector('input.lumina-health-number-input') as HTMLInputElement;
		expect(daysInput).not.toBeNull();
		daysInput.value = '45';
		daysInput.dispatchEvent(new Event('input', { bubbles: true }));
		daysInput.dispatchEvent(new Event('change', { bubbles: true }));

		await vi.waitFor(() => {
			expect(plugin.settings.vaultHealth?.staleTaskDays).toBe(45);
			expect(saveSettings).toHaveBeenCalledTimes(1);
			expect(onRescan).toHaveBeenCalledTimes(1);
		});

		const inboxFoldersToggleBtn = Array.from(container.querySelectorAll('button')).find((b) =>
			b.textContent?.includes(t('vaultHealth.inboxFoldersSettingLabel')),
		) as HTMLButtonElement;
		expect(inboxFoldersToggleBtn).not.toBeUndefined();
		inboxFoldersToggleBtn.click();
		flushSync();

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
			expect(container.querySelector('.lumina-health-count-badge')?.textContent?.trim()).toBe('1');
			expect(onRescan).toHaveBeenCalledTimes(2);
		});

		const removeBtns = container.querySelectorAll('.lumina-health-chip__remove');
		const lastRemoveBtn = removeBtns[removeBtns.length - 1] as HTMLButtonElement;
		lastRemoveBtn.click();

		await vi.waitFor(() => {
			flushSync();
			expect(plugin.settings.vaultHealth?.inboxFolders).not.toContain('Capture');
			expect(container.querySelector('.lumina-health-count-badge')).toBeNull();
			expect(onRescan).toHaveBeenCalledTimes(3);
		});

		await unmount(component);
	});

	it('Watch 규칙 생성 클릭 시 draftWatchRule을 설정하고 Batch Studio 뷰를 연다', async () => {
		const activateSpy = vi.spyOn(viewHelper, 'activateMainView').mockResolvedValue(undefined);
		const plugin = createPlugin();
		const component = mount(HealthStaleTasksPane, {
			target: container,
			props: { plugin, items: [makeStaleItem('Inbox/stale.md')] },
		});
		flushSync();
		switchToSubTab(container, 'inbox');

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

	it('인박스 전체 선택/해제 체크박스로 모든 방치 인박스 노트를 한 번에 선택/해제한다', async () => {
		const plugin = createPlugin();
		const items = [makeStaleItem('Inbox/a.md', true), makeStaleItem('Inbox/b.md', true)];
		const component = mount(HealthStaleTasksPane, {
			target: container,
			props: { plugin, items },
		});
		flushSync();
		switchToSubTab(container, 'inbox');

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
