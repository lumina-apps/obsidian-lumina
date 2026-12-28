import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createRawSnippet, flushSync, mount, unmount } from 'svelte';
import StudioHeader from './StudioHeader.svelte';

describe('StudioHeader', () => {
	let container: HTMLDivElement;

	beforeEach(() => {
		container = document.createElement('div');
		document.body.appendChild(container);
	});

	afterEach(() => {
		container.remove();
	});

	const sampleActions = createRawSnippet(() => ({
		render: () => '<button type="button" class="test-header-btn">Settings</button>',
	}));

	it('side-icon 레이아웃과 pass-through 클래스를 렌더링한다', () => {
		const comp = mount(StudioHeader, {
			target: container,
			props: {
				iconName: 'sparkles',
				title: 'Source Capture',
				subtitle: 'Capture notes quickly',
				layout: 'side-icon',
				actions: sampleActions,
				headerClass: 'lumina-capture-header',
				mainClass: 'lumina-capture-header__title-wrap',
				iconClass: 'lumina-capture-header__icon',
				titleClass: 'lumina-capture-header__title',
				subtitleClass: 'lumina-capture-header__subtitle',
				actionsClass: 'lumina-capture-header__actions',
			},
		});
		flushSync();

		const header = container.querySelector('.lumina-capture-header');
		expect(header?.classList.contains('is-side-icon')).toBe(true);
		expect(container.querySelector('.lumina-capture-header__title-row')).toBeNull();
		expect(container.querySelector('.lumina-capture-header__title')?.textContent?.trim()).toBe(
			'Source Capture',
		);
		expect(container.querySelector('.lumina-capture-header__subtitle')?.textContent?.trim()).toBe(
			'Capture notes quickly',
		);
		expect(container.querySelector('.lumina-capture-header__actions .test-header-btn')).not.toBeNull();

		void unmount(comp);
	});

	it('inline-icon 레이아웃은 title-row 안에 아이콘과 제목을 묶어 렌더링한다', () => {
		const comp = mount(StudioHeader, {
			target: container,
			props: {
				iconName: 'sunrise',
				title: 'Daily Hub',
				subtitle: 'Daily briefings',
				layout: 'inline-icon',
				titleRowClass: 'lumina-daily-hub__title-row',
				iconClass: 'lumina-daily-hub__title-icon',
				titleClass: 'lumina-daily-hub__title',
			},
		});
		flushSync();

		const row = container.querySelector('.lumina-daily-hub__title-row');
		expect(row).not.toBeNull();
		expect(row?.querySelector('.lumina-daily-hub__title-icon')).not.toBeNull();
		expect(row?.querySelector('.lumina-daily-hub__title')?.textContent?.trim()).toBe('Daily Hub');
		expect(container.querySelector('.lumina-studio-header__actions')).toBeNull();

		void unmount(comp);
	});
});
