import { Platform } from "obsidian";
import { tick } from "svelte";
import type LuminaPlugin from "../../../../main";
import type { ContextAttachment } from "../../../../shared/types/chat.types";
import type { SlashCommand } from "../../types/slashCommand.types";
import { detectMention, detectSlashCommand } from "../../utils/inputUtils";
import { resizeTextarea } from "../../../../shared/utils/textareaUtils";

/**
 * IME 조합 중 키 이벤트인지 판별합니다.
 * macOS/Electron Chromium에서 compositionend 전후로 발생하는 Process/229 키 이벤트까지 함께 방어합니다.
 */
export function isImeComposingEvent(e: KeyboardEvent, trackedComposing = false): boolean {
	return Boolean(trackedComposing || e.isComposing || e.key === "Process" || e.keyCode === 229);
}

/**
 * 키 입력 시 전송 처리 및 슬래시/컨텍스트 셀렉터 키 중재를 담당합니다.
 */
export interface KeydownContext {
	plugin: LuminaPlugin;
	showSlashSelector: boolean;
	showContextSelector: boolean;
	isLoading?: boolean;
	isComposing?: boolean;
	onSendMessage: () => void;
}

export function createKeydownHandler(ctx: KeydownContext): (e: KeyboardEvent) => void {
	return (e: KeyboardEvent) => {
		const { plugin, showSlashSelector, showContextSelector, isLoading, onSendMessage } = ctx;
		const isComposing = isImeComposingEvent(e, ctx.isComposing);

		// 셀렉터가 열려 있으면 Enter 방지 후 반환 (Selector 컴포넌트가 처리)
		// 단, IME 조합 중 Enter는 조합 확정용이므로 preventDefault를 호출하지 않음
		if (showSlashSelector && ["Enter", "ArrowUp", "ArrowDown", "Escape"].includes(e.key)) {
			if (e.key === "Enter" && isComposing) return;
			if (e.key === "Enter") e.preventDefault();
			return;
		}

		if (showContextSelector && ["Enter", "ArrowUp", "ArrowDown", "Escape"].includes(e.key)) {
			if (e.key === "Enter" && isComposing) return;
			if (e.key === "Enter") e.preventDefault();
			return;
		}

		const sendKey = plugin.settings.chat.sendKey;
		const isMobile = typeof Platform !== "undefined" && Boolean(Platform?.isMobile);

		if (!isMobile && sendKey === "enter" && e.key === "Enter" && !e.shiftKey) {
			if (isLoading) return;
			if (isComposing) return; // IME 조합 중 Enter는 조합 완료용이므로 전송 방지
			e.preventDefault();
			onSendMessage();
		} else if ((isMobile || sendKey === "ctrl_enter") && e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
			if (isLoading) return;
			if (isComposing) return; // IME 조합 중 Enter는 조합 완료용이므로 전송 방지
			e.preventDefault();
			onSendMessage();
		}
	};
}

/**
 * textarea 입력 시 멘션(@), 슬래시(/) 명령어 감지 및 셀렉터 상태를 결정합니다.
 */
export interface InputHandlerContext {
	getTextareaEl: () => HTMLTextAreaElement | null;
	setShowContextSelector: (v: boolean) => void;
	setContextSearchQuery: (v: string) => void;
	setMentionStartIndex: (v: number) => void;
	setShowSlashSelector: (v: boolean) => void;
	setSlashSearchQuery: (v: string) => void;
	setSlashStartIndex: (v: number) => void;
}

export function createInputHandler(
	ctx: InputHandlerContext,
): () => void {
	return () => {
		const el = ctx.getTextareaEl();
		if (!el) return;
		resizeTextarea(el);

		const val = el.value;
		const cursor = el.selectionStart;

		const lastAt = val.lastIndexOf("@", cursor - 1);
		const lastSlash = val.lastIndexOf("/", cursor - 1);

		if (lastAt >= lastSlash) {
			const res = detectMention(val, cursor, lastAt);
			if (res.detected) {
				ctx.setShowContextSelector(true);
				ctx.setShowSlashSelector(false);
				ctx.setContextSearchQuery(res.query);
				ctx.setMentionStartIndex(res.startIndex);
				return;
			}
		} else {
			const res = detectSlashCommand(val, cursor, lastSlash);
			if (res.detected) {
				ctx.setShowSlashSelector(true);
				ctx.setShowContextSelector(false);
				ctx.setSlashSearchQuery(res.query);
				ctx.setSlashStartIndex(res.startIndex);
				return;
			}
		}

		ctx.setShowContextSelector(false);
		ctx.setShowSlashSelector(false);
	};
}

/**
 * @ 버튼 클릭 시 커서 위치에 "@"를 삽입합니다.
 */
export interface MentionInsertContext {
	getTextareaEl: () => HTMLTextAreaElement | null;
	getInputText: () => string;
	setInputText: (v: string) => void;
	afterInsert?: () => void;
}

