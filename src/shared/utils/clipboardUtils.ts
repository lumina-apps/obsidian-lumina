import { Notice } from 'obsidian';
import { debugLogger } from '../debugLogger';
import { t } from '../locales/helpers';
import { normalizeError } from './errorUtils';

/**
 * Clipboard API 거부 환경(iOS WKWebView 비동기 컨텍스트 등)을 위한 execCommand 폴백 복사.
 */
function fallbackCopyWithTextarea(text: string): boolean {
	if (typeof document === 'undefined' || !document.body) {
		return false;
	}
	const textarea = document.createElement('textarea');
	textarea.value = text;
	textarea.setAttribute('readonly', '');
	textarea.style.position = 'fixed';
	textarea.style.opacity = '0';
	textarea.style.pointerEvents = 'none';
	document.body.appendChild(textarea);
	try {
		textarea.select();
		textarea.setSelectionRange(0, text.length);
		return typeof document.execCommand === 'function' && document.execCommand('copy');
	} catch {
		return false;
	} finally {
		textarea.remove();
	}
}

/** 클립보드 복사 유틸 */
export async function copyToClipboard(
	text: string,
	successMessage = 'Copied to clipboard',
): Promise<void> {
	try {
		if (typeof navigator === 'undefined' || !navigator.clipboard?.writeText) {
			throw new Error('Clipboard API unavailable');
		}
		await navigator.clipboard.writeText(text);
		new Notice(successMessage);
	} catch (err) {
		if (fallbackCopyWithTextarea(text)) {
			new Notice(successMessage);
			return;
		}
		debugLogger.logError('clipboard', normalizeError(err, `Failed to copy to clipboard: ${err}`));
		new Notice(t('uiMessages.copyFailed'));
	}
}