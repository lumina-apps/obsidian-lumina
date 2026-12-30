import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import * as fs from 'fs';
import * as path from 'path';
import { mount, unmount, flushSync } from 'svelte';
import { TFile, Platform, type App } from 'obsidian';
import type LuminaPlugin from '../../../../main';
import { DEFAULT_SETTINGS } from '../../../../core/settings/defaultSettings';
import { resetBatchStore, getBatchState } from '../../../../core/store/batchStore';
import { initProjectStore, setActiveProject } from '../../../../core/store/projectStore';
import { DEFAULT_PROJECT_ID } from '../../../../shared/types/project.types';
import { BATCH_STUDIO_VIEW_TYPE } from '../../../../shared/constants/viewTypes';
import * as viewHelper from '../../../../core/views/viewHelper';
import { DEFAULT_ORPHAN_PREFERENCES } from '../../../../shared/utils/orphanUtils';
import { t } from '../../../../shared/locales/helpers';
import {
	resetEntitlementState,
	setEntitlementState,
} from '../../../../core/store/entitlementStore';
import BatchOrphanTab from '../../ui/BatchOrphanTab.svelte';

function makeFile(path: string, size = 200): TFile {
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

describe('BatchOrphanTab HITL 확인 다이얼로그 (ORP-10)', () => {
	let container: HTMLDivElement;

	beforeEach(() => {
		resetBatchStore();
		setEntitlementState({
			tier: 'pro',
			status: 'active',
			enabledFeatures: new Set(['vault-health']),
		});
		container = document.createElement('div');
		document.body.appendChild(container);
	});

	afterEach(() => {
		container.remove();
		resetBatchStore();
		resetEntitlementState();
		vi.restoreAllMocks();
	});

	it('일괄 휴지통 이동 시 HITL 확인 바가 표시되며 취소하면 파일이 삭제되지 않고, 확인하면 휴지통으로 이동한다(ORP-10)', async () => {
		const orphanA = makeFile('Orphan/a.md', 150);
		const orphanB = makeFile('Orphan/b.md', 180);
		const fileMap: Record<string, TFile> = {
			[orphanA.path]: orphanA,
			[orphanB.path]: orphanB,
		};
		const contentMap: Record<string, string> = {
			[orphanA.path]: '고아 노트 A 본문입니다.',
			[orphanB.path]: '고아 노트 B 본문입니다.',
		};

		const trashFile = vi.fn(async (file: TFile) => {
			delete fileMap[file.path];
		});

		const mockApp = {
			vault: {
				configDir: '.obsidian',
				getMarkdownFiles: () => Object.values(fileMap),
				getAllLoadedFiles: () => Object.values(fileMap),
				getAbstractFileByPath: (p: string) => fileMap[p] ?? null,
				read: vi.fn(async (f: TFile) => contentMap[f.path] ?? ''),
				cachedRead: vi.fn(async (f: TFile) => contentMap[f.path] ?? ''),
				on: vi.fn(() => ({})),
				offref: vi.fn(),
			},
			metadataCache: {
				resolvedLinks: {},
				getFileCache: () => null,
				on: vi.fn(() => ({})),
				offref: vi.fn(),
			},
			fileManager: {
				trashFile,
			},
			workspace: {
				openLinkText: vi.fn(),
			},
		} as unknown as App;

		const settings = JSON.parse(JSON.stringify(DEFAULT_SETTINGS)) as typeof DEFAULT_SETTINGS;
		settings.orphanNotes = {
			...DEFAULT_ORPHAN_PREFERENCES,
			...settings.orphanNotes,
			gracePeriodDays: 0,
		};

		const mockPlugin = {
			app: mockApp,
			settings,
			saveSettings: vi.fn(async () => undefined),
		} as unknown as LuminaPlugin;

		const component = mount(BatchOrphanTab, {
			target: container,
			props: { plugin: mockPlugin },
		});

		// 초기 스캔 완료 대기
		await vi.waitFor(() => {
			flushSync();
			expect(container.querySelectorAll('.lumina-orphan-item')).toHaveLength(2);
		});

		// 첫 번째 고아 노트 체크박스 선택
		const firstCheckbox = container.querySelector(
			'.lumina-orphan-item input[type="checkbox"]',
		) as HTMLInputElement;
		expect(firstCheckbox).not.toBeNull();
		firstCheckbox.checked = true;
		firstCheckbox.dispatchEvent(new Event('change', { bubbles: true }));
		flushSync();

		// 일괄 휴지통 버튼 클릭 -> 즉시 삭제하지 않고 HITL 확인 행 노출
		const bulkTrashBtn = container.querySelector(
			'.lumina-orphan-bulk-bar .lumina-orphan-btn.is-danger',
		) as HTMLButtonElement;
		expect(bulkTrashBtn).not.toBeNull();
		expect(bulkTrashBtn.disabled).toBe(false);
		bulkTrashBtn.click();
		flushSync();

		expect(trashFile).not.toHaveBeenCalled();
		const confirmRow = container.querySelector('.lumina-orphan-confirm-row');
		expect(confirmRow).not.toBeNull();

		// 취소 클릭 -> 확인 행 닫히고 파일 변경 없음
		const cancelBtn = confirmRow?.querySelector('button:not(.mod-warning)') as HTMLButtonElement;
		expect(cancelBtn).not.toBeNull();
		cancelBtn.click();
		flushSync();

		expect(container.querySelector('.lumina-orphan-confirm-row')).toBeNull();
		expect(trashFile).not.toHaveBeenCalled();
		expect(fileMap[orphanA.path]).toBeDefined();

		// 다시 일괄 휴지통 버튼 클릭 후 확인 클릭 -> trashFile 호출됨
		const bulkTrashBtnAgain = container.querySelector(
			'.lumina-orphan-bulk-bar .lumina-orphan-btn.is-danger',
		) as HTMLButtonElement;
		bulkTrashBtnAgain.click();
		flushSync();

		const confirmBtn = container.querySelector(
			'.lumina-orphan-confirm-row button.mod-warning',
		) as HTMLButtonElement;
		expect(confirmBtn).not.toBeNull();
		confirmBtn.click();

		await vi.waitFor(() => {
			expect(trashFile).toHaveBeenCalledTimes(1);
			expect(trashFile).toHaveBeenCalledWith(orphanA);
		});

		await unmount(component);
	});

	it('제외 규칙 패널에서 폴더·태그(자동완성 및 직접 입력)를 추가·삭제하면 즉시 재스캔되고 설정이 저장된다', async () => {
		const keepNote = makeFile('Notes/keep.md', 200);
		const tplNote = makeFile('Drafts/daily.md', 200);
		const mocNote = makeFile('Notes/index.md', 200);
		const allFiles = [keepNote, tplNote, mocNote];
		const cacheMap: Record<string, { frontmatter?: Record<string, unknown>; tags?: { tag: string }[] }> = {
			[mocNote.path]: { frontmatter: { tags: ['moc'] } },
		};

		const mockApp = {
			vault: {
				configDir: '.obsidian',
				getMarkdownFiles: () => allFiles,
				getAllLoadedFiles: () => allFiles,
				getAbstractFileByPath: (p: string) => allFiles.find((f) => f.path === p) ?? null,
				read: vi.fn(async () => '본문'),
				cachedRead: vi.fn(async () => '본문'),
				on: vi.fn(() => ({})),
				offref: vi.fn(),
			},
			metadataCache: {
				resolvedLinks: {},
				getFileCache: (f: TFile) => cacheMap[f.path] ?? null,
				getTags: () => ({ '#moc': 1, '#evergreen': 2 }),
				on: vi.fn(() => ({})),
				offref: vi.fn(),
			},
			fileManager: { trashFile: vi.fn() },
			workspace: { openLinkText: vi.fn() },
		} as unknown as App;

		const settings = JSON.parse(JSON.stringify(DEFAULT_SETTINGS)) as typeof DEFAULT_SETTINGS;
		settings.orphanNotes = {
			...DEFAULT_ORPHAN_PREFERENCES,
			...settings.orphanNotes,
			gracePeriodDays: 0,
		};

		const saveSettings = vi.fn(async () => undefined);
		const mockPlugin = {
			app: mockApp,
			settings,
			saveSettings,
		} as unknown as LuminaPlugin;

		const component = mount(BatchOrphanTab, {
			target: container,
			props: { plugin: mockPlugin },
		});

		await vi.waitFor(() => {
			flushSync();
			expect(container.querySelectorAll('.lumina-orphan-item')).toHaveLength(3);
		});

		// 제외 규칙 패널 열기
		const toggleBtn = container.querySelector('.lumina-orphan-exclude-toggle') as HTMLButtonElement;
		expect(toggleBtn).not.toBeNull();
		toggleBtn.click();
		flushSync();

		const panel = container.querySelector('.lumina-orphan-exclude-panel');
		expect(panel).not.toBeNull();
		// 입력값이 비어 있을 때는 추가 버튼이 노출되지 않는다
		expect(panel?.querySelectorAll('.lumina-orphan-exclude-add-btn')).toHaveLength(0);

		// 1) 제외 폴더 입력 후 추가 버튼 클릭 -> Drafts 제외
		const folderInput = panel?.querySelector('.lumina-folder-select__input') as HTMLInputElement;
		expect(folderInput).not.toBeNull();
		folderInput.value = 'Drafts';
		folderInput.dispatchEvent(new Event('input', { bubbles: true }));
		flushSync();

		const folderAddBtn = panel?.querySelector(
			'.lumina-orphan-exclude-add-btn',
		) as HTMLButtonElement;
		expect(folderAddBtn).not.toBeNull();
		folderAddBtn.click();

		await vi.waitFor(() => {
			flushSync();
			expect(container.querySelectorAll('.lumina-orphan-item')).toHaveLength(2);
			expect(settings.orphanNotes?.ignoredFolders).toEqual(['Drafts']);
			expect(saveSettings).toHaveBeenCalled();
		});

		// 2) 태그 자동완성 드롭다운에서 #moc 선택 -> moc 태그 노트 제외
		const tagInput = panel?.querySelector('.lumina-tag-select__input') as HTMLInputElement;
		expect(tagInput).not.toBeNull();
		tagInput.dispatchEvent(new FocusEvent('focus', { bubbles: true }));
		flushSync();

		const tagOptions = Array.from(
			document.body.querySelectorAll('.lumina-tag-select__option'),
		) as HTMLButtonElement[];
		const mocOption = tagOptions.find((el) => el.textContent?.includes('#moc'));
		expect(mocOption).toBeDefined();
		mocOption?.click();

		await vi.waitFor(() => {
			flushSync();
			expect(container.querySelectorAll('.lumina-orphan-item')).toHaveLength(1);
			expect(settings.orphanNotes?.ignoredTags).toEqual(['moc']);
		});

		// 3) 직접 입력(#evergreen) Enter 추가 시 중복 없이 정규화되어 저장됨
		tagInput.value = '#evergreen';
		tagInput.dispatchEvent(new Event('input', { bubbles: true }));
		flushSync();
		tagInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));

		await vi.waitFor(() => {
			flushSync();
			expect(settings.orphanNotes?.ignoredTags).toEqual(['moc', 'evergreen']);
		});

		// 4) 칩 삭제 버튼 클릭 시 제외 해제되어 목록이 복원됨
		const removeFolderBtn = panel?.querySelector(
			'[data-exclude-folder="Drafts"] .lumina-orphan-chip__remove',
		) as HTMLButtonElement;
		expect(removeFolderBtn).not.toBeNull();
		removeFolderBtn.click();

		await vi.waitFor(() => {
			flushSync();
			expect(container.querySelectorAll('.lumina-orphan-item')).toHaveLength(2);
			expect(settings.orphanNotes?.ignoredFolders).toEqual([]);
		});

		await unmount(component);
	});

	it('모바일 화면에서 고아노트 툴바의 폴더 필터·검색 입력·보관 그룹이 0px로 찌그러져 인접 요소와 겹치지 않는 CSS 규칙을 유지한다', () => {
		const readStyleBody = (relFromUi: string): string => {
			const sveltePath = path.resolve(__dirname, '../../ui', relFromUi);
			const content = fs.readFileSync(sveltePath, 'utf8');
			const styleMatch = content.match(/<style>([\s\S]*?)<\/style>/);
			expect(styleMatch, `${relFromUi}에 <style> 블록이 존재해야 함`).toBeTruthy();
			return styleMatch![1];
		};

		const tabStyle = readStyleBody('BatchOrphanTab.svelte');
		const toolbarStyle = readStyleBody('BatchOrphanToolbar.svelte');
		const listPaneStyle = readStyleBody('BatchOrphanListPane.svelte');
		const inspectorStyle = readStyleBody('BatchOrphanInspector.svelte');

		// 일괄 작업 버튼 4개가 언어/폭에 관계없이 항상 2×2 균등 그리드와 한 줄 말줄임을 유지하는지 검증
		expect(listPaneStyle).toMatch(
			/\.lumina-orphan-bulk-actions\s*\{[^}]*display:\s*grid;[^}]*grid-template-columns:\s*repeat\(2,\s*minmax\(0,\s*1fr\)\);/,
		);
		expect(listPaneStyle).toMatch(
			/\.lumina-orphan-btn__label\s*\{[^}]*overflow:\s*hidden;[^}]*text-overflow:\s*ellipsis;[^}]*white-space:\s*nowrap;/,
		);

		// 모바일 폴더 필터가 최소 너비와 flex-basis를 유지하고 min-width: 0으로 축소되지 않는지 검증
		expect(toolbarStyle).toMatch(
			/:global\(body\.is-mobile\)\s*\.lumina-orphan-folder-wrap\s*\{[^}]*flex:\s*1\s+1\s+150px;[^}]*min-width:\s*min\(150px,\s*100%\);/,
		);
		expect(toolbarStyle).not.toMatch(
			/:global\(body\.is-mobile\)[^}]*\.lumina-orphan-folder-wrap[^}]*\{[^}]*min-width:\s*0;/,
		);

		// 검색 입력칸과 개별 보관 그룹 역시 모바일에서 최소 너비를 확보해야 함
		expect(toolbarStyle).toMatch(
			/:global\(body\.is-mobile\)\s*\.lumina-orphan-toolbar__row\s*>\s*\.lumina-orphan-input\s*\{[^}]*min-width:\s*min\(140px,\s*100%\);/,
		);
		expect(inspectorStyle).toMatch(
			/:global\(body\.is-mobile\)\s*\.lumina-orphan-archive-group\s*\{[^}]*min-width:\s*min\(200px,\s*100%\);/,
		);

		// 정렬·MOC 그룹화 <select>가 Obsidian 네이티브 dropdown 쉐브론(background-image)을 덮어쓰지 않도록 background-color와 우측 여백을 유지하는지 검증
		for (const styleBody of [toolbarStyle, listPaneStyle]) {
			expect(styleBody).toMatch(
				/select\.lumina-orphan-select\s*\{[^}]*padding-inline:\s*10px\s+28px;[^}]*background-color:\s*var\(--background-primary\);/,
			);
			expect(styleBody).not.toMatch(
				/select\.lumina-orphan-select\s*\{[^}]*\bbackground:\s*/,
			);
		}

		// 태블릿 가로폭(>720px)에서는 2단을 유지하도록 @container (max-width: 720px) 내부에 1열 스택 배치 및 목록↔상세 전환 규칙은 좁은 데스크탑·모바일 공통 적용
		expect(tabStyle).toMatch(
			/@container\s*\(max-width:\s*720px\)\s*\{[\s\S]*:global\(body\.is-mobile\)\s*\.lumina-orphan-workbench\s*\{/,
		);
		expect(tabStyle).toContain(
			'.lumina-orphan-tab.is-mobile-detail :global(.lumina-orphan-toolbar)',
		);
		expect(tabStyle).toContain('.lumina-orphan-workbench.is-mobile-list');
		expect(tabStyle).toContain('.lumina-orphan-workbench.is-mobile-detail');
	});

	it('데스크탑 넓은 화면(Platform.isMobile=false, >640px)에서는 모바일 필터 토글·뒤로가기·목록/상세 전환 클래스가 노출되지 않는다', async () => {
		const orphanA = makeFile('Orphan/desktop.md', 150);
		const mockApp = {
			vault: {
				configDir: '.obsidian',
				getMarkdownFiles: () => [orphanA],
				getAllLoadedFiles: () => [orphanA],
				getAbstractFileByPath: (p: string) => (p === orphanA.path ? orphanA : null),
				read: vi.fn(async () => '본문'),
				cachedRead: vi.fn(async () => '본문'),
				on: vi.fn(() => ({})),
				offref: vi.fn(),
			},
			metadataCache: {
				resolvedLinks: {},
				getFileCache: () => null,
				on: vi.fn(() => ({})),
				offref: vi.fn(),
			},
			fileManager: { trashFile: vi.fn() },
			workspace: { openLinkText: vi.fn() },
		} as unknown as App;

		const settings = JSON.parse(JSON.stringify(DEFAULT_SETTINGS)) as typeof DEFAULT_SETTINGS;
		settings.orphanNotes = { ...DEFAULT_ORPHAN_PREFERENCES, gracePeriodDays: 0 };

		const mockPlugin = {
			app: mockApp,
			settings,
			saveSettings: vi.fn(async () => undefined),
		} as unknown as LuminaPlugin;

		const component = mount(BatchOrphanTab, {
			target: container,
			props: { plugin: mockPlugin },
		});

		await vi.waitFor(() => {
			flushSync();
			expect(container.querySelectorAll('.lumina-orphan-item')).toHaveLength(1);
		});

		expect(container.querySelector('.lumina-orphan-mobile-filter-toggle')).toBeNull();
		expect(container.querySelector('.lumina-orphan-mobile-back')).toBeNull();
		expect(container.querySelector('.lumina-orphan-toolbar .lumina-orphan-segmented')).not.toBeNull();
		const sortSelect = container.querySelector<HTMLSelectElement>('.lumina-orphan-toolbar select.lumina-orphan-select');
		expect(sortSelect).not.toBeNull();
		expect(sortSelect?.classList.contains('dropdown')).toBe(true);

		const workbench = container.querySelector('.lumina-orphan-workbench');
		expect(workbench?.classList.contains('is-mobile-list')).toBe(false);
		expect(workbench?.classList.contains('is-mobile-detail')).toBe(false);

		await unmount(component);
	});

	it('데스크탑 좁은 가로폭(<=640px)에서는 목록↔상세(Master-Detail) 전환이 동작하고 넓어지면 2단으로 복귀한다', async () => {
		let resizeCb: ResizeObserverCallback | null = null;
		const origResizeObserver = globalThis.ResizeObserver;
		globalThis.ResizeObserver = class MockResizeObserver {
			constructor(cb: ResizeObserverCallback) {
				resizeCb = cb;
			}
			observe(): void {}
			unobserve(): void {}
			disconnect(): void {}
		} as unknown as typeof ResizeObserver;

		let component: Record<string, unknown> | null = null;
		try {
			const orphanA = makeFile('Orphan/narrow-desktop.md', 150);
			const mockApp = {
				vault: {
					configDir: '.obsidian',
					getMarkdownFiles: () => [orphanA],
					getAllLoadedFiles: () => [orphanA],
					getAbstractFileByPath: (p: string) => (p === orphanA.path ? orphanA : null),
					read: vi.fn(async () => '좁은 데스크탑 본문'),
					cachedRead: vi.fn(async () => '좁은 데스크탑 본문'),
					on: vi.fn(() => ({})),
					offref: vi.fn(),
				},
				metadataCache: {
					resolvedLinks: {},
					getFileCache: () => null,
					on: vi.fn(() => ({})),
					offref: vi.fn(),
				},
				fileManager: { trashFile: vi.fn() },
				workspace: { openLinkText: vi.fn() },
			} as unknown as App;

			const settings = JSON.parse(JSON.stringify(DEFAULT_SETTINGS)) as typeof DEFAULT_SETTINGS;
			settings.orphanNotes = { ...DEFAULT_ORPHAN_PREFERENCES, gracePeriodDays: 0 };

			const mockPlugin = {
				app: mockApp,
				settings,
				saveSettings: vi.fn(async () => undefined),
			} as unknown as LuminaPlugin;

			component = mount(BatchOrphanTab, {
				target: container,
				props: { plugin: mockPlugin },
			});

			await vi.waitFor(() => {
				flushSync();
				expect(container.querySelectorAll('.lumina-orphan-item')).toHaveLength(1);
			});

			// 520px로 축소 -> 목록↔상세 전환 모드 진입
			const emitWidth = (width: number) => {
				resizeCb?.(
					[{ contentRect: { width } } as ResizeObserverEntry],
					{} as ResizeObserver,
				);
				flushSync();
			};

			emitWidth(520);
			const workbench = container.querySelector('.lumina-orphan-workbench');
			const tabRoot = container.querySelector('.lumina-orphan-tab');
			expect(workbench?.classList.contains('is-mobile-list')).toBe(true);
			expect(workbench?.classList.contains('is-mobile-detail')).toBe(false);
			expect(container.querySelector('.lumina-orphan-mobile-filter-toggle')).not.toBeNull();

			// 항목 클릭 -> 상세 뷰 전환 및 뒤로가기 버튼 노출
			(container.querySelector('.lumina-orphan-item__body') as HTMLButtonElement).click();
			flushSync();
			expect(workbench?.classList.contains('is-mobile-detail')).toBe(true);
			expect(tabRoot?.classList.contains('is-mobile-detail')).toBe(true);
			const backBtn = container.querySelector('.lumina-orphan-mobile-back') as HTMLButtonElement;
			expect(backBtn).not.toBeNull();

			// 뒤로가기 -> 목록 복귀
			backBtn.click();
			flushSync();
			expect(workbench?.classList.contains('is-mobile-list')).toBe(true);

			// 800px로 확장 -> 일반 2단 데스크탑 레이아웃 복귀
			emitWidth(800);
			expect(workbench?.classList.contains('is-mobile-list')).toBe(false);
			expect(workbench?.classList.contains('is-mobile-detail')).toBe(false);
			expect(container.querySelector('.lumina-orphan-mobile-filter-toggle')).toBeNull();
			expect(container.querySelector('.lumina-orphan-mobile-back')).toBeNull();
		} finally {
			if (component) {
				await unmount(component);
			}
			globalThis.ResizeObserver = origResizeObserver;
		}
	});

	it('폰 환경(Platform.isMobile=true, Platform.isPhone=true)에서는 보조 필터 접이식 토글과 목록↔상세(Master-Detail) 전환이 동작한다', async () => {
		const origIsMobile = Platform.isMobile;
		const origIsPhone = Platform.isPhone;
		Platform.isMobile = true;
		Platform.isPhone = true;

		let component: Record<string, unknown> | null = null;
		try {
			const orphanA = makeFile('Orphan/phone.md', 150);
			const mockApp = {
				vault: {
					configDir: '.obsidian',
					getMarkdownFiles: () => [orphanA],
					getAllLoadedFiles: () => [orphanA],
					getAbstractFileByPath: (p: string) => (p === orphanA.path ? orphanA : null),
					read: vi.fn(async () => '모바일 본문'),
					cachedRead: vi.fn(async () => '모바일 본문'),
					on: vi.fn(() => ({})),
					offref: vi.fn(),
				},
				metadataCache: {
					resolvedLinks: {},
					getFileCache: () => null,
					on: vi.fn(() => ({})),
					offref: vi.fn(),
				},
				fileManager: { trashFile: vi.fn() },
				workspace: { openLinkText: vi.fn() },
			} as unknown as App;

			const settings = JSON.parse(JSON.stringify(DEFAULT_SETTINGS)) as typeof DEFAULT_SETTINGS;
			settings.orphanNotes = { ...DEFAULT_ORPHAN_PREFERENCES, gracePeriodDays: 0 };

			const mockPlugin = {
				app: mockApp,
				settings,
				saveSettings: vi.fn(async () => undefined),
			} as unknown as LuminaPlugin;

			component = mount(BatchOrphanTab, {
				target: container,
				props: { plugin: mockPlugin },
			});

			await vi.waitFor(() => {
				flushSync();
				expect(container.querySelectorAll('.lumina-orphan-item')).toHaveLength(1);
			});

			const workbench = container.querySelector('.lumina-orphan-workbench');
			const tabRoot = container.querySelector('.lumina-orphan-tab');
			expect(workbench?.classList.contains('is-mobile-list')).toBe(true);
			expect(workbench?.classList.contains('is-mobile-detail')).toBe(false);

			// 초기에는 보조 필터 행이 접혀 있음
			expect(container.querySelector('.lumina-orphan-toolbar .lumina-orphan-segmented')).toBeNull();
			const filterToggle = container.querySelector('.lumina-orphan-mobile-filter-toggle') as HTMLButtonElement;
			expect(filterToggle).not.toBeNull();

			// 필터 토글 클릭 시 보조 필터 행이 펼쳐짐
			filterToggle.click();
			flushSync();
			expect(container.querySelector('.lumina-orphan-toolbar .lumina-orphan-segmented')).not.toBeNull();

			// 항목 클릭 시 상세 뷰로 전환되고 뒤로가기 버튼이 노출됨
			const itemBtn = container.querySelector('.lumina-orphan-item__body') as HTMLButtonElement;
			itemBtn.click();
			flushSync();

			expect(workbench?.classList.contains('is-mobile-detail')).toBe(true);
			expect(tabRoot?.classList.contains('is-mobile-detail')).toBe(true);

			const backBtn = container.querySelector('.lumina-orphan-mobile-back') as HTMLButtonElement;
			expect(backBtn).not.toBeNull();

			// 뒤로가기 클릭 시 목록 뷰로 복귀
			backBtn.click();
			flushSync();
			expect(workbench?.classList.contains('is-mobile-list')).toBe(true);
			expect(workbench?.classList.contains('is-mobile-detail')).toBe(false);
		} finally {
			if (component) {
				await unmount(component);
			}
			Platform.isMobile = origIsMobile;
			Platform.isPhone = origIsPhone;
		}
	});

	it('일괄 작업실로 보내기 클릭 시 고아 필터를 설정하고 Batch Studio 뷰를 활성화한다', async () => {
		const activateSpy = vi.spyOn(viewHelper, 'activateMainView').mockResolvedValue(undefined);
		const orphanA = makeFile('Orphan/send.md', 150);
		const mockApp = {
			vault: {
				configDir: '.obsidian',
				getMarkdownFiles: () => [orphanA],
				getAllLoadedFiles: () => [orphanA],
				getAbstractFileByPath: () => orphanA,
				read: vi.fn(async () => '내용'),
				cachedRead: vi.fn(async () => '내용'),
				on: vi.fn(() => ({})),
				offref: vi.fn(),
			},
			metadataCache: {
				resolvedLinks: {},
				getFileCache: () => null,
				on: vi.fn(() => ({})),
				offref: vi.fn(),
			},
			workspace: { openLinkText: vi.fn() },
		} as unknown as App;

		const settings = JSON.parse(JSON.stringify(DEFAULT_SETTINGS)) as typeof DEFAULT_SETTINGS;
		settings.orphanNotes = { ...DEFAULT_ORPHAN_PREFERENCES, gracePeriodDays: 0 };

		const mockPlugin = {
			app: mockApp,
			settings,
			saveSettings: vi.fn(async () => undefined),
		} as unknown as LuminaPlugin;

		const component = mount(BatchOrphanTab, {
			target: container,
			props: { plugin: mockPlugin },
		});
		flushSync();

		const sendBtn = Array.from(container.querySelectorAll('button')).find((b) =>
			b.textContent?.includes(t('batchStudio.orphans.sendToWorkspaceBtn')),
		);
		expect(sendBtn).toBeDefined();
		sendBtn?.click();
		flushSync();

		expect(getBatchState().scopeConfig.orphanFilter).toBe('isolated');
		expect(activateSpy).toHaveBeenCalledWith(mockApp.workspace, BATCH_STUDIO_VIEW_TYPE);

		await unmount(component);
	});

	it('제외 규칙 변경이나 고아노트 휴지통 처리 시 상위 onRescan 콜백이 호출된다', async () => {
		const orphanA = makeFile('Orphan/rescan.md', 150);
		const fileMap: Record<string, TFile> = { [orphanA.path]: orphanA };
		const contentMap: Record<string, string> = { [orphanA.path]: '고아 노트 본문' };
		const trashFile = vi.fn(async (file: TFile) => {
			delete fileMap[file.path];
		});

		const mockApp = {
			vault: {
				configDir: '.obsidian',
				getMarkdownFiles: () => Object.values(fileMap),
				getAllLoadedFiles: () => Object.values(fileMap),
				getAbstractFileByPath: (p: string) => fileMap[p] ?? null,
				read: vi.fn(async (f: TFile) => contentMap[f.path] ?? ''),
				cachedRead: vi.fn(async (f: TFile) => contentMap[f.path] ?? ''),
				on: vi.fn(() => ({})),
				offref: vi.fn(),
			},
			metadataCache: {
				resolvedLinks: {},
				getFileCache: () => null,
				on: vi.fn(() => ({})),
				offref: vi.fn(),
			},
			fileManager: { trashFile },
			workspace: { openLinkText: vi.fn() },
		} as unknown as App;

		const settings = JSON.parse(JSON.stringify(DEFAULT_SETTINGS)) as typeof DEFAULT_SETTINGS;
		settings.orphanNotes = { ...DEFAULT_ORPHAN_PREFERENCES, gracePeriodDays: 0 };

		const mockPlugin = {
			app: mockApp,
			settings,
			saveSettings: vi.fn(async () => undefined),
		} as unknown as LuminaPlugin;

		const onRescan = vi.fn();
		const component = mount(BatchOrphanTab, {
			target: container,
			props: { plugin: mockPlugin, onRescan },
		});

		await vi.waitFor(() => {
			flushSync();
			expect(container.querySelectorAll('.lumina-orphan-item')).toHaveLength(1);
		});
		expect(onRescan).not.toHaveBeenCalled();

		// 제외 폴더 추가 시 onRescan 호출
		const toggleBtn = container.querySelector('.lumina-orphan-exclude-toggle') as HTMLButtonElement;
		toggleBtn.click();
		flushSync();

		const panel = container.querySelector('.lumina-orphan-exclude-panel');
		const folderInput = panel?.querySelector('.lumina-folder-select__input') as HTMLInputElement;
		folderInput.value = 'Drafts';
		folderInput.dispatchEvent(new Event('input', { bubbles: true }));
		flushSync();

		const folderAddBtn = panel?.querySelector('.lumina-orphan-exclude-add-btn') as HTMLButtonElement;
		folderAddBtn.click();

		await vi.waitFor(() => {
			expect(onRescan).toHaveBeenCalledTimes(1);
		});

		// 일괄 휴지통 이동 시 onRescan 추가 호출
		const cb = container.querySelector('.lumina-orphan-item input[type="checkbox"]') as HTMLInputElement;
		cb.checked = true;
		cb.dispatchEvent(new Event('change', { bubbles: true }));
		flushSync();

		const bulkTrashBtn = container.querySelector(
			'.lumina-orphan-bulk-bar .lumina-orphan-btn.is-danger',
		) as HTMLButtonElement;
		bulkTrashBtn.click();
		flushSync();

		const confirmBtn = container.querySelector(
			'.lumina-orphan-confirm-row button.mod-warning',
		) as HTMLButtonElement;
		confirmBtn.click();

		await vi.waitFor(() => {
			expect(trashFile).toHaveBeenCalledTimes(1);
			expect(onRescan).toHaveBeenCalledTimes(2);
		});

		await unmount(component);
	});

	it('활성 프로젝트 전환 시 체크·선택·확인 바 상태를 초기화하고 새 프로젝트 제외 경로로 재스캔한다', async () => {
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
				{
					id: 'proj-b',
					name: 'Project B',
					ragIncludedPaths: [],
					ragExcludedPaths: ['Orphan'],
					historySubfolder: '',
					defaultProviderId: '',
					defaultModelId: '',
					systemPromptId: '',
					createdAt: 0,
				},
			],
			DEFAULT_PROJECT_ID,
		);

		const orphanA = makeFile('Orphan/a.md', 150);
		const keepB = makeFile('ProjB/b.md', 180);
		const allFiles = [orphanA, keepB];
		const mockApp = {
			vault: {
				configDir: '.obsidian',
				getMarkdownFiles: () => allFiles,
				getAllLoadedFiles: () => allFiles,
				getAbstractFileByPath: (p: string) => allFiles.find((f) => f.path === p) ?? null,
				read: vi.fn(async () => '본문'),
				cachedRead: vi.fn(async () => '본문'),
				on: vi.fn(() => ({})),
				offref: vi.fn(),
			},
			metadataCache: {
				resolvedLinks: {},
				getFileCache: () => null,
				on: vi.fn(() => ({})),
				offref: vi.fn(),
			},
			fileManager: { trashFile: vi.fn() },
			workspace: { openLinkText: vi.fn() },
		} as unknown as App;

		const settings = JSON.parse(JSON.stringify(DEFAULT_SETTINGS)) as typeof DEFAULT_SETTINGS;
		settings.orphanNotes = { ...DEFAULT_ORPHAN_PREFERENCES, gracePeriodDays: 0 };

		const mockPlugin = {
			app: mockApp,
			settings,
			saveSettings: vi.fn(async () => undefined),
		} as unknown as LuminaPlugin;

		const component = mount(BatchOrphanTab, {
			target: container,
			props: { plugin: mockPlugin },
		});

		try {
			await vi.waitFor(() => {
				flushSync();
				expect(container.querySelectorAll('.lumina-orphan-item')).toHaveLength(2);
			});

			// 체크박스 선택 후 일괄 삭제 확인 바를 열어 둠
			const cb = container.querySelector('.lumina-orphan-item input[type="checkbox"]') as HTMLInputElement;
			cb.checked = true;
			cb.dispatchEvent(new Event('change', { bubbles: true }));
			flushSync();
			(container.querySelector('.lumina-orphan-bulk-bar .lumina-orphan-btn.is-danger') as HTMLButtonElement).click();
			flushSync();
			expect(container.querySelector('.lumina-orphan-confirm-row')).not.toBeNull();

			// 프로젝트 전환 -> 확인 바·체크 초기화 + Orphan 폴더 제외 재스캔
			setActiveProject('proj-b');

			await vi.waitFor(() => {
				flushSync();
				const rendered = Array.from(container.querySelectorAll('.lumina-orphan-item'));
				expect(rendered).toHaveLength(1);
				expect(rendered[0].textContent).toContain('b');
			});
			expect(container.querySelector('.lumina-orphan-confirm-row')).toBeNull();
			const bulkButtons = Array.from(
				container.querySelectorAll<HTMLButtonElement>('.lumina-orphan-bulk-bar button'),
			);
			expect(bulkButtons.length).toBeGreaterThan(0);
			expect(bulkButtons.every((b) => b.disabled)).toBe(true);
			const itemCheckbox = container.querySelector(
				'.lumina-orphan-item input[type="checkbox"]',
			) as HTMLInputElement;
			expect(itemCheckbox.checked).toBe(false);
		} finally {
			initProjectStore([], DEFAULT_PROJECT_ID);
			await unmount(component);
		}
	});

	it('무시된 고아노트가 존재하면 무시됨 보기 토글과 숫자 배지를 강조 표시한다', async () => {
		const orphanA = makeFile('Orphan/visible.md', 120);
		const orphanB = makeFile('Orphan/hidden.md', 120);
		const fileMap: Record<string, TFile> = {
			[orphanA.path]: orphanA,
			[orphanB.path]: orphanB,
		};

		const mockApp = {
			vault: {
				configDir: '.obsidian',
				getMarkdownFiles: () => Object.values(fileMap),
				getAllLoadedFiles: () => Object.values(fileMap),
				getAbstractFileByPath: (p: string) => fileMap[p] ?? null,
				read: vi.fn(async () => '본문'),
				cachedRead: vi.fn(async () => '본문'),
				on: vi.fn(() => ({})),
				offref: vi.fn(),
			},
			metadataCache: {
				resolvedLinks: {},
				getFileCache: () => null,
				on: vi.fn(() => ({})),
				offref: vi.fn(),
			},
			workspace: { openLinkText: vi.fn() },
		} as unknown as App;

		const settings = JSON.parse(JSON.stringify(DEFAULT_SETTINGS)) as typeof DEFAULT_SETTINGS;
		settings.orphanNotes = {
			...DEFAULT_ORPHAN_PREFERENCES,
			gracePeriodDays: 0,
			ignoredPaths: [orphanB.path],
		};

		const mockPlugin = {
			app: mockApp,
			settings,
			saveSettings: vi.fn(async () => undefined),
		} as unknown as LuminaPlugin;

		const component = mount(BatchOrphanTab, {
			target: container,
			props: { plugin: mockPlugin },
		});

		try {
			await vi.waitFor(() => {
				flushSync();
				expect(container.querySelectorAll('.lumina-orphan-item')).toHaveLength(1);
			});

			const ignoredToggle = container.querySelector('.lumina-orphan-ignored-toggle');
			const pill = ignoredToggle?.querySelector('.lumina-orphan-pill');
			expect(pill?.classList.contains('is-accent')).toBe(true);
			expect(pill?.textContent?.trim()).toBe('1');

			const checkbox = ignoredToggle?.querySelector<HTMLInputElement>('input[type="checkbox"]');
			expect(checkbox).not.toBeNull();
			checkbox!.checked = true;
			checkbox!.dispatchEvent(new Event('change', { bubbles: true }));

			await vi.waitFor(() => {
				flushSync();
				expect(container.querySelectorAll('.lumina-orphan-item')).toHaveLength(2);
			});
		} finally {
			await unmount(component);
		}
	});

	it('추천 카드 액션 줄에 현재 삽입 대상 파일 배지를 표시하고 방향 토글에 따라 실시간 갱신한다', async () => {
		const orphan = makeFile('Orphan/alpha-note.md', 120);
		const hub = makeFile('Hub/alpha-guide.md', 240);
		const related = makeFile('Hub/other.md', 100);
		const fileMap: Record<string, TFile> = {
			[orphan.path]: orphan,
			[hub.path]: hub,
			[related.path]: related,
		};

		const mockApp = {
			vault: {
				configDir: '.obsidian',
				getMarkdownFiles: () => Object.values(fileMap),
				getAllLoadedFiles: () => Object.values(fileMap),
				getAbstractFileByPath: (p: string) => fileMap[p] ?? null,
				read: vi.fn(async () => 'alpha content'),
				cachedRead: vi.fn(async () => 'alpha content'),
				on: vi.fn(() => ({})),
				offref: vi.fn(),
			},
			metadataCache: {
				resolvedLinks: {
					[related.path]: { [hub.path]: 1 },
				},
				getFileCache: () => null,
				on: vi.fn(() => ({})),
				offref: vi.fn(),
			},
			workspace: { openLinkText: vi.fn() },
		} as unknown as App;

		const settings = JSON.parse(JSON.stringify(DEFAULT_SETTINGS)) as typeof DEFAULT_SETTINGS;
		settings.orphanNotes = { ...DEFAULT_ORPHAN_PREFERENCES, gracePeriodDays: 0 };

		const mockPlugin = {
			app: mockApp,
			settings,
			saveSettings: vi.fn(async () => undefined),
		} as unknown as LuminaPlugin;

		const component = mount(BatchOrphanTab, {
			target: container,
			props: { plugin: mockPlugin },
		});

		try {
			await vi.waitFor(() => {
				flushSync();
				expect(container.querySelector('.lumina-orphan-rec-card__target')).not.toBeNull();
			});

			const badges = container.querySelectorAll('.lumina-orphan-rec-card__badges .lumina-orphan-pill');
			expect(badges).toHaveLength(2);
			expect(badges[0].textContent?.trim()).toMatch(/Keyword \d+%/);
			expect(badges[0].getAttribute('title')).toContain('%');
			expect(badges[1].textContent?.trim()).toBe('1 backlinks');
			expect(badges[1].getAttribute('title')).toContain('1');

			const targetBadge = container.querySelector('.lumina-orphan-rec-card__target');
			expect(targetBadge?.textContent).toContain('alpha-note');
			expect(targetBadge?.classList.contains('is-target-rec')).toBe(false);

			// 방향 토글을 '추천 노트에 백링크 추가'로 전환
			const dirBtns = container.querySelectorAll<HTMLButtonElement>(
				'.lumina-orphan-inspector .lumina-orphan-segmented button',
			);
			expect(dirBtns).toHaveLength(2);
			dirBtns[1].click();
			flushSync();

			expect(targetBadge?.textContent).toContain('alpha-guide');
			expect(targetBadge?.classList.contains('is-target-rec')).toBe(true);
		} finally {
			await unmount(component);
		}
	});

	it('RAG 임베딩 기반 추천에서는 similarityLabel 형식으로 유사도 배지를 표시한다', async () => {
		const orphan = makeFile('Orphan/rag-orphan.md', 120);
		const hub = makeFile('Hub/rag-hub.md', 240);
		const related = makeFile('Hub/ref.md', 100);
		const fileMap: Record<string, TFile> = {
			[orphan.path]: orphan,
			[hub.path]: hub,
			[related.path]: related,
		};

		const mockApp = {
			vault: {
				configDir: '.obsidian',
				getMarkdownFiles: () => Object.values(fileMap),
				getAllLoadedFiles: () => Object.values(fileMap),
				getAbstractFileByPath: (p: string) => fileMap[p] ?? null,
				read: vi.fn(async () => 'rag content'),
				cachedRead: vi.fn(async () => 'rag content'),
				on: vi.fn(() => ({})),
				offref: vi.fn(),
			},
			metadataCache: {
				resolvedLinks: {
					[related.path]: { [hub.path]: 1 },
				},
				getFileCache: () => null,
				on: vi.fn(() => ({})),
				offref: vi.fn(),
			},
			workspace: { openLinkText: vi.fn() },
		} as unknown as App;

		const settings = JSON.parse(JSON.stringify(DEFAULT_SETTINGS)) as typeof DEFAULT_SETTINGS;
		settings.orphanNotes = { ...DEFAULT_ORPHAN_PREFERENCES, gracePeriodDays: 0 };

		const mockPlugin = {
			app: mockApp,
			settings,
			saveSettings: vi.fn(async () => undefined),
			indexer: {
				indexedChildChunks: [
					{ path: orphan.path, embedding: [1, 0] },
					{ path: hub.path, embedding: [0.9, 0.43589] },
				],
				indexedParentChunks: [],
			},
		} as unknown as LuminaPlugin;

		const component = mount(BatchOrphanTab, {
			target: container,
			props: { plugin: mockPlugin },
		});

		try {
			await vi.waitFor(() => {
				flushSync();
				expect(container.querySelector('.lumina-orphan-rec-card__badges')).not.toBeNull();
			});

			const badges = container.querySelectorAll('.lumina-orphan-rec-card__badges .lumina-orphan-pill');
			expect(badges).toHaveLength(2);
			expect(badges[0].textContent?.trim()).toBe('90% similar');
			expect(badges[0].getAttribute('title')).toContain('90%');
			expect(badges[1].textContent?.trim()).toBe('1 backlinks');
		} finally {
			await unmount(component);
		}
	});

	it('목록 항목은 긴 파일명과 경로에서도 2줄 세로 스택과 1줄 메타 말줄임 구조를 유지한다', async () => {
		const longBasename = '매우_긴_고아_노트_파일명_테스트_레이아웃_깨짐_방지_확인용_문서_제목';
		const longFolder = 'Projects/2026/Obsidian/VaultHealth/OrphanNotes/DeepNestedFolder';
		const longOrphan = makeFile(`${longFolder}/${longBasename}.md`, 2048);
		const fileMap: Record<string, TFile> = {
			[longOrphan.path]: longOrphan,
		};

		const mockApp = {
			vault: {
				configDir: '.obsidian',
				getMarkdownFiles: () => Object.values(fileMap),
				getAllLoadedFiles: () => Object.values(fileMap),
				getAbstractFileByPath: (p: string) => fileMap[p] ?? null,
				read: vi.fn(async () => '본문 내용'),
				cachedRead: vi.fn(async () => '본문 내용'),
				on: vi.fn(() => ({})),
				offref: vi.fn(),
			},
			metadataCache: {
				resolvedLinks: {},
				getFileCache: () => null,
				on: vi.fn(() => ({})),
				offref: vi.fn(),
			},
			workspace: { openLinkText: vi.fn() },
		} as unknown as App;

		const settings = JSON.parse(JSON.stringify(DEFAULT_SETTINGS)) as typeof DEFAULT_SETTINGS;
		settings.orphanNotes = { ...DEFAULT_ORPHAN_PREFERENCES, gracePeriodDays: 0 };

		const mockPlugin = {
			app: mockApp,
			settings,
			saveSettings: vi.fn(async () => undefined),
		} as unknown as LuminaPlugin;

		const component = mount(BatchOrphanTab, {
			target: container,
			props: { plugin: mockPlugin },
		});

		try {
			await vi.waitFor(() => {
				flushSync();
				expect(container.querySelector('.lumina-orphan-item')).not.toBeNull();
			});

			const titleEl = container.querySelector('.lumina-orphan-item__title');
			const folderEl = container.querySelector('.lumina-orphan-item__folder');
			const statEls = container.querySelectorAll('.lumina-orphan-item__meta-stat');

			expect(titleEl?.textContent?.trim()).toBe(longBasename);
			expect(titleEl?.getAttribute('title')).toBe(longBasename);
			expect(folderEl?.textContent?.trim()).toBe(longFolder);
			expect(folderEl?.getAttribute('title')).toBe(longFolder);
			expect(statEls).toHaveLength(2);

			// 옵시디언 기본 button(inline-flex 가로 배치·중앙정렬)을 덮어쓰는 핵심 레이아웃 CSS 검증
			const listPaneSource = fs.readFileSync(
				path.resolve(__dirname, '../../ui/BatchOrphanListPane.svelte'),
				'utf8',
			);
			expect(listPaneSource).toMatch(
				/\.lumina-orphan-item\s+\.lumina-orphan-item__body\s*\{[^}]*flex-direction:\s*column;[^}]*align-items:\s*stretch;[^}]*height:\s*auto;[^}]*box-shadow:\s*none;/,
			);
			expect(listPaneSource).toMatch(
				/\.lumina-orphan-item__meta\s*\{[^}]*flex-wrap:\s*nowrap;/,
			);
			expect(listPaneSource).toMatch(
				/\.lumina-orphan-item__folder\s*\{[^}]*text-overflow:\s*ellipsis;[^}]*white-space:\s*nowrap;/,
			);
			expect(listPaneSource).toMatch(
				/\.lumina-orphan-item__meta-stat\s*\{[^}]*flex-shrink:\s*0;[^}]*white-space:\s*nowrap;/,
			);
		} finally {
			await unmount(component);
		}
	});
});
