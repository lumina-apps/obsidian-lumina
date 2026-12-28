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

/** 상대 마크다운 경로(`./`, `../`)를 기준 파일(`sourcePath`) 디렉토리 대비 볼트 경로로 해석합니다. */
function resolveRelativeMarkdownPath(rawPath: string, sourcePath?: string): string {
	const cleaned = rawPath.replace(/\\/g, '/').trim();
	if (!cleaned) return '';
	if (!sourcePath || (!cleaned.startsWith('./') && !cleaned.startsWith('../'))) {
		return normalizePath(cleaned.replace(/^\.\//, ''));
	}

	const normSource = normalizePath(sourcePath);
	const lastSlash = normSource.lastIndexOf('/');
	const baseParts = lastSlash >= 0 ? normSource.slice(0, lastSlash).split('/').filter(Boolean) : [];
	for (const seg of cleaned.split('/')) {
		if (!seg || seg === '.') continue;
		if (seg === '..') {
			baseParts.pop();
		} else {
			baseParts.push(seg);
		}
	}
	return normalizePath(baseParts.join('/'));
}

/** 마크다운 링크 경로 문법을 해치는 문자(공백·괄호·꺾쇠)만 선택적으로 URL 인코딩합니다. */
function encodeMarkdownLinkPath(path: string): string {
	return path.replace(/[\s()<>]/g, (ch) => encodeURIComponent(ch));
}

function getBasenameKey(compareKey: string): string {
	const lastSlash = compareKey.lastIndexOf('/');
	return lastSlash >= 0 ? compareKey.slice(lastSlash + 1) : compareKey;
}

/**
 * 마크다운 문서에서 코드블록(``` / ~~~)과 인라인 코드(`...`)를 제외하고
 * `oldTargets`를 가리키는 `[[...]]` / `![[...]]` 위키링크와
 * 로컬 마크다운 링크(`[label](path.md)`)를 `targetFile`로 치환합니다.
 * 기존 `#heading`과 `|alias`, `[label]`, title 및 `!` 임베드 접두사는 보존합니다.
 */
export function replaceWikiLinkTargetInMarkdown(
	rawContent: string,
	oldTargets: readonly string[],
	targetFile: TFile,
	app: App,
	sourcePath?: string,
): string {
	if (!rawContent || oldTargets.length === 0) return rawContent;

	const oldKeySet = new Set<string>();
	const bareOldKeySet = new Set<string>();
	for (const t of oldTargets) {
		const cleaned = normalizeLinkCompareKey(t);
		if (!cleaned) continue;
		oldKeySet.add(cleaned);
		if (!cleaned.includes('/')) {
			bareOldKeySet.add(cleaned);
		}
	}
	if (oldKeySet.size === 0) return rawContent;

	const { linkTarget, needsAliasIfBare } = resolveSafeWikiLinkTarget(app, targetFile);
	const wikilinkPattern = /(!?)\[\[([^\]|#\n]+)((?:#[^\]|\n]+)?)((?:\|[^\]\n]+)?)\]\]/g;
	const mdLinkPattern = /(!?)\[([^\]]*)\]\(([^)\n]+)\)/g;
	const normTargetFilePath = normalizePath(targetFile.path);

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
				const wikiReplaced = seg.replace(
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

				return wikiReplaced.replace(
					mdLinkPattern,
					(full: string, bang: string, label: string, rawDest: string) => {
						const trimmed = rawDest.trim();
						if (!trimmed) return full;

						const leadMatch = rawDest.match(/^\s*/);
						const trailMatch = rawDest.match(/\s*$/);
						const leading = leadMatch ? leadMatch[0] : '';
						const trailing = trailMatch ? trailMatch[0] : '';

						let isAngleBracket = false;
						let pathAndHash: string;
						let titleSuffix = '';

						if (trimmed.startsWith('<')) {
							const closeIdx = trimmed.indexOf('>');
							if (closeIdx < 0) return full;
							isAngleBracket = true;
							pathAndHash = trimmed.slice(1, closeIdx);
							titleSuffix = trimmed.slice(closeIdx + 1);
						} else {
							const titleMatch = trimmed.match(/^(\S+)(\s+(?:"[^"]*"|'[^']*'))$/);
							if (titleMatch) {
								pathAndHash = titleMatch[1];
								titleSuffix = titleMatch[2];
							} else {
								pathAndHash = trimmed;
							}
						}

						// 외부 URL 스킴·프로토콜 상대 URL·순수 앵커 링크는 제외
						if (
							!pathAndHash ||
							/^[a-zA-Z][a-zA-Z0-9+.-]*:/i.test(pathAndHash) ||
							pathAndHash.startsWith('//') ||
							pathAndHash.startsWith('#')
						) {
							return full;
						}

						const hashIdx = pathAndHash.indexOf('#');
						const rawPathPart = hashIdx >= 0 ? pathAndHash.slice(0, hashIdx) : pathAndHash;
						const hashPart = hashIdx >= 0 ? pathAndHash.slice(hashIdx) : '';
						if (!rawPathPart) return full;

						let decodedPath = rawPathPart;
						try {
							decodedPath = decodeURIComponent(rawPathPart);
						} catch {
							// 디코딩 불가 시 원문 유지
						}

						const rawCompareKey = normalizeLinkCompareKey(decodedPath.replace(/^\.\//, ''));
						const resolvedCompareKey = normalizeLinkCompareKey(
							resolveRelativeMarkdownPath(decodedPath, sourcePath),
						);
						const matched =
							oldKeySet.has(rawCompareKey) ||
							oldKeySet.has(resolvedCompareKey) ||
							bareOldKeySet.has(getBasenameKey(rawCompareKey));
						if (!matched) {
							return full;
						}

						const formattedDest = isAngleBracket
							? `<${normTargetFilePath}${hashPart}>`
							: `${encodeMarkdownLinkPath(normTargetFilePath)}${hashPart}`;
						return `${bang}[${label}](${leading}${formattedDest}${titleSuffix}${trailing})`;
					},
				);
			})
			.join('');
	});

	return processed.join(lineEnding);
}
