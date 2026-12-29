import { describe, it, expect, vi, afterEach } from "vitest";
import { buildSlashCommands, type BuildSlashCommandsOptions } from "./slashCommandUtils";
import {
	LUMINA_TOOL_DESCRIPTORS,
	type LuminaToolDescriptor,
} from "./luminaToolRegistry";
import { BUILTIN_SLASH_COMMAND_IDS } from "../../../shared/utils/slashCommandId";
import type LuminaPlugin from "../../../main";
import {
	resetEntitlementState,
	setEntitlementState,
	setReleasedFeatures,
} from "../../../core/store/entitlementStore";

describe("slashCommandUtils", () => {
	const mockPlugin = {} as LuminaPlugin;
	const mockT = vi.fn((key: string) => `trans_${key}`);

	function makeBaseOptions(
		overrides: Partial<BuildSlashCommandsOptions> = {},
	): BuildSlashCommandsOptions {
		return {
			plugin: mockPlugin,
			t: mockT,
			onClearChat: vi.fn(),
			onToggleRagMode: vi.fn(),
			onOpenSettings: vi.fn(),
			setShowMcpPopup: vi.fn(),
			setShowModelPicker: vi.fn(),
			setShowPromptPicker: vi.fn(),
			onToggleWebSearch: vi.fn(),
			onExportChat: vi.fn(),
			onRegenerateLast: vi.fn(),
			onCompressContext: vi.fn(),
			onToggleAgentExecutionMode: vi.fn(),
			...overrides,
		};
	}

	function makeToolDescriptor(
		id: LuminaToolDescriptor["id"],
		openSpy = vi.fn(),
	): LuminaToolDescriptor {
		const base = LUMINA_TOOL_DESCRIPTORS.find((t) => t.id === id)!;
		return { ...base, open: openSpy };
	}

	afterEach(() => {
		resetEntitlementState();
	});

	it("should build all slash commands including mode command", () => {
		const opts = makeBaseOptions();
		const cmds = buildSlashCommands(opts);

		expect(cmds).toHaveLength(11);

		const cmdIds = cmds.map((c) => c.id);
		expect(cmdIds).toEqual([...BUILTIN_SLASH_COMMAND_IDS]);
		expect(cmdIds).toEqual([
			"clear",
			"rag",
			"websearch",
			"mode",
			"export",
			"regenerate",
			"compress",
			"mcp",
			"model",
			"prompt",
			"settings",
		]);

		const modeCmd = cmds.find((c) => c.id === "mode");
		expect(modeCmd).toBeDefined();
		expect(modeCmd?.name).toBe("trans_chat.slashCommands.mode.name");
		expect(modeCmd?.description).toBe("trans_chat.slashCommands.mode.desc");
		expect(modeCmd?.icon).toBe("edit-2");

		modeCmd?.action();
		expect(opts.onToggleAgentExecutionMode).toHaveBeenCalledTimes(1);
	});

	it("should trigger corresponding callbacks for other commands", () => {
		const opts = makeBaseOptions();
		const cmds = buildSlashCommands(opts);

		cmds.find((c) => c.id === "clear")?.action();
		expect(opts.onClearChat).toHaveBeenCalledTimes(1);

		cmds.find((c) => c.id === "rag")?.action();
		expect(opts.onToggleRagMode).toHaveBeenCalledTimes(1);

		cmds.find((c) => c.id === "websearch")?.action();
		expect(opts.onToggleWebSearch).toHaveBeenCalledTimes(1);

		cmds.find((c) => c.id === "export")?.action();
		expect(opts.onExportChat).toHaveBeenCalledTimes(1);

		cmds.find((c) => c.id === "regenerate")?.action();
		expect(opts.onRegenerateLast).toHaveBeenCalledTimes(1);

		cmds.find((c) => c.id === "compress")?.action();
		expect(opts.onCompressContext).toHaveBeenCalledTimes(1);

		cmds.find((c) => c.id === "mcp")?.action();
		expect(opts.setShowMcpPopup).toHaveBeenCalledWith(true);

		cmds.find((c) => c.id === "model")?.action();
		expect(opts.setShowModelPicker).toHaveBeenCalledWith(true);

		cmds.find((c) => c.id === "prompt")?.action();
		expect(opts.setShowPromptPicker).toHaveBeenCalledWith(true);

		cmds.find((c) => c.id === "settings")?.action();
		expect(opts.onOpenSettings).toHaveBeenCalledTimes(1);
	});

	it("Pro 비활성 시에는 split-chat 도구가 전달되어도 /arena 명령어를 노출하지 않는다", () => {
		resetEntitlementState();
		setReleasedFeatures([]);
		const cmds = buildSlashCommands(
			makeBaseOptions({ toolActions: [makeToolDescriptor("split-chat")] }),
		);
		expect(cmds).toHaveLength(11);
		expect(cmds.find((c) => c.id === "arena")).toBeUndefined();
	});

	it("Pro 활성 시에만 /arena 명령어를 추가하고 실행한다", () => {
		setEntitlementState({
			tier: "pro",
			status: "active",
			enabledFeatures: new Set(["split-chat"]),
		});
		const openSplit = vi.fn();
		const cmds = buildSlashCommands(
			makeBaseOptions({ toolActions: [makeToolDescriptor("split-chat", openSplit)] }),
		);
		expect(cmds).toHaveLength(12);
		const arenaCmd = cmds.find((c) => c.id === "arena");
		expect(arenaCmd).toBeDefined();
		expect(arenaCmd?.icon).toBe("lumina-split-chat");
		arenaCmd?.action();
		expect(openSplit).toHaveBeenCalledWith(mockPlugin);
	});

	it("onToggleAgentSkills가 전달되면 /skills 명령어를 추가하고 콜백을 실행한다", () => {
		const onToggleAgentSkills = vi.fn();
		const cmds = buildSlashCommands(makeBaseOptions({ onToggleAgentSkills }));

		const skillsCmd = cmds.find((c) => c.id === "skills");
		expect(skillsCmd).toBeDefined();
		expect(skillsCmd?.icon).toBe("zap");
		skillsCmd?.action();
		expect(onToggleAgentSkills).toHaveBeenCalledTimes(1);
	});

	it("source-capture 권한과 도구 전달 시 /capture 명령어를 추가하고 실행한다", () => {
		setReleasedFeatures(["source-capture"]);
		const openCapture = vi.fn();
		const cmds = buildSlashCommands(
			makeBaseOptions({ toolActions: [makeToolDescriptor("source-capture", openCapture)] }),
		);

		const captureCmd = cmds.find((c) => c.id === "capture");
		expect(captureCmd).toBeDefined();
		expect(captureCmd?.icon).toBe("lumina-source-capture");
		captureCmd?.action();
		expect(openCapture).toHaveBeenCalledWith(mockPlugin);

		setReleasedFeatures([]);
		const disabledCmds = buildSlashCommands(
			makeBaseOptions({ toolActions: [makeToolDescriptor("source-capture", openCapture)] }),
		);
		expect(disabledCmds.find((c) => c.id === "capture")).toBeUndefined();
	});

	it("onToggleLongTermMemory가 전달되면 /memory 명령어를 추가하고 콜백을 실행한다", () => {
		const onToggleAgentSkills = vi.fn();
		const onToggleLongTermMemory = vi.fn();
		const cmds = buildSlashCommands(
			makeBaseOptions({ onToggleAgentSkills, onToggleLongTermMemory }),
		);

		const memoryCmd = cmds.find((c) => c.id === "memory");
		expect(memoryCmd).toBeDefined();
		expect(memoryCmd?.name).toBe("trans_chat.memory.title");
		expect(memoryCmd?.description).toBe("trans_chat.slashCommands.memory.desc");
		expect(memoryCmd?.icon).toBe("bookmark");

		const skillsIdx = cmds.findIndex((c) => c.id === "skills");
		const memoryIdx = cmds.findIndex((c) => c.id === "memory");
		expect(memoryIdx).toBe(skillsIdx + 1);

		memoryCmd?.action();
		expect(onToggleLongTermMemory).toHaveBeenCalledTimes(1);
	});

	it("daily-note 권한과 도구 전달 시 /daily 명령어를 추가하고 실행한다", () => {
		setReleasedFeatures(["daily-note"]);
		const openDaily = vi.fn();
		const cmds = buildSlashCommands(
			makeBaseOptions({ toolActions: [makeToolDescriptor("daily-note", openDaily)] }),
		);

		const dailyCmd = cmds.find((c) => c.id === "daily");
		expect(dailyCmd).toBeDefined();
		expect(dailyCmd?.name).toBe("trans_dailyNote.hub.title");
		expect(dailyCmd?.description).toBe("trans_dailyNote.cmdOpenHub");
		expect(dailyCmd?.icon).toBe("lumina-daily-note");
		expect(cmds[cmds.length - 1]?.id).toBe("settings");

		dailyCmd?.action();
		expect(openDaily).toHaveBeenCalledWith(mockPlugin);

		setReleasedFeatures([]);
		const disabledCmds = buildSlashCommands(
			makeBaseOptions({ toolActions: [makeToolDescriptor("daily-note", openDaily)] }),
		);
		expect(disabledCmds.find((c) => c.id === "daily")).toBeUndefined();
	});

	it("권한 활성 시 /voice, /batch, /health 명령어를 추가하고 콜백을 실행하며, 권한 비활성 시 미노출한다", () => {
		setEntitlementState({
			tier: "pro",
			status: "active",
			enabledFeatures: new Set(["voice-note", "batch-studio", "vault-health"]),
		});
		const openVoice = vi.fn();
		const openBatch = vi.fn();
		const openHealth = vi.fn();
		const toolActions = [
			makeToolDescriptor("vault-health", openHealth),
			makeToolDescriptor("voice-note", openVoice),
			makeToolDescriptor("batch-studio", openBatch),
		];
		const cmds = buildSlashCommands(makeBaseOptions({ toolActions }));

		const voiceCmd = cmds.find((c) => c.id === "voice");
		const batchCmd = cmds.find((c) => c.id === "batch");
		const healthCmd = cmds.find((c) => c.id === "health");

		expect(voiceCmd).toBeDefined();
		expect(voiceCmd?.name).toBe("trans_voiceNote.title");
		expect(voiceCmd?.description).toBe("trans_voiceNote.cmdOpenStudio");
		expect(voiceCmd?.icon).toBe("lumina-voice-note");

		expect(batchCmd).toBeDefined();
		expect(batchCmd?.name).toBe("trans_batchStudio.title");
		expect(batchCmd?.description).toBe("trans_batchStudio.commandTitle");
		expect(batchCmd?.icon).toBe("lumina-batch-studio");

		expect(healthCmd).toBeDefined();
		expect(healthCmd?.name).toBe("trans_vaultHealth.title");
		expect(healthCmd?.description).toBe("trans_vaultHealth.commandTitle");
		expect(healthCmd?.icon).toBe("lumina-vault-health");

		// settings는 항상 마지막에 유지, 순서는 slashOrder(voice -> batch -> health)
		const voiceIdx = cmds.findIndex((c) => c.id === "voice");
		const batchIdx = cmds.findIndex((c) => c.id === "batch");
		const healthIdx = cmds.findIndex((c) => c.id === "health");
		expect(voiceIdx).toBeLessThan(batchIdx);
		expect(batchIdx).toBeLessThan(healthIdx);
		expect(cmds[cmds.length - 1]?.id).toBe("settings");

		voiceCmd?.action();
		batchCmd?.action();
		healthCmd?.action();
		expect(openVoice).toHaveBeenCalledWith(mockPlugin);
		expect(openBatch).toHaveBeenCalledWith(mockPlugin);
		expect(openHealth).toHaveBeenCalledWith(mockPlugin);

		resetEntitlementState();
		setReleasedFeatures([]);
		const disabledCmds = buildSlashCommands(makeBaseOptions({ toolActions }));
		expect(disabledCmds.find((c) => c.id === "voice")).toBeUndefined();
		expect(disabledCmds.find((c) => c.id === "batch")).toBeUndefined();
		expect(disabledCmds.find((c) => c.id === "health")).toBeUndefined();
	});

	it("toolActions 미전달 시(예: SplitChatPanel) 도구 슬래시 명령어를 생성하지 않는다", () => {
		setEntitlementState({
			tier: "pro",
			status: "active",
			enabledFeatures: new Set([
				"split-chat",
				"source-capture",
				"deep-research",
				"daily-note",
				"voice-note",
				"batch-studio",
				"vault-health",
			]),
		});
		const cmds = buildSlashCommands(makeBaseOptions());
		expect(cmds).toHaveLength(11);
		for (const tool of LUMINA_TOOL_DESCRIPTORS) {
			expect(cmds.find((c) => c.id === tool.slashId)).toBeUndefined();
		}
	});
});
