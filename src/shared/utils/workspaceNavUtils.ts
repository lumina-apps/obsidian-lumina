import { Platform, type App, type PaneType, type TFile, type Vault, type Workspace, type WorkspaceLeaf } from 'obsidian';
import {
	BATCH_STUDIO_VIEW_TYPE,
	DAILY_HUB_VIEW_TYPE,
	DEEP_RESEARCH_VIEW_TYPE,
	GRAPH_VIEW_TYPE,
	SOURCE_CAPTURE_VIEW_TYPE,
	SPLIT_CHAT_VIEW_TYPE,
	VAULT_HEALTH_VIEW_TYPE,
	VOICE_STUDIO_VIEW_TYPE,
} from '../constants/viewTypes';

/** 현재 화면이 노트로 덮어써지면 안 되는 Lumina 메인 워크스페이스 커스텀 뷰 타입 */
export const PROTECTED_MAIN_VIEW_TYPES = new Set<string>([
	SPLIT_CHAT_VIEW_TYPE,
	GRAPH_VIEW_TYPE,
	BATCH_STUDIO_VIEW_TYPE,
	VAULT_HEALTH_VIEW_TYPE,
	SOURCE_CAPTURE_VIEW_TYPE,
	DEEP_RESEARCH_VIEW_TYPE,
	DAILY_HUB_VIEW_TYPE,
	VOICE_STUDIO_VIEW_TYPE,
]);

/**
 * 현재 활성 리프가 SplitChat·Graph·BatchStudio 같은 Lumina 커스텀 뷰인 경우
 * 일반 클릭(requestedNewLeaf === false) 시 현재 뷰가 노트로 덮어써지지 않도록 'tab'을 반환합니다.
 */
export function resolveSafeLeafTarget(
	workspace: Workspace,
	requestedNewLeaf: PaneType | boolean,
): PaneType | boolean {
	if (requestedNewLeaf !== false) {
		return requestedNewLeaf;
	}

	const activeLeaf = (workspace as unknown as { activeLeaf?: WorkspaceLeaf | null }).activeLeaf;
	const activeViewType = activeLeaf?.view?.getViewType?.();
	if (activeViewType && PROTECTED_MAIN_VIEW_TYPES.has(activeViewType)) {
		return 'tab';
	}

	const recentLeaf = typeof workspace.getMostRecentLeaf === 'function'
		? workspace.getMostRecentLeaf()
		: null;
	const recentViewType = recentLeaf?.view?.getViewType?.();
	if (recentViewType && PROTECTED_MAIN_VIEW_TYPES.has(recentViewType)) {
		return 'tab';
	}

	return requestedNewLeaf;
}

/**
 * 모바일(스마트폰·태블릿) 환경에서 사이드바 오버레이 드로어를 닫고 대상 리프를 화면 전면에 표시합니다.
 */
export async function revealLeafOnMobile(
	workspace: Workspace,
	leaf: WorkspaceLeaf | null | undefined,
): Promise<void> {
	if (
		typeof Platform !== 'undefined' &&
		Platform?.isMobile &&
		leaf &&
		typeof workspace.revealLeaf === 'function'
	) {
		await workspace.revealLeaf(leaf);
	}
}

/**
 * 커스텀 메인 뷰 덮어쓰기 방지 및 모바일 드로어 숨김(revealLeaf) 처리를 포함해 링크를 안전하게 엽니다.
 */
export async function openLinkTextSafely(
	app: App,
	linktext: string,
	sourcePath: string,
	requestedNewLeaf: PaneType | boolean,
): Promise<void> {
	const target = resolveSafeLeafTarget(app.workspace, requestedNewLeaf);
	await app.workspace.openLinkText(linktext, sourcePath, target);
	if (typeof Platform !== 'undefined' && Platform?.isMobile) {
		const activeLeaf = (app.workspace as unknown as { activeLeaf?: WorkspaceLeaf | null }).activeLeaf;
		await revealLeafOnMobile(app.workspace, activeLeaf);
	}
}

/** 구조적으로 마크다운 파일(TFile 호환)인지 판별합니다. (테스트 목업 호환 및 TFolder 배제) */
function isMarkdownFile(file: unknown): file is TFile {
	if (typeof file !== 'object' || file === null) {
		return false;
	}
	const candidate = file as { path?: unknown; extension?: unknown };
	return typeof candidate.path === 'string' && candidate.extension === 'md';
}

