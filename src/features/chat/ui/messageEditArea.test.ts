import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { flushSync, mount, tick, unmount } from 'svelte';
import type { App } from 'obsidian';
import * as modalUtils from '../../../shared/utils/modal';
import MessageEditArea from './MessageEditArea.svelte';

describe('MessageEditArea', () => {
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

	function mountEditArea(props: {
		app?: App;
		content: string;
		hasAttachments?: boolean;
		onSave: (content: string) => void;
		onCancel: () => void;
	}) {
		instance = mount(MessageEditArea, {
			target: container,
			props,
		});
		flushSync();
		const textarea = container.querySelector('.lumina-message__edit-textarea') as HTMLTextAreaElement;
		const saveBtn = container.querySelector('.lumina-message__edit-btn--primary') as HTMLButtonElement;
		return { textarea, saveBtn };
	}

	it('내용 변경이 없거나 공백뿐이면 저장 버튼이 비활성화된다', () => {
		const onSave = vi.fn();
		const onCancel = vi.fn();
		const { textarea, saveBtn } = mountEditArea({ content: 'hello', onSave, onCancel });

		// 초기 상태(미변경) -> 비활성
		expect(saveBtn.disabled).toBe(true);

		// 공백만 입력 -> 비활성
		textarea.value = '   \n\t  ';
		textarea.dispatchEvent(new Event('input'));
		flushSync();
		expect(saveBtn.disabled).toBe(true);

		// 유효한 변경 -> 활성
		textarea.value = 'hello world';
		textarea.dispatchEvent(new Event('input'));
		flushSync();
		expect(saveBtn.disabled).toBe(false);
	});

	it('첨부파일이 있는 메시지는 본문을 비워도 저장할 수 있다', () => {
		const onSave = vi.fn();
		const onCancel = vi.fn();
		const { textarea, saveBtn } = mountEditArea({
			content: 'with attachment',
			hasAttachments: true,
			onSave,
			onCancel,
		});

		textarea.value = '   ';
		textarea.dispatchEvent(new Event('input'));
		flushSync();
		expect(saveBtn.disabled).toBe(false);
	});

	it('Esc 키는 onCancel을 호출하고 Cmd/Ctrl+Enter는 확인 모달 후 onSave를 호출한다', async () => {
		const confirmSpy = vi.spyOn(modalUtils, 'confirmWithModal').mockResolvedValue(true);
		const onSave = vi.fn();
		const onCancel = vi.fn();
		const fakeApp = {} as App;
		const { textarea } = mountEditArea({ app: fakeApp, content: 'old', onSave, onCancel });

		// Esc 취소
		textarea.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
		expect(onCancel).toHaveBeenCalledTimes(1);

		// 변경 없이 Ctrl+Enter -> 모달 없이 onCancel 호출
		textarea.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', ctrlKey: true, bubbles: true }));
		await tick();
		expect(confirmSpy).not.toHaveBeenCalled();
		expect(onCancel).toHaveBeenCalledTimes(2);
		expect(onSave).not.toHaveBeenCalled();

		// 내용 수정 후 Cmd+Enter -> 모달 확인 후 onSave 호출
		textarea.value = 'updated';
		textarea.dispatchEvent(new Event('input'));
		flushSync();

		textarea.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', metaKey: true, bubbles: true }));
		await tick();
		await Promise.resolve();
		expect(confirmSpy).toHaveBeenCalledTimes(1);
		expect(onSave).toHaveBeenCalledWith('updated');
	});

	it('IME 조합 중에는 Esc 및 Cmd/Ctrl+Enter 단축키를 무시한다', () => {
		const onSave = vi.fn();
		const onCancel = vi.fn();
		const { textarea } = mountEditArea({ content: 'old', onSave, onCancel });

		textarea.value = 'new';
		textarea.dispatchEvent(new Event('input'));
		flushSync();

		textarea.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', isComposing: true, bubbles: true }));
		textarea.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', ctrlKey: true, isComposing: true, bubbles: true }));
		expect(onCancel).not.toHaveBeenCalled();
		expect(onSave).not.toHaveBeenCalled();
	});
});
