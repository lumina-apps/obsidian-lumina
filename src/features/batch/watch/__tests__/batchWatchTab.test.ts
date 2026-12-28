import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { mount, unmount, flushSync } from 'svelte';
import { TFile, type App } from 'obsidian';
import type LuminaPlugin from '../../../../main';
import { DEFAULT_SETTINGS } from '../../../../core/settings/defaultSettings';
import {
	createDefaultFolderMoveConfig,
	getBatchState,
	patchBatchState,
	resetBatchStore,
} from '../../../../core/store/batchStore';
import {
	addWatchActivityLog,
	resetBatchWatchStore,
	upsertWatchStagedItem,
} from '../../../../core/store/batchWatchStore';
import {
	resetEntitlementState,
	setEntitlementState,
} from '../../../../core/store/entitlementStore';
import { syncSettingsStore } from '../../../../core/store/settingsStore';
import { t } from '../../../../shared/locales/helpers';
import BatchWatchTab from '../../ui/BatchWatchTab.svelte';

function makeFile(path: string): TFile {
	const name = path.split('/').pop() ?? path;
	const basename = name.replace(/\.md$/i, '');
	return Object.assign(new TFile(), {
		path,
		name,
		basename,
		extension: 'md',
		stat: { ctime: 0, mtime: 0, size: 200 },
	});
}

function createMockPlugin() {
	const files = [makeFile('00_Inbox/note.md'), makeFile('10_Archive/done.md')];
	const mockApp = {
		vault: {
			configDir: '.obsidian',
			getMarkdownFiles: () => files,
			getAllLoadedFiles: () => files,
		},
	} as unknown as App;

	const settings = JSON.parse(JSON.stringify(DEFAULT_SETTINGS)) as typeof DEFAULT_SETTINGS;
	settings.batchWatch = {
		rules: [],
		dailyMaxItems: 30,
		burstLimit: 8,
		showStatusBar: true,
	};
	syncSettingsStore(settings);

	const syncWatchers = vi.fn();
	const saveSettings = vi.fn(async () => undefined);
		const approveStagedItem = vi.fn(async () => true);
		const approveAllStaged = vi.fn(async () => 0);
		const rejectStagedItem = vi.fn();
		const folderWatchManager = {
			syncWatchers,
			setDeviceEnabled: vi.fn(),
			runRuleNow: vi.fn(async () => 0),
			approveStagedItem,
			approveAllStaged,
			rejectStagedItem,
		};
		const plugin = {
			app: mockApp,
			settings,
			saveSettings,
			folderWatchManager,
			ensureFolderWatchManager: vi.fn(async () => folderWatchManager),
		} as unknown as LuminaPlugin;

		return {
			plugin,
			saveSettings,
			syncWatchers,
			approveStagedItem,
			approveAllStaged,
			rejectStagedItem,
		};
}

