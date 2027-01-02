/**
 * useInputTokenEstimator.svelte.ts
 *
 * 채팅 입력창의 실시간 예상 토큰(본문·첨부·활성 노트·시스템 프롬프트·장기메모리)을
 * 반응형으로 계산하는 Svelte 5 Runes composable.
 */

import { TFile } from "obsidian";
import type LuminaPlugin from "../../../../main";
import type { ContextAttachment } from "../../../../shared/types/chat.types";
import type { ProviderType } from "../../../../shared/types/settings.types";
import { calculateFolderSize, estimateInputTokensDetails } from "../../utils/inputUtils";
import type { ActiveFileInfo } from "./useActiveFileTracker";

/** 토큰 추정기 입력 의존성 getter */
export interface UseInputTokenEstimatorDeps {
	getPlugin: () => LuminaPlugin;
	getInputText: () => string;
	getAttachments: () => ContextAttachment[];
	getIncludeActiveNote: () => boolean;
	getActiveNoteStatus: () => { status: "ready" | "none" | "excluded"; name: string; path: string };
	getActiveFileInfo: () => ActiveFileInfo | null;
	getSystemPrompt: () => string | undefined;
	getSelectedProviderType: () => ProviderType | undefined;
	/** 현재 선택된 모델 ID (모델 세대별 토큰 추정용) */
	getSelectedModelId?: () => string | undefined;
	getMemoryEnabled: () => boolean;
	getMemoryVersion: () => number;
	getMemoryPrefs: () => unknown;
	getProjectId: () => string | undefined;
	getProjectName: () => string | undefined;
	getProjectExcludedPaths: () => string[] | undefined;
}

/**
 * 채팅 입력창 실시간 토큰 추정기 생성.
 */
export function useInputTokenEstimator(deps: UseInputTokenEstimatorDeps) {
	let memoryEstimatedTokens = $state(0);

	$effect(() => {
		const plugin = deps.getPlugin();
		const enabled = deps.getMemoryEnabled();
		if (!enabled) {
			memoryEstimatedTokens = 0;
			return;
		}
		const projectId = deps.getProjectId();
		const projectName = deps.getProjectName();
		const _version = deps.getMemoryVersion();
		const _prefs = deps.getMemoryPrefs();
		void _version;
		void _prefs;

		let cancelled = false;
		void (async () => {
			const mgr = await plugin.ensureMemoryManager?.();
			if (!mgr || cancelled) return;
			const snap = await mgr.getSnapshot(projectId, projectName);
			if (!cancelled) {
				memoryEstimatedTokens = snap.totalEstimatedTokens;
			}
		})();

		return () => {
			cancelled = true;
		};
	});

	const tokenEstimation = $derived.by(() => {
		const plugin = deps.getPlugin();
		const excludedPaths = deps.getProjectExcludedPaths();
		return estimateInputTokensDetails({
			inputText: deps.getInputText(),
			attachments: deps.getAttachments(),
			includeActiveNote:
				deps.getIncludeActiveNote() && deps.getActiveNoteStatus().status === "ready",
			activeFileInfo: deps.getActiveFileInfo(),
			systemPrompt: deps.getSystemPrompt(),
			providerType: deps.getSelectedProviderType(),
			modelId: deps.getSelectedModelId?.(),
			extraSystemTokens: memoryEstimatedTokens,
			getFileSize: (path) => {
				const file = plugin.app.vault.getAbstractFileByPath(path);
				return file instanceof TFile && typeof file.stat?.size === "number"
					? file.stat.size
					: undefined;
			},
			getFolderSize: (path, maxBytes) => {
				return calculateFolderSize(
					plugin.app,
					path,
					maxBytes,
					15,
					excludedPaths,
				);
			},
		});
	});

	return {
		get tokenEstimation() {
			return tokenEstimation;
		},
		get memoryEstimatedTokens() {
			return memoryEstimatedTokens;
		},
	};
}
