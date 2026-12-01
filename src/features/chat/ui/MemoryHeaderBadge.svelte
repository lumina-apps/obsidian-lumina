<script lang="ts">
	import type LuminaPlugin from "../../../main";
	import type { MemoryScope, MemorySnapshot } from "../../../shared/types/memory.types";
	import type { TranslationKeys } from "../../../shared/locales/locale.types";
	import type { Readable } from "svelte/store";
	import { iconAction, clickOutside } from "../../../shared/utils/domUtils";
	import { openSettingsTab } from "../../../shared/utils/openSettingsTab";
	import { settingsStore } from "../../../core/store/settingsStore";
	import {
		memorySessionPaused,
		memorySnapshotVersion,
		setMemorySessionPaused,
	} from "../../../core/store/chatStore";
	import { openOrEditMemoryFile } from "../../../core/memory/memoryStoreFile";

	type TStore = Readable<
		(key: TranslationKeys, params?: Record<string, string | number>) => string
	>;

	let {
		plugin,
		activeProjectId,
		tStore,
	}: {
		plugin: LuminaPlugin;
		activeProjectId: string;
		tStore: TStore;
	} = $props();

	let memoryEnabled = $derived(Boolean($settingsStore?.memory?.enabled));
	let paused = $derived($memorySessionPaused);
	let isOpen = $state(false);
	let snapshot = $state<MemorySnapshot | null>(null);

	// 메모리 설정/프로젝트/스냅샷 버전 변경 시 최신 스냅샷 로드 및 매니저 구독 정리
	$effect(() => {
		if (!memoryEnabled) {
			snapshot = null;
			isOpen = false;
			return;
		}

		// 의존성 추적용 읽기
		const _projId = activeProjectId;
		const _memPrefs = $settingsStore?.memory;
		const _version = $memorySnapshotVersion;
		void _memPrefs;
		void _version;

		let cancelled = false;
		let unsubscribe: (() => void) | undefined;

		const refreshSnapshot = async () => {
			const mgr = await plugin.ensureMemoryManager?.();
			if (!mgr || cancelled) return;
			const next = await mgr.getSnapshot(_projId);
			if (!cancelled) {
				snapshot = next;
			}
		};

		void (async () => {
			const mgr = await plugin.ensureMemoryManager?.();
			if (!mgr || cancelled) return;
			unsubscribe = mgr.subscribe(() => {
				void refreshSnapshot();
			});
			await refreshSnapshot();
		})();

		return () => {
			cancelled = true;
			unsubscribe?.();
		};
	});

	// 팝오버 열려 있을 때 Escape 키로 닫기
	$effect(() => {
		if (!isOpen) return;
		const handleKeydown = (e: KeyboardEvent) => {
			if (e.key === "Escape") {
				e.preventDefault();
				e.stopPropagation();
				isOpen = false;
			}
		};
		activeDocument.addEventListener("keydown", handleKeydown, true);
		return () => {
			activeDocument.removeEventListener("keydown", handleKeydown, true);
		};
	});

	const badgeTooltip = $derived.by(() => {
		if (paused) {
			return $tStore("chat.memory.badgePausedTooltip");
		}
		return $tStore("chat.memory.badgeTooltip", {
			global: snapshot?.global.entries.length ?? 0,
			project: snapshot?.project.entries.length ?? 0,
			tokens: (snapshot?.totalEstimatedTokens ?? 0).toLocaleString(),
		});
	});

	function togglePopover(e: MouseEvent): void {
		e.stopPropagation();
		isOpen = !isOpen;
	}

	function handleTogglePause(): void {
		setMemorySessionPaused(!paused);
	}

	async function handleOpenScopeFile(scope: MemoryScope): Promise<void> {
		const mgr = await plugin.ensureMemoryManager?.();
		if (!mgr) return;
		const current = await mgr.getSnapshot(activeProjectId);
		const target = scope === "global" ? current.global : current.project;
		isOpen = false;
		await openOrEditMemoryFile(
			plugin.app,
			target.filePath,
			async () => {
				await mgr.ensureFileExists(scope, target.projectId, target.projectName);
			},
			() => {
				mgr.invalidateCache();
			},
		);
	}

	function handleOpenSettings(): void {
		isOpen = false;
		openSettingsTab(plugin.app, "lumina");
	}
