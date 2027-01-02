import { writable } from 'svelte/store';

export interface GraphViewState {
	mode: 'local' | 'global';
	minSimilarity: number;
	/** 사용자가 그래프 유사도 슬라이더를 수동 조정했는지 여부 */
	hasUserAdjustedSimilarity: boolean;
	maxK: number;
	searchQuery: string;
	localDepth: number;
	/** 시맨틱 엣지 위에 위키링크 연결 여부(실선/점선) 오버레이 표시 */
	showWikilinkOverlay: boolean;
	/** 시맨틱 유사도 미만이라도 표시 노드 간 존재하는 순수 위키링크 엣지 표시 */
	showPureWikilinks: boolean;
	highlightedPaths: Set<string>;
	focusedPath: string | null;
	isCalculating: boolean;
	errorMessage: string | null;
}

export const graphState = writable<GraphViewState>({
	mode: 'local',
	minSimilarity: 0.60,
	hasUserAdjustedSimilarity: false,
	maxK: 5,
	searchQuery: '',
	localDepth: 2,
	showWikilinkOverlay: true,
	showPureWikilinks: false,
	highlightedPaths: new Set(),
	focusedPath: null,
	isCalculating: false,
	errorMessage: null,
});

export function updateGraphState(partial: Partial<GraphViewState>) {
	graphState.update(s => ({ ...s, ...partial }));
}
