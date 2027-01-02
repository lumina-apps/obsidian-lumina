/**
 * graphLinkConnector.ts
 *
 * 시맨틱 그래프의 잠재(점선) 엣지를 사용자가 명시적으로 클릭해 확인했을 때
 * 기존 `buildMocBacklinkProposal`을 재사용해 안전하게 위키링크를 연결합니다.
 */

import { TFile, normalizePath, type App } from 'obsidian';
import { buildMocBacklinkProposal } from '../../core/vault/backlinkAppender';
import { extractFileName } from '../../shared/utils/fileUtils';

/** 위키링크 삽입 방향 */
export type GraphLinkDirection = 'source-to-target' | 'target-to-source' | 'bidirectional';

/** 위키링크 연결 실행 결과 */
export interface GraphLinkConnectResult {
	/** 실제로 위키링크가 추가되어 저장된 파일 경로 목록 */
	updatedPaths: string[];
	/** 이미 링크가 존재해 건너뛴 파일 경로 목록 */
	alreadyLinkedPaths: string[];
	/** 볼트에서 찾지 못한 파일 경로 목록 */
	missingPaths: string[];
}

/**
 * 지정한 방향에 따라 두 노트 사이에 위키링크(`- [[상대 노트]]`)를 추가합니다.
 * 중복 링크 방지와 CRLF/LF 줄바꿈 보존은 `buildMocBacklinkProposal`에 위임합니다.
 */
export async function connectGraphNotesWithWikilink(
	app: App,
	sourcePath: string,
	targetPath: string,
	direction: GraphLinkDirection,
): Promise<GraphLinkConnectResult> {
	const pairs: Array<{ from: string; to: string }> = [];
	if (direction === 'source-to-target' || direction === 'bidirectional') {
		pairs.push({ from: sourcePath, to: targetPath });
	}
	if (direction === 'target-to-source' || direction === 'bidirectional') {
		pairs.push({ from: targetPath, to: sourcePath });
	}

	const updatedPaths: string[] = [];
	const alreadyLinkedPaths: string[] = [];
	const missingPaths: string[] = [];

	for (const { from, to } of pairs) {
		const normalizedFrom = normalizePath(from);
		const file = app.vault.getAbstractFileByPath(normalizedFrom);
		if (!(file instanceof TFile)) {
			missingPaths.push(normalizedFrom);
			continue;
		}

		const baseContent = await app.vault.read(file);
		const proposal = buildMocBacklinkProposal(baseContent, extractFileName(to));

		if (proposal.alreadyLinked || !proposal.changed) {
			alreadyLinkedPaths.push(file.path);
			continue;
		}

		await app.vault.modify(file, proposal.proposedContent);
		updatedPaths.push(file.path);
	}

	return { updatedPaths, alreadyLinkedPaths, missingPaths };
}
