import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { MarkdownRenderer, TFile } from 'obsidian';
import { flushSync, mount, tick, unmount } from 'svelte';
import type LuminaPlugin from '../../../main';
import { DEFAULT_SETTINGS } from '../../../core/settings/defaultSettings';
import { patchCaptureState, resetCaptureStore } from '../../../core/store/captureStore';
import { resetEntitlementState, setEntitlementState } from '../../../core/store/entitlementStore';
import { syncSettingsStore } from '../../../core/store/settingsStore';
import { t } from '../../../shared/locales/helpers';
import * as markdownRendererHelper from '../../../shared/utils/markdownRendererHelper';
import * as proUpgradeModal from '../../../shared/utils/proUpgradeModal';
import * as workspaceNavUtils from '../../../shared/utils/workspaceNavUtils';
import type { CaptureDraftResult } from '../../../shared/types/capture.types';
import { CaptureController } from '../captureController';
import CaptureDraftReviewPane from '../ui/CaptureDraftReviewPane.svelte';

function createMockPlugin(): LuminaPlugin {
	const settings = JSON.parse(JSON.stringify(DEFAULT_SETTINGS)) as LuminaPlugin['settings'];
	const plugin = {
		app: {
			vault: {
				getName: () => 'TestVault',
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

function makeDraft(overrides?: Partial<CaptureDraftResult>): CaptureDraftResult {
	return {
		title: 'Sample Note',
		frontmatter: { title: 'Sample Note' },
		bodyMarkdown: '# Sample Note\n\nSummary body.',
		fullMarkdown: '---\ntitle: Sample Note\n---\n\n# Sample Note\n\nSummary body.\n',
		autoLinkedCount: 0,
		ragHintCount: 0,
		usedLlm: true,
		sources: [],
		initialBodyMarkdown: '# Sample Note\n\nSummary body.',
		...overrides,
	};
}

describe('CaptureDraftReviewPane AI 재작성 UX', () => {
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

	it('LLM 초안의 preview 탭에서는 재작성 영역이 기본 접혀 있고, 프리셋 클릭 시 즉시 호출하지 않고 입력창을 채운 뒤 AI 재작성 버튼으로 실행한다', () => {
		const plugin = createMockPlugin();
		const controller = new CaptureController(plugin);
		const regenSpy = vi.spyOn(controller, 'regenerateWithInstruction').mockResolvedValue();

		patchCaptureState({
			phase: 'review',
			draft: makeDraft({ usedLlm: true }),
		});

		container = document.createElement('div');
		document.body.appendChild(container);
		instance = mount(CaptureDraftReviewPane, {
			target: container,
			props: {
				plugin,
				controller,
				isMobile: false,
				isGenerating: false,
				isSaving: false,
				resetToken: 0,
			},
		});

		// 기본 접힘 상태: 토글 버튼만 보이고 패널은 숨겨져 있음
		const toggleBtn = container.querySelector('.lumina-capture-refine-toggle') as HTMLButtonElement | null;
		expect(toggleBtn).not.toBeNull();
		expect(toggleBtn?.textContent).toContain(t('sourceCapture.refine.toggleBtn'));
		expect(container.querySelector('.lumina-capture-refine-panel')).toBeNull();

		// 토글 클릭 -> 패널 펼침
		toggleBtn?.click();
		flushSync();
		expect(container.querySelector('.lumina-capture-refine-panel')).not.toBeNull();

		// 프리셋(더 짧게) 클릭 -> 입력창만 채우고 즉시 LLM 호출하지 않음
		const presets = Array.from(
			container.querySelectorAll('.lumina-capture-refine-preset'),
		) as HTMLButtonElement[];
		expect(presets).toHaveLength(2);
		presets[0]?.click();
		flushSync();

		const input = container.querySelector('.lumina-capture-refine-input') as HTMLInputElement | null;
		expect(input?.value).toBe(t('sourceCapture.refine.shorterPrompt'));
		expect(regenSpy).not.toHaveBeenCalled();

		// AI 재작성 버튼 클릭 시에만 regenerateWithInstruction 호출 + 패널 접힘
		const applyBtn = container.querySelector('.lumina-capture-refine-apply') as HTMLButtonElement | null;
		expect(applyBtn?.disabled).toBe(false);
		applyBtn?.click();
		flushSync();

		expect(regenSpy).toHaveBeenCalledTimes(1);
		expect(regenSpy).toHaveBeenCalledWith(t('sourceCapture.refine.shorterPrompt'));
		expect(container.querySelector('.lumina-capture-refine-panel')).toBeNull();
	});

	it('프론트매터·위키링크 탭 및 비-LLM(원문 클리핑) 초안에서는 AI 재작성 영역을 숨긴다', () => {
		const plugin = createMockPlugin();
		const controller = new CaptureController(plugin);

		patchCaptureState({
			phase: 'review',
			draft: makeDraft({ usedLlm: true }),
		});

		container = document.createElement('div');
		document.body.appendChild(container);
		instance = mount(CaptureDraftReviewPane, {
			target: container,
			props: {
				plugin,
				controller,
				isMobile: false,
				isGenerating: false,
				isSaving: false,
				resetToken: 0,
			},
		});

		expect(container.querySelector('.lumina-capture-refine-section')).not.toBeNull();

		const tabs = Array.from(
			container.querySelectorAll('.lumina-capture-review__tabs button'),
		) as HTMLButtonElement[];
		// 프론트매터 탭 전환 -> 숨김
		tabs[1]?.click();
		flushSync();
		expect(container.querySelector('.lumina-capture-refine-section')).toBeNull();

		// 위키링크 탭 전환 -> 숨김
		tabs[2]?.click();
		flushSync();
		expect(container.querySelector('.lumina-capture-refine-section')).toBeNull();

		// 미리보기 탭 복귀 + usedLlm=false(원문 클리핑) -> 숨김
		tabs[0]?.click();
		flushSync();
		expect(container.querySelector('.lumina-capture-refine-section')).not.toBeNull();

		patchCaptureState({
			draft: makeDraft({ usedLlm: false }),
		});
		flushSync();
		expect(container.querySelector('.lumina-capture-refine-section')).toBeNull();
	});

	it('마크다운/미리보기 토글은 제목 줄이 아닌 탭 바 우측에 본문 탭에서만 표시되며, 데스크톱 Studio 모드에서는 전체 높이 클래스를 적용한다', () => {
		const plugin = createMockPlugin();
		const controller = new CaptureController(plugin);

		patchCaptureState({
			phase: 'review',
			draft: makeDraft({ usedLlm: true }),
		});

		container = document.createElement('div');
		document.body.appendChild(container);
		instance = mount(CaptureDraftReviewPane, {
			target: container,
			props: {
				plugin,
				controller,
				isMobile: false,
				isGenerating: false,
				isSaving: false,
				resetToken: 0,
			},
		});

		const reviewEl = container.querySelector('.lumina-capture-review');
		expect(reviewEl?.classList.contains('is-studio-full')).toBe(true);

		// 제목 줄에는 토글이 없고, 탭 바 내부에 마크다운/미리보기 토글이 위치
		const titleRow = container.querySelector('.lumina-capture-review__title-row');
		expect(titleRow?.querySelector('.lumina-capture-view-toggle')).toBeNull();
		const tabsBar = container.querySelector('.lumina-capture-review__tabs');
		const toggleBtns = Array.from(
			tabsBar?.querySelectorAll('.lumina-capture-view-toggle__btn') ?? [],
		) as HTMLButtonElement[];
		expect(toggleBtns).toHaveLength(2);
		expect(toggleBtns[0]?.textContent).toContain(t('sourceCapture.review.editModeBtn'));
		expect(toggleBtns[1]?.textContent).toContain(t('common.preview'));

		// 프론트매터 탭 전환 시 마크다운/미리보기 토글 숨김
		const tabBtns = Array.from(
			tabsBar?.querySelectorAll('.lumina-capture-tab-btn') ?? [],
		) as HTMLButtonElement[];
		tabBtns[1]?.click();
		flushSync();
		expect(tabsBar?.querySelector('.lumina-capture-view-toggle')).toBeNull();
	});

	it('초안 생성 전 Studio 빈 영역에서 템플릿 구조 미리보기를 렌더링하고 Free 사용자의 Pro 템플릿 미리보기 배너를 표시한다', () => {
		const upgradeSpy = vi.spyOn(proUpgradeModal, 'openProUpgradeModal').mockImplementation(() => {});
		const onClearPreviewTemplate = vi.fn();
		const plugin = createMockPlugin();
		const controller = new CaptureController(plugin);

		patchCaptureState({
			phase: 'idle',
			templateId: 'summary',
			draft: null,
			sources: [
				{
					id: 's1',
					type: 'web',
					input: 'https://example.com/paper',
					label: 'Attention Paper',
					status: 'ready',
					metadata: { title: 'Attention Paper' },
				},
			],
		});

		container = document.createElement('div');
		document.body.appendChild(container);
		instance = mount(CaptureDraftReviewPane, {
			target: container,
			props: {
				plugin,
				controller,
				isMobile: false,
				isGenerating: false,
				isSaving: false,
				resetToken: 0,
				previewTemplateId: 'paper',
				onClearPreviewTemplate,
			},
		});

		const previewPane = container.querySelector('.lumina-capture-tpl-preview');
		expect(previewPane).not.toBeNull();
		expect(previewPane?.classList.contains('is-studio-full')).toBe(true);
		expect(previewPane?.textContent).toContain(t('sourceCapture.templates.paper'));
		expect(previewPane?.textContent).toContain(t('sourceCapture.preview.lockedProPreviewNotice'));

		const upgradeBtn = Array.from(
			previewPane?.querySelectorAll('button') ?? [],
		).find((b) => b.textContent?.includes(t('common.upgradeToPro'))) as HTMLButtonElement | undefined;
		expect(upgradeBtn).toBeDefined();
		upgradeBtn?.click();
		expect(upgradeSpy).toHaveBeenCalledTimes(1);

		const backBtn = Array.from(
			previewPane?.querySelectorAll('button') ?? [],
		).find((b) => b.textContent?.includes(t('sourceCapture.preview.backToFreeBtn'))) as HTMLButtonElement | undefined;
		backBtn?.click();
		expect(onClearPreviewTemplate).toHaveBeenCalledTimes(1);
	});

	it('기존 초안이 있을 때 다른 템플릿을 선택하면 초안을 덮어쓰지 않고 상단 전환 배너를 표시한다', () => {
		const plugin = createMockPlugin();
		const controller = new CaptureController(plugin);

		patchCaptureState({
			phase: 'review',
			templateId: 'lecture',
			draft: makeDraft({ templateId: 'summary', usedLlm: true }),
		});

		container = document.createElement('div');
		document.body.appendChild(container);
		instance = mount(CaptureDraftReviewPane, {
			target: container,
			props: {
				plugin,
				controller,
				isMobile: false,
				isGenerating: false,
				isSaving: false,
				resetToken: 0,
			},
		});

		const switchBanner = container.querySelector('.lumina-capture-tpl-switch-banner');
		expect(switchBanner).not.toBeNull();
		expect(switchBanner?.textContent).toContain(t('sourceCapture.templates.lecture'));
		expect(container.querySelector('.lumina-capture-review__editor')).not.toBeNull();
	});

	it('커스텀 템플릿 원문 보기 상태에서 다른 내장 템플릿(summary/paper)으로 전환해도 미리보기 본문이 비지 않고 정상 렌더링된다', async () => {
		setEntitlementState({
			tier: 'pro',
			status: 'active',
			enabledFeatures: new Set(['source-capture']),
		});
		const renderSpy = vi
			.spyOn(MarkdownRenderer, 'render')
			.mockImplementation(async (_app, markdown, el) => {
				const p = document.createElement('p');
				p.textContent = markdown;
				el.appendChild(p);
			});

		const plugin = createMockPlugin();
		const controller = new CaptureController(plugin);

		patchCaptureState({
			phase: 'idle',
			templateId: 'custom',
			draft: null,
		});

		container = document.createElement('div');
		document.body.appendChild(container);
		instance = mount(CaptureDraftReviewPane, {
			target: container,
			props: {
				plugin,
				controller,
				isMobile: false,
				isGenerating: false,
				isSaving: false,
				resetToken: 0,
			},
		});
		flushSync();

		// 커스텀 템플릿에서도 통일된 기본값인 렌더링 보기가 표시되고, 세그먼트 컨트롤로 원문/렌더링 전환 가능해야 함
		expect(container.querySelector('.lumina-capture-tpl-preview__rendered')).not.toBeNull();
		const modeToggleGroup = container.querySelector('.lumina-capture-tpl-preview__mode-toggle[role="group"]');
		expect(modeToggleGroup).not.toBeNull();
		const modeBtns = Array.from(
			modeToggleGroup?.querySelectorAll('button') ?? [],
		) as HTMLButtonElement[];
		expect(modeBtns).toHaveLength(2);
		for (const btn of modeBtns) {
			expect(btn.classList.contains('lumina-capture-tpl-preview__mode-btn')).toBe(true);
			expect(btn.classList.contains('lumina-capture-btn-sm')).toBe(false);
		}
		const sourceBtn = modeBtns.find((b) =>
			b.textContent?.includes(t('sourceCapture.preview.sourceViewBtn')),
		);
		const renderedBtn = modeBtns.find((b) =>
			b.textContent?.includes(t('sourceCapture.preview.renderedViewBtn')),
		);
		expect(sourceBtn?.getAttribute('aria-pressed')).toBe('false');
		expect(renderedBtn?.getAttribute('aria-pressed')).toBe('true');

		// 원문 보기 클릭 시 전환 및 원문 표시 확인 후 다시 렌더링 보기로 복귀
		sourceBtn?.click();
		flushSync();
		expect(sourceBtn?.getAttribute('aria-pressed')).toBe('true');
		expect(renderedBtn?.getAttribute('aria-pressed')).toBe('false');
		expect(container.querySelector('.lumina-capture-tpl-preview__source')).not.toBeNull();

		renderedBtn?.click();
		flushSync();
		expect(sourceBtn?.getAttribute('aria-pressed')).toBe('false');
		expect(renderedBtn?.getAttribute('aria-pressed')).toBe('true');

		// 동일 마운트 인스턴스에서 내장 템플릿(summary)으로 전환 시 렌더링 본문이 반드시 채워져야 함
		patchCaptureState({ templateId: 'summary' });
		flushSync();
		await Promise.resolve();
		await Promise.resolve();

		const renderedEl = container.querySelector('.lumina-capture-tpl-preview__rendered');
		expect(renderedEl).not.toBeNull();
		expect(renderedEl?.textContent).toContain('## Key Takeaways');
		expect(renderSpy).toHaveBeenCalled();
	});

	it('커스텀 템플릿 미리보기의 변수 칩은 기본 접혀 있고 토글 시 16개가 펼쳐지며, 유효 파일이면 [템플릿 열기]로 스플릿 탭을 연다', async () => {
		setEntitlementState({
			tier: 'pro',
			status: 'active',
			enabledFeatures: new Set(['source-capture']),
		});
		const tplFile = new TFile();
		tplFile.path = 'Templates/MyTpl.md';
		tplFile.extension = 'md';
		const openFileSpy = vi.fn().mockResolvedValue(undefined);
		const getLeafSpy = vi.fn(() => ({ openFile: openFileSpy }));

		const plugin = createMockPlugin();
		(plugin.app.vault as unknown as { getAbstractFileByPath: (p: string) => unknown; read?: (f: TFile) => Promise<string> }).getAbstractFileByPath = (p: string) =>
			p === 'Templates/MyTpl.md' ? tplFile : null;
		(plugin.app.vault as unknown as { read?: (f: TFile) => Promise<string> }).read = vi
			.fn()
			.mockResolvedValue('# {{title}}\n\n{{summary}}');
		(plugin.app.workspace as unknown as { getLeaf: typeof getLeafSpy }).getLeaf = getLeafSpy;

		const controller = new CaptureController(plugin);
		patchCaptureState({
			phase: 'idle',
			templateId: 'custom',
			customTemplatePath: 'Templates/MyTpl.md',
			draft: null,
		});

		container = document.createElement('div');
		document.body.appendChild(container);
		instance = mount(CaptureDraftReviewPane, {
			target: container,
			props: {
				plugin,
				controller,
				isMobile: false,
				isGenerating: false,
				isSaving: false,
				resetToken: 0,
			},
		});
		flushSync();
		await new Promise((resolve) => setTimeout(resolve, 0));
		flushSync();

		// 1) 변수 칩은 기본 접혀 있고, 토글 클릭 시 16개 표시
		expect(container.querySelectorAll('.lumina-capture-tpl-preview__var-chip')).toHaveLength(0);
		const varsToggle = container.querySelector(
			'.lumina-capture-tpl-preview__vars-toggle',
		) as HTMLButtonElement | null;
		expect(varsToggle).not.toBeNull();
		varsToggle?.click();
		flushSync();
		expect(container.querySelectorAll('.lumina-capture-tpl-preview__var-chip')).toHaveLength(16);

		// 2) [템플릿 열기] 버튼 클릭 시 새 탭(tab) 리프로 파일 오픈
		const openBtn = container.querySelector(
			'.lumina-capture-tpl-preview__open-btn',
		) as HTMLButtonElement | null;
		expect(openBtn).not.toBeNull();
		openBtn?.click();
		await Promise.resolve();
		expect(getLeafSpy).toHaveBeenCalledWith('tab');
		expect(openFileSpy).toHaveBeenCalledWith(tplFile);
	});

	it('frontmatter 탭에서 잘못된 YAML 입력 후 preview 탭으로 이동했다가 복귀해도 입력 내용·오류 배너·저장 버튼 비활성화가 유지된다', () => {
		const plugin = createMockPlugin();
		const controller = new CaptureController(plugin);

		patchCaptureState({
			phase: 'review',
			draft: makeDraft(),
		});

		container = document.createElement('div');
		document.body.appendChild(container);
		instance = mount(CaptureDraftReviewPane, {
			target: container,
			props: {
				plugin,
				controller,
				isMobile: false,
				isGenerating: false,
				isSaving: false,
				resetToken: 0,
			},
		});

		const tabs = Array.from(
			container.querySelectorAll('.lumina-capture-review__tabs .lumina-capture-tab-btn'),
		) as HTMLButtonElement[];
		const previewTab = tabs[0];
		const fmTab = tabs[1];
		const saveBtn = container.querySelector('.lumina-capture-save-btn') as HTMLButtonElement | null;
		expect(previewTab).toBeDefined();
		expect(fmTab).toBeDefined();
		expect(saveBtn?.disabled).toBe(false);

		// 1) frontmatter 탭으로 이동해 잘못된 YAML 입력
		fmTab?.click();
		flushSync();

		const fmTextarea = container.querySelector(
			'.lumina-capture-frontmatter-editor',
		) as HTMLTextAreaElement | null;
		expect(fmTextarea).not.toBeNull();
		if (fmTextarea) {
			fmTextarea.value = 'title: [unclosed';
			fmTextarea.dispatchEvent(new Event('input', { bubbles: true }));
		}
		flushSync();

		expect(container.querySelector('.lumina-capture-error-banner')).not.toBeNull();
		expect(saveBtn?.disabled).toBe(true);

		// 2) preview 탭으로 이동해도 저장 버튼 비활성화 유지
		previewTab?.click();
		flushSync();
		expect(container.querySelector('.lumina-capture-frontmatter-editor')).toBeNull();
		expect(saveBtn?.disabled).toBe(true);

		// 3) 다시 frontmatter 탭으로 복귀하면 잘못된 YAML과 오류 배너가 그대로 남아 있음
		fmTab?.click();
		flushSync();
		const reopenedTextarea = container.querySelector(
			'.lumina-capture-frontmatter-editor',
		) as HTMLTextAreaElement | null;
		expect(reopenedTextarea?.value).toBe('title: [unclosed');
		expect(container.querySelector('.lumina-capture-error-banner')).not.toBeNull();

		// 4) 유효한 YAML로 수정 시 오류 해제 및 저장 버튼 재활성화
		if (reopenedTextarea) {
			reopenedTextarea.value = 'title: Fixed Note';
			reopenedTextarea.dispatchEvent(new Event('input', { bubbles: true }));
		}
		flushSync();
		expect(container.querySelector('.lumina-capture-error-banner')).toBeNull();
		expect(saveBtn?.disabled).toBe(false);
	});

	it('스트리밍 생성 중 새 텍스트가 추가되면 하단으로 자동 스크롤하고, 사용자가 위로 스크롤하면 자동 스크롤을 멈춘다', async () => {
		const plugin = createMockPlugin();
		const controller = new CaptureController(plugin);
		const rafQueue: FrameRequestCallback[] = [];
		vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => {
			rafQueue.push(cb);
			return rafQueue.length;
		});
		vi.spyOn(window, 'cancelAnimationFrame').mockImplementation(() => {});

		patchCaptureState({
			phase: 'generating',
			streamingMarkdown: '# 첫 번째 문단',
		});

		container = document.createElement('div');
		document.body.appendChild(container);
		instance = mount(CaptureDraftReviewPane, {
			target: container,
			props: {
				plugin,
				controller,
				isMobile: false,
				isGenerating: true,
				isSaving: false,
				resetToken: 0,
			},
		});
		flushSync();

		const box = container.querySelector('.lumina-capture-streaming-box') as HTMLDivElement | null;
		expect(box).not.toBeNull();
		if (!box) return;

		let scrollHeight = 600;
		const clientHeight = 260;
		let scrollTop = 0;
		Object.defineProperty(box, 'scrollHeight', { get: () => scrollHeight, configurable: true });
		Object.defineProperty(box, 'clientHeight', { get: () => clientHeight, configurable: true });
		Object.defineProperty(box, 'scrollTop', {
			get: () => scrollTop,
			set: (v: number) => {
				scrollTop = Math.max(0, Math.min(v, scrollHeight - clientHeight));
			},
			configurable: true,
		});
		box.scrollTo = vi.fn((opts?: ScrollToOptions) => {
			if (opts && typeof opts.top === 'number') {
				scrollTop = Math.max(0, Math.min(opts.top, scrollHeight - clientHeight));
			}
		}) as unknown as HTMLElement['scrollTo'];

		const flushAutoScroll = async (): Promise<void> => {
			await tick();
			await Promise.resolve();
			await Promise.resolve();
		};

		// 청크 추가 -> 바닥(340)으로 자동 이동
		patchCaptureState({ streamingMarkdown: '# 첫 번째 문단\n\n두 번째 문단' });
		flushSync();
		await flushAutoScroll();
		expect(scrollTop).toBe(340);

		// 사용자가 위로 스크롤 -> 자동 스크롤 일시 중지
		scrollTop = 100;
		box.dispatchEvent(new Event('scroll'));
		while (rafQueue.length > 0) {
			rafQueue.shift()?.(performance.now());
		}

		scrollHeight = 900;
		patchCaptureState({ streamingMarkdown: '# 첫 번째 문단\n\n두 번째 문단\n\n세 번째 문단' });
		flushSync();
		await flushAutoScroll();
		expect(scrollTop).toBe(100);

		// 사용자가 다시 바닥 근처로 이동 -> 다음 청크부터 자동 스크롤 재개
		scrollTop = 620;
		box.dispatchEvent(new Event('scroll'));
		while (rafQueue.length > 0) {
			rafQueue.shift()?.(performance.now());
		}

		scrollHeight = 1100;
		patchCaptureState({ streamingMarkdown: '# 첫 번째 문단\n\n두 번째 문단\n\n세 번째 문단\n\n네 번째 문단' });
		flushSync();
		await flushAutoScroll();
		expect(scrollTop).toBe(840);
	});

	it('#5 프론트매터 YAML 오류 상태에서 다른 탭으로 이동하면 탭 오류 표시와 저장 바 경고·이동 버튼을 노출한다', () => {
		const plugin = createMockPlugin();
		const controller = new CaptureController(plugin);
		patchCaptureState({
			phase: 'review',
			draft: makeDraft(),
		});

		container = document.createElement('div');
		document.body.appendChild(container);
		instance = mount(CaptureDraftReviewPane, {
			target: container,
			props: {
				plugin,
				controller,
				isMobile: false,
				isGenerating: false,
				isSaving: false,
				resetToken: 0,
			},
		});

		const tabs = Array.from(
			container.querySelectorAll('.lumina-capture-review__tabs .lumina-capture-tab-btn'),
		) as HTMLButtonElement[];
		const previewTab = tabs[0];
		const fmTab = tabs[1];

		fmTab?.click();
		flushSync();
		const fmTextarea = container.querySelector(
			'.lumina-capture-frontmatter-editor',
		) as HTMLTextAreaElement | null;
		if (fmTextarea) {
			fmTextarea.value = 'title: [broken';
			fmTextarea.dispatchEvent(new Event('input', { bubbles: true }));
		}
		flushSync();

		previewTab?.click();
		flushSync();

		expect(fmTab?.classList.contains('is-error')).toBe(true);
		expect(fmTab?.getAttribute('aria-label')).toContain(
			t('sourceCapture.review.frontmatterSaveBlockedWarn'),
		);
		expect(fmTab?.querySelector('.lumina-capture-tab-error-dot')).not.toBeNull();
		const warn = container.querySelector('.lumina-capture-fm-save-warn');
		expect(warn?.textContent).toContain(t('sourceCapture.review.frontmatterSaveBlockedWarn'));

		const jumpBtn = warn?.querySelector('.lumina-capture-fm-jump-btn') as HTMLButtonElement | null;
		jumpBtn?.click();
		flushSync();
		expect(container.querySelector('.lumina-capture-frontmatter-editor')).not.toBeNull();
	});

	it('#8 렌더링 미리보기 모드에서 bindContainerLinkEvents를 바인딩한다', async () => {
		const renderSpy = vi
			.spyOn(MarkdownRenderer, 'render')
			.mockImplementation(async (_app, _markdown, el) => {
				const link = document.createElement('a');
				link.className = 'internal-link';
				link.setAttribute('data-href', 'Related Note');
				link.textContent = 'Related Note';
				el.appendChild(link);
			});
		const bindSpy = vi.spyOn(markdownRendererHelper, 'bindContainerLinkEvents');

		const plugin = createMockPlugin();
		const controller = new CaptureController(plugin);
		patchCaptureState({
			phase: 'review',
			targetFolder: 'Captured',
			draft: makeDraft({ bodyMarkdown: 'See [[Related Note]]' }),
		});

		container = document.createElement('div');
		document.body.appendChild(container);
		instance = mount(CaptureDraftReviewPane, {
			target: container,
			props: {
				plugin,
				controller,
				isMobile: false,
				isGenerating: false,
				isSaving: false,
				resetToken: 0,
			},
		});

		const toggleBtns = Array.from(
			container.querySelectorAll('.lumina-capture-view-toggle__btn'),
		) as HTMLButtonElement[];
		toggleBtns[1]?.click();
		flushSync();
		await tick();
		await Promise.resolve();

		expect(renderSpy).toHaveBeenCalled();
		expect(bindSpy).toHaveBeenCalledWith(
			expect.any(HTMLElement),
			plugin.app,
			expect.objectContaining({
				sourcePath: 'Captured/draft.md',
				hoverSource: 'lumina-source-capture',
			}),
		);
	});

	it('#4 배치 일괄 저장 직후에는 Undo/채팅 버튼에 개수를 표시하고 탭 전환 후에도 all-batch 보조 버튼을 노출한다', () => {
		const plugin = createMockPlugin();
		const controller = new CaptureController(plugin);
		const askSpy = vi.spyOn(controller, 'askSavedNoteInChat').mockResolvedValue();

		const r0 = {
			filePath: 'Captured/One.md',
			outputMode: 'new-note' as const,
			createdNewFile: true,
			savedTitle: 'One',
			savedFullMarkdown: 'One',
		};
		const r1 = {
			filePath: 'Captured/Two.md',
			outputMode: 'save-only' as const,
			createdNewFile: true,
			savedTitle: 'Two',
			savedFullMarkdown: 'Two',
		};
		const d0 = makeDraft({ title: 'One', savedRecord: r0 });
		const d1 = makeDraft({ title: 'Two', savedRecord: r1 });

		patchCaptureState({
			phase: 'review',
			batchMode: 'batch',
			batchDrafts: [d0, d1],
			activeBatchIndex: 0,
			draft: d0,
			lastSaved: { ...r0, batchRecords: [r0, r1] },
		});

		container = document.createElement('div');
		document.body.appendChild(container);
		instance = mount(CaptureDraftReviewPane, {
			target: container,
			props: {
				plugin,
				controller,
				isMobile: false,
				isGenerating: false,
				isSaving: false,
				resetToken: 0,
			},
		});

		expect(container.querySelector('.lumina-capture-undo-btn')?.textContent).toContain(
			t('sourceCapture.undoBatchBtn', { count: 2 }),
		);
		expect(container.querySelector('.lumina-capture-ask-chat-btn')?.textContent).toContain(
			t('sourceCapture.askAllInChatBtn', { count: 2 }),
		);

		// 탭 전환 -> 현재 탭 단일 Undo + 전체 배치 첨부 보조 버튼 노출
		controller.setActiveBatchIndex(1);
		flushSync();
		expect(container.querySelector('.lumina-capture-undo-btn')?.textContent).toContain(
			t('common.undo'),
		);
		const askAllBtn = container.querySelector(
			'.lumina-capture-ask-all-chat-btn',
		) as HTMLButtonElement | null;
		expect(askAllBtn?.textContent).toContain(t('sourceCapture.askAllInChatBtn', { count: 2 }));
		askAllBtn?.click();
		expect(askSpy).toHaveBeenCalledWith('all-batch');
	});

	it('저장 직후 변경사항이 없으면 저장 버튼이 비활성화(✓ 저장됨)되고, 본문·폴더 수정 또는 파일 삭제·저장방식 변경 시 재활성화된다', () => {
		const listeners = new Map<string, (file: { path?: string }) => void>();
		const savedFile = new TFile();
		savedFile.path = 'Captured/Sample Note.md';
		const settings = JSON.parse(JSON.stringify(DEFAULT_SETTINGS)) as LuminaPlugin['settings'];
		const plugin = {
			app: {
				vault: {
					getName: () => 'TestVault',
					getMarkdownFiles: () => [savedFile],
					getAbstractFileByPath: (p: string) => (p === savedFile.path ? savedFile : null),
					on: (event: string, cb: (file: { path?: string }) => void) => {
						listeners.set(event, cb);
						return { event, cb };
					},
					offref: () => {},
				},
				workspace: {
					getLeavesOfType: () => [],
				},
			},
			settings,
			settingsManager: { saveSettings: vi.fn().mockResolvedValue(undefined) },
		} as unknown as LuminaPlugin;
		syncSettingsStore(settings);

		const controller = new CaptureController(plugin);
		const draft = makeDraft();
		const savedRec = {
			filePath: 'Captured/Sample Note.md',
			outputMode: 'new-note' as const,
			createdNewFile: true,
			savedTitle: draft.title,
			savedBodyMarkdown: draft.bodyMarkdown,
			savedFullMarkdown: draft.fullMarkdown,
		};

		patchCaptureState({
			phase: 'review',
			targetFolder: 'Captured',
			outputMode: 'new-note',
			draft: { ...draft, savedRecord: savedRec },
			lastSaved: savedRec,
		});

		container = document.createElement('div');
		document.body.appendChild(container);
		instance = mount(CaptureDraftReviewPane, {
			target: container,
			props: {
				plugin,
				controller,
				isMobile: false,
				isGenerating: false,
				isSaving: false,
				resetToken: 0,
			},
		});

		const saveBtn = container.querySelector('.lumina-capture-save-btn') as HTMLButtonElement | null;
		expect(saveBtn?.disabled).toBe(true);
		expect(saveBtn?.classList.contains('mod-cta')).toBe(false);
		expect(saveBtn?.textContent).toContain(t('sourceCapture.savedLabel'));

		// 1) 저장 폴더 변경 -> 변경사항 저장 활성화 + 미저장 배지 표시
		patchCaptureState({ targetFolder: 'Archive' });
		flushSync();
		expect(saveBtn?.disabled).toBe(false);
		expect(saveBtn?.classList.contains('mod-cta')).toBe(true);
		expect(saveBtn?.textContent).toContain(t('sourceCapture.updateSavedBtn'));
		expect(container.querySelector('.lumina-capture-unsaved-badge')).not.toBeNull();

		// 2) 원래 폴더로 복원 -> 다시 비활성화
		patchCaptureState({ targetFolder: 'Captured' });
		flushSync();
		expect(saveBtn?.disabled).toBe(true);

		// 3) 본문 수정 -> 변경사항 저장 활성화
		controller.updateDraftBody('# Sample Note\n\nEdited body.');
		flushSync();
		expect(saveBtn?.disabled).toBe(false);
		expect(saveBtn?.textContent).toContain(t('sourceCapture.updateSavedBtn'));

		// 4) 원래 본문으로 복원 후 저장 방식을 데일리노트로 전환 -> 데일리노트에 추가 활성화
		controller.updateDraftBody(draft.bodyMarkdown);
		patchCaptureState({ outputMode: 'daily-note' });
		flushSync();
		expect(saveBtn?.disabled).toBe(false);
		expect(saveBtn?.textContent).toContain(t('sourceCapture.appendDailyNoteBtn'));

		// 5) 새 노트 모드로 복귀 후 외부 파일 삭제 이벤트 수신 -> 노트 저장 재활성화
		patchCaptureState({ outputMode: 'new-note' });
		flushSync();
		expect(saveBtn?.disabled).toBe(true);
		listeners.get('delete')?.({ path: 'Captured/Sample Note.md' });
		flushSync();
		expect(saveBtn?.disabled).toBe(false);
		expect(saveBtn?.textContent).toContain(t('sourceCapture.saveBtn'));
	});

	it('데일리노트 배치 저장 시 배너에 경로와 섹션 수를 표시하고 노트 열기·단일 파일 채팅 질문·프론트매터 제외 안내를 제공한다', () => {
		const dailyFile = new TFile();
		dailyFile.path = 'Daily/2026-12-29.md';
		const openSpy = vi.spyOn(workspaceNavUtils, 'openLinkTextSafely').mockResolvedValue(undefined);

		const settings = JSON.parse(JSON.stringify(DEFAULT_SETTINGS)) as LuminaPlugin['settings'];
		const plugin = {
			app: {
				vault: {
					getName: () => 'TestVault',
					getMarkdownFiles: () => [dailyFile],
					getAbstractFileByPath: (p: string) => (p === dailyFile.path ? dailyFile : null),
				},
				workspace: {
					getLeavesOfType: () => [],
				},
			},
			settings,
			settingsManager: { saveSettings: vi.fn().mockResolvedValue(undefined) },
		} as unknown as LuminaPlugin;
		syncSettingsStore(settings);

		const controller = new CaptureController(plugin);
		const d0Base = makeDraft({ title: 'First' });
		const d1Base = makeDraft({ title: 'Second' });
		const r0 = {
			filePath: 'Daily/2026-12-29.md',
			outputMode: 'daily-note' as const,
			createdNewFile: false,
			insertedBlock: '### First\n\nBody',
			savedTitle: d0Base.title,
			savedBodyMarkdown: d0Base.bodyMarkdown,
			savedFullMarkdown: d0Base.fullMarkdown,
		};
		const r1 = {
			filePath: 'Daily/2026-12-29.md',
			outputMode: 'daily-note' as const,
			createdNewFile: false,
			insertedBlock: '### Second\n\nBody',
			savedTitle: d1Base.title,
			savedBodyMarkdown: d1Base.bodyMarkdown,
			savedFullMarkdown: d1Base.fullMarkdown,
		};
		const d0 = { ...d0Base, savedRecord: r0 };
		const d1 = { ...d1Base, savedRecord: r1 };

		patchCaptureState({
			phase: 'review',
			outputMode: 'daily-note',
			batchMode: 'batch',
			batchDrafts: [d0, d1],
			activeBatchIndex: 0,
			draft: d0,
			lastSaved: { ...r0, batchRecords: [r0, r1] },
		});

		container = document.createElement('div');
		document.body.appendChild(container);
		instance = mount(CaptureDraftReviewPane, {
			target: container,
			props: {
				plugin,
				controller,
				isMobile: false,
				isGenerating: false,
				isSaving: false,
				resetToken: 0,
			},
		});

		// 배너에 데일리노트 경로와 2개 섹션 문구 표시
		const banner = container.querySelector('.lumina-capture-saved-banner');
		expect(banner?.textContent).toContain(
			t('sourceCapture.notices.batchAppendedDailyNote', {
				count: 2,
				path: 'Daily/2026-12-29.md',
			}),
		);

		// 동일 파일(1개)이므로 채팅 질문 버튼은 단수 문구 표시
		expect(container.querySelector('.lumina-capture-ask-chat-btn')?.textContent?.trim()).toBe(
			t('sourceCapture.askInChatBtn'),
		);

		// 노트 열기 버튼 클릭 시 데일리노트 파일 열기
		const openBtn = container.querySelector('.lumina-capture-open-note-btn') as HTMLButtonElement | null;
		expect(openBtn).not.toBeNull();
		openBtn?.click();
		expect(openSpy).toHaveBeenCalledWith(plugin.app, 'Daily/2026-12-29.md', '', true);

		// 모두 추가 완료 상태의 배치·단일 버튼 문구 및 비활성화 확인
		const saveAllBtn = container.querySelector(
			'.lumina-capture-save-all-btn',
		) as HTMLButtonElement | null;
		const saveBtn = container.querySelector('.lumina-capture-save-btn') as HTMLButtonElement | null;
		expect(saveAllBtn?.disabled).toBe(true);
		expect(saveAllBtn?.textContent).toContain(t('sourceCapture.allAppendedLabel'));
		expect(saveBtn?.disabled).toBe(true);
		expect(saveBtn?.textContent).toContain(t('sourceCapture.appendedLabel'));

		// 프론트매터 탭 전환 시 데일리노트 프론트매터 제외 안내 표시 + 프론트매터만 편집해도 저장 버튼 비활성 유지
		const tabs = Array.from(
			container.querySelectorAll('.lumina-capture-review__tabs .lumina-capture-tab-btn'),
		) as HTMLButtonElement[];
		tabs[1]?.click();
		flushSync();
		expect(container.querySelector('.lumina-capture-daily-fm-notice')?.textContent).toContain(
			t('sourceCapture.review.dailyNoteFrontmatterIgnoredNotice'),
		);
		controller.updateDraftFrontmatter({ title: 'First', tags: ['changed'] });
		flushSync();
		expect(saveBtn?.disabled).toBe(true);
	});

	it('재작성 입력창에서 IME 조합 중 Enter 입력은 regenerateWithInstruction을 호출하지 않는다', () => {
		const plugin = createMockPlugin();
		const controller = new CaptureController(plugin);
		const regenSpy = vi.spyOn(controller, 'regenerateWithInstruction').mockResolvedValue();

		patchCaptureState({
			phase: 'review',
			draft: makeDraft({ usedLlm: true }),
		});

		container = document.createElement('div');
		document.body.appendChild(container);
		instance = mount(CaptureDraftReviewPane, {
			target: container,
			props: {
				plugin,
				controller,
				isMobile: false,
				isGenerating: false,
				isSaving: false,
				resetToken: 0,
			},
		});

		const toggleBtn = container.querySelector('.lumina-capture-refine-toggle') as HTMLButtonElement | null;
		toggleBtn?.click();
		flushSync();

		const input = container.querySelector('.lumina-capture-refine-input') as HTMLInputElement | null;
		expect(input).not.toBeNull();
		input!.value = '요약해줘';
		input!.dispatchEvent(new Event('input'));
		flushSync();

		const composingEnter = new KeyboardEvent('keydown', {
			key: 'Enter',
			isComposing: true,
			bubbles: true,
			cancelable: true,
		});
		input!.dispatchEvent(composingEnter);
		flushSync();

		expect(composingEnter.defaultPrevented).toBe(false);
		expect(regenSpy).not.toHaveBeenCalled();

		// 조합 완료 후 일반 Enter는 정상 실행
		input!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', isComposing: false, bubbles: true, cancelable: true }));
		flushSync();
		expect(regenSpy).toHaveBeenCalledTimes(1);
		expect(regenSpy).toHaveBeenCalledWith('요약해줘');
	});
});
