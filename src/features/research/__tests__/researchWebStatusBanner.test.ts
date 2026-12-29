/** @vitest-environment jsdom */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';
import { t } from '../../../shared/locales/helpers';
import ResearchDepthCompare from '../ui/ResearchDepthCompare.svelte';
import ResearchWebStatusBanner from '../ui/ResearchWebStatusBanner.svelte';

describe('ResearchWebStatusBanner & ResearchDepthCompare', () => {
	let container: HTMLDivElement;
	let mounted: Record<string, unknown> | null = null;

	beforeEach(() => {
		container = document.createElement('div');
		document.body.appendChild(container);
	});

	afterEach(() => {
		if (mounted) {
			unmount(mounted);
			mounted = null;
		}
		container.remove();
	});

	it('ResearchWebStatusBanner가 vault/web 미설정/vault-web 미설정/연결 완료 상태를 올바르게 분기한다', () => {
		const onSwitchToVault = vi.fn();
		const onOpenWebSettings = vi.fn();

		// vault 스코프에서는 배너 미노출
		mounted = mount(ResearchWebStatusBanner, {
			target: container,
			props: {
				scope: 'vault',
				isWebConfigured: false,
				isWebOnlyBlocked: false,
				activeWebProviderLabel: '',
				onSwitchToVault,
				onOpenWebSettings,
			},
		});
		flushSync();
		expect(container.children).toHaveLength(0);

		// web + 미설정 → 차단 배너 + 볼트 전환 + 설정 버튼
		unmount(mounted);
		mounted = mount(ResearchWebStatusBanner, {
			target: container,
			props: {
				scope: 'web',
				isWebConfigured: false,
				isWebOnlyBlocked: true,
				activeWebProviderLabel: '',
				onSwitchToVault,
				onOpenWebSettings,
			},
		});
		flushSync();
		expect(container.querySelector('.lumina-web-status-bar.is-blocked')).not.toBeNull();
		const blockedBtns = container.querySelectorAll('.lumina-web-status-actions button') as NodeListOf<HTMLButtonElement>;
		expect(blockedBtns).toHaveLength(2);
		blockedBtns[0].click();
		blockedBtns[1].click();
		expect(onSwitchToVault).toHaveBeenCalledTimes(1);
		expect(onOpenWebSettings).toHaveBeenCalledTimes(1);

		// vault-web + 미설정 → 폴백 안내 + 설정 버튼만 표시
		unmount(mounted);
		mounted = mount(ResearchWebStatusBanner, {
			target: container,
			props: {
				scope: 'vault-web',
				isWebConfigured: false,
				isWebOnlyBlocked: false,
				activeWebProviderLabel: '',
				onSwitchToVault,
				onOpenWebSettings,
			},
		});
		flushSync();
		expect(container.querySelector('.lumina-web-status-bar.is-blocked')).toBeNull();
		expect(container.querySelector('.lumina-web-status-bar.is-warning')).not.toBeNull();
		expect(container.querySelectorAll('.lumina-web-status-actions button')).toHaveLength(1);

		// 연결 완료 상태
		unmount(mounted);
		mounted = mount(ResearchWebStatusBanner, {
			target: container,
			props: {
				scope: 'web',
				isWebConfigured: true,
				isWebOnlyBlocked: false,
				activeWebProviderLabel: 'Tavily',
				onSwitchToVault,
				onOpenWebSettings,
			},
		});
		flushSync();
		expect(container.querySelector('.lumina-web-connected-row')?.textContent).toContain('Tavily');
		(container.querySelector('.lumina-web-connected-row button') as HTMLButtonElement).click();
		expect(onOpenWebSettings).toHaveBeenCalledTimes(2);
	});

	it('ResearchDepthCompare가 PRO 배지·비교표 토글·깊이 선택 콜백을 처리한다', () => {
		const onSelectDepth = vi.fn();
		mounted = mount(ResearchDepthCompare, {
			target: container,
			props: {
				depthOptions: ['quick', 'standard', 'deep'],
				selectedDepth: 'quick',
				previewDepth: 'deep',
				isPro: false,
				onSelectDepth,
			},
		});
		flushSync();

		expect(container.querySelector('.lumina-depth-pro-badge')?.textContent).toBe('PRO');
		const toggleBtn = container.querySelector('.lumina-depth-compare-toggle') as HTMLButtonElement;
		expect(toggleBtn.getAttribute('aria-expanded')).toBe('false');
		expect(toggleBtn.textContent?.trim()).toBe(t('deepResearch.depthDesc.compareBtn'));
		expect(container.querySelector('.lumina-depth-compare-list')).toBeNull();

		toggleBtn.click();
		flushSync();
		expect(toggleBtn.getAttribute('aria-expanded')).toBe('true');
		expect(toggleBtn.textContent?.trim()).toBe(t('deepResearch.depthDesc.hideCompareBtn'));

		const items = container.querySelectorAll('.lumina-depth-compare-item') as NodeListOf<HTMLButtonElement>;
		expect(items).toHaveLength(3);
		expect(items[0].classList.contains('is-active')).toBe(true);
		items[1].click();
		expect(onSelectDepth).toHaveBeenCalledWith('standard');
	});
});
