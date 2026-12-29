/**
 * luminaToolRegistry.ts
 *
 * 채팅 헤더 도구 메뉴(LuminaToolsMenu)와 슬래시 명령어(slashCommandUtils)가 공유하는
 * Lumina 도구 메타데이터 단일 소스(Single Source of Truth) 및 권한 필터링 파생 스토어.
 */

import { derived, type Readable } from 'svelte/store';
import type LuminaPlugin from '../../../main';
import {
	entitlementStore,
	isFeatureAccessibleInState,
} from '../../../core/store/entitlementStore';
import { activateMainView } from '../../../core/views/viewHelper';
import {
	BATCH_STUDIO_VIEW_TYPE,
	SPLIT_CHAT_VIEW_TYPE,
	VAULT_HEALTH_VIEW_TYPE,
} from '../../../shared/constants/viewTypes';
import type { TranslationKeys } from '../../../shared/locales/locale.types';
import type { ProFeatureId } from '../../../shared/types/entitlement.types';

/** Lumina 채팅 도구 단일 디스크립터 */
export interface LuminaToolDescriptor {
	/** 권한 식별자 및 DOM data-lumina-tool 값 */
	readonly id: ProFeatureId;
	/** Obsidian / 커스텀 아이콘 ID */
	readonly icon: string;
	/** 도구 메뉴 표시 순서 */
	readonly menuOrder: number;
	/** 도구 메뉴 제목 번역 키 */
	readonly menuTitleKey: TranslationKeys;
	/** 도구 메뉴 설명 번역 키 */
	readonly menuDescKey: TranslationKeys;
	/** 슬래시 명령어 ID */
	readonly slashId: string;
	/** 슬래시 명령어 삽입 순서 (settings 바로 앞) */
	readonly slashOrder: number;
	/** 슬래시 명령어 이름 번역 키 */
	readonly slashNameKey: TranslationKeys;
	/** 슬래시 명령어 설명 번역 키 */
	readonly slashDescKey: TranslationKeys;
	/** 도구 실행 핸들러 */
	readonly open: (plugin: LuminaPlugin) => void;
}

/** 7개 Lumina 도구 단일 레지스트리 */
export const LUMINA_TOOL_DESCRIPTORS: readonly LuminaToolDescriptor[] = [
	{
		id: 'daily-note',
		icon: 'lumina-daily-note',
		menuOrder: 0,
		menuTitleKey: 'dailyNote.hub.title',
		menuDescKey: 'chat.toolsMenu.dailyNoteDesc',
		slashId: 'daily',
		slashOrder: 3,
		slashNameKey: 'dailyNote.hub.title',
		slashDescKey: 'dailyNote.cmdOpenHub',
		open: (plugin) => {
			void plugin.ensureDailyNoteManager().then((manager) => {
				void manager?.openHub('briefing');
			});
		},
	},
	{
		id: 'deep-research',
		icon: 'lumina-deep-research',
		menuOrder: 1,
		menuTitleKey: 'deepResearch.title',
		menuDescKey: 'chat.toolsMenu.deepResearchDesc',
		slashId: 'research',
		slashOrder: 2,
		slashNameKey: 'deepResearch.title',
		slashDescKey: 'deepResearch.cmdOpenStudio',
		open: (plugin) => {
			void plugin.ensureDeepResearchManager().then((manager) => {
				void manager?.openStudio();
			});
		},
	},
	{
		id: 'source-capture',
		icon: 'lumina-source-capture',
		menuOrder: 2,
		menuTitleKey: 'sourceCapture.title',
		menuDescKey: 'chat.toolsMenu.captureDesc',
		slashId: 'capture',
		slashOrder: 1,
		slashNameKey: 'chat.slashCommands.capture.name',
		slashDescKey: 'chat.slashCommands.capture.desc',
		open: (plugin) => {
			void plugin.ensureSourceCaptureManager().then((manager) => {
				void manager?.openStudioView();
			});
		},
	},
	{
		id: 'voice-note',
		icon: 'lumina-voice-note',
		menuOrder: 3,
		menuTitleKey: 'voiceNote.title',
		menuDescKey: 'chat.toolsMenu.voiceNoteDesc',
		slashId: 'voice',
		slashOrder: 4,
		slashNameKey: 'voiceNote.title',
		slashDescKey: 'voiceNote.cmdOpenStudio',
		open: (plugin) => {
			void plugin.ensureVoiceNoteManager().then((manager) => {
				void manager?.openStudioView();
			});
		},
	},
	{
		id: 'batch-studio',
		icon: 'lumina-batch-studio',
		menuOrder: 4,
		menuTitleKey: 'batchStudio.title',
		menuDescKey: 'chat.toolsMenu.batchStudioDesc',
		slashId: 'batch',
		slashOrder: 5,
		slashNameKey: 'batchStudio.title',
		slashDescKey: 'batchStudio.commandTitle',
		open: (plugin) => {
			void activateMainView(plugin.app.workspace, BATCH_STUDIO_VIEW_TYPE);
		},
	},
	{
		id: 'vault-health',
		icon: 'lumina-vault-health',
		menuOrder: 5,
		menuTitleKey: 'vaultHealth.title',
		menuDescKey: 'chat.toolsMenu.vaultHealthDesc',
		slashId: 'health',
		slashOrder: 6,
		slashNameKey: 'vaultHealth.title',
		slashDescKey: 'vaultHealth.commandTitle',
		open: (plugin) => {
			void activateMainView(plugin.app.workspace, VAULT_HEALTH_VIEW_TYPE);
		},
	},
	{
		id: 'split-chat',
		icon: 'lumina-split-chat',
		menuOrder: 6,
		menuTitleKey: 'splitChat.title',
		menuDescKey: 'chat.toolsMenu.splitChatDesc',
		slashId: 'arena',
		slashOrder: 0,
		slashNameKey: 'chat.slashCommands.arena.name',
		slashDescKey: 'chat.slashCommands.arena.desc',
		open: (plugin) => {
			void activateMainView(plugin.app.workspace, SPLIT_CHAT_VIEW_TYPE);
		},
	},
];

/** 현재 권한 상태에서 접근 가능한 도구 목록 (단일 entitlementStore 구독) */
export const accessibleLuminaTools: Readable<readonly LuminaToolDescriptor[]> = derived(
	entitlementStore,
	($e) => LUMINA_TOOL_DESCRIPTORS.filter((tool) => isFeatureAccessibleInState($e, tool.id)),
);

/** 도구 메뉴 표시 순서대로 정렬된 도구 배열 반환 */
export function getMenuOrderedTools(
	tools: readonly LuminaToolDescriptor[],
): LuminaToolDescriptor[] {
	return [...tools].sort((a, b) => a.menuOrder - b.menuOrder);
}

/** 슬래시 명령어 표시 순서대로 정렬된 도구 배열 반환 */
export function getSlashOrderedTools(
	tools: readonly LuminaToolDescriptor[],
): LuminaToolDescriptor[] {
	return [...tools].sort((a, b) => a.slashOrder - b.slashOrder);
}
