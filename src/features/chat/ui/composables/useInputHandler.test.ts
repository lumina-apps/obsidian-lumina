import { describe, it, expect, vi, afterEach } from "vitest";
import { Platform } from "obsidian";
import { createKeydownHandler, createPromptTemplateInserter } from "./useInputHandler";
import type LuminaPlugin from "../../../../main";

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

	it("Process 키 또는 keyCode 229 이벤트는 IME 조합 중으로 간주해 전송하지 않는다", () => {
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

		const key229Ev = {
			key: "Enter",
			keyCode: 229,
			shiftKey: false,
			isComposing: false,
			preventDefault: vi.fn(),
		} as unknown as KeyboardEvent;
		handler(key229Ev);
		expect(key229Ev.preventDefault).not.toHaveBeenCalled();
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
});
