import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';
import { TFile } from 'obsidian';
import type LuminaPlugin from '../../../main';
import { t } from '../../../shared/locales/helpers';
import ContextSelector from './ContextSelector.svelte';

function createVaultFile(filePath: string): TFile {
	const file = new TFile();
	file.path = filePath;
	file.name = filePath.split('/').pop() ?? filePath;
	file.basename = file.name.replace(/\.[^.]+$/, '');
	file.extension = file.name.includes('.') ? file.name.split('.').pop() ?? 'md' : 'md';
	return file;
}

function createMockPlugin() {
	const alpha = createVaultFile('Notes/Alpha.md');
	const beta = createVaultFile('Projects/Beta.md');
	const files = [alpha, beta];

	const plugin = {
		app: {
			vault: {
				getFiles: () => files,
				getMarkdownFiles: () => files,
				getAllLoadedFiles: () => files,
			},
			metadataCache: {
				getTags: () => ({ '#work': 2, '#idea': 1 }),
			},
			workspace: {
				getActiveFile: () => alpha,
				getActiveViewOfType: () => null,
			},
		},
		settings: {},
	} as unknown as LuminaPlugin;

	return { plugin, alpha, beta };
}

describe('ContextSelector 카테고리 및 키보드 탐색', () => {
	let container: HTMLDivElement;
	let instance: Record<string, unknown> | null = null;

	const origScrollIntoView = HTMLElement.prototype.scrollIntoView;

	beforeEach(() => {
		HTMLElement.prototype.scrollIntoView = vi.fn();
		container = document.createElement('div');
		document.body.appendChild(container);
	});

	afterEach(() => {
		if (instance) {
			void unmount(instance);
			instance = null;
		}
		container.remove();
		HTMLElement.prototype.scrollIntoView = origScrollIntoView;
	});

	it('초기 categories 뷰에서 카테고리 목록을 렌더링한다', () => {
		const { plugin } = createMockPlugin();
		instance = mount(ContextSelector, {
			target: container,
			props: {
				plugin,
				searchQuery: '',
				onSelect: vi.fn(),
				onClose: vi.fn(),
			},
		});
		flushSync();

		const categoryButtons = container.querySelectorAll('.lumina-context-selector__item--category');
		expect(categoryButtons.length).toBeGreaterThanOrEqual(4);
	});

	it('file 카테고리 선택 시 items 뷰로 이동하고 뒤로 가기 및 항목 선택 콜백이 정상 동작한다', () => {
		const { plugin, beta } = createMockPlugin();
		const onSelect = vi.fn();
		const onClose = vi.fn();
		const onFocusTextarea = vi.fn();

		instance = mount(ContextSelector, {
			target: container,
			props: {
				plugin,
				searchQuery: '',
				onSelect,
				onClose,
				onFocusTextarea,
			},
		});
		flushSync();

		// file 카테고리 클릭
		const categoryButtons = Array.from(
			container.querySelectorAll<HTMLButtonElement>('.lumina-context-selector__item--category'),
		);
		const filesCat = categoryButtons.find((btn) => /file|파일/i.test(btn.textContent ?? ''));
		expect(filesCat).toBeDefined();
		filesCat?.click();
		flushSync();

		expect(onFocusTextarea).toHaveBeenCalledTimes(1);
		expect(container.querySelector('.lumina-context-selector__back-btn')).not.toBeNull();
		expect(container.textContent).toContain('Alpha');
		expect(container.textContent).toContain('Beta');

		// 뒤로 가기 클릭 -> categories 뷰 복귀
		const backBtn = container.querySelector<HTMLButtonElement>('.lumina-context-selector__back-btn');
		backBtn?.click();
		flushSync();
		expect(container.querySelectorAll('.lumina-context-selector__item--category').length).toBeGreaterThan(0);
		expect(onFocusTextarea).toHaveBeenCalledTimes(2);

		// 다시 file 카테고리 들어가서 Beta 항목 선택
		const filesCatAgain = Array.from(
			container.querySelectorAll<HTMLButtonElement>('.lumina-context-selector__item--category'),
		).find((btn) => /file|파일/i.test(btn.textContent ?? ''));
		filesCatAgain?.click();
		flushSync();

		const betaItem = Array.from(
			container.querySelectorAll<HTMLButtonElement>('.lumina-popup-selector__item'),
		).find((btn) => btn.textContent?.includes('Beta'));
		expect(betaItem).toBeDefined();
		betaItem?.click();

		expect(onSelect).toHaveBeenCalledWith(expect.objectContaining({ type: 'file', path: beta.path }));
		expect(onClose).toHaveBeenCalledTimes(1);
	});

	it('active_note 즉시 카테고리는 items 뷰를 거치지 않고 바로 onSelect와 onClose를 호출한다', () => {
		const { plugin, alpha } = createMockPlugin();
		const onSelect = vi.fn();
		const onClose = vi.fn();

		instance = mount(ContextSelector, {
			target: container,
			props: {
				plugin,
				searchQuery: '',
				onSelect,
				onClose,
			},
		});
		flushSync();

		const activeNoteCat = Array.from(
			container.querySelectorAll<HTMLButtonElement>('.lumina-context-selector__item--category'),
		).find((btn) => btn.textContent?.includes(t('settings.chat.context.categoryActiveNote')));
		expect(activeNoteCat).toBeDefined();
		activeNoteCat?.click();
		flushSync();

		expect(onSelect).toHaveBeenCalledWith(expect.objectContaining({ path: alpha.path }));
		expect(onClose).toHaveBeenCalledTimes(1);
	});

	it('searchQuery가 주어지면 categories 뷰에서 직접 검색 결과(directSearchItems)를 노출하고 선택할 수 있다', () => {
		const { plugin, beta } = createMockPlugin();
		const onSelect = vi.fn();
		const onClose = vi.fn();

		instance = mount(ContextSelector, {
			target: container,
			props: {
				plugin,
				searchQuery: 'Beta',
				onSelect,
				onClose,
			},
		});
		flushSync();

		const betaItem = Array.from(
			container.querySelectorAll<HTMLButtonElement>('.lumina-popup-selector__item'),
		).find((btn) => btn.textContent?.includes('Projects/Beta.md'));
		expect(betaItem).toBeDefined();
		betaItem?.click();

		expect(onSelect).toHaveBeenCalledWith(expect.objectContaining({ type: 'file', path: beta.path }));
		expect(onClose).toHaveBeenCalledTimes(1);
	});

	it('ArrowDown으로 활성 인덱스를 이동하고 Escape는 items 뷰에서 뒤로 가기, categories 뷰에서 닫기를 수행한다', () => {
		const { plugin } = createMockPlugin();
		const onClose = vi.fn();

		instance = mount(ContextSelector, {
			target: container,
			props: {
				plugin,
				searchQuery: '',
				onSelect: vi.fn(),
				onClose,
			},
		});
		flushSync();

		const itemsBefore = container.querySelectorAll('.lumina-popup-selector__item');
		expect(itemsBefore[0]?.classList.contains('is-active')).toBe(true);

		document.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
		flushSync();
		expect(itemsBefore[1]?.classList.contains('is-active')).toBe(true);

		// file 카테고리 진입 후 Escape -> 닫히지 않고 categories 뷰로 복귀
		const filesCat = Array.from(
			container.querySelectorAll<HTMLButtonElement>('.lumina-context-selector__item--category'),
		).find((btn) => /file|파일/i.test(btn.textContent ?? ''));
		filesCat?.click();
		flushSync();
		expect(container.querySelector('.lumina-context-selector__back-btn')).not.toBeNull();

		document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
		flushSync();
		expect(onClose).not.toHaveBeenCalled();
		expect(container.querySelectorAll('.lumina-context-selector__item--category').length).toBeGreaterThan(0);

		// categories 뷰에서 Escape -> onClose(true) 호출
		document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
		expect(onClose).toHaveBeenCalledWith(true);
	});
});
