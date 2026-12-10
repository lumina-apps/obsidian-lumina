import { describe, it, expect, vi, beforeEach } from 'vitest';
import type LuminaPlugin from '../../../main';
import { DEFAULT_SETTINGS } from '../../../core/settings/defaultSettings';
import { CaptureController } from '../captureController';

vi.mock('svelte', async () => {
	const actual = await vi.importActual<typeof import('svelte')>('svelte');
	return {
		...actual,
		mount: vi.fn(() => ({})),
		unmount: vi.fn(async () => {}),
	};
});

import { SourceCaptureModal } from '../ui/SourceCaptureModal';

describe('SourceCaptureModal', () => {
	beforeEach(() => {
		vi.clearAllMocks();
	});

	it('onOpen 시 contentEl이 아닌 modalEl에 lumina-source-capture-modal 클래스를 추가한다', () => {
		const settings = JSON.parse(JSON.stringify(DEFAULT_SETTINGS)) as LuminaPlugin['settings'];
		const plugin = {
			app: {
				vault: { getMarkdownFiles: () => [] },
				workspace: { getLeavesOfType: () => [] },
			},
			settings,
		} as unknown as LuminaPlugin;
		const controller = new CaptureController(plugin);
		const modal = new SourceCaptureModal(plugin, controller);

		modal.open();

		expect(modal.modalEl.classList.contains('lumina-source-capture-modal')).toBe(true);
		expect(modal.contentEl.classList.contains('lumina-source-capture-modal')).toBe(false);
	});
});
