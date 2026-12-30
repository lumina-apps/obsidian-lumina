/**
 * canvasGenerator.ts
 *
 * Canvas 파일 저장 및 Obsidian에서 자동으로 열기를 담당하는 오케스트레이터.
 */

import type { App } from 'obsidian';
import { Notice, Platform, TFile, TFolder, normalizePath } from 'obsidian';
import { collectGraph, buildCanvasData, addFolderGroups } from './canvasBuilder';
import type { CanvasBuildOptions } from './canvasTypes';
import { buildRagGraphCanvasData } from './ragGraphCanvasExporter';
import type { RagGraphCanvasOptions } from './ragGraphCanvasExporter';
import type { GraphData } from '../../shared/types/graph.types';
import { t } from '../../shared/locales/helpers';
import { debugLogger } from '../../shared/debugLogger';
import {
	ensureFolderExists,
	formatFilenameTimestamp,
	hasVaultPathCollision,
	sanitizeFilename,
	sanitizeGeneratedFilename,
} from '../../shared/utils/fileUtils';
import { resolveSafeLeafTarget, revealLeafOnMobile } from '../../shared/utils/workspaceNavUtils';

// ─── 파일명 생성 ──────────────────────────────────────────────────────────────

function getTimestamp(): string {
	return formatFilenameTimestamp(new Date(), 'compact-yymmdd');
}

async function resolveOutputPath(app: App, baseName: string, outputFolder: string): Promise<string> {
	const sanitizedBase = sanitizeGeneratedFilename(baseName, {
		fallback: 'canvas',
	});
	const trimmedFolder = outputFolder.trim();
	const cleanFolder = trimmedFolder === '/' || trimmedFolder === ''
		? ''
		: normalizePath(trimmedFolder)
			.split('/')
			.map(seg => sanitizeFilename(seg))
			.filter(seg => seg && seg !== '.' && seg !== '..')
			.join('/');

	const candidateBase = cleanFolder ? `${cleanFolder}/${sanitizedBase}` : sanitizedBase;
	const candidate = normalizePath(`${candidateBase}.canvas`);

	// 필요한 부모 폴더가 존재하지 않으면 재귀적으로 생성
	await ensureFolderExists(app, candidate);

	const exists = async (targetPath: string): Promise<boolean> => {
		if (hasVaultPathCollision(app, targetPath)) return true;
		return typeof app.vault.adapter?.exists === 'function'
			? await app.vault.adapter.exists(targetPath)
			: false;
	};

	if (!(await exists(candidate))) {
		return candidate;
	}

	// 중복 시 _2, _3 ... 접미사 추가 (상한 999 초과 시 타임스탬프+난수 폴백)
	for (let i = 2; i <= 999; i++) {
		const nextCandidate = normalizePath(`${candidateBase}_${i}.canvas`);
		if (!(await exists(nextCandidate))) {
			return nextCandidate;
		}
	}

	const stamp = formatFilenameTimestamp(new Date(), 'compact-sec');
	const rand = Math.floor(Math.random() * 1000).toString().padStart(3, '0');
	return normalizePath(`${candidateBase}_${stamp}_${rand}.canvas`);
}

async function openCanvasFile(app: App, canvasFile: TFile): Promise<void> {
	const leaf = Platform.isMobile
		? app.workspace.getLeaf('tab')
		: app.workspace.getLeaf(resolveSafeLeafTarget(app.workspace, false));
	await leaf.openFile(canvasFile);
	await revealLeafOnMobile(app.workspace, leaf);
}

// ─── 단일 노트 기준 Canvas 생성 ──────────────────────────────────────────────

/**
 * 단일 노트를 루트로 Canvas 파일을 생성하고 Obsidian에서 엽니다.
 */
export async function generateCanvasForFile(
	app: App,
	file: TFile,
	opts: CanvasBuildOptions,
	outputFolder: string,
	showGroups: boolean = false,
): Promise<void> {
	debugLogger.logSystem(
		'canvas',
		`generateCanvasForFile started (file=${file.path}, outputFolder=${outputFolder}, depth=${opts.depth}, maxNodes=${opts.maxNodes}, bidirectional=${opts.bidirectional})`,
	);
	try {
		const roots = [file];
		const collected = collectGraph(app, roots, opts);
		const nodeCount = collected.nodeMap.size;
		const truncated = Boolean(collected.truncated);

		let canvasData = buildCanvasData(collected, roots, opts);

		if (showGroups) {
			canvasData = addFolderGroups(canvasData, collected.nodeMap);
		}

		const json = JSON.stringify(canvasData, null, 2);
		const safeLabel = sanitizeGeneratedFilename(file.basename, { fallback: 'canvas', maxBytes: 140 });
		const baseName = `${safeLabel}_${getTimestamp()}`;
		const outputPath = await resolveOutputPath(app, baseName, outputFolder);

		const canvasFile = await app.vault.create(outputPath, json);

		debugLogger.logSystem(
			'canvas',
			`generateCanvasForFile completed (file=${file.path}, output=${outputPath}, nodes=${nodeCount}, truncated=${truncated})`,
		);

		if (truncated) {
			new Notice(t('canvas.noticeTruncated', { max: opts.maxNodes }), 5000);
		}

		// 생성된 캔버스 파일 열기
		await openCanvasFile(app, canvasFile);

		new Notice(t('canvas.noticeCreated', { name: file.basename }), 3000);
	} catch (e) {
		debugLogger.logError('canvas', new Error(`Failed to generate canvas for file ${file.path}: ${e instanceof Error ? e.message : String(e)}`));
		new Notice(t('canvas.noticeError'), 5000);
	}
}

