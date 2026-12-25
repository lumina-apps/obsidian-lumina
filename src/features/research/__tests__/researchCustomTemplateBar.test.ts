/** @vitest-environment jsdom */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';
import { t } from '../../../shared/locales/helpers';
import ResearchCustomTemplateBar from '../ui/ResearchCustomTemplateBar.svelte';

describe('ResearchCustomTemplateBar', () => {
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

	it('경로 입력·파일 선택·스타터 생성 콜백을 호출하고 onPickCustomTemplate 미전달 시 선택 버튼을 숨긴다', () => {
		const onPathInput = vi.fn();
		const onPickCustomTemplate = vi.fn();
		const onCreateStarterTemplate = vi.fn();
		const onSwitchToBriefing = vi.fn();

		mounted = mount(ResearchCustomTemplateBar, {
			target: container,
			props: {
				customTemplatePath: 'Templates/A.md',
				customTemplateError: null,
				isPlanning: false,
				isCreatingStarter: false,
				onPathInput,
				onPickCustomTemplate,
				onCreateStarterTemplate,
				onSwitchToBriefing,
			},
		});
		flushSync();

		const input = container.querySelector('.lumina-custom-tpl-input') as HTMLInputElement;
		expect(input.value).toBe('Templates/A.md');
		expect(input.classList.contains('is-invalid')).toBe(false);
		expect(input.getAttribute('aria-invalid')).toBe('false');

		input.value = 'Templates/B.md';
		input.dispatchEvent(new Event('input', { bubbles: true }));
		expect(onPathInput).toHaveBeenCalledWith('Templates/B.md');

		const actionBtns = container.querySelectorAll('.lumina-tpl-action-btn') as NodeListOf<HTMLButtonElement>;
		expect(actionBtns).toHaveLength(2);
		actionBtns[0].click();
		actionBtns[1].click();
		expect(onPickCustomTemplate).toHaveBeenCalledTimes(1);
		expect(onCreateStarterTemplate).toHaveBeenCalledTimes(1);
		expect(container.querySelector('.lumina-custom-tpl-warn')).toBeNull();

		// onPickCustomTemplate 생략 시 스타터 버튼 1개만 표시
		unmount(mounted);
		mounted = mount(ResearchCustomTemplateBar, {
			target: container,
			props: {
				customTemplatePath: '',
				customTemplateError: null,
				isPlanning: false,
				isCreatingStarter: true,
				onPathInput,
				onCreateStarterTemplate,
				onSwitchToBriefing,
			},
		});
		flushSync();
		const onlyBtns = container.querySelectorAll('.lumina-tpl-action-btn') as NodeListOf<HTMLButtonElement>;
		expect(onlyBtns).toHaveLength(1);
		expect(onlyBtns[0].disabled).toBe(true);
	});

	it('오류가 있으면 invalid 상태와 경고 배너를 표시하고 briefing 전환 및 isPlanning 비활성화를 처리한다', () => {
		const onSwitchToBriefing = vi.fn();
		mounted = mount(ResearchCustomTemplateBar, {
			target: container,
			props: {
				customTemplatePath: 'Missing.md',
				customTemplateError: 'Template not found',
				isPlanning: false,
				isCreatingStarter: false,
				onPathInput: vi.fn(),
				onCreateStarterTemplate: vi.fn(),
				onSwitchToBriefing,
			},
		});
		flushSync();

		const input = container.querySelector('.lumina-custom-tpl-input') as HTMLInputElement;
		expect(input.classList.contains('is-invalid')).toBe(true);
		expect(input.getAttribute('aria-invalid')).toBe('true');

		const warn = container.querySelector('.lumina-custom-tpl-warn[role="alert"]');
		expect(warn?.textContent).toContain('Template not found');

		const switchBtn = container.querySelector('.lumina-custom-tpl-switch') as HTMLButtonElement;
		expect(switchBtn.textContent?.trim()).toBe(t('deepResearch.templates.switchToBriefingBtn'));
		switchBtn.click();
		expect(onSwitchToBriefing).toHaveBeenCalledTimes(1);

		// isPlanning: true 시 입력창과 모든 버튼 비활성화
		unmount(mounted);
		mounted = mount(ResearchCustomTemplateBar, {
			target: container,
			props: {
				customTemplatePath: 'Missing.md',
				customTemplateError: 'Template not found',
				isPlanning: true,
				isCreatingStarter: false,
				onPathInput: vi.fn(),
				onPickCustomTemplate: vi.fn(),
				onCreateStarterTemplate: vi.fn(),
				onSwitchToBriefing,
			},
		});
		flushSync();

		expect((container.querySelector('.lumina-custom-tpl-input') as HTMLInputElement).disabled).toBe(true);
		expect((container.querySelector('.lumina-custom-tpl-switch') as HTMLButtonElement).disabled).toBe(true);
		container.querySelectorAll('.lumina-tpl-action-btn').forEach((btn) => {
			expect((btn as HTMLButtonElement).disabled).toBe(true);
		});
	});
});
