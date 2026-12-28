import { describe, it, expect, vi, afterEach } from "vitest";
import { Platform } from "obsidian";
import {
	createContextMentionInserter,
	createContextSelectHandler,
	createInputHandler,
	createKeydownHandler,
	createPromptTemplateInserter,
	createSlashSelectHandler,
} from "./useInputHandler";
import type LuminaPlugin from "../../../../main";
import type { ContextAttachment } from "../../../../shared/types/chat.types";
import type { SlashCommand } from "../../types/slashCommand.types";

describe("useInputHandler - createPromptTemplateInserter", () => {
	it("커서 위치(텍스트 중간)에 프롬프트를 삽입하고 커서를 삽입 텍스트 끝으로 이동한다", async () => {
		let inputText = "앞부분 뒷부분";
		const mockEl = {
			selectionStart: 4,
			selectionEnd: 4,
			style: { height: "" },
			scrollHeight: 40,
			setCssStyles: vi.fn(),
			focus: vi.fn(),
		} as unknown as HTMLTextAreaElement;

		const insert = createPromptTemplateInserter({
			getTextareaEl: () => mockEl,
			getInputText: () => inputText,
			setInputText: (v) => {
				inputText = v;
			},
		});

		const prompt = "중간프롬프트 ";
		insert(prompt);

		expect(inputText).toBe("앞부분 중간프롬프트 뒷부분");

		// svelte tick() 이후 커서 및 포커스 반영 대기
		await Promise.resolve();
		await Promise.resolve();

		expect(mockEl.focus).toHaveBeenCalledTimes(1);
		expect(mockEl.selectionStart).toBe(4 + prompt.length);
		expect(mockEl.selectionEnd).toBe(4 + prompt.length);
	});

	it("textarea가 null이면 기존 입력 텍스트 끝에 이어 붙인다", () => {
		let inputText = "기존 ";
		const insert = createPromptTemplateInserter({
			getTextareaEl: () => null,
			getInputText: () => inputText,
			setInputText: (v) => {
				inputText = v;
			},
		});

		insert("추가");
		expect(inputText).toBe("기존 추가");
	});
});

