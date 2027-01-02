import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { flushSync, mount, tick, unmount } from 'svelte';
import type LuminaPlugin from '../../../main';
import { t } from '../../../shared/locales/helpers';
import ContextSelector from './ContextSelector.svelte';

function createMockPlugin(): LuminaPlugin {
	return {
		app: {
			vault: {
				getFiles: () => [],
				getMarkdownFiles: () => [],
				getAllLoadedFiles: () => [],
			},
			metadataCache: {
				getTags: () => ({}),
			},
			workspace: {
				getActiveFile: () => null,
				getActiveViewOfType: () => null,
			},
		},
		settings: {},
	} as unknown as LuminaPlugin;
}

describe('ContextSelector URL 입력 검증 피드백', () => {
	let container: HTMLDivElement;
	let instance: Record<string, unknown> | null = null;

	beforeEach(() => {
		container = document.createElement('div');
		document.body.appendChild(container);
	});

	afterEach(() => {
		if (instance) {
			void unmount(instance);
			instance = null;
		}
		container.remove();
		vi.restoreAllMocks();
	});

	it('빈 값일 때 전송 버튼을 비활성화하고 잘못된 URL 제출 시 에러 메시지를 표시한 뒤 수정 시 지운다', async () => {
		const onSelect = vi.fn();
		const onClose = vi.fn();
		instance = mount(ContextSelector, {
			target: container,
			props: {
				plugin: createMockPlugin(),
				searchQuery: 'https://invalid url',
				onSelect,
				onClose,
			},
		});
		await tick();
		flushSync();

		const input = container.querySelector('.lumina-context-selector__url-input') as HTMLInputElement;
		const submitBtn = container.querySelector('.lumina-context-selector__url-submit') as HTMLButtonElement;
		expect(input).not.toBeNull();
		expect(submitBtn.disabled).toBe(false);

		// 잘못된 URL 제출 -> 에러 표시, onSelect 미호출
		submitBtn.click();
		flushSync();

		const errorEl = container.querySelector('.lumina-context-selector__url-error');
		expect(errorEl?.textContent?.trim()).toBe(t('settings.chat.context.urlInputInvalid'));
		expect(input.getAttribute('aria-invalid')).toBe('true');
		expect(onSelect).not.toHaveBeenCalled();

		// 빈 문자열로 수정 -> 에러 제거 + 버튼 비활성화
		input.value = '   ';
		input.dispatchEvent(new Event('input', { bubbles: true }));
		flushSync();
		expect(container.querySelector('.lumina-context-selector__url-error')).toBeNull();
		expect(submitBtn.disabled).toBe(true);

		// 유효 URL(스킴 생략) 입력 후 제출 -> https:// 보완 후 onSelect 호출
		input.value = 'example.com';
		input.dispatchEvent(new Event('input', { bubbles: true }));
		flushSync();
		expect(submitBtn.disabled).toBe(false);
		submitBtn.click();
		flushSync();
		expect(onSelect).toHaveBeenCalledWith({
			type: 'url',
			path: 'https://example.com',
			name: 'https://example.com',
		});
	});
});
