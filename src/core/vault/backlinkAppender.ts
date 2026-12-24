/**
 * backlinkAppender.ts
 *
 * 새 노트 저장 완료 후 사용자가 명시적으로 요청했을 때만
 * 선택한 기존 MOC/허브 노트에 역링크(`- [[새 노트]]`)를 안전하게 추가합니다.
 * 실제 파일 수정은 `approvalManager.requestApproval(...)` 인라인 Diff 승인을 거쳐 반영됩니다.
 */

import { TFile, type App, type WorkspaceLeaf } from 'obsidian';
import { approvalManager } from '../store/approvalStore';
import { debugLogger } from '../../shared/debugLogger';
import { normalizeError } from '../../shared/utils/errorUtils';
import { revealLeafOnMobile } from '../../shared/utils/workspaceNavUtils';

const BACKLINK_APPROVAL_TIMEOUT_MS = 5 * 60 * 1000;

/** 기존 MOC/허브 노트 역링크 반영 대상 */
export interface VaultBacklinkTarget {
	/** 대상 마크다운 파일 경로 */
	path: string;
	/** 파일 기본 이름 */
	basename: string;
	/** 링크를 삽입할 섹션 헤딩 (비우면 파일 끝에 추가) */
	sectionHeading: string;
}

function escapeRegExp(str: string): string {
	return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * 기존 MOC 노트 본문에 새 노트 위키링크를 삽입한 제안 본문을 생성합니다.
 * - 이미 `[[newNoteBasename]]` 또는 `[[newNoteBasename|...]]`가 있으면 중복 삽입하지 않습니다.
 * - 지정한 섹션 헤딩이 없으면 파일 맨 끝에 `## <섹션>`을 새로 생성해 추가합니다.
 * - 원본 줄바꿈 스타일(CRLF / LF)을 보존합니다.
 */
export function buildMocBacklinkProposal(
	baseContent: string,
	newNoteBasename: string | readonly string[],
	sectionHeading?: string,
): { proposedContent: string; alreadyLinked: boolean; changed: boolean } {
	const rawList: readonly string[] = typeof newNoteBasename === 'string'
		? [newNoteBasename]
		: newNoteBasename;
	const uniqueTargets: string[] = [];
	const seen = new Set<string>();
	for (const raw of rawList) {
		const clean = raw.trim().replace(/\.md$/i, '');
		if (!clean) continue;
		const key = clean.toLowerCase();
		if (seen.has(key)) continue;
		seen.add(key);
		uniqueTargets.push(clean);
	}

	if (uniqueTargets.length === 0) {
		return { proposedContent: baseContent, alreadyLinked: false, changed: false };
	}

	const pendingTargets = uniqueTargets.filter((targetName) => {
		const escapedTarget = escapeRegExp(targetName);
		const existingLinkRegex = new RegExp(`\\[\\[${escapedTarget}(?:[|#][^\\]]*)?\\]\\]`, 'i');
		return !existingLinkRegex.test(baseContent);
	});

	if (pendingTargets.length === 0) {
		return { proposedContent: baseContent, alreadyLinked: true, changed: false };
	}

	const eol = baseContent.includes('\r\n') ? '\r\n' : '\n';
	const lines = baseContent.split(/\r?\n/);
	const bulletLines = pendingTargets.map((name) => `- [[${name}]]`);
	const bulletBlock = bulletLines.join(eol);
	const cleanHeading = sectionHeading?.trim() ?? '';

	if (!cleanHeading) {
		const trimmedEnd = baseContent.replace(/(?:\r?\n)+$/, '');
		const proposed = trimmedEnd ? `${trimmedEnd}${eol}${bulletBlock}${eol}` : `${bulletBlock}${eol}`;
		return { proposedContent: proposed, alreadyLinked: false, changed: true };
	}

	// 마크다운 헤딩 레벨과 제목이 일치하는 섹션 탐색
	const headingTitleOnly = cleanHeading.replace(/^#{1,6}\s+/, '').trim();
	const headingRegex = new RegExp(`^(#{1,6})\\s+${escapeRegExp(headingTitleOnly)}\\s*$`, 'i');

	let targetHeadingIdx = -1;
	let targetHeadingLevel = 2;

	for (let i = 0; i < lines.length; i++) {
		const m = lines[i].match(headingRegex);
		if (m) {
			targetHeadingIdx = i;
			targetHeadingLevel = m[1].length;
			break;
		}
	}

	if (targetHeadingIdx === -1) {
		// 지정 섹션이 없으면 파일 맨 끝에 새 섹션(`## ...`)을 생성하고 링크 추가
		const trimmedEnd = baseContent.replace(/(?:\r?\n)+$/, '');
		const newSection = `## ${headingTitleOnly}${eol}${bulletBlock}${eol}`;
		const proposed = trimmedEnd ? `${trimmedEnd}${eol}${eol}${newSection}` : newSection;
		return { proposedContent: proposed, alreadyLinked: false, changed: true };
	}

	// 해당 섹션의 끝(다음 동급 이상 헤딩 직전) 탐색
	let insertAt = lines.length;
	for (let i = targetHeadingIdx + 1; i < lines.length; i++) {
		const nextHeading = lines[i].match(/^(#{1,6})\s+/);
		if (nextHeading && nextHeading[1].length <= targetHeadingLevel) {
			insertAt = i;
			break;
		}
	}

	// 직전 빈 줄 위로 삽입 위치 당기기
	while (insertAt > targetHeadingIdx + 1 && lines[insertAt - 1].trim() === '') {
		insertAt--;
	}

	const nextLines = [...lines.slice(0, insertAt), ...bulletLines, ...lines.slice(insertAt)];
	let proposed = nextLines.join(eol);
	if (baseContent.endsWith('\n') && !proposed.endsWith(eol)) {
		proposed += eol;
	}

	return { proposedContent: proposed, alreadyLinked: false, changed: true };
}

/**
 * Diff 승인 직전 대상 MOC 노트 탭을 열거나 포커스해 모바일에서도 인라인 Diff UI가 즉시 보이도록 전환합니다.
 */
async function revealMocFileForApproval(app: App, file: TFile): Promise<void> {
	const workspace = app.workspace;
	if (!workspace) return;

	try {
		const leaves = workspace.getLeavesOfType?.('markdown') ?? [];
		let targetLeaf: WorkspaceLeaf | null =
			leaves.find((leaf) => {
				const view = leaf?.view as unknown as { file?: { path?: string } } | undefined;
				return view?.file?.path === file.path;
			}) ?? null;

		if (!targetLeaf && typeof workspace.getLeaf === 'function') {
			const newLeaf = workspace.getLeaf('tab');
			if (newLeaf) {
				await newLeaf.openFile?.(file);
				targetLeaf = newLeaf;
			}
		}

		if (targetLeaf) {
			workspace.setActiveLeaf?.(targetLeaf, { focus: true });
			await revealLeafOnMobile(workspace, targetLeaf);
		}
	} catch (err) {
		debugLogger.logWarn(
			'backlink',
			`Failed to reveal MOC file before approval (${file.path}): ${normalizeError(err).message}`,
		);
	}
}

/**
 * 선택한 MOC/허브 노트들에 대해 `approvalManager` 인라인 Diff 승인 후 역링크를 반영합니다.
 */
export async function applyMocBacklinksWithApproval(
	app: App,
	targets: readonly VaultBacklinkTarget[],
	newNoteBasename: string | readonly string[],
	signal?: AbortSignal,
	options?: { onApprovalStart?: () => void },
): Promise<{ applied: string[]; skipped: string[]; rejected: string[] }> {
	const applied: string[] = [];
	const skipped: string[] = [];
	const rejected: string[] = [];
	let notifiedStart = false;

	for (const target of targets) {
		if (signal?.aborted) break;

		const file = app.vault.getAbstractFileByPath(target.path);
		if (!(file instanceof TFile)) {
			skipped.push(target.path);
			continue;
		}

		const baseContent = await app.vault.read(file);
		const proposal = buildMocBacklinkProposal(
			baseContent,
			newNoteBasename,
			target.sectionHeading,
		);

		if (proposal.alreadyLinked || !proposal.changed) {
			skipped.push(file.path);
			continue;
		}

		if (!notifiedStart) {
			notifiedStart = true;
			options?.onApprovalStart?.();
		}

		await revealMocFileForApproval(app, file);

		const approval = await approvalManager.requestApproval(
			file.path,
			baseContent,
			proposal.proposedContent,
			{ timeoutMs: BACKLINK_APPROVAL_TIMEOUT_MS, signal },
		);

		if (approval.approved) {
			await app.vault.modify(file, approval.content);
			applied.push(file.path);
		} else {
			rejected.push(file.path);
		}
	}

	return { applied, skipped, rejected };
}