/** 구조적으로 비마크다운 파일(PDF·Canvas 등)인지 판별합니다. */
function isNonMarkdownFile(file: unknown): boolean {
	if (typeof file !== 'object' || file === null) {
		return false;
	}
	const candidate = file as { path?: unknown; extension?: unknown };
	return (
		typeof candidate.path === 'string' &&
		typeof candidate.extension === 'string' &&
		candidate.extension !== 'md'
	);
}

/**
 * 워크스페이스 리프에서 마크다운 파일을 안전하게 추출합니다.
 * Obsidian 1.7+ 지연 복원 탭(DeferredView)과 비마크다운 보조 뷰(localgraph·backlink 등)를 구분합니다.
 */
export function extractMarkdownFileFromLeaf(
	leaf: WorkspaceLeaf | null | undefined,
	vault?: Vault | null,
): TFile | null {
	if (!leaf) {
		return null;
	}

	const view = leaf.view as { file?: unknown; getViewType?: () => string } | null | undefined;
	const viewState = typeof leaf.getViewState === 'function' ? leaf.getViewState() : undefined;
	const viewType = view?.getViewType?.() ?? (typeof viewState?.type === 'string' ? viewState.type : undefined);

	// 뷰 타입이 명시되어 있는데 markdown이 아니면(localgraph, backlink, pdf, 사이드바 등) 오탐 방지
	if (viewType && viewType !== 'markdown') {
		return null;
	}

	if (isMarkdownFile(view?.file)) {
		return view.file;
	}

	// 지연 복원 탭(DeferredView)은 view.file이 비어 있을 수 있으므로 viewState.state.file 경로로 보조 조회
	const stateFile = (viewState?.state as { file?: unknown } | undefined)?.file;
	if (typeof stateFile === 'string' && stateFile.length > 0) {
		const abstractFile = vault?.getAbstractFileByPath?.(stateFile);
		if (isMarkdownFile(abstractFile)) {
			return abstractFile;
		}
	}

	return null;
}

/**
 * 부팅 직후·지연 복원·부분 모킹 환경에서도 활성 마크다운 노트를 안전하게 폴백 조회합니다.
 * 비마크다운 파일(PDF·Canvas 등)이 활성 상태인 경우에는 백그라운드 마크다운으로 폴백하지 않고 null을 반환합니다.
 */
export function resolveActiveMarkdownFile(
	workspace: Workspace | null | undefined,
	vault?: Vault | null,
): TFile | null {
	if (!workspace) {
		return null;
	}

	const activeFile = workspace.getActiveFile?.();
	if (isMarkdownFile(activeFile)) {
		return activeFile;
	}
	if (isNonMarkdownFile(activeFile)) {
		return null;
	}

	const editorFile = workspace.activeEditor?.file;
	if (isMarkdownFile(editorFile)) {
		return editorFile;
	}

	const recentLeaf = workspace.getMostRecentLeaf?.();
	if (recentLeaf) {
		const recentViewFile = (recentLeaf.view as { file?: unknown } | null | undefined)?.file;
		if (isNonMarkdownFile(recentViewFile)) {
			return null;
		}
		const recentMd = extractMarkdownFileFromLeaf(recentLeaf, vault);
		if (recentMd) {
			return recentMd;
		}
	}

	const mdLeaves = workspace.getLeavesOfType?.('markdown') ?? [];
	for (const leaf of mdLeaves) {
		const mdFile = extractMarkdownFileFromLeaf(leaf, vault);
		if (mdFile) {
			return mdFile;
		}
	}

	return null;
}

/**
 * 이미 열려 있는 마크다운 탭이 대상 파일과 일치하면 해당 탭을 재사용해 활성화하고,
 * 열려 있지 않으면 새 탭(또는 현재 탭)에서 파일을 엽니다.
 */
export async function openOrFocusMarkdownFile(
	app: App,
	file: TFile,
	options?: { openInNewTab?: boolean; skipMobileReveal?: boolean },
): Promise<WorkspaceLeaf | null> {
	const workspace = app.workspace;
	const mdLeaves = workspace.getLeavesOfType?.('markdown') ?? [];
	for (const leaf of mdLeaves) {
		const existing = extractMarkdownFileFromLeaf(leaf, app.vault);
		if (existing?.path === file.path) {
			workspace.setActiveLeaf?.(leaf, { focus: true });
			if (!options?.skipMobileReveal) {
				await revealLeafOnMobile(workspace, leaf);
			}
			return leaf;
		}
	}

	const leaf = options?.openInNewTab ? workspace.getLeaf('tab') : workspace.getLeaf(false);
	await leaf?.openFile?.(file);
	if (options?.openInNewTab && !options?.skipMobileReveal) {
		await revealLeafOnMobile(workspace, leaf);
	}
	return leaf ?? null;
}
