import { StateField, StateEffect, RangeSetBuilder } from '@codemirror/state';
import { EditorView, Decoration, WidgetType, ViewPlugin, ViewUpdate, showPanel, type Panel } from '@codemirror/view';
import type { DecorationSet } from '@codemirror/view';
import { editorInfoField, MarkdownView } from 'obsidian';
import type { App } from 'obsidian';
import { approvalStore, approvalManager, type ApprovalRequest, type ApprovalState } from '../../core/store/approvalStore';
import { get } from 'svelte/store';
import { t } from '../../shared/locales/helpers';
import { debugLogger } from '../../shared/debugLogger';
import { normalizeError } from '../../shared/utils/errorUtils';
import { computeInlineDiff, splitDiffLines, type InlineSegment, type MergedLine } from '../../shared/utils/inlineDiff';

export const setDiffs = StateEffect.define<ApprovalRequest | null>();

class DiffAddedWidget extends WidgetType {
	constructor(
		public text: string,
		public inlineLines?: (InlineSegment[] | null)[],
		/** 삭제 줄에 인라인으로 병합되어 이 위젯에서는 숨길 줄 인덱스 */
		public skipLines?: Set<number>,
	) { super(); }
	toDOM() {
		const div = createDiv({ cls: 'lumina-diff-added-widget' });

		// Remove trailing newline for visual neatness
		const display = this.text.replace(/\r?\n$/, '');

		const lines = display.split(/\r?\n/);
		lines.forEach((line, idx) => {
			if (this.skipLines?.has(idx)) return;
			const lineEl = div.createDiv({ cls: 'lumina-diff-added-line' });
			lineEl.appendChild(document.createTextNode('+ '));
			const segments = this.inlineLines?.[idx];
			if (segments && segments.length > 0) {
				for (const seg of segments) {
					if (seg.changed) {
						lineEl.createSpan({ cls: 'lumina-diff-inline-added', text: seg.text });
					} else {
						lineEl.appendChild(document.createTextNode(seg.text));
					}
				}
			} else {
				lineEl.appendChild(document.createTextNode(line));
			}
		});
		return div;
	}
}

/**
 * 모바일 탭 시 에디터 포커스 이동 및 가상 키보드 팝업을 방지하기 위해
 * 버튼의 pointerdown/mousedown 기본 동작과 이벤트 전파를 차단합니다.
 */
function preventEditorFocusOnPress(el: HTMLElement): void {
	const handler = (e: Event) => {
		e.preventDefault();
		e.stopPropagation();
	};
	el.addEventListener('pointerdown', handler);
	el.addEventListener('mousedown', handler);
}

/**
 * Per-chunk Accept/Reject buttons shown inline in the editor,
 * so users can review diffs and decide without switching to chat.
 */
class DiffActionWidget extends WidgetType {
	constructor(public requestId: string, public chunkId: string) { super(); }
	ignoreEvent(): boolean {
		return true;
	}
	toDOM() {
		const div = createDiv({ cls: 'lumina-diff-action-widget' });
		preventEditorFocusOnPress(div);
		
		const rejectBtn = div.createEl('button', {
			cls: 'lumina-diff-btn reject',
			text: `✕ ${t('common.reject')}`,
		});
		preventEditorFocusOnPress(rejectBtn);
		rejectBtn.onclick = () => approvalManager.rejectChunk(this.requestId, this.chunkId);
		
		const acceptBtn = div.createEl('button', {
			cls: 'lumina-diff-btn accept',
			text: `✓ ${t('uiMessages.actionApproval.accept')}`,
		});
		preventEditorFocusOnPress(acceptBtn);
		acceptBtn.onclick = () => approvalManager.acceptChunk(this.requestId, this.chunkId);
		
		return div;
	}
}

/**
 * 에디터 상단 고정 패널(showPanel)에 렌더링되는 모두 수락/모두 거부 배너 DOM을 생성합니다.
 * 긴 문서 하단 편집 시에도 항상 노출되며, 표 변경 시 소스 모드 전환 안내를 포함합니다.
 */
