import { describe, it, expect, vi, afterEach } from 'vitest';
import { App, Platform, Workspace, WorkspaceLeaf, type TFile, type Vault } from 'obsidian';
import {
	BATCH_STUDIO_VIEW_TYPE,
	DAILY_HUB_VIEW_TYPE,
	DEEP_RESEARCH_VIEW_TYPE,
	GRAPH_VIEW_TYPE,
	SOURCE_CAPTURE_VIEW_TYPE,
	SPLIT_CHAT_VIEW_TYPE,
	VAULT_HEALTH_VIEW_TYPE,
} from '../constants/viewTypes';
import {
	PROTECTED_MAIN_VIEW_TYPES,
	extractMarkdownFileFromLeaf,
	openLinkTextSafely,
	openOrFocusMarkdownFile,
	resolveActiveMarkdownFile,
	resolveSafeLeafTarget,
	revealLeafOnMobile,
} from './workspaceNavUtils';

describe('workspaceNavUtils', () => {
	const origIsMobile = Platform.isMobile;

	afterEach(() => {
		(Platform as { isMobile: boolean }).isMobile = origIsMobile;
		vi.restoreAllMocks();
	});

	it('PROTECTED_MAIN_VIEW_TYPES에 SplitChat, Graph, BatchStudio, VaultHealth, SourceCapture, DeepResearch, DailyHub 뷰가 포함된다', () => {
		expect(PROTECTED_MAIN_VIEW_TYPES.has(SPLIT_CHAT_VIEW_TYPE)).toBe(true);
		expect(PROTECTED_MAIN_VIEW_TYPES.has(GRAPH_VIEW_TYPE)).toBe(true);
		expect(PROTECTED_MAIN_VIEW_TYPES.has(BATCH_STUDIO_VIEW_TYPE)).toBe(true);
		expect(PROTECTED_MAIN_VIEW_TYPES.has(VAULT_HEALTH_VIEW_TYPE)).toBe(true);
		expect(PROTECTED_MAIN_VIEW_TYPES.has(SOURCE_CAPTURE_VIEW_TYPE)).toBe(true);
		expect(PROTECTED_MAIN_VIEW_TYPES.has(DEEP_RESEARCH_VIEW_TYPE)).toBe(true);
		expect(PROTECTED_MAIN_VIEW_TYPES.has(DAILY_HUB_VIEW_TYPE)).toBe(true);
	});

	describe('resolveSafeLeafTarget', () => {
		it('요청된 타깃이 false가 아니면 그대로 반환한다', () => {
			const workspace = { activeLeaf: null } as unknown as Workspace;
			expect(resolveSafeLeafTarget(workspace, true)).toBe(true);
			expect(resolveSafeLeafTarget(workspace, 'split')).toBe('split');
			expect(resolveSafeLeafTarget(workspace, 'tab')).toBe('tab');
		});

		it('활성 리프가 일반 마크다운 뷰이면 false를 유지한다', () => {
			const workspace = {
				activeLeaf: { view: { getViewType: () => 'markdown' } },
				getMostRecentLeaf: vi.fn(() => ({ view: { getViewType: () => 'markdown' } })),
			} as unknown as Workspace;

			expect(resolveSafeLeafTarget(workspace, false)).toBe(false);
		});

		it.each([
			SPLIT_CHAT_VIEW_TYPE,
			GRAPH_VIEW_TYPE,
			BATCH_STUDIO_VIEW_TYPE,
			VAULT_HEALTH_VIEW_TYPE,
			SOURCE_CAPTURE_VIEW_TYPE,
			DEEP_RESEARCH_VIEW_TYPE,
			DAILY_HUB_VIEW_TYPE,
		])(
			'활성 리프가 보호된 커스텀 뷰(%s)이면 tab을 반환한다',
			(viewType) => {
				const workspace = {
					activeLeaf: { view: { getViewType: () => viewType } },
					getMostRecentLeaf: vi.fn(),
				} as unknown as Workspace;

				expect(resolveSafeLeafTarget(workspace, false)).toBe('tab');
			},
		);

		it('activeLeaf가 없어도 mostRecentLeaf가 보호된 뷰이면 tab을 반환한다', () => {
			const workspace = {
				activeLeaf: null,
				getMostRecentLeaf: vi.fn(() => ({ view: { getViewType: () => GRAPH_VIEW_TYPE } })),
			} as unknown as Workspace;

			expect(resolveSafeLeafTarget(workspace, false)).toBe('tab');
		});
	});

	describe('revealLeafOnMobile', () => {
		it('모바일 환경에서는 revealLeaf를 호출해 사이드바 드로어를 닫는다', async () => {
			(Platform as { isMobile: boolean }).isMobile = true;
			const revealLeaf = vi.fn().mockResolvedValue(undefined);
			const workspace = { revealLeaf } as unknown as Workspace;
			const leaf = {} as WorkspaceLeaf;

			await revealLeafOnMobile(workspace, leaf);

			expect(revealLeaf).toHaveBeenCalledWith(leaf);
		});

		it('데스크탑 환경에서는 revealLeaf를 호출하지 않는다', async () => {
			(Platform as { isMobile: boolean }).isMobile = false;
			const revealLeaf = vi.fn().mockResolvedValue(undefined);
			const workspace = { revealLeaf } as unknown as Workspace;
			const leaf = {} as WorkspaceLeaf;

			await revealLeafOnMobile(workspace, leaf);

			expect(revealLeaf).not.toHaveBeenCalled();
		});
	});

	describe('openLinkTextSafely', () => {
		it('보호된 뷰가 활성화되어 있으면 tab 타깃으로 openLinkText를 호출하고 모바일에서 revealLeaf를 실행한다', async () => {
			(Platform as { isMobile: boolean }).isMobile = true;
			const openedLeaf = { view: { getViewType: () => 'markdown' } } as unknown as WorkspaceLeaf;
			const protectedLeaf = { view: { getViewType: () => SPLIT_CHAT_VIEW_TYPE } } as unknown as WorkspaceLeaf;
			const revealLeaf = vi.fn().mockResolvedValue(undefined);
			const openLinkText = vi.fn(async () => {
				mockWorkspace.activeLeaf = openedLeaf;
			});
			const mockWorkspace = {
				activeLeaf: protectedLeaf,
				getMostRecentLeaf: vi.fn(() => protectedLeaf),
				openLinkText,
				revealLeaf,
			};
			const app = { workspace: mockWorkspace } as unknown as App;

			await openLinkTextSafely(app, 'TargetNote', 'SourceNote.md', false);

			expect(openLinkText).toHaveBeenCalledWith('TargetNote', 'SourceNote.md', 'tab');
			expect(revealLeaf).toHaveBeenCalledWith(openedLeaf);
		});
	});

	describe('extractMarkdownFileFromLeaf', () => {
		const mdFile = { path: 'Notes/a.md', extension: 'md' } as unknown as TFile;
		const pdfFile = { path: 'Docs/p.pdf', extension: 'pdf' } as unknown as TFile;

		it('일반 마크다운 리프에서 view.file을 반환한다', () => {
			const leaf = {
				view: { getViewType: () => 'markdown', file: mdFile },
			} as unknown as WorkspaceLeaf;

			expect(extractMarkdownFileFromLeaf(leaf)).toBe(mdFile);
		});

		it('지연 복원 탭(view.file 없음)에서 getViewState().state.file을 vault로 복원한다', () => {
			const leaf = {
				view: {},
				getViewState: () => ({ type: 'markdown', state: { file: 'Notes/a.md' } }),
			} as unknown as WorkspaceLeaf;
			const vault = {
				getAbstractFileByPath: vi.fn((p: string) => (p === 'Notes/a.md' ? mdFile : null)),
			} as unknown as Vault;

			expect(extractMarkdownFileFromLeaf(leaf, vault)).toBe(mdFile);
			expect(vault.getAbstractFileByPath).toHaveBeenCalledWith('Notes/a.md');
		});

		it.each(['localgraph', 'backlink', 'outline', 'pdf', 'canvas'])(
			'비마크다운 뷰(%s)에 .md 파일이 연결되어 있어도 null을 반환한다',
			(viewType) => {
				const leaf = {
					view: { getViewType: () => viewType, file: mdFile },
					getViewState: () => ({ type: viewType, state: { file: 'Notes/a.md' } }),
				} as unknown as WorkspaceLeaf;
				const vault = {
					getAbstractFileByPath: vi.fn(() => mdFile),
				} as unknown as Vault;

				expect(extractMarkdownFileFromLeaf(leaf, vault)).toBeNull();
			},
		);

		it('getViewType/getViewState가 생략된 단순 목업 리프라도 view.file이 마크다운이면 반환하고 비마크다운이면 null을 반환한다', () => {
			const mdLeaf = { view: { file: mdFile } } as unknown as WorkspaceLeaf;
			const pdfLeaf = { view: { file: pdfFile } } as unknown as WorkspaceLeaf;
			const folderLeaf = { view: { file: { path: 'Folder' } } } as unknown as WorkspaceLeaf;

			expect(extractMarkdownFileFromLeaf(mdLeaf)).toBe(mdFile);
			expect(extractMarkdownFileFromLeaf(pdfLeaf)).toBeNull();
			expect(extractMarkdownFileFromLeaf(folderLeaf)).toBeNull();
		});
	});

	describe('resolveActiveMarkdownFile', () => {
		const file1 = { path: 'Notes/1.md', extension: 'md' } as unknown as TFile;
		const file2 = { path: 'Notes/2.md', extension: 'md' } as unknown as TFile;
		const file3 = { path: 'Notes/3.md', extension: 'md' } as unknown as TFile;
		const file4 = { path: 'Notes/4.md', extension: 'md' } as unknown as TFile;
		const pdfFile = { path: 'Docs/paper.pdf', extension: 'pdf' } as unknown as TFile;

		it('getActiveFile → activeEditor → getMostRecentLeaf → getLeavesOfType("markdown") 우선순위를 따른다', () => {
			const fullWs = {
				getActiveFile: () => file1,
				activeEditor: { file: file2 },
				getMostRecentLeaf: () => ({ view: { getViewType: () => 'markdown', file: file3 } }),
				getLeavesOfType: () => [{ view: { getViewType: () => 'markdown', file: file4 } }],
			} as unknown as Workspace;
			expect(resolveActiveMarkdownFile(fullWs)).toBe(file1);

			const editorWs = {
				getActiveFile: () => null,
				activeEditor: { file: file2 },
				getMostRecentLeaf: () => ({ view: { getViewType: () => 'markdown', file: file3 } }),
				getLeavesOfType: () => [{ view: { getViewType: () => 'markdown', file: file4 } }],
			} as unknown as Workspace;
			expect(resolveActiveMarkdownFile(editorWs)).toBe(file2);

			const recentWs = {
				getActiveFile: () => null,
				activeEditor: null,
				getMostRecentLeaf: () => ({ view: { getViewType: () => 'markdown', file: file3 } }),
				getLeavesOfType: () => [{ view: { getViewType: () => 'markdown', file: file4 } }],
			} as unknown as Workspace;
			expect(resolveActiveMarkdownFile(recentWs)).toBe(file3);

			const leavesWs = {
				getActiveFile: () => null,
				activeEditor: null,
				getMostRecentLeaf: () => null,
				getLeavesOfType: () => [{ view: { getViewType: () => 'markdown', file: file4 } }],
			} as unknown as Workspace;
			expect(resolveActiveMarkdownFile(leavesWs)).toBe(file4);
		});

		it('getActiveFile()이 비마크다운(PDF 등)이면 백그라운드 .md 리프가 있어도 null을 반환한다', () => {
			const ws = {
				getActiveFile: () => pdfFile,
				activeEditor: { file: file2 },
				getMostRecentLeaf: () => ({ view: { getViewType: () => 'markdown', file: file3 } }),
				getLeavesOfType: () => [{ view: { getViewType: () => 'markdown', file: file4 } }],
			} as unknown as Workspace;

			expect(resolveActiveMarkdownFile(ws)).toBeNull();
		});

		it('getMostRecentLeaf()가 비마크다운 파일이면 백그라운드 .md 리프로 폴백하지 않고 null을 반환한다', () => {
			const ws = {
				getActiveFile: () => null,
				activeEditor: null,
				getMostRecentLeaf: () => ({ view: { getViewType: () => 'pdf', file: pdfFile } }),
				getLeavesOfType: () => [{ view: { getViewType: () => 'markdown', file: file4 } }],
			} as unknown as Workspace;

			expect(resolveActiveMarkdownFile(ws)).toBeNull();
		});

		it('getMostRecentLeaf()가 지연 복원 마크다운 탭이면 getLeavesOfType()[0] 대신 최근 탭의 노트를 반환한다', () => {
			const vault = {
				getAbstractFileByPath: vi.fn((p: string) => {
					if (p === 'Notes/3.md') return file3;
					if (p === 'Notes/1.md') return file1;
					return null;
				}),
			} as unknown as Vault;
			const ws = {
				getActiveFile: () => null,
				activeEditor: null,
				getMostRecentLeaf: () => ({
					view: {},
					getViewState: () => ({ type: 'markdown', state: { file: 'Notes/3.md' } }),
				}),
				getLeavesOfType: () => [
					{ view: { getViewType: () => 'markdown', file: file1 } },
					{ view: {}, getViewState: () => ({ type: 'markdown', state: { file: 'Notes/3.md' } }) },
				],
			} as unknown as Workspace;

			expect(resolveActiveMarkdownFile(ws, vault)).toBe(file3);
		});

		it('빈/부분 목업 workspace 및 vault 누락 시 예외 없이 null을 반환한다', () => {
			expect(resolveActiveMarkdownFile(null)).toBeNull();
			expect(resolveActiveMarkdownFile(undefined)).toBeNull();
			expect(resolveActiveMarkdownFile({} as Workspace)).toBeNull();
			expect(
				resolveActiveMarkdownFile(
					{
						getLeavesOfType: () => [
							{ view: {}, getViewState: () => ({ type: 'markdown', state: { file: 'Notes/1.md' } }) },
						],
					} as unknown as Workspace,
					null,
				),
			).toBeNull();
		});
		it('openOrFocusMarkdownFile은 모바일에서 openInNewTab: false로 새 파일을 열 때도 revealLeaf를 호출한다', async () => {
			(Platform as { isMobile: boolean }).isMobile = true;
			const targetFile = { path: 'Notes/New.md', extension: 'md' } as unknown as TFile;
			const openedLeaf = {
				openFile: vi.fn().mockResolvedValue(undefined),
			} as unknown as WorkspaceLeaf;
			const revealLeaf = vi.fn().mockResolvedValue(undefined);
			const mockWorkspace = {
				getLeavesOfType: vi.fn().mockReturnValue([]),
				getLeaf: vi.fn().mockReturnValue(openedLeaf),
				revealLeaf,
			};
			const app = { workspace: mockWorkspace } as unknown as App;

			await openOrFocusMarkdownFile(app, targetFile, { openInNewTab: false });

			expect(mockWorkspace.getLeaf).toHaveBeenCalledWith(false);
			expect(openedLeaf.openFile).toHaveBeenCalledWith(targetFile);
			expect(revealLeaf).toHaveBeenCalledWith(openedLeaf);
		});
	});
});
