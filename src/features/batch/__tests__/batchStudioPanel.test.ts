import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { mount, unmount, flushSync } from 'svelte';
import { TFile, Platform, type App } from 'obsidian';
import type LuminaPlugin from '../../../main';
import { DEFAULT_SETTINGS } from '../../../core/settings/defaultSettings';
import {
	addBatchHistoryEntry,
	patchBatchState,
	resetBatchStore,
	setBatchRecipeOptions,
} from '../../../core/store/batchStore';
import { t } from '../../../shared/locales/helpers';
import { PROVIDER_LABELS } from '../../../shared/types/settings.types';
import { resetBatchWatchStore } from '../../../core/store/batchWatchStore';
import {
	resetEntitlementState,
	setEntitlementState,
} from '../../../core/store/entitlementStore';
import { syncSettingsStore } from '../../../core/store/settingsStore';
import type { BatchQueueItem } from '../../../shared/types/batch.types';
import BatchStudioPanel from '../ui/BatchStudioPanel.svelte';

function makeFile(path: string, size = 300): TFile {
	const name = path.split('/').pop() ?? path;
	const basename = name.replace(/\.md$/i, '');
	return Object.assign(new TFile(), {
		path,
		name,
		basename,
		extension: 'md',
		stat: { ctime: 0, mtime: 0, size },
	});
}

function makeQueueItem(
	path: string,
	status: BatchQueueItem['status'],
	overrides: Partial<BatchQueueItem> = {},
): BatchQueueItem {
	const basename = path.split('/').pop()?.replace(/\.md$/i, '') ?? path;
	return {
		path,
		basename,
		status,
		selected: status === 'staged',
		proposed:
			status === 'staged' || status === 'applied'
				? {
						kind: 'frontmatter',
						beforeTags: [],
						afterTags: ['auto'],
						summaryText: '+1 tags',
					}
				: undefined,
		...overrides,
	};
}

function createMockPlugin(files: TFile[]): LuminaPlugin {
	const fileMap: Record<string, TFile> = {};
	for (const f of files) {
		fileMap[f.path] = f;
	}

	const mockApp = {
		vault: {
			configDir: '.obsidian',
			getMarkdownFiles: () => files,
			getAllLoadedFiles: () => files,
			getAbstractFileByPath: (p: string) => fileMap[p] ?? null,
			read: vi.fn(
				async () =>
					'충분한 길이의 테스트 마크다운 문서입니다. 최소 본문 글자 수 기준인 50자를 여유 있게 넘기기 위한 기본 본문 텍스트입니다.',
			),
			modify: vi.fn(async () => undefined),
			on: vi.fn(() => ({})),
			offref: vi.fn(),
		},
		metadataCache: {
			resolvedLinks: {},
			getFileCache: () => ({ frontmatter: {} }),
			on: vi.fn(() => ({})),
			offref: vi.fn(),
		},
		fileManager: {
			processFrontMatter: vi.fn(async () => undefined),
			renameFile: vi.fn(async () => undefined),
		},
		workspace: {
			openLinkText: vi.fn(),
		},
	} as unknown as App;

	const settings = JSON.parse(JSON.stringify(DEFAULT_SETTINGS)) as typeof DEFAULT_SETTINGS;
	settings.connections.providers = [
		{
			id: 'openai-1',
			type: 'openai',
			credential: 'sk-test',
			availableModels: ['gpt-4o-mini'],
			isVerified: true,
		},
	];
	syncSettingsStore(settings);

	return {
		app: mockApp,
		settings,
		saveSettings: vi.fn(async () => undefined),
	} as unknown as LuminaPlugin;
}

