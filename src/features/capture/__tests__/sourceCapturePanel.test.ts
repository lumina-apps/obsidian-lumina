import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';
import type LuminaPlugin from '../../../main';
import { DEFAULT_SETTINGS } from '../../../core/settings/defaultSettings';
import { getCaptureState, patchCaptureState, resetCaptureStore } from '../../../core/store/captureStore';
import { resetEntitlementState } from '../../../core/store/entitlementStore';
import { syncSettingsStore } from '../../../core/store/settingsStore';
import { t } from '../../../shared/locales/helpers';
import type { CaptureDraftResult } from '../../../shared/types/capture.types';
import { CaptureController } from '../captureController';
import SourceCapturePanel from '../ui/SourceCapturePanel.svelte';

function createMockPlugin(): LuminaPlugin {
	const settings = JSON.parse(JSON.stringify(DEFAULT_SETTINGS)) as LuminaPlugin['settings'];
	const plugin = {
		app: {
			vault: {
				getName: () => 'TestVault',
				getAllLoadedFiles: () => [],
				getMarkdownFiles: () => [],
				getAbstractFileByPath: () => null,
			},
			workspace: {
				getLeavesOfType: () => [],
			},
		},
		settings,
		settingsManager: {
			saveSettings: vi.fn().mockResolvedValue(undefined),
		},
	} as unknown as LuminaPlugin;
	syncSettingsStore(settings);
	return plugin;
}

function makeDraft(): CaptureDraftResult {
	return {
		title: 'Unsaved Draft',
		frontmatter: { title: 'Unsaved Draft' },
		bodyMarkdown: '# Unsaved Draft\n\nBody text.',
		fullMarkdown: '---\ntitle: Unsaved Draft\n---\n\n# Unsaved Draft\n\nBody text.\n',
		autoLinkedCount: 0,
		ragHintCount: 0,
		usedLlm: true,
		sources: [],
		initialBodyMarkdown: '# Unsaved Draft\n\nBody text.',
	};
}

describe('SourceCapturePanel 새 캡처 초기화 보호', () => {
	let container: HTMLDivElement | null = null;
	let instance: Record<string, unknown> | null = null;

	beforeEach(() => {
		resetCaptureStore();
		resetEntitlementState();
	});

	afterEach(() => {
		if (instance) {
			void unmount(instance);
			instance = null;
		}
		container?.remove();
		container = null;
		vi.restoreAllMocks();
	});

	it('미저장 초안이 있을 때 새 캡처 클릭 시 즉시 초기화하지 않고 인라인 확인을 거쳐 초기화한다', () => {
		const plugin = createMockPlugin();
		const controller = new CaptureController(plugin);
		const resetSpy = vi.spyOn(controller, 'resetSession');

		patchCaptureState({
			phase: 'review',
			draft: makeDraft(),
			sources: [
				{
					id: 's1',
					type: 'web',
					input: 'https://example.com/a',
					label: 'Article A',
					status: 'ready',
					metadata: { title: 'Article A' },
				},
			],
		});

		container = document.createElement('div');
		document.body.appendChild(container);
		instance = mount(SourceCapturePanel, {
			target: container,
			props: {
				plugin,
				controller,
				mode: 'studio',
				onOpenVaultPdfPicker: vi.fn(),
			},
		});

		const newBtn = container.querySelector('.lumina-capture-new-btn') as HTMLButtonElement | null;
		newBtn?.click();
		flushSync();

		expect(resetSpy).not.toHaveBeenCalled();
		const confirmBox = container.querySelector('.lumina-capture-reset-confirm');
		expect(confirmBox?.textContent).toContain(t('sourceCapture.confirmResetPrompt'));

		// 취소 클릭 시 확인 UI 닫히고 상태 유지
		const cancelBtn = container.querySelector(
			'.lumina-capture-reset-confirm__cancel',
		) as HTMLButtonElement | null;
		cancelBtn?.click();
		flushSync();
		expect(container.querySelector('.lumina-capture-reset-confirm')).toBeNull();
		expect(getCaptureState().draft).not.toBeNull();

		// 다시 새 캡처 -> 초기화 확인 클릭 시 실제 resetSession 실행
		(container.querySelector('.lumina-capture-new-btn') as HTMLButtonElement | null)?.click();
		flushSync();
		const okBtn = container.querySelector(
			'.lumina-capture-reset-confirm__ok',
		) as HTMLButtonElement | null;
		okBtn?.click();
		flushSync();

		expect(resetSpy).toHaveBeenCalledTimes(1);
		expect(getCaptureState().draft).toBeNull();
		expect(getCaptureState().sources).toHaveLength(0);
	});

	it('저장이 완료되고 이후 수정이 없는 초안은 확인 단계 없이 즉시 초기화한다', () => {
		const plugin = createMockPlugin();
		const controller = new CaptureController(plugin);
		const resetSpy = vi.spyOn(controller, 'resetSession');
		const draft = makeDraft();

		patchCaptureState({
			phase: 'review',
			draft,
			sources: [
				{
					id: 'yt-fallback-saved',
					type: 'youtube',
					input: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
					label: 'Saved Fallback Video',
					status: 'ready',
					metadata: { title: 'Saved Fallback Video', fallbackReason: 'no-captions' },
					manualText: 'Pasted transcript already saved into note.',
					manualTextOrigin: 'clipboard',
				},
			],
			lastSaved: {
				filePath: 'Unsaved Draft.md',
				outputMode: 'new-note',
				createdNewFile: true,
				savedTitle: draft.title,
				savedFullMarkdown: draft.fullMarkdown,
			},
		});

		container = document.createElement('div');
		document.body.appendChild(container);
		instance = mount(SourceCapturePanel, {
			target: container,
			props: {
				plugin,
				controller,
				mode: 'studio',
				onOpenVaultPdfPicker: vi.fn(),
			},
		});

		const newBtn = container.querySelector('.lumina-capture-new-btn') as HTMLButtonElement | null;
		newBtn?.click();
		flushSync();

		expect(container.querySelector('.lumina-capture-reset-confirm')).toBeNull();
		expect(resetSpy).toHaveBeenCalledTimes(1);
		expect(getCaptureState().draft).toBeNull();
	});
});