// ─── 폴더 기준 Canvas 생성 ───────────────────────────────────────────────────

/**
 * 폴더 내 파일들을 루트로 Canvas 파일을 생성합니다.
 * folderDepth에 따라 하위 폴더의 마크다운 파일까지 재귀적으로 수집하여 단일 캔버스로 생성합니다.
 */
function getFilesRecursively(folder: TFolder, maxDepth: number, currentDepth: number = 0): TFile[] {
	let files: TFile[] = [];
	for (const child of folder.children) {
		if (child instanceof TFile && child.extension === 'md') {
			files.push(child);
		} else if (child instanceof TFolder && currentDepth < maxDepth) {
			files = files.concat(getFilesRecursively(child, maxDepth, currentDepth + 1));
		}
	}
	return files;
}

export async function generateCanvasForFolder(
	app: App,
	folder: TFolder,
	opts: CanvasBuildOptions,
	outputFolder: string,
	showGroups: boolean = false,
): Promise<void> {
	debugLogger.logSystem(
		'canvas',
		`generateCanvasForFolder started (folder=${folder.path}, outputFolder=${outputFolder}, folderDepth=${opts.folderDepth}, maxNodes=${opts.maxNodes})`,
	);
	try {
		const allFiles = getFilesRecursively(folder, opts.folderDepth);

		if (allFiles.length === 0) {
			debugLogger.logSystem('canvas', `generateCanvasForFolder: no files found in ${folder.path}`);
			new Notice(t('canvas.noticeNoFiles'), 3000);
			return;
		}

		const collected = collectGraph(app, allFiles, opts);
		const nodeCount = collected.nodeMap.size;
		const truncated = Boolean(collected.truncated);

		let canvasData = buildCanvasData(collected, allFiles, opts);
		if (showGroups) {
			canvasData = addFolderGroups(canvasData, collected.nodeMap);
		}

		const json = JSON.stringify(canvasData, null, 2);
		const folderLabel = folder.name || 'vault';
		const safeFolderLabel = sanitizeGeneratedFilename(folderLabel, { fallback: 'vault', maxBytes: 140 });
		const baseName = `${safeFolderLabel}_${getTimestamp()}`;
		const outputPath = await resolveOutputPath(app, baseName, outputFolder);
		const canvasFile = await app.vault.create(outputPath, json);

		debugLogger.logSystem(
			'canvas',
			`generateCanvasForFolder completed (folder=${folder.path}, files=${allFiles.length}, nodes=${nodeCount}, output=${outputPath}, truncated=${truncated})`,
		);

		if (truncated) {
			new Notice(t('canvas.noticeTruncated', { max: opts.maxNodes }), 5000);
		}

		await openCanvasFile(app, canvasFile);

		new Notice(t('canvas.noticeFolderCreated', { name: folderLabel, count: 1 }), 3000);
	} catch (e) {
		debugLogger.logError('canvas', new Error(`Failed to generate canvas for folder ${folder.path}: ${e instanceof Error ? e.message : String(e)}`));
		new Notice(t('canvas.noticeError'), 5000);
	}
}

// ─── RAG 그래프 기반 Canvas 생성 ─────────────────────────────────────────────

/**
 * RAG 시맨틱 그래프(GraphData)를 Canvas 파일로 저장하고 Obsidian에서 엽니다.
 */
export async function generateCanvasForRagGraph(
	app: App,
	graphData: GraphData,
	opts: RagGraphCanvasOptions,
	outputFolder: string,
): Promise<void> {
	debugLogger.logSystem(
		'canvas',
		`generateCanvasForRagGraph started (nodes=${graphData.nodes.length}, links=${graphData.links.length}, outputFolder=${outputFolder})`,
	);
	try {
		const canvasData = buildRagGraphCanvasData(graphData, opts);

		const json = JSON.stringify(canvasData, null, 2);
		const baseName = `rag-graph_${getTimestamp()}`;
		const outputPath = await resolveOutputPath(app, baseName, outputFolder);

		const canvasFile = await app.vault.create(outputPath, json);

		debugLogger.logSystem('canvas', `generateCanvasForRagGraph completed (output=${outputPath}, nodes=${graphData.nodes.length}, links=${graphData.links.length})`);

		await openCanvasFile(app, canvasFile);

		new Notice(t('graph.exportSuccess'), 3000);
	} catch (e) {
		debugLogger.logError('canvas', new Error(`Failed to generate RAG graph canvas: ${e instanceof Error ? e.message : String(e)}`));
		new Notice(t('graph.exportError'), 5000);
	}
}
