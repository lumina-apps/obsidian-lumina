import { Notice } from 'obsidian';
import { debugLogger } from '../debugLogger';
import { t } from '../locales/helpers';
import { normalizeError } from './errorUtils';

/** 클립보드 복사 유틸 (표준 Clipboard API 전용) */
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
		debugLogger.logError('clipboard', normalizeError(err, `Failed to copy to clipboard: ${err}`));
		new Notice(t('uiMessages.copyFailed'));
	}
}