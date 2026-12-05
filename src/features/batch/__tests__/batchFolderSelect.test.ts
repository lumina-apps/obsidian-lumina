import { describe, it, expect, vi, afterEach } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';
import { Platform } from 'obsidian';
import BatchFolderSelect from '../../../shared/ui/BatchFolderSelect.svelte';

describe('BatchFolderSelect', () => {
	let container: HTMLDivElement | null = null;
	let instance: Record<string, unknown> | null = null;

	afterEach(() => {
		if (instance) {
			unmount(instance);
			instance = null;
		}
		container?.remove();
		container = null;
	});

	it('이미 특정 폴더가 선택된 상태에서 다시 열어도 전체 폴더 목록을 보여주고, 직접 타이핑할 때만 필터링한다', () => {
		container = document.createElement('div');
		document.body.appendChild(container);

		const folders = ['Archive', 'Film 1', 'Film 2', 'Projects'];
		const onChange = vi.fn();

		instance = mount(BatchFolderSelect, {
			target: container,
			props: {
				folders,
				value: 'Film 1',
				onChange,
			},
		});

		const input = container.querySelector('input') as HTMLInputElement;
		expect(input).not.toBeNull();

		// 1) 선택값이 'Film 1'인 상태에서 클릭해도 전체 4개 폴더가 모두 노출되어야 함
		input.click();
		flushSync();
		const allOptions = Array.from(document.querySelectorAll('[role="option"]')).map(
			(el) => el.textContent?.trim(),
		);
		expect(allOptions).toEqual(folders);

		// 2) 직접 타이핑하면 입력어로 필터링되어야 함
		input.value = 'proj';
		input.dispatchEvent(new Event('input', { bubbles: true }));
		flushSync();
		expect(onChange).toHaveBeenCalledWith('proj');

		// props.value가 부모에 의해 갱신된 상황 시뮬레이션
		unmount(instance);
		instance = mount(BatchFolderSelect, {
			target: container,
			props: {
				folders,
				value: 'Film',
				onChange,
			},
		});
		const input2 = container.querySelector('input') as HTMLInputElement;
		input2.value = 'Film';
		input2.dispatchEvent(new Event('input', { bubbles: true }));
		flushSync();

		const filteredOptions = Array.from(document.querySelectorAll('[role="option"]')).map(
			(el) => el.textContent?.trim(),
		);
		expect(filteredOptions).toEqual(['Film 1', 'Film 2']);
	});

	it('좁은 모바일 화면에서 우측에 치우친 폴더 선택을 열어도 드롭다운 메뉴가 뷰포트 밖으로 넘치지 않는다', () => {
		container = document.createElement('div');
		document.body.appendChild(container);

		const originalInnerWidthDesc = Object.getOwnPropertyDescriptor(window, 'innerWidth');
		Object.defineProperty(window, 'innerWidth', {
			configurable: true,
			writable: true,
			value: 360,
		});

		try {
			instance = mount(BatchFolderSelect, {
				target: container,
				props: {
					folders: ['Archive', 'Projects', 'Templates'],
					value: '',
					onChange: vi.fn(),
				},
			});
			flushSync();

			const rootEl = container.querySelector('.lumina-folder-select') as HTMLDivElement;
			expect(rootEl).not.toBeNull();
			const rectSpy = vi.spyOn(rootEl, 'getBoundingClientRect').mockReturnValue({
				left: 200,
				right: 350,
				top: 100,
				bottom: 130,
				width: 150,
				height: 30,
				x: 200,
				y: 100,
				toJSON: () => ({}),
			} as DOMRect);

			const input = container.querySelector('input') as HTMLInputElement;
			input.click();
			flushSync();

			expect(rectSpy).toHaveBeenCalled();
			const menus = document.body.querySelectorAll('.lumina-folder-select__menu');
			expect(menus).toHaveLength(1);
			const menu = menus[0] as HTMLDivElement;
			expect(menu.getAttribute('style')).toContain('left:');

			const left = Number.parseFloat(menu.style.left);
			const width = Number.parseFloat(menu.style.width);
			expect(left).toBeGreaterThanOrEqual(8);
			expect(width).toBeGreaterThanOrEqual(120);
			expect(left + width).toBeLessThanOrEqual(352);
		} finally {
			vi.restoreAllMocks();
			if (originalInnerWidthDesc) {
				Object.defineProperty(window, 'innerWidth', originalInnerWidthDesc);
			}
		}
	});

	it('모바일에서 가상 키보드(visualViewport)가 올라와 하단 공간이 좁으면 드롭다운을 입력창 위로 배치한다', () => {
		container = document.createElement('div');
		document.body.appendChild(container);

		const origIsMobile = Platform.isMobile;
		const origInnerWidthDesc = Object.getOwnPropertyDescriptor(window, 'innerWidth');
		const origInnerHeightDesc = Object.getOwnPropertyDescriptor(window, 'innerHeight');
		const origVvDesc = Object.getOwnPropertyDescriptor(window, 'visualViewport');

		Platform.isMobile = true;
		Object.defineProperty(window, 'innerWidth', { configurable: true, writable: true, value: 360 });
		Object.defineProperty(window, 'innerHeight', { configurable: true, writable: true, value: 800 });
		Object.defineProperty(window, 'visualViewport', {
			configurable: true,
			writable: true,
			value: {
				height: 420,
				width: 360,
				offsetTop: 0,
				addEventListener: vi.fn(),
				removeEventListener: vi.fn(),
			},
		});

		try {
			instance = mount(BatchFolderSelect, {
				target: container,
				props: {
					folders: ['Archive', 'Projects', 'Templates'],
					value: '',
					onChange: vi.fn(),
				},
			});
			flushSync();

			const rootEl = container.querySelector('.lumina-folder-select') as HTMLDivElement;
			vi.spyOn(rootEl, 'getBoundingClientRect').mockReturnValue({
				left: 20,
				right: 220,
				top: 340,
				bottom: 370,
				width: 200,
				height: 30,
				x: 20,
				y: 340,
				toJSON: () => ({}),
			} as DOMRect);

			const input = container.querySelector('input') as HTMLInputElement;
			input.click();
			flushSync();

			const menu = document.body.querySelector('.lumina-folder-select__menu') as HTMLDivElement;
			expect(menu).not.toBeNull();
			expect(menu.style.bottom).not.toBe('');
			expect(menu.style.top).toBe('');
			const maxHeight = Number.parseFloat(menu.style.maxHeight);
			expect(maxHeight).toBeLessThanOrEqual(332);
		} finally {
			Platform.isMobile = origIsMobile;
			vi.restoreAllMocks();
			if (origInnerWidthDesc) Object.defineProperty(window, 'innerWidth', origInnerWidthDesc);
			if (origInnerHeightDesc) Object.defineProperty(window, 'innerHeight', origInnerHeightDesc);
			if (origVvDesc) {
				Object.defineProperty(window, 'visualViewport', origVvDesc);
			} else {
				delete (window as unknown as { visualViewport?: unknown }).visualViewport;
			}
		}
	});

	it('모바일에서는 화살표 토글 버튼 탭 시 input 포커스 없이 입력칸에 붙은 목록을 열고, 데스크탑에서는 기존처럼 포커스를 유지한다', () => {
		container = document.createElement('div');
		document.body.appendChild(container);

		const origIsMobile = Platform.isMobile;
		try {
			// 1) 모바일: 화살표 버튼 탭 시 입력칸에 붙은 드롭다운 열림 & input.focus 미호출
			Platform.isMobile = true;
			const onChange = vi.fn();
			instance = mount(BatchFolderSelect, {
				target: container,
				props: {
					folders: ['Archive', 'Projects'],
					value: '',
					onChange,
				},
			});
			flushSync();

			const mobileInput = container.querySelector('input') as HTMLInputElement;
			const mobileFocusSpy = vi.spyOn(mobileInput, 'focus');
			const mobileToggleBtn = container.querySelector(
				'button[aria-label="Toggle folders"]',
			) as HTMLButtonElement;
			mobileToggleBtn.click();
			flushSync();

			const menu = document.body.querySelector('.lumina-folder-select__menu');
			expect(menu).not.toBeNull();
			expect(mobileFocusSpy).not.toHaveBeenCalled();

			// 옵션 선택 시 onChange 호출 후 드롭다운 닫힘
			const firstOption = menu?.querySelector('[role="option"]') as HTMLButtonElement;
			expect(firstOption).not.toBeNull();
			firstOption.click();
			flushSync();
			expect(onChange).toHaveBeenCalledWith('Archive');
			expect(document.body.querySelector('.lumina-folder-select__menu')).toBeNull();

			// 모바일에서 외부 touchstart 시 드롭다운 닫힘 확인
			mobileToggleBtn.click();
			flushSync();
			expect(document.body.querySelector('.lumina-folder-select__menu')).not.toBeNull();
			document.body.dispatchEvent(new Event('touchstart', { bubbles: true }));
			flushSync();
			expect(document.body.querySelector('.lumina-folder-select__menu')).toBeNull();

			unmount(instance);
			instance = null;

			// 2) 데스크탑: 기존과 동일하게 플로팅 드롭다운 열기 & input.focus 호출
			Platform.isMobile = false;
			instance = mount(BatchFolderSelect, {
				target: container,
				props: {
					folders: ['Archive', 'Projects'],
					value: '',
					onChange: vi.fn(),
				},
			});
			flushSync();

			const desktopInput = container.querySelector('input') as HTMLInputElement;
			const desktopFocusSpy = vi.spyOn(desktopInput, 'focus');
			const desktopToggleBtn = container.querySelector(
				'button[aria-label="Toggle folders"]',
			) as HTMLButtonElement;
			desktopToggleBtn.click();
			flushSync();

			expect(document.body.querySelector('.lumina-folder-select__menu')).not.toBeNull();
			expect(desktopFocusSpy).toHaveBeenCalledTimes(1);
		} finally {
			Platform.isMobile = origIsMobile;
			vi.restoreAllMocks();
		}
	});
});
