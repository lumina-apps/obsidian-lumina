import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';
import StudioTabHeader from './StudioTabHeader.svelte';

describe('StudioTabHeader', () => {
	let container: HTMLDivElement;

	beforeEach(() => {
		container = document.createElement('div');
		document.body.appendChild(container);
	});

	afterEach(() => {
		container.remove();
	});

	it('브랜드와 탭(data-tab, suffix, is-active)을 렌더링하고 pass-through 클래스를 유지한다', () => {
		const onSelectTab = vi.fn();
		const comp = mount(StudioTabHeader, {
			target: container,
			props: {
				brandIcon: 'sliders',
				brandTitle: 'Batch Studio',
				tabs: [
					{ id: 'workspace', icon: 'sliders', label: 'Workspace' },
					{ id: 'watch', icon: 'folder-sync', label: 'Watch', suffix: '🔒' },
					{ id: 'history', icon: 'history', label: 'History', suffix: '(3)' },
				],
				activeTabId: 'workspace',
				onSelectTab,
				headerClass: 'lumina-test-header',
				brandClass: 'lumina-test-brand',
				brandIconClass: 'lumina-test-brand__icon',
				brandTitleClass: 'lumina-test-brand__title',
				tabsClass: 'lumina-test-tabs',
				tabClass: 'lumina-test-tab',
				tabIconClass: 'lumina-test-tab-icon',
			},
		});
		flushSync();

		expect(container.querySelector('.lumina-test-header')).not.toBeNull();
		expect(container.querySelector('.lumina-test-brand__title')?.textContent?.trim()).toBe(
			'Batch Studio',
		);

		const tabs = container.querySelectorAll('.lumina-test-tab');
		expect(tabs).toHaveLength(3);
		expect(tabs[0].classList.contains('is-active')).toBe(true);
		expect(tabs[0].getAttribute('data-tab')).toBe('workspace');
		expect(tabs[1].textContent?.trim()).toBe('Watch 🔒');
		expect(tabs[2].textContent?.trim()).toBe('History (3)');

		(tabs[2] as HTMLButtonElement).click();
		expect(onSelectTab).toHaveBeenCalledWith('history');

		void unmount(comp);
	});
});
