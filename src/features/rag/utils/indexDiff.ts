import { App, TFile } from 'obsidian';

export interface IndexDiffResult {
	pathsToDelete: Set<string>;
	changedFiles: TFile[];
}

/**
 * 현재 타겟 파일들과 기존에 인덱싱된 파일들의 상태를 비교하여
 * 삭제할 파일 경로와 새로/변경되어 추가로 인덱싱할 파일들을 반환합니다.
 */
export async function calculateIndexDiff(
	_app: App,
	currentFiles: TFile[],
	indexedFileMtimes: Record<string, number>
): Promise<IndexDiffResult> {
	const currentPaths = new Set(currentFiles.map(f => f.path));
	const indexedPathsArray = Object.keys(indexedFileMtimes);

	// 현재 대상 목록에 없는 기존 인덱싱 경로(삭제·대소문자 변경·제외 설정 변경 포함)를 제거 대상으로 수집
	const pathsToDelete = new Set<string>();
	for (const indexedPath of indexedPathsArray) {
		if (indexedPath && !currentPaths.has(indexedPath)) {
			pathsToDelete.add(indexedPath);
		}
	}

	// mtime 기반 변경된 파일 감지 (새로 생성된 파일 포함)
	const changedFiles = currentFiles.filter(f => {
		const prevMtime = indexedFileMtimes[f.path];
		return prevMtime === undefined || f.stat.mtime !== prevMtime;
	});

	return {
		pathsToDelete,
		changedFiles,
	};
}
