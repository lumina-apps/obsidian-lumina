import { writable } from 'svelte/store';

export interface GraphViewState {
	mode: 'local' | 'global';
	minSimilarity: number;
	/** 사용자가 그래프 유사도 슬라이더를 수동 조정했는지 여부 */
	hasUserAdjustedSimilarity: boolean;
	maxK: number;
	searchQuery: string;
	localDepth: number;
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
	highlightedPaths: new Set(),
	focusedPath: null,
	isCalculating: false,
	errorMessage: null,
});

export function updateGraphState(partial: Partial<GraphViewState>) {
	graphState.update(s => ({ ...s, ...partial }));
}
