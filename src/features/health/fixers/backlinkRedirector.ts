/**
 * backlinkRedirector.ts
 *
 * Obsidian `metadataCache` 오프셋을 1차 근거로 사용하는 정밀 백링크 리다이렉트 엔진.
 * - 본문(`links`, `embeds`)은 문서 끝에서 앞쪽(Bottom-Up)으로 오프셋 치환해 인덱스 밀림 방지
 * - 치환 직전 `rawContent.slice(start, end) === item.original` 검증으로 비동기 캐시 불일치 가드
 * - `FrontmatterLinkCache`는 별도 프론트매터 영역에서 YAML 따옴표·구조를 유지하며 치환
 * - `.canvas` 파일 내 `type === 'file'` 노드의 참조 및 subpath도 함께 갱신
 */

import { App, TFile, normalizePath, parseLinktext } from 'obsidian';
import { splitFrontmatterAndBody } from '../../../core/vault/vaultLlmHelper';
import { resolveSafeWikiLinkTarget } from './wikilinkRewriter';

/** 단일 파일(마크다운 또는 캔버스)에 대한 백링크 리다이렉트 계획 결과 */
export interface BacklinkRedirectPlan {
	path: string;
	isCanvas: boolean;
	originalContent: string;
	updatedContent: string;
	replacedCount: number;
	hasEmbed: boolean;
	lostSubpaths: string[];
	staleCacheSkipped: boolean;
}

/** 병합본 내부 헤딩/블록 ID 추출 결과 */
export interface NoteAnchors {
	headings: Set<string>;
	blockIds: Set<string>;
}

/** 본문 오프셋 치환 대상 항목 */
interface BodyReplacementItem {
	start: number;
	end: number;
	replacement: string;
	isEmbed: boolean;
}

/**
 * 마크다운 헤딩 텍스트를 Obsidian 내부 비교용 키로 정규화합니다.
 */
function normalizeHeadingText(rawHeading: string): string {
	let text = rawHeading.trim();
	// 후행 닫는 # 제거 (예: `## Title ##` -> `Title`)
	text = text.replace(/\s+#+\s*$/, '').trim();
	// 위키링크 `[[target|alias]]` -> `alias`, `[[target]]` -> `target`
	text = text.replace(/\[\[([^\]|]+)\|([^\]]+)\]\]/g, '$2');
	text = text.replace(/\[\[([^\]]+)\]\]/g, '$1');
	// 마크다운 링크 `[text](url)` -> `text`
	text = text.replace(/\[([^\]]+)\]\([^)]+\)/g, '$1');
	// 인라인 코드·강조 기호 제거
	text = text.replace(/[`*_~]/g, '');
	// 연속 공백 단일화 후 소문자 정규화
	return text.replace(/\s+/g, ' ').trim().toLowerCase();
}

/**
 * 마크다운 본문에서 펜스 코드블록을 제외하고 헤딩 목록과 블록 ID(`^id`)를 추출합니다.
 */
export function extractHeadingsAndBlockIds(markdown: string): NoteAnchors {
	const headings = new Set<string>();
	const blockIds = new Set<string>();
	if (!markdown) {
		return { headings, blockIds };
	}

	const lines = markdown.replace(/\r\n/g, '\n').split('\n');
	let fenceChar: '`' | '~' | null = null;
	let fenceLen = 0;

	for (const line of lines) {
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
			continue;
		}
		if (fenceChar) continue;

		// 줄 끝 블록 ID 수집 (`^block-id`)
		const blockMatch = line.match(/(?:^|\s)\^([a-zA-Z0-9-]+)\s*$/);
		if (blockMatch) {
			blockIds.add(blockMatch[1].toLowerCase());
		}

		// ATX 헤딩 수집 (`# Heading`)
		const headingMatch = line.match(/^\s{0,3}#{1,6}\s+(.+)$/);
		if (headingMatch) {
			// 헤딩 끝에 블록 ID가 붙은 경우 분리 후 정규화
			const withoutBlock = headingMatch[1].replace(/\s+\^[a-zA-Z0-9-]+\s*$/, '');
			const key = normalizeHeadingText(withoutBlock);
			if (key) {
				headings.add(key);
			}
		}
	}

	return { headings, blockIds };
}

/**
 * subpath(`#heading`, `#h1#h2`, `#^blockId`)가 대상 노트의 앵커 집합에 존재하는지 검사합니다.
 */
export function isSubpathPresentInAnchors(subpath: string, anchors: NoteAnchors): boolean {
	if (!subpath || !subpath.startsWith('#')) return true;
	const raw = subpath.slice(1).trim();
	if (!raw) return true;

	if (raw.startsWith('^')) {
		const blockId = raw.slice(1).trim().toLowerCase();
		return blockId.length > 0 && anchors.blockIds.has(blockId);
	}

	// 중첩 헤딩 `#상위#하위`는 마지막 세그먼트를 비교
	const segments = raw.split('#').map((s) => s.trim()).filter((s) => s.length > 0);
	const targetSegment = segments[segments.length - 1] ?? raw;
	const normalizedKey = normalizeHeadingText(targetSegment);
	return normalizedKey.length > 0 && anchors.headings.has(normalizedKey);
}

/**
 * `item.original` 원문에서 명시적 별칭(alias) 존재 여부를 추출합니다.
 * (`LinkCache.displayText`는 별칭 없는 `[[B]]`에서도 `"B"`로 채워지므로 직접 원문을 검사합니다.)
 */
function extractExplicitAliasFromOriginal(original: string, isEmbed: boolean): string | undefined {
	const trimmed = original.trim();

	// 위키링크 형태: [[...]] / ![[...]]
	const wikiMatch = trimmed.match(/^!?\[\[([\s\S]*)\]\]$/);
	if (wikiMatch) {
		const inner = wikiMatch[1];
		const pipeIdx = inner.indexOf('|');
		if (pipeIdx >= 0) {
			const alias = inner.slice(pipeIdx + 1).trim();
			return alias.length > 0 ? alias : undefined;
		}
		return undefined;
	}

	// 마크다운 링크 형태: [label](url) / ![label](url)
	const mdMatch = trimmed.match(/^!?\[([^\]]*)\]\([^)]*\)$/);
	if (mdMatch) {
		const label = mdMatch[1].trim();
		if (isEmbed && label.length === 0) {
			return undefined;
		}
		return label.length > 0 ? label : undefined;
	}

	return undefined;
}