describe("useInputHandler - createKeydownHandler", () => {
	const origIsMobile = Platform.isMobile;

	afterEach(() => {
		(Platform as { isMobile: boolean }).isMobile = origIsMobile;
	});

	it("데스크탑 sendKey=enter에서는 Enter 입력 시 메시지를 전송하고 모바일에서는 줄바꿈을 허용한다", () => {
		const onSendMessage = vi.fn();
		const plugin = {
			settings: { chat: { sendKey: "enter" } },
		} as unknown as LuminaPlugin;
		const handler = createKeydownHandler({
			plugin,
			showSlashSelector: false,
			showContextSelector: false,
			onSendMessage,
		});

		// 데스크탑: Enter 전송
		(Platform as { isMobile: boolean }).isMobile = false;
		const desktopEv = { key: "Enter", shiftKey: false, isComposing: false, preventDefault: vi.fn() } as unknown as KeyboardEvent;
		handler(desktopEv);
		expect(desktopEv.preventDefault).toHaveBeenCalledTimes(1);
		expect(onSendMessage).toHaveBeenCalledTimes(1);

		// 모바일: 가상 키보드 Enter는 줄바꿈으로 유지
		(Platform as { isMobile: boolean }).isMobile = true;
		const mobileEv = { key: "Enter", shiftKey: false, isComposing: false, preventDefault: vi.fn() } as unknown as KeyboardEvent;
		handler(mobileEv);
		expect(mobileEv.preventDefault).not.toHaveBeenCalled();
		expect(onSendMessage).toHaveBeenCalledTimes(1);
	});

	it("모바일/태블릿에서도 외장 키보드 Cmd/Ctrl+Enter 입력 시 메시지를 전송한다", () => {
		(Platform as { isMobile: boolean }).isMobile = true;
		const onSendMessage = vi.fn();
		const plugin = {
			settings: { chat: { sendKey: "enter" } },
		} as unknown as LuminaPlugin;
		const handler = createKeydownHandler({
			plugin,
			showSlashSelector: false,
			showContextSelector: false,
			onSendMessage,
		});

		const ctrlEnterEv = {
			key: "Enter",
			ctrlKey: true,
			metaKey: false,
			shiftKey: false,
			isComposing: false,
			preventDefault: vi.fn(),
		} as unknown as KeyboardEvent;
		handler(ctrlEnterEv);
		expect(ctrlEnterEv.preventDefault).toHaveBeenCalledTimes(1);
		expect(onSendMessage).toHaveBeenCalledTimes(1);

		const cmdEnterEv = {
			key: "Enter",
			ctrlKey: false,
			metaKey: true,
			shiftKey: false,
			isComposing: false,
			preventDefault: vi.fn(),
		} as unknown as KeyboardEvent;
		handler(cmdEnterEv);
		expect(cmdEnterEv.preventDefault).toHaveBeenCalledTimes(1);
		expect(onSendMessage).toHaveBeenCalledTimes(2);
	});

	it("데스크탑 sendKey=enter에서 e.isComposing=true일 때 Enter는 전송과 preventDefault를 모두 건너뛴다", () => {
		(Platform as { isMobile: boolean }).isMobile = false;
		const onSendMessage = vi.fn();
		const plugin = {
			settings: { chat: { sendKey: "enter" } },
		} as unknown as LuminaPlugin;
		const handler = createKeydownHandler({
			plugin,
			showSlashSelector: false,
			showContextSelector: false,
			onSendMessage,
		});

		const composingEv = {
			key: "Enter",
			shiftKey: false,
			isComposing: true,
			preventDefault: vi.fn(),
		} as unknown as KeyboardEvent;
		handler(composingEv);
		expect(composingEv.preventDefault).not.toHaveBeenCalled();
		expect(onSendMessage).not.toHaveBeenCalled();
	});

	it("Process 키 이벤트는 IME 조합 중으로 간주해 전송하지 않는다", () => {
		(Platform as { isMobile: boolean }).isMobile = false;
		const onSendMessage = vi.fn();
		const plugin = {
			settings: { chat: { sendKey: "enter" } },
		} as unknown as LuminaPlugin;
		const handler = createKeydownHandler({
			plugin,
			showSlashSelector: false,
			showContextSelector: false,
			onSendMessage,
		});

		const processEv = {
			key: "Process",
			shiftKey: false,
			isComposing: false,
			preventDefault: vi.fn(),
		} as unknown as KeyboardEvent;
		handler(processEv);
		expect(processEv.preventDefault).not.toHaveBeenCalled();
		expect(onSendMessage).not.toHaveBeenCalled();
	});

	it("ctx.isComposing=true 추적 중에는 e.isComposing=false여도 Enter 전송을 막고 종료 후 정상 전송한다", () => {
		(Platform as { isMobile: boolean }).isMobile = false;
		const onSendMessage = vi.fn();
		const plugin = {
			settings: { chat: { sendKey: "enter" } },
		} as unknown as LuminaPlugin;
		let composing = true;
		const handler = createKeydownHandler({
			plugin,
			showSlashSelector: false,
			showContextSelector: false,
			get isComposing() {
				return composing;
			},
			onSendMessage,
		});

		const duringEv = {
			key: "Enter",
			shiftKey: false,
			isComposing: false,
			preventDefault: vi.fn(),
		} as unknown as KeyboardEvent;
		handler(duringEv);
		expect(duringEv.preventDefault).not.toHaveBeenCalled();
		expect(onSendMessage).not.toHaveBeenCalled();

		composing = false;
		const afterEv = {
			key: "Enter",
			shiftKey: false,
			isComposing: false,
			preventDefault: vi.fn(),
		} as unknown as KeyboardEvent;
		handler(afterEv);
		expect(afterEv.preventDefault).toHaveBeenCalledTimes(1);
		expect(onSendMessage).toHaveBeenCalledTimes(1);
	});

	it("컨텍스트/슬래시 셀렉터가 열려 있을 때도 IME 조합 중 Enter에는 preventDefault를 호출하지 않는다", () => {
		(Platform as { isMobile: boolean }).isMobile = false;
		const onSendMessage = vi.fn();
		const plugin = {
			settings: { chat: { sendKey: "enter" } },
		} as unknown as LuminaPlugin;

		const contextHandler = createKeydownHandler({
			plugin,
			showSlashSelector: false,
			showContextSelector: true,
			onSendMessage,
		});
		const ctxComposingEv = {
			key: "Enter",
			shiftKey: false,
			isComposing: true,
			preventDefault: vi.fn(),
		} as unknown as KeyboardEvent;
		contextHandler(ctxComposingEv);
		expect(ctxComposingEv.preventDefault).not.toHaveBeenCalled();
		expect(onSendMessage).not.toHaveBeenCalled();

		const slashHandler = createKeydownHandler({
			plugin,
			showSlashSelector: true,
			showContextSelector: false,
			onSendMessage,
		});
		const slashComposingEv = {
			key: "Enter",
			shiftKey: false,
			isComposing: true,
			preventDefault: vi.fn(),
		} as unknown as KeyboardEvent;
		slashHandler(slashComposingEv);
		expect(slashComposingEv.preventDefault).not.toHaveBeenCalled();
		expect(onSendMessage).not.toHaveBeenCalled();
	});

	it("ctrl_enter 모드에서 IME 조합 중 Ctrl+Enter는 무시하고 조합 종료 후에는 1회 전송한다", () => {
		(Platform as { isMobile: boolean }).isMobile = false;
		const onSendMessage = vi.fn();
		const plugin = {
			settings: { chat: { sendKey: "ctrl_enter" } },
		} as unknown as LuminaPlugin;
		let composing = true;
		const handler = createKeydownHandler({
			plugin,
			showSlashSelector: false,
			showContextSelector: false,
			get isComposing() {
				return composing;
			},
			onSendMessage,
		});

		const composingCtrlEv = {
			key: "Enter",
			ctrlKey: true,
			metaKey: false,
			shiftKey: false,
			isComposing: true,
			preventDefault: vi.fn(),
		} as unknown as KeyboardEvent;
		handler(composingCtrlEv);
		expect(composingCtrlEv.preventDefault).not.toHaveBeenCalled();
		expect(onSendMessage).not.toHaveBeenCalled();

		composing = false;
		const committedCtrlEv = {
			key: "Enter",
			ctrlKey: true,
			metaKey: false,
			shiftKey: false,
			isComposing: false,
			preventDefault: vi.fn(),
		} as unknown as KeyboardEvent;
		handler(committedCtrlEv);
		expect(committedCtrlEv.preventDefault).toHaveBeenCalledTimes(1);
		expect(onSendMessage).toHaveBeenCalledTimes(1);
	});

	it("isLoading=true일 때는 Enter 및 Ctrl+Enter 전송을 차단한다", () => {
		(Platform as { isMobile: boolean }).isMobile = false;
		const onSendMessage = vi.fn();
		const enterHandler = createKeydownHandler({
			plugin: { settings: { chat: { sendKey: "enter" } } } as unknown as LuminaPlugin,
			showSlashSelector: false,
			showContextSelector: false,
			isLoading: true,
			onSendMessage,
		});
		enterHandler({ key: "Enter", shiftKey: false, isComposing: false, preventDefault: vi.fn() } as unknown as KeyboardEvent);

		const ctrlHandler = createKeydownHandler({
			plugin: { settings: { chat: { sendKey: "ctrl_enter" } } } as unknown as LuminaPlugin,
			showSlashSelector: false,
			showContextSelector: false,
			isLoading: true,
			onSendMessage,
		});
		ctrlHandler({ key: "Enter", ctrlKey: true, metaKey: false, shiftKey: false, isComposing: false, preventDefault: vi.fn() } as unknown as KeyboardEvent);
		expect(onSendMessage).not.toHaveBeenCalled();
	});

	it("셀렉터가 열려 있을 때 비조합 Enter는 preventDefault 호출, 방향키/Escape는 그대로 통과한다", () => {
		(Platform as { isMobile: boolean }).isMobile = false;
		const onSendMessage = vi.fn();
		const plugin = { settings: { chat: { sendKey: "enter" } } } as unknown as LuminaPlugin;

		for (const flags of [
			{ showSlashSelector: true, showContextSelector: false },
			{ showSlashSelector: false, showContextSelector: true },
		]) {
			const handler = createKeydownHandler({ plugin, ...flags, onSendMessage });
			const enterEv = { key: "Enter", shiftKey: false, isComposing: false, preventDefault: vi.fn() } as unknown as KeyboardEvent;
			handler(enterEv);
			expect(enterEv.preventDefault).toHaveBeenCalledTimes(1);

			for (const navKey of ["ArrowUp", "ArrowDown", "Escape"]) {
				const navEv = { key: navKey, shiftKey: false, isComposing: false, preventDefault: vi.fn() } as unknown as KeyboardEvent;
				handler(navEv);
				expect(navEv.preventDefault).not.toHaveBeenCalled();
			}
		}
		expect(onSendMessage).not.toHaveBeenCalled();
	});
});

