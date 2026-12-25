import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { Platform, TFile, Menu, type Editor, type MarkdownView } from 'obsidian';

vi.mock('obsidian', () => ({
	Platform: { isMobile: false, isTablet: false, isDesktop: true },
	TFile: class TFile {
		path = '';
		name = '';
		basename = '';
		extension = 'md';
	},
	TFolder: class TFolder {
		path = '';
		name = '';
	},
	Notice: class Notice {},
	Menu: class Menu {},
	MenuItem: class MenuItem {},
	MarkdownView: class MarkdownView {},
	EditorSuggest: class EditorSuggest {
		app: unknown;
		constructor(app: unknown) {
			this.app = app;
		}
	},
}));

import { EventManager } from '../../../core/events/eventManager';
import { DEFAULT_SETTINGS } from '../../../core/settings/defaultSettings';
import { resetEntitlementState, setReleasedFeatures } from '../../../core/store/entitlementStore';
import type LuminaPlugin from '../../../main';

interface RecordedMenuItem {
	title: string;
	icon: string;
	section: string;
	clickFn?: () => void;
}

function createFakeMenu(out: RecordedMenuItem[], subOut?: RecordedMenuItem[]): Menu {
	return {
		addSeparator: vi.fn(),
		addItem: vi.fn((cb: (item: unknown) => void) => {
			const rec: RecordedMenuItem = { title: '', icon: '', section: '' };
			const builder = {
				setTitle(t: string) {
					rec.title = t;
					return this;
				},
				setIcon(ic: string) {
					rec.icon = ic;
					return this;
				},
				setSection(sec: string) {
					rec.section = sec;
					return this;
				},
				onClick(fn: () => void) {
					rec.clickFn = fn;
					return this;
				},
				setSubmenu: subOut
					? () => createFakeMenu(subOut)
					: undefined,
			};
			cb(builder);
			out.push(rec);
		}),
	} as unknown as Menu;
}

