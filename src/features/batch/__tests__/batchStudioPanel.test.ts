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
			read: vi.fn(async () => '충분한 길이의 테스트 마크다운 문서입니다.'),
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
		expect(targetCard()?.querySelector('.lumina-batch-checkbox-row')?.textContent).toContain(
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
		expect(targetCard()?.querySelector('.lumina-batch-checkbox-row')).toBeNull();

		// custom-prompt + append 모드에서는 숨김, frontmatter-key 모드에서는 다시 노출
		patchBatchState({ activeRecipeId: 'custom-prompt' });
		setBatchRecipeOptions({ customOutputMode: 'append' });
		flushSync();
		expect(targetCard()?.querySelector('.lumina-batch-checkbox-row')).toBeNull();

		setBatchRecipeOptions({ customOutputMode: 'frontmatter-key' });
		flushSync();
		expect(targetCard()?.querySelector('.lumina-batch-checkbox-row')?.textContent).toContain(
			t('batchStudio.target.skipExistingFm'),
		);

		// folder-move(fixed) 모드에서는 폴더 전용 문구 노출
		patchBatchState({ activeRecipeId: 'folder-move' });
		flushSync();
		expect(targetCard()?.querySelector('.lumina-batch-checkbox-row')?.textContent).toContain(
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
});
