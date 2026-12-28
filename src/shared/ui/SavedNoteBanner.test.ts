import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createRawSnippet, flushSync, mount, unmount } from 'svelte';
import SavedNoteBanner from './SavedNoteBanner.svelte';

describe('SavedNoteBanner', () => {
	let container: HTMLDivElement;

	beforeEach(() => {
		container = document.createElement('div');
		document.body.appendChild(container);
	});

	afterEach(() => {
		container.remove();
	});

	const sampleActions = createRawSnippet(() => ({
		render: () => '<button type="button" class="test-action-btn">Open</button>',
	}));

	it('inline 변형, 미저장 배지, 상태 메시지, actions 스니펫, pass-through 클래스를 렌더링한다', () => {
		const comp = mount(SavedNoteBanner, {
			target: container,
			props: {
				summaryText: '✓ Notes/Report.md',
				unsavedBadgeText: 'Unsaved',
				statusMessage: 'MOC updated',
				variant: 'inline',
				actions: sampleActions,
				rowClass: 'lumina-saved-row',
				infoClass: 'lumina-saved-path-wrap',
				summaryClass: 'lumina-saved-path',
				unsavedBadgeClass: 'lumina-unsaved-badge',
				actionsClass: 'lumina-saved-actions',
				statusClass: 'lumina-moc-status',
			},
		});
		flushSync();

		const row = container.querySelector('.lumina-saved-row');
		expect(row?.classList.contains('is-inline')).toBe(true);
		expect(container.querySelector('.lumina-saved-path')?.textContent?.trim()).toBe(
			'✓ Notes/Report.md',
		);
		expect(container.querySelector('.lumina-unsaved-badge')?.textContent?.trim()).toBe('Unsaved');
		expect(container.querySelector('.lumina-saved-actions .test-action-btn')).not.toBeNull();
		expect(container.querySelector('.lumina-moc-status')?.textContent?.trim()).toBe('MOC updated');

		void unmount(comp);
	});

	it('surface 변형에서 unsavedBadgeText와 statusMessage가 없으면 숨긴다', () => {
		const comp = mount(SavedNoteBanner, {
			target: container,
			props: {
				summaryText: 'Saved 2 notes',
				variant: 'surface',
				actions: sampleActions,
			},
		});
		flushSync();

		expect(container.querySelector('.lumina-saved-banner')?.classList.contains('is-surface')).toBe(
			true,
		);
		expect(container.querySelector('.lumina-saved-banner__unsaved')).toBeNull();
		expect(container.querySelector('.lumina-saved-banner__status')).toBeNull();

		void unmount(comp);
	});
});
