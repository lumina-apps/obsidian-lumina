import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { Platform, TFile, TFolder, type App } from 'obsidian';
import {
	generateCanvasForFile,
	generateCanvasForFolder,
	generateCanvasForRagGraph,
} from './canvasGenerator';
import { collectGraph, buildCanvasData, addFolderGroups } from './canvasBuilder';
import { buildRagGraphCanvasData } from './ragGraphCanvasExporter';
import { ensureFolderExists } from '../../shared/utils/fileUtils';
import { revealLeafOnMobile } from '../../shared/utils/workspaceNavUtils';
import { debugLogger } from '../../shared/debugLogger';
import type { CanvasBuildOptions } from './canvasTypes';
import type { GraphData } from '../../shared/types/graph.types';

vi.mock('./canvasBuilder', () => ({
	collectGraph: vi.fn(),
	buildCanvasData: vi.fn(),
	addFolderGroups: vi.fn(),
}));

vi.mock('./ragGraphCanvasExporter', () => ({
	buildRagGraphCanvasData: vi.fn(),
}));

vi.mock('../../shared/utils/fileUtils', async () => {
	const actual = await vi.importActual<typeof import('../../shared/utils/fileUtils')>('../../shared/utils/fileUtils');
	return {
		...actual,
		ensureFolderExists: vi.fn().mockResolvedValue(undefined),
	};
});

vi.mock('../../shared/utils/workspaceNavUtils', () => ({
	resolveSafeLeafTarget: vi.fn(() => 'tab'),
	revealLeafOnMobile: vi.fn().mockResolvedValue(undefined),
}));

const DEFAULT_OPTS: CanvasBuildOptions = {
	depth: 2,
	layout: 'radial',
	bidirectional: true,
	includeAttachments: false,
	maxNodes: 20,
	folderDepth: 1,
};

/** 테스트용 모의 App 및 Vault/Workspace 헬퍼 생성 */
function createMockApp(existingPaths: Set<string> = new Set()): {
	app: App;
	createSpy: ReturnType<typeof vi.fn>;
	openFileSpy: ReturnType<typeof vi.fn>;
	getLeafSpy: ReturnType<typeof vi.fn>;
} {
	const openFileSpy = vi.fn().mockResolvedValue(undefined);
	const leaf = { openFile: openFileSpy };
	const getLeafSpy = vi.fn(() => leaf);
	const createdFile = Object.assign(new TFile(), { path: 'out.canvas', extension: 'canvas' });
	const createSpy = vi.fn().mockResolvedValue(createdFile);

	const app = {
		vault: {
			create: createSpy,
			adapter: {
				exists: vi.fn(async (p: string) => existingPaths.has(p)),
			},
		},
		workspace: {
			getLeaf: getLeafSpy,
		},
	} as unknown as App;

	return { app, createSpy, openFileSpy, getLeafSpy };
}