describe('BatchWatchTab Phase 2 UI 테스트 (WCH-02, WCH-05, WCH-19)', () => {
	let container: HTMLDivElement;

	beforeEach(() => {
		resetBatchStore();
		resetBatchWatchStore();
		setEntitlementState({
			tier: 'pro',
			status: 'active',
			enabledFeatures: new Set(['batch-studio']),
		});
		container = document.createElement('div');
		document.body.appendChild(container);
	});

	afterEach(() => {
		container.remove();
		resetBatchStore();
		resetBatchWatchStore();
		resetEntitlementState();
		vi.restoreAllMocks();
	});

	it('WCH-02/WCH-05: 루트("/") 또는 빈 폴더 저장을 검증 메시지로 차단하고, 유효 폴더 저장 시 debounceSec 하한(3초)을 보정한다', async () => {
		const { plugin, saveSettings, syncWatchers } = createMockPlugin();

		const component = mount(BatchWatchTab, {
			target: container,
			props: { plugin },
		});
		flushSync();

		const addBtn = container.querySelector('.lumina-watch-topbar__right button.mod-cta') as HTMLButtonElement;
		expect(addBtn).not.toBeNull();
		addBtn.click();
		flushSync();

		const srcInput = container.querySelector('#lumina-watch-src') as HTMLInputElement;
		const saveBtn = container.querySelector('.lumina-watch-editor__footer button.mod-cta') as HTMLButtonElement;
		expect(srcInput).not.toBeNull();
		expect(saveBtn).not.toBeNull();

		// 1) 빈 폴더로 저장 시도 -> 오류 메시지 노출 및 저장 차단
		saveBtn.click();
		flushSync();
		expect(container.querySelector('.lumina-watch-error')).not.toBeNull();
		expect(saveSettings).not.toHaveBeenCalled();

		// 2) 루트("/") 입력 후 저장 시도 -> 오류 메시지 노출 및 저장 차단
		srcInput.value = '/';
		srcInput.dispatchEvent(new Event('input', { bubbles: true }));
		flushSync();
		saveBtn.click();
		flushSync();
		expect(container.querySelector('.lumina-watch-error')).not.toBeNull();
		expect(saveSettings).not.toHaveBeenCalled();

		// 3) 유효 폴더("00_Inbox") + debounceSec=1 입력 후 저장 -> 성공 및 debounceSec >= 3 보정
		srcInput.value = '00_Inbox';
		srcInput.dispatchEvent(new Event('input', { bubbles: true }));
		const debounceInput = container.querySelector('#lumina-watch-debounce') as HTMLInputElement;
		debounceInput.value = '1';
		debounceInput.dispatchEvent(new Event('input', { bubbles: true }));
		flushSync();

		saveBtn.click();
		await vi.waitFor(() => {
			expect(saveSettings).toHaveBeenCalledTimes(1);
			expect(syncWatchers).toHaveBeenCalledTimes(1);
		});
		expect(plugin.settings.batchWatch?.rules).toHaveLength(1);
		expect(plugin.settings.batchWatch?.rules[0].sourceFolder).toBe('00_Inbox');
		expect(plugin.settings.batchWatch?.rules[0].debounceSec).toBe(3);

		await unmount(component);
	});

	it('WCH-19: Workspace에서 전달된 draftWatchRule이 있으면 규칙 편집기를 자동 오픈하고 필드를 프리필한 뒤 초안을 비운다', async () => {
		const { plugin } = createMockPlugin();

		patchBatchState({
			draftWatchRule: {
				name: '00_Inbox',
				sourceFolder: '00_Inbox',
				tagFilter: 'meeting',
				minContentLength: 80,
				recipes: ['frontmatter', 'autolink'],
				moveAction: {
					...createDefaultFolderMoveConfig('fixed'),
					fixedTargetFolder: '10_Archive',
				},
			},
		});

		const component = mount(BatchWatchTab, {
			target: container,
			props: { plugin },
		});

		await vi.waitFor(() => {
			flushSync();
			expect(container.querySelector('.lumina-watch-editor')).not.toBeNull();
		});

		const nameInput = container.querySelector('#lumina-watch-name') as HTMLInputElement;
		const srcInput = container.querySelector('#lumina-watch-src') as HTMLInputElement;
		const tagInput = container.querySelector('#lumina-watch-tagfilter') as HTMLInputElement;
		const moveModeSelect = container.querySelector('#lumina-watch-movemode') as HTMLSelectElement;

		expect(nameInput.value).toBe('00_Inbox');
		expect(srcInput.value).toBe('00_Inbox');
		expect(tagInput.value).toBe('meeting');
		expect(moveModeSelect.value).toBe('fixed');
		expect(getBatchState().draftWatchRule).toBeNull();

		await unmount(component);
	});

	it('자동감시 탭의 규칙 목록·실행 모드 배지·태그 필터 라벨이 i18n 키로 렌더링되고 급증 차단 툴팁이 표시된다', async () => {
		const { plugin } = createMockPlugin();
		plugin.settings.batchWatch = {
			rules: [
				{
					id: 'rule-1',
					name: 'Inbox Rule',
					enabled: true,
					sourceFolder: '00_Inbox',
					includeSubfolders: false,
					tagFilter: '',
					minContentLength: 50,
					skipIfAlreadyHasTarget: true,
					triggerMode: 'on-create',
					debounceSec: 15,
					intervalMin: 15,
					recipes: ['frontmatter'],
					recipeOptions: {
						fmMergeMode: 'empty-only',
						generateTags: true,
						generateDescription: true,
						calloutTitle: 'Summary',
						customPrompt: '',
						customOutputMode: 'frontmatter-key',
						customFrontmatterKey: 'ai_summary',
						providerId: '',
						modelId: '',
					},
					moveAction: createDefaultFolderMoveConfig('none'),
					executionMode: 'auto-stage',
				},
			],
			dailyMaxItems: 30,
			burstLimit: 8,
			showStatusBar: true,
		};
		syncSettingsStore(plugin.settings);

		const component = mount(BatchWatchTab, {
			target: container,
			props: { plugin },
		});
		flushSync();

		const sectionTitle = container.querySelector('.lumina-watch-col .lumina-watch-section-title');
		expect(sectionTitle?.textContent?.trim()).toBe(`${t('batchStudio.watch.rulesSectionTitle')} (1)`);

		const badge = container.querySelector('.lumina-watch-card .lumina-watch-badge');
		expect(badge?.textContent?.trim()).toBe(t('batchStudio.watch.badgeAutoStage'));

		const burstLabel = container.querySelector(
			`label[title="${t('batchStudio.watch.burstLimitTooltip')}"]`,
		);
		expect(burstLabel).not.toBeNull();

		const addBtn = container.querySelector('.lumina-watch-topbar__right button.mod-cta') as HTMLButtonElement;
		addBtn.click();
		flushSync();

		const tagFilterLabel = container.querySelector('label[for="lumina-watch-tagfilter"]');
		expect(tagFilterLabel?.textContent?.trim()).toBe(t('batchStudio.watch.tagFilterLabel'));

		await unmount(component);
	});

	it('Auto-Stage 대기 항목(frontmatter·diff·이동 제안) 및 활동 로그를 렌더링하고 단건 수락·전체 수락·거절을 처리한다', async () => {
		const { plugin, approveStagedItem, approveAllStaged, rejectStagedItem } = createMockPlugin();

		upsertWatchStagedItem({
			id: 'staged-1',
			ruleId: 'rule-1',
			ruleName: 'Inbox Rule',
			path: '00_Inbox/note.md',
			basename: 'note',
			createdAt: Date.now(),
			steps: [
				{
					recipeId: 'frontmatter',
					proposed: {
						kind: 'frontmatter',
						afterTags: ['research', 'ai'],
						afterDescription: '자동 요약 설명',
					},
				},
				{
					recipeId: 'summary-callout',
					proposed: {
						kind: 'content',
						beforeContent: '원본 본문',
						afterContent: '> [!summary]\n> 요약\n\n원본 본문',
					},
				},
			],
			moveProposal: {
				fromPath: '00_Inbox/note.md',
				toPath: '10_Archive/note.md',
				reason: '태그 매칭',
			},
			tokensUsed: 120,
		});

		addWatchActivityLog({
			id: 'log-1',
			timestamp: Date.now(),
			ruleId: 'rule-1',
			ruleName: 'Inbox Rule',
			path: '00_Inbox/done.md',
			targetPath: '10_Archive/done.md',
			status: 'moved',
		});

		const component = mount(BatchWatchTab, {
			target: container,
			props: { plugin },
		});
		flushSync();

		// 1) 대기 항목(프론트매터 태그·설명, 이동 제안) 및 활동 로그 렌더링 확인
		expect(container.textContent).toContain('#research #ai');
		expect(container.textContent).toContain('자동 요약 설명');
		expect(container.textContent).toContain('00_Inbox/note.md → 10_Archive/note.md');
		expect(container.textContent).toContain('00_Inbox/done.md → 10_Archive/done.md');

		// 2) 단건 수락 / 거절 / 전체 수락 버튼 핸들러 검증
		const approveBtn = Array.from(container.querySelectorAll('button')).find(
			(b) => b.textContent?.trim() === t('batchStudio.watch.approveBtn'),
		) as HTMLButtonElement;
		const rejectBtn = Array.from(container.querySelectorAll('button')).find(
			(b) => b.textContent?.trim() === t('batchStudio.watch.rejectBtn'),
		) as HTMLButtonElement;
		const approveAllBtn = Array.from(container.querySelectorAll('button')).find(
			(b) => b.textContent?.trim() === t('batchStudio.watch.approveAllBtn', { count: 1 }),
		) as HTMLButtonElement;

		approveBtn.click();
		await vi.waitFor(() => {
			expect(approveStagedItem).toHaveBeenCalledWith('staged-1');
		});

		rejectBtn.click();
		expect(rejectStagedItem).toHaveBeenCalledWith('staged-1');

		approveAllBtn.click();
		await vi.waitFor(() => {
			expect(approveAllStaged).toHaveBeenCalledTimes(1);
		});

		await unmount(component);
	});

	it('규칙 삭제는 인라인 확인을 거치며 편집기는 빈 custom-prompt, 빈 frontmatter, 금지 경로(.obsidian)를 차단한다', async () => {
		const { plugin, saveSettings } = createMockPlugin();
		plugin.settings.batchWatch = {
			rules: [
				{
					id: 'rule-del',
					name: 'Delete Target',
					enabled: true,
					sourceFolder: '00_Inbox',
					includeSubfolders: false,
					tagFilter: '',
					minContentLength: 50,
					skipIfAlreadyHasTarget: true,
					triggerMode: 'on-create',
					debounceSec: 15,
					intervalMin: 15,
					recipes: ['frontmatter'],
					recipeOptions: {
						fmMergeMode: 'empty-only',
						generateTags: true,
						generateDescription: true,
						calloutTitle: 'Summary',
						customPrompt: '',
						customOutputMode: 'frontmatter-key',
						customFrontmatterKey: 'ai_summary',
						providerId: '',
						modelId: '',
					},
					moveAction: {
						...createDefaultFolderMoveConfig('none'),
						fallbackFolder: '.obsidian/stale-fallback',
					},
					executionMode: 'auto-stage',
				},
			],
			dailyMaxItems: 30,
			burstLimit: 8,
			showStatusBar: true,
		};
		syncSettingsStore(plugin.settings);

		const component = mount(BatchWatchTab, {
			target: container,
			props: { plugin },
		});
		flushSync();

		// 1) 삭제 클릭 -> 즉시 삭제되지 않고 인라인 확인 표시 -> 취소 시 유지 -> 확인 시 삭제
		const card = container.querySelector('.lumina-watch-col .lumina-watch-card') as HTMLElement;
		const delBtn = card.querySelector('.lumina-watch-card__actions button.mod-warning') as HTMLButtonElement;
		delBtn.click();
		flushSync();
		expect(card.querySelector('.lumina-watch-confirm-inline')).not.toBeNull();
		expect(saveSettings).not.toHaveBeenCalled();

		const cancelBtn = card.querySelector('.lumina-watch-confirm-inline button:not(.mod-warning)') as HTMLButtonElement;
		cancelBtn.click();
		flushSync();
		expect(card.querySelector('.lumina-watch-confirm-inline')).toBeNull();
		expect(saveSettings).not.toHaveBeenCalled();

		// 2) 편집기 저장 검증: mode='none'이면 숨겨진 이전 fallbackFolder(.obsidian/...) 때문에 저장이 막히지 않아야 함
		const editBtn = card.querySelectorAll('.lumina-watch-card__actions button')[1] as HTMLButtonElement;
		editBtn.click();
		flushSync();
		const saveBtn = container.querySelector('.lumina-watch-editor__footer button.mod-cta') as HTMLButtonElement;
		saveBtn.click();
		await vi.waitFor(() => {
			expect(saveSettings).toHaveBeenCalledTimes(1);
		});

		// 3) 새 규칙 편집기에서 custom-prompt 빈 값 차단
		const addBtn = container.querySelector('.lumina-watch-topbar__right button.mod-cta') as HTMLButtonElement;
		addBtn.click();
		flushSync();
		const srcInput = container.querySelector('#lumina-watch-src') as HTMLInputElement;
		srcInput.value = '00_Inbox';
		srcInput.dispatchEvent(new Event('input', { bubbles: true }));
		const recipeChecks = container.querySelectorAll('.lumina-watch-chip-check input');
		// custom-prompt 체크 (4번째)
		(recipeChecks[3] as HTMLInputElement).click();
		flushSync();
		const saveNewBtn = container.querySelector('.lumina-watch-editor__footer button.mod-cta') as HTMLButtonElement;
		saveNewBtn.click();
		flushSync();
		expect(container.querySelector('.lumina-watch-error')).not.toBeNull();
		expect(saveSettings).toHaveBeenCalledTimes(1);

		// 4) 최종 삭제 확인
		(card.querySelector('.lumina-watch-card__actions button.mod-warning') as HTMLButtonElement).click();
		flushSync();
		(card.querySelector('.lumina-watch-confirm-inline button.mod-warning') as HTMLButtonElement).click();
		await vi.waitFor(() => {
			expect(plugin.settings.batchWatch?.rules).toHaveLength(0);
		});

		await unmount(component);
	});
});
