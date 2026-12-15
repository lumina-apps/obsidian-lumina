import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { TFile } from 'obsidian';
import { flushSync, mount, unmount } from 'svelte';
import type LuminaPlugin from '../../../main';
import { DEFAULT_SETTINGS } from '../../../core/settings/defaultSettings';
import { getCaptureState, patchCaptureState, resetCaptureStore } from '../../../core/store/captureStore';
import { resetEntitlementState } from '../../../core/store/entitlementStore';
import { syncSettingsStore } from '../../../core/store/settingsStore';
import { t } from '../../../shared/locales/helpers';
import { CaptureController } from '../captureController';
import CaptureSourceQueuePane from '../ui/CaptureSourceQueuePane.svelte';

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

function dispatchPaste(target: HTMLTextAreaElement, text: string): Event {
	const evt = new Event('paste', { bubbles: true, cancelable: true });
	Object.defineProperty(evt, 'clipboardData', {
		value: {
			getData: (type: string) => (type === 'text/plain' ? text : ''),
		},
	});
	target.dispatchEvent(evt);
	return evt;
}

describe('CaptureSourceQueuePane 인라인 복구 패널', () => {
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

	it('케이스 A(no-captions + 충분한 설명란): 재시도/클립보드 칩 없이 설명란 정리·스크립트 붙여넣기만 제공하고, 설명란 선택 시 초록 배지로 전환된다', () => {
		const plugin = createMockPlugin();
		const controller = new CaptureController(plugin);
		const description =
			'00:00 Introduction and motivation\n03:45 Architecture overview comparing vector retrieval with BM25 lexical scoring in local-first note apps\n12:20 Practical tuning tips for chunk sizing and recall evaluation across large vaults.';
		const descLen = description.length.toLocaleString();

		patchCaptureState({
			sources: [
				{
					id: 'yt-nocap-desc',
					type: 'youtube',
					input: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
					label: 'Video With Rich Description',
					status: 'needs-manual-input',
					metadata: {
						title: 'Video With Rich Description',
						fallbackReason: 'no-captions',
						description,
					},
					errorMessage: t('sourceCapture.fallback.noCaptions'),
				},
			],
		});

		container = document.createElement('div');
		document.body.appendChild(container);
		instance = mount(CaptureSourceQueuePane, {
			target: container,
			props: {
				plugin,
				controller,
				isBusy: false,
				isMobile: false,
				resetToken: 0,
				onOpenVaultPdfPicker: vi.fn(),
			},
		});

		const chips = Array.from(
			container.querySelectorAll('.lumina-capture-recovery-chip'),
		) as HTMLButtonElement[];
		const chipTexts = chips.map((c) => c.textContent?.trim() ?? '');

		expect(chips).toHaveLength(2);
		expect(chipTexts[0]).toContain(t('sourceCapture.fallback.useDescriptionBtn'));
		expect(chipTexts[1]).toContain(t('sourceCapture.fallback.pasteScriptBtn'));
		// 설명란 칩이 있을 때는 기본적으로 textarea가 접혀 있음
		expect(container.querySelector('.lumina-capture-manual-fallback__textarea')).toBeNull();

		// 설명란 내용만으로 정리 클릭 -> 초록 해결 배지로 전환
		chips[0]?.click();
		flushSync();

		expect(getCaptureState().sources[0]?.status).toBe('ready');
		expect(getCaptureState().sources[0]?.manualTextOrigin).toBe('description');
		const resolvedBar = container.querySelector('.lumina-capture-recovery-resolved');
		expect(resolvedBar?.textContent).toContain(
			t('sourceCapture.fallback.resolvedDescription', { count: descLen }),
		);

		// 변경 버튼 클릭 -> 1줄 안내 + YouTube 열기 링크 + textarea 다시 열림
		const changeBtn = container.querySelector(
			'.lumina-capture-recovery-change-btn',
		) as HTMLButtonElement | null;
		changeBtn?.click();
		flushSync();

		expect(container.querySelector('.lumina-capture-recovery-resolved')).toBeNull();
		expect(container.querySelector('.lumina-capture-recovery-guide')).not.toBeNull();
		expect(container.querySelector('.lumina-capture-recovery-link')?.textContent).toContain(
			t('sourceCapture.fallback.openYoutubeBtn'),
		);
		expect(container.querySelector('.lumina-capture-manual-fallback__textarea')).not.toBeNull();
	});

	it('케이스 A(no-captions + 설명란 없음): 칩 영역을 숨기고 1줄 안내·YouTube 열기·입력창을 기본으로 열어둔다', () => {
		const plugin = createMockPlugin();
		const controller = new CaptureController(plugin);

		patchCaptureState({
			sources: [
				{
					id: 'yt-nocap-empty',
					type: 'youtube',
					input: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
					label: 'Video Without Description',
					status: 'needs-manual-input',
					metadata: {
						title: 'Video Without Description',
						fallbackReason: 'no-captions',
						description: 'Short promo text #youtube',
					},
					errorMessage: t('sourceCapture.fallback.noCaptions'),
				},
			],
		});

		container = document.createElement('div');
		document.body.appendChild(container);
		instance = mount(CaptureSourceQueuePane, {
			target: container,
			props: {
				plugin,
				controller,
				isBusy: false,
				isMobile: false,
				resetToken: 0,
				onOpenVaultPdfPicker: vi.fn(),
			},
		});

		// 선택지 칩이 숨겨지고, 안내 줄 + YouTube 열기 + textarea가 즉시 열려 있어야 함
		expect(container.querySelector('.lumina-capture-recovery-chips')).toBeNull();
		expect(container.querySelector('.lumina-capture-recovery-guide')).not.toBeNull();
		expect(container.querySelector('.lumina-capture-recovery-link')?.textContent).toContain(
			t('sourceCapture.fallback.openYoutubeBtn'),
		);
		expect(container.querySelector('.lumina-capture-manual-fallback__textarea')).not.toBeNull();
	});

	it('입력창 붙여넣기(paste)는 URL 단독 문자열을 차단하고 본문 붙여넣기 시 즉시 배지로 전환하며, 직접 타이핑(input)은 완료 전까지 입력창을 유지한다', () => {
		const plugin = createMockPlugin();
		const controller = new CaptureController(plugin);

		patchCaptureState({
			sources: [
				{
					id: 'yt-paste',
					type: 'youtube',
					input: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
					label: 'Paste Behavior Test',
					status: 'needs-manual-input',
					metadata: {
						title: 'Paste Behavior Test',
						fallbackReason: 'no-captions',
					},
					errorMessage: t('sourceCapture.fallback.noCaptions'),
				},
			],
		});

		container = document.createElement('div');
		document.body.appendChild(container);
		instance = mount(CaptureSourceQueuePane, {
			target: container,
			props: {
				plugin,
				controller,
				isBusy: false,
				isMobile: false,
				resetToken: 0,
				onOpenVaultPdfPicker: vi.fn(),
			},
		});

		const textarea = container.querySelector(
			'.lumina-capture-manual-fallback__textarea',
		) as HTMLTextAreaElement;

		// 1) URL 단독 문자열 paste는 차단
		const urlEvt = dispatchPaste(textarea, 'https://www.youtube.com/watch?v=dQw4w9WgXcQ');
		flushSync();
		expect(urlEvt.defaultPrevented).toBe(true);
		expect(getCaptureState().sources[0]?.status).toBe('needs-manual-input');
		expect(getCaptureState().sources[0]?.manualText).toBeUndefined();

		// 2) 직접 타이핑 중에는 첫 글자를 입력해도 입력창이 갑자기 닫히지 않음
		textarea.value = 'Draft typed line';
		textarea.dispatchEvent(new Event('input', { bubbles: true }));
		flushSync();
		expect(getCaptureState().sources[0]?.status).toBe('ready');
		expect(container.querySelector('.lumina-capture-manual-fallback__textarea')).not.toBeNull();

		// 완료 클릭 시 초록 배지로 전환
		const doneBtn = container.querySelector(
			'.lumina-capture-recovery-footer button',
		) as HTMLButtonElement | null;
		doneBtn?.click();
		flushSync();
		expect(container.querySelector('.lumina-capture-recovery-resolved')?.textContent).toContain(
			t('sourceCapture.fallback.resolvedManual', {
				count: 'Draft typed line'.length.toLocaleString(),
			}),
		);

		// 변경 후 전체 선택된 상태에서 20자 이상 본문 붙여넣기(paste) -> 즉시 배지로 전환
		const changeBtn = container.querySelector(
			'.lumina-capture-recovery-change-btn',
		) as HTMLButtonElement | null;
		changeBtn?.click();
		flushSync();

		const reopenedTextarea = container.querySelector(
			'.lumina-capture-manual-fallback__textarea',
		) as HTMLTextAreaElement;
		reopenedTextarea.selectionStart = 0;
		reopenedTextarea.selectionEnd = reopenedTextarea.value.length;
		const pastedText = 'Actual pasted transcript content for testing.';
		dispatchPaste(reopenedTextarea, pastedText);
		flushSync();

		expect(getCaptureState().sources[0]?.status).toBe('ready');
		expect(getCaptureState().sources[0]?.manualTextOrigin).toBe('clipboard');
		expect(container.querySelector('.lumina-capture-manual-fallback__textarea')).toBeNull();
		expect(container.querySelector('.lumina-capture-recovery-resolved')?.textContent).toContain(
			t('sourceCapture.fallback.resolvedClipboard', {
				count: pastedText.length.toLocaleString(),
			}),
		);
	});

	it('케이스 B(fetch-error): 소스 타입에 맞춰 YouTube는 자막 다시 불러오기, 웹은 페이지 다시 불러오기를 1순위로 표시한다', () => {
		const plugin = createMockPlugin();
		const controller = new CaptureController(plugin);
		const retrySpy = vi.spyOn(controller, 'retryPrefetchSource').mockResolvedValue();

		patchCaptureState({
			sources: [
				{
					id: 'yt-429',
					type: 'youtube',
					input: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
					label: 'Rate Limited Video',
					status: 'error',
					metadata: {
						title: 'Rate Limited Video',
						fallbackReason: 'fetch-error',
						fallbackHttpStatus: 429,
					},
					errorMessage: t('sourceCapture.fallback.fetchBlockedWithStatus', { status: 429 }),
				},
				{
					id: 'web-403',
					type: 'web',
					input: 'https://example.com/article',
					label: 'Blocked Web Page',
					status: 'needs-manual-input',
					metadata: {
						title: 'Blocked Web Page',
						fallbackReason: 'blocked-or-paywall',
					},
					errorMessage: 'HTTP 403',
				},
			],
		});

		container = document.createElement('div');
		document.body.appendChild(container);
		instance = mount(CaptureSourceQueuePane, {
			target: container,
			props: {
				plugin,
				controller,
				isBusy: false,
				isMobile: false,
				resetToken: 0,
				onOpenVaultPdfPicker: vi.fn(),
			},
		});

		const ytCard = container.querySelector('[data-source-id="yt-429"]');
		const ytHeader = ytCard?.querySelector('.lumina-capture-recovery-header');
		expect(ytHeader?.classList.contains('is-error')).toBe(true);
		const ytChips = Array.from(
			ytCard?.querySelectorAll('.lumina-capture-recovery-chip') ?? [],
		) as HTMLButtonElement[];
		expect(ytChips).toHaveLength(2);
		expect(ytChips[0]?.classList.contains('is-primary')).toBe(true);
		expect(ytChips[0]?.textContent).toContain(t('sourceCapture.fallback.retryYoutubeBtn'));
		expect(ytChips[1]?.textContent).toContain(t('sourceCapture.fallback.pasteScriptBtn'));

		ytChips[0]?.click();
		expect(retrySpy).toHaveBeenCalledWith('yt-429');

		const webCard = container.querySelector('[data-source-id="web-403"]');
		const webChips = Array.from(
			webCard?.querySelectorAll('.lumina-capture-recovery-chip') ?? [],
		) as HTMLButtonElement[];
		expect(webChips).toHaveLength(2);
		expect(webChips[0]?.textContent).toContain(t('sourceCapture.fallback.retryWebBtn'));
		expect(webChips[1]?.textContent).toContain(t('sourceCapture.fallback.pasteBodyBtn'));

		webChips[0]?.click();
		expect(retrySpy).toHaveBeenCalledWith('web-403');
	});

	it('기존 노트 열기 클릭 시 볼트에서 삭제된 노트라면 빈 노트를 열지 않고 중복 배지를 제거한다', () => {
		const openLinkText = vi.fn().mockResolvedValue(undefined);
		const plugin = createMockPlugin();
		(plugin.app.workspace as unknown as { openLinkText: typeof openLinkText }).openLinkText =
			openLinkText;
		const controller = new CaptureController(plugin);

		patchCaptureState({
			sources: [
				{
					id: 'dup-deleted',
					type: 'web',
					input: 'https://example.com/saved',
					label: 'Deleted Note Source',
					status: 'ready',
					metadata: {
						title: 'Deleted Note Source',
						existingNotePath: 'Captured/Deleted Note.md',
					},
				},
			],
		});

		container = document.createElement('div');
		document.body.appendChild(container);
		instance = mount(CaptureSourceQueuePane, {
			target: container,
			props: {
				plugin,
				controller,
				isBusy: false,
				isMobile: false,
				resetToken: 0,
				onOpenVaultPdfPicker: vi.fn(),
			},
		});

		const openExistingBtn = container.querySelector(
			'.lumina-capture-dup-open',
		) as HTMLButtonElement | null;
		expect(openExistingBtn).not.toBeNull();

		// getAbstractFileByPath가 null을 반환(삭제됨) -> openLinkText 미호출 + 배지 제거
		openExistingBtn?.click();
		flushSync();

		expect(openLinkText).not.toHaveBeenCalled();
		expect(getCaptureState().sources[0]?.metadata.existingNotePath).toBeUndefined();
		expect(container.querySelector('.lumina-capture-dup-row')).toBeNull();
	});

	it('Obsidian 파일 탐색기에서 obsidian:// URL로 드래그한 DOCX/EPUB/PPTX 파일을 볼트 소스로 대기열에 추가한다', () => {
		const docxFile = Object.assign(new TFile(), {
			path: 'Attachments/test-sample.docx',
			name: 'test-sample.docx',
			basename: 'test-sample',
			extension: 'docx',
		});
		const epubFile = Object.assign(new TFile(), {
			path: 'Attachments/test-sample.epub',
			name: 'test-sample.epub',
			basename: 'test-sample',
			extension: 'epub',
		});
		const fileMap = new Map<string, TFile>([
			[docxFile.path, docxFile],
			[epubFile.path, epubFile],
		]);

		const plugin = createMockPlugin();
		(
			plugin.app.vault as unknown as { getAbstractFileByPath: (p: string) => TFile | null }
		).getAbstractFileByPath = (p: string) => fileMap.get(p) ?? null;

		const controller = new CaptureController(plugin);
		const addVaultFileSpy = vi.spyOn(controller, 'addVaultFile').mockResolvedValue(undefined);

		container = document.createElement('div');
		document.body.appendChild(container);
		instance = mount(CaptureSourceQueuePane, {
			target: container,
			props: {
				plugin,
				controller,
				isBusy: false,
				isMobile: false,
				resetToken: 0,
				onOpenVaultPdfPicker: vi.fn(),
			},
		});

		const dropzone = container.querySelector('.lumina-capture-dropzone') as HTMLElement | null;
		expect(dropzone).not.toBeNull();

		const dropEvent = new Event('drop', { bubbles: true, cancelable: true });
		Object.defineProperty(dropEvent, 'dataTransfer', {
			value: {
				files: [],
				getData: (type: string) =>
					type === 'text/plain'
						? [
								'obsidian://open?vault=Vault&file=Attachments%2Ftest-sample.docx',
								'[[Attachments/test-sample.epub]]',
							].join('\n')
						: '',
			},
		});
		dropzone?.dispatchEvent(dropEvent);
		flushSync();

		expect(addVaultFileSpy).toHaveBeenCalledTimes(2);
		expect(addVaultFileSpy).toHaveBeenNthCalledWith(1, docxFile);
		expect(addVaultFileSpy).toHaveBeenNthCalledWith(2, epubFile);
	});

	it('Obsidian dragManager.draggable에 다중 파일이 담긴 드롭을 모두 볼트 소스로 추가한다', () => {
		const docxFile = Object.assign(new TFile(), {
			path: 'Attachments/test-sample.docx',
			name: 'test-sample.docx',
			basename: 'test-sample',
			extension: 'docx',
		});
		const pptxFile = Object.assign(new TFile(), {
			path: 'Attachments/test-sample.pptx',
			name: 'test-sample.pptx',
			basename: 'test-sample',
			extension: 'pptx',
		});

		const plugin = createMockPlugin();
		(
			plugin.app as unknown as {
				dragManager?: { draggable?: { type: string; files: TFile[] } };
			}
		).dragManager = {
			draggable: {
				type: 'files',
				files: [docxFile, pptxFile],
			},
		};

		const controller = new CaptureController(plugin);
		const addVaultFileSpy = vi.spyOn(controller, 'addVaultFile').mockResolvedValue(undefined);

		container = document.createElement('div');
		document.body.appendChild(container);
		instance = mount(CaptureSourceQueuePane, {
			target: container,
			props: {
				plugin,
				controller,
				isBusy: false,
				isMobile: false,
				resetToken: 0,
				onOpenVaultPdfPicker: vi.fn(),
			},
		});

		const dropzone = container.querySelector('.lumina-capture-dropzone') as HTMLElement | null;
		const dropEvent = new Event('drop', { bubbles: true, cancelable: true });
		Object.defineProperty(dropEvent, 'dataTransfer', {
			value: {
				files: [],
				getData: () => '',
			},
		});
		dropzone?.dispatchEvent(dropEvent);
		flushSync();

		expect(addVaultFileSpy).toHaveBeenCalledTimes(2);
		expect(addVaultFileSpy).toHaveBeenNthCalledWith(1, docxFile);
		expect(addVaultFileSpy).toHaveBeenNthCalledWith(2, pptxFile);
	});

	it('PDF 끝 페이지 초과 입력은 최종 페이지로 자동 보정하고, 시작 > 끝 입력 시 오류 문구를 표시한다', () => {
		const plugin = createMockPlugin();
		const controller = new CaptureController(plugin);

		patchCaptureState({
			sources: [
				{
					id: 'pdf-12p',
					type: 'pdf',
					input: 'Attachments/test-12pages-sample.pdf',
					label: 'test-12pages-sample',
					vaultPath: 'Attachments/test-12pages-sample.pdf',
					status: 'ready',
					metadata: {
						title: 'test-12pages-sample',
						numPages: 12,
					},
				},
			],
		});

		container = document.createElement('div');
		document.body.appendChild(container);
		instance = mount(CaptureSourceQueuePane, {
			target: container,
			props: {
				plugin,
				controller,
				isBusy: false,
				isMobile: false,
				resetToken: 0,
				onOpenVaultPdfPicker: vi.fn(),
			},
		});

		const inputs = Array.from(
			container.querySelectorAll('.lumina-capture-page-input'),
		) as HTMLInputElement[];
		expect(inputs).toHaveLength(2);
		const [startInput, endInput] = inputs;

		// 6 ~ 19 입력 -> 끝 페이지는 12로 자동 보정되고 (7p / 12p) 요약 표시
		startInput.value = '6';
		startInput.dispatchEvent(new Event('change', { bubbles: true }));
		flushSync();
		endInput.value = '19';
		endInput.dispatchEvent(new Event('change', { bubbles: true }));
		flushSync();

		expect(endInput.value).toBe('12');
		expect(getCaptureState().sources[0]?.startPage).toBe(6);
		expect(getCaptureState().sources[0]?.endPage).toBe(12);
		expect(container.querySelector('.lumina-capture-page-error')).toBeNull();
		expect(container.querySelector('.lumina-capture-page-summary')?.textContent?.trim()).toBe(
			t('sourceCapture.pdfPageRangeSummary', { selected: 7, total: 12 }),
		);

		// 시작 페이지를 26으로 변경 -> 26 > 12 오류 표시 및 is-invalid 적용
		startInput.value = '26';
		startInput.dispatchEvent(new Event('change', { bubbles: true }));
		flushSync();

		expect(startInput.classList.contains('is-invalid')).toBe(true);
		expect(endInput.classList.contains('is-invalid')).toBe(true);
		const errorEl = container.querySelector('.lumina-capture-page-error');
		expect(errorEl).not.toBeNull();
		expect(errorEl?.textContent?.trim()).toBe(
			t('sourceCapture.errors.invalidPdfPageRange', { start: 26, end: 12 }),
		);
	});

	it('대기열은 무료/유료 모두 최대 10개(PRO_MAX_CAPTURE_SOURCES)까지만 추가되고 11번째부터 차단된다', async () => {
		const plugin = createMockPlugin();
		const controller = new CaptureController(plugin);

		// 11개 볼트 문서(DOCX) 순차 추가 시도
		for (let i = 1; i <= 11; i++) {
			const docFile = Object.assign(new TFile(), {
				path: `Attachments/doc-${i}.docx`,
				name: `doc-${i}.docx`,
				basename: `doc-${i}`,
				extension: 'docx',
			});
			await controller.addVaultFile(docFile);
		}

		expect(getCaptureState().sources).toHaveLength(10);
		expect(getCaptureState().sources[9]?.vaultPath).toBe('Attachments/doc-10.docx');
	});

	it('focusedSourceId와 focusRequestToken이 전달되면 대상 카드의 복구 입력창만 자동으로 펼쳐 포커스하고, 비대상 카드는 접힌 상태를 유지한다', async () => {
		const plugin = createMockPlugin();
		const controller = new CaptureController(plugin);

		patchCaptureState({
			sources: [
				{
					id: 'yt-target',
					type: 'youtube',
					input: 'https://www.youtube.com/watch?v=target12345',
					label: 'Target Video',
					status: 'ready',
					manualText: 'Existing manual text',
					manualTextOrigin: 'manual',
					metadata: {
						title: 'Target Video',
						fallbackReason: 'no-captions',
					},
				},
				{
					id: 'yt-other',
					type: 'youtube',
					input: 'https://www.youtube.com/watch?v=other123456',
					label: 'Other Video',
					status: 'ready',
					manualText: 'Other manual text',
					manualTextOrigin: 'manual',
					metadata: {
						title: 'Other Video',
						fallbackReason: 'no-captions',
					},
				},
			],
		});

		container = document.createElement('div');
		document.body.appendChild(container);
		instance = mount(CaptureSourceQueuePane, {
			target: container,
			props: {
				plugin,
				controller,
				isBusy: false,
				isMobile: false,
				resetToken: 0,
				focusedSourceId: 'yt-target',
				focusRequestToken: 1,
				onOpenVaultPdfPicker: vi.fn(),
			},
		});

		await new Promise((resolve) => setTimeout(resolve, 0));
		flushSync();

		const targetCard = container.querySelector('[data-source-id="yt-target"]');
		const otherCard = container.querySelector('[data-source-id="yt-other"]');

		const targetTextarea = targetCard?.querySelector(
			'.lumina-capture-manual-fallback__textarea',
		) as HTMLTextAreaElement | null;
		expect(targetCard?.querySelector('.lumina-capture-recovery-resolved')).toBeNull();
		expect(targetTextarea).not.toBeNull();
		expect(document.activeElement).toBe(targetTextarea);

		expect(otherCard?.querySelector('.lumina-capture-recovery-resolved')).not.toBeNull();
		expect(otherCard?.querySelector('.lumina-capture-manual-fallback__textarea')).toBeNull();
	});

	it('외부 파일 input의 accept에 4종 문서 MIME 타입이 포함되고 확장자 없는 DOCX/PPTX/EPUB 파일도 MIME으로 대기열에 추가된다', async () => {
		const plugin = createMockPlugin();
		const controller = new CaptureController(plugin);

		container = document.createElement('div');
		document.body.appendChild(container);
		instance = mount(CaptureSourceQueuePane, {
			target: container,
			props: {
				plugin,
				controller,
				isBusy: false,
				isMobile: false,
				resetToken: 0,
				onOpenVaultPdfPicker: vi.fn(),
			},
		});
		flushSync();

		const fileInput = container.querySelector(
			'input[type="file"].lumina-capture-hidden-input',
		) as HTMLInputElement | null;
		expect(fileInput).not.toBeNull();
		const accept = fileInput?.getAttribute('accept') ?? '';
		expect(accept).toContain('application/pdf');
		expect(accept).toContain(
			'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
		);
		expect(accept).toContain(
			'application/vnd.openxmlformats-officedocument.presentationml.presentation',
		);
		expect(accept).toContain('application/epub+zip');

		await controller.addExternalFile(
			new File(['docx-bytes'], 'shared-doc', {
				type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
			}),
		);
		await controller.addExternalFile(
			new File(['pptx-bytes'], 'shared-deck', {
				type: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
			}),
		);
		await controller.addExternalFile(
			new File(['epub-bytes'], 'shared-book', {
				type: 'application/epub+zip',
			}),
		);

		const sources = getCaptureState().sources;
		expect(sources).toHaveLength(3);
		expect(sources.every((s) => s.type === 'document' && s.status === 'ready')).toBe(true);
	});

	it('isMobile=false에서는 onMount 시 클립보드 URL을 감지하고, isMobile=true에서는 자동 readText()를 호출하지 않는다', async () => {
		const origClipboardDesc = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
		const readTextSpy = vi.fn().mockResolvedValue('https://example.com/from-clipboard');
		Object.defineProperty(navigator, 'clipboard', {
			configurable: true,
			value: { readText: readTextSpy },
		});

		try {
			const plugin = createMockPlugin();
			const controller = new CaptureController(plugin);

			container = document.createElement('div');
			document.body.appendChild(container);
			instance = mount(CaptureSourceQueuePane, {
				target: container,
				props: {
					plugin,
					controller,
					isBusy: false,
					isMobile: true,
					resetToken: 0,
					onOpenVaultPdfPicker: vi.fn(),
				},
			});
			await Promise.resolve();
			flushSync();
			expect(readTextSpy).not.toHaveBeenCalled();

			await unmount(instance);
			instance = null;
			container.innerHTML = '';

			instance = mount(CaptureSourceQueuePane, {
				target: container,
				props: {
					plugin,
					controller,
					isBusy: false,
					isMobile: false,
					resetToken: 0,
					onOpenVaultPdfPicker: vi.fn(),
				},
			});
			await new Promise((resolve) => setTimeout(resolve, 0));
			flushSync();
			expect(readTextSpy).toHaveBeenCalledTimes(1);
			expect(container.querySelector('.lumina-capture-clipboard-bar')).not.toBeNull();
		} finally {
			if (origClipboardDesc) {
				Object.defineProperty(navigator, 'clipboard', origClipboardDesc);
			} else {
				delete (navigator as unknown as { clipboard?: unknown }).clipboard;
			}
		}
	});

	it('원문 열기 폴백 링크는 <a target="_blank" rel="noopener noreferrer">로 렌더링되고 isBusy일 때 클릭을 막는다', () => {
		const plugin = createMockPlugin();
		const controller = new CaptureController(plugin);

		patchCaptureState({
			sources: [
				{
					id: 'web-fallback',
					type: 'web',
					input: 'https://example.com/blocked-article',
					label: 'Blocked Article',
					status: 'needs-manual-input',
					metadata: {
						title: 'Blocked Article',
						fallbackReason: 'blocked-or-paywall',
					},
					errorMessage: 'Blocked',
				},
			],
		});

		container = document.createElement('div');
		document.body.appendChild(container);
		instance = mount(CaptureSourceQueuePane, {
			target: container,
			props: {
				plugin,
				controller,
				isBusy: false,
				isMobile: true,
				resetToken: 0,
				onOpenVaultPdfPicker: vi.fn(),
			},
		});
		flushSync();

		// blocked-or-paywall에서는 retry 칩과 pasteBody 칩 2개가 렌더링되므로 두 번째 칩으로 입력창 열기
		const chips = Array.from(
			container.querySelectorAll('.lumina-capture-recovery-chip'),
		) as HTMLButtonElement[];
		expect(chips).toHaveLength(2);
		chips[1]?.click();
		flushSync();

		const linkEl = container.querySelector('.lumina-capture-recovery-link') as HTMLAnchorElement | null;
		expect(linkEl?.tagName).toBe('A');
		expect(linkEl?.getAttribute('href')).toBe('https://example.com/blocked-article');
		expect(linkEl?.getAttribute('target')).toBe('_blank');
		expect(linkEl?.getAttribute('rel')).toBe('noopener noreferrer');
		expect(linkEl?.classList.contains('is-disabled')).toBe(false);

		const normalClick = new MouseEvent('click', { bubbles: true, cancelable: true });
		linkEl?.dispatchEvent(normalClick);
		expect(normalClick.defaultPrevented).toBe(false);

		// isBusy=true 재마운트 후 클릭 시 preventDefault 호출 확인
		void unmount(instance);
		patchCaptureState({
			sources: [
				{
					id: 'yt-no-cap',
					type: 'youtube',
					input: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
					label: 'No Captions',
					status: 'needs-manual-input',
					metadata: {
						title: 'No Captions',
						fallbackReason: 'no-captions',
					},
					errorMessage: t('sourceCapture.fallback.noCaptions'),
				},
			],
		});
		instance = mount(CaptureSourceQueuePane, {
			target: container,
			props: {
				plugin,
				controller,
				isBusy: true,
				isMobile: true,
				resetToken: 0,
				onOpenVaultPdfPicker: vi.fn(),
			},
		});
		flushSync();

		const busyLink = container.querySelector('.lumina-capture-recovery-link') as HTMLAnchorElement | null;
		expect(busyLink?.tagName).toBe('A');
		expect(busyLink?.classList.contains('is-disabled')).toBe(true);
		expect(busyLink?.getAttribute('aria-disabled')).toBe('true');
		const busyClick = new MouseEvent('click', { bubbles: true, cancelable: true });
		busyLink?.dispatchEvent(busyClick);
		expect(busyClick.defaultPrevented).toBe(true);
	});
});