export function createContextMentionInserter(
	ctx: MentionInsertContext,
): (e: MouseEvent) => void {
	return (e: MouseEvent) => {
		e.stopPropagation();
		const el = ctx.getTextareaEl();
		const cursor = el?.selectionStart ?? ctx.getInputText().length;
		const current = ctx.getInputText();
		const prefix = cursor > 0 && !/\s/.test(current[cursor - 1]) ? " @" : "@";
		const newInput = current.slice(0, cursor) + prefix + current.slice(cursor);
		ctx.setInputText(newInput);

		const newCursor = cursor + prefix.length;
		void tick().then(() => {
			const el = ctx.getTextareaEl();
			if (el) {
				el.focus();
				el.selectionStart = newCursor;
				el.selectionEnd = newCursor;
				ctx.afterInsert?.();
			}
		});
	};
}

/**
 * 컨텍스트 선택 시: 중복 체크 후 attachments에 추가, 멘션 텍스트 제거.
 */
export interface ContextSelectContext {
	attachments: ContextAttachment[];
	setAttachments: (a: ContextAttachment[]) => void;
	mentionStartIndex: number;
	getTextareaEl: () => HTMLTextAreaElement | null;
	getInputText: () => string;
	setInputText: (v: string) => void;
	afterSelect?: () => void;
}

export function createContextSelectHandler(
	ctx: ContextSelectContext,
): (attachment: ContextAttachment) => void {
	return (attachment: ContextAttachment) => {
		const existing = ctx.attachments.find(
			(a) => a.path === attachment.path && a.type === attachment.type,
		);
		if (!existing) {
			ctx.setAttachments([...ctx.attachments, attachment]);
		}

		let newCursor = ctx.mentionStartIndex;
		if (ctx.mentionStartIndex !== -1) {
			const el = ctx.getTextareaEl();
			if (el) {
				const val = ctx.getInputText();
				const before = val.slice(0, ctx.mentionStartIndex);
				const endIndex = Math.max(ctx.mentionStartIndex, el.selectionStart ?? ctx.mentionStartIndex);
				const after = val.slice(endIndex);
				ctx.setInputText(before + after);
				newCursor = before.length;
			}
		}

		ctx.afterSelect?.();

		void tick().then(() => {
			const el = ctx.getTextareaEl();
			if (el) {
				resizeTextarea(el);
				el.focus();
				if (newCursor >= 0) {
					el.selectionStart = newCursor;
					el.selectionEnd = newCursor;
				}
			}
		});
	};
}

/**
 * 슬래시 명령어 선택 시: 슬래시 텍스트 제거 후 해당 명령어 실행.
 */
export interface SlashSelectContext {
	slashStartIndex: number;
	getTextareaEl: () => HTMLTextAreaElement | null;
	getInputText: () => string;
	setInputText: (v: string) => void;
	afterSelect?: () => void;
}

export function createSlashSelectHandler(
	ctx: SlashSelectContext,
): (cmd: SlashCommand) => void {
	return (cmd: SlashCommand) => {
		let newCursor = ctx.slashStartIndex;
		if (ctx.slashStartIndex !== -1) {
			const el = ctx.getTextareaEl();
			if (el) {
				const val = ctx.getInputText();
				const before = val.slice(0, ctx.slashStartIndex);
				const endIndex = Math.max(ctx.slashStartIndex, el.selectionStart ?? ctx.slashStartIndex);
				const after = val.slice(endIndex);
				ctx.setInputText(before + after);
				newCursor = before.length;
			}
		}

		ctx.afterSelect?.();

		void tick().then(() => {
			const el = ctx.getTextareaEl();
			if (el) {
				resizeTextarea(el);
				el.focus();
				if (newCursor >= 0) {
					el.selectionStart = newCursor;
					el.selectionEnd = newCursor;
				}
			}
			cmd.action();
		});
	};
}

/**
 * 커스텀 프롬프트 템플릿 삽입 컨텍스트
 */
export interface PromptTemplateInsertContext {
	getTextareaEl: () => HTMLTextAreaElement | null;
	getInputText: () => string;
	setInputText: (v: string) => void;
}

/**
 * 커스텀 프롬프트 선택 시 현재 커서 위치에 프롬프트 텍스트를 삽입하고 커서를 삽입 텍스트 끝으로 이동합니다.
 */
export function createPromptTemplateInserter(
	ctx: PromptTemplateInsertContext,
): (text: string) => void {
	return (text: string) => {
		const el = ctx.getTextareaEl();
		const current = ctx.getInputText();
		const start = el?.selectionStart ?? current.length;
		const end = el?.selectionEnd ?? start;
		const nextValue = current.slice(0, start) + text + current.slice(end);
		ctx.setInputText(nextValue);

		const newCursor = start + text.length;
		void tick().then(() => {
			const targetEl = ctx.getTextareaEl();
			if (targetEl) {
				resizeTextarea(targetEl);
				targetEl.focus();
				targetEl.selectionStart = newCursor;
				targetEl.selectionEnd = newCursor;
			}
		});
	};
}