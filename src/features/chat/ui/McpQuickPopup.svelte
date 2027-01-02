<script lang="ts">
	import { Platform } from "obsidian";
	import type LuminaPlugin from "../../../main";
	import type { McpServerConfig } from "../../../shared/types/settings.types";
	import { tStore } from "../../../shared/locales/helpers";
	import { settingsStore } from "../../../core/store/settingsStore";
	import { iconAction, clickOutside } from "../../../shared/utils/domUtils";
	import {
		getStatusColor,
		toggleServer,
		toggleLocalServer,
		toggleAgent,
		toggleAgentSkills,
	} from "./mcpPopupLogic";

	let {
		plugin,
		onClose,
		onOpenSettings,
	} = $props<{
		plugin: LuminaPlugin;
		onClose: (focusTextarea?: boolean) => void;
		onOpenSettings: () => void;
	}>();

	let containerEl: HTMLDivElement | null = $state(null);

	let servers = $state<McpServerConfig[]>([]);
	let serverEnabled = $state(false);
	let serverPort = $state(3000);
	let agentEnabled = $state(false);
	let skillsEnabled = $state(false);
	let showAdvanced = $state(false);

	// settingsStore 변경 감지 → UI 동기화
	$effect(() => {
		if ($settingsStore) {
			servers = $settingsStore.mcp.servers;
			serverEnabled = $settingsStore.mcp.serverEnabled;
			serverPort = $settingsStore.mcp.serverPort;
			agentEnabled = $settingsStore.chat.agentEnabled;
			skillsEnabled = Boolean($settingsStore.skills?.enabled);
		}
	});

	$effect(() => {
		const doc = containerEl?.ownerDocument ?? activeDocument;
		const onKeydown = (e: KeyboardEvent): void => {
			if (containerEl && !containerEl.isConnected) {
				doc.removeEventListener("keydown", onKeydown, true);
				return;
			}
			if (e.key === "Escape") {
				e.preventDefault();
				e.stopPropagation();
				onClose(true);
			}
		};
		doc.addEventListener("keydown", onKeydown, true);
		return () => {
			doc.removeEventListener("keydown", onKeydown, true);
		};
	});

	async function handleToggleServer(event: Event, server: McpServerConfig) {
		const target = event.target as HTMLInputElement;
		server.enabled = target.checked;
		const updated = await toggleServer(plugin, server.id);
		servers = updated;
	}

	async function handleToggleLocalServer(event: Event) {
		const target = event.target as HTMLInputElement;
		serverEnabled = target.checked;
		const result = await toggleLocalServer(plugin);
		serverEnabled = result.state.serverEnabled;
		serverPort = result.state.serverPort;
		agentEnabled = result.state.agentEnabled;
		servers = result.servers;
	}

	async function handleToggleAgent(event: Event) {
		const target = event.target as HTMLInputElement;
		agentEnabled = target.checked;
		const state = await toggleAgent(plugin);
		serverEnabled = state.serverEnabled;
		serverPort = state.serverPort;
		agentEnabled = state.agentEnabled;
		skillsEnabled = state.skillsEnabled;
	}

	async function handleToggleSkills(event: Event) {
		const target = event.target as HTMLInputElement;
		skillsEnabled = target.checked;
		const state = await toggleAgentSkills(plugin);
		skillsEnabled = state.skillsEnabled;
	}
</script>

