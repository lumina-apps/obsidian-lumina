<script lang="ts">
	import { Platform } from 'obsidian';
	import { onMount, onDestroy } from 'svelte';
	import ForceGraph from 'force-graph';
	import type { GraphData, GraphNode, GraphEdge } from '../../../shared/types/graph.types';
	import { graphState, updateGraphState } from '../graphStore';
	import { extractBasename } from '../graphDataBuilder';
	import { tStore } from '../../../shared/locales/index';
	import GraphTooltip from './GraphTooltip.svelte';

	let {
		graphData,
		onNodeClick,
		showOverlay = true,
		onLatentEdgeClick,
	}: {
		graphData: GraphData;
		onNodeClick: (nodeId: string) => void;
		showOverlay?: boolean;
		onLatentEdgeClick?: (
			edge: { source: string; target: string; weight: number },
			pos: { x: number; y: number },
		) => void;
	} = $props();

	type ForceNode = GraphNode & { x: number; y: number; vx?: number; vy?: number; index?: number };
	type ForceLink = GraphEdge & { source: ForceNode | string; target: ForceNode | string };

	let container: HTMLElement;
	let graph: ReturnType<typeof ForceGraph>;
	let resizeObserver: ResizeObserver;

	let hoveredNode = $state<GraphNode | null>(null);
	let hoveredPos = $state<{x: number, y: number} | null>(null);
	let hoveredLatentEdge = $state<{ source: string; target: string; weight: number } | null>(null);
	let hoveredLatentPos = $state<{ x: number; y: number } | null>(null);
	let mobilePreviewNodeId = $state<string | null>(null);
	let resolvedFontFamily = 'sans-serif';
	let visibilityHandler: (() => void) | null = null;

	/** force-graph의 문자열/노드객체 혼용 링크 끝점을 ID 문자열로 안전하게 추출합니다. */
	function resolveEdgeEndpoints(link: ForceLink): { source: string; target: string } {
		const source = typeof link.source === 'object' ? (link.source as ForceNode).id : link.source;
		const target = typeof link.target === 'object' ? (link.target as ForceNode).id : link.target;
		return { source, target };
	}

	/** 엣지 유형·검색·포커스 상태에 따른 링크 색상을 계산합니다. */
	function computeLinkColor(link: ForceLink, s: string, f: string | null): string {
		const w = link.weight;
		const kind = showOverlay ? link.kind : undefined;
		let rgb = '139, 92, 246';
		let opacity = w * 0.3 + 0.05;

		if (kind === 'semantic') {
			rgb = '245, 158, 11';
			opacity = w * 0.45 + 0.12;
		} else if (kind === 'wikilink') {
			rgb = '148, 163, 184';
			opacity = 0.25;
		} else if (kind === 'both') {
			rgb = '139, 92, 246';
			opacity = Math.min(0.85, w * 0.5 + 0.25);
		}

		if (s) {
			const { source: sNode, target: tNode } = resolveEdgeEndpoints(link);
			const sH = highlightSet.has(sNode);
			const tH = highlightSet.has(tNode);
			opacity = (sH || tH) ? Math.min(0.9, opacity + 0.45) : 0.02;
		} else if (f) {
			const { source: sNode, target: tNode } = resolveEdgeEndpoints(link);
			const isConnected = sNode === f || tNode === f;
			opacity = isConnected ? Math.min(0.9, opacity + 0.45) : 0.02;
		}

		return `rgba(${rgb}, ${opacity})`;
	}

	// Color Palette mapping for folders
	const FOLDER_COLORS = [
		'#8b5cf6', // violet
		'#3b82f6', // blue
		'#10b981', // emerald
		'#f59e0b', // amber
		'#ef4444', // red
		'#ec4899', // pink
		'#14b8a6', // teal
		'#f97316', // orange
	];
	const colorMap = new Map<string, string>();

	function getGroupColor(group: string): string {
		if (!group || group === '__root__' || group === '/') return '#9ca3af'; // gray for root
		if (!colorMap.has(group)) {
			colorMap.set(group, FOLDER_COLORS[colorMap.size % FOLDER_COLORS.length]);
		}
		return colorMap.get(group)!;
	}

	let highlightSet = new Set<string>();
	let neighborSet = new Set<string>();
	let searchQueryLower = '';

	const handleMouseDown = () => { if (container) container.style.cursor = 'grabbing'; };
	const handleMouseUp = () => { if (container) container.style.cursor = 'grab'; };

	function isHighlighted(node: GraphNode) {
		if (!searchQueryLower) return false;
		return highlightSet.has(node.id);
	}

	function isDimmed(node: GraphNode) {
		if (searchQueryLower) {
			return !highlightSet.has(node.id);
		}
		if ($graphState.focusedPath) {
			return !neighborSet.has(node.id);
		}
		return false;
	}

	onMount(() => {
		// Canvas 2D ctx.font는 CSS 변수(var(--font-interface))를 해석하지 못하므로 실제 폰트 패밀리를 해석
		resolvedFontFamily = (getComputedStyle(container).fontFamily || 'sans-serif').trim() || 'sans-serif';

		graph = ForceGraph()(container)
			.backgroundColor('rgba(0,0,0,0)') // Transparent background for theme support
			.nodeId('id')
			.nodeLabel(() => '') // handled by custom tooltip
			.nodeVal(node => Math.max(2, (node as GraphNode).degree * 1.5))
			.nodeColor(node => getGroupColor((node as GraphNode).group))
			.linkWidth(link => {
				const l = link as ForceLink;
				if (showOverlay && l.kind === 'both') return Math.max(0.8, Math.pow(l.weight, 2) * 1.1);
				if (showOverlay && l.kind === 'semantic') return Math.max(0.6, Math.pow(l.weight, 2) * 0.9);
				return Math.max(0.1, Math.pow(l.weight, 2) * 0.6);
			})
			.linkHoverPrecision(Platform.isMobile ? 16 : 6)
			.linkLineDash(link => (showOverlay && (link as ForceLink).kind === 'semantic') ? [4, 4] : null)
			.linkColor(link => computeLinkColor(link as ForceLink, $graphState.searchQuery, $graphState.focusedPath))
			.onLinkHover(link => {
				if (hoveredNode) return;
				const l = link as ForceLink | null;
				if (showOverlay && l && l.kind === 'semantic') {
					const { source, target } = resolveEdgeEndpoints(l);
					hoveredLatentEdge = { source, target, weight: l.weight };
					if (typeof l.source === 'object' && typeof l.target === 'object') {
						const midX = ((l.source as ForceNode).x + (l.target as ForceNode).x) / 2;
						const midY = ((l.source as ForceNode).y + (l.target as ForceNode).y) / 2;
						const pos = graph.graph2ScreenCoords(midX, midY);
						const rect = container?.getBoundingClientRect();
						hoveredLatentPos = {
							x: pos.x + (rect?.left ?? 0),
							y: pos.y + (rect?.top ?? 0),
						};
					}
					container.style.cursor = 'pointer';
				} else {
					hoveredLatentEdge = null;
					hoveredLatentPos = null;
					container.style.cursor = 'grab';
				}
			})
			.onLinkClick((link, event) => {
				const l = link as ForceLink;
				if (!showOverlay || l.kind !== 'semantic') return;
				const { source, target } = resolveEdgeEndpoints(l);
				let pos = { x: window.innerWidth / 2, y: window.innerHeight / 2 };
				if (event && typeof event.clientX === 'number' && typeof event.clientY === 'number') {
					pos = { x: event.clientX, y: event.clientY };
				} else if (typeof l.source === 'object' && typeof l.target === 'object') {
					const midX = ((l.source as ForceNode).x + (l.target as ForceNode).x) / 2;
					const midY = ((l.source as ForceNode).y + (l.target as ForceNode).y) / 2;
					const screen = graph.graph2ScreenCoords(midX, midY);
					const rect = container?.getBoundingClientRect();
					pos = { x: screen.x + (rect?.left ?? 0), y: screen.y + (rect?.top ?? 0) };
				}
				hoveredLatentEdge = null;
				hoveredLatentPos = null;
				onLatentEdgeClick?.({ source, target, weight: l.weight }, pos);
			})
			.onNodeHover((node, prevNode) => {
				if (node) {
					hoveredLatentEdge = null;
					hoveredLatentPos = null;
					hoveredNode = node as GraphNode;
					// fixed 툴팁 배치를 위해 컨테이너 뷰포트 오프셋을 합산한 화면 좌표 계산
					const pos = graph.graph2ScreenCoords((node as ForceNode).x, (node as ForceNode).y);
					const rect = container?.getBoundingClientRect();
					hoveredPos = {
						x: pos.x + (rect?.left ?? 0),
						y: pos.y + (rect?.top ?? 0),
					};
					updateGraphState({ focusedPath: (node as GraphNode).id });
					container.style.cursor = 'pointer';
				} else {
					hoveredNode = null;
					hoveredPos = null;
					updateGraphState({ focusedPath: null });
					container.style.cursor = 'grab';
				}
			})
			.onNodeClick(node => {
				const clicked = node as GraphNode;
				// 모바일에서는 첫 탭으로 툴팁/이웃 하이라이트 미리보기를 표시하고, 동일 노드 재탭 시 노트를 엽니다.
				// (모바일 터치에서는 pointerdown 직후 onNodeHover가 먼저 실행되므로 별도 상태 mobilePreviewNodeId로 판별)
				if (Platform.isMobile && mobilePreviewNodeId !== clicked.id) {
					mobilePreviewNodeId = clicked.id;
					hoveredNode = clicked;
					const pos = graph.graph2ScreenCoords((node as ForceNode).x, (node as ForceNode).y);
					const rect = container?.getBoundingClientRect();
					hoveredPos = {
						x: pos.x + (rect?.left ?? 0),
						y: pos.y + (rect?.top ?? 0),
					};
					updateGraphState({ focusedPath: clicked.id });
					return;
				}
				mobilePreviewNodeId = null;
				onNodeClick(clicked.id);
			})
			.onBackgroundClick(() => {
				// 빈 배경 탭/클릭 시 선택·미리보기 툴팁과 포커스 하이라이트 해제
				mobilePreviewNodeId = null;
				hoveredNode = null;
				hoveredPos = null;
				hoveredLatentEdge = null;
				hoveredLatentPos = null;
				updateGraphState({ focusedPath: null });
			})
			.onZoom(() => {
				// 모바일 핀치 줌·팬 중 fixed 툴팁이 제자리에 남아 가리지 않도록 숨김
				if (Platform.isMobile && hoveredPos) {
					hoveredPos = null;
				}
				if (hoveredLatentPos) {
					hoveredLatentPos = null;
				}
			})
			.cooldownTicks(100);

		// Custom Canvas drawing for focus/highlight effects
		graph.nodeCanvasObject((node: ForceNode, ctx: CanvasRenderingContext2D, globalScale: number) => {
			const label = node.name;
			// 줌인/아웃에 비례하되, 너무 작아지거나 커지지 않게 조정
			const fontSize = Math.max(4, 10 / globalScale);
			
			// 기존 * 4 배율을 없애고, 기본 크기를 작게(최소 2, 최대 10 내외) 설정
			const radius = Math.sqrt(Math.max(1, node.degree)) * 1.2 + 1.5;
			
			const dimmed = isDimmed(node);
			const highlight = isHighlighted(node);
			
			ctx.beginPath();
			ctx.arc(node.x, node.y, radius, 0, 2 * Math.PI, false);
			
			const color = getGroupColor(node.group);
			ctx.fillStyle = dimmed ? `${color}40` : color; // 40 = ~25% opacity
			ctx.fill();

			// Highlight ring
			if (highlight) {
				ctx.lineWidth = 1.5 / globalScale;
				ctx.strokeStyle = '#f59e0b'; // amber
				ctx.stroke();
			} else if (node.id === $graphState.focusedPath) {
				ctx.lineWidth = 1.5 / globalScale;
				ctx.strokeStyle = '#8b5cf6'; // violet
				ctx.stroke();
			}

			// Render node label only when zoomed in enough or highlighted/focused
			if (globalScale >= 0.8 || highlight || node.id === $graphState.focusedPath) {
				const isLight = document.body.classList.contains('theme-light');
				ctx.font = `${fontSize}px ${resolvedFontFamily}`;
				ctx.textAlign = 'center';
				ctx.textBaseline = 'middle';
				ctx.fillStyle = dimmed 
					? (isLight ? 'rgba(0, 0, 0, 0.3)' : 'rgba(150,150,150,0.3)') 
					: (isLight ? 'rgba(0, 0, 0, 0.8)' : 'rgba(200,200,200,0.8)');
				ctx.fillText(label, node.x, node.y + radius + fontSize / 2 + 2 / globalScale);
			}
		});

		// 모바일 터치 히트 영역 확장 (시각적 반지름보다 넓은 최소 14px 히트 타깃)
		if (typeof graph.nodePointerAreaPaint === 'function') {
			graph.nodePointerAreaPaint((obj: ForceNode, paintColor: string, ctx: CanvasRenderingContext2D, globalScale: number) => {
				const visualRadius = Math.sqrt(Math.max(1, obj.degree)) * 1.2 + 1.5;
				const hitRadius = Platform.isMobile
					? Math.max(visualRadius, 14 / Math.max(0.25, globalScale))
					: visualRadius;
				ctx.fillStyle = paintColor;
				ctx.beginPath();
				ctx.arc(obj.x, obj.y, hitRadius, 0, 2 * Math.PI, false);
				ctx.fill();
			});
		}

		resizeObserver = new ResizeObserver(() => {
			if (container) {
				graph.width(container.clientWidth);
				graph.height(container.clientHeight);
			}
		});
		resizeObserver.observe(container);

		// 백그라운드 전환 시 애니메이션 정지 / 복귀 시 재개하여 모바일 배터리 소모 방지
		visibilityHandler = () => {
			if (!graph) return;
			if (document.visibilityState === 'hidden') {
				graph.pauseAnimation?.();
			} else if (document.visibilityState === 'visible') {
				graph.resumeAnimation?.();
			}
		};
		document.addEventListener('visibilitychange', visibilityHandler);
		
		// Set initial cursor
		container.style.cursor = 'grab';
		container.addEventListener('mousedown', handleMouseDown);
		window.addEventListener('mouseup', handleMouseUp);
	});

	onDestroy(() => {
		if (resizeObserver) resizeObserver.disconnect();
		if (visibilityHandler) {
			document.removeEventListener('visibilitychange', visibilityHandler);
			visibilityHandler = null;
		}
		if (graph) {
			graph._destructor?.();
		}
		if (container) {
			container.removeEventListener('mousedown', handleMouseDown);
		}
		window.removeEventListener('mouseup', handleMouseUp);
	});

	// React to data changes
	$effect(() => {
		if (graph && graphData) {
			graph.graphData(graphData);
			
			// 데이터가 로드된 후 물리 엔진을 확실하게 재설정
			if (graph.d3Force('charge')) {
				// 반발력(strength)을 강하게 주어 뭉침을 해소하되, 
				// 거리가 먼 덩어리(cluster)끼리는 밀어내지 않도록(distanceMax) 제한하여 빈 공간 낭비를 없앰
				graph.d3Force('charge').strength(-400).distanceMax(250);
			}
			if (graph.d3Force('link')) {
				// 노드 간 연결선 거리를 띄워서 숨통을 틔움
				graph.d3Force('link').distance(80);
			}
			// 빈 공간 없이 화면 중앙으로 부드럽게 당겨주는 중력(center force) 강화
			if (graph.d3Force('center')) {
				graph.d3Force('center').strength(0.1); // 중심 당김 힘 명시적 강화
			}
			// 변경된 물리 설정 적용을 위해 시뮬레이션 재가열
			graph.d3ReheatSimulation();
		}
	});

	// React to focus/highlight/overlay changes (trigger re-render)
	$effect(() => {
		const f = $graphState.focusedPath;
		const s = $graphState.searchQuery;
		const overlay = showOverlay;
		if (graph && graphData) {
			searchQueryLower = s ? s.toLowerCase() : '';

			highlightSet.clear();
			if (searchQueryLower) {
				for (const node of graphData.nodes) {
					if (node.name.toLowerCase().includes(searchQueryLower) || node.group.toLowerCase().includes(searchQueryLower)) {
						highlightSet.add(node.id);
					}
				}
			}

			neighborSet.clear();
			if (f && graphData.links) {
				for (const link of graphData.links) {
					const { source: sNode, target: tNode } = resolveEdgeEndpoints(link as ForceLink);
					if (sNode === f) neighborSet.add(tNode);
					if (tNode === f) neighborSet.add(sNode);
				}
				neighborSet.add(f);
			}

			graph.linkLineDash((link: ForceLink) => (overlay && link.kind === 'semantic') ? [4, 4] : null);
			graph.linkColor((link: ForceLink) => computeLinkColor(link, s, f));

			// Force redraw of nodes by dirtying an accessor
			graph.nodeColor(graph.nodeColor());
		}
	});

