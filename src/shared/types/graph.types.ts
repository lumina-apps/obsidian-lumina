/**
 * graph.types.ts
 *
 * Graph representation types for RAG semantic graphs and visualizers.
 */

export interface GraphNode {
	id: string; // vault relative path
	name: string; // basename
	group: string; // top-level folder
	degree: number; // number of connections
}

/** 그래프 엣지 유형: 시맨틱 미연결(잠재), 순수 위키링크, 양쪽 모두 */
export type GraphEdgeKind = 'semantic' | 'wikilink' | 'both';

export interface GraphEdge {
	source: string; // source node id (path)
	target: string; // target node id (path)
	weight: number; // cosine similarity score
	/** 위키링크 오버레이 분류 결과 */
	kind?: GraphEdgeKind;
}

export interface GraphData {
	nodes: GraphNode[];
	links: GraphEdge[];
}

