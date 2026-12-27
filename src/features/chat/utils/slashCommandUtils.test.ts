import { describe, it, expect, vi, afterEach } from "vitest";
import { buildSlashCommands } from "./slashCommandUtils";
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

	afterEach(() => {
		resetEntitlementState();
	});

	it("should build all slash commands including mode command", () => {
		const onClearChat = vi.fn();
		const onToggleRagMode = vi.fn();
		const onOpenSettings = vi.fn();
		const setShowMcpPopup = vi.fn();
		const setShowModelPicker = vi.fn();
		const setShowPromptPicker = vi.fn();
		const onToggleWebSearch = vi.fn();
		const onExportChat = vi.fn();
		const onRegenerateLast = vi.fn();
		const onCompressContext = vi.fn();
		const onToggleAgentExecutionMode = vi.fn();

		const cmds = buildSlashCommands(
			mockPlugin,
			mockT,
			onClearChat,
			onToggleRagMode,
			onOpenSettings,
			setShowMcpPopup,
			setShowModelPicker,
			setShowPromptPicker,
			onToggleWebSearch,
			onExportChat,
			onRegenerateLast,
			onCompressContext,
			onToggleAgentExecutionMode,
		);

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

		// Execute mode command action
		modeCmd?.action();
		expect(onToggleAgentExecutionMode).toHaveBeenCalledTimes(1);
	});

	it("should trigger corresponding callbacks for other commands", () => {
		const onClearChat = vi.fn();
		const onToggleRagMode = vi.fn();
		const onOpenSettings = vi.fn();
		const setShowMcpPopup = vi.fn();
		const setShowModelPicker = vi.fn();
		const setShowPromptPicker = vi.fn();
		const onToggleWebSearch = vi.fn();
		const onExportChat = vi.fn();
		const onRegenerateLast = vi.fn();
		const onCompressContext = vi.fn();
		const onToggleAgentExecutionMode = vi.fn();

		const cmds = buildSlashCommands(
			mockPlugin,
			mockT,
			onClearChat,
			onToggleRagMode,
			onOpenSettings,
			setShowMcpPopup,
			setShowModelPicker,
			setShowPromptPicker,
			onToggleWebSearch,
			onExportChat,
			onRegenerateLast,
			onCompressContext,
			onToggleAgentExecutionMode,
		);

		cmds.find((c) => c.id === "clear")?.action();
		expect(onClearChat).toHaveBeenCalledTimes(1);

		cmds.find((c) => c.id === "rag")?.action();
		expect(onToggleRagMode).toHaveBeenCalledTimes(1);

		cmds.find((c) => c.id === "websearch")?.action();
		expect(onToggleWebSearch).toHaveBeenCalledTimes(1);

		cmds.find((c) => c.id === "export")?.action();
		expect(onExportChat).toHaveBeenCalledTimes(1);

		cmds.find((c) => c.id === "regenerate")?.action();
		expect(onRegenerateLast).toHaveBeenCalledTimes(1);

		cmds.find((c) => c.id === "compress")?.action();
		expect(onCompressContext).toHaveBeenCalledTimes(1);

		cmds.find((c) => c.id === "mcp")?.action();
		expect(setShowMcpPopup).toHaveBeenCalledWith(true);

		cmds.find((c) => c.id === "model")?.action();
		expect(setShowModelPicker).toHaveBeenCalledWith(true);

		cmds.find((c) => c.id === "prompt")?.action();
		expect(setShowPromptPicker).toHaveBeenCalledWith(true);

		cmds.find((c) => c.id === "settings")?.action();
		expect(onOpenSettings).toHaveBeenCalledTimes(1);
	});

	it("Pro 비활성 시에는 onOpenSplitChat이 전달되어도 /arena 명령어를 노출하지 않는다", () => {
		resetEntitlementState();
		setReleasedFeatures([]);
		const onOpenSplitChat = vi.fn();
		const cmds = buildSlashCommands(
			mockPlugin,
			mockT,
			vi.fn(),
			vi.fn(),
			vi.fn(),
			vi.fn(),
			vi.fn(),
			vi.fn(),
			vi.fn(),
			vi.fn(),
			vi.fn(),
			vi.fn(),
			vi.fn(),
			onOpenSplitChat,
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
		const onOpenSplitChat = vi.fn();
		const cmds = buildSlashCommands(
			mockPlugin,
			mockT,
			vi.fn(),
			vi.fn(),
			vi.fn(),
			vi.fn(),
			vi.fn(),
			vi.fn(),
			vi.fn(),
			vi.fn(),
			vi.fn(),
			vi.fn(),
			vi.fn(),
			onOpenSplitChat,
		);
		expect(cmds).toHaveLength(12);
		const arenaCmd = cmds.find((c) => c.id === "arena");
		expect(arenaCmd).toBeDefined();
		expect(arenaCmd?.icon).toBe("lumina-split-chat");
		arenaCmd?.action();
		expect(onOpenSplitChat).toHaveBeenCalledTimes(1);
	});

	it("onToggleAgentSkills가 전달되면 /skills 명령어를 추가하고 콜백을 실행한다", () => {
		const onToggleAgentSkills = vi.fn();
		const cmds = buildSlashCommands(
			mockPlugin,
			mockT,
			vi.fn(),
			vi.fn(),
			vi.fn(),
			vi.fn(),
			vi.fn(),
			vi.fn(),
			vi.fn(),
			vi.fn(),
			vi.fn(),
			vi.fn(),
			vi.fn(),
			undefined,
			onToggleAgentSkills,
		);

		const skillsCmd = cmds.find((c) => c.id === "skills");
		expect(skillsCmd).toBeDefined();
		expect(skillsCmd?.icon).toBe("zap");
		skillsCmd?.action();
		expect(onToggleAgentSkills).toHaveBeenCalledTimes(1);
	});

	it("source-capture 권한과 onOpenSourceCapture 전달 시 /capture 명령어를 추가하고 실행한다", () => {
		setReleasedFeatures(["source-capture"]);
		const onOpenSourceCapture = vi.fn();
		const cmds = buildSlashCommands(
			mockPlugin,
			mockT,
			vi.fn(),
			vi.fn(),
			vi.fn(),
			vi.fn(),
			vi.fn(),
			vi.fn(),
			vi.fn(),
			vi.fn(),
			vi.fn(),
			vi.fn(),
			vi.fn(),
			undefined,
			undefined,
			onOpenSourceCapture,
		);

		const captureCmd = cmds.find((c) => c.id === "capture");
		expect(captureCmd).toBeDefined();
		expect(captureCmd?.icon).toBe("lumina-source-capture");
		captureCmd?.action();
		expect(onOpenSourceCapture).toHaveBeenCalledTimes(1);

		// 권한 미활성 시에는 미노출
		setReleasedFeatures([]);
		const disabledCmds = buildSlashCommands(
			mockPlugin,
			mockT,
			vi.fn(),
			vi.fn(),
			vi.fn(),
			vi.fn(),
			vi.fn(),
			vi.fn(),
			vi.fn(),
			vi.fn(),
			vi.fn(),
			vi.fn(),
			vi.fn(),
			undefined,
			undefined,
			onOpenSourceCapture,
		);
		expect(disabledCmds.find((c) => c.id === "capture")).toBeUndefined();
	});

	it("onToggleLongTermMemory가 전달되면 /memory 명령어를 추가하고 콜백을 실행한다", () => {
		const onToggleAgentSkills = vi.fn();
		const onToggleLongTermMemory = vi.fn();
		const cmds = buildSlashCommands(
			mockPlugin,
			mockT,
			vi.fn(),
			vi.fn(),
			vi.fn(),
			vi.fn(),
			vi.fn(),
			vi.fn(),
			vi.fn(),
			vi.fn(),
			vi.fn(),
			vi.fn(),
			vi.fn(),
			undefined,
			onToggleAgentSkills,
			undefined,
			onToggleLongTermMemory,
		);

		const memoryCmd = cmds.find((c) => c.id === "memory");
		expect(memoryCmd).toBeDefined();
		expect(memoryCmd?.name).toBe("trans_chat.memory.title");
		expect(memoryCmd?.description).toBe("trans_chat.slashCommands.memory.desc");
		expect(memoryCmd?.icon).toBe("bookmark");

		// /skills 바로 뒤에 배치되는지 확인
		const skillsIdx = cmds.findIndex((c) => c.id === "skills");
		const memoryIdx = cmds.findIndex((c) => c.id === "memory");
		expect(memoryIdx).toBe(skillsIdx + 1);

		memoryCmd?.action();
		expect(onToggleLongTermMemory).toHaveBeenCalledTimes(1);
	});

	it("daily-note 권한과 onOpenDailyHub 전달 시 /daily 명령어를 추가하고 실행한다", () => {
		setReleasedFeatures(["daily-note"]);
		const onOpenDailyHub = vi.fn();
		const cmds = buildSlashCommands(
			mockPlugin,
			mockT,
			vi.fn(),
			vi.fn(),
			vi.fn(),
			vi.fn(),
			vi.fn(),
			vi.fn(),
			vi.fn(),
			vi.fn(),
			vi.fn(),
			vi.fn(),
			vi.fn(),
			undefined,
			undefined,
			undefined,
			undefined,
			undefined,
			onOpenDailyHub,
		);

		const dailyCmd = cmds.find((c) => c.id === "daily");
		expect(dailyCmd).toBeDefined();
		expect(dailyCmd?.name).toBe("trans_dailyNote.hub.title");
		expect(dailyCmd?.description).toBe("trans_dailyNote.cmdOpenHub");
		expect(dailyCmd?.icon).toBe("lumina-daily-note");
		expect(cmds[cmds.length - 1]?.id).toBe("settings");

		dailyCmd?.action();
		expect(onOpenDailyHub).toHaveBeenCalledTimes(1);

		// 권한 미활성 시에는 미노출
		setReleasedFeatures([]);
		const disabledCmds = buildSlashCommands(
			mockPlugin,
			mockT,
			vi.fn(),
			vi.fn(),
			vi.fn(),
			vi.fn(),
			vi.fn(),
			vi.fn(),
			vi.fn(),
			vi.fn(),
			vi.fn(),
			vi.fn(),
			vi.fn(),
			undefined,
			undefined,
			undefined,
			undefined,
			undefined,
			onOpenDailyHub,
		);
		expect(disabledCmds.find((c) => c.id === "daily")).toBeUndefined();
	});

	it("권한 활성 시 /voice, /batch, /health 명령어를 추가하고 콜백을 실행하며, 권한 비활성 시 미노출한다", () => {
		setEntitlementState({
			tier: "pro",
			status: "active",
			enabledFeatures: new Set(["voice-note", "batch-studio", "vault-health"]),
		});
		const onOpenVoiceStudio = vi.fn();
		const onOpenBatchStudio = vi.fn();
		const onOpenVaultHealth = vi.fn();
		const cmds = buildSlashCommands(
			mockPlugin,
			mockT,
			vi.fn(),
			vi.fn(),
			vi.fn(),
			vi.fn(),
			vi.fn(),
			vi.fn(),
			vi.fn(),
			vi.fn(),
			vi.fn(),
			vi.fn(),
			vi.fn(),
			undefined,
			undefined,
			undefined,
			undefined,
			undefined,
			undefined,
			onOpenVoiceStudio,
			onOpenBatchStudio,
			onOpenVaultHealth,
		);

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

		// settings는 항상 마지막에 유지
		expect(cmds[cmds.length - 1]?.id).toBe("settings");

		voiceCmd?.action();
		batchCmd?.action();
		healthCmd?.action();
		expect(onOpenVoiceStudio).toHaveBeenCalledTimes(1);
		expect(onOpenBatchStudio).toHaveBeenCalledTimes(1);
		expect(onOpenVaultHealth).toHaveBeenCalledTimes(1);

		// 권한 미활성 시에는 모두 미노출
		resetEntitlementState();
		setReleasedFeatures([]);
		const disabledCmds = buildSlashCommands(
			mockPlugin,
			mockT,
			vi.fn(),
			vi.fn(),
			vi.fn(),
			vi.fn(),
			vi.fn(),
			vi.fn(),
			vi.fn(),
			vi.fn(),
			vi.fn(),
			vi.fn(),
			vi.fn(),
			undefined,
			undefined,
			undefined,
			undefined,
			undefined,
			undefined,
			onOpenVoiceStudio,
			onOpenBatchStudio,
			onOpenVaultHealth,
		);
		expect(disabledCmds.find((c) => c.id === "voice")).toBeUndefined();
		expect(disabledCmds.find((c) => c.id === "batch")).toBeUndefined();
		expect(disabledCmds.find((c) => c.id === "health")).toBeUndefined();
	});
});

