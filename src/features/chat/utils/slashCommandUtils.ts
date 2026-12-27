import type { SlashCommand } from "../types/slashCommand.types";
import type LuminaPlugin from "../../../main";
import { canUseFeature } from "../../../core/store/entitlementStore";

export function buildSlashCommands(
	_plugin: LuminaPlugin,
	t: (key: string, params?: Record<string, string | number>) => string,
	onClearChat: () => void,
	onToggleRagMode: () => void,
	onOpenSettings: () => void,
	setShowMcpPopup: (v: boolean) => void,
	setShowModelPicker: (v: boolean) => void,
	setShowPromptPicker: (v: boolean) => void,
	onToggleWebSearch: () => void,
	onExportChat: () => void,
	onRegenerateLast: () => void,
	onCompressContext: () => void,
	onToggleAgentExecutionMode: () => void,
	onOpenSplitChat?: () => void,
	onToggleAgentSkills?: () => void,
	onOpenSourceCapture?: () => void,
	onToggleLongTermMemory?: () => void,
	onOpenDeepResearch?: () => void,
	onOpenDailyHub?: () => void,
	onOpenVoiceStudio?: () => void,
	onOpenBatchStudio?: () => void,
	onOpenVaultHealth?: () => void,
): SlashCommand[] {
	const cmds: SlashCommand[] = [
		{
			id: "clear",
			name: t("chat.slashCommands.clear.name"),
			description: t("chat.slashCommands.clear.desc"),
			icon: "trash-2",
			action: () => onClearChat(),
		},
		{
			id: "rag",
			name: t("chat.slashCommands.rag.name"),
			description: t("chat.slashCommands.rag.desc"),
			icon: "database",
			action: () => onToggleRagMode(),
		},
		{
			id: "websearch",
			name: t("chat.slashCommands.websearch.name"),
			description: t("chat.slashCommands.websearch.desc"),
			icon: "globe",
			action: () => onToggleWebSearch(),
		},
		{
			id: "mode",
			name: t("chat.slashCommands.mode.name"),
			description: t("chat.slashCommands.mode.desc"),
			icon: "edit-2",
			action: () => onToggleAgentExecutionMode(),
		},
		{
			id: "export",
			name: t("chat.slashCommands.export.name"),
			description: t("chat.slashCommands.export.desc"),
			icon: "download",
			action: () => onExportChat(),
		},
		{
			id: "regenerate",
			name: t("chat.slashCommands.regenerate.name"),
			description: t("chat.slashCommands.regenerate.desc"),
			icon: "refresh-cw",
			action: () => onRegenerateLast(),
		},
		{
			id: "compress",
			name: t("chat.slashCommands.compress.name"),
			description: t("chat.slashCommands.compress.desc"),
			icon: "shrink",
			action: () => onCompressContext(),
		},
		{
			id: "mcp",
			name: t("chat.slashCommands.mcp.name"),
			description: t("chat.slashCommands.mcp.desc"),
			icon: "lumina-server",
			action: () => {
				setShowMcpPopup(true);
			},
		},
		{
			id: "model",
			name: t("chat.slashCommands.model.name"),
			description: t("chat.slashCommands.model.desc"),
			icon: "cpu",
			action: () => {
				setShowModelPicker(true);
			},
		},
		{
			id: "prompt",
			name: t("chat.slashCommands.prompt.name"),
			description: t("chat.slashCommands.prompt.desc"),
			icon: "book-open",
			action: () => {
				setShowPromptPicker(true);
			},
		},
		{
			id: "settings",
			name: t("common.settings"),
			description: t("chat.slashCommands.settings.desc"),
			icon: "settings",
			action: () => onOpenSettings(),
		},
	];

	// Agent Skills ON/OFF 토글 명령어 (콜백이 전달된 경우 mode 바로 뒤에 삽입)
	if (onToggleAgentSkills) {
		const modeIdx = cmds.findIndex((c) => c.id === "mode");
		const skillsCmd: SlashCommand = {
			id: "skills",
			name: t("chat.slashCommands.skills.name"),
			description: t("chat.slashCommands.skills.desc"),
			icon: "zap",
			action: () => onToggleAgentSkills(),
		};
		if (modeIdx !== -1) {
			cmds.splice(modeIdx + 1, 0, skillsCmd);
		} else {
			cmds.push(skillsCmd);
		}
	}

	// 장기메모리 ON/OFF 토글 명령어 (콜백이 전달된 경우 skills 또는 mode 바로 뒤에 삽입)
	if (onToggleLongTermMemory) {
		const skillsIdx = cmds.findIndex((c) => c.id === "skills");
		const anchorIdx = skillsIdx !== -1 ? skillsIdx : cmds.findIndex((c) => c.id === "mode");
		const memoryCmd: SlashCommand = {
			id: "memory",
			name: t("chat.memory.title"),
			description: t("chat.slashCommands.memory.desc"),
			icon: "bookmark",
			action: () => onToggleLongTermMemory(),
		};
		if (anchorIdx !== -1) {
			cmds.splice(anchorIdx + 1, 0, memoryCmd);
		} else {
			cmds.push(memoryCmd);
		}
	}

	// Pro 권한이 활성화된 경우에만 Split / Arena 슬래시 명령어를 노출
	if (onOpenSplitChat && canUseFeature("split-chat")) {
		cmds.splice(cmds.length - 1, 0, {
			id: "arena",
			name: t("chat.slashCommands.arena.name"),
			description: t("chat.slashCommands.arena.desc"),
			icon: "lumina-split-chat",
			action: () => onOpenSplitChat(),
		});
	}

	// Source-to-Note 권한이 활성화된 경우 /capture 슬래시 명령어 노출
	if (onOpenSourceCapture && canUseFeature("source-capture")) {
		cmds.splice(cmds.length - 1, 0, {
			id: "capture",
			name: t("chat.slashCommands.capture.name"),
			description: t("chat.slashCommands.capture.desc"),
			icon: "lumina-source-capture",
			action: () => onOpenSourceCapture(),
		});
	}

	// Deep Research 권한이 활성화된 경우 /research 슬래시 명령어 노출 (Studio 탭 열기)
	if (onOpenDeepResearch && canUseFeature("deep-research")) {
		cmds.splice(cmds.length - 1, 0, {
			id: "research",
			name: t("deepResearch.title"),
			description: t("deepResearch.cmdOpenStudio"),
			icon: "lumina-deep-research",
			action: () => onOpenDeepResearch(),
		});
	}

	// Daily Note 권한이 활성화된 경우 /daily 슬래시 명령어 노출 (Daily Hub 모달 열기)
	if (onOpenDailyHub && canUseFeature("daily-note")) {
		cmds.splice(cmds.length - 1, 0, {
			id: "daily",
			name: t("dailyNote.hub.title"),
			description: t("dailyNote.cmdOpenHub"),
			icon: "lumina-daily-note",
			action: () => onOpenDailyHub(),
		});
	}

	// Voice-to-Note 권한이 활성화된 경우 /voice 슬래시 명령어 노출 (Voice Studio 탭 열기)
	if (onOpenVoiceStudio && canUseFeature("voice-note")) {
		cmds.splice(cmds.length - 1, 0, {
			id: "voice",
			name: t("voiceNote.title"),
			description: t("voiceNote.cmdOpenStudio"),
			icon: "lumina-voice-note",
			action: () => onOpenVoiceStudio(),
		});
	}

	// Batch Studio 권한이 활성화된 경우 /batch 슬래시 명령어 노출 (Batch Studio 탭 열기)
	if (onOpenBatchStudio && canUseFeature("batch-studio")) {
		cmds.splice(cmds.length - 1, 0, {
			id: "batch",
			name: t("batchStudio.title"),
			description: t("batchStudio.commandTitle"),
			icon: "lumina-batch-studio",
			action: () => onOpenBatchStudio(),
		});
	}

	// Vault Health 권한이 활성화된 경우 /health 슬래시 명령어 노출 (Vault Health 탭 열기)
	if (onOpenVaultHealth && canUseFeature("vault-health")) {
		cmds.splice(cmds.length - 1, 0, {
			id: "health",
			name: t("vaultHealth.title"),
			description: t("vaultHealth.commandTitle"),
			icon: "lumina-vault-health",
			action: () => onOpenVaultHealth(),
		});
	}

	return cmds;
}