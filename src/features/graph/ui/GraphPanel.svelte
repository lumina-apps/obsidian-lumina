<script lang="ts">
	import { onMount, untrack } from 'svelte';
	import { Platform, TFile, Notice, type EventRef } from 'obsidian';
	import type LuminaPlugin from '../../../main';
	import { isRagEnabled } from '../../../core/store/settingsStore';
	import { indexingState } from '../../../core/store/ragStore';
	import { graphState, updateGraphState } from '../graphStore';
	import {
		buildGraphData,
		applyWikilinkOverlay,
		extractBasename,
		makeGraphPairKey,
		invalidateEdgeCache,
		type GraphData,
	} from '../graphDataBuilder';
	import {
		connectGraphNotesWithWikilink,
		type GraphLinkDirection,
	} from '../graphLinkConnector';
	import GraphControls from './GraphControls.svelte';
	import GraphCanvas from './GraphCanvas.svelte';
	import { tStore } from '../../../shared/locales/index';
	import { debugLogger } from '../../../shared/debugLogger';
	import { normalizeError } from '../../../shared/utils/errorUtils';
	import { resolveActiveEmbeddingModelName } from '../../../shared/utils/modelUtils';
	import { getAdaptiveMinSimilarity } from '../../../shared/utils/vectorUtils';
	import { resolveSafeLeafTarget, revealLeafOnMobile } from '../../../shared/utils/workspaceNavUtils';

	let { plugin }: { plugin: LuminaPlugin } = $props();

	let baseGraphData = $state<GraphData | null>(null);
	let manualLinkedPairs = $state<Set<string>>(new Set());
	let selectedLatentEdge = $state<{
		source: string;
		target: string;
		weight: number;
		x: number;
		y: number;
	} | null>(null);
	let isConnectingEdge = $state(false);
	let connectPopoverEl = $state<HTMLDivElement | null>(null);
	let activeFileListener: EventRef | null = null;
	let lastParamsStr = '';
	let lastFocusPath: string | null = null;

	/** 모바일 플로팅 하단 네비게이션 높이를 고려한 팝오버 하단 안전 여백을 계산합니다. */
	function getPopoverBottomInset(): number {
		if (!Platform.isMobile) return 8;
		if (typeof document === 'undefined' || typeof getComputedStyle !== 'function') return 72;
		const bodyStyle = getComputedStyle(document.body);
		const navHeight = parseFloat(bodyStyle.getPropertyValue('--navbar-height')) || 0;
		const navBottom = parseFloat(bodyStyle.getPropertyValue('--navbar-bottom-offset')) || 0;
		const measured = navHeight + navBottom;
		if (measured > 0) return measured + 12;
		if (
			document.body.classList.contains('is-floating-nav') &&
			!document.body.classList.contains('is-hidden-nav')
		) {
			return 72;
		}
		return 24;
	}

	const graphData = $derived.by((): GraphData | null => {
		if (!baseGraphData) return null;
		return applyWikilinkOverlay(baseGraphData, plugin.app.metadataCache?.resolvedLinks, {
			showOverlay: $graphState.showWikilinkOverlay,
			includePureWikilinks: $graphState.showPureWikilinks,
			extraLinkedPairs: manualLinkedPairs,
		});
	});

	let debounceTimer: number | null = null;
	let currentAbortController: AbortController | null = null;
	let latestRequestId = 0;

	const handleEscape = (e: KeyboardEvent) => {
		if (e.key === 'Escape' && selectedLatentEdge) {
			selectedLatentEdge = null;
		}
	};

	onMount(() => {
		// 사용자가 직접 슬라이더를 조정하기 전에는 활성 임베딩 모델 특성에 맞춰 기본 유사도를 초기화한다.
		if (!$graphState.hasUserAdjustedSimilarity) {
			const activeModelName = resolveActiveEmbeddingModelName(plugin.settings?.connections?.embedding);
			const adaptiveMinSim = getAdaptiveMinSimilarity(0.6, activeModelName);
			if ($graphState.minSimilarity !== adaptiveMinSim) {
				updateGraphState({ minSimilarity: adaptiveMinSim });
			}
		}

		const activeFile = plugin.app.workspace.getActiveFile();
		if (activeFile) lastFocusPath = activeFile.path;

		// Listen to active leaf changes to update 'local' mode focus
		activeFileListener = plugin.app.workspace.on('active-leaf-change', () => {
			if ($graphState.mode === 'local') {
				const newActiveFile = plugin.app.workspace.getActiveFile();
				if (newActiveFile && newActiveFile.path !== lastFocusPath) {
					lastFocusPath = newActiveFile.path;
					queueRebuild(true);
				}
			}
		});

		// Initial build
		queueRebuild(true);
		window.addEventListener('keydown', handleEscape);

		return () => {
			window.removeEventListener('keydown', handleEscape);
			if (debounceTimer !== null) {
				window.clearTimeout(debounceTimer);
			}
			if (currentAbortController) {
				currentAbortController.abort();
			}
			if (activeFileListener) {
				plugin.app.workspace.offref(activeFileListener);
			}
			invalidateEdgeCache();
		};
	});

	// Watch for store changes (minSimilarity, maxK, mode, localDepth) to rebuild graph
	$effect(() => {
		const m = $graphState.mode;
		const sim = $graphState.minSimilarity;
		const k = $graphState.maxK;
		const d = $graphState.localDepth;
		const status = $indexingState.status;
		const ready = status === 'ready';
		
		if (status === 'indexing' || status === 'loading-model') {
			invalidateEdgeCache();
		}
		
		if (ready) {
			const paramsStr = JSON.stringify({ m, sim, k, d });
			if (paramsStr !== lastParamsStr) {
				lastParamsStr = paramsStr;
				untrack(() => {
					if (m === 'local') {
						const activeFile = plugin.app.workspace.getActiveFile();
						if (activeFile) lastFocusPath = activeFile.path;
					}
					queueRebuild(false);
				});
			}
		}
	});

	function queueRebuild(immediate: boolean = false) {
		if (debounceTimer !== null) {
			window.clearTimeout(debounceTimer);
			debounceTimer = null;
		}

		if (immediate) {
			void executeRebuild();
		} else {
			debounceTimer = window.setTimeout(() => {
				debounceTimer = null;
				void executeRebuild();
			}, 250);
		}
	}

	async function executeRebuild() {
		selectedLatentEdge = null;
		if (!$isRagEnabled || $indexingState.status !== 'ready') {
			baseGraphData = null;
			return;
		}

		if (!plugin.indexer || plugin.indexer.indexedParentChunks.length === 0) {
			baseGraphData = { nodes: [], links: [] };
			return;
		}

		if (currentAbortController) {
			currentAbortController.abort();
		}
		const abortController = new AbortController();
		currentAbortController = abortController;
		const requestId = ++latestRequestId;

		let focusPath: string | null = null;
		if ($graphState.mode === 'local') {
			focusPath = lastFocusPath;
		}

		try {
			const data = await buildGraphData(
				plugin.indexer.indexedParentChunks,
				plugin.indexer.indexedChildChunks,
				$graphState.minSimilarity,
				$graphState.maxK,
				$graphState.mode,
				focusPath,
				$graphState.localDepth,
				abortController.signal,
				plugin.indexer.documentCentroids,
			);

			if (requestId === latestRequestId && !abortController.signal.aborted) {
				baseGraphData = data;
			}
		} catch (e) {
			if (abortController.signal.aborted || (e instanceof DOMException && e.name === 'AbortError')) {
				return;
			}
			debugLogger.logError('graph', normalizeError(e, `Graph rebuild failed: ${e}`));
			if (requestId === latestRequestId) {
				updateGraphState({ errorMessage: String(e) });
			}
		}
	}

	function handleLatentEdgeClick(
		edge: { source: string; target: string; weight: number },
		pos: { x: number; y: number },
	): void {
		selectedLatentEdge = {
			source: edge.source,
			target: edge.target,
			weight: edge.weight,
			x: pos.x,
			y: pos.y,
		};
	}

	async function handleConnectEdge(direction: GraphLinkDirection): Promise<void> {
		if (!selectedLatentEdge || isConnectingEdge) return;
		const { source, target } = selectedLatentEdge;
		isConnectingEdge = true;
		try {
			const res = await connectGraphNotesWithWikilink(plugin.app, source, target, direction);
			const pairKey = makeGraphPairKey(source, target);
			if (res.updatedPaths.length > 0) {
				const next = new Set(manualLinkedPairs);
				next.add(pairKey);
				manualLinkedPairs = next;
				new Notice($tStore('graph.linkConnected'));
			} else if (res.alreadyLinkedPaths.length > 0) {
				const next = new Set(manualLinkedPairs);
				next.add(pairKey);
				manualLinkedPairs = next;
				new Notice($tStore('graph.linkAlreadyConnected'));
			} else {
				new Notice($tStore('graph.linkConnectFailed'));
			}
		} catch (e) {
			debugLogger.logError('graph', normalizeError(e, `Failed to connect graph notes: ${e}`));
			new Notice($tStore('graph.linkConnectFailed'));
		} finally {
			isConnectingEdge = false;
			selectedLatentEdge = null;
		}
	}

	async function handleNodeClick(nodeId: string) {
		try {
			const file = plugin.app.vault.getAbstractFileByPath(nodeId);
			if (file instanceof TFile) {
				const workspace = plugin.app.workspace;
				const leaf = workspace.getLeaf(resolveSafeLeafTarget(workspace, false));
				await leaf.openFile(file);
				await revealLeafOnMobile(workspace, leaf);
			}
		} catch (e) {
			debugLogger.logError('graph', normalizeError(e, `Failed to open node file ${nodeId}: ${e}`));
		}
	}
