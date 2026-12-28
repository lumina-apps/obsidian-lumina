import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';
import StudioModelActions from './StudioModelActions.svelte';

describe('StudioModelActions', () => {
	let container: HTMLDivElement;

	beforeEach(() => {
		container = document.createElement('div');
		document.body.appendChild(container);
	});

	afterEach(() => {
		container.remove();
	});

	it('칩 목록과 pass-through 클래스를 렌더링하고 설정 버튼 클릭을 전달한다', () => {
		const onOpenSettings = vi.fn();
		const comp = mount(StudioModelActions, {
			target: container,
			props: {
				chips: [
					{
						text: 'Whisper · ko',
						title: 'STT: Whisper · ko',
						icon: 'mic',
					},
					{
						text: 'gpt-4o-mini',
						title: 'Model: OpenAI · gpt-4o-mini',
						icon: 'sparkles',
						accentIcon: true,
					},
					{
						text: 'No LLM',
						title: 'No LLM',
						muted: true,
						className: 'is-no-llm',
					},
				],
				settingsTitle: 'Open settings',
				onOpenSettings,
				wrap: true,
				chipMaxWidth: '190px',
				containerClass: 'lumina-test-actions',
				chipClass: 'lumina-test-chip',
				chipIconClass: 'lumina-test-chip__icon',
				chipTextClass: 'lumina-test-chip__text',
				settingsBtnClass: 'lumina-test-settings-btn',
				settingsBtnIconClass: 'lumina-test-settings-btn__icon',
			},
		});
		flushSync();

		const root = container.querySelector('.lumina-test-actions') as HTMLElement | null;
		expect(root).not.toBeNull();
		expect(root?.classList.contains('is-wrap')).toBe(true);
		expect(root?.style.getPropertyValue('--lumina-studio-chip-max-width')).toBe('190px');

		const chips = container.querySelectorAll('.lumina-test-chip');
		expect(chips).toHaveLength(3);
		expect(chips[0].querySelector('.lumina-test-chip__text')?.textContent?.trim()).toBe('Whisper · ko');
		expect(chips[1].querySelector('.lumina-test-chip__icon')?.classList.contains('is-accent')).toBe(true);
		expect(chips[2].classList.contains('is-no-llm')).toBe(true);
		expect(chips[2].classList.contains('is-muted')).toBe(true);
		expect(chips[2].querySelector('.lumina-test-chip__icon')).toBeNull();

		const btn = container.querySelector('button.lumina-test-settings-btn') as HTMLButtonElement | null;
		expect(btn?.getAttribute('aria-label')).toBe('Open settings');
		btn?.click();
		expect(onOpenSettings).toHaveBeenCalledTimes(1);

		void unmount(comp);
	});
});
