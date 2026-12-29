import type { SlashCommand } from "../types/slashCommand.types";
import type LuminaPlugin from "../../../main";
import { canUseFeature } from "../../../core/store/entitlementStore";
import {
	getSlashOrderedTools,
	type LuminaToolDescriptor,
} from "./luminaToolRegistry";

/** buildSlashCommands 옵션 객체 */
export interface BuildSlashCommandsOptions {
	plugin: LuminaPlugin;
	t: (key: string, params?: Record<string, string | number>) => string;
	onClearChat: () => void;
	onToggleRagMode: () => void;
	onOpenSettings: () => void;
	setShowMcpPopup: (v: boolean) => void;
	setShowModelPicker: (v: boolean) => void;
	setShowPromptPicker: (v: boolean) => void;
	onToggleWebSearch: () => void;
	onExportChat: () => void;
	onRegenerateLast: () => void;
	onCompressContext: () => void;
	onToggleAgentExecutionMode: () => void;
	onToggleAgentSkills?: () => void;
	onToggleLongTermMemory?: () => void;
	/** 권한 필터링된 Lumina 도구 디스크립터 목록 (미전달 시 도구 슬래시 명령어 미생성) */
	toolActions?: readonly LuminaToolDescriptor[];
}

export function buildSlashCommands(options: BuildSlashCommandsOptions): SlashCommand[] {
	const {
		plugin,
		t,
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
		onToggleAgentSkills,
		onToggleLongTermMemory,
		toolActions = [],
	} = options;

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

	// 도구 레지스트리 기반 슬래시 명령어를 settings 바로 앞에 순서대로 삽입
	for (const tool of getSlashOrderedTools(toolActions)) {
		if (!canUseFeature(tool.id)) continue;
		cmds.splice(cmds.length - 1, 0, {
			id: tool.slashId,
			name: t(tool.slashNameKey),
			description: t(tool.slashDescKey),
			icon: tool.icon,
			action: () => tool.open(plugin),
		});
	}

	return cmds;
}