/**
 * `fileManager.generateMarkdownLink`를 우선 사용하고, 미지원 테스트 환경에서는 안전 위키링크로 폴백합니다.
 */
function buildRedirectedLink(
	app: App,
	keepFile: TFile,
	sourcePath: string,
	subpath: string | undefined,
	alias: string | undefined,
	isEmbed: boolean,
): string {
	let link: string;
	if (typeof app.fileManager?.generateMarkdownLink === 'function') {
		link = app.fileManager.generateMarkdownLink(
			keepFile,
			sourcePath,
			subpath || undefined,
			alias || undefined,
		);
	} else {
		const { linkTarget, needsAliasIfBare } = resolveSafeWikiLinkTarget(app, keepFile);
		const sub = subpath || '';
		if (alias) {
			link = `[[${linkTarget}${sub}|${alias}]]`;
		} else if (needsAliasIfBare) {
			link = `[[${linkTarget}${sub}|${keepFile.basename}]]`;
		} else {
			link = `[[${linkTarget}${sub}]]`;
		}
	}

	if (isEmbed && !link.startsWith('!')) {
		return `!${link}`;
	}
	return link;
}

/**
 * 프론트매터 YAML 전용 위키링크 문자열 생성 (Obsidian Properties는 마크다운 링크를 지원하지 않음).
 */
function buildFrontmatterWikiLink(
	app: App,
	keepFile: TFile,
	subpath: string | undefined,
	alias: string | undefined,
): string {
	const { linkTarget, needsAliasIfBare } = resolveSafeWikiLinkTarget(app, keepFile);
	const sub = subpath || '';
	if (alias) {
		return `[[${linkTarget}${sub}|${alias}]]`;
	}
	if (needsAliasIfBare) {
		return `[[${linkTarget}${sub}|${keepFile.basename}]]`;
	}
	return `[[${linkTarget}${sub}]]`;
}

