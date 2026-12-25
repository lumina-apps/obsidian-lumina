/**
 * settingsStore.ts
 *
 * plugin.settings의 반응형 복사본.
 * - 단방향: plugin.settings → store (스토어가 원본을 덮어쓰지 않음)
 * - plugin.saveSettings() 이후 syncSettingsStore() 호출로 동기화
 *
 * Svelte 컴포넌트에서 $settingsStore 구독 시 설정 변경에 반응형으로 동작.
 * plugin 인스턴스에 접근할 수 없는 컴포넌트에서도 설정 읽기 가능.
 */

import { writable, derived } from 'svelte/store';
import type { LuminaSettings } from '../settings/settings.types';
import { debugLogger } from '../../shared/debugLogger';
import {
	isProviderSupportedOnCurrentPlatform,
	isRagEffectiveOnCurrentPlatform,
} from '../../shared/utils/modelUtils';

// ─── State ────────────────────────────────────────────────────────────────────

/** 플러그인 초기화 전: null, 초기화 후: LuminaSettings */
export const settingsStore = writable<LuminaSettings | null>(null);

// debugLogger가 core/store에 역의존하지 않도록 settingsStore 변화에 맞춰 동기화
settingsStore.subscribe((settings) => {
	debugLogger.setEnabled(settings?.misc.debugMode ?? false);
});

// ─── Derived ──────────────────────────────────────────────────────────────────

/** 검증된 프로바이더 목록 (현재 플랫폼에서 실행 가능한 프로바이더만 노출) */
export const verifiedProviders = derived(settingsStore, ($s) =>
	$s?.connections.providers.filter(
		p => p.isVerified && p.availableModels.length > 0 && isProviderSupportedOnCurrentPlatform(p.type),
	) ?? [],
);

/** RAG 활성화 여부 (모바일 auto/미지원 로컬 임베딩 모드에서는 설정을 훼손하지 않고 런타임 비활성화) */
export const isRagEnabled = derived(
	settingsStore,
	($s) => isRagEffectiveOnCurrentPlatform($s?.connections),
);

/** 즐겨찾기 모델 목록 */
export const favoriteModels = derived(
	settingsStore,
	($s) => $s?.connections.favoriteModels ?? [],
);

// ─── Init ─────────────────────────────────────────────────────────────────────

/** 플러그인 로드 시 스토어 초기화 (한 번만 호출) */
export function initSettingsStore(settings: LuminaSettings): void {
	settingsStore.set(settings);
}

// ─── Actions ──────────────────────────────────────────────────────────────────

/**
 * 설정 저장 후 스토어 동기화.
 * plugin.saveSettings() 이후 반드시 호출.
 *
 * 각 섹션을 구조 분해하여 새 객체 참조를 전달하므로
 * Svelte 5의 $derived / $effect 가 정상적으로 반응함.
 *
 * @example
 * await this.plugin.saveSettings();
 * syncSettingsStore(this.plugin.settings);
 */
export function syncSettingsStore(settings: LuminaSettings): void {
	settingsStore.set({
		connections: {
			...settings.connections,
			providers: [...settings.connections.providers],
			embedding: { ...settings.connections.embedding },
			favoriteModels: [...(settings.connections.favoriteModels ?? [])],
		},
		chat: {
			...settings.chat,
			systemPrompts: (settings.chat.systemPrompts ?? []).map(p => ({ ...p })),
			quickActions: (settings.chat.quickActions ?? []).map(a => ({ ...a })),
			...(settings.chat.splitChat
				? {
						splitChat: {
							...settings.chat.splitChat,
							...(settings.chat.splitChat.lastSlots
								? {
										lastSlots: settings.chat.splitChat.lastSlots.map((slot) => ({
											...slot,
										})),
									}
								: {}),
						},
					}
				: {}),
		},
		rag: { ...settings.rag },
		misc: { ...settings.misc },
		mcp: { ...settings.mcp, servers: [...settings.mcp.servers] },
		webSearch: { ...settings.webSearch, providers: settings.webSearch.providers.map((p) => ({ ...p })) },
		canvas: { ...settings.canvas },
		projects: { ...settings.projects, list: [...settings.projects.list.map(p => ({ ...p }))] },
		...(settings.voiceNote
			? {
					voiceNote: {
						...settings.voiceNote,
						...(settings.voiceNote.customVocabulary
							? { customVocabulary: [...settings.voiceNote.customVocabulary] }
							: {}),
					},
				}
			: {}),
		...(settings.batchWatch
			? {
					batchWatch: {
						...settings.batchWatch,
						rules: (settings.batchWatch.rules ?? []).map((rule) => ({
							...rule,
							recipes: [...(rule.recipes ?? [])],
							recipeOptions: {
								...rule.recipeOptions,
							},
							moveAction: {
								...rule.moveAction,
								tagMappings: (rule.moveAction?.tagMappings ?? []).map((m) => ({ ...m })),
								aiCandidateFolders: [...(rule.moveAction?.aiCandidateFolders ?? [])],
							},
						})),
					},
				}
			: {}),
		...(settings.skills
			? {
					skills: {
						...settings.skills,
						paths: [...(settings.skills.paths ?? [])],
						disabledSkills: [...(settings.skills.disabledSkills ?? [])],
					},
				}
			: {}),
		...(settings.memory
			? {
					memory: {
						...settings.memory,
					},
				}
			: {}),
		...(settings.sourceCapture
			? {
					sourceCapture: {
						...settings.sourceCapture,
					},
				}
			: {}),
		...(settings.deepResearch
			? {
					deepResearch: {
						...settings.deepResearch,
					},
				}
			: {}),
		...(settings.dailyNote
			? {
					dailyNote: {
						...settings.dailyNote,
					},
				}
			: {}),
	});
}
