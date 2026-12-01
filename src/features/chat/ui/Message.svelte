<script lang="ts">
	import { Component, TFile, type App } from "obsidian";
	import { onDestroy } from "svelte";
	import type { UIChatMessage, ChatUsedSkill, ChatMemoryEvent } from "../../../shared/types/chat.types";
	import { iconAction, clickOutside } from "../../../shared/utils/domUtils";
	import { getLanguage, t } from "../../../shared/locales/helpers";
	import { tStore } from "../../../shared/locales/index";
	import { formatTime } from "../../../shared/utils/dateUtils";
	import { extractThinkBlocks, sanitizeDisplayContent } from "../../../shared/utils/llmTextSanitizer";
	import { renderMessageContent } from "../../../shared/utils/markdownRendererHelper";
	import { insertToNote } from "./utils/messageActions";
	import AttachmentChips from "./AttachmentChips.svelte";
	import ThinkBlock from "./ThinkBlock.svelte";
	import RagSources from "./RagSources.svelte";
	import RagProgressIndicator from "./RagProgressIndicator.svelte";
	import MessageActions from "./MessageActions.svelte";
	import MessageEditArea from "./MessageEditArea.svelte";
	import ToolCallBlock from "./components/ToolCallBlock.svelte";
	import FileEditBadge from "./components/FileEditBadge.svelte";

	let {
		message,
		app,
		onEdit,
		onRegenerate,
		onApproveTool,
		onRejectTool,
		onOpenFile,
		onUndoMemoryEvent,
		onOpenMemoryFile,
	}: {
		message: UIChatMessage;
		app: App;
		onEdit?: (id: string, content: string) => void;
		onRegenerate?: (id: string) => void;
		onApproveTool?: (id: string) => void;
		onRejectTool?: (id: string) => void;
		onOpenFile?: (path: string) => void;
		onUndoMemoryEvent?: (messageId: string, event: ChatMemoryEvent) => Promise<void>;
		onOpenMemoryFile?: (event: ChatMemoryEvent) => Promise<void>;
	} = $props();

	let isEditing = $state(false);
	let showMemoryPopover = $state(false);
	let undoingEventId = $state<string | null>(null);

	let rawContent = $derived(message.content || "");
	let thinkBlocks = $derived(extractThinkBlocks(rawContent));
	let textThinking = $derived(thinkBlocks.join('\n\n---\n\n'));
	let thinkContent = $derived(
		[message.thinking, textThinking].filter(Boolean).join('\n\n---\n\n'),
	);
	let displayContent = $derived(sanitizeDisplayContent(rawContent));
	let isThinking = $derived(
		message.isStreaming && Boolean(thinkContent)
	);

	let contentEl: HTMLElement | null = $state(null);
	const compRef: { current: Component | null } = { current: null };

	// 본문 마크다운 렌더링
	$effect(() => {
		if (!contentEl) return;
		renderMessageContent(contentEl, compRef, app, displayContent, message.isStreaming, message.role, {
			onInsertCode: (fencedCode) => insertToNote(app, fencedCode),
			insertCodeLabel: t("uiMessages.insertCodeBlock"),
		});
	});

	onDestroy(() => {
		compRef.current?.unload();
	});

	function handleEditStart(_id: string, content: string): void {
		isEditing = true;
	}

	function handleEditSave(newContent: string): void {
		isEditing = false;
		onEdit?.(message.id, newContent);
	}

	function handleEditCancel(): void {
		isEditing = false;
	}

	function canOpenSkillFile(skill: ChatUsedSkill): boolean {
		if (!skill.path) return false;
		return app.vault.getAbstractFileByPath(skill.path) instanceof TFile;
	}

	function handleSkillBadgeClick(skill: ChatUsedSkill): void {
		if (!skill.path || !canOpenSkillFile(skill)) return;
		onOpenFile?.(skill.path);
	}

	let memoryEvents = $derived(message.memoryEvents ?? []);
	let activeMemoryEvents = $derived(memoryEvents.filter((e) => !e.undone));

	let memoryChipLabel = $derived.by(() => {
		if (memoryEvents.length === 0) return "";
		if (activeMemoryEvents.length === 0) {
			return $tStore("chat.memory.chipUndone");
		}
		if (activeMemoryEvents.length === 1) {
			const evt = activeMemoryEvents[0];
			if (evt.action === "save") return $tStore("chat.memory.chipSaved");
			if (evt.action === "update") return $tStore("chat.memory.chipUpdated");
			return $tStore("chat.memory.chipDeleted");
		}
		return $tStore("chat.memory.chipMultiUpdated", { count: activeMemoryEvents.length });
	});

	let memoryChipTooltip = $derived.by(() => {
		if (activeMemoryEvents.length === 0) return $tStore("chat.memory.chipUndone");
		return activeMemoryEvents.map((e) => e.content).join(" · ");
	});

	function getMemoryActionLabel(action: ChatMemoryEvent["action"]): string {
		if (action === "save") return $tStore("chat.memory.actionSave");
		if (action === "update") return $tStore("chat.memory.actionUpdate");
		return $tStore("chat.memory.actionDelete");
	}

	async function handleUndoClick(evt: ChatMemoryEvent): Promise<void> {
		if (!onUndoMemoryEvent || evt.undone || undoingEventId) return;
		undoingEventId = evt.id;
		try {
			await onUndoMemoryEvent(message.id, evt);
		} finally {
			undoingEventId = null;
		}
	}