describe('BatchStudioPanel Phase 2 UI 테스트 (TGT-09, APP-07, APP-12, APP-13)', () => {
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

	it('TGT-09: 대상 노트가 0건일 때 시작 버튼과 샘플 테스트 버튼이 비활성화된다', async () => {
		const mockPlugin = createMockPlugin([]);

		const component = mount(BatchStudioPanel, {
			target: container,
			props: { plugin: mockPlugin },
		});
		flushSync();

		const startBtn = container.querySelector('.lumina-batch-start-btn') as HTMLButtonElement;
		expect(startBtn).not.toBeNull();
		expect(startBtn.disabled).toBe(true);

		const sampleSelect = container.querySelector(
			'.lumina-batch-sample-box__controls select',
		) as HTMLSelectElement;
		const sampleBtn = container.querySelector(
			'.lumina-batch-sample-box__controls button',
		) as HTMLButtonElement;
		expect(sampleSelect.disabled).toBe(true);
		expect(sampleBtn.disabled).toBe(true);

		await unmount(component);
	});

	it('APP-07: 5종 큐 필터 탭의 건수가 정확히 일치하며 탭 전환 시 해당 상태 항목만 표시한다', async () => {
		const files = [
			makeFile('Notes/staged-1.md'),
			makeFile('Notes/staged-2.md'),
			makeFile('Notes/applied-1.md'),
			makeFile('Notes/skipped-1.md'),
			makeFile('Notes/failed-1.md'),
		];
		const mockPlugin = createMockPlugin(files);

		patchBatchState({
			runState: 'completed',
			isConfigCollapsed: true,
			queue: [
				makeQueueItem('Notes/staged-1.md', 'staged'),
				makeQueueItem('Notes/staged-2.md', 'staged'),
				makeQueueItem('Notes/applied-1.md', 'applied'),
				makeQueueItem('Notes/skipped-1.md', 'skipped'),
				makeQueueItem('Notes/failed-1.md', 'failed', { errorMessage: 'HTTP 500' }),
			],
			selectedPath: 'Notes/staged-1.md',
		});

		const component = mount(BatchStudioPanel, {
			target: container,
			props: { plugin: mockPlugin },
		});
		flushSync();

		const filterTabs = Array.from(
			container.querySelectorAll('.lumina-batch-filter-tab'),
		) as HTMLButtonElement[];
		expect(filterTabs).toHaveLength(5);

		// 순서: all(5), staged(2), applied(1), skipped(1), failed(1)
		const tabCounts = filterTabs.map((btn) =>
			Number(btn.querySelector('.lumina-batch-filter-tab__cnt')?.textContent?.trim()),
		);
		expect(tabCounts).toEqual([5, 2, 1, 1, 1]);

		// 초기 all 탭 -> 5개 표시
		expect(container.querySelectorAll('.lumina-batch-queue-item')).toHaveLength(5);

		// staged 탭 클릭 -> 2개 표시
		filterTabs[1].click();
		flushSync();
		expect(container.querySelectorAll('.lumina-batch-queue-item')).toHaveLength(2);

		// applied 탭 클릭 -> 1개 표시
		filterTabs[2].click();
		flushSync();
		expect(container.querySelectorAll('.lumina-batch-queue-item')).toHaveLength(1);

		// skipped 탭 클릭 -> 1개 표시
		filterTabs[3].click();
		flushSync();
		expect(container.querySelectorAll('.lumina-batch-queue-item')).toHaveLength(1);

		// failed 탭 클릭 -> 1개 표시
		filterTabs[4].click();
		flushSync();
		expect(container.querySelectorAll('.lumina-batch-queue-item')).toHaveLength(1);

		await unmount(component);
	});

	it('APP-12/APP-13: 히스토리 탭에서 manual·watch·orphan 라벨을 구분하고 롤백 인라인 확인 및 취소·실행을 처리한다', async () => {
		const f1 = makeFile('Notes/manual.md');
		const mockPlugin = createMockPlugin([f1]);

		addBatchHistoryEntry({
			id: 'hist-manual',
			timestamp: Date.now() - 3000,
			recipeId: 'frontmatter',
			appliedCount: 1,
			rolledBack: false,
			source: 'manual',
			snapshots: [{ path: 'Notes/manual.md', originalRawContent: '원본 내용' }],
		});
		addBatchHistoryEntry({
			id: 'hist-watch',
			timestamp: Date.now() - 2000,
			recipeId: 'frontmatter',
			appliedCount: 1,
			rolledBack: false,
			source: 'watch',
			ruleName: 'Inbox Rule',
			snapshots: [{ path: '00_Inbox/item.md', originalRawContent: '인박스 원본' }],
		});
		addBatchHistoryEntry({
			id: 'hist-orphan',
			timestamp: Date.now() - 1000,
			recipeId: 'autolink',
			appliedCount: 1,
			rolledBack: false,
			source: 'orphan',
			actionLabel: 'Archive 1 orphan',
			snapshots: [{ path: 'Orphan/old.md', originalRawContent: '고아 원본' }],
		});

		patchBatchState({ activeMainTab: 'history' });

		const component = mount(BatchStudioPanel, {
			target: container,
			props: { plugin: mockPlugin },
		});
		flushSync();

		const cards = Array.from(container.querySelectorAll('.lumina-batch-history-card'));
		expect(cards).toHaveLength(3);

		// addBatchHistoryEntry는 최신 항목을 앞에 추가하므로 [orphan, watch, manual] 순
		const orphanCardText = cards[0].querySelector('.lumina-batch-history-card__title')?.textContent ?? '';
		const watchCardText = cards[1].querySelector('.lumina-batch-history-card__title')?.textContent ?? '';
		const manualCardBadges = cards[2].querySelectorAll('.lumina-batch-queue-item__badge.is-pro');

		expect(orphanCardText).toContain('Archive 1 orphan');
		expect(cards[0].querySelector('.lumina-batch-queue-item__badge.is-pro')).not.toBeNull();
		expect(watchCardText).toContain('Inbox Rule');
		expect(cards[1].querySelector('.lumina-batch-queue-item__badge.is-pro')).not.toBeNull();
		// manual 항목은 watch/orphan 전용 배지가 없어야 함
		expect(manualCardBadges).toHaveLength(0);

		// APP-12: manual 카드의 롤백 버튼 클릭 -> 즉시 실행하지 않고 인라인 확인 경고 표시
		const rollbackTriggerBtn = cards[2].querySelector('.lumina-batch-btn') as HTMLButtonElement;
		expect(rollbackTriggerBtn).not.toBeNull();
		rollbackTriggerBtn.click();
		flushSync();

		const confirmInline = cards[2].querySelector('.lumina-batch-confirm-inline');
		expect(confirmInline).not.toBeNull();
		expect(mockPlugin.app.vault.modify).not.toHaveBeenCalled();

		// 취소 클릭 -> 인라인 확인 닫히고 modify 미호출
		const cancelBtn = confirmInline?.querySelector('button:not(.mod-warning)') as HTMLButtonElement;
		cancelBtn.click();
		flushSync();
		expect(cards[2].querySelector('.lumina-batch-confirm-inline')).toBeNull();
		expect(mockPlugin.app.vault.modify).not.toHaveBeenCalled();

		// 다시 롤백 클릭 후 확인(mod-warning) 클릭 -> vault.modify 호출로 복원
		(cards[2].querySelector('.lumina-batch-btn') as HTMLButtonElement).click();
		flushSync();
		const confirmBtn = cards[2].querySelector(
			'.lumina-batch-confirm-inline button.mod-warning',
		) as HTMLButtonElement;
		confirmBtn.click();

		await vi.waitFor(() => {
			expect(mockPlugin.app.vault.modify).toHaveBeenCalledWith(f1, '원본 내용');
		});

		await unmount(component);
	});

	it('데스크탑에서는 모바일 뒤로가기 바/클래스가 비활성이고, 폰 환경에서는 큐 목록↔상세 검수 전환이 동작한다', async () => {
		const files = [makeFile('Notes/a.md'), makeFile('Notes/b.md')];
		const mockPlugin = createMockPlugin(files);

		patchBatchState({
			runState: 'completed',
			isConfigCollapsed: true,
			queue: [
				makeQueueItem('Notes/a.md', 'staged'),
				makeQueueItem('Notes/b.md', 'staged'),
			],
			selectedPath: 'Notes/a.md',
		});

		// 1) 데스크탑: 모바일 전용 DOM/클래스 미적용
		const desktopComponent = mount(BatchStudioPanel, {
			target: container,
			props: { plugin: mockPlugin },
		});
		flushSync();

		expect(container.querySelector('.lumina-batch-mobile-backbar')).toBeNull();
		const desktopWorkbench = container.querySelector('.lumina-batch-workbench');
		expect(desktopWorkbench?.classList.contains('is-mobile-list')).toBe(false);
		expect(desktopWorkbench?.classList.contains('is-mobile-detail')).toBe(false);
		await unmount(desktopComponent);

		// 2) 폰 환경: 목록에서 시작 -> 큐 항목 클릭 시 상세로 전환 -> 뒤로가기 시 목록 복귀
		const origIsMobile = Platform.isMobile;
		const origIsPhone = Platform.isPhone;
		Platform.isMobile = true;
		Platform.isPhone = true;

		let mobileComponent: Record<string, unknown> | null = null;
		try {
			mobileComponent = mount(BatchStudioPanel, {
				target: container,
				props: { plugin: mockPlugin },
			});
			flushSync();

			const mobileWorkbench = container.querySelector('.lumina-batch-workbench');
			expect(mobileWorkbench?.classList.contains('is-mobile-list')).toBe(true);
			expect(mobileWorkbench?.classList.contains('is-mobile-detail')).toBe(false);

			const queueItem = container.querySelector('.lumina-batch-queue-item') as HTMLElement;
			expect(queueItem).not.toBeNull();
			queueItem.click();
			flushSync();

			expect(mobileWorkbench?.classList.contains('is-mobile-detail')).toBe(true);
			const backBtn = container.querySelector('.lumina-batch-mobile-backbar button') as HTMLButtonElement;
			expect(backBtn).not.toBeNull();

			backBtn.click();
			flushSync();
			expect(mobileWorkbench?.classList.contains('is-mobile-list')).toBe(true);
			expect(mobileWorkbench?.classList.contains('is-mobile-detail')).toBe(false);
		} finally {
			if (mobileComponent) {
				await unmount(mobileComponent);
			}
			Platform.isMobile = origIsMobile;
			Platform.isPhone = origIsPhone;
		}
	});

	it('레시피별 스마트 건너뛰기 체크박스 문구·노출 조건과 고아 필터 라벨·샘플 미리보기 안내를 올바르게 표시한다', async () => {
		const mockPlugin = createMockPlugin([makeFile('Notes/sample.md')]);
		const component = mount(BatchStudioPanel, {
			target: container,
			props: { plugin: mockPlugin },
		});
		flushSync();

		const targetCard = () => container.querySelector('.lumina-batch-card');

		// 기본(frontmatter + empty-only)에서는 프론트매터 건너뛰기 문구 노출 + 고아 필터 라벨·샘플 안내 노출
		expect(targetCard()?.querySelector('.lumina-batch-skip-existing-row')?.textContent).toContain(
			t('batchStudio.target.skipExistingFm'),
		);
		expect(targetCard()?.querySelector('.lumina-batch-row-label')?.textContent?.trim()).toBe(
			t('batchStudio.target.orphanFilterLabel'),
		);
		expect(container.querySelector('.lumina-batch-sample-hint')?.textContent?.trim()).toBe(
			t('batchStudio.sample.previewOnlyHint'),
		);

		// frontmatter + overwrite 모드에서는 무효한 건너뛰기 체크박스 숨김
		setBatchRecipeOptions({ fmMergeMode: 'overwrite' });
		flushSync();
		expect(targetCard()?.querySelector('.lumina-batch-skip-existing-row')).toBeNull();

		// custom-prompt + append 모드에서는 숨김, frontmatter-key 모드에서는 다시 노출
		patchBatchState({ activeRecipeId: 'custom-prompt' });
		setBatchRecipeOptions({ customOutputMode: 'append' });
		flushSync();
		expect(targetCard()?.querySelector('.lumina-batch-skip-existing-row')).toBeNull();

		setBatchRecipeOptions({ customOutputMode: 'frontmatter-key' });
		flushSync();
		expect(targetCard()?.querySelector('.lumina-batch-skip-existing-row')?.textContent).toContain(
			t('batchStudio.target.skipExistingFm'),
		);

		// folder-move(fixed) 모드에서는 폴더 전용 문구 노출
		patchBatchState({ activeRecipeId: 'folder-move' });
		flushSync();
		expect(targetCard()?.querySelector('.lumina-batch-skip-existing-row')?.textContent).toContain(
			t('batchStudio.target.skipExistingFolder'),
		);

		await unmount(component);
	});

	it('자동 모델 옵션에 실제 해석된 모델명을 표시하고, 모델 미설정 시 안내 배너와 연결 설정 버튼을 노출한다', async () => {
		const mockPlugin = createMockPlugin([makeFile('Notes/sample.md')]);
		const navigateTo = vi.fn();
		const open = vi.fn();
		const openTabById = vi.fn();
		(mockPlugin as unknown as { settingTab: { navigateTo: typeof navigateTo } }).settingTab = {
			navigateTo,
		};
		(mockPlugin as unknown as { manifest: { id: string } }).manifest = { id: 'lumina' };
		(mockPlugin.app as unknown as { setting: { open: typeof open; openTabById: typeof openTabById } }).setting = {
			open,
			openTabById,
		};

		const component = mount(BatchStudioPanel, {
			target: container,
			props: { plugin: mockPlugin },
		});
		flushSync();

		const modelSelect = container.querySelector('#lumina-batch-model-select') as HTMLSelectElement | null;
		expect(modelSelect).not.toBeNull();
		const autoOption = modelSelect?.querySelector('option[value=""]');
		expect(autoOption?.textContent).toContain(t('batchStudio.options.modelAutoTask'));
		expect(autoOption?.textContent).toContain(`[${PROVIDER_LABELS.openai}] gpt-4o-mini`);
		expect(container.querySelector('.lumina-batch-no-model-banner')).toBeNull();

		// Task 모델이 지정되면 자동 옵션에 Task 모델이 반영됨
		mockPlugin.settings.connections.providers = [
			...mockPlugin.settings.connections.providers,
			{
				id: 'anthropic-1',
				type: 'anthropic',
				credential: 'sk-ant',
				availableModels: ['claude-sonnet-4'],
				isVerified: true,
			},
		];
		mockPlugin.settings.connections.taskProviderId = 'anthropic-1';
		mockPlugin.settings.connections.taskModelId = 'claude-sonnet-4';
		syncSettingsStore(mockPlugin.settings);
		flushSync();

		expect(autoOption?.textContent).toContain(`[${PROVIDER_LABELS.anthropic}] claude-sonnet-4`);

		// 검증된 프로바이더가 없으면 기본 문구로 복귀하고 안내 배너·연결 설정 버튼 표시
		mockPlugin.settings.connections.providers = [];
		mockPlugin.settings.connections.taskProviderId = '';
		mockPlugin.settings.connections.taskModelId = '';
		syncSettingsStore(mockPlugin.settings);
		flushSync();

		expect(autoOption?.textContent?.trim()).toBe(t('batchStudio.options.modelAutoTask'));
		const banner = container.querySelector('.lumina-batch-no-model-banner');
		expect(banner?.textContent).toContain(t('batchStudio.options.noModelConfigured'));
		const settingsBtn = banner?.querySelector('button') as HTMLButtonElement | null;
		expect(settingsBtn).not.toBeNull();
		settingsBtn?.click();
		expect(navigateTo).toHaveBeenCalledWith('connections');
		expect(open).toHaveBeenCalledTimes(1);
		expect(openTabById).toHaveBeenCalledWith('lumina');

		await unmount(component);
	});

	it('미검수 staged 항목 존재 시 배치 시작 클릭은 인라인 확인을 요구하고 실행 중 이동 규칙 칩 삭제 버튼은 비활성화된다', async () => {
		const files = [makeFile('Notes/a.md')];
		const mockPlugin = createMockPlugin(files);

		patchBatchState({
			runState: 'completed',
			activeRecipeId: 'folder-move',
			isConfigCollapsed: false,
			queue: [makeQueueItem('Notes/a.md', 'staged')],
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
				moveConfig: {
					mode: 'by-tag',
					fixedTargetFolder: '',
					tagMappings: [{ tag: 'work', targetFolder: 'Work' }],
					aiCandidateFolders: [],
					fallbackFolder: '',
					conflictPolicy: 'rename-suffix',
					createFolderIfMissing: true,
				},
			},
		});

		const component = mount(BatchStudioPanel, {
			target: container,
			props: { plugin: mockPlugin },
		});
		flushSync();

		// 1) 미검수 staged 존재 -> 시작 버튼 클릭 시 인라인 확인 노출
		const startBtn = container.querySelector('.lumina-batch-start-btn') as HTMLButtonElement;
		startBtn.click();
		flushSync();
		expect(container.querySelector('.lumina-batch-confirm-inline')).not.toBeNull();
		const cancelBtn = container.querySelector(
			'.lumina-batch-confirm-inline button:not(.mod-warning)',
		) as HTMLButtonElement;
		cancelBtn.click();
		flushSync();
		expect(container.querySelector('.lumina-batch-confirm-inline')).toBeNull();

		// 2) 실행 중 이동 규칙 태그 매핑 칩 × 버튼 비활성화 확인
		patchBatchState({ runState: 'running' });
		flushSync();
		const chipRemoveBtns = Array.from(
			container.querySelectorAll('.lumina-batch-options-group .lumina-batch-tag-remove'),
		) as HTMLButtonElement[];
		expect(chipRemoveBtns.length).toBeGreaterThan(0);
		expect(chipRemoveBtns.every((b) => b.disabled)).toBe(true);

		await unmount(component);
	});

	it('실행 중에는 레시피 탭·대상 노트 컨트롤·체크박스 라벨·샘플 선택 드롭다운이 모두 비활성화 상태를 표시한다', async () => {
		const mockPlugin = createMockPlugin([makeFile('Notes/a.md')]);
		patchBatchState({
			activeRecipeId: 'frontmatter',
			runState: 'running',
			isConfigCollapsed: false,
		});

		const component = mount(BatchStudioPanel, {
			target: container,
			props: { plugin: mockPlugin },
		});
		flushSync();

		const recipeTabs = Array.from(
			container.querySelectorAll('.lumina-batch-recipe-tab'),
		) as HTMLButtonElement[];
		expect(recipeTabs.length).toBeGreaterThan(0);
		expect(recipeTabs.every((btn) => btn.disabled)).toBe(true);

		const segmentedGroups = Array.from(
			container.querySelectorAll('.lumina-batch-segmented[role="radiogroup"]'),
		);
		expect(segmentedGroups.length).toBe(2);
		expect(segmentedGroups.every((group) => group.classList.contains('is-disabled'))).toBe(true);

		const segmentedBtns = Array.from(
			container.querySelectorAll('.lumina-batch-segmented button[role="radio"]'),
		) as HTMLButtonElement[];
		expect(segmentedBtns.length).toBe(5);
		expect(segmentedBtns.every((btn) => btn.disabled)).toBe(true);
		expect(segmentedBtns.filter((btn) => btn.getAttribute('aria-checked') === 'true').length).toBe(2);

		const checkboxLabels = Array.from(
			container.querySelectorAll('.lumina-batch-checkbox-row'),
		);
		expect(checkboxLabels.length).toBeGreaterThan(0);
		expect(checkboxLabels.every((el) => el.classList.contains('is-disabled'))).toBe(true);

		const inlineNumLabel = container.querySelector('.lumina-batch-inline-num');
		expect(inlineNumLabel?.classList.contains('is-disabled')).toBe(true);

		const sampleSelect = container.querySelector(
			'.lumina-batch-sample-box__controls select',
		) as HTMLSelectElement;
		const sampleBtn = container.querySelector(
			'.lumina-batch-sample-box__controls button',
		) as HTMLButtonElement;
		expect(sampleSelect.disabled).toBe(true);
		expect(sampleBtn.disabled).toBe(true);

		const startBtn = container.querySelector('.lumina-batch-start-btn') as HTMLButtonElement;
		expect(startBtn.disabled).toBe(true);

		await unmount(component);
	});

	it('MCP queued 대기 큐 실행 버튼·인스펙터 상태 문구·거절됨 탭 자동 복귀·비활성 탭 단축키 가드가 동작한다', async () => {
		const f1 = makeFile('Notes/a.md');
		const f2 = makeFile('Notes/b.md');
		const mockPlugin = createMockPlugin([f1, f2]);

		patchBatchState({
			activeMainTab: 'workspace',
			activeRecipeId: 'frontmatter',
			runState: 'idle',
			queue: [
				makeQueueItem('Notes/a.md', 'queued'),
				makeQueueItem('Notes/b.md', 'running'),
				makeQueueItem('Notes/c.md', 'skipped', { skipReason: 'too-short' }),
				makeQueueItem('Notes/d.md', 'skipped', { cancelledByUser: true }),
			],
			selectedPath: 'Notes/a.md',
		});

		const component = mount(BatchStudioPanel, {
			target: container,
			props: { plugin: mockPlugin },
		});
		flushSync();

		// 1) runState=idle && queued > 0 일 때 등록된 큐 실행 버튼 노출
		expect(container.textContent).toContain(t('batchStudio.execution.runQueuedBtn', { count: 1 }));
		expect(container.textContent).toContain(t('batchStudio.inspector.queuedHint'));

		// 2) running / skipped(too-short) / skipped(cancelledByUser) 인스펙터 안내 확인
		patchBatchState({ selectedPath: 'Notes/b.md' });
		flushSync();
		expect(container.textContent).toContain(t('batchStudio.inspector.runningHint'));

		patchBatchState({ selectedPath: 'Notes/c.md' });
		flushSync();
		expect(container.textContent).toContain(t('batchStudio.inspector.skipReasonTooShort'));

		patchBatchState({ selectedPath: 'Notes/d.md' });
		flushSync();
		expect(container.textContent).toContain(t('batchStudio.inspector.cancelledHint'));

		// 3) rejected 필터 탭 노출 및 마지막 항목 거절 취소 시 탭 자동 복귀
		patchBatchState({
			runState: 'completed',
			queueFilter: 'rejected',
			queue: [
				makeQueueItem('Notes/a.md', 'rejected', {
					proposed: { kind: 'frontmatter', beforeTags: [], afterTags: ['auto'] },
				}),
				makeQueueItem('Notes/b.md', 'staged'),
			],
			selectedPath: 'Notes/a.md',
		});
		flushSync();
		expect(container.textContent).toContain(t('batchStudio.queue.tabRejected'));

		const undoRejectBtn = Array.from(container.querySelectorAll('button')).find((b) =>
			b.textContent?.includes(t('batchStudio.inspector.undoRejectBtn')),
		) as HTMLButtonElement;
		expect(undoRejectBtn).toBeDefined();
		undoRejectBtn.click();
		flushSync();
		expect(container.querySelector('.lumina-batch-filter-tab.is-active')?.textContent).toContain(
			t('batchStudio.queue.tabStaged'),
		);

		// 4) 비활성 탭(history)에서 Cmd/Ctrl+Enter는 작업 공간 파일을 수정하지 않음
		patchBatchState({
			activeMainTab: 'history',
			selectedPath: 'Notes/b.md',
		});
		flushSync();
		const rootEl = container.querySelector('.lumina-batch-studio') as HTMLElement;
		rootEl.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', metaKey: true, bubbles: true }));
		flushSync();
		expect(mockPlugin.app.fileManager.processFrontMatter).not.toHaveBeenCalled();

		await unmount(component);
	});

	it('태그 입력값 초기화·빈 폴더 스코프 안내·샘플 드롭다운 폴백·무료 2단계 버튼 문구 일치·롤백 로딩 상태를 보장한다', async () => {
		setEntitlementState({
			tier: 'free',
			status: 'inactive',
			enabledFeatures: new Set(),
		});
		const files = Array.from({ length: 7 }, (_, i) => makeFile(`Notes/note-${i + 1}.md`));
		const mockPlugin = createMockPlugin(files);

		let resolveRead!: (v: string) => void;
		vi.mocked(mockPlugin.app.vault.read).mockImplementation(
			() =>
				new Promise<string>((resolve) => {
					resolveRead = resolve;
				}),
		);

		patchBatchState({
			activeMainTab: 'workspace',
			activeRecipeId: 'frontmatter',
			isConfigCollapsed: false,
			runState: 'completed',
			sampleFilePath: 'Removed/missing.md',
			queue: [
				makeQueueItem('Notes/note-1.md', 'staged'),
				makeQueueItem('Notes/note-2.md', 'staged'),
			],
			selectedPath: 'Notes/note-1.md',
			activeRunHistoryId: 'hist-rb-1',
		});
		addBatchHistoryEntry({
			id: 'hist-rb-1',
			timestamp: Date.now(),
			recipeId: 'frontmatter',
			appliedCount: 1,
			rolledBack: false,
			snapshots: [{ path: 'Notes/note-1.md', originalRawContent: 'old' }],
		});

		const component = mount(BatchStudioPanel, {
			target: container,
			props: { plugin: mockPlugin },
		});
		flushSync();

		// 1) 샘플 드롭다운이 목록 외 값 대신 첫 항목으로 폴백
		const sampleSelect = container.querySelector(
			'.lumina-batch-sample-box__controls select',
		) as HTMLSelectElement;
		expect(sampleSelect.value).toBe('Notes/note-1.md');

		// 2) 무료 티어 덮어쓰기 2단계 확인 버튼 문구가 1차 버튼과 일치
		const expectedFreeLabel = t('batchStudio.execution.startBtnFreeLimited', {
			free: 5,
			locked: 2,
		});
		const startBtn = container.querySelector('.lumina-batch-start-btn') as HTMLButtonElement;
		expect(startBtn.textContent?.trim()).toContain(expectedFreeLabel);
		startBtn.click();
		flushSync();
		const confirmBtn = container.querySelector(
			'.lumina-batch-confirm-inline .mod-warning',
		) as HTMLButtonElement;
		expect(confirmBtn.textContent?.trim()).toBe(expectedFreeLabel);
		const cancelOverwriteBtn = container.querySelector(
			'.lumina-batch-confirm-inline button:not(.mod-warning)',
		) as HTMLButtonElement;
		cancelOverwriteBtn.click();
		flushSync();

		// 3) 태그 입력 중 다른 노트로 전환하면 newTagInput 초기화
		const tagInput = container.querySelector('.lumina-batch-tag-add input') as HTMLInputElement;
		tagInput.value = 'draft-tag';
		tagInput.dispatchEvent(new Event('input', { bubbles: true }));
		flushSync();
		expect(tagInput.value).toBe('draft-tag');
		patchBatchState({ selectedPath: 'Notes/note-2.md' });
		flushSync();
		const tagInputAfter = container.querySelector('.lumina-batch-tag-add input') as HTMLInputElement;
		expect(tagInputAfter.value).toBe('');

		// 4) 특정 폴더 모드에서 폴더를 비우면 안내 문구 표시 & 시작 버튼 비활성화
		patchBatchState({
			scopeConfig: {
				scopeMode: 'folder',
				folderPath: '',
				tagFilter: '',
				skipIfAlreadyHasTarget: true,
				minContentLength: 50,
				orphanFilter: 'all',
			},
		});
		flushSync();
		expect(container.textContent).toContain(t('batchStudio.target.folderRequiredHint'));
		const startBtnAfterEmptyFolder = container.querySelector('.lumina-batch-start-btn') as HTMLButtonElement;
		expect(startBtnAfterEmptyFolder.disabled).toBe(true);

		// 5) 진행 바 롤백 실행 중 rollingBackBtn 비활성화 표시
		const rbTrigger = Array.from(
			container.querySelectorAll('.lumina-batch-progress-bar-wrap button'),
		).find((b) => b.textContent?.includes(t('batchStudio.history.rollbackBtn'))) as HTMLButtonElement;
		rbTrigger.click();
		flushSync();
		const rbConfirm = container.querySelector(
			'.lumina-batch-progress-bar-wrap .mod-warning',
		) as HTMLButtonElement;
		rbConfirm.click();
		flushSync();
		expect(container.textContent).toContain(t('batchStudio.history.rollingBackBtn'));
		const rollingBtn = Array.from(
			container.querySelectorAll('.lumina-batch-progress-bar-wrap button'),
		).find((b) => b.textContent?.includes(t('batchStudio.history.rollingBackBtn'))) as HTMLButtonElement;
		expect(rollingBtn.disabled).toBe(true);
		resolveRead?.('done');
		await new Promise((r) => setTimeout(r, 0));

		await unmount(component);
	});

	it('레시피 토글 그룹(A안) 접근성·실행 레시피 배지·접힘 요약바 일치 및 결과 닫기 동작을 검증한다', async () => {
		const files = [makeFile('Notes/a.md'), makeFile('Notes/b.md')];
		const mockPlugin = createMockPlugin(files);

		patchBatchState({
			activeMainTab: 'workspace',
			activeRecipeId: 'frontmatter',
			activeRunRecipeId: 'frontmatter',
			runState: 'completed',
			isConfigCollapsed: true,
			queue: [
				makeQueueItem('Notes/a.md', 'applied'),
				makeQueueItem('Notes/b.md', 'skipped', { cancelledByUser: true }),
			],
			selectedPath: 'Notes/a.md',
		});

		const component = mount(BatchStudioPanel, {
			target: container,
			props: { plugin: mockPlugin },
		});
		flushSync();

		// 1) 레시피 바는 radiogroup/radio 역할을 가지며 기존 .lumina-batch-recipe-tab 5개를 유지
		const recipeGroup = container.querySelector('.lumina-batch-recipes[role="radiogroup"]');
		expect(recipeGroup).not.toBeNull();
		const recipeBtns = Array.from(
			container.querySelectorAll('.lumina-batch-recipe-tab[role="radio"]'),
		) as HTMLButtonElement[];
		expect(recipeBtns).toHaveLength(5);
		expect(recipeBtns[0].getAttribute('aria-checked')).toBe('true');
		expect(recipeBtns[1].getAttribute('aria-checked')).toBe('false');

		// 초기에는 상단·하단 레시피가 동일하므로 배지에 is-different 없음
		const badgeBefore = container.querySelector('.lumina-batch-run-recipe-badge');
		expect(badgeBefore?.textContent).toContain(t('batchStudio.recipes.frontmatter'));
		expect(badgeBefore?.classList.contains('is-different')).toBe(false);

		// 2) 중단된 큐가 남은 상태에서 상단 레시피를 자동 위키링크로 전환
		recipeBtns[1].click();
		flushSync();
		expect(recipeBtns[1].getAttribute('aria-checked')).toBe('true');

		const badgeAfter = container.querySelector('.lumina-batch-run-recipe-badge');
		expect(badgeAfter?.textContent).toContain(t('batchStudio.recipes.frontmatter'));
		expect(badgeAfter?.classList.contains('is-different')).toBe(true);

		// 설정을 접으면 상단 접힘 요약바는 현재 선택된 레시피(자동 위키링크)·매칭 건수를 표시하고,
		// 하단 실행 레시피 배지는 기존 큐 출처(프론트매터)와 is-different를 유지한다.
		patchBatchState({ isConfigCollapsed: true });
		flushSync();
		const collapsedText = container.querySelector('.lumina-batch-collapsed-bar__summary')?.textContent ?? '';
		expect(collapsedText).toContain(t('batchStudio.recipes.autolink'));
		expect(collapsedText).not.toContain(t('batchStudio.recipes.frontmatter'));
		expect(
			container.querySelector('.lumina-batch-run-recipe-badge')?.classList.contains('is-different'),
		).toBe(true);

		// 3) isApplying 중에는 결과 닫기 버튼 비활성화
		patchBatchState({ isApplying: true });
		flushSync();
		const clearBtnDisabled = container.querySelector('.lumina-batch-clear-results-btn') as HTMLButtonElement;
		expect(clearBtnDisabled).not.toBeNull();
		expect(clearBtnDisabled.disabled).toBe(true);

		// 4) 중단 항목(cancelled)이 남아 있을 때 결과 닫기 클릭 -> 인라인 확인 -> 취소 시 유지 / 확인 시 닫힘
		patchBatchState({ isApplying: false });
		flushSync();
		const clearBtn = container.querySelector('.lumina-batch-clear-results-btn') as HTMLButtonElement;
		clearBtn.click();
		flushSync();
		const confirmWrap = container.querySelector('.lumina-batch-progress-bar-wrap .lumina-batch-confirm-inline');
		expect(confirmWrap).not.toBeNull();
		expect(confirmWrap?.textContent).toContain(
			t('batchStudio.execution.confirmClearResults', { count: 1 }),
		);

		// 취소 클릭 -> 큐 유지
		(confirmWrap?.querySelector('button:not(.mod-warning)') as HTMLButtonElement).click();
		flushSync();
		expect(container.querySelector('.lumina-batch-workbench')).not.toBeNull();

		// 다시 결과 닫기 -> 확인 클릭 -> 하단 영역 닫힘 및 설정 자동 펼침
		(container.querySelector('.lumina-batch-clear-results-btn') as HTMLButtonElement).click();
		flushSync();
		(container.querySelector('.lumina-batch-progress-bar-wrap .mod-warning') as HTMLButtonElement).click();
		flushSync();
		expect(container.querySelector('.lumina-batch-workbench')).toBeNull();
		expect(container.querySelector('.lumina-batch-setup-grid')).not.toBeNull();

		// 5) staged/cancelled가 0건인 완료 큐는 확인 없이 클릭 즉시 닫힘
		patchBatchState({
			runState: 'completed',
			activeRunRecipeId: 'autolink',
			isConfigCollapsed: true,
			queue: [makeQueueItem('Notes/a.md', 'applied')],
		});
		flushSync();
		expect(container.querySelector('.lumina-batch-workbench')).not.toBeNull();
		(container.querySelector('.lumina-batch-clear-results-btn') as HTMLButtonElement).click();
		flushSync();
		expect(container.querySelector('.lumina-batch-workbench')).toBeNull();

		await unmount(component);
	});

	it('BatchTargetFilterStep: 대상 목록 보기 토글로 실시간 매칭 노트를 펼쳐 클릭해 열 수 있고 건강검진 제외 규칙 토글이 동작한다', async () => {
		const files = [makeFile('Notes/Alpha.md', 200), makeFile('Drafts/SkipMe.md', 200)];
		const mockPlugin = createMockPlugin(files);
		const openLinkText = vi.fn().mockResolvedValue(undefined);
		mockPlugin.app.workspace.openLinkText = openLinkText;
		mockPlugin.settings.orphanNotes = {
			...(DEFAULT_SETTINGS.orphanNotes ?? {
				mode: 'no-backlinks',
				gracePeriodDays: 7,
				includeCanvasRefs: true,
				archiveFolder: 'Archive/Orphans',
				ignoredPaths: [],
				ignoredFolders: [],
				ignoredTags: [],
			}),
			ignoredFolders: ['Drafts'],
			ignoredTags: ['moc'],
		};

		patchBatchState({
			activeMainTab: 'workspace',
			activeRecipeId: 'frontmatter',
			isConfigCollapsed: false,
			scopeConfig: {
				scopeMode: 'vault',
				folderPath: '',
				tagFilter: '',
				skipIfAlreadyHasTarget: false,
				minContentLength: 0,
				orphanFilter: 'all',
				applyHealthIgnoreRules: true,
			},
		});

		const component = mount(BatchStudioPanel, {
			target: container,
			props: { plugin: mockPlugin },
		});
		flushSync();

		// 건강검진 제외 폴더(Templates)가 적용되어 Alpha.md 1개만 매칭됨
		const toggleBtn = container.querySelector<HTMLButtonElement>('.lumina-batch-target-list-toggle')!;
		expect(toggleBtn).not.toBeNull();
		expect(toggleBtn.textContent).toContain('(1)');
		expect(container.querySelector('.lumina-batch-target-list')).toBeNull();

		// 목록 펼치기 후 행 자체 클릭은 무시되고, 파일명 링크 버튼 클릭 시에만 openLinkText 호출
		toggleBtn.click();
		flushSync();
		const listItems = container.querySelectorAll<HTMLElement>('.lumina-batch-target-list__item');
		expect(listItems).toHaveLength(1);
		expect(listItems[0].textContent).toContain('Alpha');
		listItems[0].click();
		expect(openLinkText).not.toHaveBeenCalled();

		const fileLinkBtn = listItems[0].querySelector<HTMLButtonElement>('.lumina-batch-target-list__link')!;
		expect(fileLinkBtn).not.toBeNull();
		fileLinkBtn.click();
		await vi.waitFor(() => {
			expect(openLinkText).toHaveBeenCalledWith('Notes/Alpha.md', '', false);
		});

		// 건강검진 제외 규칙이 켜져 있으면 실제 제외 폴더·태그 요약이 표시됨
		const ignoreSummary = container.querySelector('.lumina-batch-health-ignore-summary');
		expect(ignoreSummary).not.toBeNull();
		expect(ignoreSummary?.textContent).toContain('Drafts');
		expect(ignoreSummary?.textContent).toContain('#moc');

		// 건강검진 제외 규칙 체크박스 해제 시 2개로 실시간 갱신되고 제외 요약은 숨겨짐
		const checkboxes = Array.from(
			container.querySelectorAll<HTMLInputElement>('.lumina-batch-checkbox-row input[type="checkbox"]'),
		);
		const healthIgnoreCheckbox = checkboxes.find((cb) =>
			cb.parentElement?.textContent?.includes(t('batchStudio.target.applyHealthIgnoreRules')),
		)!;
		expect(healthIgnoreCheckbox.checked).toBe(true);
		healthIgnoreCheckbox.click();
		flushSync();
		expect(container.querySelectorAll('.lumina-batch-target-list__item')).toHaveLength(2);
		expect(container.querySelector('.lumina-batch-health-ignore-summary')).toBeNull();

		// 완전 고립만 클릭 시 체크박스가 잠기지 않고 자동 체크되며, 사용자가 다시 해제할 수 있음
		const isolatedBtn = Array.from(container.querySelectorAll<HTMLButtonElement>('button[role="radio"]')).find(
			(b) => b.textContent?.includes(t('batchStudio.target.orphanFilterIsolated')),
		)!;
		isolatedBtn.click();
		flushSync();
		expect(healthIgnoreCheckbox.checked).toBe(true);
		expect(healthIgnoreCheckbox.disabled).toBe(false);
		expect(container.querySelectorAll('.lumina-batch-target-list__item')).toHaveLength(1);

		healthIgnoreCheckbox.click();
		flushSync();
		expect(healthIgnoreCheckbox.checked).toBe(false);
		expect(container.querySelectorAll('.lumina-batch-target-list__item')).toHaveLength(2);

		await unmount(component);
	});

	it('큐 유무에 따라 is-empty-queue/has-queue 클래스를 전환하고 자동감시 탭 폴더 목록이 볼트 create 이벤트에 반응한다', async () => {
		const files = [makeFile('Notes/Alpha.md', 200)];
		const mockPlugin = createMockPlugin(files);
		const vaultHandlers = new Map<string, Array<() => void>>();
		vi.mocked(mockPlugin.app.vault.on).mockImplementation(((event: string, cb: () => void) => {
			const list = vaultHandlers.get(event) ?? [];
			list.push(cb);
			vaultHandlers.set(event, list);
			return { event, cb };
		}) as unknown as typeof mockPlugin.app.vault.on);

		patchBatchState({
			activeMainTab: 'workspace',
			isConfigCollapsed: false,
			queue: [],
		});

		const component = mount(BatchStudioPanel, {
			target: container,
			props: { plugin: mockPlugin },
		});
		flushSync();

		// 1) 초기 큐 없음: is-empty-queue 적용, has-queue 미적용
		expect(
			container.querySelector('.lumina-batch-config-section')?.classList.contains('is-empty-queue'),
		).toBe(true);
		expect(
			container.querySelector('.lumina-batch-setup-grid')?.classList.contains('has-queue'),
		).toBe(false);

		// 2) 큐 존재: is-empty-queue 해제, has-queue 적용
		patchBatchState({
			queue: [makeQueueItem('Notes/Alpha.md', 'applied')],
		});
		flushSync();
		expect(
			container.querySelector('.lumina-batch-config-section')?.classList.contains('is-empty-queue'),
		).toBe(false);
		expect(
			container.querySelector('.lumina-batch-setup-grid')?.classList.contains('has-queue'),
		).toBe(true);

		// 3) 자동감시 탭으로 전환 후 볼트 create 이벤트 발생 시 새 폴더가 폴더 선택 목록에 반영됨
		patchBatchState({ activeMainTab: 'watch' });
		flushSync();
		const addRuleBtn = Array.from(container.querySelectorAll('button')).find((b) =>
			b.textContent?.includes(t('batchStudio.watch.addRuleBtn')),
		) as HTMLButtonElement;
		addRuleBtn.click();
		flushSync();

		const srcInput = container.querySelector('#lumina-watch-src') as HTMLInputElement;
		srcInput.focus();
		flushSync();
		expect(container.textContent).not.toContain('NewFolder');

		// 볼트에 새 폴더 노트 추가 및 create 이벤트 발생
		files.push(makeFile('NewFolder/note.md', 200));
		for (const cb of vaultHandlers.get('create') ?? []) {
			cb();
		}
		await new Promise((r) => setTimeout(r, 250));
		flushSync();

		const folderMenuText = Array.from(
			document.body.querySelectorAll('.lumina-folder-select__option'),
		)
			.map((el) => el.textContent?.trim())
			.join(',');
		expect(folderMenuText).toContain('NewFolder');

		await unmount(component);
	});
});