function escapeRegExp(str: string): string {
	return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * 프론트매터 텍스트 내에서 특정 키/원문에 대응하는 링크를 따옴표·YAML 구조를 보존하며 치환합니다.
 */
function replaceFrontmatterLinkOccurrence(
	frontmatterBlock: string,
	keyPath: string,
	originalLink: string,
	replacementLink: string,
): { nextBlock: string; replaced: boolean } {
	if (!frontmatterBlock || !originalLink) {
		return { nextBlock: frontmatterBlock, replaced: false };
	}

	const lineEnding = frontmatterBlock.includes('\r\n') ? '\r\n' : '\n';
	const lines = frontmatterBlock.split(/\r?\n/);
	// 키 경로의 최상위 키명 추출 (예: `related.0` -> `related`, `ref` -> `ref`)
	const rootKey = keyPath.split('.')[0]?.trim() ?? '';
	const escapedOrig = escapeRegExp(originalLink);
	const origRegex = new RegExp(escapedOrig);

	// 1차: 해당 rootKey 영역 내의 줄에서 치환 시도
	if (rootKey) {
		let inTargetKey = false;
		const keyStartRegex = new RegExp(`^\\s*${escapeRegExp(rootKey)}\\s*:`);

		for (let i = 0; i < lines.length; i++) {
			const line = lines[i];
			if (i > 0 && /^---\s*$/.test(line)) {
				inTargetKey = false;
				continue;
			}

			if (keyStartRegex.test(line)) {
				inTargetKey = true;
				if (origRegex.test(line)) {
					lines[i] = replaceLinkInYamlLine(line, originalLink, replacementLink);
					return { nextBlock: lines.join(lineEnding), replaced: true };
				}
				continue;
			}

			// 다른 최상위 키가 시작되면 대상 키 범위 종료
			if (inTargetKey && /^[A-Za-z0-9_.-]+\s*:/.test(line)) {
				inTargetKey = false;
			}

			if (inTargetKey && origRegex.test(line)) {
				lines[i] = replaceLinkInYamlLine(line, originalLink, replacementLink);
				return { nextBlock: lines.join(lineEnding), replaced: true };
			}
		}
	}

	// 2차: 키 매칭 실패 시 프론트매터 전체 줄에서 첫 일치 치환
	for (let i = 0; i < lines.length; i++) {
		if (origRegex.test(lines[i])) {
			lines[i] = replaceLinkInYamlLine(lines[i], originalLink, replacementLink);
			return { nextBlock: lines.join(lineEnding), replaced: true };
		}
	}

	return { nextBlock: frontmatterBlock, replaced: false };
}

/**
 * 단일 YAML 라인에서 `originalLink`를 `replacementLink`로 치환하되,
 * 따옴표 없는 `[[...]]` 값이면 YAML 배열 오파싱을 막기 위해 큰따옴표로 감쌉니다.
 */
function replaceLinkInYamlLine(
	line: string,
	originalLink: string,
	replacementLink: string,
): string {
	const idx = line.indexOf(originalLink);
	if (idx < 0) return line;

	const beforeChar = idx > 0 ? line[idx - 1] : '';
	const afterChar = line[idx + originalLink.length] ?? '';
	const alreadyQuoted =
		(beforeChar === '"' && afterChar === '"') ||
		(beforeChar === "'" && afterChar === "'");

	if (alreadyQuoted) {
		return line.slice(0, idx) + replacementLink + line.slice(idx + originalLink.length);
	}

	// 리스트 항목이나 `key: [[...]]`에 따옴표가 없던 경우 안전하게 큰따옴표로 래핑
	const safeQuoted = `"${replacementLink.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
	return line.slice(0, idx) + safeQuoted + line.slice(idx + originalLink.length);
}

/**
 * 마크다운 단일 백링크 노트에 대해 `metadataCache` 오프셋 기반 리다이렉트 계획을 수립합니다.
 */
export function planMarkdownBacklinkRedirect(
	app: App,
	sourceFile: TFile,
	rawContent: string,
	secondaryFile: TFile,
	keepFile: TFile,
	opts: {
		targetHeadings: ReadonlySet<string>;
		targetBlockIds: ReadonlySet<string>;
		preserveContextAlias?: boolean;
	},
): BacklinkRedirectPlan {
	const anchors: NoteAnchors = {
		headings: new Set(opts.targetHeadings),
		blockIds: new Set(opts.targetBlockIds),
	};
	const cache = app.metadataCache?.getFileCache?.(sourceFile);
	if (!cache) {
		return {
			path: sourceFile.path,
			isCanvas: false,
			originalContent: rawContent,
			updatedContent: rawContent,
			replacedCount: 0,
			hasEmbed: false,
			lostSubpaths: [],
			staleCacheSkipped: false,
		};
	}

	const normSecondary = normalizePath(secondaryFile.path);
	const bodyItems: BodyReplacementItem[] = [];
	const seenRanges = new Set<string>();
	const lostSubpaths: string[] = [];
	let hasEmbed = false;

	const collectBodyRefs = (
		refs: readonly {
			link: string;
			original: string;
			position?: { start?: { offset?: number }; end?: { offset?: number } };
		}[] | undefined,
		fromEmbeds: boolean,
	): boolean => {
		if (!refs) return true;
		for (const item of refs) {
			const parsed = parseLinktext(item.link);
			const dest = app.metadataCache?.getFirstLinkpathDest?.(parsed.path, sourceFile.path);
			if (!(dest instanceof TFile) || normalizePath(dest.path) !== normSecondary) {
				continue;
			}

			const start = item.position?.start?.offset;
			const end = item.position?.end?.offset;
			if (
				typeof start !== 'number' ||
				typeof end !== 'number' ||
				start < 0 ||
				end > rawContent.length ||
				start >= end ||
				rawContent.slice(start, end) !== item.original
			) {
				// 캐시 오프셋과 디스크 원문이 불일치하면 문서 손상을 막기 위해 즉시 중단
				return false;
			}

			const rangeKey = `${start}:${end}`;
			if (seenRanges.has(rangeKey)) continue;
			seenRanges.add(rangeKey);

			const isEmbed = fromEmbeds || item.original.trimStart().startsWith('!');
			if (isEmbed) {
				hasEmbed = true;
			}

			const explicitAlias = extractExplicitAliasFromOriginal(item.original, isEmbed);
			const finalAlias =
				explicitAlias ??
				(!isEmbed && opts.preserveContextAlias ? secondaryFile.basename : undefined);

			let resolvedSubpath = parsed.subpath;
			if (resolvedSubpath && !isSubpathPresentInAnchors(resolvedSubpath, anchors)) {
				lostSubpaths.push(resolvedSubpath);
				resolvedSubpath = '';
			}

			const replacement = buildRedirectedLink(
				app,
				keepFile,
				sourceFile.path,
				resolvedSubpath || undefined,
				finalAlias,
				isEmbed,
			);

			bodyItems.push({
				start,
				end,
				replacement,
				isEmbed,
			});
		}
		return true;
	};

	const linksValid = collectBodyRefs(cache.links, false);
	const embedsValid = linksValid && collectBodyRefs(cache.embeds, true);

	if (!linksValid || !embedsValid) {
		return {
			path: sourceFile.path,
			isCanvas: false,
			originalContent: rawContent,
			updatedContent: rawContent,
			replacedCount: 0,
			hasEmbed: false,
			lostSubpaths: [],
			staleCacheSkipped: true,
		};
	}

	// 본문 오프셋을 문서 끝(큰 offset) → 앞쪽(작은 offset) 역순으로 치환
	let nextContent = rawContent;
	let replacedCount = 0;

	if (bodyItems.length > 0) {
		bodyItems.sort((a, b) => b.start - a.start);
		for (const op of bodyItems) {
			const currentSlice = nextContent.slice(op.start, op.end);
			if (currentSlice !== op.replacement) {
				nextContent =
					nextContent.slice(0, op.start) + op.replacement + nextContent.slice(op.end);
				replacedCount++;
			}
		}
	}

	// FrontmatterLinkCache는 position이 없으므로 본문 오프셋 치환 후 프론트매터 영역에서 별도 치환
	const fmLinks = cache.frontmatterLinks;
	if (fmLinks && fmLinks.length > 0) {
		const { frontmatterBlock, body } = splitFrontmatterAndBody(nextContent);
		if (frontmatterBlock) {
			let updatedFmBlock = frontmatterBlock;
			for (const fl of fmLinks) {
				const parsed = parseLinktext(fl.link);
				const dest = app.metadataCache?.getFirstLinkpathDest?.(parsed.path, sourceFile.path);
				if (!(dest instanceof TFile) || normalizePath(dest.path) !== normSecondary) {
					continue;
				}

				const explicitAlias = extractExplicitAliasFromOriginal(fl.original, false);
				const finalAlias =
					explicitAlias ?? (opts.preserveContextAlias ? secondaryFile.basename : undefined);

				let resolvedSubpath = parsed.subpath;
				if (resolvedSubpath && !isSubpathPresentInAnchors(resolvedSubpath, anchors)) {
					lostSubpaths.push(resolvedSubpath);
					resolvedSubpath = '';
				}

				const fmReplacement = buildFrontmatterWikiLink(
					app,
					keepFile,
					resolvedSubpath || undefined,
					finalAlias,
				);
				const res = replaceFrontmatterLinkOccurrence(
					updatedFmBlock,
					fl.key,
					fl.original,
					fmReplacement,
				);
				if (res.replaced) {
					updatedFmBlock = res.nextBlock;
					replacedCount++;
				}
			}

			if (updatedFmBlock !== frontmatterBlock) {
				nextContent = updatedFmBlock + body;
			}
		}
	}

	return {
		path: sourceFile.path,
		isCanvas: false,
		originalContent: rawContent,
		updatedContent: nextContent,
		replacedCount,
		hasEmbed,
		lostSubpaths,
		staleCacheSkipped: false,
	};
}

/**
 * 볼트 내 `.canvas` 파일 중 `targetPath`를 참조하는 `type === 'file'` 노드를 가진 파일을 탐색합니다.
 */
export async function findCanvasBacklinkFiles(
	app: App,
	targetPath: string,
): Promise<Array<{ file: TFile; rawContent: string }>> {
	const files = app.vault?.getFiles?.() ?? [];
	const normTarget = normalizePath(targetPath);
	const matched: Array<{ file: TFile; rawContent: string }> = [];

	for (const file of files) {
		if (file.extension !== 'canvas') continue;
		const rawContent = await app.vault.read(file);
		if (!rawContent.includes(normTarget) && !rawContent.includes(targetPath)) {
			continue;
		}
		try {
			const parsed = JSON.parse(rawContent) as { nodes?: unknown };
			if (!Array.isArray(parsed?.nodes)) continue;
			const hasMatchingNode = parsed.nodes.some((n) => {
				if (typeof n !== 'object' || n === null) return false;
				const rec = n as Record<string, unknown>;
				return (
					rec.type === 'file' &&
					typeof rec.file === 'string' &&
					normalizePath(rec.file) === normTarget
				);
			});
			if (hasMatchingNode) {
				matched.push({ file, rawContent });
			}
		} catch {
			// 손상된 canvas JSON은 건너뜀
		}
	}

	matched.sort((a, b) => a.file.path.localeCompare(b.file.path));
	return matched;
}

/**
 * `.canvas` JSON 내 `type === 'file'` 노드의 파일 경로와 subpath를 안전하게 리다이렉트합니다.
 */
export function planCanvasBacklinkRedirect(
	filePath: string,
	rawContent: string,
	secondaryPath: string,
	keepPath: string,
	opts: {
		targetHeadings: ReadonlySet<string>;
		targetBlockIds: ReadonlySet<string>;
	},
): BacklinkRedirectPlan {
	const anchors: NoteAnchors = {
		headings: new Set(opts.targetHeadings),
		blockIds: new Set(opts.targetBlockIds),
	};
	const normSecondary = normalizePath(secondaryPath);
	const normKeep = normalizePath(keepPath);
	const lostSubpaths: string[] = [];

	let parsed: { nodes?: unknown[]; [key: string]: unknown };
	try {
		parsed = JSON.parse(rawContent) as { nodes?: unknown[]; [key: string]: unknown };
	} catch {
		return {
			path: filePath,
			isCanvas: true,
			originalContent: rawContent,
			updatedContent: rawContent,
			replacedCount: 0,
			hasEmbed: false,
			lostSubpaths: [],
			staleCacheSkipped: false,
		};
	}

	if (!Array.isArray(parsed.nodes)) {
		return {
			path: filePath,
			isCanvas: true,
			originalContent: rawContent,
			updatedContent: rawContent,
			replacedCount: 0,
			hasEmbed: false,
			lostSubpaths: [],
			staleCacheSkipped: false,
		};
	}

	let replacedCount = 0;
	for (const node of parsed.nodes) {
		if (typeof node !== 'object' || node === null) continue;
		const rec = node as Record<string, unknown>;
		if (
			rec.type === 'file' &&
			typeof rec.file === 'string' &&
			normalizePath(rec.file) === normSecondary
		) {
			rec.file = normKeep;
			replacedCount++;
			if (typeof rec.subpath === 'string' && rec.subpath.startsWith('#')) {
				if (!isSubpathPresentInAnchors(rec.subpath, anchors)) {
					lostSubpaths.push(rec.subpath);
					delete rec.subpath;
				}
			}
		}
	}

	if (replacedCount === 0) {
		return {
			path: filePath,
			isCanvas: true,
			originalContent: rawContent,
			updatedContent: rawContent,
			replacedCount: 0,
			hasEmbed: false,
			lostSubpaths: [],
			staleCacheSkipped: false,
		};
	}

	return {
		path: filePath,
		isCanvas: true,
		originalContent: rawContent,
		updatedContent: JSON.stringify(parsed, null, '\t'),
		replacedCount,
		hasEmbed: false,
		lostSubpaths,
		staleCacheSkipped: false,
	};
}

function normalizeTargetCompareKey(raw: string): string {
	return normalizePath(raw.trim()).replace(/\.md$/i, '').toLowerCase();
}

/**
 * 병합된 노트 본문에서 유지 노트(A)와 흡수 노트(B) 자신을 가리키는 자기 링크를 일반 텍스트로 정리합니다.
 * 펜스 코드블록과 인라인 코드는 건드리지 않습니다.
 */
export function stripSelfLinksInMergedNote(
	body: string,
	keepFile: TFile,
	secondaryFile: TFile,
): string {
	if (!body) return body;

	const selfKeys = new Set<string>([
		normalizeTargetCompareKey(keepFile.basename),
		normalizeTargetCompareKey(keepFile.path),
		normalizeTargetCompareKey(secondaryFile.basename),
		normalizeTargetCompareKey(secondaryFile.path),
	]);

	const lineEnding = body.includes('\r\n') ? '\r\n' : '\n';
	const lines = body.split(/\r?\n/);
	let fenceChar: '`' | '~' | null = null;
	let fenceLen = 0;

	const wikiSelfPattern = /(!?)\[\[([^\]|#\n]+)(?:#[^\]|\n]+)?(?:\|([^\]\n]+))?\]\]/g;
	const mdSelfPattern = /(!?)\[([^\]]+)\]\(([^)\s]+)\)/g;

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
		if (fenceChar) return line;

		const segments = line.split(/(`+[^`]*`+)/g);
		return segments
			.map((seg, idx) => {
				if (idx % 2 === 1 && seg.startsWith('`')) {
					return seg;
				}
				let next = seg.replace(
					wikiSelfPattern,
					(full: string, bang: string, rawTarget: string, alias: string | undefined) => {
						const key = normalizeTargetCompareKey(rawTarget);
						if (!selfKeys.has(key)) return full;
						if (alias && alias.trim().length > 0) {
							return alias.trim();
						}
						const cleanTarget = rawTarget.trim().replace(/\.md$/i, '');
						const baseName = cleanTarget.split('/').pop() ?? cleanTarget;
						return bang ? baseName : baseName;
					},
				);
				next = next.replace(
					mdSelfPattern,
					(full: string, _bang: string, label: string, url: string) => {
						let decodedUrl = url;
						try {
							decodedUrl = decodeURIComponent(url);
						} catch {
							// 디코딩 실패 시 원문 유지
						}
						const cleanUrl = decodedUrl.split('#')[0] ?? decodedUrl;
						const key = normalizeTargetCompareKey(cleanUrl);
						if (!selfKeys.has(key)) return full;
						return label.trim();
					},
				);
				return next;
			})
			.join('');
	});

	return processed.join(lineEnding);
}
