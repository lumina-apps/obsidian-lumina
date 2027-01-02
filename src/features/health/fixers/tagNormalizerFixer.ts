/**
 * tagNormalizerFixer.ts
 *
 * 파편화된 태그 표기를 대표 표기로 일괄 정규화하는 Pro 치유 엔진.
 * - 프론트매터 YAML(`tags:`)과 본문 인라인 `#태그` 동시 치환 및 중복 제거
 * - 펜스 코드블록(``` / ~~~)과 인라인 코드(`...`) 보호
 * - 변경 Diff 미리보기 생성 및 공용 스냅샷 히스토리 기록으로 원클릭 롤백 지원
 */

import { App, TFile } from 'obsidian';
import { addBatchHistoryEntry } from '../../../core/store/batchStore';
import { splitFrontmatterAndBody } from '../../../core/vault/vaultLlmHelper';
import type { BatchDiffLine, BatchSnapshotEntry } from '../../../shared/types/batch.types';
import type { TagFragmentGroup } from '../../../shared/types/health.types';
import { computeLineDiff } from '../../../shared/utils/lineDiff';
import { assertVaultHealthPro } from '../healthProGuard';
import { HealthPreviewStaleError, writePreviewsWithStaleCheck } from './previewApplyGuard';

import { generateUUID } from '../../../shared/utils/uuid';
export { HealthPreviewStaleError };

/** 태그 정규화 단일 파일 미리보기 */
export interface TagNormalizationFilePreview {
	path: string;
	beforeContent: string;
	afterContent: string;
	diffLines: BatchDiffLine[];
}

