/** @vitest-environment jsdom */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';
import CustomTemplatePathBar from './CustomTemplatePathBar.svelte';

describe('CustomTemplatePathBar', () => {
	let container: HTMLDivElement;
	let mounted: Record<string, unknown> | null = null;

	beforeEach(() => {
		container = document.createElement('div');
		document.body.appendChild(container);
	});

	afterEach(() => {
		if (mounted) {
			void unmount(mounted);
			mounted = null;
		}
		container.remove();
	});

	it('입력·확정(blur/Enter)·선택·스타터 생성·오류 전환 콜백을 모두 올바르게 호출한다', () => {
		const onInput = vi.fn();
		const onCommit = vi.fn();
		const onPick = vi.fn();
		const onCreateStarter = vi.fn();
		const onSwitchFallback = vi.fn();

		mounted = mount(CustomTemplatePathBar, {
			target: container,
			props: {
				inputId: 'test-tpl-input',
				label: 'Custom template path',
				placeholder: 'Templates/Custom.md',
				value: 'Templates/Missing.md',
				error: 'File not found',
				pickBtnLabel: 'Choose...',
				createStarterBtnLabel: 'Starter',
				switchFallbackBtnLabel: 'Switch to default',
				barClass: 'compat-bar',
				inputClass: 'compat-input',
				warnClass: 'compat-warn',
				switchBtnClass: 'compat-switch',
				onInput,
				onCommit,
				onPick,
				onCreateStarter,
				onSwitchFallback,
			},
		});
		flushSync();

		expect(container.querySelector('.compat-bar')).not.toBeNull();
		const input = container.querySelector<HTMLInputElement>('#test-tpl-input.compat-input');
		expect(input).not.toBeNull();
		expect(input?.getAttribute('aria-invalid')).toBe('true');
		expect(input?.title).toBe('Templates/Missing.md');

		// 입력 및 확정
		if (input) {
			input.value = 'Templates/Valid.md';
			input.dispatchEvent(new Event('input', { bubbles: true }));
			input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
			input.dispatchEvent(new Event('blur', { bubbles: true }));
		}
		expect(onInput).toHaveBeenCalledWith('Templates/Valid.md');
		expect(onCommit).toHaveBeenCalledTimes(2);
		expect(onCommit).toHaveBeenLastCalledWith('Templates/Valid.md');

		// 선택 / 스타터 생성 버튼
		const actionBtns = Array.from(
			container.querySelectorAll<HTMLButtonElement>('.lumina-tpl-path-bar__btn'),
		);
		expect(actionBtns).toHaveLength(2);
		actionBtns[0].click();
		actionBtns[1].click();
		expect(onPick).toHaveBeenCalledTimes(1);
		expect(onCreateStarter).toHaveBeenCalledTimes(1);

		// 오류 경고 및 기본 템플릿 복귀 링크
		const warn = container.querySelector('.compat-warn[role="alert"]');
		expect(warn?.textContent).toContain('File not found');
		const switchBtn = container.querySelector<HTMLButtonElement>('.compat-switch');
		expect(switchBtn).not.toBeNull();
		switchBtn?.click();
		expect(onSwitchFallback).toHaveBeenCalledTimes(1);
	});

	it('disabled=true 상태에서는 입력칸과 모든 버튼이 비활성화된다', () => {
		mounted = mount(CustomTemplatePathBar, {
			target: container,
			props: {
				inputId: 'disabled-tpl-input',
				label: 'Custom template path',
				placeholder: 'Templates/Custom.md',
				value: '',
				error: 'Missing',
				disabled: true,
				pickBtnLabel: 'Choose...',
				createStarterBtnLabel: 'Starter',
				switchFallbackBtnLabel: 'Switch',
				onInput: vi.fn(),
				onPick: vi.fn(),
				onCreateStarter: vi.fn(),
				onSwitchFallback: vi.fn(),
			},
		});
		flushSync();

		expect(container.querySelector<HTMLInputElement>('#disabled-tpl-input')?.disabled).toBe(true);
		const buttons = Array.from(container.querySelectorAll<HTMLButtonElement>('button'));
		expect(buttons.length).toBe(3);
		expect(buttons.every((b) => b.disabled)).toBe(true);
	});
});
