<script lang="ts">
	import { tick, onMount, onDestroy, untrack } from "svelte";
	import { Notice, Platform } from "obsidian";
	import type LuminaPlugin from "../../../main";
	import { ChatController } from "../chatController";
	import ChatHistoryList from "./ChatHistoryList.svelte";
	import ChatHeader from "./ChatHeader.svelte";
	import ChatMessageList from "./ChatMessageList.svelte";
	import ChatInputArea from "./ChatInputArea.svelte";
	import InlineApprovalQueue from "./InlineApprovalQueue.svelte";

	import { approvalStore } from "../utils/approvalManager";
	import type { ContextAttachment, ChatMemoryEvent } from "../../../shared/types/chat.types";
	import type { SkillMetadata } from "../../../shared/types/skill.types";
	import { splitProviderModel } from "../utils/inputUtils";
	import { resizeTextarea } from "../../../shared/utils/textareaUtils";
	import { useAutoScroll } from "../../../shared/utils/useAutoScroll.svelte.ts";
	import { openSettingsTab } from "../../../shared/utils/openSettingsTab";
	import { debugLogger } from "../../../shared/debugLogger";

	import {
		messages,
		isLoading,
		resetChat,
		pendingAttachments,
		activeCliExecution,
		sessionProviderId,
		sessionModelId,
		markMemoryEventUndone,
	} from "../../../core/store/chatStore";
	import { openOrEditMemoryFile } from "../../../core/memory/memoryStoreFile";
	import { get } from "svelte/store";
	import {
		indexingState,
		indexingProgress,
		estimatedTimeRemaining,
		showIndexingIndicator,
	} from "../../../core/store/ragStore";
	import {
		verifiedProviders,
		isRagEnabled,
		settingsStore,
		favoriteModels,
	} from "../../../core/store/settingsStore";
	import {
		projectList,
		activeProjectId,
		getActiveProject,
	} from "../../../core/store/projectStore";
	import { PROVIDER_LABELS, isCliProvider } from "../../../shared/types/settings.types";
	import { tStore } from "../../../shared/locales/index";
	import { executeProjectSwitch } from "./composables/useProjectSwitch";
	import { useChatActions } from "./composables/useChatActions";
	import { createDropHandler, createDragOverHandler } from "./composables/useFileAttachment";
	import type { TranslationKeys } from "../../../shared/locales/locale.types";
	import { hasFeatureAccess } from "../../../core/store/entitlementStore";
	import { activateMainView } from "../../../core/views/viewHelper";
	import {
		BATCH_STUDIO_VIEW_TYPE,
		SPLIT_CHAT_VIEW_TYPE,
		VAULT_HEALTH_VIEW_TYPE,
	} from "../../../shared/constants/viewTypes";

	let { plugin }: { plugin: LuminaPlugin } = $props();

	// ── UI state ───────────────────────────────────────────────────────────
	let isDestroyed = false;
	let selectedProviderId = $state("");
	let selectedModelId = $state("");
	let showHistory = $state(false);
	let inputText = $state("");
	let attachments = $state<ContextAttachment[]>([]);
	let selectedSkills = $state<SkillMetadata[]>([]);
	let includeActiveNote = $state(false);
	let useRagContext = $state(false);
	let savedScrollTop = $state<number | null>(null);

	function openHistory(): void {
		if (messagesEl) {
			savedScrollTop = messagesEl.scrollTop;
		}
		showHistory = true;
	}

	function closeHistory(resetToBottom: boolean = false): void {
		showHistory = false;
		const targetScroll = resetToBottom || savedScrollTop === null || !autoScroll.isUserScrolledUp
			? "bottom"
			: savedScrollTop;

		tick().then(() => {
			if (messagesEl) {
				if (targetScroll === "bottom") {
					autoScroll.resetUserScrolledUp();
					messagesEl.scrollTop = messagesEl.scrollHeight;
				} else {
					messagesEl.scrollTop = targetScroll;
				}
			}
			setTimeout(() => {
				if (messagesEl) {
					if (targetScroll === "bottom") {
						messagesEl.scrollTop = messagesEl.scrollHeight;
					} else {
						messagesEl.scrollTop = targetScroll;
					}
				}
			}, 50);
		});
	}

	// ── Refs ───────────────────────────────────────────────────────────────
	let messagesEl: HTMLElement | null = $state(null);
	let textareaEl: HTMLTextAreaElement | null = $state(null);

	// ── Auto-scroll controller (Svelte 5 Runes) ────────────────────────────
	const autoScroll = useAutoScroll(() => messagesEl);

	let scrollTimer: number | null = null;

	$effect(() => {
		const msgs = $messages;
		if (msgs.length > 0) {
			const lastMsg = msgs[msgs.length - 1];
			// content + isStreaming 변경을 감지하기 위한 의존성 등록
			void (lastMsg.content + lastMsg.isStreaming);
		}

		if (!scrollTimer) {
			scrollTimer = window.setTimeout(() => {
				scrollTimer = null;
				if (!autoScroll.isUserScrolledUp) {
					void autoScroll.scrollToBottom("instant");
				}
			}, 50);
		}
	});

	// ── Controller & Pro 권한 ──────────────────────────────────────────────
	let ctrl: ChatController | null = $state(null);
	const splitChatEntitled = hasFeatureAccess("split-chat");
	const dailyNoteEntitled = hasFeatureAccess("daily-note");
	const sourceCaptureEntitled = hasFeatureAccess("source-capture");
	const deepResearchEntitled = hasFeatureAccess("deep-research");
	const voiceNoteEntitled = hasFeatureAccess("voice-note");
	const batchStudioEntitled = hasFeatureAccess("batch-studio");
	const vaultHealthEntitled = hasFeatureAccess("vault-health");

	const hasAnyTool = $derived(
		$dailyNoteEntitled ||
			$sourceCaptureEntitled ||
			$deepResearchEntitled ||
			$splitChatEntitled ||
			$voiceNoteEntitled ||
			$batchStudioEntitled ||
			$vaultHealthEntitled,
	);

	function openDailyHub(): void {
		void plugin.ensureDailyNoteManager().then((manager) => {
			void manager?.openHub("briefing");
		});
	}

	function openSplitChat(): void {
		void activateMainView(plugin.app.workspace, SPLIT_CHAT_VIEW_TYPE);
	}

	function openSourceCapture(): void {
		void plugin.ensureSourceCaptureManager().then((manager) => {
			void manager?.openStudioView();
		});
	}

	function openDeepResearch(): void {
		void plugin.ensureDeepResearchManager().then((manager) => {
			void manager?.openStudio();
		});
	}

	function openVoiceStudio(): void {
		void plugin.ensureVoiceNoteManager().then((manager) => {
			void manager?.openStudioView();
		});
	}

	function openBatchStudio(): void {
		void activateMainView(plugin.app.workspace, BATCH_STUDIO_VIEW_TYPE);
	}

	function openVaultHealth(): void {
		void activateMainView(plugin.app.workspace, VAULT_HEALTH_VIEW_TYPE);
	}

	// ── Derived values ────────────────────────────────────────────────────
	const hasProvider = $derived($verifiedProviders.length > 0);
	const modelOptions = $derived(
		$verifiedProviders.flatMap((p) =>
			p.availableModels.map((m) => {
				const shortLabel = (PROVIDER_LABELS[p.type] || p.type).replace(/\s*\(.*\)\s*/, "");
				return { label: `[${shortLabel}] ${m}`, value: `${p.id}::${m}` };
			}),
		),
	);

	const sendHint = $derived(
		($settingsStore?.chat.sendKey ?? plugin.settings.chat.sendKey) === "enter"
			? $tStore("settings.chat.sendMode.enter")
			: $tStore("settings.chat.sendMode.ctrlEnter"),
	);

	const agentEnabled = $derived($settingsStore?.chat.agentEnabled ?? false);
	const agentExecutionMode = $derived($settingsStore?.chat.agentExecutionMode ?? "read");
	const selectedProvider = $derived($verifiedProviders.find((p) => p.id === selectedProviderId));
	const isCliSelected = $derived(isCliProvider(selectedProvider?.type ?? ""));

	const sessionTokenStats = $derived.by(() => {
		let totalTokens = 0;
		let inputTokens = 0;
		let outputTokens = 0;
		let cacheReadTokens = 0;
		let cacheCreationTokens = 0;
		for (const msg of $messages) {
			if (msg.tokenUsage) {
				totalTokens += msg.tokenUsage.totalTokens;
				inputTokens += msg.tokenUsage.inputTokens;
				outputTokens += msg.tokenUsage.outputTokens;
				cacheReadTokens += msg.tokenUsage.cacheReadTokens ?? 0;
				cacheCreationTokens += msg.tokenUsage.cacheCreationTokens ?? 0;
			}
		}
		return {
			totalTokens,
			inputTokens,
			outputTokens,
			cacheReadTokens,
			cacheCreationTokens,
		};
	});

	// ── Chat Actions (Composable) ──────────────────────────────────────────
	const chatActions = useChatActions({
		getPlugin: () => plugin,
		getCtrl: () => ctrl,
		getSelectedProviderId: () => selectedProviderId,
		getSelectedModelId: () => selectedModelId,
		getIsLoading: () => $isLoading,
		getHasProvider: () => hasProvider,
		getIsRagEnabled: () => $isRagEnabled,
		getUseRagContext: () => useRagContext,
		setUseRagContext: (v) => {
			useRagContext = v;
		},
		getIncludeActiveNote: () => includeActiveNote,
		setIncludeActiveNote: (v) => {
			includeActiveNote = v;
		},
		getAgentEnabled: () => agentEnabled,
		getAgentExecutionMode: () => agentExecutionMode,
		getIsCliSelected: () => isCliSelected,
		getVerifiedProviders: () => $verifiedProviders,
		runAbortableOperation: runWithAbortLoading,
	});

	// ── Initialization ────────────────────────────────────────────────────
	function initChatPanel(): void {
		const activeProject = getActiveProject();
		selectedProviderId = activeProject.defaultProviderId;
		selectedModelId = activeProject.defaultModelId;
		if (!selectedProviderId && modelOptions.length > 0) {
			const [pid, mid] = splitProviderModel(modelOptions[0].value);
			selectedProviderId = pid;
			selectedModelId = mid;
		}
		includeActiveNote = plugin.settings.rag.includeActiveNote;
		useRagContext = false;
		ctrl = new ChatController(plugin);
		if (!Platform.isMobile) {
			textareaEl?.focus();
		}
	}

	onMount(() => {
		initChatPanel();
	});

	onDestroy(() => {
		isDestroyed = true;
		// 뷰가 닫히거나 언마운트될 때 진행 중인 스트림·CLI 프로세스를 즉시 중단
		cancelStream();
		if (scrollTimer !== null) {
			window.clearTimeout(scrollTimer);
			scrollTimer = null;
		}
		autoScroll.destroy();
		ctrl?.destroy();
	});

	// ── RAG global off → local off sync ───────────────────────────────────
	$effect(() => {
		if (!$isRagEnabled) {
			useRagContext = false;
		}
	});

	// ── Session provider/model sync from history restore ──────────────────
	$effect(() => {
		const sPid = $sessionProviderId;
		const sMid = $sessionModelId;
		if (sPid && sMid) {
			const isVerified = $verifiedProviders.some((p) => p.id === sPid && p.availableModels.includes(sMid));
			if (isVerified && untrack(() => selectedProviderId !== sPid || selectedModelId !== sMid)) {
				selectedProviderId = sPid;
				selectedModelId = sMid;
			}
		}
	});

	// ── Stale provider fallback guard ─────────────────────────────────────
	$effect(() => {
		const verified = $verifiedProviders;
		if (verified.length > 0) {
			const currentProvider = verified.find((p) => p.id === selectedProviderId);
			if (!currentProvider || !currentProvider.availableModels.includes(selectedModelId)) {
				if (currentProvider && currentProvider.availableModels.length > 0) {
					selectedModelId = currentProvider.availableModels[0];
				} else if (verified[0].availableModels.length > 0) {
					selectedProviderId = verified[0].id;
					selectedModelId = verified[0].availableModels[0];
				}
			}
		} else if (untrack(() => selectedProviderId !== "" || selectedModelId !== "")) {
			selectedProviderId = "";
			selectedModelId = "";
		}
	});

	// ── Project switch handler ────────────────────────────────────────────
	async function handleProjectSwitch(newProjectId: string): Promise<void> {
		await executeProjectSwitch({
			plugin,
			newProjectId,
			currentProjectId: $activeProjectId,
			abortController,
			ctrl,
			selectedProviderId,
			selectedModelId,
			isRagEnabled: $isRagEnabled,
			onUpdateSelectedModel: (pid, mid) => {
				selectedProviderId = pid;
				selectedModelId = mid;
			},
		});
	}

	// ── Pending attachments sync ──────────────────────────────────────────
	$effect(() => {
		const atts = $pendingAttachments;
		if (atts.length === 0) return;
		const newAtts = atts.filter(
			(pa) =>
				!attachments.some((a) => {
					if (a.type !== pa.type) return false;
					if (pa.path) return a.path === pa.path;
					if (pa.content) return a.content === pa.content;
					return a.name === pa.name;
				}),
		);
		if (newAtts.length > 0) {
			attachments = [...attachments, ...newAtts];
			tick().then(() => {
				if (textareaEl) {
					resizeTextarea(textareaEl);
					textareaEl.focus();
				}
			});
		}
		tick().then(() => pendingAttachments.set([]));
	});

	// ── Stream execution helper ───────────────────────────────────────────
	let abortController: AbortController | null = null;

	/** 수동 압축 등 비스트리밍 대기 작업 중 입력을 잠그고 Stop 버튼 취소를 연동합니다. */
	async function runWithAbortLoading<T>(op: (signal: AbortSignal) => Promise<T>): Promise<T> {
		const ac = new AbortController();
		abortController = ac;
		isLoading.set(true);
		try {
			return await op(ac.signal);
		} finally {
			if (abortController === ac) {
				abortController = null;
			}
			isLoading.set(false);
		}
	}

	async function executeStreamOperation(op: (signal: AbortSignal) => Promise<void>): Promise<void> {
		const ac = new AbortController();
		abortController = ac;
		try {
			await op(ac.signal);
		} catch (err: unknown) {
			if (!(err instanceof Error && err.name === "AbortError")) {
				debugLogger.logError("chat_stream", err instanceof Error ? err : new Error(`Stream operation error: ${err}`));
			}
		} finally {
			if (abortController === ac) {
				abortController = null;
			}
			if (!isDestroyed) {
				await ctrl?.saveHistory(selectedProviderId, selectedModelId).catch((e: unknown) => {
					debugLogger.logError("chat_stream", e instanceof Error ? e : new Error(`Failed to save history: ${e}`));
				});
			}
		}
		if (isDestroyed) return;
		autoScroll.resetUserScrolledUp();
		await tick();
		if (isDestroyed) return;
		await autoScroll.scrollToBottom("instant");
	}

	// ── Message Actions ───────────────────────────────────────────────────
	async function sendMessage(): Promise<void> {
		const text = inputText.trim();
		if ((!text && attachments.length === 0) || $isLoading || !hasProvider || !ctrl) return;

		const currentAttachments = [...attachments];
		const currentSkillNames = selectedSkills.map((s) => s.name);
		inputText = "";
		attachments = [];
		selectedSkills = [];
		tick().then(() => {
			resetTextareaHeight();
			if (!Platform.isMobile) {
				textareaEl?.focus();
			}
		});

		await executeStreamOperation((signal) =>
			ctrl!.sendMessage(
				text,
				currentAttachments,
				selectedProviderId,
				selectedModelId,
				{
					useRagContext,
					includeActiveNote,
					...(currentSkillNames.length > 0
						? { explicitSkillNames: currentSkillNames }
						: {}),
				},
				signal,
			),
		);
	}

	async function handleEditMessage(messageId: string, newContent: string): Promise<void> {
		if ($isLoading || !hasProvider || !ctrl) return;
		await executeStreamOperation((signal) =>
			ctrl!.editMessageAndResend(
				messageId,
				newContent,
				selectedProviderId,
				selectedModelId,
				{ useRagContext, includeActiveNote },
				signal,
			),
		);
	}

	async function handleRegenerate(assistantMessageId: string): Promise<void> {
		if ($isLoading || !hasProvider || !ctrl) return;
		const msgs = $messages;
		const targetIndex = msgs.findIndex((m) => m.id === assistantMessageId);
		if (targetIndex === -1) return;
		let userMsgIndex = -1;
		for (let i = targetIndex - 1; i >= 0; i--) {
			if (msgs[i].role === "user") {
				userMsgIndex = i;
				break;
			}
		}
		if (userMsgIndex === -1) return;
		const userMsg = msgs[userMsgIndex];
		await handleEditMessage(userMsg.id, userMsg.content);
	}

	async function handleUndoMemoryEvent(
		messageId: string,
		event: ChatMemoryEvent,
	): Promise<void> {
		const mgr = await plugin.ensureMemoryManager?.();
		if (!mgr) return;
		const ok = await mgr.undoEvent(event);
		if (ok) {
			markMemoryEventUndone(messageId, event.id);
			if (ctrl) {
				await ctrl.saveHistory(selectedProviderId, selectedModelId).catch(() => {});
			}
		}
	}

	async function handleOpenMemoryFile(event: ChatMemoryEvent): Promise<void> {
		const mgr = await plugin.ensureMemoryManager?.();
		await openOrEditMemoryFile(
			plugin.app,
			event.filePath,
			async () => {
				if (mgr) {
					await mgr.ensureFileExists(event.scope, event.projectId, event.projectName);
				}
			},
			() => {
				mgr?.invalidateCache();
			},
		);
	}

	async function regenerateLastAnswer(): Promise<void> {
		if ($isLoading || !hasProvider || !ctrl) return;
		const msgs = $messages;
		let lastAssistantId: string | null = null;
		for (let i = msgs.length - 1; i >= 0; i--) {
			if (msgs[i].role === "assistant") {
				lastAssistantId = msgs[i].id;
				break;
			}
		}
		if (!lastAssistantId) {
			new Notice(
				$tStore("uiMessages.noMessagesToRegenerate") ||
					"No assistant response to regenerate.",
			);
			return;
		}
		await handleRegenerate(lastAssistantId);
	}

	function cancelStream(): void {
		abortController?.abort();
		abortController = null;
		const cliExec = get(activeCliExecution);
		if (cliExec) {
			cliExec.kill();
		}
	}

	function clearChat(): void {
		if ($isLoading) cancelStream();
		const activeProject = getActiveProject();
		if (activeProject.defaultProviderId) {
			selectedProviderId = activeProject.defaultProviderId;
			selectedModelId = activeProject.defaultModelId;
		} else if (modelOptions.length > 0) {
			const [pid, mid] = splitProviderModel(modelOptions[0].value);
			selectedProviderId = pid;
			selectedModelId = mid;
		}
		inputText = "";
		attachments = [];
		selectedSkills = [];
		resetChat();
		if (showHistory) {
			closeHistory(true);
		}
		tick().then(() => {
			resetTextareaHeight();
			if (!Platform.isMobile) {
				textareaEl?.focus();
			}
		});
	}

	function resetTextareaHeight(): void {
		resizeTextarea(textareaEl);
	}

	const panelFileCtx = {
		get plugin() {
			return plugin;
		},
		get attachments() {
			return attachments;
		},
		setAttachments: (a: ContextAttachment[]) => {
			attachments = a;
		},
		t: (key: string, vars?: Record<string, string | number>) => {
			let text = $tStore(key as TranslationKeys);
			if (vars) {
				for (const [k, v] of Object.entries(vars)) {
					text = text.replace(`{{${k}}}`, String(v));
				}
			}
			return text;
		},
		onResizeTextarea: resetTextareaHeight,
	};
	const handlePanelDrop = createDropHandler(panelFileCtx);
	const handlePanelDragOver = createDragOverHandler();
