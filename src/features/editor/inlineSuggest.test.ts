import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { Editor, EditorSuggestContext, MarkdownView, TFile } from 'obsidian';

const noticeCalls: string[] = [];

vi.mock('obsidian', () => ({
	Platform: { isMobile: false, isTablet: false, isDesktop: true },
	TFile: class TFile {},
	MarkdownView: class MarkdownView {},
	Notice: class Notice {
		constructor(message: string) {
			noticeCalls.push(message);
		}
	},
	EditorSuggest: class EditorSuggest {
		app: unknown;
		constructor(app: unknown) {
			this.app = app;
		}
	},
}));

const mockOpenPromptBar = vi.fn();
vi.mock('./promptBarExtension', () => ({
	openPromptBar: (...args: unknown[]) => mockOpenPromptBar(...args),
}));

import { DEFAULT_SETTINGS } from '../../core/settings/defaultSettings';
import { resetEntitlementState, setReleasedFeatures } from '../../core/store/entitlementStore';
import { InlineAISuggest } from './inlineSuggest';
import type LuminaPlugin from '../../main';
import type { QuickAction } from '../../shared/types/settings.types';

function createPlugin(overrides?: { configured?: boolean; trigger?: string; quickActions?: QuickAction[] }): LuminaPlugin {
	const settings = JSON.parse(JSON.stringify(DEFAULT_SETTINGS)) as LuminaPlugin['settings'];
	settings.chat.inlineTrigger = overrides?.trigger ?? '/ai';
	if (overrides?.quickActions) {
		settings.chat.quickActions = overrides.quickActions;
	}
	if (overrides?.configured !== false) {
		settings.connections.providers = [
			{
				id: 'p1',
				type: 'openai',
				credential: 'sk-test',
				availableModels: ['gpt-4o-mini'],
				isVerified: true,
			},
		];
		settings.connections.quickActionProviderId = 'p1';
		settings.connections.quickActionModelId = 'gpt-4o-mini';
	} else {
		settings.connections.quickActionProviderId = '';
		settings.connections.quickActionModelId = '';
	}

	const activeView = { file: { path: 'Note.md' } as TFile } as unknown as MarkdownView;
	return {
		manifest: { id: 'lumina' },
		settings,
		app: {
			workspace: {
				getActiveViewOfType: vi.fn(() => activeView),
			},
			setting: {
				open: vi.fn(),
				openTabById: vi.fn(),
			},
		},
		quickActionHandler: {
			executeAction: vi.fn().mockResolvedValue(undefined),
		},
	} as unknown as LuminaPlugin;
}