/** mock textarea 엘리먼트 생성 헬퍼 */
function makeMockTextarea(value: string, selectionStart: number, selectionEnd = selectionStart): HTMLTextAreaElement {
	return {
		value,
		selectionStart,
		selectionEnd,
		style: { height: "" },
		scrollHeight: 40,
		setCssStyles: vi.fn(),
		focus: vi.fn(),
	} as unknown as HTMLTextAreaElement;
}

describe("useInputHandler - createInputHandler", () => {
	function createHarness(el: HTMLTextAreaElement | null) {
		let showContext = false;
		let contextQuery = "";
		let mentionStart = -1;
		let showSlash = false;
		let slashQuery = "";
		let slashStart = -1;

		const handler = createInputHandler({
			getTextareaEl: () => el,
			setShowContextSelector: (v) => { showContext = v; },
			setContextSearchQuery: (v) => { contextQuery = v; },
			setMentionStartIndex: (v) => { mentionStart = v; },
			setShowSlashSelector: (v) => { showSlash = v; },
			setSlashSearchQuery: (v) => { slashQuery = v; },
			setSlashStartIndex: (v) => { slashStart = v; },
		});

		return {
			handler,
			state: () => ({ showContext, contextQuery, mentionStart, showSlash, slashQuery, slashStart }),
		};
	}

	it("textarea가 null이면 아무 상태도 변경하지 않는다", () => {
		const h = createHarness(null);
		h.handler();
		expect(h.state().showContext).toBe(false);
		expect(h.state().showSlash).toBe(false);
	});

	it("@멘션과 /슬래시를 감지하고 둘 다 있을 때 커서에 더 가까운 기호를 우선한다", () => {
		const atOnly = createHarness(makeMockTextarea("안녕 @note", 10));
		atOnly.handler();
		expect(atOnly.state()).toMatchObject({
			showContext: true,
			showSlash: false,
			contextQuery: "note",
			mentionStart: 3,
		});

		const slashOnly = createHarness(makeMockTextarea("/sum", 4));
		slashOnly.handler();
		expect(slashOnly.state()).toMatchObject({
			showContext: false,
			showSlash: true,
			slashQuery: "sum",
			slashStart: 0,
		});

		// / 뒤 @가 더 가까우면 멘션 우선
		const atCloser = createHarness(makeMockTextarea("/cmd @file", 10));
		atCloser.handler();
		expect(atCloser.state().showContext).toBe(true);
		expect(atCloser.state().showSlash).toBe(false);

		// @ 뒤 /가 더 가까우면 슬래시 우선
		const slashCloser = createHarness(makeMockTextarea("@file /cmd", 10));
		slashCloser.handler();
		expect(slashCloser.state().showSlash).toBe(true);
		expect(slashCloser.state().showContext).toBe(false);

		// 둘 다 미감지 시 모두 닫힘
		const plain = createHarness(makeMockTextarea("일반 텍스트", 6));
		plain.handler();
		expect(plain.state().showContext).toBe(false);
		expect(plain.state().showSlash).toBe(false);
	});
});