function escapeRegExp(str: string): string {
	return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function cleanTagName(raw: string): string {
	return raw.trim().replace(/^#+/, '').trim();
}

/**
 * YAML 값 문자열에서 따옴표/해시 기호를 벗기고 태그명을 비교해 치환 여부를 판단합니다.
 */
function replaceSingleYamlTagToken(
	token: string,
	variantSet: ReadonlySet<string>,
	targetTag: string,
): { replaced: string; normalizedLower: string } {
	const trimmed = token.trim();
	const quoteMatch = trimmed.match(/^(['"])(.*)\1$/);
	const quote = quoteMatch ? quoteMatch[1] : '';
	const inner = quoteMatch ? quoteMatch[2] : trimmed;
	const hasHash = inner.startsWith('#');
	const bare = cleanTagName(inner);

	if (variantSet.has(bare)) {
		const nextInner = `${hasHash ? '#' : ''}${targetTag}`;
		return {
			replaced: quote ? `${quote}${nextInner}${quote}` : nextInner,
			normalizedLower: targetTag.toLowerCase(),
		};
	}

	return {
		replaced: trimmed,
		normalizedLower: bare.toLowerCase(),
	};
}

/**
 * 스칼라 형태의 `tags:` / `tag:` 값(단일, 쉼표 구분, 공백 구분, 전체 따옴표 래핑)을 치환하고 중복을 제거합니다.
 */
function replaceScalarYamlTagsValue(
	rest: string,
	variantSet: ReadonlySet<string>,
	targetTag: string,
	seenLowerInFm: Set<string>,
): string {
	const outerQuoteMatch = rest.match(/^(['"])(.*)\1$/);
	const hasOuterWrapper = Boolean(outerQuoteMatch && !outerQuoteMatch[2].includes(outerQuoteMatch[1]));
	const outerQuote = hasOuterWrapper && outerQuoteMatch ? outerQuoteMatch[1] : '';
	const inner = hasOuterWrapper && outerQuoteMatch ? outerQuoteMatch[2] : rest;

	const hasComma = inner.includes(',');
	const hasWhitespace = /\s/.test(inner.trim());
	if (!hasComma && !hasWhitespace) {
		const { replaced, normalizedLower } = replaceSingleYamlTagToken(
			rest,
			variantSet,
			targetTag,
		);
		if (normalizedLower) {
			seenLowerInFm.add(normalizedLower);
		}
		return replaced;
	}

	const rawTokens = hasComma
		? inner
				.split(',')
				.map((s) => s.trim())
				.filter((s) => s.length > 0)
		: inner
				.trim()
				.split(/\s+/)
				.filter((s) => s.length > 0);

	const nextTokens: string[] = [];
	for (const token of rawTokens) {
		const { replaced, normalizedLower } = replaceSingleYamlTagToken(
			token,
			variantSet,
			targetTag,
		);
		if (normalizedLower) {
			if (seenLowerInFm.has(normalizedLower)) continue;
			seenLowerInFm.add(normalizedLower);
		}
		nextTokens.push(replaced);
	}

	const joined = nextTokens.join(hasComma ? ', ' : ' ');
	return outerQuote ? `${outerQuote}${joined}${outerQuote}` : joined;
}

/**
 * 선행 YAML 프론트매터 블록 내 `tags:` / `tag:` 필드의 태그들을 대표 태그로 치환합니다.
 */
function replaceTagsInFrontmatterBlock(
	frontmatterBlock: string,
	variantSet: ReadonlySet<string>,
	targetTag: string,
): string {
	if (!frontmatterBlock) return '';

	const lines = frontmatterBlock.split(/\r?\n/);
	const lineEnding = frontmatterBlock.includes('\r\n') ? '\r\n' : '\n';
	const result: string[] = [];
	let inTagsBlock = false;
	const seenLowerInFm = new Set<string>();

	for (let i = 0; i < lines.length; i++) {
		const line = lines[i];

		// 닫는 --- 경계
		if (i > 0 && /^---\s*$/.test(line)) {
			inTagsBlock = false;
			result.push(line);
			continue;
		}

		// tags: 또는 tag: 키 시작 감지
		const keyMatch = line.match(/^(\s*tags?\s*:\s*)(.*)$/i);
		if (keyMatch) {
			const prefix = keyMatch[1];
			const rest = keyMatch[2].trim();
			seenLowerInFm.clear();

			if (!rest) {
				inTagsBlock = true;
				result.push(line);
				continue;
			}

			inTagsBlock = false;

			// 인라인 배열 형태: tags: [AI, meeting_note]
			const arrayMatch = rest.match(/^\[(.*)\]$/);
			if (arrayMatch) {
				const rawItems = arrayMatch[1]
					.split(',')
					.map((s) => s.trim())
					.filter((s) => s.length > 0);
				const nextItems: string[] = [];
				for (const item of rawItems) {
					const { replaced, normalizedLower } = replaceSingleYamlTagToken(
						item,
						variantSet,
						targetTag,
					);
					if (normalizedLower && !seenLowerInFm.has(normalizedLower)) {
						seenLowerInFm.add(normalizedLower);
						nextItems.push(replaced);
					}
				}
				result.push(`${prefix}[${nextItems.join(', ')}]`);
				continue;
			}

			// 스칼라 형태: 단일(tags: AI) 또는 쉼표/공백 구분(tags: AI, research / tags: AI research)
			const replacedScalar = replaceScalarYamlTagsValue(
				rest,
				variantSet,
				targetTag,
				seenLowerInFm,
			);
			result.push(`${prefix}${replacedScalar}`);
			continue;
		}

		if (inTagsBlock) {
			const listMatch = line.match(/^(\s*-\s+)(.+)$/);
			if (listMatch) {
				const bulletPrefix = listMatch[1];
				const itemValue = listMatch[2];
				const { replaced, normalizedLower } = replaceSingleYamlTagToken(
					itemValue,
					variantSet,
					targetTag,
				);
				if (normalizedLower) {
					if (seenLowerInFm.has(normalizedLower)) {
						// 치환 결과 동일 프론트매터 내 중복 항목이 된 경우 제거
						continue;
					}
					seenLowerInFm.add(normalizedLower);
				}
				result.push(`${bulletPrefix}${replaced}`);
				continue;
			}
			// 다른 YAML 키 또는 빈 줄이면 tags 블록 종료
			if (/^\S/.test(line) || /^[a-zA-Z0-9_-]+\s*:/.test(line.trim())) {
				inTagsBlock = false;
			}
		}

		result.push(line);
	}

	return result.join(lineEnding);
}

/**
 * 단일 라인에서 인라인 코드, 위키링크(`[[...]]`), 마크다운 링크(`[...](...)`)를
 * 치환 보호 세그먼트로 분리합니다.
 */
function splitProtectedInlineSegments(line: string): Array<{ text: string; protected: boolean }> {
	const segments: Array<{ text: string; protected: boolean }> = [];
	const len = line.length;
	let plainStart = 0;
	let i = 0;

	const flushPlain = (end: number) => {
		if (end > plainStart) {
			segments.push({ text: line.slice(plainStart, end), protected: false });
		}
	};

	const findWikiLinkEnd = (startIdx: number): number => {
		// startIdx는 '[[' 시작 위치
		const closeIdx = line.indexOf(']]', startIdx + 2);
		return closeIdx >= 0 ? closeIdx + 2 : -1;
	};

	const findMarkdownLinkEnd = (labelOpenIdx: number): number => {
		// labelOpenIdx는 '[' 시작 위치 (중첩 대괄호 및 이스케이프 허용)
		let depth = 1;
		let p = labelOpenIdx + 1;
		while (p < len && depth > 0) {
			const ch = line[p];
			if (ch === '\\' && p + 1 < len) {
				p += 2;
				continue;
			}
			if (ch === '`') {
				let tickEnd = p;
				while (tickEnd < len && line[tickEnd] === '`') tickEnd++;
				const tickLen = tickEnd - p;
				const close = line.indexOf('`'.repeat(tickLen), tickEnd);
				if (close >= 0) {
					p = close + tickLen;
					continue;
				}
			}
			if (ch === '[') {
				depth++;
			} else if (ch === ']') {
				depth--;
				if (depth === 0) break;
			}
			p++;
		}
		if (depth !== 0 || p + 1 >= len || line[p + 1] !== '(') {
			return -1;
		}

		// '(' 이후 닫는 ')'까지 균형 괄호 및 <...> 목적지 지원
		let parenDepth = 1;
		let inAngle = false;
		let q = p + 2;
		while (q < len && parenDepth > 0) {
			const ch = line[q];
			if (ch === '\\' && q + 1 < len) {
				q += 2;
				continue;
			}
			if (inAngle) {
				if (ch === '>') inAngle = false;
			} else if (ch === '<') {
				inAngle = true;
			} else if (ch === '(') {
				parenDepth++;
			} else if (ch === ')') {
				parenDepth--;
				if (parenDepth === 0) {
					return q + 1;
				}
			}
			q++;
		}
		return -1;
	};

	while (i < len) {
		const ch = line[i];

		// 1. 인라인 코드 스팬 (`...`)
		if (ch === '`') {
			let tickEnd = i;
			while (tickEnd < len && line[tickEnd] === '`') tickEnd++;
			const ticks = line.slice(i, tickEnd);
			const closeIdx = line.indexOf(ticks, tickEnd);
			if (closeIdx >= 0) {
				const end = closeIdx + ticks.length;
				flushPlain(i);
				segments.push({ text: line.slice(i, end), protected: true });
				i = end;
				plainStart = end;
				continue;
			}
			i = tickEnd;
			continue;
		}

		// 2. 임베드 위키링크 (`![[...]]`) 또는 임베드 마크다운 링크 (`![...](...)`)
		if (ch === '!' && i + 1 < len && line[i + 1] === '[') {
			if (i + 2 < len && line[i + 2] === '[') {
				const end = findWikiLinkEnd(i + 1);
				if (end >= 0) {
					flushPlain(i);
					segments.push({ text: line.slice(i, end), protected: true });
					i = end;
					plainStart = end;
					continue;
				}
			} else {
				const end = findMarkdownLinkEnd(i + 1);
				if (end >= 0) {
					flushPlain(i);
					segments.push({ text: line.slice(i, end), protected: true });
					i = end;
					plainStart = end;
					continue;
				}
			}
		}

		// 3. 위키링크 (`[[...]]`) 또는 마크다운 링크 (`[...](...)`)
		if (ch === '[') {
			if (i + 1 < len && line[i + 1] === '[') {
				const end = findWikiLinkEnd(i);
				if (end >= 0) {
					flushPlain(i);
					segments.push({ text: line.slice(i, end), protected: true });
					i = end;
					plainStart = end;
					continue;
				}
			} else {
				const end = findMarkdownLinkEnd(i);
				if (end >= 0) {
					flushPlain(i);
					segments.push({ text: line.slice(i, end), protected: true });
					i = end;
					plainStart = end;
					continue;
				}
			}
		}

		i++;
	}

	flushPlain(len);
	return segments;
}

/**
 * 코드블록·인라인 코드·마크다운/위키링크를 제외한 일반 마크다운 본문에서 `#태그`를 치환합니다.
 */
function replaceInlineTagsOutsideCode(
	body: string,
	variantsToReplace: readonly string[],
	targetTag: string,
): string {
	if (!body || variantsToReplace.length === 0) return body;

	// 긴 태그명 우선 매칭해 부분 접두사 충돌 방지
	const sorted = [...variantsToReplace].sort((a, b) => b.length - a.length);
	const alternation = sorted.map(escapeRegExp).join('|');
	const tagPattern = new RegExp(
		`(^|[\\s(\\[{,>])#(?:${alternation})(?=$|[^\\p{L}\\p{N}_/-])`,
		'gmu',
	);

	const lines = body.split('\n');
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

		// 인라인 코드·위키링크·마크다운 링크 내부의 `#` 앵커는 치환에서 제외
		return splitProtectedInlineSegments(line)
			.map((seg) => {
				if (seg.protected) {
					return seg.text;
				}
				return seg.text.replace(tagPattern, (_full, prefix: string) => `${prefix}#${targetTag}`);
			})
			.join('');
	});

	return processed.join('\n');
}

/**
 * 마크다운 전체 텍스트에서 변형 태그 목록을 대표 태그(`targetTag`)로 일괄 치환합니다.
 */
export function replaceTagsInMarkdown(
	rawContent: string,
	variantTags: readonly string[],
	rawTargetTag: string,
): string {
	const targetTag = cleanTagName(rawTargetTag);
	if (!targetTag) return rawContent;

	const variants = Array.from(
		new Set(variantTags.map(cleanTagName).filter((t) => t.length > 0 && t !== targetTag)),
	);
	if (variants.length === 0) return rawContent;

	const variantSet = new Set(variants);
	const { frontmatterBlock, body } = splitFrontmatterAndBody(rawContent);

	const nextFm = replaceTagsInFrontmatterBlock(frontmatterBlock, variantSet, targetTag);
	const nextBody = replaceInlineTagsOutsideCode(body, variants, targetTag);

	return `${nextFm}${nextBody}`;
}

/**
 * 파편화된 태그 그룹의 영향받는 파일들을 읽어 변경 Diff 미리보기를 생성합니다.
 */
export async function previewTagNormalization(
	app: App,
	group: TagFragmentGroup,
	targetTag: string,
): Promise<TagNormalizationFilePreview[]> {
	const cleanTarget = cleanTagName(targetTag);
	if (!cleanTarget) return [];

	const variantTags = group.variants.map((v) => v.tag);
	const previews: TagNormalizationFilePreview[] = [];

	for (const filePath of group.affectedFiles) {
		const abstractFile = app.vault.getAbstractFileByPath(filePath);
		if (!(abstractFile instanceof TFile)) continue;

		const beforeContent = await app.vault.read(abstractFile);
		const afterContent = replaceTagsInMarkdown(beforeContent, variantTags, cleanTarget);
		if (beforeContent === afterContent) continue;

		previews.push({
			path: filePath,
			beforeContent,
			afterContent,
			diffLines: computeLineDiff(beforeContent, afterContent),
		});
	}

	return previews;
}

/**
 * 태그 정규화 미리보기를 볼트에 일괄 반영하고 공용 롤백 히스토리에 스냅샷을 저장합니다.
 * - 미리보기 이후 외부에서 수정된 파일이 있으면 적용을 중단하고 `HealthPreviewStaleError`를 던집니다.
 */
export async function applyTagNormalization(
	app: App,
	previews: readonly TagNormalizationFilePreview[],
	actionLabel: string,
): Promise<{ modifiedCount: number; snapshots: BatchSnapshotEntry[] }> {
	assertVaultHealthPro();
	const { snapshots, stalePaths } = await writePreviewsWithStaleCheck(app, previews);

	if (snapshots.length > 0) {
		addBatchHistoryEntry({
			id: generateUUID(),
			timestamp: Date.now(),
			recipeId: 'frontmatter',
			appliedCount: snapshots.length,
			rolledBack: false,
			snapshots,
			source: 'health',
			actionLabel,
		});
	}

	if (stalePaths.length > 0) {
		throw new HealthPreviewStaleError(stalePaths);
	}

	return { modifiedCount: snapshots.length, snapshots };
}