</script>

<div class="lumina-graph-canvas" data-ignore-swipe="true" bind:this={container}></div>

{#if hoveredNode && hoveredPos}
	<GraphTooltip node={hoveredNode} x={hoveredPos.x} y={hoveredPos.y} />
{:else if !hoveredNode && hoveredLatentEdge && hoveredLatentPos}
	<div
		class="lumina-graph-edge-hint"
		style="left: {Math.max(8, Math.min(hoveredLatentPos.x + 12, window.innerWidth - 260))}px; top: {Math.max(8, Math.min(hoveredLatentPos.y + 12, window.innerHeight - 64))}px;"
	>
		{$tStore('graph.latentEdgeHint', {
			source: extractBasename(hoveredLatentEdge.source),
			target: extractBasename(hoveredLatentEdge.target),
			score: Math.round(hoveredLatentEdge.weight * 100),
		})}
	</div>
{/if}

<style>
	.lumina-graph-canvas {
		width: 100%;
		height: 100%;
		overflow: hidden;
		touch-action: none;
	}

	.lumina-graph-edge-hint {
		position: fixed;
		pointer-events: none;
		z-index: 95;
		max-width: 250px;
		padding: 5px 9px;
		border-radius: 6px;
		background: var(--background-primary);
		border: 1px solid #f59e0b;
		color: var(--text-normal);
		font-size: 11px;
		box-shadow: 0 4px 12px rgba(0, 0, 0, 0.2);
	}
</style>