describe("useInputHandler - createContextMentionInserter", () => {
	it("stopPropagation을 호출하고 앞 문자에 따라 @ 또는 ' @'를 삽입한 뒤 커서와 afterInsert를 처리한다", async () => {
		const ev = { stopPropagation: vi.fn() } as unknown as MouseEvent;
		const afterInsert = vi.fn();

		// 앞 문자가 공백이 아니면 " @" 삽입
		let input = "hello";
		const el1 = makeMockTextarea(input, 5);
		const inserter1 = createContextMentionInserter({
			getTextareaEl: () => el1,
			getInputText: () => input,
			setInputText: (v) => { input = v; },
			afterInsert,
		});
		inserter1(ev);
		expect(ev.stopPropagation).toHaveBeenCalledTimes(1);
		expect(input).toBe("hello @");
		await Promise.resolve();
		await Promise.resolve();
		expect(el1.focus).toHaveBeenCalledTimes(1);
		expect(el1.selectionStart).toBe(7);
		expect(el1.selectionEnd).toBe(7);
		expect(afterInsert).toHaveBeenCalledTimes(1);

		// 커서가 0이면 "@" 삽입
		let input2 = "world";
		const el2 = makeMockTextarea(input2, 0);
		createContextMentionInserter({
			getTextareaEl: () => el2,
			getInputText: () => input2,
			setInputText: (v) => { input2 = v; },
		})(ev);
		expect(input2).toBe("@world");

		// 앞 문자가 공백이면 "@" 삽입
		let input3 = "hi ";
		const el3 = makeMockTextarea(input3, 3);
		createContextMentionInserter({
			getTextareaEl: () => el3,
			getInputText: () => input3,
			setInputText: (v) => { input3 = v; },
		})(ev);
		expect(input3).toBe("hi @");

		// textarea가 null이면 문자열 끝에 삽입
		let input4 = "end";
		createContextMentionInserter({
			getTextareaEl: () => null,
			getInputText: () => input4,
			setInputText: (v) => { input4 = v; },
		})(ev);
		expect(input4).toBe("end @");
	});
});

