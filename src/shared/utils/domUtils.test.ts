import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clickOutside } from './domUtils';

describe('clickOutside', () => {
	let container: HTMLDivElement;
	let popup: HTMLDivElement;
	let innerBtn: HTMLButtonElement;
	let outsideBtn: HTMLButtonElement;

	beforeEach(() => {
		vi.useFakeTimers();
		container = document.createElement('div');
		popup = document.createElement('div');
		innerBtn = document.createElement('button');
		outsideBtn = document.createElement('button');

		popup.appendChild(innerBtn);
		container.appendChild(popup);
		container.appendChild(outsideBtn);
		document.body.appendChild(container);
	});

	afterEach(() => {
		vi.useRealTimers();
		container.remove();
	});

	it('외부 클릭 시 콜백을 호출한다', () => {
		const onClose = vi.fn();
		const action = clickOutside(popup, onClose);
		vi.runAllTimers();

		outsideBtn.dispatchEvent(new Event('pointerdown', { bubbles: true }));
		outsideBtn.dispatchEvent(new MouseEvent('click', { bubbles: true }));

		expect(onClose).toHaveBeenCalledTimes(1);
		action.destroy();
	});

	it('내부 클릭 시 콜백을 호출하지 않는다', () => {
		const onClose = vi.fn();
		const action = clickOutside(popup, onClose);
		vi.runAllTimers();

		innerBtn.dispatchEvent(new Event('pointerdown', { bubbles: true }));
		innerBtn.dispatchEvent(new MouseEvent('click', { bubbles: true }));

		expect(onClose).not.toHaveBeenCalled();
		action.destroy();
	});

	it('내부에서 pointerdown 후 경계 바깥에서 click이 발생해도 콜백을 호출하지 않는다', () => {
		const onClose = vi.fn();
		const action = clickOutside(popup, onClose);
		vi.runAllTimers();

		// 팝업 내부에서 누른 뒤 바깥 컨테이너에서 떼어 click 타겟이 외부로 잡히는 상황 시뮬레이션
		innerBtn.dispatchEvent(new Event('pointerdown', { bubbles: true }));
		container.dispatchEvent(new MouseEvent('click', { bubbles: true }));

		expect(onClose).not.toHaveBeenCalled();

		// 이후 정상적인 외부 클릭에서는 닫혀야 한다
		outsideBtn.dispatchEvent(new Event('pointerdown', { bubbles: true }));
		outsideBtn.dispatchEvent(new MouseEvent('click', { bubbles: true }));
		expect(onClose).toHaveBeenCalledTimes(1);

		action.destroy();
	});

	it('내부 pointerdown 후 pointercancel이 발생하면 다음 합성 외부 클릭에서 콜백을 호출한다', () => {
		const onClose = vi.fn();
		const action = clickOutside(popup, onClose);
		vi.runAllTimers();

		innerBtn.dispatchEvent(new Event('pointerdown', { bubbles: true }));
		innerBtn.dispatchEvent(new Event('pointercancel', { bubbles: true }));
		outsideBtn.dispatchEvent(new MouseEvent('click', { bubbles: true }));

		expect(onClose).toHaveBeenCalledTimes(1);
		action.destroy();
	});

	it('destroy 이후에는 외부 클릭에 반응하지 않는다', () => {
		const onClose = vi.fn();
		const action = clickOutside(popup, onClose);
		vi.runAllTimers();

		action.destroy();
		outsideBtn.dispatchEvent(new Event('pointerdown', { bubbles: true }));
		outsideBtn.dispatchEvent(new MouseEvent('click', { bubbles: true }));

		expect(onClose).not.toHaveBeenCalled();
	});

	it('다른 팝업이 새로 열리면 기존 열려 있던 팝업을 자동으로 닫는다', () => {
		let firstAction: ReturnType<typeof clickOutside> | null = null;
		const onCloseFirst = vi.fn(() => {
			firstAction?.destroy();
		});
		const onCloseSecond = vi.fn();
		const secondPopup = document.createElement('div');
		container.appendChild(secondPopup);

		firstAction = clickOutside(popup, onCloseFirst);
		vi.runAllTimers();

		const secondAction = clickOutside(secondPopup, onCloseSecond);
		vi.runAllTimers();

		expect(onCloseFirst).toHaveBeenCalledTimes(1);
		expect(onCloseSecond).not.toHaveBeenCalled();

		// 두 번째 팝업 내부 클릭 시 두 번째 팝업은 유지되고 첫 번째 콜백도 재호출되지 않는다
		secondPopup.dispatchEvent(new Event('pointerdown', { bubbles: true }));
		secondPopup.dispatchEvent(new MouseEvent('click', { bubbles: true }));
		expect(onCloseFirst).toHaveBeenCalledTimes(1);
		expect(onCloseSecond).not.toHaveBeenCalled();

		// 외부 클릭 시 현재 열린 두 번째 팝업이 닫힌다
		outsideBtn.dispatchEvent(new Event('pointerdown', { bubbles: true }));
		outsideBtn.dispatchEvent(new MouseEvent('click', { bubbles: true }));
		expect(onCloseSecond).toHaveBeenCalledTimes(1);

		secondAction.destroy();
	});

	it('이미 destroy된 첫 번째 팝업은 새 팝업이 열려도 다시 닫기 콜백이 호출되지 않는다', () => {
		const onCloseFirst = vi.fn();
		const onCloseSecond = vi.fn();
		const secondPopup = document.createElement('div');
		container.appendChild(secondPopup);

		const firstAction = clickOutside(popup, onCloseFirst);
		firstAction.destroy();

		const secondAction = clickOutside(secondPopup, onCloseSecond);
		expect(onCloseFirst).not.toHaveBeenCalled();

		secondAction.destroy();
	});
});
