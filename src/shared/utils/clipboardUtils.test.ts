import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { Notice } from 'obsidian';
import { copyToClipboard } from './clipboardUtils';
import { debugLogger } from '../debugLogger';
import { t } from '../locales/helpers';

describe('copyToClipboard', () => {
	const originalClipboard = navigator.clipboard;

	beforeEach(() => {
		vi.clearAllMocks();
	});

	afterEach(() => {
		Object.defineProperty(navigator, 'clipboard', {
			configurable: true,
			value: originalClipboard,
		});
		vi.restoreAllMocks();
	});

	it('navigator.clipboard.writeText 성공 시 성공 Notice를 표시한다', async () => {
		const writeText = vi.fn().mockResolvedValue(undefined);
		Object.defineProperty(navigator, 'clipboard', {
			configurable: true,
			value: { writeText },
		});
		const notices: string[] = [];
		const noticeMod = await import('obsidian');
		const noticeSpy = vi.spyOn(noticeMod, 'Notice').mockImplementation(function (this: Notice, msg: string | DocumentFragment) {
			notices.push(String(msg));
			return this;
		});

		try {
			await copyToClipboard('hello', 'Copied!');
			expect(writeText).toHaveBeenCalledWith('hello');
			expect(notices).toEqual(['Copied!']);
		} finally {
			noticeSpy.mockRestore();
		}
	});

	it('navigator.clipboard.writeText 거부 시 에러를 기록하고 실패 Notice를 표시한다', async () => {
		const writeText = vi.fn().mockRejectedValue(new Error('Denied'));
		Object.defineProperty(navigator, 'clipboard', {
			configurable: true,
			value: { writeText },
		});
		const logSpy = vi.spyOn(debugLogger, 'logError').mockImplementation(() => {});
		const notices: string[] = [];
		const noticeMod = await import('obsidian');
		const noticeSpy = vi.spyOn(noticeMod, 'Notice').mockImplementation(function (this: Notice, msg: string | DocumentFragment) {
			notices.push(String(msg));
			return this;
		});

		try {
			await copyToClipboard('fail-text', 'Copied!');
			expect(logSpy).toHaveBeenCalledTimes(1);
			expect(notices).toContain(t('uiMessages.copyFailed'));
			expect(notices).not.toContain('Copied!');
		} finally {
			noticeSpy.mockRestore();
		}
	});

	it('navigator.clipboard 미지원 환경에서 에러를 기록하고 실패 Notice를 표시한다', async () => {
		Object.defineProperty(navigator, 'clipboard', {
			configurable: true,
			value: undefined,
		});
		const logSpy = vi.spyOn(debugLogger, 'logError').mockImplementation(() => {});
		const notices: string[] = [];
		const noticeMod = await import('obsidian');
		const noticeSpy = vi.spyOn(noticeMod, 'Notice').mockImplementation(function (this: Notice, msg: string | DocumentFragment) {
			notices.push(String(msg));
			return this;
		});

		try {
			await copyToClipboard('unavailable-text', 'Copied!');
			expect(logSpy).toHaveBeenCalledTimes(1);
			expect(notices).toContain(t('uiMessages.copyFailed'));
			expect(notices).not.toContain('Copied!');
		} finally {
			noticeSpy.mockRestore();
		}
	});
});
