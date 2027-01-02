/** View 활성화/비활성화 공통 유틸리티 */

import { Workspace, type WorkspaceLeaf } from 'obsidian';

interface WorkspaceRootFallback {
	rootSplit?: unknown;
	getMostRecentLeaf?: (root?: unknown) => WorkspaceLeaf | null;
	iterateRootLeaves?: (cb: (leaf: WorkspaceLeaf) => void) => void;
	setActiveLeaf?: (leaf: WorkspaceLeaf, params?: { focus?: boolean }) => void;
	createLeafInParent?: (parent: unknown, index: number) => WorkspaceLeaf | null;
}

/** 메인 워크스페이스에 새 탭 leaf를 안전하게 확보합니다 (탭 그룹 부재 시 rootSplit 직접 복구). */
function acquireMainTabLeaf(workspace: Workspace): WorkspaceLeaf | null {
	const ws = workspace as unknown as WorkspaceRootFallback;

	if (ws.rootSplit) {
		let existingRootLeaf: WorkspaceLeaf | null = ws.getMostRecentLeaf?.(ws.rootSplit) ?? null;
		if (!existingRootLeaf && typeof ws.iterateRootLeaves === 'function') {
			ws.iterateRootLeaves((l) => {
				if (!existingRootLeaf) existingRootLeaf = l;
			});
		}

		if (existingRootLeaf) {
			try {
				ws.setActiveLeaf?.(existingRootLeaf, { focus: true });
				const tabLeaf = workspace.getLeaf('tab');
				if (tabLeaf) return tabLeaf;
			} catch {
				// rootSplit 활성 포커스 후에도 탭 생성 실패 시 아래 createLeafInParent로 복구
			}
		}

		// getLeaf(false)는 접힌 사이드바 leaf를 반환해 메인 뷰가 숨겨질 수 있으므로 rootSplit에 직접 생성을 우선한다
		if (typeof ws.createLeafInParent === 'function') {
			try {
				const created = ws.createLeafInParent(ws.rootSplit, 0);
				if (created) return created;
			} catch {
				// 비공개 API 예외 시 아래 공식 getLeaf 폴백으로 복구
			}
		}
	}

	try {
		const tabLeaf = workspace.getLeaf('tab');
		if (tabLeaf) return tabLeaf;
	} catch {
		// 모든 루트 탭이 닫혀 "No tab group found." 예외가 발생하는 경우 아래 폴백으로 복구
	}

	try {
		const fallbackLeaf = workspace.getLeaf(false);
		if (fallbackLeaf) return fallbackLeaf;
	} catch {
		// 폴백 조회도 실패하면 null 반환
	}

	return null;
}

/** 특정 View Type 패널을 오른쪽 사이드바에 열거나 포커스 */
export async function activateView(
	workspace: Workspace,
	viewType: string,
	reveal: boolean = true
): Promise<void> {
	const existing = workspace.getLeavesOfType(viewType);
	if (existing.length > 0) {
		if (reveal) await workspace.revealLeaf(existing[0]);
		return;
	}

	const leaf = workspace.getRightLeaf(false);
	if (!leaf) return;
	await leaf.setViewState({ type: viewType, active: reveal });
	if (reveal) await workspace.revealLeaf(leaf);
}

/** 특정 View Type 패널을 메인 워크스페이스(가운데 탭)에 열거나 포커스 */
export async function activateMainView(
	workspace: Workspace,
	viewType: string,
): Promise<void> {
	const existing = workspace.getLeavesOfType(viewType);
	if (existing.length > 0) {
		await workspace.revealLeaf(existing[0]);
		return;
	}

	const leaf = acquireMainTabLeaf(workspace);
	if (!leaf) return;
	await leaf.setViewState({ type: viewType, active: true });
	await workspace.revealLeaf(leaf);
}

/** 특정 View Type의 모든 패널을 닫음 */
export function closeView(workspace: Workspace, viewType: string): void {
	workspace
		.getLeavesOfType(viewType)
		.forEach(leaf => leaf.detach());
}