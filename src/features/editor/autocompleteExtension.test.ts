import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { EditorState } from '@codemirror/state';
import { EditorView, runScopeHandlers } from '@codemirror/view';
import { Platform } from 'obsidian';
import {
	autocompleteKeymap,
	autocompleteStateField,
	buildInlineAutocompleteExtension,
	setSuggestion,
} from './autocompleteExtension';
import type { AutocompleteHandler } from './autocompleteHandler';
import { aiEditAnnotation } from './editorAnnotations';

function createMockHandler(overrides?: Partial<AutocompleteHandler>): AutocompleteHandler {
	return {
		getContextLength: () => 500,
		getWaitTimeMs: () => 150,
		fetchSuggestion: vi.fn().mockResolvedValue(' ghost continuation'),
		...overrides,
	} as unknown as AutocompleteHandler;
}

describe('autocompleteExtension', () => {
	let parent: HTMLDivElement;
	let view: EditorView | null = null;

	beforeEach(() => {
		parent = document.createElement('div');
		document.body.appendChild(parent);
	});

	afterEach(() => {
		view?.destroy();
		view = null;
		parent.remove();
		vi.useRealTimers();
		vi.restoreAllMocks();
	});

	it('GhostTextWidget을 .lumina-autocomplete-ghost로 렌더링하고 Tab 수락 시 문서에 삽입 후 해제한다', () => {
		view = new EditorView({
			state: EditorState.create({
				doc: 'Hello',
				selection: { anchor: 5 },
				extensions: [autocompleteStateField, autocompleteKeymap],
			}),
			parent,
		});

		view.dispatch({ effects: setSuggestion.of({ text: ' world!', pos: 5 }) });
		const ghost = view.dom.querySelector('.lumina-autocomplete-ghost');
		expect(ghost).not.toBeNull();
		expect(ghost?.textContent).toBe(' world!');

		const handled = runScopeHandlers(
			view,
			new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true }),
			'editor',
		);
		expect(handled).toBe(true);
		expect(view.state.doc.toString()).toBe('Hello world!');
		expect(view.state.selection.main.head).toBe(12);
		expect(view.state.field(autocompleteStateField)).toBeNull();
		expect(view.dom.querySelector('.lumina-autocomplete-ghost')).toBeNull();
	});

	it('ArrowRight로 단어별 부분 수락 후 마지막 단어 수락 시 제안을 완전히 해제한다', () => {
		view = new EditorView({
			state: EditorState.create({
				doc: 'Start',
				selection: { anchor: 5 },
				extensions: [autocompleteStateField, autocompleteKeymap],
			}),
			parent,
		});

		view.dispatch({ effects: setSuggestion.of({ text: ' alpha beta', pos: 5 }) });

		const firstHandled = runScopeHandlers(
			view,
			new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true }),
			'editor',
		);
		expect(firstHandled).toBe(true);
		expect(view.state.doc.toString()).toBe('Start alpha');
		expect(view.state.field(autocompleteStateField)).toEqual({ text: ' beta', pos: 11 });
		expect(view.dom.querySelector('.lumina-autocomplete-ghost')?.textContent).toBe(' beta');

		const secondHandled = runScopeHandlers(
			view,
			new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true }),
			'editor',
		);
		expect(secondHandled).toBe(true);
		expect(view.state.doc.toString()).toBe('Start alpha beta');
		expect(view.state.field(autocompleteStateField)).toBeNull();
		expect(view.dom.querySelector('.lumina-autocomplete-ghost')).toBeNull();
	});

	it('Escape 취소 시 문서를 변경하지 않고 고스트 텍스트만 제거한다', () => {
		view = new EditorView({
			state: EditorState.create({
				doc: 'Note body',
				selection: { anchor: 9 },
				extensions: [autocompleteStateField, autocompleteKeymap],
			}),
			parent,
		});

		view.dispatch({ effects: setSuggestion.of({ text: ' more', pos: 9 }) });
		expect(view.dom.querySelector('.lumina-autocomplete-ghost')).not.toBeNull();

		const handled = runScopeHandlers(
			view,
			new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }),
			'editor',
		);
		expect(handled).toBe(true);
		expect(view.state.doc.toString()).toBe('Note body');
		expect(view.state.field(autocompleteStateField)).toBeNull();
		expect(view.dom.querySelector('.lumina-autocomplete-ghost')).toBeNull();
	});

	it('문서 변경 또는 커서 이동 시 기존 고스트 텍스트를 자동으로 제거한다', () => {
		view = new EditorView({
			state: EditorState.create({
				doc: 'Hello world',
				selection: { anchor: 11 },
				extensions: [autocompleteStateField, autocompleteKeymap],
			}),
			parent,
		});

		view.dispatch({ effects: setSuggestion.of({ text: ' next', pos: 11 }) });
		expect(view.state.field(autocompleteStateField)).not.toBeNull();

		// 커서 이동
		view.dispatch({ selection: { anchor: 5 } });
		expect(view.state.field(autocompleteStateField)).toBeNull();

		// 재설정 후 문서 변경
		view.dispatch({ effects: setSuggestion.of({ text: '!', pos: 5 }) });
		view.dispatch({ changes: { from: 5, to: 5, insert: ',' } });
		expect(view.state.field(autocompleteStateField)).toBeNull();
	});

	it('비동기 fetchSuggestion 응답 전 view.destroy()가 호출되면 예외 없이 무시한다', async () => {
		vi.useFakeTimers();
		let resolveFetch!: (val: string | null) => void;
		const handler = createMockHandler({
			fetchSuggestion: vi.fn().mockImplementation(
				() => new Promise<string | null>((resolve) => { resolveFetch = resolve; }),
			),
		});

		view = new EditorView({
			state: EditorState.create({
				doc: 'Hello',
				selection: { anchor: 5 },
				extensions: [buildInlineAutocompleteExtension(handler)],
			}),
			parent,
		});

		view.dispatch({ changes: { from: 5, to: 5, insert: '!' }, selection: { anchor: 6 } });
		vi.advanceTimersByTime(200);
		expect(handler.fetchSuggestion).toHaveBeenCalledTimes(1);

		const destroyedView = view;
		const dispatchSpy = vi.spyOn(view, 'dispatch');
		view.destroy();
		view = null;

		resolveFetch(' late text');
		await Promise.resolve();
		await Promise.resolve();
		// 파괴된 뷰에는 dispatch가 호출되지 않고 상태도 비어 있어야 함
		expect(dispatchSpy).not.toHaveBeenCalled();
		expect(destroyedView.state.field(autocompleteStateField)).toBeNull();
	});

	it('비동기 fetchSuggestion 응답 전 문서 내용이 변경되면 stale suggestion을 적용하지 않는다', async () => {
		vi.useFakeTimers();
		let resolveFetch!: (val: string | null) => void;
		const handler = createMockHandler({
			fetchSuggestion: vi.fn().mockImplementation(
				() => new Promise<string | null>((resolve) => { resolveFetch = resolve; }),
			),
		});

		view = new EditorView({
			state: EditorState.create({
				doc: 'Hello',
				selection: { anchor: 5 },
				extensions: [buildInlineAutocompleteExtension(handler)],
			}),
			parent,
		});

		view.dispatch({ changes: { from: 5, to: 5, insert: '!' }, selection: { anchor: 6 } });
		vi.advanceTimersByTime(200);

		// 같은 커서 위치(anchor 6)를 유지한 채 문서 내용을 앞부분에서 수정-삭제해 doc 버전 변경
		view.dispatch({
			changes: { from: 0, to: 1, insert: 'h' },
			selection: { anchor: 6 },
		});

		resolveFetch(' stale continuation');
		await Promise.resolve();
		await Promise.resolve();

		expect(view.state.field(autocompleteStateField)).toBeNull();
	});

	it('Tab 수락 또는 aiEditAnnotation 트랜잭션에서는 재요청 타이머를 실행하지 않는다', () => {
		vi.useFakeTimers();
		const handler = createMockHandler();
		view = new EditorView({
			state: EditorState.create({
				doc: 'Hello',
				selection: { anchor: 5 },
				extensions: [buildInlineAutocompleteExtension(handler)],
			}),
			parent,
		});

		// 1. Tab 수락
		view.dispatch({ effects: setSuggestion.of({ text: ' world', pos: 5 }) });
		runScopeHandlers(
			view,
			new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true }),
			'editor',
		);
		vi.advanceTimersByTime(500);
		expect(handler.fetchSuggestion).not.toHaveBeenCalled();

		// 2. aiEditAnnotation 편집
		view.dispatch({
			changes: { from: 11, to: 11, insert: ' AI' },
			annotations: aiEditAnnotation.of(true),
		});
		vi.advanceTimersByTime(500);
		expect(handler.fetchSuggestion).not.toHaveBeenCalled();
	});

	it('태블릿에서는 고스트 텍스트에 is-touch-acceptable이 붙고 pointerdown으로 즉시 수락된다', () => {
		const origIsTablet = (Platform as { isTablet?: boolean }).isTablet;
		(Platform as { isTablet?: boolean }).isTablet = true;
		try {
			view = new EditorView({
				state: EditorState.create({
					doc: 'Hello',
					selection: { anchor: 5 },
					extensions: [autocompleteStateField, autocompleteKeymap],
				}),
				parent,
			});

			view.dispatch({ effects: setSuggestion.of({ text: ' tablet', pos: 5 }) });
			const ghost = view.dom.querySelector('.lumina-autocomplete-ghost');
			expect(ghost).not.toBeNull();
			expect(ghost?.classList.contains('is-touch-acceptable')).toBe(true);
			expect(ghost?.getAttribute('role')).toBe('button');

			ghost?.dispatchEvent(new Event('pointerdown', { bubbles: true, cancelable: true }));
			expect(view.state.doc.toString()).toBe('Hello tablet');
			expect(view.state.field(autocompleteStateField)).toBeNull();
		} finally {
			(Platform as { isTablet?: boolean }).isTablet = origIsTablet;
		}
	});

	it('데스크탑에서는 고스트 텍스트에 is-touch-acceptable이 없고 pointerdown으로 수락되지 않는다', () => {
		const origIsTablet = (Platform as { isTablet?: boolean }).isTablet;
		(Platform as { isTablet?: boolean }).isTablet = false;
		try {
			view = new EditorView({
				state: EditorState.create({
					doc: 'Hello',
					selection: { anchor: 5 },
					extensions: [autocompleteStateField, autocompleteKeymap],
				}),
				parent,
			});

			view.dispatch({ effects: setSuggestion.of({ text: ' desktop', pos: 5 }) });
			const ghost = view.dom.querySelector('.lumina-autocomplete-ghost');
			expect(ghost).not.toBeNull();
			expect(ghost?.classList.contains('is-touch-acceptable')).toBe(false);

			ghost?.dispatchEvent(new Event('pointerdown', { bubbles: true, cancelable: true }));
			expect(view.state.doc.toString()).toBe('Hello');
			expect(view.state.field(autocompleteStateField)).not.toBeNull();
		} finally {
			(Platform as { isTablet?: boolean }).isTablet = origIsTablet;
		}
	});
});
