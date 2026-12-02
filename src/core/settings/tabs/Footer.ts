import { t } from '../../../shared/locales/helpers';

/** 설정 창 하단의 GitHub 및 가이드 푸터 렌더링 */
export function renderDonationFooter(el: HTMLElement, langSuffix: string): void {
	const footer = el.createDiv({ cls: 'lumina-settings__footer' });

	// 좌측: 한 줄 안내 문구 영역
	const info = footer.createDiv({ cls: 'lumina-settings__footer-info' });
	info.createDiv({
		cls: 'lumina-settings__footer-desc',
		text: t('settings.misc.donate.desc'),
	});

	// 우측: GitHub 및 언어별 가이드 링크 버튼 영역
	const actions = footer.createDiv({ cls: 'lumina-settings__footer-actions' });

	const createActionBtn = (text: string, url: string, variant: 'primary' | 'secondary' | 'ghost' = 'secondary') => {
		const a = actions.createEl('a', {
			text,
			cls: `lumina-settings__footer-btn lumina-settings__footer-btn--${variant}`,
		});
		a.href = url;
		a.target = '_blank';
		a.rel = 'noopener noreferrer';
	};

	const repoUrl = 'https://github.com/lumina-apps/obsidian-lumina';
	const guideUrl = langSuffix === 'EN'
		? `${repoUrl}#quick-start`
		: `${repoUrl}/blob/main/docs/README_${langSuffix}.md`;

	createActionBtn('⭐ GitHub', repoUrl, 'secondary');
	createActionBtn(t('settings.misc.donate.guide'), guideUrl, 'ghost');
}