function buildDiffBannerDom(
	request: ApprovalRequest,
	view: EditorView,
): HTMLElement {
	const hasTableChanges = Boolean(request.chunks.some((c) => c.isTable));
	const editorInfo = view.state.field(editorInfoField, false) as
		| { app?: App; file?: { path: string } }
		| null
		| undefined;
	const app = editorInfo?.app;
	const filePath = request.filePath;

	const div = createDiv({ cls: 'lumina-diff-banner' });
	preventEditorFocusOnPress(div);

	const rejectBtn = div.createEl('button', {
		cls: 'lumina-diff-banner-btn reject',
		text: t('uiMessages.actionApproval.rejectAll'),
	});
	preventEditorFocusOnPress(rejectBtn);
	rejectBtn.onclick = () => approvalManager.rejectAll(request.id);

	const acceptBtn = div.createEl('button', {
		cls: 'lumina-diff-banner-btn accept',
		text: t('uiMessages.actionApproval.acceptAll'),
	});
	preventEditorFocusOnPress(acceptBtn);
	acceptBtn.onclick = () => approvalManager.acceptAll(request.id);

	const isSourceMode = Boolean(
		view.dom?.closest?.('.markdown-source-view') && !view.dom.closest('.is-live-preview'),
	);

	if (hasTableChanges && !isSourceMode) {
		const notice = div.createDiv({ cls: 'lumina-diff-banner-table-notice' });
		notice.createSpan({
			cls: 'lumina-diff-banner-table-text',
			text: t('uiMessages.actionApproval.tableNotice') || '📊 Table modifications detected.',
		});
		if (app) {
			const switchBtn = notice.createEl('button', {
				cls: 'lumina-diff-banner-btn source-mode',
				text: t('uiMessages.actionApproval.switchToSourceMode') || 'Switch to Source Mode',
			});
			preventEditorFocusOnPress(switchBtn);
			switchBtn.onclick = (e) => {
				e.preventDefault();
				e.stopPropagation();
				const activeView = app.workspace.getActiveViewOfType(MarkdownView);
				const leaves = app.workspace.getLeavesOfType('markdown') ?? [];
				for (const leaf of leaves) {
					const mdView = leaf.view as MarkdownView;
					if (mdView.file?.path === filePath || (activeView && mdView === activeView)) {
						const state = mdView.getState();
						state.mode = 'source';
						state.source = true;
						void mdView.setState(state, { history: false });
						break;
					}
				}
			};
		}
	}

	return div;
}

/** CM6 상단 고정 배너 패널 생성기 */
function buildDiffBannerPanel(view: EditorView, request: ApprovalRequest): Panel {
	return {
		top: true,
		dom: buildDiffBannerDom(request, view),
	};
}

const removedLineDeco = Decoration.line({ class: 'lumina-diff-removed-line' });
const mergedLineDeco = Decoration.line({ class: 'lumina-diff-merged-line' });
const removedInlineDeco = Decoration.mark({ class: 'lumina-diff-inline-removed' });

/** 병합된 줄에서 삭제 단어 바로 뒤에 추가 단어를 인라인으로 보여주는 위젯 */
class DiffInlineAddedWidget extends WidgetType {
	constructor(public text: string) { super(); }
	eq(other: DiffInlineAddedWidget) { return other.text === this.text; }
	toDOM() {
		return createSpan({ cls: 'lumina-diff-inline-added', text: this.text });
	}
}

interface InlineMaps {
	/** 변경 인덱스별 줄 단위 인라인 세그먼트 */
	segments: Map<number, (InlineSegment[] | null)[]>;
	/** 삭제 변경 인덱스별 병합 가능한 줄 쌍 */
	merged: Map<number, MergedLine[]>;
}

/**
 * 연속된 삭제/추가 블록 쌍에 대해 줄별 인라인 diff 세그먼트와 병합 줄 정보를 미리 계산합니다.
 */
function buildInlineMap(allChanges: ApprovalRequest['allChanges']): InlineMaps {
	const segments = new Map<number, (InlineSegment[] | null)[]>();
	const merged = new Map<number, MergedLine[]>();
	for (let i = 0; i < allChanges.length - 1; i++) {
		if (allChanges[i].removed && allChanges[i + 1].added) {
			const inline = computeInlineDiff(allChanges[i].value, allChanges[i + 1].value);
			segments.set(i, inline.removed);
			segments.set(i + 1, inline.added);
			if (inline.merged.length > 0) {
				merged.set(i, inline.merged);
			}
		}
	}
	return { segments, merged };
}