describe('canvasGenerator', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		vi.useFakeTimers();
		vi.setSystemTime(new Date('2026-12-15T10:30:00Z'));
		Platform.isMobile = false;

		vi.mocked(collectGraph).mockReturnValue({
			nodeMap: new Map(),
			edges: [],
			truncated: false,
		});
		vi.mocked(buildCanvasData).mockReturnValue({ nodes: [], edges: [] });
		vi.mocked(addFolderGroups).mockImplementation((data) => ({ ...data, nodes: [...data.nodes] }));
		vi.mocked(buildRagGraphCanvasData).mockReturnValue({ nodes: [], edges: [] });
	});

	afterEach(() => {
		vi.useRealTimers();
		Platform.isMobile = false;
	});

	it('generateCanvasForFile은 출력 폴더와 파일명을 정규화하고 생성 후 캔버스 파일을 연다', async () => {
		const { app, createSpy, openFileSpy } = createMockApp();
		const note = Object.assign(new TFile(), { path: 'Notes/Test.md', basename: 'Test:Note', extension: 'md' });

		await generateCanvasForFile(app, note, DEFAULT_OPTS, 'Canvases/..//Sub', true);

		expect(collectGraph).toHaveBeenCalledWith(app, [note], DEFAULT_OPTS);
		expect(addFolderGroups).toHaveBeenCalledTimes(1);
		expect(ensureFolderExists).toHaveBeenCalledTimes(1);
		expect(createSpy).toHaveBeenCalledWith(
			expect.stringMatching(/^Canvases\/Sub\/Test_Note-canvas-\d{8}-\d{4}\.canvas$/),
			expect.any(String),
		);
		expect(openFileSpy).toHaveBeenCalledTimes(1);
		expect(revealLeafOnMobile).toHaveBeenCalledTimes(1);
	});

	it('동일 경로 파일이 이미 존재하면 숫자 접미사(-1, -2)를 붙여 충돌을 회피한다', async () => {
		const note = Object.assign(new TFile(), { path: 'A.md', basename: 'Alpha', extension: 'md' });
		const { app: probeApp, createSpy: probeCreate } = createMockApp();
		await generateCanvasForFile(probeApp, note, DEFAULT_OPTS, '/');
		const firstPath = probeCreate.mock.calls[0][0] as string;
		const suffixed1 = firstPath.replace(/\.canvas$/, '-1.canvas');

		const { app, createSpy } = createMockApp(new Set([firstPath, suffixed1]));
		await generateCanvasForFile(app, note, DEFAULT_OPTS, '/');

		expect(createSpy).toHaveBeenCalledWith(firstPath.replace(/\.canvas$/, '-2.canvas'), expect.any(String));
	});

	it('generateCanvasForFile은 truncated 시에도 오류 없이 완료되며 모바일에서는 tab 리프로 연다', async () => {
		Platform.isMobile = true;
		vi.mocked(collectGraph).mockReturnValue({
			nodeMap: new Map(),
			edges: [],
			truncated: true,
		});
		const { app, getLeafSpy } = createMockApp();
		const note = Object.assign(new TFile(), { path: 'A.md', basename: 'Alpha', extension: 'md' });

		await generateCanvasForFile(app, note, DEFAULT_OPTS, 'Out');

		expect(getLeafSpy).toHaveBeenCalledWith('tab');
	});

	it('generateCanvasForFile에서 예외가 발생하면 debugLogger에 기록하고 예외를 전파하지 않는다', async () => {
		const logErrorSpy = vi.spyOn(debugLogger, 'logError').mockImplementation(() => {});
		vi.mocked(collectGraph).mockImplementationOnce(() => {
			throw new Error('graph failure');
		});
		const { app } = createMockApp();
		const note = Object.assign(new TFile(), { path: 'A.md', basename: 'Alpha', extension: 'md' });

		try {
			await expect(generateCanvasForFile(app, note, DEFAULT_OPTS, 'Out')).resolves.toBeUndefined();
			expect(logErrorSpy).toHaveBeenCalledWith('canvas', expect.any(Error));
		} finally {
			logErrorSpy.mockRestore();
		}
	});

	it('generateCanvasForFolder는 빈 폴더인 경우 파일을 생성하지 않고 조기 반환한다', async () => {
		const { app, createSpy } = createMockApp();
		const emptyFolder = Object.assign(new TFolder(), { path: 'Empty', name: 'Empty', children: [] });

		await generateCanvasForFolder(app, emptyFolder, DEFAULT_OPTS, 'Out');

		expect(collectGraph).not.toHaveBeenCalled();
		expect(createSpy).not.toHaveBeenCalled();
	});

	it('generateCanvasForFolder는 folderDepth 범위 내 마크다운 파일만 재귀 수집해 Canvas를 생성한다', async () => {
		const { app, createSpy } = createMockApp();
		const rootMd = Object.assign(new TFile(), { path: 'F/root.md', basename: 'root', extension: 'md' });
		const ignoredPng = Object.assign(new TFile(), { path: 'F/img.png', basename: 'img', extension: 'png' });
		const childMd = Object.assign(new TFile(), { path: 'F/Sub/c.md', basename: 'c', extension: 'md' });
		const deepMd = Object.assign(new TFile(), { path: 'F/Sub/Deep/d.md', basename: 'd', extension: 'md' });

		const deepFolder = Object.assign(new TFolder(), { path: 'F/Sub/Deep', name: 'Deep', children: [deepMd] });
		const subFolder = Object.assign(new TFolder(), { path: 'F/Sub', name: 'Sub', children: [childMd, deepFolder] });
		const rootFolder = Object.assign(new TFolder(), {
			path: 'F',
			name: 'F',
			children: [rootMd, ignoredPng, subFolder],
		});

		await generateCanvasForFolder(app, rootFolder, { ...DEFAULT_OPTS, folderDepth: 1 }, 'Out', true);

		expect(collectGraph).toHaveBeenCalledWith(app, [rootMd, childMd], expect.objectContaining({ folderDepth: 1 }));
		expect(addFolderGroups).toHaveBeenCalledTimes(1);
		expect(createSpy).toHaveBeenCalledTimes(1);
	});

	it('generateCanvasForRagGraph는 RAG 그래프 데이터를 Canvas JSON으로 저장하고 연다', async () => {
		const { app, createSpy, openFileSpy } = createMockApp();
		const graphData: GraphData = {
			nodes: [{ id: 'a.md', name: 'A', group: 'root', degree: 1 }],
			links: [],
		};

		await generateCanvasForRagGraph(app, graphData, { showSimilarityLabel: true, showGroups: false }, 'Graphs');

		expect(buildRagGraphCanvasData).toHaveBeenCalledWith(graphData, { showSimilarityLabel: true, showGroups: false });
		expect(createSpy).toHaveBeenCalledWith(
			expect.stringMatching(/^Graphs\/rag-graph-canvas-\d{8}-\d{4}\.canvas$/),
			expect.any(String),
		);
		expect(openFileSpy).toHaveBeenCalledTimes(1);
	});

	it('generateCanvasForRagGraph에서 생성 실패 시 오류 로그를 남기고 종료한다', async () => {
		const logErrorSpy = vi.spyOn(debugLogger, 'logError').mockImplementation(() => {});
		vi.mocked(buildRagGraphCanvasData).mockImplementationOnce(() => {
			throw new Error('export boom');
		});
		const { app } = createMockApp();
		const graphData: GraphData = { nodes: [], links: [] };

		try {
			await expect(
				generateCanvasForRagGraph(app, graphData, { showSimilarityLabel: false, showGroups: false }, 'Graphs'),
			).resolves.toBeUndefined();
			expect(logErrorSpy).toHaveBeenCalledWith('canvas', expect.any(Error));
		} finally {
			logErrorSpy.mockRestore();
		}
	});
});