</script>

<div
	class="lumina-message lumina-message--{message.role}"
	class:is-streaming={message.isStreaming}
	class:lumina-message--context-summary={message.isContextSummary}
>
	<div class="lumina-message__header">
		{#if message.isContextSummary}
			<span class="lumina-message__role lumina-message__role--summary"
				>{t("uiMessages.compressedContextBlock") ||
					"📋 [Previous conversation compressed]"}</span
			>
		{:else if message.role === "user"}
			<span class="lumina-message__role">👤 You</span>
		{:else}
			<span class="lumina-message__role"
				>✦ Lumina{message.model ? ` · ${message.model}` : ""}</span
			>
		{/if}
		{#if message.isContextSummary && message.contextSummaryMeta}
			<span class="lumina-message__summary-stats">
				{t("uiMessages.contextCompressedStats", {
					messages: message.contextSummaryMeta.messages.toLocaleString(),
					tokens: message.contextSummaryMeta.tokens.toLocaleString(),
				}) ||
					`${message.contextSummaryMeta.messages} messages → 1 summary (~${message.contextSummaryMeta.tokens} tokens freed)`}
			</span>
		{/if}
		<span class="lumina-message__time">{formatTime(message.timestamp, getLanguage())}</span>
	</div>

	<div class="lumina-message__body">
		{#if isEditing}
			<MessageEditArea
				{app}
				content={message.content}
				onSave={handleEditSave}
				onCancel={handleEditCancel}
			/>
		{:else}
			{#if message.attachments && message.attachments.length > 0}
				<AttachmentChips attachments={message.attachments} {app} />
			{/if}
			{#if message.role !== "assistant" && message.usedSkills && message.usedSkills.length > 0}
				<div class="lumina-message__skills">
					{#each message.usedSkills as skill (skill.name)}
						{#if canOpenSkillFile(skill)}
							<button
								class="lumina-message__skill-badge is-clickable"
								type="button"
								title={skill.path || skill.name}
								onclick={() => handleSkillBadgeClick(skill)}
							>
								<span class="lumina-message__skill-icon" use:iconAction={"zap"}></span>
								<span>{skill.name}</span>
							</button>
						{:else}
							<span class="lumina-message__skill-badge" title={skill.path || skill.name}>
								<span class="lumina-message__skill-icon" use:iconAction={"zap"}></span>
								<span>{skill.name}</span>
							</span>
						{/if}
					{/each}
				</div>
			{/if}
			{#if message.ragPipelineStep && message.role === 'assistant'}
				<RagProgressIndicator step={message.ragPipelineStep} {app} />
			{/if}
			{#if thinkContent}
				<ThinkBlock
					{thinkContent}
					{app}
					{isThinking}
					isStreaming={message.isStreaming}
					role={message.role}
				/>
			{/if}
			{#if message.isStreaming && message.activityStatus}
				<div class="lumina-message__activity">
					<span class="lumina-message__activity-pulse"></span>
					<span class="lumina-message__activity-text">{message.activityStatus}</span>
				</div>
			{/if}
			{#if message.cliToolCalls && message.cliToolCalls.length > 0}
				<div class="lumina-message__cli-tool-calls">
					{#each message.cliToolCalls as tc (tc.id)}
						<ToolCallBlock
							toolCall={tc}
							onApprove={onApproveTool}
							onReject={onRejectTool}
						/>
					{/each}
				</div>
			{/if}
			{#if message.cliFileEdits && message.cliFileEdits.length > 0}
				<div class="lumina-message__cli-file-edits">
					{#each message.cliFileEdits as fe (fe.id)}
						<FileEditBadge fileEdit={fe} {app} onOpen={onOpenFile} />
					{/each}
				</div>
			{/if}
			<div class="lumina-message__content" bind:this={contentEl}></div>
			{#if message.isStreaming && !isThinking && (!message.executingTools || message.executingTools.length === 0) && !message.activityStatus}
				<span class="lumina-message__cursor">▋</span>
			{/if}

			{#if message.executingTools && message.executingTools.length > 0}
				<div class="lumina-message__executing-tools">
					{#each message.executingTools as tool}
						<span class="lumina-tool-indicator">
							<span class="lumina-spinner"></span> {t('uiMessages.toolExecuting', { name: tool.name }) || `⚙️ ${tool.name} 실행 중...`}
						</span>
					{/each}
				</div>
			{/if}
		{/if}
	</div>

	{#if !message.isStreaming && !message.isContextSummary}
		{#if message.role === "assistant" && message.ragSources && message.ragSources.length > 0}
			<RagSources sources={message.ragSources} {app} />
		{/if}
		<div class="lumina-message__footer">
			<MessageActions
				{message}
				{app}
				onEditStart={handleEditStart}
				{onRegenerate}
			/>
			{#if message.role === "assistant" && ((message.usedSkills && message.usedSkills.length > 0) || memoryEvents.length > 0)}
				<div class="lumina-message__skills lumina-message__skills--footer">
					{#each message.usedSkills ?? [] as skill (skill.name)}
						{#if canOpenSkillFile(skill)}
							<button
								class="lumina-message__skill-badge is-clickable"
								type="button"
								title={skill.path || skill.name}
								onclick={() => handleSkillBadgeClick(skill)}
							>
								<span class="lumina-message__skill-icon" use:iconAction={"zap"}></span>
								<span>{skill.name}</span>
							</button>
						{:else}
							<span class="lumina-message__skill-badge" title={skill.path || skill.name}>
								<span class="lumina-message__skill-icon" use:iconAction={"zap"}></span>
								<span>{skill.name}</span>
							</span>
						{/if}
					{/each}
					{#if memoryEvents.length > 0}
						<div class="lumina-message__memory-wrap">
							<button
								class="lumina-message__skill-badge is-clickable lumina-message__memory-badge"
								class:is-undone={activeMemoryEvents.length === 0}
								type="button"
								title={memoryChipTooltip}
								onclick={(e) => {
									e.stopPropagation();
									showMemoryPopover = !showMemoryPopover;
								}}
							>
								<span class="lumina-message__skill-icon" use:iconAction={"bookmark"}></span>
								<span>{memoryChipLabel}</span>
							</button>

							{#if showMemoryPopover}
								<div
									class="lumina-message__memory-popover"
									role="dialog"
									tabindex="-1"
									onclick={(e) => e.stopPropagation()}
									onkeydown={(e) => e.stopPropagation()}
									use:clickOutside={() => {
										showMemoryPopover = false;
									}}
								>
									<div class="lumina-message__memory-popover-list">
										{#each memoryEvents as evt (evt.id)}
											<div
												class="lumina-message__memory-item"
												class:is-undone={Boolean(evt.undone)}
											>
												<div class="lumina-message__memory-meta">
													<span class="lumina-message__memory-scope">
														{evt.scope === "global"
															? $tStore("chat.memory.scopeGlobal")
															: $tStore("chat.memory.scopeProject")}
													</span>
													<span class="lumina-message__memory-action">
														{getMemoryActionLabel(evt.action)}
													</span>
													{#if evt.undone}
														<span class="lumina-message__memory-undone-tag">
															{$tStore("chat.memory.undoneTag")}
														</span>
													{/if}
												</div>
												<div class="lumina-message__memory-content">{evt.content}</div>
												<div class="lumina-message__memory-btns">
													{#if !evt.undone && onUndoMemoryEvent}
														<button
															type="button"
															class="lumina-message__memory-action-btn"
															disabled={undoingEventId === evt.id}
															onclick={() => void handleUndoClick(evt)}
														>
															{$tStore("chat.memory.undoBtn")}
														</button>
													{/if}
													{#if onOpenMemoryFile}
														<button
															type="button"
															class="lumina-message__memory-action-btn"
															onclick={() => {
																showMemoryPopover = false;
																void onOpenMemoryFile(evt);
															}}
														>
															{$tStore("chat.memory.openFileBtn")}
														</button>
													{/if}
												</div>
											</div>
										{/each}
									</div>
								</div>
							{/if}
						</div>
					{/if}
				</div>
			{/if}
		</div>
	{/if}
</div>

<style>
	.lumina-message {
		display: flex;
		flex-direction: column;
		gap: 6px;
		padding: 12px 14px;
		animation: fadeSlideIn 0.25s cubic-bezier(0.4, 0, 0.2, 1);
		transition: background-color 0.2s ease, border-color 0.2s ease, box-shadow 0.2s ease;
	}

	@keyframes fadeSlideIn {
		from {
			opacity: 0;
			transform: translateY(8px);
		}
		to {
			opacity: 1;
			transform: translateY(0);
		}
	}

	.lumina-message--user {
		background: var(--background-secondary-alt);
		margin-left: 28px;
		border-radius: 14px 14px 2px 14px;
		border: 1px solid rgba(var(--mono-rgb-100), 0.05);
		box-shadow: 0 2px 8px rgba(0, 0, 0, 0.015);
	}

	.lumina-message--assistant {
		background: var(--background-secondary);
		margin-right: 28px;
		border-radius: 14px 14px 14px 2px;
		border: 1px solid rgba(var(--mono-rgb-100), 0.04);
		border-left: 3px solid var(--interactive-accent);
		box-shadow: 0 2px 8px rgba(0, 0, 0, 0.01);
	}

	.lumina-message--context-summary {
		background: color-mix(in srgb, var(--interactive-accent) 6%, var(--background-secondary));
		border: 1px dashed var(--interactive-accent);
		border-radius: 10px;
		margin-left: 28px;
	}

	.lumina-message__role--summary {
		color: var(--interactive-accent);
		text-transform: none;
	}

	.lumina-message__summary-stats {
		font-size: var(--font-ui-smaller);
		color: var(--text-muted);
		background: var(--background-modifier-border);
		padding: 1px 8px;
		border-radius: 999px;
		white-space: nowrap;
	}

	.lumina-message__executing-tools {
		display: flex;
		flex-direction: column;
		gap: 4px;
		margin-top: 8px;
	}

	.lumina-message__cli-tool-calls {
		display: flex;
		flex-direction: column;
		gap: 4px;
		margin: 6px 0;
	}

	.lumina-message__cli-file-edits {
		display: flex;
		flex-wrap: wrap;
		gap: 4px;
		margin: 6px 0;
	}

	.lumina-message__activity {
		display: inline-flex;
		align-items: center;
		gap: 8px;
		padding: 4px 10px;
		background: color-mix(in srgb, var(--interactive-accent) 8%, var(--background-secondary));
		border: 1px solid color-mix(in srgb, var(--interactive-accent) 25%, transparent);
		border-radius: 6px;
		font-size: 12px;
		color: var(--text-accent);
		margin: 4px 0;
		width: fit-content;
	}

	.lumina-message__activity-pulse {
		display: inline-block;
		width: 8px;
		height: 8px;
		border-radius: 50%;
		background: var(--interactive-accent);
		animation: pulse 1.5s infinite;
	}

	@keyframes pulse {
		0% { transform: scale(0.95); opacity: 0.7; }
		50% { transform: scale(1.2); opacity: 1; }
		100% { transform: scale(0.95); opacity: 0.7; }
	}

	.lumina-tool-indicator {
		display: inline-flex;
		align-items: center;
		gap: 6px;
		font-size: var(--font-ui-smaller);
		color: var(--text-muted);
		background-color: var(--background-secondary);
		padding: 4px 8px;
		border-radius: var(--radius-s);
		width: max-content;
		animation: pulseIndicator 1.5s infinite;
	}

	@keyframes pulseIndicator {
		0% { opacity: 0.7; }
		50% { opacity: 1; }
		100% { opacity: 0.7; }
	}

	.lumina-spinner {
		display: inline-block;
		width: 12px;
		height: 12px;
		border: 2px solid var(--text-muted);
		border-top-color: transparent;
		border-radius: 50%;
		animation: spin 1s linear infinite;
	}

	@keyframes spin {
		to { transform: rotate(360deg); }
	}

	.lumina-message__header {
		display: flex;
		justify-content: space-between;
		align-items: center;
		gap: 8px;
		margin-bottom: 2px;
	}

	.lumina-message__role {
		font-size: 10.5px;
		font-weight: 700;
		color: var(--text-muted);
		letter-spacing: 0.04em;
		text-transform: uppercase;
		display: flex;
		align-items: center;
		gap: 4px;
	}

	.lumina-message--assistant .lumina-message__role {
		background: linear-gradient(135deg, var(--interactive-accent) 0%, #a855f7 100%);
		-webkit-background-clip: text;
		-webkit-text-fill-color: transparent;
	}

	.lumina-message__time {
		font-size: 9.5px;
		color: var(--text-faint);
		font-weight: 500;
	}

	.lumina-message__body {
		position: relative;
	}

	.lumina-message__content {
		font-size: 13px;
		line-height: 1.6;
		color: var(--text-normal);
		word-break: break-word;
	}

	.lumina-message__think-block {
		margin-bottom: 8px;
		background: rgba(var(--mono-rgb-100), 0.03);
		border-radius: 8px;
		border-left: 3px solid var(--text-muted);
		overflow: hidden;
	}

	.lumina-message__think-summary {
		padding: 8px 12px;
		font-size: 11.5px;
		font-weight: 600;
		color: var(--text-muted);
		cursor: pointer;
		user-select: none;
		display: flex;
		align-items: center;
		gap: 6px;
		transition: background 0.2s;
	}

	.lumina-message__think-summary:hover {
		background: rgba(var(--mono-rgb-100), 0.05);
		color: var(--text-normal);
	}

	.lumina-message__think-content-wrapper {
		padding: 0 12px 10px 12px;
	}

	.lumina-message__think-content {
		font-size: 12.5px;
		line-height: 1.5;
		color: var(--text-muted);
	}

	.lumina-message__think-content :global(p) {
		margin: 0 0 6px;
	}

	.lumina-message__think-content :global(p:last-child) {
		margin-bottom: 0;
	}

	/* 사용자 메시지: plaintext 입력이므로 pre-wrap 적용 */
	.lumina-message--user .lumina-message__content {
		white-space: pre-wrap;
	}

	/* 어시스턴트 메시지: MarkdownRenderer가 만드는 요소들 스타일 오버라이드 */
	.lumina-message__content :global(p) {
		margin: 0 0 8px;
		white-space: normal;
	}

	.lumina-message__content :global(p:last-child) {
		margin-bottom: 0;
	}

	.lumina-message__content :global(code) {
		background: var(--code-background);
		padding: 2px 5px;
		border-radius: 4px;
		font-size: 11.5px;
		font-family: var(--font-monospace);
	}

	.lumina-message__content :global(pre) {
		position: relative;
		background: var(--code-background);
		padding: 12px 14px;
		border-radius: 8px;
		overflow-x: auto;
		border: 1px solid rgba(var(--mono-rgb-100), 0.05);
		margin: 8px 0;
	}

	.lumina-message__content :global(.lumina-code-insert-btn) {
		position: absolute;
		top: var(--size-2-2, 6px);
		right: calc(var(--size-2-2, 6px) + 32px);
		display: inline-flex;
		align-items: center;
		justify-content: center;
		width: 26px;
		height: 26px;
		padding: 4px;
		border-radius: var(--radius-s, 4px);
		background: var(--background-secondary);
		border: 1px solid var(--background-modifier-border);
		color: var(--text-muted);
		cursor: pointer;
		opacity: 0;
		transition: opacity 0.15s ease, background 0.15s ease, color 0.15s ease;
		z-index: 2;
	}

	.lumina-message__content :global(pre:hover .lumina-code-insert-btn),
	.lumina-message__content :global(.lumina-code-insert-btn:focus-visible),
	:global(.is-mobile) .lumina-message__content :global(.lumina-code-insert-btn) {
		opacity: 1;
	}

	.lumina-message__content :global(.lumina-code-insert-btn:hover) {
		background: var(--background-modifier-hover);
		color: var(--text-normal);
	}

	.lumina-message__content :global(.lumina-code-insert-btn svg) {
		width: 14px;
		height: 14px;
	}

	.lumina-message__content :global(ul),
	.lumina-message__content :global(ol) {
		padding-left: 20px;
		margin: 6px 0;
	}

	.lumina-message__cursor {
		display: inline-block;
		color: var(--interactive-accent);
		animation: blink 1s step-end infinite;
		font-size: 14px;
		vertical-align: bottom;
		margin-left: 2px;
	}

	@keyframes blink {
		0%,
		100% {
			opacity: 1;
		}
		50% {
			opacity: 0;
		}
	}

	.lumina-message__actions {
		display: flex;
		flex-direction: row;
		align-items: center;
		gap: 6px;
		margin-top: 6px;
		opacity: 1; /* 마우스 오버 없이 항상 보이도록 변경 */
		transition: opacity 0.2s ease;
	}

	.lumina-message__rag-sources {
		display: flex;
		gap: 4px;
		margin-top: 10px;
		flex-wrap: wrap;
	}


	.lumina-message__rag-source {
		font-size: 9.5px;
		padding: 3px 6px;
		background: var(--background-primary);
		border: 1px solid var(--background-modifier-border);
		border-radius: 4px;
		color: var(--text-muted);
		cursor: pointer;
		transition: all 0.2s ease;
	}

	.lumina-message__rag-source:hover {
		background: var(--background-modifier-hover);
		color: var(--interactive-accent);
		border-color: rgba(139, 92, 246, 0.3);
	}

	.lumina-message:hover :global(.lumina-message__actions),
	:global(.is-mobile) .lumina-message :global(.lumina-message__actions) {
		opacity: 1;
	}

	.lumina-message--user :global(.lumina-message__actions) {
		justify-content: flex-end;
	}

	.lumina-message__action-btn {
		display: flex;
		align-items: center;
		justify-content: center;
		width: 24px;
		height: 24px;
		border-radius: 6px;
		border: 1px solid transparent;
		background: transparent;
		color: var(--text-muted);
		cursor: pointer;
		transition: all 0.2s ease;
	}

	.lumina-message__action-btn:hover {
		background: var(--background-modifier-hover);
		color: var(--text-normal);
		border-color: var(--background-modifier-border);
	}

	.lumina-message__action-btn :global(svg) {
		width: 14px;
		height: 14px;
		stroke-width: 2px;
		stroke: currentColor;
		fill: none;
		display: inline-block;
		opacity: 1;
		visibility: visible;
	}
	
	.lumina-message__action-btn :global(path),
	.lumina-message__action-btn :global(rect),
	.lumina-message__action-btn :global(polyline),
	.lumina-message__action-btn :global(line) {
		stroke: currentColor;
	}

	.lumina-message__edit-area {
		display: flex;
		flex-direction: column;
		gap: 8px;
		margin-top: 4px;
	}

	.lumina-message__edit-textarea {
		width: 100%;
		background: var(--background-primary);
		border: 1px solid var(--interactive-accent);
		border-radius: 6px;
		padding: 8px;
		color: var(--text-normal);
		font-size: 13px;
		resize: vertical;
		font-family: var(--font-interface);
	}

	.lumina-message__edit-textarea:focus {
		outline: none;
		box-shadow: 0 0 0 2px rgba(139, 92, 246, 0.2);
	}

	.lumina-message__edit-actions {
		display: flex;
		justify-content: flex-end;
		gap: 6px;
	}

	.lumina-message__edit-btn {
		background: var(--background-secondary-alt);
		border: 1px solid var(--background-modifier-border);
		color: var(--text-muted);
		padding: 4px 10px;
		border-radius: 4px;
		font-size: 11px;
		font-weight: 600;
		cursor: pointer;
		transition: all 0.2s ease;
	}

	.lumina-message__edit-btn:hover {
		background: var(--background-modifier-hover);
		color: var(--text-normal);
	}

	.lumina-message__edit-btn--primary {
		background: var(--interactive-accent);
		color: white;
		border-color: var(--interactive-accent);
	}

	.lumina-message__edit-btn--primary:hover {
		background: var(--interactive-accent-hover);
		color: white;
		border-color: var(--interactive-accent-hover);
	}

	/* 모바일(폰+태블릿) 말풍선 오버플로우 방지·헤더 말줄임·액션 버튼 터치 타겟 보정 */
	:global(body.is-mobile) .lumina-message {
		min-width: 0;
		max-width: 100%;
		box-sizing: border-box;
	}

	:global(body.is-mobile) .lumina-message__header {
		flex-wrap: wrap;
		gap: 4px 8px;
		min-width: 0;
	}

	:global(body.is-mobile) .lumina-message__role {
		min-width: 0;
		flex: 1 1 auto;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
		display: block;
	}

	:global(body.is-mobile) .lumina-message__time {
		white-space: nowrap;
		flex-shrink: 0;
		margin-left: auto;
	}

	:global(body.is-mobile) .lumina-message__summary-stats {
		white-space: normal;
		max-width: 100%;
	}

	:global(body.is-mobile) .lumina-message__body,
	:global(body.is-mobile) .lumina-message__content {
		min-width: 0;
		max-width: 100%;
	}

	:global(body.is-mobile) .lumina-message__content :global(table) {
		display: block;
		max-width: 100%;
		overflow-x: auto;
	}

	:global(body.is-mobile) .lumina-message__content :global(img) {
		max-width: 100%;
		height: auto;
	}

	:global(body.is-mobile) .lumina-tool-indicator,
	:global(body.is-mobile) .lumina-message__activity {
		max-width: 100%;
		width: fit-content;
		white-space: normal;
		word-break: break-word;
		box-sizing: border-box;
	}

	:global(body.is-mobile) .lumina-message :global(.clickable-icon.lumina-message__action-btn),
	:global(body.is-mobile) .lumina-message :global(.lumina-message__action-btn) {
		width: 30px;
		height: 30px;
		min-width: 30px;
		min-height: 30px;
		padding: 0;
		box-shadow: none;
	}

	/* 하단 액션 + 우측 메타 배지 행 */
	.lumina-message__footer {
		display: flex;
		align-items: center;
		justify-content: space-between;
		flex-wrap: wrap;
		gap: 6px;
		margin-top: 6px;
	}

	.lumina-message--user .lumina-message__footer {
		justify-content: flex-end;
	}

	.lumina-message__footer :global(.lumina-message__actions) {
		margin-top: 0;
	}

	/* 사용된 Agent Skills / 장기메모리 배지 */
	.lumina-message__skills {
		display: flex;
		flex-wrap: wrap;
		gap: 6px;
		margin-bottom: 8px;
	}

	.lumina-message__skills--footer {
		margin-bottom: 0;
		margin-left: auto;
		justify-content: flex-end;
	}

	.lumina-message__skill-badge {
		display: inline-flex;
		align-items: center;
		gap: 4px;
		padding: 2px 8px;
		border-radius: 10px;
		font-size: 11px;
		font-weight: 500;
		line-height: 1.4;
		color: var(--interactive-accent);
		background: rgba(var(--interactive-accent-rgb), 0.1);
		border: 1px solid rgba(var(--interactive-accent-rgb), 0.28);
		box-shadow: none;
		height: auto;
	}

	.lumina-message__skill-badge.is-clickable {
		cursor: pointer;
		transition: background-color 0.15s ease, border-color 0.15s ease;
	}

	.lumina-message__skill-badge.is-clickable:hover {
		background: rgba(var(--interactive-accent-rgb), 0.18);
		border-color: var(--interactive-accent);
	}

	.lumina-message__skill-icon {
		display: inline-flex;
		align-items: center;
	}

	.lumina-message__skill-icon :global(svg) {
		width: 11px;
		height: 11px;
	}

	.lumina-message__memory-wrap {
		position: relative;
		display: inline-flex;
	}

	.lumina-message__memory-badge.is-undone {
		color: var(--text-muted);
		background: rgba(var(--mono-rgb-100), 0.06);
		border-color: var(--background-modifier-border);
		text-decoration: line-through;
	}

	.lumina-message__memory-popover {
		position: absolute;
		bottom: calc(100% + 6px);
		right: 0;
		z-index: 40;
		width: 260px;
		max-width: min(260px, calc(100vw - 32px));
		padding: 8px;
		border-radius: 8px;
		background: var(--background-primary);
		border: 1px solid var(--background-modifier-border);
		box-shadow: 0 6px 18px rgba(0, 0, 0, 0.16);
	}

	.lumina-message__memory-popover-list {
		display: flex;
		flex-direction: column;
		gap: 8px;
	}

	.lumina-message__memory-item {
		display: flex;
		flex-direction: column;
		gap: 4px;
		padding-bottom: 6px;
		border-bottom: 1px solid var(--background-modifier-border);
	}

	.lumina-message__memory-item:last-child {
		padding-bottom: 0;
		border-bottom: none;
	}

	.lumina-message__memory-item.is-undone .lumina-message__memory-content {
		text-decoration: line-through;
		color: var(--text-muted);
	}

	.lumina-message__memory-meta {
		display: flex;
		align-items: center;
		gap: 6px;
		font-size: 10px;
		color: var(--text-muted);
	}

	.lumina-message__memory-scope {
		font-weight: 600;
		color: var(--interactive-accent);
	}

	.lumina-message__memory-undone-tag {
		color: var(--text-muted);
	}

	.lumina-message__memory-content {
		font-size: 11.5px;
		color: var(--text-normal);
		line-height: 1.4;
		word-break: break-word;
	}

	.lumina-message__memory-btns {
		display: flex;
		gap: 6px;
		margin-top: 2px;
	}

	.lumina-message__memory-action-btn {
		font-size: 10.5px;
		padding: 2px 7px;
		height: auto;
		border-radius: 4px;
		background: var(--background-secondary);
		border: 1px solid var(--background-modifier-border);
		color: var(--text-normal);
		cursor: pointer;
	}

	.lumina-message__memory-action-btn:hover:not(:disabled) {
		background: var(--background-modifier-hover);
	}

	.lumina-message__memory-action-btn:disabled {
		opacity: 0.5;
		cursor: default;
	}

	:global(body.is-mobile) .lumina-message__memory-action-btn {
		min-height: 32px;
		padding: 4px 10px;
		font-size: 12px;
	}

	/* 좁은 채팅 컨테이너(폰·태블릿 사이드바 <= 520px)에서만 말풍선 좌우 여백 축소 */
	@container (max-width: 520px) {
		:global(body.is-mobile) .lumina-message {
			padding: 10px 12px;
		}

		:global(body.is-mobile) .lumina-message--user {
			margin-left: 14px;
		}

		:global(body.is-mobile) .lumina-message--assistant {
			margin-right: 4px;
		}

		:global(body.is-mobile) .lumina-message--context-summary {
			margin-left: 8px;
		}
	}
</style>