export const diffDecorationField = StateField.define<DecorationSet>({
	create() { return Decoration.none; },
	update(decos, tr) {
		let newDecos = decos.map(tr.changes);

		for (const e of tr.effects) {
			if (e.is(setDiffs)) {
				if (!e.value) return Decoration.none;

				const request = e.value;
				const builder = new RangeSetBuilder<Decoration>();
				const doc = tr.state.doc;

				let docLine = 1;
				const processedChunks = new Set<string>();
				const inlineMaps = buildInlineMap(request.allChanges);
				/** 추가 변경 인덱스별로 삭제 줄에 병합 완료된 추가 줄 인덱스 */
				const mergedAddedLines = new Map<number, Set<number>>();

				try {
					for (let changeIdx = 0; changeIdx < request.allChanges.length; changeIdx++) {
						const change = request.allChanges[changeIdx];
						const lines = change.value.split('\n');
						const numLines = change.count !== undefined
							? change.count
							: (change.value.endsWith('\n') ? lines.length - 1 : lines.length);

						if (change.chunkId && !processedChunks.has(change.chunkId)) {
							const chunk = request.chunks.find(c => c.id === change.chunkId);
							if (chunk && chunk.status === 'pending') {
								// Place action widget before the change block
								const targetLine = Math.min(doc.lines, Math.max(1, docLine));
								const pos = doc.line(targetLine).from;
								builder.add(pos, pos, Decoration.widget({
									widget: new DiffActionWidget(request.id, change.chunkId),
									block: true,
									side: -2
								}));
							}
							processedChunks.add(change.chunkId);
						}

						if (change.removed) {
							const chunk = change.chunkId ? request.chunks.find(c => c.id === change.chunkId) : null;
							const shouldShow = !chunk || chunk.status === 'pending';
							const inlineLines = inlineMaps.segments.get(changeIdx);
							const expectedLines = inlineLines ? splitDiffLines(change.value) : null;
							const mergedByRemoved = new Map<number, MergedLine>();
							for (const m of inlineMaps.merged.get(changeIdx) ?? []) {
								mergedByRemoved.set(m.removedIdx, m);
							}

							if (shouldShow) {
								for (let i = 0; i < numLines; i++) {
									const lineIdx = docLine + i;
									if (lineIdx <= doc.lines) {
										const lineObj = doc.line(lineIdx);

										// 짝이 맞는 삭제/추가 줄은 한 줄로 병합: 삭제 단어에 취소선, 추가 단어는 바로 뒤에 인라인 표시
										const mergedLine = mergedByRemoved.get(i);
										if (mergedLine && expectedLines && lineObj.text === expectedLines[i]) {
											builder.add(lineObj.from, lineObj.from, mergedLineDeco);

											const inlineDecos: Array<{ from: number; to: number; deco: Decoration }> = [];
											let offset = 0;
											for (const seg of mergedLine.segments) {
												const segFrom = lineObj.from + offset;
												if (seg.kind === 'added') {
													inlineDecos.push({
														from: segFrom,
														to: segFrom,
														deco: Decoration.widget({ widget: new DiffInlineAddedWidget(seg.text), side: 1 }),
													});
												} else {
													if (seg.kind === 'removed' && seg.text.length > 0) {
														inlineDecos.push({ from: segFrom, to: segFrom + seg.text.length, deco: removedInlineDeco });
													}
													offset += seg.text.length;
												}
											}
											// RangeSetBuilder는 from, startSide 순 정렬이 필요하다
											inlineDecos.sort((a, b) => a.from - b.from || a.deco.startSide - b.deco.startSide);
											for (const item of inlineDecos) {
												builder.add(item.from, item.to, item.deco);
											}

											const applied = mergedAddedLines.get(changeIdx + 1) ?? new Set<number>();
											applied.add(mergedLine.addedIdx);
											mergedAddedLines.set(changeIdx + 1, applied);
											continue;
										}

										builder.add(lineObj.from, lineObj.from, removedLineDeco);

										const segments = inlineLines?.[i];
										if (segments && expectedLines && lineObj.text === expectedLines[i]) {
											let offset = 0;
											for (const seg of segments) {
												const segLen = seg.text.length;
												if (seg.changed && segLen > 0) {
													const markFrom = Math.min(lineObj.to, lineObj.from + offset);
													const markTo = Math.min(lineObj.to, lineObj.from + offset + segLen);
													if (markFrom < markTo) {
														builder.add(markFrom, markTo, removedInlineDeco);
													}
												}
												offset += segLen;
											}
										}
									} else if (lineIdx === doc.lines + 1 && numLines === 1) {
										// Fallback for EOF boundary edge case
										const lineObj = doc.line(doc.lines);
										builder.add(lineObj.from, lineObj.from, removedLineDeco);
									}
								}
							}
							docLine += numLines;
						} else if (change.added) {
							const chunk = request.chunks.find(c => c.id === change.chunkId);
							if (chunk && chunk.status === 'pending') {
								const skipLines = mergedAddedLines.get(changeIdx);
								const addedLineCount = splitDiffLines(change.value).length;
								// 모든 줄이 삭제 줄에 병합되었다면 별도 추가 위젯은 생략
								if (!skipLines || skipLines.size < addedLineCount) {
									const targetLine = Math.min(doc.lines, Math.max(1, docLine));
									const pos = docLine <= doc.lines ? doc.line(targetLine).from : doc.length;
									builder.add(pos, pos, Decoration.widget({
										widget: new DiffAddedWidget(change.value, inlineMaps.segments.get(changeIdx), skipLines),
										block: true,
										side: -1
									}));
								}
							}
						} else {
							docLine += numLines;
						}
					}

					newDecos = builder.finish();
				} catch (err) {
					debugLogger.logError('editor_diff', normalizeError(err, `Error building diff decorations: ${err}`));
				}
				return newDecos;
			}
		}
		return newDecos;
	},
	provide: f => EditorView.decorations.from(f)
});

