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

describe('SourceCapturePanel 헤더 모델 칩 및 설정 버튼', () => {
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

	function createPluginWithSettings(providers: LuminaPlugin['settings']['connections']['providers']) {
		const navigateTo = vi.fn();
		const open = vi.fn();
		const openTabById = vi.fn();
		const settings = JSON.parse(JSON.stringify(DEFAULT_SETTINGS)) as LuminaPlugin['settings'];
		settings.connections.providers = providers;
		const plugin = {
			manifest: { id: 'lumina' },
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
				setting: {
					open,
					openTabById,
				},
			},
			settings,
			settingTab: {
				navigateTo,
			},
			settingsManager: {
				saveSettings: vi.fn().mockResolvedValue(undefined),
			},
		} as unknown as LuminaPlugin;
		syncSettingsStore(settings);
		return { plugin, navigateTo, open, openTabById };
	}

	it('헤더 우측에 해석된 모델 칩과 설정 버튼을 표시하고 설정 변경 시 반응형으로 갱신한다', () => {
		const { plugin, navigateTo, open, openTabById } = createPluginWithSettings([
			{
				id: 'prov-openai',
				type: 'openai',
				credential: 'sk-test',
				availableModels: ['gpt-4o-mini'],
				isVerified: true,
			},
			{
				id: 'prov-anthropic',
				type: 'anthropic',
				credential: 'sk-ant-test',
				availableModels: ['claude-sonnet-4-5'],
				isVerified: true,
			},
		]);
		const controller = new CaptureController(plugin);

		container = document.createElement('div');
		document.body.appendChild(container);
		instance = mount(SourceCapturePanel, {
			target: container,
			props: {
				plugin,
				controller,
				onOpenVaultPdfPicker: vi.fn(),
			},
		});
		flushSync();

		const chip = container.querySelector('.lumina-capture-model-chip');
		expect(chip).not.toBeNull();
		expect(chip?.textContent?.trim()).toBe('gpt-4o-mini');
		expect(chip?.getAttribute('title')).toContain('OpenAI');
		expect(container.querySelector('.lumina-capture-model-warning')).toBeNull();

		// 설정 버튼 클릭 시 Workflows > Source-to-Note 아코디언으로 이동
		const settingsBtn = container.querySelector(
			'.lumina-capture-settings-btn',
		) as HTMLButtonElement | null;
		expect(settingsBtn).not.toBeNull();
		settingsBtn?.click();
		expect(navigateTo).toHaveBeenCalledWith('workflows', '.lumina-capture-accordion');
		expect(open).toHaveBeenCalledTimes(1);
		expect(openTabById).toHaveBeenCalledWith('lumina');

		// 전용 모델 변경 및 스토어 동기화 시 헤더 칩이 즉시 갱신
		plugin.settings.sourceCapture = {
			...(plugin.settings.sourceCapture ?? {}),
			llmProviderId: 'prov-anthropic',
			llmModelId: 'claude-sonnet-4-5',
		};
		syncSettingsStore(plugin.settings);
		flushSync();
		expect(container.querySelector('.lumina-capture-model-chip')?.textContent?.trim()).toBe(
			'claude-sonnet-4-5',
		);
	});

	it('LLM을 사용하지 않는 템플릿(clipping)에서는 LLM 미사용 칩을 표시하고 경고 배너를 숨긴다', () => {
		const { plugin } = createPluginWithSettings([]);
		const controller = new CaptureController(plugin);
		vi.spyOn(controller, 'generateDraft').mockResolvedValue();
		patchCaptureState({ templateId: 'clipping' });

		container = document.createElement('div');
		document.body.appendChild(container);
		instance = mount(SourceCapturePanel, {
			target: container,
			props: {
				plugin,
				controller,
				onOpenVaultPdfPicker: vi.fn(),
			},
		});
		flushSync();

		const chip = container.querySelector('.lumina-capture-model-chip.is-no-llm');
		expect(chip?.textContent?.trim()).toBe(t('sourceCapture.modelNoLlm'));
		expect(container.querySelector('.lumina-capture-model-warning')).toBeNull();
	});

	it('사용 가능한 모델이 없고 LLM 템플릿이 활성화된 경우 상단 경고 배너를 표시하고 연결 설정으로 이동한다', () => {
		const { plugin, navigateTo, open, openTabById } = createPluginWithSettings([]);
		const controller = new CaptureController(plugin);

		container = document.createElement('div');
		document.body.appendChild(container);
		instance = mount(SourceCapturePanel, {
			target: container,
			props: {
				plugin,
				controller,
				onOpenVaultPdfPicker: vi.fn(),
			},
		});
		flushSync();

		expect(container.querySelector('.lumina-capture-model-chip')).toBeNull();
		const warning = container.querySelector('.lumina-capture-model-warning');
		expect(warning?.textContent).toContain(t('sourceCapture.errors.noLlmProvider'));

		const warningBtn = warning?.querySelector(
			'.lumina-capture-model-warning__btn',
		) as HTMLButtonElement | null;
		expect(warningBtn).not.toBeNull();
		warningBtn?.click();
		expect(navigateTo).toHaveBeenCalledWith('connections');
		expect(open).toHaveBeenCalledTimes(1);
		expect(openTabById).toHaveBeenCalledWith('lumina');
	});

	it('#2 배치 탭 1을 저장 후 재편집하고 탭 2로 이동해도 새 캡처 클릭 시 확인 UI가 표시된다', () => {
		const { plugin } = createPluginWithSettings([]);
		const controller = new CaptureController(plugin);
		const resetSpy = vi.spyOn(controller, 'resetSession');

		const d0: CaptureDraftResult = {
			title: 'Tab 1',
			frontmatter: { title: 'Tab 1' },
			bodyMarkdown: 'Edited body',
			fullMarkdown: '---\ntitle: Tab 1\n---\n\nEdited body\n',
			autoLinkedCount: 0,
			ragHintCount: 0,
			usedLlm: false,
			sources: [],
			savedRecord: {
				filePath: 'Tab 1.md',
				outputMode: 'new-note',
				createdNewFile: true,
				savedTitle: 'Tab 1',
				savedFullMarkdown: '---\ntitle: Tab 1\n---\n\nOriginal body\n',
			},
		};
		const d1: CaptureDraftResult = {
			title: 'Tab 2',
			frontmatter: { title: 'Tab 2' },
			bodyMarkdown: 'Body 2',
			fullMarkdown: '---\ntitle: Tab 2\n---\n\nBody 2\n',
			autoLinkedCount: 0,
			ragHintCount: 0,
			usedLlm: false,
			sources: [],
			savedRecord: {
				filePath: 'Tab 2.md',
				outputMode: 'save-only',
				createdNewFile: true,
				savedTitle: 'Tab 2',
				savedFullMarkdown: '---\ntitle: Tab 2\n---\n\nBody 2\n',
			},
		};

		patchCaptureState({
			phase: 'review',
			batchMode: 'batch',
			batchDrafts: [d0, d1],
			activeBatchIndex: 1,
			draft: d1,
			lastSaved: d1.savedRecord ?? null,
			sources: [
				{
					id: 's1',
					type: 'web',
					input: 'https://example.com/1',
					label: 'One',
					status: 'ready',
					metadata: {},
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
				onOpenVaultPdfPicker: vi.fn(),
			},
		});

		const newBtn = container.querySelector('.lumina-capture-new-btn') as HTMLButtonElement | null;
		newBtn?.click();
		flushSync();

		expect(resetSpy).not.toHaveBeenCalled();
		expect(container.querySelector('.lumina-capture-reset-confirm')).not.toBeNull();
	});

	it('#7 모바일 컴팩트 레이아웃에서 생성 실패(phase === error) 시에도 실행 바가 유지된다', () => {
		(Platform as { isMobile: boolean; isPhone: boolean }).isMobile = true;
		(Platform as { isMobile: boolean; isPhone: boolean }).isPhone = true;
		const { plugin } = createPluginWithSettings([]);
		const controller = new CaptureController(plugin);
		vi.spyOn(controller, 'generateDraft').mockResolvedValue();
		patchCaptureState({
			phase: 'idle',
			sources: [
				{
					id: 's1',
					type: 'web',
					input: 'https://example.com/1',
					label: 'One',
					status: 'ready',
					metadata: {},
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
				onOpenVaultPdfPicker: vi.fn(),
			},
		});

		// 생성 버튼 클릭 -> mobileStudioTab = preview 전환
		const genBtn = container.querySelector('.lumina-capture-generate-btn') as HTMLButtonElement | null;
		genBtn?.click();
		flushSync();

		// LLM 오류 등으로 phase === 'error' 전환
		patchCaptureState({ phase: 'error', errorMessage: 'LLM failed' });
		flushSync();

		expect(container.querySelector('.lumina-capture-error-banner')?.textContent).toContain(
			'LLM failed',
		);
		expect(container.querySelector('.lumina-capture-run-bar')).not.toBeNull();
	});
});
