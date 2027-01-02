import { StateField, StateEffect } from '@codemirror/state';
import { EditorView, Decoration, WidgetType, ViewPlugin, ViewUpdate, keymap } from '@codemirror/view';
import { Prec } from '@codemirror/state';
import { Platform } from 'obsidian';
import type { AutocompleteHandler } from './autocompleteHandler';
import { aiEditAnnotation } from './editorAnnotations';

interface AutocompleteSuggestion {
	text: string;
	pos: number;
}

export const setSuggestion = StateEffect.define<AutocompleteSuggestion | null>();

/** 현재 표시 중인 인라인 자동완성 제안을 문서에 수락·삽입합니다. */
function acceptSuggestion(view: EditorView): boolean {
	const suggestion = view.state.field(autocompleteStateField, false);
	if (!suggestion || !suggestion.text) return false;
	view.dispatch({
		changes: { from: suggestion.pos, insert: suggestion.text },
		selection: { anchor: suggestion.pos + suggestion.text.length },
		effects: setSuggestion.of(null)
	});
	return true;
}

class GhostTextWidget extends WidgetType {
	constructor(public text: string) { super(); }
	toDOM(view: EditorView) {
		const span = createSpan({ cls: 'lumina-autocomplete-ghost', text: this.text });
		// 태블릿 가상 키보드에는 Tab 수락 키가 없으므로 고스트 텍스트 탭으로 즉시 수락할 수 있게 허용
		if (typeof Platform !== 'undefined' && Platform?.isTablet) {
			span.classList.add('is-touch-acceptable');
			span.setAttribute('role', 'button');
			span.setAttribute('tabindex', '-1');
			span.addEventListener('pointerdown', (e) => {
				if (e.isPrimary === false) return;
				e.preventDefault();
				e.stopPropagation();
				acceptSuggestion(view);
			});
		}
		return span;
	}
}

export const autocompleteStateField = StateField.define<AutocompleteSuggestion | null>({
	create() { return null; },
	update(value, tr) {
		for (const e of tr.effects) {
			if (e.is(setSuggestion)) {
				return e.value;
			}
		}
		if (tr.docChanged || tr.selection) {
			return null; // Clear suggestion on typing or moving cursor
		}
		return value;
	},
	provide: f => EditorView.decorations.from(f, val => {
		if (!val) return Decoration.none;
		return Decoration.set([
			Decoration.widget({
				widget: new GhostTextWidget(val.text),
				side: 1
			}).range(val.pos)
		]);
	})
});

export function splitFirstWord(text: string): { firstWord: string; remaining: string } {
	const match = text.match(/^\s*\S+/);
	const firstWord = match ? match[0] : text;
	const remaining = text.slice(firstWord.length);
	return { firstWord, remaining };
}

export const autocompleteKeymap = Prec.highest(keymap.of([
	{
		key: 'Tab',
		run: (view: EditorView) => acceptSuggestion(view)
	},
	{
		key: 'ArrowRight',
		run: (view: EditorView) => {
			const suggestion = view.state.field(autocompleteStateField, false);
			if (!suggestion || !suggestion.text) return false;
			if (!view.state.selection.main.empty || view.state.selection.main.head !== suggestion.pos) {
				return false;
			}

			const { firstWord, remaining } = splitFirstWord(suggestion.text);
			const nextPos = suggestion.pos + firstWord.length;

			view.dispatch({
				changes: { from: suggestion.pos, insert: firstWord },
				selection: { anchor: nextPos },
				effects: setSuggestion.of(remaining ? { text: remaining, pos: nextPos } : null)
			});
			return true;
		}
	},
	{
		key: 'Escape',
		run: (view: EditorView) => {
			const suggestion = view.state.field(autocompleteStateField, false);
			if (suggestion && suggestion.text) {
				view.dispatch({
					effects: setSuggestion.of(null)
				});
				return true;
			}
			return false;
		}
	}
]));

export const autocompletePlugin = (handler: AutocompleteHandler) => ViewPlugin.fromClass(class {
	timer: number | null = null;
	view: EditorView;
	destroyed = false;

	constructor(view: EditorView) {
		this.view = view;
	}

	update(update: ViewUpdate) {
		// 스마트폰 가상 키보드에는 Tab/ArrowRight 수락 수단이 없으므로 백그라운드 자동완성 API 호출을 생략 (태블릿은 외장 키보드 허용)
		if (typeof Platform !== 'undefined' && Platform?.isMobile && !Platform?.isTablet) {
			return;
		}
		// 한글 등 IME 조합 중에는 디바운스 타이머 발화를 억제하고 조합 완료 후 커밋에서 요청
		if (this.view.composing) {
			return;
		}
		if (update.docChanged) {
			if (this.timer) window.clearTimeout(this.timer);

			// 제안 수락(Tab / ArrowRight) 또는 AI 편집 적용으로 인한 문서 변경 시에는 불필요한 재요청 타이머를 실행하지 않음
			const hasSuggestionEffect = update.transactions.some(tr =>
				tr.effects.some(e => e.is(setSuggestion))
			);
			const isAiEdit = update.transactions.some(tr => tr.annotation(aiEditAnnotation) === true);
			if (hasSuggestionEffect || isAiEdit) {
				return;
			}

			// 텍스트 삽입 없이 삭제(Backspace/Delete)만 발생한 경우 자동완성 재요청 생략
			let hasInsertion = false;
			update.changes.iterChanges((_fromA, _toA, _fromB, _toB, inserted) => {
				if (inserted.length > 0) {
					hasInsertion = true;
				}
			});
			if (!hasInsertion) {
				return;
			}

			const waitTimeMs = handler.getWaitTimeMs();
			this.timer = window.setTimeout(() => {
				if (this.destroyed || this.view.composing) {
					return;
				}
				void (async () => {
					const pos = this.view.state.selection.main.head;
					const docVersion = this.view.state.doc;

					const contextLength = handler.getContextLength();
					const startOffset = Math.max(0, pos - contextLength);
					const contextText = docVersion.sliceString(startOffset, pos);
					const suffixEnd = Math.min(docVersion.length, pos + 300);
					const suffixText = docVersion.sliceString(pos, suffixEnd);

					const suggestion = await handler.fetchSuggestion(contextText, suffixText);

					if (
						suggestion &&
						!this.destroyed &&
						!this.view.composing &&
						this.view.state.doc === docVersion &&
						this.view.state.selection.main.head === pos
					) {
						this.view.dispatch({
							effects: setSuggestion.of({ text: suggestion, pos })
						});
					}
				})();
			}, waitTimeMs);
		}
	}

	destroy() {
		this.destroyed = true;
		if (this.timer) window.clearTimeout(this.timer);
	}
});

export function buildInlineAutocompleteExtension(handler: AutocompleteHandler) {
	return [
		autocompleteStateField,
		autocompleteKeymap,
		autocompletePlugin(handler)
	];
}
