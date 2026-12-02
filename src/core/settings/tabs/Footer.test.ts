import { describe, it, expect } from 'vitest';
import { renderDonationFooter } from './Footer';

describe('renderDonationFooter', () => {
	it('renders GitHub Sponsors, GitHub repo, and Korean README guide when langSuffix is KO', () => {
		const container = document.createElement('div');
		renderDonationFooter(container, 'KO');

		const footer = container.querySelector('.lumina-settings__footer');
		expect(footer).not.toBeNull();

		const buttons = Array.from(container.querySelectorAll<HTMLAnchorElement>('.lumina-settings__footer-btn'));
		expect(buttons).toHaveLength(3);

		// 첫 번째 버튼: GitHub Sponsors (primary)
		expect(buttons[0].href).toBe('https://github.com/sponsors/lumina-apps');
		expect(buttons[0].classList.contains('lumina-settings__footer-btn--primary')).toBe(true);

		// 두 번째 버튼: GitHub 저장소 메인 (secondary)
		expect(buttons[1].href).toBe('https://github.com/lumina-apps/obsidian-lumina');
		expect(buttons[1].classList.contains('lumina-settings__footer-btn--secondary')).toBe(true);

		// 세 번째 버튼: 한국어 README 가이드 링크 (ghost)
		expect(buttons[2].href).toBe('https://github.com/lumina-apps/obsidian-lumina/blob/main/docs/README_KO.md');
		expect(buttons[2].classList.contains('lumina-settings__footer-btn--ghost')).toBe(true);
	});

	it('renders GitHub Sponsors, GitHub repo, and English quick-start guide when langSuffix is EN', () => {
		const container = document.createElement('div');
		renderDonationFooter(container, 'EN');

		const buttons = Array.from(container.querySelectorAll<HTMLAnchorElement>('.lumina-settings__footer-btn'));
		expect(buttons).toHaveLength(3);

		// 첫 번째 버튼: GitHub Sponsors (primary)
		expect(buttons[0].href).toBe('https://github.com/sponsors/lumina-apps');
		expect(buttons[0].classList.contains('lumina-settings__footer-btn--primary')).toBe(true);

		// 두 번째 버튼: GitHub 저장소 메인 (secondary)
		expect(buttons[1].href).toBe('https://github.com/lumina-apps/obsidian-lumina');
		expect(buttons[1].classList.contains('lumina-settings__footer-btn--secondary')).toBe(true);

		// 세 번째 버튼: 영문 README 퀵스타트 링크 (ghost)
		expect(buttons[2].href).toBe('https://github.com/lumina-apps/obsidian-lumina#quick-start');
		expect(buttons[2].classList.contains('lumina-settings__footer-btn--ghost')).toBe(true);
	});
});