export const diffStorePlugin = ViewPlugin.fromClass(class {
	unsubscribe: () => void;
	view: EditorView;
	private destroyed = false;
	private pendingTimer: number | null = null;

	constructor(view: EditorView) {
		this.view = view;

		this.unsubscribe = approvalStore.subscribe(() => {
			this.scheduleUpdate();
		});
	}

	/** 승인 상태 변경을 다음 틱에 뷰로 반영하도록 예약 (중복 타이머 통합) */
	private scheduleUpdate() {
		if (this.destroyed) return;
		if (this.pendingTimer !== null) {
			window.clearTimeout(this.pendingTimer);
		}
		this.pendingTimer = window.setTimeout(() => {
			this.pendingTimer = null;
			if (this.destroyed) return;
			this.updateFromState(get(approvalStore));
		}, 0);
	}

	update(update: ViewUpdate) {
		if (this.destroyed) return;
		const oldInfo = update.startState.field(editorInfoField, false) as { file?: { path: string } } | null | undefined;
		const newInfo = update.state.field(editorInfoField, false) as { file?: { path: string } } | null | undefined;
		if (oldInfo?.file?.path !== newInfo?.file?.path) {
			this.scheduleUpdate();
		}
	}

	updateFromState(state: ApprovalState) {
		if (this.destroyed) return;
		const editorInfo = this.view.state.field(editorInfoField, false) as { file?: { path: string } } | null | undefined;
		const file = editorInfo?.file;

		if (file) {
			const request = state.queue.find((r) => r.filePath === file.path && r.actionType === 'edit');
			this.view.dispatch({
				effects: setDiffs.of(request ?? null)
			});
		} else {
			this.view.dispatch({
				effects: setDiffs.of(null)
			});
		}
	}

	destroy() {
		this.destroyed = true;
		if (this.pendingTimer !== null) {
			window.clearTimeout(this.pendingTimer);
			this.pendingTimer = null;
		}
		this.unsubscribe();
	}
});

/**
 * 에디터 상단 고정 배너 패널(Accept All / Reject All)을 제어하는 상태 필드.
 * 문서가 비어 있거나 스크롤 위치가 하단일 때도 배너를 상단에 유지합니다.
 */
export const diffBannerField = StateField.define<ApprovalRequest | null>({
	create() {
		return null;
	},
	update(value, tr) {
		for (const e of tr.effects) {
			if (e.is(setDiffs)) {
				return e.value;
			}
		}
		return value;
	},
	provide: (f) =>
		showPanel.from(f, (req) =>
			req ? (view) => buildDiffBannerPanel(view, req) : null,
		),
});

export const inlineDiffExtension = [diffDecorationField, diffBannerField, diffStorePlugin];