</script>

<div class="lumina-graph-panel">
	{#if !$isRagEnabled}
		<div class="lumina-graph-panel__empty">
			<div class="lumina-graph-panel__empty-icon">🔍</div>
			<p>{$tStore('discovery.emptyStateText')}</p>
			<p class="lumina-graph-panel__empty-sub">
				{Platform.isMobile ? $tStore('uiMessages.noticeMobileRag') : $tStore('discovery.emptyStateSub')}
			</p>
		</div>
	{:else if $indexingState.status === 'error'}
		<div class="lumina-graph-panel__empty">
			<div class="lumina-graph-panel__empty-icon">⚠️</div>
			<p>{$indexingState.errorMessage || $tStore('discovery.indexError')}</p>
		</div>
	{:else if $indexingState.status === 'idle' && !plugin.indexer}
		<div class="lumina-graph-panel__empty">
			<div class="lumina-graph-panel__empty-icon">🔍</div>
			<p>{$tStore('discovery.emptyStateText')}</p>
			<p class="lumina-graph-panel__empty-sub">
				{Platform.isMobile ? $tStore('uiMessages.noticeMobileRag') : $tStore('discovery.emptyStateSub')}
			</p>
		</div>
	{:else if $indexingState.status !== 'ready'}
		<div class="lumina-graph-panel__empty">
			<div class="spinner"></div>
			<p style="margin-top: 12px;">{$tStore('graph.indexing')}</p>
		</div>
	{:else if !graphData}
		<div class="lumina-graph-panel__empty">
			<div class="spinner"></div>
			<p style="margin-top: 12px;">{$tStore('graph.initializing')}</p>
		</div>
	{:else if graphData.nodes.length === 0 && !$graphState.isCalculating}
		<div class="lumina-graph-panel__empty">
			<GraphControls {plugin} {graphData} />
			<p>{$tStore('graph.noNodes')}</p>
		</div>
	{:else}
		<GraphControls {plugin} {graphData} />
		
		{#if $graphState.isCalculating}
			<div class="lumina-graph-panel__overlay">
				<div class="spinner"></div>
				<span style="margin-top: 8px;">{$tStore('graph.calculating')}</span>
			</div>
		{/if}

		{#if $graphState.errorMessage}
			<div class="lumina-graph-panel__error">
				{$graphState.errorMessage}
			</div>
		{/if}

		<GraphCanvas
			{graphData}
			onNodeClick={handleNodeClick}
			showOverlay={$graphState.showWikilinkOverlay}
			onLatentEdgeClick={handleLatentEdgeClick}
		/>

		{#if selectedLatentEdge}
			{@const srcName = extractBasename(selectedLatentEdge.source)}
			{@const tgtName = extractBasename(selectedLatentEdge.target)}
			{@const popoverHeight = connectPopoverEl?.offsetHeight || 220}
			{@const popX = Math.max(8, Math.min(selectedLatentEdge.x + 8, window.innerWidth - 276))}
			{@const popY = Math.max(8, Math.min(selectedLatentEdge.y + 8, window.innerHeight - popoverHeight - getPopoverBottomInset()))}
			<div
				bind:this={connectPopoverEl}
				class="lumina-graph-connect-popover"
				style="left: {popX}px; top: {popY}px;"
				role="dialog"
				aria-label={$tStore('graph.connectPopoverTitle')}
			>
				<div class="lumina-graph-connect-popover__header">
					<span class="lumina-graph-connect-popover__title">
						{$tStore('graph.connectPopoverTitle')}
					</span>
					<button
						type="button"
						class="lumina-graph-connect-popover__close"
						aria-label={$tStore('common.close')}
						onclick={() => { selectedLatentEdge = null; }}
					>
						×
					</button>
				</div>
				<div class="lumina-graph-connect-popover__pair">
					{srcName} ↔ {tgtName} · {Math.round(selectedLatentEdge.weight * 100)}%
				</div>
				<div class="lumina-graph-connect-popover__actions">
					<button
						type="button"
						disabled={isConnectingEdge}
						onclick={() => void handleConnectEdge('source-to-target')}
					>
						{$tStore('graph.addLinkToSource', { source: srcName, target: tgtName })}
					</button>
					<button
						type="button"
						disabled={isConnectingEdge}
						onclick={() => void handleConnectEdge('target-to-source')}
					>
						{$tStore('graph.addLinkToTarget', { source: srcName, target: tgtName })}
					</button>
					<button
						type="button"
						class="is-primary"
						disabled={isConnectingEdge}
						onclick={() => void handleConnectEdge('bidirectional')}
					>
						{$tStore('graph.addLinkBoth')}
					</button>
				</div>
			</div>
		{/if}
	{/if}
</div>

<style>
	.lumina-graph-panel {
		display: flex;
		flex-direction: column;
		height: 100%;
		background: var(--background-primary);
		font-family: var(--font-interface);
		position: relative;
	}

	.lumina-graph-panel__empty {
		display: flex;
		flex-direction: column;
		align-items: center;
		justify-content: center;
		height: 100%;
		padding: 20px;
		text-align: center;
		color: var(--text-muted);
	}

	.lumina-graph-panel__empty-icon {
		font-size: 32px;
		margin-bottom: 12px;
	}

	.lumina-graph-panel__empty-sub {
		font-size: 12px;
		opacity: 0.8;
		margin-top: 4px;
	}

	.spinner {
		width: 24px;
		height: 24px;
		border: 2px solid var(--background-modifier-border);
		border-top-color: var(--interactive-accent);
		border-radius: 50%;
		animation: spin 1s linear infinite;
	}

	@keyframes spin {
		to { transform: rotate(360deg); }
	}

	.lumina-graph-panel__overlay {
		position: absolute;
		top: 50%;
		left: 50%;
		transform: translate(-50%, -50%);
		background: rgba(var(--background-primary-rgb), 0.8);
		padding: 20px;
		border-radius: 8px;
		display: flex;
		flex-direction: column;
		align-items: center;
		z-index: 50;
		color: var(--text-muted);
		border: 1px solid var(--background-modifier-border);
	}

	.lumina-graph-panel__error {
		position: absolute;
		bottom: 20px;
		left: 50%;
		transform: translateX(-50%);
		background: var(--background-modifier-error);
		color: var(--text-on-accent);
		padding: 8px 16px;
		border-radius: 6px;
		z-index: 50;
		font-size: 13px;
	}

	.lumina-graph-connect-popover {
		position: fixed;
		z-index: 120;
		width: 264px;
		max-width: calc(100vw - 16px);
		padding: 10px 12px;
		border-radius: 8px;
		background: var(--background-primary);
		border: 1px solid var(--background-modifier-border);
		box-shadow: 0 8px 24px rgba(0, 0, 0, 0.25);
		display: flex;
		flex-direction: column;
		gap: 8px;
	}

	.lumina-graph-connect-popover__header {
		display: flex;
		justify-content: space-between;
		align-items: center;
	}

	.lumina-graph-connect-popover__title {
		font-size: 12px;
		font-weight: 700;
		color: var(--text-normal);
	}

	.lumina-graph-connect-popover__close {
		background: transparent;
		border: none;
		color: var(--text-muted);
		font-size: 15px;
		line-height: 1;
		padding: 2px 4px;
		cursor: pointer;
		height: auto;
	}

	.lumina-graph-connect-popover__pair {
		font-size: 11px;
		color: var(--text-muted);
		word-break: break-all;
	}

	.lumina-graph-connect-popover__actions {
		display: flex;
		flex-direction: column;
		gap: 5px;
	}

	.lumina-graph-connect-popover__actions button {
		width: 100%;
		padding: 5px 8px;
		font-size: 11.5px;
		border-radius: 5px;
		border: 1px solid var(--background-modifier-border);
		background: var(--background-secondary);
		color: var(--text-normal);
		cursor: pointer;
		height: auto;
		text-align: left;
		white-space: normal;
	}

	.lumina-graph-connect-popover__actions button:hover:not(:disabled) {
		background: var(--background-modifier-hover);
	}

	.lumina-graph-connect-popover__actions button.is-primary {
		background: var(--interactive-accent);
		color: var(--text-on-accent);
		border-color: var(--interactive-accent);
		font-weight: 600;
		text-align: center;
	}

	.lumina-graph-connect-popover__actions button:disabled {
		opacity: 0.5;
		cursor: not-allowed;
	}
</style>
