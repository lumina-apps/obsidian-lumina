import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { Platform } from 'obsidian';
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
		(Platform as { isMobile: boolean; isPhone: boolean }).isMobile = false;
		(Platform as { isMobile: boolean; isPhone: boolean }).isPhone = false;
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

	it('모바일(스마트폰) Studio에서 추출 실패(extracting -> idle) 시 sources 탭으로 자동 복귀해 실패 카드를 포커스한다', async () => {
		(Platform as { isMobile: boolean; isPhone: boolean }).isMobile = true;
		(Platform as { isMobile: boolean; isPhone: boolean }).isPhone = true;
		const plugin = createMockPlugin();
		const controller = new CaptureController(plugin);
		vi.spyOn(controller, 'generateDraft').mockImplementation(async () => {
			patchCaptureState({ phase: 'extracting' });
			await Promise.resolve();
			patchCaptureState({
				phase: 'idle',
				sources: [
					{
						id: 'doc-fail',
						type: 'document',
						input: 'Broken.docx',
						label: 'Broken.docx',
						status: 'error',
						metadata: { title: 'Broken.docx', fallbackReason: 'fetch-error' },
						errorMessage: 'Empty extracted text',
					},
				],
			});
		});

		patchCaptureState({
			phase: 'idle',
			sources: [
				{
					id: 'doc-fail',
					type: 'document',
					input: 'Broken.docx',
					label: 'Broken.docx',
					status: 'ready',
					metadata: { title: 'Broken.docx' },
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
		flushSync();

		const generateBtn = container.querySelector('.lumina-capture-generate-btn') as HTMLButtonElement | null;
		expect(generateBtn).not.toBeNull();
		generateBtn?.click();
		await new Promise((resolve) => setTimeout(resolve, 0));
		flushSync();

		const tabButtons = Array.from(
			container.querySelectorAll('.lumina-capture-mobile-tabs .lumina-capture-tab-btn'),
		) as HTMLButtonElement[];
		expect(tabButtons[0]?.classList.contains('is-active')).toBe(true);
		expect(tabButtons[2]?.classList.contains('is-active')).toBe(false);

		const leftColChildren = container.querySelectorAll('.lumina-capture-left-col > div');
		expect(leftColChildren[0]?.classList.contains('is-mobile-hidden')).toBe(false);
		expect(container.querySelector('[data-source-id="doc-fail"] .lumina-capture-manual-fallback')).not.toBeNull();
	});

	it('모바일(스마트폰) Studio에서 정상 추출·생성(extracting -> generating -> review) 시에는 preview 탭을 유지한다', async () => {
		(Platform as { isMobile: boolean; isPhone: boolean }).isMobile = true;
		(Platform as { isMobile: boolean; isPhone: boolean }).isPhone = true;
		const plugin = createMockPlugin();
		const controller = new CaptureController(plugin);
		vi.spyOn(controller, 'generateDraft').mockImplementation(async () => {
			patchCaptureState({ phase: 'extracting' });
			await Promise.resolve();
			patchCaptureState({ phase: 'generating' });
			await Promise.resolve();
			patchCaptureState({
				phase: 'review',
				draft: makeDraft(),
			});
		});

		patchCaptureState({
			phase: 'idle',
			sources: [
				{
					id: 'doc-ok',
					type: 'document',
					input: 'Valid.docx',
					label: 'Valid.docx',
					status: 'ready',
					metadata: { title: 'Valid.docx' },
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
		flushSync();

		const generateBtn = container.querySelector('.lumina-capture-generate-btn') as HTMLButtonElement | null;
		generateBtn?.click();
		await new Promise((resolve) => setTimeout(resolve, 0));
		flushSync();

		const tabButtons = Array.from(
			container.querySelectorAll('.lumina-capture-mobile-tabs .lumina-capture-tab-btn'),
		) as HTMLButtonElement[];
		expect(tabButtons[2]?.classList.contains('is-active')).toBe(true);
		expect(tabButtons[0]?.classList.contains('is-active')).toBe(false);
	});

	it('태블릿(isMobile=true, isPhone=false) 넓은 Studio에서는 모바일 3탭 대신 데스크톱 2열 그리드를 유지하면서 .is-mobile 터치 속성은 보존한다', () => {
		(Platform as { isMobile: boolean; isPhone: boolean }).isMobile = true;
		(Platform as { isMobile: boolean; isPhone: boolean }).isPhone = false;
		const plugin = createMockPlugin();
		const controller = new CaptureController(plugin);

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
		flushSync();

		const panel = container.querySelector('.lumina-capture-panel');
		expect(panel?.classList.contains('is-mobile')).toBe(true);
		expect(panel?.classList.contains('is-compact-mobile')).toBe(false);
		expect(container.querySelector('.lumina-capture-mobile-tabs')).toBeNull();
		expect(container.querySelector('.lumina-capture-layout')?.classList.contains('is-studio-grid')).toBe(
			true,
		);
		expect(container.querySelector('.lumina-capture-tpl-preview.is-studio-full')).not.toBeNull();
		expect(container.querySelector('.lumina-capture-preview-toggle-btn')).toBeNull();
	});

	it('태블릿 Studio 분할창이 720px 이하로 좁아지면 컴팩트 3탭 모드로 전환하고 넓어지면 2열 그리드로 복원한다', () => {
		(Platform as { isMobile: boolean; isPhone: boolean }).isMobile = true;
		(Platform as { isMobile: boolean; isPhone: boolean }).isPhone = false;

		const origResizeObserver = globalThis.ResizeObserver;
		let observerCallback: ResizeObserverCallback | null = null;
		const triggerResize = (width: number) => {
			observerCallback?.(
				[{ contentRect: { width } } as unknown as ResizeObserverEntry],
				{} as ResizeObserver,
			);
		};
		const disconnectSpy = vi.fn();
		const observeSpy = vi.fn();
		globalThis.ResizeObserver = class MockResizeObserver {
			constructor(cb: ResizeObserverCallback) {
				observerCallback = cb;
			}
			observe = observeSpy;
			unobserve = vi.fn();
			disconnect = disconnectSpy;
		} as unknown as typeof ResizeObserver;

		try {
			const plugin = createMockPlugin();
			const controller = new CaptureController(plugin);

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
			flushSync();

			expect(observeSpy).toHaveBeenCalledTimes(1);
			expect(container.querySelector('.lumina-capture-mobile-tabs')).toBeNull();

			// 좁은 분할창(600px) -> 3탭 컴팩트 모드
			triggerResize(600);
			flushSync();
			expect(container.querySelector('.lumina-capture-panel')?.classList.contains('is-compact-mobile')).toBe(
				true,
			);
			expect(container.querySelector('.lumina-capture-mobile-tabs')).not.toBeNull();
			expect(container.querySelector('.lumina-capture-layout')?.classList.contains('is-studio-grid')).toBe(
				false,
			);

			// 넓은 화면(900px) -> 2열 그리드 복원
			triggerResize(900);
			flushSync();
			expect(container.querySelector('.lumina-capture-panel')?.classList.contains('is-compact-mobile')).toBe(
				false,
			);
			expect(container.querySelector('.lumina-capture-mobile-tabs')).toBeNull();
			expect(container.querySelector('.lumina-capture-layout')?.classList.contains('is-studio-grid')).toBe(
				true,
			);
		} finally {
			globalThis.ResizeObserver = origResizeObserver;
		}
	});
});
