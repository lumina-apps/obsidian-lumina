import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { Notice } from 'obsidian';
import { copyToClipboard } from './clipboardUtils';
import { debugLogger } from '../debugLogger';
import { t } from '../locales/helpers';

describe('copyToClipboard', () => {
	const originalClipboard = navigator.clipboard;
	const originalExecCommand = document.execCommand;

	beforeEach(() => {
		vi.clearAllMocks();
	});

	afterEach(() => {
		Object.defineProperty(navigator, 'clipboard', {
			configurable: true,
			value: originalClipboard,
		});
		Object.defineProperty(document, 'execCommand', {
			configurable: true,
			value: originalExecCommand,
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

	it('writeText 거부 시 execCommand 폴백으로 복사에 성공하고 임시 textarea를 제거한다', async () => {
		const writeText = vi.fn().mockRejectedValue(new Error('NotAllowedError'));
		Object.defineProperty(navigator, 'clipboard', {
			configurable: true,
			value: { writeText },
		});
		const execCommand = vi.fn().mockReturnValue(true);
		Object.defineProperty(document, 'execCommand', {
			configurable: true,
			value: execCommand,
		});
		const logSpy = vi.spyOn(debugLogger, 'logError').mockImplementation(() => {});

		await copyToClipboard('fallback-text', 'Copied fallback');

		expect(writeText).toHaveBeenCalledWith('fallback-text');
		expect(execCommand).toHaveBeenCalledWith('copy');
		expect(document.querySelector('textarea')).toBeNull();
		expect(logSpy).not.toHaveBeenCalled();
	});

	it('writeText와 execCommand 폴백이 모두 실패하면 에러를 기록하고 실패 Notice를 표시한다', async () => {
		const writeText = vi.fn().mockRejectedValue(new Error('Denied'));
		Object.defineProperty(navigator, 'clipboard', {
			configurable: true,
			value: { writeText },
		});
		const execCommand = vi.fn().mockReturnValue(false);
		Object.defineProperty(document, 'execCommand', {
			configurable: true,
			value: execCommand,
		});
		const logSpy = vi.spyOn(debugLogger, 'logError').mockImplementation(() => {});
		const notices: string[] = [];
		const origNoticeCtor = Notice;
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
			void origNoticeCtor;
		}
	});
});
