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
 * 코드블록·인라인 코드를 제외한 일반 마크다운 본문에서 `#태그`를 치환합니다.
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

		// 인라인 코드 스팬(`...`)을 분리해 코드 내부는 건드리지 않음
		const segments = line.split(/(`+[^`]*`+)/g);
		return segments
			.map((seg, idx) => {
				if (idx % 2 === 1 && seg.startsWith('`')) {
					return seg;
				}
				return seg.replace(tagPattern, (_full, prefix: string) => `${prefix}#${targetTag}`);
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
 */
export async function applyTagNormalization(
	app: App,
	previews: readonly TagNormalizationFilePreview[],
	actionLabel: string,
): Promise<{ modifiedCount: number; snapshots: BatchSnapshotEntry[] }> {
	assertVaultHealthPro();
	const snapshots: BatchSnapshotEntry[] = [];

	for (const preview of previews) {
		const file = app.vault.getAbstractFileByPath(preview.path);
		if (!(file instanceof TFile)) continue;

		const originalRawContent = await app.vault.read(file);
		if (originalRawContent === preview.afterContent) continue;

		await app.vault.modify(file, preview.afterContent);
		snapshots.push({
			path: file.path,
			originalRawContent,
		});
	}

	if (snapshots.length > 0) {
		addBatchHistoryEntry({
			id: crypto.randomUUID(),
			timestamp: Date.now(),
			recipeId: 'frontmatter',
			appliedCount: snapshots.length,
			rolledBack: false,
			snapshots,
			source: 'health',
			actionLabel,
		});
	}

	return { modifiedCount: snapshots.length, snapshots };
}