describe('InlineAISuggest', () => {
	beforeEach(() => {
		noticeCalls.length = 0;
		mockOpenPromptBar.mockReset();
		resetEntitlementState();
		setReleasedFeatures([]);
	});

	afterEach(() => {
		vi.restoreAllMocks();
	});

	it('onTrigger가 기본 /ai 트리거, 쿼리 필터, 커스텀 트리거 및 미일치를 정확히 감지한다', () => {
		const plugin = createPlugin();
		const suggest = new InlineAISuggest(plugin);
		const file = {} as TFile;

		const mockEditor = (lineText: string) =>
			({ getLine: () => lineText }) as unknown as Editor;

		// 기본 /ai 끝
		expect(suggest.onTrigger({ line: 0, ch: 9 }, mockEditor('Hello /ai'), file)).toEqual({
			start: { line: 0, ch: 6 },
			end: { line: 0, ch: 9 },
			query: '',
		});

		// /ai 뒤 필터 쿼리
		expect(suggest.onTrigger({ line: 0, ch: 12 }, mockEditor('Hello /ai 요약'), file)).toEqual({
			start: { line: 0, ch: 6 },
			end: { line: 0, ch: 12 },
			query: ' 요약',
		});

		// 미일치
		expect(suggest.onTrigger({ line: 0, ch: 11 }, mockEditor('Plain text.'), file)).toBeNull();

		// 커스텀 트리거
		plugin.settings.chat.inlineTrigger = ';;';
		expect(suggest.onTrigger({ line: 0, ch: 6 }, mockEditor('Test;;'), file)).toEqual({
			start: { line: 0, ch: 4 },
			end: { line: 0, ch: 6 },
			query: '',
		});
	});

	it('getSuggestions가 미설정 시 __unconfigured__를, 설정 시 promptBarAction과 필터링된 quickActions를 반환한다', () => {
		const unconfigured = new InlineAISuggest(createPlugin({ configured: false }));
		const unconfRes = unconfigured.getSuggestions({ query: '' } as EditorSuggestContext);
		expect(unconfRes.map((a) => a.id)).toEqual(['__unconfigured__']);

		const plugin = createPlugin({
			quickActions: [
				{ id: 'qa-sum', name: '요약하기', prompt: '요약', actionType: 'append' },
				{ id: 'qa-tr', name: '번역하기', prompt: '번역', actionType: 'replace' },
			],
		});
		const configured = new InlineAISuggest(plugin);

		const allRes = configured.getSuggestions({ query: '' } as EditorSuggestContext);
		expect(allRes.map((a) => a.id)).toEqual(['__prompt_bar__', 'qa-sum', 'qa-tr']);

		const filteredRes = configured.getSuggestions({ query: '번역' } as EditorSuggestContext);
		expect(filteredRes.map((a) => a.id)).toEqual(['qa-tr', '__prompt_bar__']);
		expect(filteredRes[1].prompt).toBe('번역');
	});

	it('renderSuggestion이 액션 타입별 라벨 DOM을 생성한다', () => {
		const suggest = new InlineAISuggest(createPlugin());

		const pbEl = document.createElement('div');
		suggest.renderSuggestion({ id: '__prompt_bar__', name: 'Prompt Bar', prompt: '다듬기', actionType: 'replace' }, pbEl);
		expect(pbEl.textContent).toContain('다듬기');

		const unconfEl = document.createElement('div');
		suggest.renderSuggestion({ id: '__unconfigured__', name: 'Not configured', prompt: '', actionType: 'replace' }, unconfEl);
		expect(unconfEl.querySelector('.lumina-inline-suggest-name')?.textContent).toContain('Not configured');
		expect(unconfEl.querySelector('.lumina-inline-suggest-type')).not.toBeNull();

		const qaEl = document.createElement('div');
		suggest.renderSuggestion({ id: 'qa-1', name: '요약하기', prompt: 'p', actionType: 'append' }, qaEl);
		expect(qaEl.querySelector('.lumina-inline-suggest-name')?.textContent).toContain('요약하기');
		expect(qaEl.querySelector('.lumina-inline-suggest-type')).not.toBeNull();
	});

	it('selectSuggestion이 빈 줄 중단, 같은 줄 자동 선택, PromptBar 오픈 및 QuickAction 실행을 처리한다', () => {
		const plugin = createPlugin();
		const suggest = new InlineAISuggest(plugin);

		// 1. 빈 줄 -> Notice 후 중단
		const emptyEditor = {
			focus: vi.fn(),
			replaceRange: vi.fn(),
			getLine: vi.fn(() => '   '),
			getSelection: vi.fn(() => ''),
			setSelection: vi.fn(),
		} as unknown as Editor;
		(suggest as unknown as { context: unknown }).context = {
			editor: emptyEditor,
			start: { line: 0, ch: 0 },
			end: { line: 0, ch: 3 },
		};
		suggest.selectSuggestion({ id: 'qa-1', name: '요약', prompt: 'p', actionType: 'append' }, new MouseEvent('click'));
		expect(emptyEditor.replaceRange).toHaveBeenCalledWith('', { line: 0, ch: 0 }, { line: 0, ch: 3 });
		expect(noticeCalls.length).toBe(1);
		expect(plugin.quickActionHandler.executeAction).not.toHaveBeenCalled();

		// 2. 선택 없고 텍스트가 있는 줄 -> 해당 줄 전체 선택 후 __prompt_bar__ 오픈
		const lineEditor = {
			focus: vi.fn(),
			replaceRange: vi.fn(),
			getLine: vi.fn(() => '문단 내용입니다.'),
			getSelection: vi.fn(() => ''),
			setSelection: vi.fn(),
		} as unknown as Editor;
		(suggest as unknown as { context: unknown }).context = {
			editor: lineEditor,
			start: { line: 2, ch: 9 },
			end: { line: 2, ch: 12 },
		};
		suggest.selectSuggestion({ id: '__prompt_bar__', name: 'Prompt', prompt: '고쳐줘', actionType: 'replace' }, new MouseEvent('click'));
		expect(lineEditor.setSelection).toHaveBeenCalledWith({ line: 2, ch: 0 }, { line: 2, ch: 9 });
		expect(mockOpenPromptBar).toHaveBeenCalledWith(plugin, lineEditor, expect.anything(), '고쳐줘');

		// 3. 일반 QuickAction 실행
		const qaAction: QuickAction = { id: 'qa-1', name: '요약', prompt: '요약해줘', actionType: 'append' };
		suggest.selectSuggestion(qaAction, new MouseEvent('click'));
		expect(plugin.quickActionHandler.executeAction).toHaveBeenCalledWith(qaAction, lineEditor, expect.anything());
	});

	it('source-capture 활성 시 /ai 제안에 노출되고 빈 줄/URL 줄 모두 cursor-insert 모드로 모달을 연다', async () => {
		setReleasedFeatures(['source-capture']);
		const openCaptureModal = vi.fn();
		const ensureSourceCaptureManager = vi.fn().mockResolvedValue({ openCaptureModal });

		const unconfPlugin = createPlugin({ configured: false });
		(unconfPlugin as unknown as { ensureSourceCaptureManager: unknown }).ensureSourceCaptureManager =
			ensureSourceCaptureManager;
		const unconfSuggest = new InlineAISuggest(unconfPlugin);

		// 미설정 상태에서도 노출 + 영문 키워드 필터링 동작
		expect(unconfSuggest.getSuggestions({ query: '' } as EditorSuggestContext).map((a) => a.id)).toEqual([
			'__source_capture__',
			'__unconfigured__',
		]);
		expect(
			unconfSuggest.getSuggestions({ query: 'youtube' } as EditorSuggestContext).map((a) => a.id),
		).toEqual(['__source_capture__', '__unconfigured__']);

		// 렌더링 확인
		const scEl = document.createElement('div');
		unconfSuggest.renderSuggestion(
			{ id: '__source_capture__', name: 'Source to Note', prompt: '', actionType: 'append' },
			scEl,
		);
		expect(scEl.textContent).toContain('📥');

		// 1) 빈 줄에서도 Notice 없이 cursor-insert 모드로 모달 오픈
		const emptyEditor = {
			focus: vi.fn(),
			replaceRange: vi.fn(),
			getLine: vi.fn(() => '   '),
		} as unknown as Editor;
		(unconfSuggest as unknown as { context: unknown }).context = {
			editor: emptyEditor,
			start: { line: 0, ch: 0 },
			end: { line: 0, ch: 3 },
		};
		unconfSuggest.selectSuggestion(
			{ id: '__source_capture__', name: 'Source to Note', prompt: '', actionType: 'append' },
			new MouseEvent('click'),
		);
		await Promise.resolve();
		await Promise.resolve();
		expect(noticeCalls).toHaveLength(0);
		expect(openCaptureModal).toHaveBeenCalledWith({
			initialUrl: undefined,
			defaultOutputMode: 'cursor-insert',
		});

		// 2) 현재 줄에 URL이 있으면 initialUrl과 함께 cursor-insert 전달
		openCaptureModal.mockClear();
		const urlEditor = {
			focus: vi.fn(),
			replaceRange: vi.fn(),
			getLine: vi.fn(() => '참고 https://example.com/post '),
		} as unknown as Editor;
		(unconfSuggest as unknown as { context: unknown }).context = {
			editor: urlEditor,
			start: { line: 1, ch: 28 },
			end: { line: 1, ch: 31 },
		};
		unconfSuggest.selectSuggestion(
			{ id: '__source_capture__', name: 'Source to Note', prompt: '', actionType: 'append' },
			new MouseEvent('click'),
		);
		await Promise.resolve();
		await Promise.resolve();
		expect(openCaptureModal).toHaveBeenCalledWith({
			initialUrl: 'https://example.com/post',
			defaultOutputMode: 'cursor-insert',
		});
	});
});
