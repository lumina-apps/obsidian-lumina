import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';
import StudioModelWarningBanner from './StudioModelWarningBanner.svelte';

describe('StudioModelWarningBanner', () => {
	let container: HTMLDivElement;

	beforeEach(() => {
		container = document.createElement('div');
		document.body.appendChild(container);
	});

	afterEach(() => {
		container.remove();
	});

	it('기본 tone(warning)은 role=alert와 warning 클래스를 사용하고 버튼 클릭을 호출한다', () => {
		const onAction = vi.fn();
		const comp = mount(StudioModelWarningBanner, {
			target: container,
			props: {
				message: 'No model configured',
				actionLabel: 'Open settings',
				onAction,
				bannerClass: 'lumina-test-warning',
				iconClass: 'lumina-test-warning__icon',
				msgClass: 'lumina-test-warning__msg',
				btnClass: 'lumina-test-warning__btn',
			},
		});
		flushSync();

		const banner = container.querySelector('.lumina-test-warning');
		expect(banner?.getAttribute('role')).toBe('alert');
		expect(banner?.classList.contains('is-warning')).toBe(true);
		expect(container.querySelector('.lumina-test-warning__msg')?.textContent?.trim()).toBe(
			'No model configured',
		);

		(container.querySelector('.lumina-test-warning__btn') as HTMLButtonElement | null)?.click();
		expect(onAction).toHaveBeenCalledTimes(1);

		void unmount(comp);
	});

	it('tone=info이면 role=status와 is-info 클래스를 사용한다', () => {
		const comp = mount(StudioModelWarningBanner, {
			target: container,
			props: {
				tone: 'info',
				message: 'STT only mode',
				actionLabel: 'Settings',
				onAction: vi.fn(),
			},
		});
		flushSync();

		const banner = container.querySelector('.lumina-studio-model-warning');
		expect(banner?.getAttribute('role')).toBe('status');
		expect(banner?.classList.contains('is-info')).toBe(true);

		void unmount(comp);
	});
});
