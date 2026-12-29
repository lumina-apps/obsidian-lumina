import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { MarkdownRenderer, Platform, TFile, setIcon } from 'obsidian';
import { flushSync, mount, tick, unmount } from 'svelte';
import type LuminaPlugin from '../../../main';
import { DEFAULT_SETTINGS } from '../../../core/settings/defaultSettings';
import { patchDailyState, resetDailyStore, setDailyActiveTab } from '../../../core/store/dailyStore';
import {
	ALL_PRO_FEATURES,
	resetEntitlementState,
	setEntitlementState,
} from '../../../core/store/entitlementStore';
import { syncSettingsStore } from '../../../core/store/settingsStore';
import * as dailyNoteService from '../../../core/vault/dailyNoteService';
import { DAILY_HUB_VIEW_TYPE } from '../../../shared/constants/viewTypes';
import { t } from '../../../shared/locales/helpers';
import * as proUpgradeModal from '../../../shared/utils/proUpgradeModal';
import * as dailyBriefingService from '../dailyBriefingService';
import { DailyNoteManager } from '../dailyNoteManager';
import * as dailyRollupService from '../dailyRollupService';
import * as dailyTemplates from '../dailyTemplates';
import DailyHubPanel from './DailyHubPanel.svelte';

function createMockPlugin(rollupOutputFolder = ''): {
	plugin: LuminaPlugin;
	getLeafSpy: ReturnType<typeof vi.fn>;
	openFileSpy: ReturnType<typeof vi.fn>;
} {
	const settings = JSON.parse(JSON.stringify(DEFAULT_SETTINGS)) as LuminaPlugin['settings'];
	settings.dailyNote = {
		...settings.dailyNote,
		rollupOutputFolder,
	};
	settings.connections = {
		...settings.connections,
		providers: [
			{
				id: 'openai-default',
				type: 'openai',
				credential: 'sk-test',
				baseUrl: 'https://api.openai.com/v1',
				availableModels: ['gpt-4o-mini'],
				isVerified: true,
			},
		],
		taskProviderId: 'openai-default',
		taskModelId: 'gpt-4o-mini',
	};
	const openFileSpy = vi.fn().mockResolvedValue(undefined);
	const getLeafSpy = vi.fn(() => ({ openFile: openFileSpy }));
	const plugin = {
		app: {
			vault: {
				getName: () => 'TestVault',
				getAbstractFileByPath: vi.fn(() => null),
				adapter: {
					exists: vi.fn().mockResolvedValue(false),
					read: vi.fn().mockResolvedValue(''),
				},
			},
			workspace: {
				getLeaf: getLeafSpy,
				getLeavesOfType: vi.fn(() => []),
			},
		},
		settings,
	} as unknown as LuminaPlugin;
	syncSettingsStore(settings);
	return { plugin, getLeafSpy, openFileSpy };
}

function makeDailyEntry(date: string, folder = 'Daily'): dailyNoteService.DailyNoteEntry {
	const file = new TFile();
	file.basename = date;
	file.name = `${date}.md`;
	file.path = `${folder}/${date}.md`;
	file.extension = 'md';
	return { date, path: file.path, file };
}

async function flushAsync(): Promise<void> {
	for (let i = 0; i < 6; i++) {
		flushSync();
		await Promise.resolve();
	}
	flushSync();
}