<div class="lumina-mcp-popup" bind:this={containerEl} use:clickOutside={() => onClose(false)}>
	<div class="lumina-mcp-popup__header">
		<span class="lumina-mcp-popup__title">{$tStore('settings.mcp.singleLineTitle')}</span>
		<button class="lumina-mcp-popup__btn-settings" onclick={onOpenSettings} title={$tStore('common.settings')}>
			<span use:iconAction={"settings"}></span>
		</button>
	</div>
	<div class="lumina-mcp-popup__list">
		<!-- 에이전트 모드 -->
		<div class="lumina-mcp-popup__item lumina-mcp-popup__item-agent">
			<div class="lumina-mcp-popup__item-left">
				<span class="lumina-mcp-popup__status-dot" style="background-color: {agentEnabled ? 'var(--interactive-accent)' : 'var(--text-muted)'}"></span>
				<span class="lumina-mcp-popup__item-name" title={$tStore('settings.mcp.agentMode.desc')}>🤖 {$tStore('settings.mcp.agentMode.name')}</span>
			</div>
			<div class="lumina-mcp-popup__item-right">
				<label class="lumina-toggle-switch">
					<input type="checkbox" checked={agentEnabled} onchange={handleToggleAgent} />
					<span class="lumina-toggle-slider"></span>
				</label>
			</div>
		</div>
		<!-- 에이전트 스킬 -->
		<div class="lumina-mcp-popup__item lumina-mcp-popup__item-agent">
			<div class="lumina-mcp-popup__item-left">
				<span class="lumina-mcp-popup__status-dot" style="background-color: {skillsEnabled ? 'var(--interactive-accent)' : 'var(--text-muted)'}"></span>
				<span class="lumina-mcp-popup__item-name" title={$tStore('settings.mcp.agentSkills.enableDesc')}>⚡ {$tStore('settings.mcp.agentSkills.title')}</span>
			</div>
			<div class="lumina-mcp-popup__item-right">
				<label class="lumina-toggle-switch">
					<input type="checkbox" checked={skillsEnabled} onchange={handleToggleSkills} />
					<span class="lumina-toggle-slider"></span>
				</label>
			</div>
		</div>
		<!-- 고급 설정 접이식 영역 (로컬/외부 MCP 서버는 데스크탑 전용) -->
		{#if !Platform.isMobile}
			<button class="lumina-mcp-popup__advanced-toggle" onclick={() => (showAdvanced = !showAdvanced)} type="button">
				<span class="lumina-mcp-popup__advanced-arrow" class:is-open={showAdvanced}>▶</span>
				<span>{$tStore('settings.showAdvanced')}</span>
			</button>

			{#if showAdvanced}
				<!-- 내장 MCP 서버 -->
				<div class="lumina-mcp-popup__item lumina-mcp-popup__item-local">
					<div class="lumina-mcp-popup__item-left">
						<span class="lumina-mcp-popup__status-dot" style="background-color: {serverEnabled ? 'var(--text-success)' : 'var(--text-muted)'}"></span>
						<span
							class="lumina-mcp-popup__item-name lumina-mcp-popup__item-name--with-port"
							title={`${$tStore('settings.mcp.localServerName')} (:${serverPort})`}
						>
							<span class="lumina-mcp-popup__item-label">{$tStore('settings.mcp.localServerName')}</span>
							<span class="lumina-mcp-popup__item-port">(:{serverPort})</span>
						</span>
					</div>
					<div class="lumina-mcp-popup__item-right">
						<label class="lumina-toggle-switch">
							<input type="checkbox" checked={serverEnabled} onchange={handleToggleLocalServer} />
							<span class="lumina-toggle-slider"></span>
						</label>
					</div>
				</div>

				{#if servers.length > 0}
					<div class="lumina-mcp-popup__divider"></div>
				{/if}

				<!-- 외부 MCP 서버 -->
				{#if servers.length === 0}
					<div class="lumina-mcp-popup__empty">{$tStore('settings.mcp.emptyServers')}</div>
				{:else}
					{#each servers as server}
						<div class="lumina-mcp-popup__item">
							<div class="lumina-mcp-popup__item-left">
								<span class="lumina-mcp-popup__status-dot" style="background-color: {getStatusColor(server.status)}"></span>
								<span class="lumina-mcp-popup__item-name" title={server.name}>{server.name}</span>
							</div>
							<div class="lumina-mcp-popup__item-right">
								<label class="lumina-toggle-switch">
									<input type="checkbox" checked={server.enabled} onchange={(e) => handleToggleServer(e, server)} />
									<span class="lumina-toggle-slider"></span>
								</label>
							</div>
						</div>
					{/each}
				{/if}
			{/if}
		{/if}
	</div>
</div>

<style>
	.lumina-mcp-popup {
		position: absolute;
		bottom: 100%;
		right: 0;
		min-width: 250px;
		width: max-content;
		max-width: min(320px, calc(100vw - 32px));
		margin-bottom: 8px;
		background: var(--background-primary);
		border: 1px solid var(--background-modifier-border);
		border-radius: 8px;
		box-shadow: 0 4px 16px rgba(0, 0, 0, 0.15);
		z-index: 1000;
		display: flex;
		flex-direction: column;
		overflow: hidden;
		animation: popover-fade-in 0.15s cubic-bezier(0.4, 0, 0.2, 1);
	}

	@keyframes popover-fade-in {
		from { opacity: 0; transform: translateY(4px); }
		to { opacity: 1; transform: translateY(0); }
	}

	.lumina-mcp-popup__header {
		display: flex;
		justify-content: space-between;
		align-items: center;
		padding: 8px 12px;
		background: var(--background-secondary);
		border-bottom: 1px solid var(--background-modifier-border);
	}

	.lumina-mcp-popup__title {
		font-size: 11px;
		font-weight: 600;
		color: var(--text-muted);
		text-transform: uppercase;
	}

	.lumina-mcp-popup__btn-settings {
		all: unset;
		cursor: pointer;
		color: var(--text-muted);
		display: flex;
		align-items: center;
		padding: 2px;
		border-radius: 4px;
		transition: color 0.1s;
	}

	.lumina-mcp-popup__btn-settings:hover {
		color: var(--text-normal);
		background: var(--background-modifier-hover);
	}

	.lumina-mcp-popup__btn-settings:focus-visible {
		outline: 2px solid var(--interactive-accent);
		outline-offset: 1px;
	}

	.lumina-mcp-popup__btn-settings :global(svg) {
		width: 14px;
		height: 14px;
	}

	.lumina-mcp-popup__list {
		max-height: 200px;
		overflow-y: auto;
		padding: 4px 0;
	}

	.lumina-mcp-popup__empty {
		font-size: 12px;
		color: var(--text-muted);
		padding: 12px;
		text-align: center;
	}

	.lumina-mcp-popup__item {
		display: flex;
		justify-content: space-between;
		align-items: center;
		padding: 8px 12px;
		font-size: 13px;
	}

	.lumina-mcp-popup__item-local {
		background: var(--background-secondary-alt);
		border-radius: 4px;
		margin: 4px 8px;
		padding: 6px 8px;
	}

	.lumina-mcp-popup__item-agent {
		background: var(--background-modifier-hover);
		border-radius: 4px;
		margin: 4px 8px;
		padding: 6px 8px;
		font-weight: 600;
	}

	.lumina-mcp-popup__advanced-toggle {
		all: unset;
		display: flex;
		align-items: center;
		gap: 6px;
		width: 100%;
		padding: 6px 12px;
		font-size: 11px;
		font-weight: 500;
		color: var(--text-muted);
		cursor: pointer;
		box-sizing: border-box;
		transition: color 0.1s;
	}
	.lumina-mcp-popup__advanced-toggle:hover {
		color: var(--text-normal);
		background: var(--background-modifier-hover);
	}

	.lumina-mcp-popup__advanced-toggle:focus-visible {
		outline: 2px solid var(--interactive-accent);
		outline-offset: -2px;
	}
	.lumina-mcp-popup__advanced-arrow {
		display: inline-block;
		font-size: 8px;
		transition: transform 0.15s;
	}
	.lumina-mcp-popup__advanced-arrow.is-open {
		transform: rotate(90deg);
	}

	.lumina-mcp-popup__divider {
		height: 1px;
		background: var(--background-modifier-border);
		margin: 4px 0;
	}

	.lumina-mcp-popup__item:hover {
		background: var(--background-modifier-hover);
	}

	.lumina-mcp-popup__item-left {
		display: flex;
		align-items: center;
		gap: 8px;
		overflow: hidden;
		min-width: 0;
		flex: 1;
	}

	.lumina-mcp-popup__status-dot {
		width: 8px;
		height: 8px;
		border-radius: 50%;
		flex-shrink: 0;
	}

	.lumina-mcp-popup__item-name {
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
		color: var(--text-normal);
	}

	.lumina-mcp-popup__item-name--with-port {
		display: inline-flex;
		align-items: center;
		gap: 4px;
		min-width: 0;
		max-width: 100%;
	}

	.lumina-mcp-popup__item-label {
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
		min-width: 0;
	}

	.lumina-mcp-popup__item-port {
		flex-shrink: 0;
		white-space: nowrap;
		color: var(--text-muted);
	}

	.lumina-mcp-popup__item-right {
		display: flex;
		align-items: center;
		gap: 8px;
		flex-shrink: 0;
		margin-left: 8px;
	}

	/* Simple Toggle Switch styles */
	.lumina-toggle-switch {
		position: relative;
		display: inline-block;
		width: 28px;
		height: 16px;
	}

	.lumina-toggle-switch input {
		position: absolute;
		top: 0;
		left: 0;
		width: 100%;
		height: 100%;
		opacity: 0;
		cursor: pointer;
		z-index: 2;
		margin: 0;
	}

	.lumina-toggle-slider {
		position: absolute;
		cursor: pointer;
		top: 0; left: 0; right: 0; bottom: 0;
		background-color: var(--background-modifier-border);
		transition: .2s;
		border-radius: 16px;
	}

	.lumina-toggle-slider:before {
		position: absolute;
		content: "";
		height: 12px;
		width: 12px;
		left: 2px;
		bottom: 2px;
		background-color: var(--text-on-accent);
		transition: .2s;
		border-radius: 50%;
	}

	input:checked + .lumina-toggle-slider {
		background-color: var(--interactive-accent);
	}

	input:checked + .lumina-toggle-slider:before {
		transform: translateX(12px);
	}

	/* 모바일 MCP 팝업: 공통 폭 제한 및 좁은 컨테이너(<= 520px)에서 입력 컨테이너 전체 폭 확장 */
	:global(body.is-mobile) .lumina-mcp-popup {
		max-width: 100%;
		box-sizing: border-box;
	}

	@container (max-width: 520px) {
		:global(body.is-mobile) .lumina-mcp-popup {
			left: 0;
			right: 0;
			width: 100%;
		}
	}
</style>