/**
 * wikilinkRewriter.ts
 *
 * 깨진 링크 수정 및 중복 노트 병합 백링크 이전이 공유하는
 * 코드블록 안전 마크다운 위키링크 치환 유틸리티.
 */

import { App, TFile, normalizePath } from 'obsidian';

/** 안전한 위키링크 대상 해석 결과 */
export interface SafeWikiLinkTarget {
	/** 위키링크 본문에 넣을 대상 문자열 (충돌 없으면 basename, 충돌 있으면 확장자 제외 경로) */
	linkTarget: string;
	/** 별칭이 없을 때 `[[경로|제목]]` 형태로 보완해야 하는지 여부 */
	needsAliasIfBare: boolean;
}

/**
 * 볼트 내 동일 basename 중복 여부를 확인해 충돌 없는 위키링크 대상 정보를 반환합니다.
 */
export function resolveSafeWikiLinkTarget(app: App, targetFile: TFile): SafeWikiLinkTarget {
	const files = app.vault?.getMarkdownFiles?.() ?? [];
	const lowerBase = targetFile.basename.toLowerCase();
	let sameNameCount = 0;
	for (const f of files) {
		if (f.basename.toLowerCase() === lowerBase) {
			sameNameCount++;
		}
	}

	const pathNoExt = normalizePath(targetFile.path).replace(/\.md$/i, '');
	if (sameNameCount > 1) {
		return {
			linkTarget: pathNoExt,
			needsAliasIfBare: true,
		};
	}

	return {
		linkTarget: targetFile.basename,
		needsAliasIfBare: false,
	};
}

function normalizeLinkCompareKey(raw: string): string {
	const normalized = normalizePath(raw.trim()).replace(/\.md$/i, '');
	return normalized.toLowerCase();
}

/**
 * 마크다운 문서에서 코드블록(``` / ~~~)과 인라인 코드(`...`)를 제외하고
 * `oldTargets`를 가리키는 `[[...]]` / `![[...]]` 위키링크를 `targetFile`로 치환합니다.
 * 기존 `#heading`과 `|alias`는 그대로 보존합니다.
 */
export function replaceWikiLinkTargetInMarkdown(
	rawContent: string,
	oldTargets: readonly string[],
	targetFile: TFile,
	app: App,
): string {
	if (!rawContent || oldTargets.length === 0) return rawContent;

	const oldKeySet = new Set<string>();
	for (const t of oldTargets) {
		const cleaned = normalizeLinkCompareKey(t);
		if (cleaned) oldKeySet.add(cleaned);
	}
	if (oldKeySet.size === 0) return rawContent;

	const { linkTarget, needsAliasIfBare } = resolveSafeWikiLinkTarget(app, targetFile);
	const wikilinkPattern = /(!?)\[\[([^\]|#\n]+)((?:#[^\]|\n]+)?)((?:\|[^\]\n]+)?)\]\]/g;

	const lineEnding = rawContent.includes('\r\n') ? '\r\n' : '\n';
	const lines = rawContent.split(/\r?\n/);
	let fenceChar: '`' | '~' | null = null;
	let fenceLen = 0;

	const processed = lines.map((line) => {
		const fenceMatch = line.match(/^\s*(`{3,}|~{3,})/);
		if (fenceMatch) {
			const marker = fenceMatch[1];
			const ch = marker[0] as '`' | '~';
			if (!fenceChar) {
				fenceChar = ch;
				fenceLen = marker.length;
			} else if (fenceChar === ch && marker.length >= fenceLen) {
				fenceChar = null;
				fenceLen = 0;
			}
			return line;
		}
		if (fenceChar) {
			return line;
		}

		// 인라인 코드 스팬(`...`)을 분리해 코드 내부는 건드리지 않음
		const segments = line.split(/(`+[^`]*`+)/g);
		return segments
			.map((seg, idx) => {
				if (idx % 2 === 1 && seg.startsWith('`')) {
					return seg;
				}
				return seg.replace(
					wikilinkPattern,
					(
						full: string,
						bang: string,
						rawLinkTarget: string,
						headingPart: string,
						aliasPart: string,
					) => {
						const compareKey = normalizeLinkCompareKey(rawLinkTarget);
						if (!oldKeySet.has(compareKey)) {
							return full;
						}
						if (aliasPart) {
							return `${bang}[[${linkTarget}${headingPart}${aliasPart}]]`;
						}
						if (needsAliasIfBare) {
							return `${bang}[[${linkTarget}${headingPart}|${targetFile.basename}]]`;
						}
						return `${bang}[[${linkTarget}${headingPart}]]`;
					},
				);
			})
			.join('');
	});

	return processed.join(lineEnding);
}
