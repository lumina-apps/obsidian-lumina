import { describe, it, expect } from 'vitest';
import { isImeComposingEvent } from './imeUtils';

describe('isImeComposingEvent', () => {
	it('isComposing이 true이면 true를 반환한다', () => {
		const event = new KeyboardEvent('keydown', { key: 'Enter', isComposing: true });
		expect(isImeComposingEvent(event)).toBe(true);
	});

	it('key가 Process이면 true를 반환한다', () => {
		const event = new KeyboardEvent('keydown', { key: 'Process' });
		expect(isImeComposingEvent(event)).toBe(true);
	});

	it('trackedComposing이 true이면 true를 반환한다', () => {
		const event = new KeyboardEvent('keydown', { key: 'Enter', isComposing: false });
		expect(isImeComposingEvent(event, true)).toBe(true);
	});

	it('일반 Enter 키 입력이면 false를 반환한다', () => {
		const event = new KeyboardEvent('keydown', { key: 'Enter', isComposing: false });
		expect(isImeComposingEvent(event)).toBe(false);
	});
});