</script>

<!-- svelte-ignore a11y_no_static_element_interactions -->
<div
	class="lumina-chat"
	ondrop={handlePanelDrop}
	ondragover={handlePanelDragOver}
>
	<ChatHeader
		{plugin}
		verifiedProviders={$verifiedProviders}
		favoriteModels={$favoriteModels}
		isRagEnabled={$isRagEnabled}
		indexingState={$indexingState}
		indexingProgress={$indexingProgress}
		estimatedTimeRemaining={$estimatedTimeRemaining}
		{useRagContext}
		{showHistory}
		{tStore}
		bind:selectedProviderId
		bind:selectedModelId
		projectList={$projectList}
		activeProjectId={$activeProjectId}
		onToggleRag={chatActions.toggleRagMode}
		onToggleFavorite={chatActions.handleToggleFavorite}
		onToggleHistory={() => {
			if (showHistory) {
				closeHistory(false);
			} else {
				openHistory();
			}
		}}
		onNewChat={clearChat}
		onProjectSelect={handleProjectSwitch}
		canUseSplitChat={$splitChatEntitled}
		{hasAnyTool}
		onOpenSplitChat={$splitChatEntitled ? openSplitChat : undefined}
		onOpenSourceCapture={$sourceCaptureEntitled ? openSourceCapture : undefined}
		onOpenDeepResearch={$deepResearchEntitled ? openDeepResearch : undefined}
		onOpenDailyHub={$dailyNoteEntitled ? openDailyHub : undefined}
		onOpenVoiceStudio={$voiceNoteEntitled ? openVoiceStudio : undefined}
		onOpenBatchStudio={$batchStudioEntitled ? openBatchStudio : undefined}
		onOpenVaultHealth={$vaultHealthEntitled ? openVaultHealth : undefined}
	/>

	{#if showHistory}
		<div class="lumina-chat__history-wrap">
			{#if ctrl}
				<ChatHistoryList
					app={plugin.app}
					{ctrl}
					onBeforeSelect={async () => {
						if ($isLoading) cancelStream();
						if (ctrl && $messages.length > 0) {
							await ctrl.saveHistory(selectedProviderId, selectedModelId);
						}
					}}
					onSessionSelect={() => closeHistory(true)}
					onBack={() => closeHistory(false)}
				/>
			{/if}
		</div>
	{:else}
		<ChatMessageList
			{plugin}
			isRagEnabled={$isRagEnabled}
			showIndexingIndicator={$showIndexingIndicator}
			indexingState={$indexingState}
			indexingProgress={$indexingProgress}
			estimatedTimeRemaining={$estimatedTimeRemaining}
			{tStore}
			messages={$messages}
			{hasProvider}
			{sendHint}
			bind:messagesEl
			handleMessagesScroll={autoScroll.handleScroll}
			{handleEditMessage}
			{handleRegenerate}
			openSettingsToTab={() => {
				plugin.settingTab?.navigateTo("connections");
				openSettingsTab(plugin.app, "lumina");
			}}
			onApproveTool={(id) => ctrl?.respondToolApproval(id, true)}
			onRejectTool={(id) => ctrl?.respondToolApproval(id, false)}
			onOpenFile={chatActions.handleOpenFile}
			onUndoMemoryEvent={handleUndoMemoryEvent}
			onOpenMemoryFile={handleOpenMemoryFile}
		/>

		{#if $approvalStore.queue.length > 0}
			<InlineApprovalQueue {tStore} {plugin} />
		{/if}

		<ChatInputArea
			{plugin}
			isLoading={$isLoading}
			{hasProvider}
			{sendHint}
			{sessionTokenStats}
			{includeActiveNote}
			{agentEnabled}
			{agentExecutionMode}
			{isCliSelected}
			providers={$verifiedProviders}
			favoriteModels={$favoriteModels}
			onToggleFavorite={chatActions.handleToggleFavorite}
			{selectedProviderId}
			{selectedModelId}
			{tStore}
			bind:inputText
			bind:attachments
			bind:selectedSkills
			bind:textareaEl
			onToggleActiveNote={chatActions.toggleActiveNote}
			onToggleAgentExecutionMode={chatActions.toggleAgentExecutionMode}
			onToggleAgentSkills={chatActions.toggleAgentSkills}
			onToggleLongTermMemory={chatActions.toggleLongTermMemory}
			onSelectModel={(providerId, modelId) => {
				selectedProviderId = providerId;
				selectedModelId = modelId;
				sessionProviderId.set(providerId);
				sessionModelId.set(modelId);
			}}
			onSendMessage={sendMessage}
			onCancelStream={cancelStream}
			onClearChat={clearChat}
			onToggleRagMode={chatActions.toggleRagMode}
			onOpenSettings={(target) => {
				plugin.settingTab?.navigateTo(
					target?.tabId ?? "connections",
					target?.selector,
					target?.requireAdvanced ? { requireAdvanced: true } : undefined,
				);
				openSettingsTab(plugin.app, "lumina");
			}}
			onToggleWebSearch={chatActions.toggleWebSearch}
			onExportChat={chatActions.exportChat}
			onRegenerateLast={regenerateLastAnswer}
			onCompressContext={chatActions.compressContext}
			onOpenSplitChat={$splitChatEntitled ? openSplitChat : undefined}
			onOpenSourceCapture={$sourceCaptureEntitled ? openSourceCapture : undefined}
			onOpenDeepResearch={$deepResearchEntitled ? openDeepResearch : undefined}
			onOpenDailyHub={$dailyNoteEntitled ? openDailyHub : undefined}
			onOpenVoiceStudio={$voiceNoteEntitled ? openVoiceStudio : undefined}
			onOpenBatchStudio={$batchStudioEntitled ? openBatchStudio : undefined}
			onOpenVaultHealth={$vaultHealthEntitled ? openVaultHealth : undefined}
			onKeyboardOpen={() => {
				if (!autoScroll.isUserScrolledUp) {
					void autoScroll.scrollToBottom("instant");
				}
			}}
		/>
	{/if}
</div>