describe("useInputHandler - createContextSelectHandler", () => {
	it("중복(path+type)은 무시하고 다른 type은 추가하며 멘션 구간을 삭제하고 커서를 복원한다", async () => {
		const fileAtt: ContextAttachment = { type: "file", path: "a.md", name: "a.md" };
		const urlAtt: ContextAttachment = { type: "url", path: "a.md", name: "a.md" };
		let attachments: ContextAttachment[] = [fileAtt];
		let input = "참고 @a 계속";
		const el = makeMockTextarea(input, 5);
		const afterSelect = vi.fn();

		// 동일 path+type 중복 첨부 -> attachments 변경 없음, 멘션 텍스트만 제거
		createContextSelectHandler({
			attachments,
			setAttachments: (next) => { attachments = next; },
			mentionStartIndex: 3,
			getTextareaEl: () => el,
			getInputText: () => input,
			setInputText: (v) => { input = v; },
			afterSelect,
		})(fileAtt);
		expect(attachments).toHaveLength(1);
		expect(input).toBe("참고  계속");
		expect(afterSelect).toHaveBeenCalledTimes(1);
		await Promise.resolve();
		await Promise.resolve();
		expect(el.focus).toHaveBeenCalledTimes(1);
		expect(el.selectionStart).toBe(3);

		// path는 같지만 type이 다른 경우 추가 + mentionStartIndex === -1이면 입력 유지
		const keepInput = "유지";
		let currentInput = keepInput;
		createContextSelectHandler({
			attachments,
			setAttachments: (next) => { attachments = next; },
			mentionStartIndex: -1,
			getTextareaEl: () => el,
			getInputText: () => currentInput,
			setInputText: (v) => { currentInput = v; },
		})(urlAtt);
		expect(attachments).toHaveLength(2);
		expect(currentInput).toBe(keepInput);
	});
});

describe("useInputHandler - createSlashSelectHandler", () => {
	it("슬래시 구간 제거 후 afterSelect와 tick 이후 cmd.action을 실행한다", async () => {
		let input = "앞 /sum 뒤";
		const el = makeMockTextarea(input, 6);
		const afterSelect = vi.fn();
		const action = vi.fn();
		const cmd = { id: "sum", name: "sum", description: "", action } as unknown as SlashCommand;

		createSlashSelectHandler({
			slashStartIndex: 2,
			getTextareaEl: () => el,
			getInputText: () => input,
			setInputText: (v) => { input = v; },
			afterSelect,
		})(cmd);

		expect(input).toBe("앞  뒤");
		expect(afterSelect).toHaveBeenCalledTimes(1);
		expect(action).not.toHaveBeenCalled();

		await Promise.resolve();
		await Promise.resolve();
		expect(el.focus).toHaveBeenCalledTimes(1);
		expect(el.selectionStart).toBe(2);
		expect(action).toHaveBeenCalledTimes(1);

		// slashStartIndex === -1일 때도 정상 실행
		const action2 = vi.fn();
		let unchanged = "그대로";
		createSlashSelectHandler({
			slashStartIndex: -1,
			getTextareaEl: () => null,
			getInputText: () => unchanged,
			setInputText: (v) => { unchanged = v; },
		})({ id: "x", name: "x", description: "", action: action2 } as unknown as SlashCommand);
		await Promise.resolve();
		await Promise.resolve();
		expect(unchanged).toBe("그대로");
		expect(action2).toHaveBeenCalledTimes(1);
	});
});
