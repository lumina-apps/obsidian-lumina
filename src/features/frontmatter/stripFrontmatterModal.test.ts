import { describe, it, expect, vi, beforeEach } from 'vitest';
import { App } from 'obsidian';
import { StripFrontmatterModal } from './stripFrontmatterModal';

describe('StripFrontmatterModal', () => {
	let app: App;

	beforeEach(() => {
		vi.clearAllMocks();
		app = new App();
	});

	it('모달 오픈 시 제목, 본문, 설명 및 진행/취소 버튼을 렌더링한다', () => {
		const onConfirm = vi.fn();
		const modal = new StripFrontmatterModal(app, 7, onConfirm);

		modal.open();

		const heading = modal.contentEl.querySelector('h3');
		const paragraphs = modal.contentEl.querySelectorAll('p');
		const buttons = modal.contentEl.querySelectorAll('button');
		expect(heading).not.toBeNull();
		expect(paragraphs).toHaveLength(2);
		expect(paragraphs[0].textContent).toContain('7');
		expect(buttons).toHaveLength(2);
	});

	it('진행 버튼 클릭 시 모달을 닫고 onConfirm 콜백을 실행한다', () => {
		const onConfirm = vi.fn();
		const modal = new StripFrontmatterModal(app, 3, onConfirm);
		const closeSpy = vi.spyOn(modal, 'close');

		modal.open();
		const proceedBtn = modal.contentEl.querySelectorAll('button')[0];
		proceedBtn.click();

		expect(closeSpy).toHaveBeenCalledTimes(1);
		expect(onConfirm).toHaveBeenCalledTimes(1);
		expect(modal.contentEl.children).toHaveLength(0);
	});

	it('취소 버튼 클릭 시 onConfirm을 호출하지 않고 모달을 닫는다', () => {
		const onConfirm = vi.fn();
		const modal = new StripFrontmatterModal(app, 3, onConfirm);
		const closeSpy = vi.spyOn(modal, 'close');

		modal.open();
		const cancelBtn = modal.contentEl.querySelectorAll('button')[1];
		cancelBtn.click();

		expect(closeSpy).toHaveBeenCalledTimes(1);
		expect(onConfirm).not.toHaveBeenCalled();
	});
});