</script>

{#if memoryEnabled}
	<div class="lumina-memory-badge-wrap">
		<button
			class="lumina-memory-badge"
			class:is-paused={paused}
			class:is-open={isOpen}
			type="button"
			aria-label={badgeTooltip}
			aria-expanded={isOpen}
			title={badgeTooltip}
			onclick={togglePopover}
		>
			<span class="lumina-memory-badge__icon" use:iconAction={"bookmark"}></span>
			<span class="lumina-memory-badge__count">
				{paused ? $tStore("chat.memory.offShort") : (snapshot?.totalCount ?? 0)}
			</span>
		</button>

		{#if isOpen}
			<div
				class="lumina-memory-popover"
				role="dialog"
				aria-label={$tStore("chat.memory.popoverTitle")}
				tabindex="-1"
				onclick={(e) => e.stopPropagation()}
				onkeydown={(e) => e.stopPropagation()}
				use:clickOutside={() => {
					isOpen = false;
				}}
			>
				<div class="lumina-memory-popover__header">
					<span class="lumina-memory-popover__title">
						{$tStore("chat.memory.popoverTitle")}
					</span>
					<span
						class="lumina-memory-popover__status"
						class:is-paused={paused}
					>
						{paused ? $tStore("chat.memory.statusPaused") : $tStore("chat.memory.statusActive")}
					</span>
				</div>

				<div class="lumina-memory-popover__stats">
					<span>
						{$tStore("chat.memory.statsSummary", {
							global: snapshot?.global.entries.length ?? 0,
							project: snapshot?.project.entries.length ?? 0,
							tokens: (snapshot?.totalEstimatedTokens ?? 0).toLocaleString(),
						})}
					</span>
					{#if snapshot?.truncated}
						<span class="lumina-memory-popover__truncated">
							{$tStore("chat.memory.truncatedHint")}
						</span>
					{/if}
				</div>

				<div class="lumina-memory-popover__actions">
					<button
						type="button"
						class="lumina-memory-popover__btn"
						onclick={handleTogglePause}
					>
						<span class="lumina-memory-popover__btn-icon" use:iconAction={paused ? "play" : "pause"}></span>
						<span>
							{paused ? $tStore("chat.memory.resumeSession") : $tStore("chat.memory.pauseSession")}
						</span>
					</button>

					<button
						type="button"
						class="lumina-memory-popover__btn"
						onclick={() => void handleOpenScopeFile("global")}
					>
						<span class="lumina-memory-popover__btn-icon" use:iconAction={"globe"}></span>
						<span>{$tStore("chat.memory.openGlobal")}</span>
					</button>

					<button
						type="button"
						class="lumina-memory-popover__btn"
						onclick={() => void handleOpenScopeFile("project")}
					>
						<span class="lumina-memory-popover__btn-icon" use:iconAction={"folder"}></span>
						<span>{$tStore("chat.memory.openProject")}</span>
					</button>

					<button
						type="button"
						class="lumina-memory-popover__btn lumina-memory-popover__btn--muted"
						onclick={handleOpenSettings}
					>
						<span class="lumina-memory-popover__btn-icon" use:iconAction={"settings"}></span>
						<span>{$tStore("chat.memory.openSettings")}</span>
					</button>
				</div>
			</div>
		{/if}
	</div>
{/if}

<style>
	.lumina-memory-badge-wrap {
		position: relative;
		display: inline-flex;
		align-items: center;
	}

	.lumina-memory-badge {
		display: inline-flex;
		align-items: center;
		gap: 3px;
		height: 22px;
		padding: 0 6px;
		border-radius: 4px;
		font-size: 10px;
		font-weight: 600;
		cursor: pointer;
		color: var(--interactive-accent);
		background: rgba(var(--interactive-accent-rgb), 0.1);
		border: 1px solid rgba(var(--interactive-accent-rgb), 0.28);
		box-shadow: none;
		transition: background-color 0.15s ease, border-color 0.15s ease, opacity 0.15s ease;
	}

	.lumina-memory-badge:hover,
	.lumina-memory-badge.is-open {
		background: rgba(var(--interactive-accent-rgb), 0.18);
		border-color: var(--interactive-accent);
	}

	.lumina-memory-badge.is-paused {
		color: var(--text-muted);
		background: rgba(var(--mono-rgb-100), 0.06);
		border-color: var(--background-modifier-border);
		opacity: 0.78;
	}

	.lumina-memory-badge__icon {
		display: inline-flex;
		align-items: center;
	}

	.lumina-memory-badge__icon :global(svg) {
		width: 11px;
		height: 11px;
	}

	.lumina-memory-popover {
		position: absolute;
		top: calc(100% + 6px);
		left: 0;
		z-index: 60;
		width: min(230px, calc(100vw - 24px));
		padding: 10px;
		border-radius: 8px;
		background: var(--background-primary);
		border: 1px solid var(--background-modifier-border);
		box-shadow: 0 6px 20px rgba(0, 0, 0, 0.18);
		display: flex;
		flex-direction: column;
		gap: 8px;
	}

	.lumina-memory-popover__header {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 6px;
	}

	.lumina-memory-popover__title {
		font-size: 12px;
		font-weight: 600;
		color: var(--text-normal);
	}

	.lumina-memory-popover__status {
		font-size: 10px;
		font-weight: 600;
		padding: 1px 6px;
		border-radius: 999px;
		color: var(--interactive-accent);
		background: rgba(var(--interactive-accent-rgb), 0.12);
	}

	.lumina-memory-popover__status.is-paused {
		color: var(--text-muted);
		background: var(--background-modifier-hover);
	}

	.lumina-memory-popover__stats {
		font-size: 11px;
		color: var(--text-muted);
		display: flex;
		flex-direction: column;
		gap: 2px;
		line-height: 1.4;
	}

	.lumina-memory-popover__truncated {
		color: var(--text-warning);
		font-size: 10px;
	}

	.lumina-memory-popover__actions {
		display: flex;
		flex-direction: column;
		gap: 4px;
		border-top: 1px solid var(--background-modifier-border);
		padding-top: 6px;
	}

	.lumina-memory-popover__btn {
		display: flex;
		align-items: center;
		gap: 6px;
		width: 100%;
		padding: 5px 8px;
		border-radius: 5px;
		font-size: 11.5px;
		text-align: left;
		background: transparent;
		border: none;
		box-shadow: none;
		color: var(--text-normal);
		cursor: pointer;
		justify-content: flex-start;
	}

	.lumina-memory-popover__btn:hover {
		background: var(--background-modifier-hover);
	}

	.lumina-memory-popover__btn--muted {
		color: var(--text-muted);
	}

	.lumina-memory-popover__btn-icon {
		display: inline-flex;
		align-items: center;
		color: var(--text-muted);
	}

	.lumina-memory-popover__btn-icon :global(svg) {
		width: 13px;
		height: 13px;
	}

	:global(body.is-mobile) .lumina-memory-badge {
		height: 28px;
		min-height: 28px;
		padding: 0 8px;
		font-size: 11px;
		flex-shrink: 0;
		white-space: nowrap;
		box-sizing: border-box;
	}

	:global(body.is-mobile) .lumina-memory-popover__btn {
		min-height: 36px;
		padding: 6px 10px;
		font-size: 13px;
	}
</style>