describe('EventManager Source-to-Note 컨텍스트 메뉴 통합', () => {
	beforeEach(() => {
		resetEntitlementState();
		setReleasedFeatures(['source-capture']);
	});

	afterEach(() => {
		(Platform as { isMobile: boolean; isTablet: boolean; isDesktop: boolean }).isMobile = false;
		(Platform as { isMobile: boolean; isTablet: boolean; isDesktop: boolean }).isTablet = false;
		(Platform as { isMobile: boolean; isTablet: boolean; isDesktop: boolean }).isDesktop = true;
		resetEntitlementState();
		vi.restoreAllMocks();
	});

	it('file-menu에서 pdf/docx/epub/pptx 파일에 멀티소스 노트화 메뉴를 추가하고 클릭 시 Studio 탭을 연다', async () => {
		let fileMenuCb: ((menu: Menu, file: unknown) => void) | undefined;
		const settings = JSON.parse(JSON.stringify(DEFAULT_SETTINGS)) as LuminaPlugin['settings'];
		settings.misc.contextMenuEnabled = true;

		const openStudioView = vi.fn().mockResolvedValue(undefined);
		const ensureSourceCaptureManager = vi.fn().mockResolvedValue({ openStudioView });

		const plugin = {
			settings,
			registerEvent: vi.fn(),
			app: {
				workspace: {
					on: vi.fn((eventName: string, cb: (menu: Menu, file: unknown) => void) => {
						if (eventName === 'file-menu') {
							fileMenuCb = cb;
						}
						return {};
					}),
				},
			},
			ensureSourceCaptureManager,
		} as unknown as LuminaPlugin;

		const em = new EventManager(plugin);
		em.registerEvents();
		expect(fileMenuCb).toBeDefined();

		for (const ext of ['pdf', 'docx', 'epub', 'pptx']) {
			const docFile = new TFile();
			docFile.path = `Docs/sample.${ext}`;
			docFile.extension = ext;

			const items: RecordedMenuItem[] = [];
			fileMenuCb?.(createFakeMenu(items), docFile);

			const captureItem = items.find((i) => i.icon === 'lumina-source-capture');
			expect(captureItem).toBeDefined();
			expect(captureItem?.section).toBe('action');

			captureItem?.clickFn?.();
			await Promise.resolve();
			await Promise.resolve();
			expect(openStudioView).toHaveBeenCalledWith({ vaultFile: docFile });
		}

		// 지원하지 않는 확장자(.txt)에는 표시하지 않음
		const txtFile = new TFile();
		txtFile.path = 'Notes/plain.txt';
		txtFile.extension = 'txt';
		const txtItems: RecordedMenuItem[] = [];
		fileMenuCb?.(createFakeMenu(txtItems), txtFile);
		expect(txtItems.some((i) => i.icon === 'lumina-source-capture')).toBe(false);
	});

	it('editor-menu에서 데스크톱은 항상 캡처 메뉴를 노출하고 URL 유무에 따라 Studio 탭 인자를 분기한다', async () => {
		let editorMenuCb: ((menu: Menu, editor: Editor, view: MarkdownView) => void) | undefined;
		const settings = JSON.parse(JSON.stringify(DEFAULT_SETTINGS)) as LuminaPlugin['settings'];
		settings.misc.contextMenuEnabled = true;

		const openStudioView = vi.fn().mockResolvedValue(undefined);
		const ensureSourceCaptureManager = vi.fn().mockResolvedValue({ openStudioView });

		const plugin = {
			settings,
			registerEvent: vi.fn(),
			app: {
				workspace: {
					on: vi.fn((eventName: string, cb: (menu: Menu, editor: Editor, view: MarkdownView) => void) => {
						if (eventName === 'editor-menu') {
							editorMenuCb = cb;
						}
						return {};
					}),
					getActiveFile: vi.fn(() => null),
				},
			},
			ensureSourceCaptureManager,
		} as unknown as LuminaPlugin;

		const em = new EventManager(plugin);
		em.registerEvents();
		expect(editorMenuCb).toBeDefined();

		// 1) 커서 라인에 URL이 있을 때 -> initialUrl 전달
		const topItems: RecordedMenuItem[] = [];
		const subItems: RecordedMenuItem[] = [];
		const urlEditor = {
			getSelection: () => '',
			getCursor: () => ({ line: 0, ch: 12 }),
			getLine: () => 'Check out https://youtu.be/dQw4w9WgXcQ. thanks',
		} as unknown as Editor;

		editorMenuCb?.(createFakeMenu(topItems, subItems), urlEditor, {} as unknown as MarkdownView);
		const urlCaptureItem = subItems.find((i) => i.icon === 'lumina-source-capture');
		expect(urlCaptureItem).toBeDefined();

		urlCaptureItem?.clickFn?.();
		await Promise.resolve();
		await Promise.resolve();
		expect(openStudioView).toHaveBeenCalledWith({
			initialUrl: 'https://youtu.be/dQw4w9WgXcQ',
		});

		// 2) 데스크톱 일반 줄(URL 없음) -> 서브메뉴에 상시 노출 + 무인자 호출
		openStudioView.mockClear();
		const plainTop: RecordedMenuItem[] = [];
		const plainSub: RecordedMenuItem[] = [];
		const plainEditor = {
			getSelection: () => '',
			getCursor: () => ({ line: 0, ch: 3 }),
			getLine: () => 'Just normal markdown text',
		} as unknown as Editor;

		editorMenuCb?.(createFakeMenu(plainTop, plainSub), plainEditor, {} as unknown as MarkdownView);
		const plainCaptureItem = plainSub.find((i) => i.icon === 'lumina-source-capture');
		expect(plainCaptureItem).toBeDefined();

		plainCaptureItem?.clickFn?.();
		await Promise.resolve();
		await Promise.resolve();
		expect(openStudioView).toHaveBeenCalledWith(undefined);

		// 3) 스마트폰 평면 메뉴(URL 없음) -> 바텀시트 과밀 방지를 위해 미노출
		(Platform as { isMobile: boolean; isTablet: boolean; isDesktop: boolean }).isMobile = true;
		(Platform as { isMobile: boolean; isTablet: boolean; isDesktop: boolean }).isTablet = false;
		const phoneTop: RecordedMenuItem[] = [];
		editorMenuCb?.(createFakeMenu(phoneTop), plainEditor, {} as unknown as MarkdownView);
		expect(phoneTop.some((i) => i.icon === 'lumina-source-capture')).toBe(false);
	});

	it('PDF 뷰 헤더 액션 버튼을 1회만 주입하고 클릭·권한해제·destroy 시 정리한다', async () => {
		let layoutChangeCb: (() => void) | undefined;
		const settings = JSON.parse(JSON.stringify(DEFAULT_SETTINGS)) as LuminaPlugin['settings'];
		const openStudioView = vi.fn().mockResolvedValue(undefined);
		const ensureSourceCaptureManager = vi.fn().mockResolvedValue({ openStudioView });

		const pdfFile = new TFile();
		pdfFile.path = 'Docs/paper.pdf';
		pdfFile.extension = 'pdf';

		const container = document.createElement('div');
		document.body.appendChild(container);
		let actionClickCb: ((evt: MouseEvent) => void) | undefined;
		const addAction = vi.fn((_icon: string, _title: string, cb: (evt: MouseEvent) => void) => {
			actionClickCb = cb;
			const btn = document.createElement('button');
			container.appendChild(btn);
			return btn;
		});

		const pdfView = {
			file: pdfFile,
			addAction,
		};

		const plugin = {
			settings,
			registerEvent: vi.fn(),
			app: {
				workspace: {
					on: vi.fn((eventName: string, cb: () => void) => {
						if (eventName === 'layout-change') {
							layoutChangeCb = cb;
						}
						return {};
					}),
					getLeavesOfType: vi.fn((type: string) => (type === 'pdf' ? [{ view: pdfView }] : [])),
					getActiveFile: vi.fn(() => null),
				},
			},
			ensureSourceCaptureManager,
		} as unknown as LuminaPlugin;

		const em = new EventManager(plugin);
		em.registerEvents();

		// 초기 주입 1회 확인 + layout-change 재발생 시 중복 주입 안 함
		expect(addAction).toHaveBeenCalledTimes(1);
		expect(container.querySelectorAll('.lumina-capture-pdf-action')).toHaveLength(1);
		layoutChangeCb?.();
		expect(addAction).toHaveBeenCalledTimes(1);

		// 클릭 시 지연 로드 후 해당 PDF 파일로 Studio 탭 오픈
		actionClickCb?.(new MouseEvent('click'));
		await Promise.resolve();
		await Promise.resolve();
		expect(ensureSourceCaptureManager).toHaveBeenCalledTimes(1);
		expect(openStudioView).toHaveBeenCalledWith({ vaultFile: pdfFile });

		// 권한 해제 시 버튼 정리
		setReleasedFeatures([]);
		em.syncPdfViewActions();
		expect(container.querySelectorAll('.lumina-capture-pdf-action')).toHaveLength(0);

		// 권한 복원 후 다시 주입되고 destroy 시 정리
		setReleasedFeatures(['source-capture']);
		em.syncPdfViewActions();
		expect(container.querySelectorAll('.lumina-capture-pdf-action')).toHaveLength(1);
		em.destroy();
		expect(container.querySelectorAll('.lumina-capture-pdf-action')).toHaveLength(0);
		container.remove();
	});

	it('source-capture 기능이 미출시(비활성) 상태이면 file-menu와 editor-menu 모두 항목을 추가하지 않는다', () => {
		setReleasedFeatures([]);
		let fileMenuCb: ((menu: Menu, file: unknown) => void) | undefined;
		let editorMenuCb: ((menu: Menu, editor: Editor, view: MarkdownView) => void) | undefined;
		const settings = JSON.parse(JSON.stringify(DEFAULT_SETTINGS)) as LuminaPlugin['settings'];
		settings.misc.contextMenuEnabled = true;

		const plugin = {
			settings,
			registerEvent: vi.fn(),
			app: {
				workspace: {
					on: vi.fn((eventName: string, cb: (...args: unknown[]) => void) => {
						if (eventName === 'file-menu') {
							fileMenuCb = cb as (menu: Menu, file: unknown) => void;
						} else if (eventName === 'editor-menu') {
							editorMenuCb = cb as (menu: Menu, editor: Editor, view: MarkdownView) => void;
						}
						return {};
					}),
					getActiveFile: vi.fn(() => null),
				},
			},
			ensureSourceCaptureManager: vi.fn(),
		} as unknown as LuminaPlugin;

		const em = new EventManager(plugin);
		em.registerEvents();

		const pdfFile = new TFile();
		pdfFile.path = 'Docs/sample.pdf';
		pdfFile.extension = 'pdf';
		const fileItems: RecordedMenuItem[] = [];
		fileMenuCb?.(createFakeMenu(fileItems), pdfFile);
		expect(fileItems.some((i) => i.icon === 'lumina-source-capture')).toBe(false);

		const topItems: RecordedMenuItem[] = [];
		const subItems: RecordedMenuItem[] = [];
		const urlEditor = {
			getSelection: () => '',
			getCursor: () => ({ line: 0, ch: 10 }),
			getLine: () => 'See https://example.com/article',
		} as unknown as Editor;
		editorMenuCb?.(createFakeMenu(topItems, subItems), urlEditor, {} as unknown as MarkdownView);
		expect(subItems.some((i) => i.icon === 'lumina-source-capture')).toBe(false);
	});
});
