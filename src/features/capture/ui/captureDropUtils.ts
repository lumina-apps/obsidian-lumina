/**
 * captureDropUtils.ts
 *
 * Source-to-Note 대기열 드롭존에서 OS 파일, Obsidian 내부 드래그 파일(`dragManager`),
 * `obsidian://` 링크, `[[위키링크]]`, 볼트 경로 및 웹 URL을 해석하는 순수 유틸리티.
 */

import { TFile, normalizePath, type App } from 'obsidian';

/** 드롭 이벤트에서 파싱된 소스 페이로드 */
export interface ParsedCaptureDropPayload {
	externalFiles: File[];
	vaultFiles: TFile[];
	urlLines: string[];
}

/**
 * Obsidian 내부 파일 탐색기 드래그 상태(`app.dragManager.draggable`)에서 단일/다중 `TFile`을 추출합니다.
 */
export function extractDraggedVaultFiles(app: App): TFile[] {
	const appWithDrag = app as unknown as {
		dragManager?: { draggable?: unknown };
	};
	const draggable = appWithDrag?.dragManager?.draggable;
	if (!draggable || typeof draggable !== 'object') return [];
	const record = draggable as { type?: unknown; file?: unknown; files?: unknown };
	if (record.type === 'file' && record.file instanceof TFile) {
		return [record.file];
	}
	if (record.type === 'files' && Array.isArray(record.files)) {
		return record.files.filter((item): item is TFile => item instanceof TFile);
	}
	return [];
}

/**
 * 드롭된 텍스트 한 줄(`obsidian://open?...`, `[[위키링크]]`, 볼트 경로)에서 볼트 `TFile`을 탐색합니다.
 */
export function resolveVaultFileFromDroppedLine(app: App, rawLine: string): TFile | null {
	let candidate = rawLine.trim();
	if (!candidate) return null;

	if (/^obsidian:\/\//i.test(candidate)) {
		try {
			const parsed = new URL(candidate);
			const fileParam = parsed.searchParams.get('file');
			if (fileParam) {
				candidate = fileParam;
			}
		} catch {
			const match = candidate.match(/[?&]file=([^&]+)/);
			if (match) {
				try {
					candidate = decodeURIComponent(match[1]);
				} catch {
					candidate = match[1];
				}
			}
		}
	}

	const linkpath = candidate
		.replace(/^!?\[\[/, '')
		.replace(/\]\]$/, '')
		.split('|')[0]
		.split('#')[0]
		.trim();
	if (!linkpath) return null;

	const normalized = normalizePath(linkpath);
	const byPath =
		app.vault.getAbstractFileByPath(normalized) ??
		app.vault.getAbstractFileByPath(linkpath);
	if (byPath instanceof TFile) {
		return byPath;
	}
	const byLink = app.metadataCache?.getFirstLinkpathDest?.(linkpath, '') ?? null;
	return byLink instanceof TFile ? byLink : null;
}

/**
 * 드롭 이벤트의 `dataTransfer`와 Obsidian 드래그 상태를 우선순위대로 해석해 소스 목록을 반환합니다.
 */
export function parseCaptureDropPayload(
	app: App,
	dataTransfer: DataTransfer | null | undefined,
): ParsedCaptureDropPayload {
	// 1) OS 파일 탐색기(Finder/Explorer)에서 드롭한 외부 파일
	const files = dataTransfer?.files;
	if (files && files.length > 0) {
		return {
			externalFiles: Array.from(files),
			vaultFiles: [],
			urlLines: [],
		};
	}

	// 2) Obsidian 내부 파일 탐색기 드래그 (단일/다중 선택)
	const draggedVaultFiles = extractDraggedVaultFiles(app);
	if (draggedVaultFiles.length > 0) {
		return {
			externalFiles: [],
			vaultFiles: draggedVaultFiles,
			urlLines: [],
		};
	}

	// 3) 텍스트 드롭: http(s) URL 및 obsidian://·[[링크]]·볼트 경로 처리
	const text = dataTransfer?.getData('text/plain')?.trim();
	if (!text) {
		return {
			externalFiles: [],
			vaultFiles: [],
			urlLines: [],
		};
	}

	const lines = text
		.split(/\r?\n/)
		.map((line) => line.trim())
		.filter(Boolean);
	const urlLines: string[] = [];
	const seenPaths = new Set<string>();
	const vaultFiles: TFile[] = [];

	for (const line of lines) {
		if (/^https?:\/\//i.test(line)) {
			urlLines.push(line);
			continue;
		}
		const vaultFile = resolveVaultFileFromDroppedLine(app, line);
		if (vaultFile && !seenPaths.has(vaultFile.path)) {
			seenPaths.add(vaultFile.path);
			vaultFiles.push(vaultFile);
		}
	}

	return {
		externalFiles: [],
		vaultFiles,
		urlLines,
	};
}