describe('DailyHubPanel 탭 UX', () => {
	let container: HTMLDivElement | null = null;
	let instance: Record<string, unknown> | null = null;

	beforeEach(() => {
		resetEntitlementState();
		resetDailyStore();
		vi.mocked(setIcon).mockClear();
	});

	afterEach(() => {
		if (instance) {
			void unmount(instance);
			instance = null;
		}
		container?.remove();
		container = null;
		resetDailyStore();
		vi.restoreAllMocks();
	});

	it('헤더 타이틀 앞에 데일리노트 전용 아이콘(lumina-daily-note)을 표시한다', async () => {
		const { plugin } = createMockPlugin();
		const manager = new DailyNoteManager(plugin);

		container = document.createElement('div');
		document.body.appendChild(container);
		instance = mount(DailyHubPanel, {
			target: container,
			props: { plugin, manager },
		});

		await flushAsync();

		const titleRow = container.querySelector('.lumina-daily-hub__title-row');
		const iconEl = titleRow?.querySelector('.lumina-daily-hub__title-icon');
		const titleEl = titleRow?.querySelector('.lumina-daily-hub__title');

		expect(iconEl).not.toBeNull();
		expect(iconEl?.getAttribute('aria-hidden')).toBe('true');
		expect(titleEl?.textContent?.trim()).toBe(t('dailyNote.hub.title'));
		expect(setIcon).toHaveBeenCalledWith(iconEl, 'lumina-daily-note');
	});

	it('브리핑/랩업 탭 상단에 오늘 데일리노트 삽입 대상 경로와 자동 생성 안내를 표시한다', async () => {
		const targetPath = 'Daily/2026-12-25.md';
		vi.spyOn(dailyNoteService, 'getDailyNotePath').mockResolvedValue(targetPath);

		const { plugin } = createMockPlugin();
		const manager = new DailyNoteManager(plugin);

		container = document.createElement('div');
		document.body.appendChild(container);
		instance = mount(DailyHubPanel, {
			target: container,
			props: { plugin, manager },
		});

		await flushAsync();

		const targetBar = container.querySelector('.lumina-daily-target-bar');
		expect(targetBar).not.toBeNull();
		expect(targetBar?.querySelector('.lumina-daily-target-bar__path')?.textContent?.trim()).toBe(
			targetPath,
		);
		expect(targetBar?.querySelector('.lumina-daily-target-bar__hint')?.textContent).toContain(
			t('dailyNote.briefing.targetNoteAutoCreate'),
		);

		const cardBtns = Array.from(container.querySelectorAll('button.lumina-daily-card__btn'));
		expect(cardBtns[0]?.textContent?.trim()).toBe(t('dailyNote.briefing.morningBtn'));
		expect(cardBtns[1]?.textContent?.trim()).toBe(t('dailyNote.briefing.eveningBtn'));

		// 오늘 데일리노트가 이미 존재하는 경우 자동 생성 힌트를 생략한다
		await unmount(instance);
		instance = null;
		container.replaceChildren();

		const existingFile = makeDailyEntry('2026-12-25').file;
		vi.mocked(plugin.app.vault.getAbstractFileByPath).mockImplementation((p: string) =>
			p === targetPath ? existingFile : null,
		);
		instance = mount(DailyHubPanel, {
			target: container,
			props: { plugin, manager },
		});

		await flushAsync();

		expect(
			container.querySelector('.lumina-daily-target-bar__path')?.textContent?.trim(),
		).toBe(targetPath);
		expect(container.querySelector('.lumina-daily-target-bar__hint')).toBeNull();
	});

	it('발견된 데일리노트 배지는 기본 접힘 상태이며 클릭 시 노트 목록을 펼치고 닫는다', async () => {
		const entries = [
			makeDailyEntry('2026-12-20'),
			makeDailyEntry('2026-12-21'),
			makeDailyEntry('2026-12-22'),
		];
		vi.spyOn(dailyNoteService, 'listDailyNotesInRange').mockResolvedValue(entries);
		vi.spyOn(dailyNoteService, 'resolvePeriodicNoteConfig').mockResolvedValue({
			period: 'weekly',
			folder: '',
			format: 'YYYY-[W]ww',
			template: '',
			source: 'default',
		});

		const { plugin } = createMockPlugin();
		const manager = new DailyNoteManager(plugin);
		setDailyActiveTab('rollup');

		container = document.createElement('div');
		document.body.appendChild(container);
		instance = mount(DailyHubPanel, {
			target: container,
			props: { plugin, manager },
		});

		await flushAsync();

		const countBtn = container.querySelector(
			'button.lumina-daily-summary-count.is-expandable',
		) as HTMLButtonElement | null;
		expect(countBtn).not.toBeNull();
		expect(countBtn?.getAttribute('aria-expanded')).toBe('false');
		expect(container.querySelector('.lumina-daily-notes-list')).toBeNull();

		// 클릭 시 발견된 노트 칩 목록 펼침
		countBtn?.click();
		flushSync();
		expect(countBtn?.getAttribute('aria-expanded')).toBe('true');
		const chips = Array.from(container.querySelectorAll('.lumina-daily-note-chip'));
		expect(chips).toHaveLength(3);
		expect(chips[0]?.textContent?.trim()).toBe('2026-12-20');
		expect(chips[0]?.getAttribute('title')).toBe('Daily/2026-12-20.md');

		// 다시 클릭 시 접힘
		countBtn?.click();
		flushSync();
		expect(countBtn?.getAttribute('aria-expanded')).toBe('false');
		expect(container.querySelector('.lumina-daily-notes-list')).toBeNull();
	});

	it('발견된 데일리노트가 0개이면 설정 확인 안내 문구를 표시한다', async () => {
		vi.spyOn(dailyNoteService, 'listDailyNotesInRange').mockResolvedValue([]);
		vi.spyOn(dailyNoteService, 'resolvePeriodicNoteConfig').mockResolvedValue({
			period: 'weekly',
			folder: '',
			format: 'YYYY-[W]ww',
			template: '',
			source: 'default',
		});

		const { plugin } = createMockPlugin();
		const manager = new DailyNoteManager(plugin);
		setDailyActiveTab('rollup');

		container = document.createElement('div');
		document.body.appendChild(container);
		instance = mount(DailyHubPanel, {
			target: container,
			props: { plugin, manager },
		});

		await flushAsync();

		expect(container.querySelector('button.lumina-daily-summary-count')).toBeNull();
		const hint = container.querySelector('.lumina-daily-empty-hint');
		expect(hint?.textContent?.trim()).toBe(t('dailyNote.rollup.emptyNotesHint'));
	});

	it('회고 생성 후 제목 라벨·저장 경로를 표시하고 기본 미리보기와 편집 모드를 전환한다', async () => {
		const entries = [makeDailyEntry('2026-12-24'), makeDailyEntry('2026-12-25')];
		vi.spyOn(dailyNoteService, 'listDailyNotesInRange').mockResolvedValue(entries);
		vi.spyOn(dailyNoteService, 'resolvePeriodicNoteConfig').mockResolvedValue({
			period: 'weekly',
			folder: 'Reviews',
			format: 'YYYY-[W]ww',
			template: '',
			source: 'periodic-notes',
		});
		vi.spyOn(dailyRollupService, 'generatePeriodicRollup').mockResolvedValue({
			period: 'weekly',
			startDate: '2026-12-19',
			endDate: '2026-12-25',
			notesCount: 2,
			sourceBasenames: ['2026-12-24', '2026-12-25'],
			markdown: '# Weekly Review\n\n- Completed [[2026-12-25]]',
			suggestedTitle: 'Weekly Review (2026-12-19 ~ 2026-12-25)',
			usedMapReduce: false,
			tokensUsed: 120,
			memoryCandidates: [],
		});

		const renderSpy = vi
			.spyOn(MarkdownRenderer, 'render')
			.mockImplementation(async (_app, markdown, el) => {
				const p = document.createElement('p');
				p.textContent = markdown;
				el.appendChild(p);
			});

		const { plugin } = createMockPlugin();
		const manager = new DailyNoteManager(plugin);
		setDailyActiveTab('rollup');

		container = document.createElement('div');
		document.body.appendChild(container);
		instance = mount(DailyHubPanel, {
			target: container,
			props: { plugin, manager },
		});

		await flushAsync();

		const generateBtn = container.querySelector(
			'button.lumina-daily-generate-btn',
		) as HTMLButtonElement | null;
		expect(generateBtn).not.toBeNull();
		generateBtn?.click();
		await flushAsync();

		// 제목 라벨 및 예상 저장 경로 확인
		const titleLabel = container.querySelector('label[for="lumina-rollup-title"]');
		expect(titleLabel?.textContent?.trim()).toBe(t('dailyNote.rollup.titleLabel'));

		const titleInput = container.querySelector('#lumina-rollup-title') as HTMLInputElement | null;
		expect(titleInput?.value).toBe('Weekly Review (2026-12-19 ~ 2026-12-25)');

		const savePathEl = container.querySelector('.lumina-daily-save-path');
		expect(savePathEl?.textContent).toContain('Reviews/Weekly Review (2026-12-19 ~ 2026-12-25).md');

		// 기본 모드는 미리보기 (MarkdownRenderer 호출, textarea 미표시)
		expect(renderSpy).toHaveBeenCalled();
		const saveBtn = container.querySelector('.lumina-daily-preview button.mod-cta');
		const renderedEl = container.querySelector('.lumina-daily-rendered-preview');
		expect(saveBtn).not.toBeNull();
		expect(renderedEl).not.toBeNull();
		// 회고 저장 버튼이 본문 미리보기보다 위(DOM 선행 위치)에 배치되어야 한다
		expect(
			Boolean(
				saveBtn &&
					renderedEl &&
					saveBtn.compareDocumentPosition(renderedEl) & Node.DOCUMENT_POSITION_FOLLOWING,
			),
		).toBe(true);
		expect(renderedEl?.textContent).toContain('Completed [[2026-12-25]]');
		expect(container.querySelector('.lumina-daily-textarea')).toBeNull();

		// 편집 토글 클릭 -> textarea 표시 및 내용 수정
		const toggleBtns = Array.from(
			container.querySelectorAll('.lumina-daily-view-toggle__btn'),
		) as HTMLButtonElement[];
		expect(toggleBtns).toHaveLength(2);
		expect(toggleBtns[0]?.getAttribute('aria-pressed')).toBe('true');
		expect(toggleBtns[1]?.getAttribute('aria-pressed')).toBe('false');

		toggleBtns[1]?.click();
		flushSync();

		expect(container.querySelector('.lumina-daily-rendered-preview')).toBeNull();
		const textarea = container.querySelector('.lumina-daily-textarea') as HTMLTextAreaElement | null;
		expect(textarea).not.toBeNull();
		expect(textarea?.value).toContain('# Weekly Review');

		// 본문 수정 후 미리보기 복귀 시 변경된 내용 반영
		if (textarea) {
			textarea.value = '# Updated Review\n\nEdited line';
			textarea.dispatchEvent(new Event('input', { bubbles: true }));
		}
		toggleBtns[0]?.click();
		await flushAsync();

		const updatedRendered = container.querySelector('.lumina-daily-rendered-preview');
		expect(updatedRendered?.textContent).toContain('Updated Review');
	});

	it('모닝 브리핑 삽입 후 미리보기를 펼침 상태로 표시하고 노트 열기는 새 탭(tab)으로 열며 되돌리기 시 미리보기를 숨긴다', async () => {
		const dailyFile = makeDailyEntry('2026-12-25').file;
		const generatedMarkdown = '> [!tip]- Morning Briefing (2026-12-25)\n> - Review sprint tasks';

		vi.spyOn(dailyBriefingService, 'generateDailyBriefing').mockResolvedValue({
			mode: 'morning',
			targetDate: '2026-12-25',
			emptyContext: false,
			markdown: generatedMarkdown,
			tokensUsed: 80,
			dailyNotesCount: 2,
			recentNotesCount: 3,
			openTasksCount: 4,
			usedMemory: false,
		});
		vi.spyOn(dailyBriefingService, 'applyDailyBriefingToNote').mockResolvedValue({
			file: dailyFile,
			path: 'Daily/2026-12-25.md',
			insertedBlock: `${generatedMarkdown}\n\n`,
		});
		const undoSpy = vi
			.spyOn(dailyBriefingService, 'undoDailyBriefingInsert')
			.mockResolvedValue(true);

		const renderSpy = vi
			.spyOn(MarkdownRenderer, 'render')
			.mockImplementation(async (_app, markdown, el) => {
				const div = document.createElement('div');
				div.textContent = markdown;
				el.appendChild(div);
			});

		const { plugin, getLeafSpy, openFileSpy } = createMockPlugin();
		vi.mocked(plugin.app.vault.getAbstractFileByPath).mockImplementation((p: string) =>
			p === 'Daily/2026-12-25.md' ? dailyFile : null,
		);
		const manager = new DailyNoteManager(plugin);

		container = document.createElement('div');
		document.body.appendChild(container);
		instance = mount(DailyHubPanel, {
			target: container,
			props: { plugin, manager },
		});

		await flushAsync();

		// 모닝 브리핑 삽입 버튼 클릭
		const cardBtns = Array.from(
			container.querySelectorAll('button.lumina-daily-card__btn'),
		) as HTMLButtonElement[];
		expect(cardBtns.length).toBeGreaterThanOrEqual(2);
		cardBtns[0]?.click();
		await flushAsync();

		// 결과 바와 삽입 내용 미리보기가 함께 표시되는지 확인
		const resultBar = container.querySelector('.lumina-daily-result-bar');
		expect(resultBar?.textContent).toContain('Daily/2026-12-25.md');

		// 접힘 콜아웃이 미리보기에서 펼침(+) 상태로 렌더링되는지 확인
		expect(renderSpy).toHaveBeenCalledWith(
			plugin.app,
			'> [!tip]+ Morning Briefing (2026-12-25)\n> - Review sprint tasks',
			expect.any(HTMLElement),
			'Daily/2026-12-25.md',
			expect.anything(),
		);
		const previewEl = container.querySelector('.lumina-daily-briefing-preview');
		expect(previewEl).not.toBeNull();
		expect(previewEl?.textContent).toContain('Review sprint tasks');

		// 노트 열기 클릭 시 현재 탭을 덮어쓰지 않고 새 탭('tab')으로 여는지 확인
		const actionBtns = Array.from(
			container.querySelectorAll('.lumina-daily-result-bar__actions button'),
		) as HTMLButtonElement[];
		const openBtn = actionBtns.find((b) => b.textContent?.trim() === t('common.openNote'));
		expect(openBtn).toBeDefined();
		openBtn?.click();
		await flushAsync();
		expect(getLeafSpy).toHaveBeenCalledWith('tab');
		expect(openFileSpy).toHaveBeenCalledWith(dailyFile);

		// 되돌리기 버튼 클릭 시 삽입 취소 및 미리보기 숨김 확인
		const undoBtn = actionBtns.find((b) => b.textContent?.trim() === t('common.undo'));
		expect(undoBtn).toBeDefined();
		undoBtn?.click();
		await flushAsync();

		expect(undoSpy).toHaveBeenCalledWith(
			plugin.app,
			'Daily/2026-12-25.md',
			`${generatedMarkdown}\n\n`,
			{ mode: 'morning', targetDate: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/) },
		);
		expect(container.querySelector('.lumina-daily-briefing-preview')).toBeNull();
		expect(resultBar?.textContent).toContain(t('dailyNote.briefing.undoneNotice'));
	});

	it('이브닝 랩업 실행 중과 되돌리기 시 랩업 전용 문구를 표시한다', async () => {
		const { plugin } = createMockPlugin();
		const manager = new DailyNoteManager(plugin);
		patchDailyState({
			isBriefingRunning: true,
			activeBriefingMode: 'evening',
		});

		container = document.createElement('div');
		document.body.appendChild(container);
		instance = mount(DailyHubPanel, {
			target: container,
			props: { plugin, manager },
		});

		await flushAsync();

		const cardBtns = Array.from(
			container.querySelectorAll('button.lumina-daily-card__btn'),
		) as HTMLButtonElement[];
		expect(cardBtns[0]?.textContent?.trim()).toBe(t('dailyNote.briefing.morningBtn'));
		expect(cardBtns[1]?.textContent?.trim()).toBe(t('dailyNote.briefing.generatingWrapup'));
		expect(container.querySelector('.lumina-daily-status')?.textContent).toContain(
			t('dailyNote.briefing.generatingWrapup'),
		);

		patchDailyState({
			isBriefingRunning: false,
			activeBriefingMode: null,
			lastBriefingResult: {
				mode: 'evening',
				path: 'Daily/2026-12-25.md',
				markdown: '> [!summary]- Evening Wrap-up (2026-12-25)\n> - Done',
				insertedBlock: '> [!summary]- Evening Wrap-up (2026-12-25)\n> - Done\n\n',
				undone: true,
			},
		});
		flushSync();

		expect(container.querySelector('.lumina-daily-result-bar')?.textContent).toContain(
			t('dailyNote.briefing.undoneWrapupNotice'),
		);
	});

	it('Map-Reduce 회고 진행 중에는 단계별 진행률 텍스트를 표시한다', async () => {
		vi.spyOn(dailyNoteService, 'listDailyNotesInRange').mockResolvedValue([
			makeDailyEntry('2026-12-24'),
		]);
		vi.spyOn(dailyNoteService, 'resolvePeriodicNoteConfig').mockResolvedValue({
			period: 'weekly',
			folder: '',
			format: 'YYYY-[W]ww',
			template: '',
			source: 'default',
		});

		const { plugin } = createMockPlugin();
		const manager = new DailyNoteManager(plugin);
		setDailyActiveTab('rollup');
		patchDailyState({
			isRollupRunning: true,
			rollupProgress: { stage: 'chunk', current: 2, total: 5 },
		});

		container = document.createElement('div');
		document.body.appendChild(container);
		instance = mount(DailyHubPanel, {
			target: container,
			props: { plugin, manager },
		});

		await flushAsync();

		const generateBtn = container.querySelector('button.lumina-daily-generate-btn');
		expect(generateBtn?.textContent).toContain(
			t('dailyNote.rollup.progressChunk', { current: 2, total: 5 }),
		);

		patchDailyState({ rollupProgress: { stage: 'reduce', current: 1, total: 1 } });
		flushSync();
		expect(generateBtn?.textContent).toContain(t('dailyNote.rollup.progressReduce'));

		patchDailyState({ rollupProgress: { stage: 'memory', current: 1, total: 1 } });
		flushSync();
		expect(generateBtn?.textContent).toContain(t('dailyNote.rollup.progressMemory'));
	});

	it('회고 탭에서 저장 폴더를 직접 변경하면 미리보기 경로와 저장 호출에 반영된다', async () => {
		const entries = [makeDailyEntry('2026-12-24')];
		vi.spyOn(dailyNoteService, 'listDailyNotesInRange').mockResolvedValue(entries);
		vi.spyOn(dailyNoteService, 'resolvePeriodicNoteConfig').mockResolvedValue({
			period: 'weekly',
			folder: 'Reviews',
			format: 'YYYY-[W]ww',
			template: '',
			source: 'periodic-notes',
		});
		vi.spyOn(MarkdownRenderer, 'render').mockResolvedValue(undefined);
		const savedFile = makeDailyEntry('2026-12-25').file;
		const saveSpy = vi
			.spyOn(dailyRollupService, 'saveRollupNoteToVault')
			.mockResolvedValue({ file: savedFile, path: 'Archive/My Review.md' });

		const { plugin } = createMockPlugin('ConfiguredReviews');
		const manager = new DailyNoteManager(plugin);
		setDailyActiveTab('rollup');
		patchDailyState({
			rollupTitle: 'My Review',
			rollupMarkdown: '## Summary\n- Done',
		});

		container = document.createElement('div');
		document.body.appendChild(container);
		instance = mount(DailyHubPanel, {
			target: container,
			props: { plugin, manager },
		});

		await flushAsync();

		const folderInput = container.querySelector('#lumina-rollup-folder') as HTMLInputElement | null;
		expect(folderInput).not.toBeNull();
		expect(folderInput?.value).toBe('ConfiguredReviews');
		expect(container.querySelector('.lumina-daily-save-path')?.textContent).toContain(
			'ConfiguredReviews/My Review.md',
		);

		// 폴더 변경 시 예상 경로가 실시간으로 갱신된다
		if (folderInput) {
			folderInput.value = 'Archive';
			folderInput.dispatchEvent(new Event('input', { bubbles: true }));
		}
		await flushAsync();
		expect(container.querySelector('.lumina-daily-save-path')?.textContent).toContain(
			'Archive/My Review.md',
		);

		// 저장 클릭 시 오버라이드 폴더가 saveRollupNoteToVault로 전달된다
		const saveBtn = Array.from(
			container.querySelectorAll('.lumina-daily-preview button.mod-cta'),
		).find((b) => b.textContent?.trim() === t('dailyNote.rollup.saveBtn')) as HTMLButtonElement | undefined;
		expect(saveBtn).toBeDefined();
		saveBtn?.click();
		await flushAsync();

		expect(saveSpy).toHaveBeenCalledWith(
			plugin.app,
			plugin,
			expect.objectContaining({
				title: 'My Review',
				markdown: '## Summary\n- Done',
				folderOverride: 'Archive',
			}),
		);
	});

	it('미저장 또는 저장 후 수정된 초안이 있을 때 회고 생성 재클릭 시 인라인 확인 바를 표시한다', async () => {
		const entries = [makeDailyEntry('2026-12-24')];
		vi.spyOn(dailyNoteService, 'listDailyNotesInRange').mockResolvedValue(entries);
		vi.spyOn(dailyNoteService, 'resolvePeriodicNoteConfig').mockResolvedValue({
			period: 'weekly',
			folder: 'Reviews',
			format: 'YYYY-[W]ww',
			template: '',
			source: 'periodic-notes',
		});
		vi.spyOn(MarkdownRenderer, 'render').mockResolvedValue(undefined);
		const genSpy = vi.spyOn(dailyRollupService, 'generatePeriodicRollup').mockResolvedValue({
			period: 'weekly',
			startDate: '2026-12-19',
			endDate: '2026-12-25',
			notesCount: 1,
			sourceBasenames: ['2026-12-24'],
			markdown: '## Regenerated\n- Fresh',
			suggestedTitle: 'Fresh Review',
			usedMapReduce: false,
			tokensUsed: 90,
			memoryCandidates: [],
		});
		const savedFile = makeDailyEntry('2026-12-25').file;
		savedFile.path = 'Reviews/Draft Title.md';
		let isSavedInVault = false;
		vi.spyOn(dailyRollupService, 'saveRollupNoteToVault').mockImplementation(async () => {
			isSavedInVault = true;
			return {
				file: savedFile,
				path: savedFile.path,
			};
		});

		const { plugin } = createMockPlugin('Reviews');
		vi.mocked(plugin.app.vault.getAbstractFileByPath).mockImplementation((p: string) =>
			isSavedInVault && p === savedFile.path ? savedFile : null,
		);
		const manager = new DailyNoteManager(plugin);
		setDailyActiveTab('rollup');
		patchDailyState({
			rollupTitle: 'Draft Title',
			rollupMarkdown: '## Draft\n- Edited',
		});

		container = document.createElement('div');
		document.body.appendChild(container);
		instance = mount(DailyHubPanel, {
			target: container,
			props: { plugin, manager },
		});

		await flushAsync();

		const generateBtn = container.querySelector(
			'button.lumina-daily-generate-btn',
		) as HTMLButtonElement | null;
		expect(generateBtn).not.toBeNull();

		// 1) 미저장 초안 상태에서 클릭 -> 즉시 생성하지 않고 확인 바 표시
		generateBtn?.click();
		flushSync();
		expect(genSpy).not.toHaveBeenCalled();
		expect(container.querySelector('.lumina-daily-confirm-bar')).not.toBeNull();

		// 취소 클릭 -> 확인 바 닫힘 및 기존 초안 보존
		const cancelBtn = container.querySelector(
			'.lumina-daily-confirm-bar__cancel',
		) as HTMLButtonElement | null;
		cancelBtn?.click();
		flushSync();
		expect(container.querySelector('.lumina-daily-confirm-bar')).toBeNull();
		expect((container.querySelector('#lumina-rollup-title') as HTMLInputElement | null)?.value).toBe(
			'Draft Title',
		);

		// 다시 클릭 후 덮어쓰기 확인 -> 재생성 실행
		generateBtn?.click();
		flushSync();
		const okBtn = container.querySelector(
			'.lumina-daily-confirm-bar__ok',
		) as HTMLButtonElement | null;
		okBtn?.click();
		await flushAsync();
		expect(genSpy).toHaveBeenCalledTimes(1);
		expect(container.querySelector('.lumina-daily-confirm-bar')).toBeNull();

		// 2) 저장 직후(수정 없음) 클릭 -> 확인 바 없이 즉시 재생성 실행
		const saveBtn = Array.from(
			container.querySelectorAll('.lumina-daily-preview button.mod-cta'),
		).find((b) => b.textContent?.trim() === t('dailyNote.rollup.saveBtn')) as HTMLButtonElement | undefined;
		saveBtn?.click();
		await flushAsync();

		genSpy.mockClear();
		generateBtn?.click();
		await flushAsync();
		expect(container.querySelector('.lumina-daily-confirm-bar')).toBeNull();
		expect(genSpy).toHaveBeenCalledTimes(1);

		// 3) 저장 후 다시 제목 수정 -> 확인 바 재표시
		genSpy.mockClear();
		const titleInput = container.querySelector('#lumina-rollup-title') as HTMLInputElement | null;
		if (titleInput) {
			titleInput.value = 'Edited After Save';
			titleInput.dispatchEvent(new Event('input', { bubbles: true }));
		}
		flushSync();
		generateBtn?.click();
		flushSync();
		expect(genSpy).not.toHaveBeenCalled();
		expect(container.querySelector('.lumina-daily-confirm-bar')).not.toBeNull();
	});

	it('브리핑/랩업/회고 탭에 템플릿 상태 바가 표시되고 파일 열기·기본으로 초기화·설정 반응성을 지원한다', async () => {
		setEntitlementState({
			tier: 'pro',
			status: 'active',
			enabledFeatures: new Set(ALL_PRO_FEATURES),
		});

		const morningTpl = makeDailyEntry('MorningTpl', 'Templates').file;
		const { plugin, getLeafSpy, openFileSpy } = createMockPlugin();
		const saveSettingsSpy = vi.fn().mockResolvedValue(undefined);
		(plugin as unknown as { settingsManager: { saveSettings: () => Promise<void> } }).settingsManager = {
			saveSettings: saveSettingsSpy,
		};
		plugin.settings.dailyNote = {
			...plugin.settings.dailyNote,
			customBriefingTemplatePath: morningTpl.path,
			customWrapupTemplatePath: 'Templates/MissingWrapup.md',
			customRollupTemplatePath: '',
		};
		syncSettingsStore(plugin.settings);

		vi.mocked(plugin.app.vault.getAbstractFileByPath).mockImplementation((p: string) =>
			p === morningTpl.path ? morningTpl : null,
		);
		vi.spyOn(dailyNoteService, 'listDailyNotesInRange').mockResolvedValue([]);
		vi.spyOn(dailyNoteService, 'resolvePeriodicNoteConfig').mockResolvedValue({
			period: 'weekly',
			folder: '',
			format: 'YYYY-[W]ww',
			template: '',
			source: 'default',
		});

		const manager = new DailyNoteManager(plugin);
		container = document.createElement('div');
		document.body.appendChild(container);
		instance = mount(DailyHubPanel, {
			target: container,
			props: { plugin, manager },
		});

		await flushAsync();

		// 모닝 카드: 유효 템플릿 칩 표시 & 클릭 시 새 탭 열기
		const morningBar = container.querySelector('[data-daily-template-bar="morning"]');
		const chipBtn = morningBar?.querySelector('.lumina-daily-tpl-chip') as HTMLButtonElement | null;
		expect(chipBtn?.textContent?.trim()).toBe('MorningTpl');
		chipBtn?.click();
		await flushAsync();
		expect(getLeafSpy).toHaveBeenCalledWith('tab');
		expect(openFileSpy).toHaveBeenCalledWith(morningTpl);

		// 이브닝 카드: 누락 경고 배지 표시
		const eveningBar = container.querySelector('[data-daily-template-bar="evening"]');
		expect(eveningBar?.querySelector('.lumina-daily-tpl-bar__missing')?.textContent?.trim()).toBe(
			t('dailyNote.templates.missingBadge'),
		);

		// 모닝 바 [기본으로] 클릭 시 설정 즉시 저장 및 UI 갱신
		const resetBtn = Array.from(
			morningBar?.querySelectorAll('.lumina-daily-tpl-btn') ?? [],
		).find((b) => b.textContent?.trim() === t('dailyNote.templates.resetToDefaultBtn')) as HTMLButtonElement | undefined;
		expect(resetBtn).toBeDefined();
		resetBtn?.click();
		await flushAsync();
		expect(saveSettingsSpy).toHaveBeenCalledTimes(1);
		expect(plugin.settings.dailyNote?.customBriefingTemplatePath).toBe('');
		expect(morningBar?.querySelector('.lumina-daily-tpl-bar__default')?.textContent?.trim()).toBe(
			t('dailyNote.templates.defaultLabel'),
		);

		// 회고 탭: 기본 구조 표시 후 settingsStore 외부 갱신 시 즉시 반영
		setDailyActiveTab('rollup');
		await flushAsync();
		const rollupBar = container.querySelector('[data-daily-template-bar="rollup"]');
		expect(rollupBar?.querySelector('.lumina-daily-tpl-bar__default')?.textContent?.trim()).toBe(
			t('dailyNote.templates.defaultLabel'),
		);

		plugin.settings.dailyNote = {
			...plugin.settings.dailyNote,
			customRollupTemplatePath: morningTpl.path,
		};
		syncSettingsStore(plugin.settings);
		await flushAsync();
		expect(rollupBar?.querySelector('.lumina-daily-tpl-chip')?.textContent?.trim()).toBe(
			'MorningTpl',
		);
	});

	it('자정 경과 후 오늘 데일리노트 타깃 경로와 주간 프리셋 날짜를 동적으로 갱신한다', async () => {
		vi.useFakeTimers();
		try {
			vi.setSystemTime(new Date(2026, 11, 25, 23, 59, 0));
			const { plugin } = createMockPlugin();
			vi.spyOn(dailyNoteService, 'getDailyNotePath').mockImplementation(
				async (_app, date) => `Daily/${date}.md`,
			);
			vi.spyOn(dailyNoteService, 'listDailyNotesInRange').mockResolvedValue([]);
			vi.spyOn(dailyNoteService, 'resolvePeriodicNoteConfig').mockResolvedValue({
				period: 'weekly',
				folder: '',
				format: 'YYYY-[W]ww',
				template: '',
				source: 'default',
			});

			const manager = new DailyNoteManager(plugin);
			container = document.createElement('div');
			document.body.appendChild(container);
			instance = mount(DailyHubPanel, {
				target: container,
				props: { plugin, manager },
			});
			await flushAsync();

			expect(
				container.querySelector('.lumina-daily-target-bar__path')?.textContent?.trim(),
			).toBe('Daily/2026-12-25.md');

			// 자정을 넘긴 뒤 회고 탭의 주간 프리셋 클릭 및 브리핑 탭 재진입
			vi.setSystemTime(new Date(2026, 11, 26, 0, 2, 0));
			setDailyActiveTab('rollup');
			await flushAsync();
			const weeklyBtn = container.querySelector('.lumina-daily-preset') as HTMLButtonElement | null;
			weeklyBtn?.click();
			await flushAsync();
			expect(container.querySelector('.lumina-daily-summary-dates')?.textContent).toContain(
				'2026-12-26',
			);

			setDailyActiveTab('briefing');
			await flushAsync();
			expect(
				container.querySelector('.lumina-daily-target-bar__path')?.textContent?.trim(),
			).toBe('Daily/2026-12-26.md');
		} finally {
			vi.useRealTimers();
		}
	});

	it('회고 저장 후 AI Memory 후보 선택/해제 및 저장 버튼 호출이 동작한다', async () => {
		setEntitlementState({
			tier: 'pro',
			status: 'active',
			enabledFeatures: new Set(ALL_PRO_FEATURES),
		});
		const { plugin } = createMockPlugin('Reviews');
		vi.spyOn(dailyNoteService, 'listDailyNotesInRange').mockResolvedValue([]);
		vi.spyOn(dailyNoteService, 'resolvePeriodicNoteConfig').mockResolvedValue({
			period: 'weekly',
			folder: '',
			format: 'YYYY-[W]ww',
			template: '',
			source: 'default',
		});
		const saveMemSpy = vi
			.spyOn(dailyRollupService, 'saveSelectedMemoryCandidates')
			.mockResolvedValue({ saved: 1, deduplicated: 0 });

		setDailyActiveTab('rollup');
		patchDailyState({
			savedRollupPath: 'Reviews/Weekly.md',
			memoryCandidates: [
				{ id: 'c1', scope: 'global', content: 'Keep morning focus block', reason: 'Repeated 3x' },
				{ id: 'c2', scope: 'project', content: 'Run tests before release', reason: 'Team rule' },
			],
			selectedCandidateIds: [],
		});

		const manager = new DailyNoteManager(plugin);
		container = document.createElement('div');
		document.body.appendChild(container);
		instance = mount(DailyHubPanel, {
			target: container,
			props: { plugin, manager },
		});
		await flushAsync();

		const memoryBox = container.querySelector('.lumina-daily-memory');
		expect(memoryBox).not.toBeNull();
		const checkboxes = Array.from(
			memoryBox?.querySelectorAll('input[type="checkbox"]') ?? [],
		) as HTMLInputElement[];
		expect(checkboxes).toHaveLength(2);
		expect(memoryBox?.textContent).toContain('Repeated 3x');

		const saveBtn = memoryBox?.querySelector('button.mod-cta') as HTMLButtonElement | null;
		expect(saveBtn?.disabled).toBe(true);

		checkboxes[0]?.click();
		await flushAsync();
		expect(saveBtn?.disabled).toBe(false);

		// 재클릭 시 선택 해제되어 다시 비활성화
		checkboxes[0]?.click();
		await flushAsync();
		expect(saveBtn?.disabled).toBe(true);

		checkboxes[1]?.click();
		await flushAsync();
		saveBtn?.click();
		await flushAsync();

		expect(saveMemSpy).toHaveBeenCalledWith(plugin, [
			{ id: 'c2', scope: 'project', content: 'Run tests before release', reason: 'Team rule' },
		]);
		// 부분 저장 시 미선택 후보(c1)가 유지된다
		const remainingBox = container.querySelector('.lumina-daily-memory');
		expect(remainingBox).not.toBeNull();
		const remainingCheckboxes = Array.from(
			remainingBox?.querySelectorAll('input[type="checkbox"]') ?? [],
		) as HTMLInputElement[];
		expect(remainingCheckboxes).toHaveLength(1);
		expect(remainingBox?.textContent).toContain('Keep morning focus block');

		// 남은 후보까지 저장하면 영역이 사라진다
		remainingCheckboxes[0]?.click();
		await flushAsync();
		(remainingBox?.querySelector('button.mod-cta') as HTMLButtonElement | null)?.click();
		await flushAsync();
		expect(container.querySelector('.lumina-daily-memory')).toBeNull();
	});

	it('무료 티어에서 Monthly/Custom 프리셋 및 템플릿 선택은 업그레이드 모달을 연다', async () => {
		resetEntitlementState();
		const upgradeSpy = vi
			.spyOn(proUpgradeModal, 'requestProUpgrade')
			.mockImplementation(() => {});
		const { plugin } = createMockPlugin();
		vi.spyOn(dailyNoteService, 'getDailyNotePath').mockResolvedValue('Daily/2026-12-25.md');
		vi.spyOn(dailyNoteService, 'listDailyNotesInRange').mockResolvedValue([]);
		vi.spyOn(dailyNoteService, 'resolvePeriodicNoteConfig').mockResolvedValue({
			period: 'weekly',
			folder: '',
			format: 'YYYY-[W]ww',
			template: '',
			source: 'default',
		});

		const manager = new DailyNoteManager(plugin);
		container = document.createElement('div');
		document.body.appendChild(container);
		instance = mount(DailyHubPanel, {
			target: container,
			props: { plugin, manager },
		});
		await flushAsync();

		// 브리핑 탭: 커스텀 템플릿 선택 버튼 잠금 및 무료 모드에서 샘플 생성 버튼 미노출
		expect(
			container.querySelector('[data-daily-template-action="create-starter"]'),
		).toBeNull();
		const tplPickBtn = container.querySelector(
			'[data-daily-template-bar="morning"] .lumina-daily-tpl-btn',
		) as HTMLButtonElement | null;
		tplPickBtn?.click();
		await flushAsync();
		expect(upgradeSpy).toHaveBeenCalledTimes(1);

		// 회고 탭: Monthly / Custom 프리셋 클릭 시 주간 유지 & 업그레이드 유도, 샘플 생성 버튼 미노출
		setDailyActiveTab('rollup');
		await flushAsync();
		expect(
			container.querySelector('[data-daily-template-action="create-starter"]'),
		).toBeNull();
		const presets = Array.from(
			container.querySelectorAll('.lumina-daily-preset'),
		) as HTMLButtonElement[];
		presets[1]?.click(); // Monthly
		presets[2]?.click(); // Custom
		await flushAsync();
		expect(upgradeSpy).toHaveBeenCalledTimes(3);
		expect(presets[0]?.classList.contains('is-active')).toBe(true);
	});

	it('Pro custom 날짜 입력 변경 및 볼트 create 이벤트로 타깃 바 힌트가 갱신된다', async () => {
		setEntitlementState({
			tier: 'pro',
			status: 'active',
			enabledFeatures: new Set(ALL_PRO_FEATURES),
		});
		const listeners = new Map<string, Array<() => void>>();
		const { plugin } = createMockPlugin();
		const vault = plugin.app.vault as unknown as {
			on: ReturnType<typeof vi.fn>;
			offref: ReturnType<typeof vi.fn>;
			getAbstractFileByPath: ReturnType<typeof vi.fn>;
		};
		let todayExists = false;
		const todayFile = new TFile();
		todayFile.path = 'Daily/2026-12-25.md';
		todayFile.basename = '2026-12-25';
		todayFile.extension = 'md';

		vault.on = vi.fn((event: string, cb: () => void) => {
			const list = listeners.get(event) ?? [];
			list.push(cb);
			listeners.set(event, list);
			return { event, cb };
		});
		vault.offref = vi.fn();
		vault.getAbstractFileByPath = vi.fn((p: string) =>
			todayExists && p === todayFile.path ? todayFile : null,
		);

		vi.spyOn(dailyNoteService, 'getDailyNotePath').mockResolvedValue(todayFile.path);
		vi.spyOn(dailyNoteService, 'listDailyNotesInRange').mockResolvedValue([]);
		vi.spyOn(dailyNoteService, 'resolvePeriodicNoteConfig').mockResolvedValue({
			period: 'weekly',
			folder: '',
			format: 'YYYY-[W]ww',
			template: '',
			source: 'default',
		});

		const manager = new DailyNoteManager(plugin);
		container = document.createElement('div');
		document.body.appendChild(container);
		instance = mount(DailyHubPanel, {
			target: container,
			props: { plugin, manager },
		});
		await flushAsync();

		// 초기: 파일 미존재 → 자동 생성 힌트 표시
		expect(container.querySelector('.lumina-daily-target-bar__hint')).not.toBeNull();

		// 외부 볼트 파일 생성 이벤트 발생 → 힌트 제거
		todayExists = true;
		for (const cb of listeners.get('create') ?? []) cb();
		await flushAsync();
		expect(container.querySelector('.lumina-daily-target-bar__hint')).toBeNull();

		// 회고 탭 Custom 프리셋 → 날짜 입력 변경
		setDailyActiveTab('rollup');
		await flushAsync();
		const presets = Array.from(
			container.querySelectorAll('.lumina-daily-preset'),
		) as HTMLButtonElement[];
		presets[2]?.click(); // Custom
		await flushAsync();

		const dateInputs = Array.from(
			container.querySelectorAll('.lumina-daily-dates input[type="date"]'),
		) as HTMLInputElement[];
		expect(dateInputs).toHaveLength(2);
		dateInputs[0].value = '2026-12-01';
		dateInputs[0].dispatchEvent(new Event('input', { bubbles: true }));
		dateInputs[1].value = '2026-12-10';
		dateInputs[1].dispatchEvent(new Event('input', { bubbles: true }));
		await flushAsync();
		expect(container.querySelector('.lumina-daily-summary-dates')?.textContent).toContain(
			'2026-12-01 → 2026-12-10',
		);
	});

	it('브리핑/회고 MarkdownPreview 내 위키링크 클릭 시 안전하게 노트를 열고 모바일에서 revealLeaf를 호출한다', async () => {
		const origIsMobile = Platform.isMobile;
		(Platform as { isMobile: boolean }).isMobile = true;
		try {
			const dailyFile = makeDailyEntry('2026-12-25').file;
			const { plugin, getLeafSpy, openFileSpy } = createMockPlugin('Reviews');
			const openLinkTextSpy = vi.fn().mockResolvedValue(undefined);
			const revealLeafSpy = vi.fn().mockResolvedValue(undefined);
			const openedLeaf = { openFile: openFileSpy };
			getLeafSpy.mockReturnValue(openedLeaf);
			(plugin.app.workspace as unknown as Record<string, unknown>).activeLeaf = {
				view: { getViewType: () => DAILY_HUB_VIEW_TYPE },
			};
			(plugin.app.workspace as unknown as Record<string, unknown>).openLinkText = openLinkTextSpy;
			(plugin.app.workspace as unknown as Record<string, unknown>).revealLeaf = revealLeafSpy;
			vi.mocked(plugin.app.vault.getAbstractFileByPath).mockImplementation((p: string) =>
				p === dailyFile.path ? dailyFile : null,
			);

			vi.spyOn(dailyNoteService, 'listDailyNotesInRange').mockResolvedValue([makeDailyEntry('2026-12-25')]);
			vi.spyOn(dailyNoteService, 'resolvePeriodicNoteConfig').mockResolvedValue({
				period: 'weekly',
				folder: 'Reviews',
				format: 'YYYY-[W]ww',
				template: '',
				source: 'periodic-notes',
			});
			vi.spyOn(MarkdownRenderer, 'render').mockImplementation(async (_app, _markdown, el) => {
				const a = document.createElement('a');
				a.className = 'internal-link';
				a.setAttribute('data-href', '2026-12-25');
				a.textContent = '2026-12-25';
				el.appendChild(a);
			});

			patchDailyState({
				lastBriefingResult: {
					mode: 'morning',
					path: dailyFile.path,
					markdown: '> [!tip]- Morning\n> - See [[2026-12-25]]',
					insertedBlock: '> [!tip]- Morning\n> - See [[2026-12-25]]\n',
					undone: false,
				},
			});

			const manager = new DailyNoteManager(plugin);
			container = document.createElement('div');
			document.body.appendChild(container);
			instance = mount(DailyHubPanel, {
				target: container,
				props: { plugin, manager },
			});
			await flushAsync();

			// 1) 브리핑 미리보기 내 위키링크 클릭 -> DailyHub 보호로 'tab' 전달
			const briefingLink = container.querySelector('.lumina-daily-briefing-preview a.internal-link');
			expect(briefingLink).not.toBeNull();
			briefingLink?.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
			await flushAsync();
			expect(openLinkTextSpy).toHaveBeenCalledWith('2026-12-25', dailyFile.path, 'tab');

			// 2) 브리핑 결과 바 [노트 열기] 클릭 -> 모바일 revealLeaf 호출
			const openBtn = Array.from(
				container.querySelectorAll('.lumina-daily-result-bar__actions button'),
			).find((b) => b.textContent?.trim() === t('common.openNote')) as HTMLButtonElement | undefined;
			openBtn?.click();
			await flushAsync();
			expect(openFileSpy).toHaveBeenCalledWith(dailyFile);
			expect(revealLeafSpy).toHaveBeenCalledWith(openedLeaf);

			// 3) 회고 미리보기 내 위키링크 클릭 -> sourcePath = effectiveOutputFolder 전달
			openLinkTextSpy.mockClear();
			patchDailyState({
				rollupTitle: 'Weekly',
				rollupMarkdown: 'See [[2026-12-25]]',
			});
			setDailyActiveTab('rollup');
			await flushAsync();

			const rollupLink = container.querySelector('.lumina-daily-rendered-preview a.internal-link');
			expect(rollupLink).not.toBeNull();
			rollupLink?.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
			await flushAsync();
			expect(openLinkTextSpy).toHaveBeenCalledWith('2026-12-25', 'Reviews', 'tab');
		} finally {
			(Platform as { isMobile: boolean }).isMobile = origIsMobile;
		}
	});

	it('Pro 미선택 템플릿 바에서만 샘플 생성 버튼을 노출하고 클릭 시 생성·적용·새 탭 열기를 수행한다', async () => {
		setEntitlementState({
			tier: 'pro',
			status: 'active',
			enabledFeatures: new Set(ALL_PRO_FEATURES),
		});

		const createdMorning = makeDailyEntry('Daily Morning Briefing Template', 'Templates/DailyNote').file;
		const createdRollup = makeDailyEntry('Daily Periodic Review Template', 'Templates/DailyNote').file;
		const existingFiles = new Map<string, TFile>();

		const { plugin, getLeafSpy, openFileSpy } = createMockPlugin();
		const saveSettingsSpy = vi.fn().mockResolvedValue(undefined);
		(plugin as unknown as { settingsManager: { saveSettings: () => Promise<void> } }).settingsManager = {
			saveSettings: saveSettingsSpy,
		};
		plugin.settings.dailyNote = {
			...plugin.settings.dailyNote,
			customBriefingTemplatePath: '',
			customWrapupTemplatePath: 'Templates/MissingWrapup.md',
			customRollupTemplatePath: '',
		};
		syncSettingsStore(plugin.settings);

		vi.mocked(plugin.app.vault.getAbstractFileByPath).mockImplementation(
			(p: string) => existingFiles.get(p) ?? null,
		);
		vi.spyOn(dailyNoteService, 'listDailyNotesInRange').mockResolvedValue([]);
		vi.spyOn(dailyNoteService, 'resolvePeriodicNoteConfig').mockResolvedValue({
			period: 'weekly',
			folder: '',
			format: 'YYYY-[W]ww',
			template: '',
			source: 'default',
		});

		const pendingMorning: { resolve: ((file: TFile) => void) | null } = { resolve: null };
		const createStarterSpy = vi
			.spyOn(dailyTemplates, 'createStarterDailyTemplateFile')
			.mockImplementation(async (_app, kind) => {
				if (kind === 'morning') {
					return await new Promise<TFile>((resolve) => {
						pendingMorning.resolve = (f) => {
							existingFiles.set(f.path, f);
							resolve(f);
						};
					});
				}
				existingFiles.set(createdRollup.path, createdRollup);
				return createdRollup;
			});

		const manager = new DailyNoteManager(plugin);
		container = document.createElement('div');
		document.body.appendChild(container);
		instance = mount(DailyHubPanel, {
			target: container,
			props: { plugin, manager },
		});
		await flushAsync();

		// 모닝(미선택): 샘플 생성 버튼 표시, 이브닝(누락): 미노출
		const morningBar = container.querySelector('[data-daily-template-bar="morning"]');
		const eveningBar = container.querySelector('[data-daily-template-bar="evening"]');
		const morningCreateBtn = morningBar?.querySelector(
			'[data-daily-template-action="create-starter"]',
		) as HTMLButtonElement | null;
		expect(morningCreateBtn).not.toBeNull();
		expect(morningCreateBtn?.textContent?.trim()).toBe(t('dailyNote.templates.createSampleBtn'));
		expect(morningCreateBtn?.title).toBe(t('dailyNote.templates.createSampleTooltip'));
		expect(
			eveningBar?.querySelector('[data-daily-template-action="create-starter"]'),
		).toBeNull();

		// 연타 시 중복 생성 방지 (생성 중 버튼 비활성화 & 1회만 호출)
		morningCreateBtn?.click();
		flushSync();
		expect(morningCreateBtn?.disabled).toBe(true);
		morningCreateBtn?.click();
		expect(createStarterSpy).toHaveBeenCalledTimes(1);
		expect(createStarterSpy).toHaveBeenCalledWith(plugin.app, 'morning');

		// 생성 완료 후 설정 적용, 새 탭 열기, 칩 전환 및 샘플 생성 버튼 숨김 확인
		pendingMorning.resolve?.(createdMorning);
		await flushAsync();

		expect(saveSettingsSpy).toHaveBeenCalledTimes(1);
		expect(plugin.settings.dailyNote?.customBriefingTemplatePath).toBe(createdMorning.path);
		expect(getLeafSpy).toHaveBeenCalledWith('tab');
		expect(openFileSpy).toHaveBeenCalledWith(createdMorning);
		expect(morningBar?.querySelector('.lumina-daily-tpl-chip')?.textContent?.trim()).toBe(
			createdMorning.basename,
		);
		expect(
			morningBar?.querySelector('[data-daily-template-action="create-starter"]'),
		).toBeNull();

		// 회고 탭(미선택)에서도 샘플 생성 버튼 동작 및 적용 후 숨김 확인
		setDailyActiveTab('rollup');
		await flushAsync();
		const rollupBar = container.querySelector('[data-daily-template-bar="rollup"]');
		const rollupCreateBtn = rollupBar?.querySelector(
			'[data-daily-template-action="create-starter"]',
		) as HTMLButtonElement | null;
		expect(rollupCreateBtn).not.toBeNull();

		rollupCreateBtn?.click();
		await flushAsync();
		expect(createStarterSpy).toHaveBeenCalledWith(plugin.app, 'rollup');
		expect(plugin.settings.dailyNote?.customRollupTemplatePath).toBe(createdRollup.path);
		expect(openFileSpy).toHaveBeenCalledWith(createdRollup);
		expect(rollupBar?.querySelector('.lumina-daily-tpl-chip')?.textContent?.trim()).toBe(
			createdRollup.basename,
		);
		expect(
			rollupBar?.querySelector('[data-daily-template-action="create-starter"]'),
		).toBeNull();
	});

	it('브리핑·랩업 및 회고 스트리밍 미리보기에서 바닥 자동 스크롤과 사용자 상향 스크롤 일시 중지가 동작한다', async () => {
		const { plugin } = createMockPlugin();
		const manager = new DailyNoteManager(plugin);
		const rafQueue: FrameRequestCallback[] = [];
		const rafSpy = vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => {
			rafQueue.push(cb);
			return rafQueue.length;
		});
		const cafSpy = vi.spyOn(window, 'cancelAnimationFrame').mockImplementation(() => {});

		const flushAutoScroll = async (): Promise<void> => {
			await tick();
			await Promise.resolve();
			await Promise.resolve();
		};

		const attachMockScroll = (box: HTMLDivElement, initialHeight: number, clientHeight: number) => {
			const state = { scrollHeight: initialHeight, clientHeight, scrollTop: 0 };
			Object.defineProperty(box, 'scrollHeight', { get: () => state.scrollHeight, configurable: true });
			Object.defineProperty(box, 'clientHeight', { get: () => state.clientHeight, configurable: true });
			Object.defineProperty(box, 'scrollTop', {
				get: () => state.scrollTop,
				set: (v: number) => {
					state.scrollTop = Math.max(0, Math.min(v, state.scrollHeight - state.clientHeight));
				},
				configurable: true,
			});
			box.scrollTo = vi.fn((opts?: ScrollToOptions) => {
				if (opts && typeof opts.top === 'number') {
					state.scrollTop = Math.max(0, Math.min(opts.top, state.scrollHeight - state.clientHeight));
				}
			}) as unknown as HTMLElement['scrollTo'];
			return state;
		};

		try {
			patchDailyState({
				activeTab: 'briefing',
				isBriefingRunning: true,
				activeBriefingMode: 'morning',
				briefingStreamingMarkdown: '- 오늘의 핵심 맥락',
			});

			container = document.createElement('div');
			document.body.appendChild(container);
			instance = mount(DailyHubPanel, {
				target: container,
				props: { plugin, manager },
			});
			flushSync();

			const briefingBox = container.querySelector('.lumina-daily-streaming-box') as HTMLDivElement | null;
			expect(briefingBox).not.toBeNull();
			expect(container.querySelector('.lumina-daily-hub')?.classList.contains('is-briefing-fill')).toBe(true);
			expect(container.querySelector('.lumina-daily-hub__cards')?.classList.contains('is-compact-desktop')).toBe(true);
			expect(briefingBox?.classList.contains('is-desktop-fill')).toBe(true);
			if (!briefingBox) return;

			const briefingScroll = attachMockScroll(briefingBox, 600, 200);
			patchDailyState({ briefingStreamingMarkdown: '- 오늘의 핵심 맥락\n- 우선순위 1' });
			flushSync();
			await flushAutoScroll();
			expect(briefingScroll.scrollTop).toBe(400);

			// 사용자가 위로 올리면 자동 스크롤 일시 중지
			briefingScroll.scrollTop = 100;
			briefingBox.dispatchEvent(new Event('scroll'));
			while (rafQueue.length > 0) {
				rafQueue.shift()?.(performance.now());
			}
			briefingScroll.scrollHeight = 800;
			patchDailyState({ briefingStreamingMarkdown: '- 오늘의 핵심 맥락\n- 우선순위 1\n- 우선순위 2' });
			flushSync();
			await flushAutoScroll();
			expect(briefingScroll.scrollTop).toBe(100);

			// 회고 탭 스트리밍 미리보기 전환 및 자동 스크롤 검증
			patchDailyState({
				activeTab: 'rollup',
				isRollupRunning: true,
				rollupStreamingMarkdown: '## 주요 성과',
				rollupMarkdown: '## 이전 초안',
			});
			flushSync();

			const rollupBox = container.querySelector('.lumina-daily-streaming-box') as HTMLDivElement | null;
			expect(rollupBox).not.toBeNull();
			expect(container.querySelector('.lumina-daily-preview')).toBeNull();
			if (!rollupBox) return;

			const rollupScroll = attachMockScroll(rollupBox, 750, 250);
			patchDailyState({ rollupStreamingMarkdown: '## 주요 성과\n- 프로젝트 완료' });
			flushSync();
			await flushAutoScroll();
			expect(rollupScroll.scrollTop).toBe(500);

			rollupScroll.scrollTop = 80;
			rollupBox.dispatchEvent(new Event('scroll'));
			while (rafQueue.length > 0) {
				rafQueue.shift()?.(performance.now());
			}
			rollupScroll.scrollHeight = 950;
			patchDailyState({ rollupStreamingMarkdown: '## 주요 성과\n- 프로젝트 완료\n## 다음 주 제안' });
			flushSync();
			await flushAutoScroll();
			expect(rollupScroll.scrollTop).toBe(80);
		} finally {
			rafSpy.mockRestore();
			cafSpy.mockRestore();
		}
	});

	it('회고 탭은 볼트 변경 시 노트 수를 자동 갱신하고, settingsStore 폴더 변경·Pro 다운그레이드·중복 저장 방지를 반영한다', async () => {
		setEntitlementState({
			tier: 'pro',
			status: 'active',
			enabledFeatures: new Set(ALL_PRO_FEATURES),
		});
		const listeners = new Map<string, Array<() => void>>();
		const { plugin } = createMockPlugin('InitialReviews');
		const vault = plugin.app.vault as unknown as {
			on: ReturnType<typeof vi.fn>;
			offref: ReturnType<typeof vi.fn>;
		};
		vault.on = vi.fn((event: string, cb: () => void) => {
			const list = listeners.get(event) ?? [];
			list.push(cb);
			listeners.set(event, list);
			return { event, cb };
		});
		vault.offref = vi.fn();

		let entries: dailyNoteService.DailyNoteEntry[] = [];
		const listSpy = vi
			.spyOn(dailyNoteService, 'listDailyNotesInRange')
			.mockImplementation(async () => entries);
		vi.spyOn(dailyNoteService, 'resolvePeriodicNoteConfig').mockResolvedValue({
			period: 'weekly',
			folder: '',
			format: 'YYYY-[W]ww',
			template: '',
			source: 'default',
		});
		vi.spyOn(MarkdownRenderer, 'render').mockResolvedValue(undefined);

		setDailyActiveTab('rollup');
		patchDailyState({
			rollupPeriod: 'monthly',
			startDate: '2026-11-27',
			endDate: '2026-12-26',
			rollupTitle: 'My Review',
			rollupMarkdown: '## Draft',
		});

		const manager = new DailyNoteManager(plugin);
		container = document.createElement('div');
		document.body.appendChild(container);
		instance = mount(DailyHubPanel, {
			target: container,
			props: { plugin, manager },
		});
		await flushAsync();

		// 초기 0건 → 생성 버튼 비활성화 & 예상 경로 InitialReviews
		const genBtn = container.querySelector(
			'button.lumina-daily-generate-btn',
		) as HTMLButtonElement | null;
		expect(genBtn?.disabled).toBe(true);
		expect(container.querySelector('.lumina-daily-save-path')?.textContent).toContain(
			'InitialReviews/My Review.md',
		);

		// 볼트 파일 create 이벤트 발생 → 노트 수 자동 갱신 & 생성 버튼 활성화
		entries = [makeDailyEntry('2026-12-25')];
		for (const cb of listeners.get('create') ?? []) cb();
		await flushAsync();
		expect(listSpy.mock.calls.length).toBeGreaterThanOrEqual(2);
		expect(genBtn?.disabled).toBe(false);

		// 설정 탭에서 rollupOutputFolder 변경(settingsStore 갱신) → 예상 저장 경로 즉시 반영
		plugin.settings.dailyNote = {
			...plugin.settings.dailyNote,
			rollupOutputFolder: 'UpdatedReviews',
		};
		syncSettingsStore(plugin.settings);
		await flushAsync();
		expect(container.querySelector('.lumina-daily-save-path')?.textContent).toContain(
			'UpdatedReviews/My Review.md',
		);

		// isSavingRollup === true일 때 저장 버튼 비활성화
		const saveBtn = Array.from(
			container.querySelectorAll('.lumina-daily-preview button.mod-cta'),
		).find((b) => b.textContent?.trim() === t('dailyNote.rollup.saveBtn')) as HTMLButtonElement | undefined;
		expect(saveBtn?.disabled).toBe(false);
		patchDailyState({ isSavingRollup: true });
		flushSync();
		expect(saveBtn?.disabled).toBe(true);
		patchDailyState({ isSavingRollup: false });

		// Pro → Free 런타임 다운그레이드 → monthly 프리셋이 weekly로 자동 복구
		resetEntitlementState();
		await flushAsync();
		const presets = Array.from(
			container.querySelectorAll('.lumina-daily-preset'),
		) as HTMLButtonElement[];
		expect(presets[0]?.classList.contains('is-active')).toBe(true);
	});

	it('커스텀 회고 기간 검증(start>end, 90일 초과), 충돌 회피 미리보기, 저장 노트 열기 버튼, 메모리 스코프 배지를 지원한다', async () => {
		setEntitlementState({
			tier: 'pro',
			status: 'active',
			enabledFeatures: new Set(ALL_PRO_FEATURES),
		});
		const existingFile = makeDailyEntry('My Review', 'Reviews').file;
		const { plugin, getLeafSpy, openFileSpy } = createMockPlugin('Reviews');
		vi.mocked(plugin.app.vault.getAbstractFileByPath).mockImplementation((p: string) =>
			p === existingFile.path ? existingFile : null,
		);
		vi.spyOn(dailyNoteService, 'listDailyNotesInRange').mockResolvedValue([
			makeDailyEntry('2026-12-25'),
		]);
		vi.spyOn(dailyNoteService, 'resolvePeriodicNoteConfig').mockResolvedValue({
			period: 'weekly',
			folder: 'Reviews',
			format: 'YYYY-[W]ww',
			template: '',
			source: 'periodic-notes',
		});
		vi.spyOn(MarkdownRenderer, 'render').mockResolvedValue(undefined);

		setDailyActiveTab('rollup');
		patchDailyState({
			rollupPeriod: 'custom',
			startDate: '2026-12-25',
			endDate: '2026-12-20',
			rollupTitle: 'My Review',
			rollupMarkdown: '## Draft',
			savedRollupPath: null,
			memoryCandidates: [
				{ id: 'g1', scope: 'global', content: 'Global pref', reason: 'r1' },
				{ id: 'p1', scope: 'project', content: 'Project rule', reason: 'r2' },
			],
		});

		const manager = new DailyNoteManager(plugin);
		container = document.createElement('div');
		document.body.appendChild(container);
		instance = mount(DailyHubPanel, {
			target: container,
			props: { plugin, manager },
		});
		await flushAsync();

		const genBtn = container.querySelector('button.lumina-daily-generate-btn') as HTMLButtonElement | null;
		// 1) startDate > endDate → invalidDateRange 경고 & 버튼 비활성화
		expect(container.querySelector('.lumina-daily-range-warning')?.textContent?.trim()).toBe(
			t('dailyNote.rollup.invalidDateRange'),
		);
		expect(container.querySelector('.lumina-daily-empty-hint')).toBeNull();
		expect(genBtn?.disabled).toBe(true);

		// 2) Pro 90일 초과 → rangeExceedsMax 경고 & 버튼 비활성화
		patchDailyState({ startDate: '2026-01-01', endDate: '2026-12-25' });
		await flushAsync();
		expect(container.querySelector('.lumina-daily-range-warning')?.textContent?.trim()).toBe(
			t('dailyNote.rollup.rangeExceedsMax', { max: 90 }),
		);
		expect(genBtn?.disabled).toBe(true);

		// 3) previewSavePath 충돌 회피 (_2.md) 반영
		expect(container.querySelector('.lumina-daily-save-path')?.textContent).toContain(
			'Reviews/My Review_2.md',
		);

		// 4) 회고 저장 전에도 AI Memory 후보 및 스코프 배지(Global/Project)가 즉시 표시됨
		const scopes = Array.from(container.querySelectorAll('.lumina-daily-memory__scope')).map((el) =>
			el.textContent?.trim(),
		);
		expect(scopes).toEqual([t('chat.memory.scopeGlobal'), t('chat.memory.scopeProject')]);

		// 5) 저장 완료 후 경로 버튼 클릭 시 새 탭으로 노트 열기
		patchDailyState({ savedRollupPath: existingFile.path });
		await flushAsync();
		const savedBtn = container.querySelector('button.lumina-daily-saved-label') as HTMLButtonElement | null;
		expect(savedBtn).not.toBeNull();
		savedBtn?.click();
		await flushAsync();
		expect(getLeafSpy).toHaveBeenCalledWith('tab');
		expect(openFileSpy).toHaveBeenCalledWith(existingFile);
	});

	it('저장한 회고 노트가 삭제되면 저장 버튼이 신규 저장으로 복원되고 사라진 노트 링크도 즉시 숨겨진다', async () => {
		setEntitlementState({
			tier: 'pro',
			status: 'active',
			enabledFeatures: new Set(ALL_PRO_FEATURES),
		});
		const { plugin } = createMockPlugin('Reviews');
		const savedFile = makeDailyEntry('Weekly Review', 'Reviews').file;
		let existsInVault = true;
		const vaultHandlers = new Map<string, Array<(...args: unknown[]) => void>>();
		const vaultAny = plugin.app.vault as unknown as {
			getAbstractFileByPath: ReturnType<typeof vi.fn>;
			on: ReturnType<typeof vi.fn>;
			offref: ReturnType<typeof vi.fn>;
		};
		vaultAny.getAbstractFileByPath = vi.fn((p: string) =>
			existsInVault && p === savedFile.path ? savedFile : null,
		);
		vaultAny.on = vi.fn((eventName: string, cb: (...args: unknown[]) => void) => {
			const list = vaultHandlers.get(eventName) ?? [];
			list.push(cb);
			vaultHandlers.set(eventName, list);
			return { eventName, cb };
		});
		vaultAny.offref = vi.fn();

		vi.spyOn(dailyNoteService, 'listDailyNotesInRange').mockResolvedValue([
			makeDailyEntry('2026-12-25'),
		]);
		vi.spyOn(dailyNoteService, 'resolvePeriodicNoteConfig').mockResolvedValue({
			period: 'weekly',
			folder: 'Reviews',
			format: 'YYYY-[W]ww',
			template: '',
			source: 'default',
		});
		vi.spyOn(MarkdownRenderer, 'render').mockResolvedValue(undefined);

		setDailyActiveTab('rollup');
		patchDailyState({
			rollupTitle: 'Weekly Review',
			rollupMarkdown: '## Draft v1',
			savedRollupPath: savedFile.path,
			savedRollupSnapshot: { folder: 'Reviews', title: 'Weekly Review', markdown: '## Draft v1' },
		});

		const manager = new DailyNoteManager(plugin);
		container = document.createElement('div');
		document.body.appendChild(container);
		instance = mount(DailyHubPanel, {
			target: container,
			props: { plugin, manager },
		});
		await flushAsync();

		const saveBtn = container.querySelector('.lumina-daily-preview button.mod-cta') as HTMLButtonElement;
		expect(saveBtn.textContent?.trim()).toBe(t('dailyNote.rollup.updateBtn'));
		expect(saveBtn.disabled).toBe(true);
		expect(container.querySelector('button.lumina-daily-saved-label')).not.toBeNull();

		// 저장된 회고 노트 삭제 이벤트 발생
		existsInVault = false;
		for (const cb of vaultHandlers.get('delete') ?? []) {
			cb(savedFile);
		}
		await flushAsync();

		// 링크는 즉시 사라지고 저장 버튼은 신규 저장 상태로 활성화되어야 한다
		expect(container.querySelector('button.lumina-daily-saved-label')).toBeNull();
		expect(saveBtn.textContent?.trim()).toBe(t('dailyNote.rollup.saveBtn'));
		expect(saveBtn.disabled).toBe(false);

		// 파일이 삭제되어 미저장 초안 상태이므로 재생성 클릭 시 확인 바가 노출된다
		const genBtn = container.querySelector('button.lumina-daily-generate-btn') as HTMLButtonElement;
		genBtn.click();
		flushSync();
		expect(container.querySelector('.lumina-daily-confirm-bar')).not.toBeNull();
	});

	it('창 포커스 복귀 시 자정 경과를 감지해 주간/월간 프리셋만 갱신하고 custom 범위는 보존한다', async () => {
		vi.useFakeTimers();
		try {
			vi.setSystemTime(new Date(2026, 11, 25, 23, 59, 0));
			setEntitlementState({
				tier: 'pro',
				status: 'active',
				enabledFeatures: new Set(ALL_PRO_FEATURES),
			});
			const { plugin } = createMockPlugin();
			vi.spyOn(dailyNoteService, 'getDailyNotePath').mockImplementation(
				async (_app, date) => `Daily/${date}.md`,
			);
			vi.spyOn(dailyNoteService, 'listDailyNotesInRange').mockResolvedValue([]);
			vi.spyOn(dailyNoteService, 'resolvePeriodicNoteConfig').mockResolvedValue({
				period: 'weekly',
				folder: '',
				format: 'YYYY-[W]ww',
				template: '',
				source: 'default',
			});

			const manager = new DailyNoteManager(plugin);
			container = document.createElement('div');
			document.body.appendChild(container);
			instance = mount(DailyHubPanel, {
				target: container,
				props: { plugin, manager },
			});
			await flushAsync();
			expect(container.querySelector('.lumina-daily-target-bar__path')?.textContent?.trim()).toBe(
				'Daily/2026-12-25.md',
			);

			// 자정 경과 후 window focus 이벤트 → 주간 프리셋과 브리핑 타깃 자동 갱신
			vi.setSystemTime(new Date(2026, 11, 26, 0, 5, 0));
			window.dispatchEvent(new Event('focus'));
			await flushAsync();
			expect(container.querySelector('.lumina-daily-target-bar__path')?.textContent?.trim()).toBe(
				'Daily/2026-12-26.md',
			);
			setDailyActiveTab('rollup');
			await flushAsync();
			expect(container.querySelector('.lumina-daily-summary-dates')?.textContent).toContain(
				'2026-12-20 → 2026-12-26',
			);

			// custom 범위 지정 후 다음 날 focus → custom 범위는 덮어쓰지 않음
			patchDailyState({
				rollupPeriod: 'custom',
				startDate: '2026-12-01',
				endDate: '2026-12-10',
			});
			await flushAsync();
			vi.setSystemTime(new Date(2026, 11, 27, 0, 5, 0));
			window.dispatchEvent(new Event('focus'));
			await flushAsync();
			expect(container.querySelector('.lumina-daily-summary-dates')?.textContent).toContain(
				'2026-12-01 → 2026-12-10',
			);
		} finally {
			vi.useRealTimers();
		}
	});

	it('헤더에 현재 LLM 모델 칩·설정 버튼과 미설정 시 경고 배너 및 생성 버튼 비활성화를 표시한다', async () => {
		const { plugin } = createMockPlugin();
		plugin.settings.connections = {
			...plugin.settings.connections,
			providers: [],
			taskProviderId: '',
			taskModelId: '',
		};
		syncSettingsStore({ ...plugin.settings });
		const navigateToSpy = vi.fn();
		const openSpy = vi.fn();
		const openTabByIdSpy = vi.fn();
		(plugin as unknown as { settingTab: { navigateTo: typeof navigateToSpy } }).settingTab = {
			navigateTo: navigateToSpy,
		};
		(plugin.app as unknown as { setting: { open: typeof openSpy; openTabById: typeof openTabByIdSpy } }).setting = {
			open: openSpy,
			openTabById: openTabByIdSpy,
		};

		const manager = new DailyNoteManager(plugin);
		container = document.createElement('div');
		document.body.appendChild(container);
		instance = mount(DailyHubPanel, {
			target: container,
			props: { plugin, manager },
		});
		await flushAsync();

		// 1) 프로바이더 미설정 상태: 경고 배너 표시 + 브리핑 버튼 비활성 + 설정 열기 클릭 시 connections 이동
		const warning = container.querySelector('.lumina-daily-model-warning');
		expect(warning).not.toBeNull();
		expect(container.querySelector('.lumina-daily-model-chip')).toBeNull();
		const briefingBtnsDisabled = Array.from(
			container.querySelectorAll('button.lumina-daily-card__btn'),
		) as HTMLButtonElement[];
		expect(briefingBtnsDisabled.every((b) => b.disabled)).toBe(true);
		(warning?.querySelector('button') as HTMLButtonElement | null)?.click();
		expect(navigateToSpy).toHaveBeenCalledWith('connections');
		expect(openSpy).toHaveBeenCalledTimes(1);

		// 롤업 탭 생성 버튼도 미설정 시 비활성
		vi.spyOn(dailyNoteService, 'listDailyNotesInRange').mockResolvedValue([makeDailyEntry('2026-12-25')]);
		setDailyActiveTab('rollup');
		await flushAsync();
		const rollupGenBtn = container.querySelector('button.lumina-daily-generate-btn') as HTMLButtonElement | null;
		expect(rollupGenBtn?.disabled).toBe(true);

		// 2) 검증된 비-CLI 모델 설정 시 모델 칩 표시, 경고 배너 숨김 및 버튼 활성화
		plugin.settings.connections = {
			...plugin.settings.connections,
			providers: [
				{
					id: 'openai-1',
					type: 'openai',
					credential: 'sk-test',
					baseUrl: 'https://api.openai.com/v1',
					availableModels: ['gpt-4o-mini'],
					isVerified: true,
				},
			],
			taskProviderId: 'openai-1',
			taskModelId: 'gpt-4o-mini',
		};
		syncSettingsStore({ ...plugin.settings });
		await flushAsync();

		expect(container.querySelector('.lumina-daily-model-warning')).toBeNull();
		expect(container.querySelector('.lumina-daily-model-chip__text')?.textContent?.trim()).toBe(
			'gpt-4o-mini',
		);
		expect(rollupGenBtn?.disabled).toBe(false);
		setDailyActiveTab('briefing');
		await flushAsync();
		const briefingBtnsEnabled = Array.from(
			container.querySelectorAll('button.lumina-daily-card__btn'),
		) as HTMLButtonElement[];
		expect(briefingBtnsEnabled.every((b) => !b.disabled)).toBe(true);

		// 헤더 설정 버튼 클릭 시 workflows > daily-note 아코디언 이동
		navigateToSpy.mockClear();
		(container.querySelector('button.lumina-daily-settings-btn') as HTMLButtonElement | null)?.click();
		expect(navigateToSpy).toHaveBeenCalledWith('workflows', '.lumina-daily-accordion');
	});

	it('오늘 노트에 동일 날짜 브리핑이 있으면 아침/저녁 전용 문구의 확인 바를 표시하고 자동 소멸하지 않는다', async () => {
		vi.useFakeTimers();
		try {
			const todayIso = dailyNoteService.getTodayIsoDate();
			const targetPath = `Daily/${todayIso}.md`;
			const dailyFile = makeDailyEntry(todayIso, 'Daily').file;
			vi.spyOn(dailyNoteService, 'getDailyNotePath').mockResolvedValue(targetPath);

			const { plugin } = createMockPlugin();
			vi.mocked(plugin.app.vault.getAbstractFileByPath).mockImplementation((p: string) =>
				p === targetPath ? dailyFile : null,
			);
			(plugin.app.vault as unknown as { read: ReturnType<typeof vi.fn> }).read = vi
				.fn()
				.mockResolvedValue(`> [!tip]- Morning Briefing (${todayIso})\n> - Old item\n`);

			const manager = new DailyNoteManager(plugin);
			const runSpy = vi.spyOn(manager, 'runBriefingInHub').mockResolvedValue(undefined);

			container = document.createElement('div');
			document.body.appendChild(container);
			instance = mount(DailyHubPanel, {
				target: container,
				props: { plugin, manager },
			});
			await flushAsync();

			const morningBtn = container.querySelectorAll('button.lumina-daily-card__btn')[0] as HTMLButtonElement;
			morningBtn.click();
			await flushAsync();

			expect(runSpy).not.toHaveBeenCalled();
			const confirmBar = container.querySelector('.lumina-daily-confirm-bar');
			expect(confirmBar).not.toBeNull();
			expect(confirmBar?.textContent).toContain(
				t('dailyNote.briefing.duplicateConfirmMorningPrompt'),
			);

			// 10초가 지나도 자동으로 사라지지 않아야 함
			vi.advanceTimersByTime(10000);
			flushSync();
			expect(container.querySelector('.lumina-daily-confirm-bar')).not.toBeNull();

			const replaceBtn = Array.from(confirmBar?.querySelectorAll('button') ?? []).find(
				(b) => b.textContent?.trim() === t('dailyNote.briefing.replaceExistingBtn'),
			) as HTMLButtonElement | undefined;
			replaceBtn?.click();
			await flushAsync();

			expect(runSpy).toHaveBeenCalledWith('morning', { conflictStrategy: 'replace' });
			expect(container.querySelector('.lumina-daily-confirm-bar')).toBeNull();
		} finally {
			vi.useRealTimers();
		}
	});

	it('롤업 재저장 시 동일 경로 파일이 존재하면 업데이트 버튼·비활성 상태를 제어하고, 노트 칩 클릭으로 노트를 연다', async () => {
		const dailyEntry = makeDailyEntry('2026-12-25', 'Daily');
		const savedFile = makeDailyEntry('Weekly Review', 'Reviews').file;
		const { plugin, getLeafSpy, openFileSpy } = createMockPlugin('Reviews');
		vi.mocked(plugin.app.vault.getAbstractFileByPath).mockImplementation((p: string) => {
			if (p === savedFile.path) return savedFile;
			if (p === dailyEntry.path) return dailyEntry.file;
			return null;
		});
		vi.spyOn(dailyNoteService, 'listDailyNotesInRange').mockResolvedValue([dailyEntry]);
		vi.spyOn(MarkdownRenderer, 'render').mockResolvedValue(undefined);

		setDailyActiveTab('rollup');
		patchDailyState({
			rollupTitle: 'Weekly Review',
			rollupMarkdown: '## Draft v1',
			savedRollupPath: savedFile.path,
			savedRollupSnapshot: { folder: 'Reviews', title: 'Weekly Review', markdown: '## Draft v1' },
		});

		const manager = new DailyNoteManager(plugin);
		container = document.createElement('div');
		document.body.appendChild(container);
		instance = mount(DailyHubPanel, {
			target: container,
			props: { plugin, manager },
		});
		await flushAsync();

		// 1) 미수정 재저장 상태 -> "변경 사항 업데이트" + 비활성
		const saveBtn = container.querySelector('.lumina-daily-preview button.mod-cta') as HTMLButtonElement;
		expect(saveBtn.textContent?.trim()).toBe(t('dailyNote.rollup.updateBtn'));
		expect(saveBtn.disabled).toBe(true);
		expect(container.querySelector('.lumina-daily-save-path')?.textContent).toContain(
			'Reviews/Weekly Review.md',
		);

		// 1-2) 슬래시가 포함된 동등 폴더 오버라이드('Reviews/') -> 정규화 비교로 계속 비활성 유지
		patchDailyState({ rollupFolderOverride: 'Reviews/' });
		flushSync();
		expect(saveBtn.disabled).toBe(true);
		patchDailyState({ rollupFolderOverride: null });
		flushSync();

		// 2) 본문 수정 -> 버튼 활성화
		patchDailyState({ rollupMarkdown: '## Draft v2' });
		flushSync();
		expect(saveBtn.disabled).toBe(false);

		// 3) 제목 변경 -> 신규 저장 라벨로 전환
		patchDailyState({ rollupTitle: 'Weekly Review New' });
		flushSync();
		expect(saveBtn.textContent?.trim()).toBe(t('dailyNote.rollup.saveBtn'));

		// 4) 발견된 데일리노트 칩 클릭 -> 새 탭으로 해당 노트 열기
		const expandBtn = container.querySelector('button.lumina-daily-summary-count.is-expandable') as HTMLButtonElement;
		expandBtn.click();
		flushSync();
		const chipBtn = container.querySelector('button.lumina-daily-note-chip') as HTMLButtonElement | null;
		expect(chipBtn).not.toBeNull();
		chipBtn?.click();
		await flushAsync();
		expect(getLeafSpy).toHaveBeenCalledWith('tab');
		expect(openFileSpy).toHaveBeenCalledWith(dailyEntry.file);

		// 5) 충돌 회피(_2.md)로 저장된 직후에도 미수정이면 업데이트 버튼 + 비활성 유지, 본문 수정 시 활성화
		const suffixedFile = makeDailyEntry('Weekly Review_2', 'Reviews').file;
		vi.mocked(plugin.app.vault.getAbstractFileByPath).mockImplementation((p: string) =>
			p === suffixedFile.path ? suffixedFile : null,
		);
		patchDailyState({
			rollupTitle: 'Weekly Review',
			rollupMarkdown: '## Draft v1',
			savedRollupPath: suffixedFile.path,
			savedRollupSnapshot: { folder: 'Reviews', title: 'Weekly Review', markdown: '## Draft v1' },
		});
		flushSync();
		expect(saveBtn.textContent?.trim()).toBe(t('dailyNote.rollup.updateBtn'));
		expect(saveBtn.disabled).toBe(true);
		patchDailyState({ rollupMarkdown: '## Draft v2' });
		flushSync();
		expect(saveBtn.textContent?.trim()).toBe(t('dailyNote.rollup.updateBtn'));
		expect(saveBtn.disabled).toBe(false);
	});

	it('회고 생성 중 기간 선택·날짜 입력·이전 초안/메모리 후보를 잠그고 취소 시 복구하며 memory 단계에서는 초안을 읽기 전용으로 노출한다', async () => {
		setEntitlementState({
			tier: 'pro',
			status: 'active',
			enabledFeatures: new Set(ALL_PRO_FEATURES),
		});
		const { plugin } = createMockPlugin('Reviews');
		vi.spyOn(dailyNoteService, 'listDailyNotesInRange').mockResolvedValue([
			makeDailyEntry('2026-12-25'),
		]);
		vi.spyOn(dailyNoteService, 'resolvePeriodicNoteConfig').mockResolvedValue({
			period: 'weekly',
			folder: 'Reviews',
			format: 'YYYY-[W]ww',
			template: '',
			source: 'periodic-notes',
		});
		vi.spyOn(MarkdownRenderer, 'render').mockResolvedValue(undefined);

		setDailyActiveTab('rollup');
		patchDailyState({
			rollupPeriod: 'custom',
			startDate: '2026-12-20',
			endDate: '2026-12-26',
			rollupTitle: 'Existing Draft',
			rollupMarkdown: '## Existing Draft Body',
			rollupDraftPeriod: 'weekly',
			rollupDraftStartDate: '2026-12-20',
			rollupDraftEndDate: '2026-12-26',
			memoryCandidates: [
				{ id: 'c1', scope: 'global', content: 'Old memory candidate', reason: 'r1' },
			],
		});

		const manager = new DailyNoteManager(plugin);
		container = document.createElement('div');
		document.body.appendChild(container);
		instance = mount(DailyHubPanel, {
			target: container,
			props: { plugin, manager },
		});
		await flushAsync();

		// 재생성 시작(스트리밍 전 대기/청크 구간: rollupStreamingMarkdown === '')
		patchDailyState({
			isRollupRunning: true,
			rollupProgress: { stage: 'chunk', current: 1, total: 2 },
			rollupStreamingMarkdown: '',
		});
		flushSync();

		const presets = Array.from(
			container.querySelectorAll('.lumina-daily-preset'),
		) as HTMLButtonElement[];
		expect(presets).toHaveLength(3);
		expect(presets.every((b) => b.disabled)).toBe(true);

		const dateInputs = Array.from(
			container.querySelectorAll('.lumina-daily-dates input[type="date"]'),
		) as HTMLInputElement[];
		expect(dateInputs).toHaveLength(2);
		expect(dateInputs.every((inp) => inp.disabled)).toBe(true);

		// 이전 초안 프리뷰와 이전 메모리 후보 숨김
		expect(container.querySelector('.lumina-daily-preview')).toBeNull();
		expect(container.querySelector('.lumina-daily-memory')).toBeNull();

		// memory 추출 단계에서는 새 초안을 노출하되 제목·폴더·저장 버튼을 잠금
		patchDailyState({
			rollupProgress: { stage: 'memory', current: 1, total: 1 },
		});
		flushSync();

		expect(container.querySelector('.lumina-daily-preview')).not.toBeNull();
		expect(
			(container.querySelector('#lumina-rollup-title') as HTMLInputElement | null)?.disabled,
		).toBe(true);
		expect(
			(container.querySelector('#lumina-rollup-folder') as HTMLInputElement | null)?.disabled,
		).toBe(true);
		const saveBtnLocked = Array.from(
			container.querySelectorAll('.lumina-daily-preview button.mod-cta'),
		).find((b) => b.textContent?.trim() === t('dailyNote.rollup.saveBtn')) as HTMLButtonElement | undefined;
		expect(saveBtnLocked?.disabled).toBe(true);
		expect(container.querySelector('.lumina-daily-memory')).toBeNull();

		// 실행 종료(취소 포함) 시 기간 선택·이전 초안 편집/저장·메모리 후보 복구
		patchDailyState({
			isRollupRunning: false,
			rollupProgress: null,
		});
		flushSync();

		expect(presets.every((b) => !b.disabled)).toBe(true);
		expect(dateInputs.every((inp) => !inp.disabled)).toBe(true);
		expect(
			(container.querySelector('#lumina-rollup-title') as HTMLInputElement | null)?.disabled,
		).toBe(false);
		expect(
			(container.querySelector('#lumina-rollup-folder') as HTMLInputElement | null)?.disabled,
		).toBe(false);
		const saveBtnUnlocked = Array.from(
			container.querySelectorAll('.lumina-daily-preview button.mod-cta'),
		).find((b) => b.textContent?.trim() === t('dailyNote.rollup.saveBtn')) as HTMLButtonElement | undefined;
		expect(saveBtnUnlocked?.disabled).toBe(false);
		expect(container.querySelector('.lumina-daily-memory')).not.toBeNull();
	});
});
