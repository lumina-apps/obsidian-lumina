/**
 * citationVerifier.ts
 *
 * 보고서 본문 내 `[Ek]` 인라인 인용을 전수 검증합니다.
 * - 존재하지 않는 환각 ID는 제거하고 기록합니다.
 * - 볼트 출처는 `[[노트명]]` 위키링크로, 웹 출처는 등장 순서대로 `[1]`, `[2]` 번호로 치환합니다.
 * - 실제 인용된 출처만으로 `## References` 섹션을 생성합니다.
 */

import { normalizePath } from 'obsidian';
import type { ResearchEvidenceItem } from '../../../shared/types/research.types';
import { resolveResearchHeadingLabels } from '../writer/researchHeadingLabels';

/** 인용 검증 및 참고문헌 언어 옵션 */
export interface CitationFormatOptions {
	/** 보고서 언어 설정 (`'auto'` 또는 미지정 시 UI 언어 `t()` 사용) */
	responseLanguage?: string;
}

/** 인용 검증 결과 */
export interface CitationVerificationResult {
	/** 인용 치환 및 환각 제거가 완료된 마크다운 본문 */
	verifiedMarkdown: string;
	/** 실제 인용된 근거 ID 목록 */
	usedEvidenceIds: string[];
	/** 수집됐으나 본문에서 인용되지 않은 근거 ID 목록 */
	unusedEvidenceIds: string[];
	/** 환각으로 제거된 존재하지 않는 ID 목록 */
	strippedHallucinatedIds: string[];
	/** 웹 출처 E-id → 출력 인용 번호(1-based) 맵 */
	webCitationNumbers: Record<string, number>;
	/** 자동 조립된 `## References` 마크다운 */
	referencesMarkdown: string;
}

/** 단일 `[E1]`, 대소문자 무관 `[e1]`, 범위 `[E1-E3]`/`[E1–E3]` 및 묶음 `[E1, e2-e4]` 인용 토큰 매칭 정규식 */
const EVIDENCE_GROUP_REGEX =
	/\[(\s*[Ee]\d+(?:\s*[-–]\s*[Ee]?\d+)?(?:\s*[,;]\s*[Ee]\d+(?:\s*[-–]\s*[Ee]?\d+)?)*\s*)\]/g;
const EVIDENCE_TOKEN_OR_RANGE_REGEX = /[Ee](\d+)(?:\s*[-–]\s*[Ee]?(\d+))?/g;
/** 비정상적으로 큰 범위(`[E1-E99999]`)로 인한 루프 폭증을 막는 명시적 확장 상한 */
const MAX_EXPLICIT_RANGE_SPAN = 20;
const FENCE_OPEN_REGEX = /^([ \t]*)(`{3,}|~{3,})/;
const REMOVED_SENTINEL = '\uE000';
const CODE_SPAN_OPEN = '\uE001';
const CODE_SPAN_CLOSE = '\uE002';

function normalizeNoteBasename(item: ResearchEvidenceItem): string {
	const raw = item.title.trim() || item.path?.split('/').pop() || item.id;
	return raw.replace(/\.md$/i, '').replace(/[[\]|]/g, '');
}

/**
 * 볼트 근거 목록에서 대소문자 무시 기준으로 중복되는 노트 파일명 집합을 계산합니다.
 */
function findDuplicateVaultBasenames(items: readonly ResearchEvidenceItem[]): Set<string> {
	const counts = new Map<string, number>();
	for (const item of items) {
		if (item.sourceType !== 'vault') continue;
		const key = normalizeNoteBasename(item).toLowerCase();
		counts.set(key, (counts.get(key) ?? 0) + 1);
	}
	const duplicates = new Set<string>();
	for (const [key, count] of counts.entries()) {
		if (count > 1) {
			duplicates.add(key);
		}
	}
	return duplicates;
}

/**
 * 볼트 근거 위키링크를 생성합니다. 동명 노트가 존재하면 `[[경로|제목]]`으로 구분하며,
 * 마크다운 표 내부에서는 열 구분자 충돌을 막기 위해 파이프를 `\|`로 이스케이프합니다.
 */
function formatVaultWikilink(
	item: ResearchEvidenceItem,
	duplicateBasenames: ReadonlySet<string>,
	escapePipe: boolean = false,
): string {
	const basename = normalizeNoteBasename(item);
	if (duplicateBasenames.has(basename.toLowerCase()) && item.path) {
		const cleanPath = normalizePath(item.path).replace(/\.md$/i, '').replace(/[[\]|]/g, '');
		if (cleanPath && cleanPath.toLowerCase() !== basename.toLowerCase()) {
			const sep = escapePipe ? '\\|' : '|';
			return `[[${cleanPath}${sep}${basename}]]`;
		}
	}
	return `[[${basename}]]`;
}

/**
 * 마크다운 표의 구분선 행(`| --- | --- |`, 인용 블록 `>` 접두 포함) 여부를 판정합니다.
 * 파이프(`|`)를 반드시 요구해 일반 수평선(`---`)이나 setext 제목 구분선과의 오탐을 방지합니다.
 */
function isTableDelimiterRow(line: string): boolean {
	const stripped = line.replace(/^\s*(?:>\s*)*/, '');
	if (!stripped.includes('|')) return false;
	return /^\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/.test(stripped);
}

/**
 * 펜스 코드블록을 제외한 마크다운 표(헤더·구분선·데이터 행)의 줄 인덱스를 수집합니다.
 */
function computeTableRowIndices(lines: readonly string[]): Set<number> {
	const tableRows = new Set<number>();
	let activeFenceChar: string | null = null;
	let activeFenceLen = 0;

	for (let i = 0; i < lines.length; i++) {
		const line = lines[i];
		if (activeFenceChar !== null) {
			if (isClosingFenceLine(line, activeFenceChar, activeFenceLen)) {
				activeFenceChar = null;
				activeFenceLen = 0;
			}
			continue;
		}
		const fenceMatch = line.match(FENCE_OPEN_REGEX);
		if (fenceMatch) {
			activeFenceChar = fenceMatch[2][0];
			activeFenceLen = fenceMatch[2].length;
			continue;
		}
		if (
			i + 1 < lines.length &&
			line.includes('|') &&
			!FENCE_OPEN_REGEX.test(lines[i + 1]) &&
			isTableDelimiterRow(lines[i + 1])
		) {
			tableRows.add(i);
			tableRows.add(i + 1);
			let j = i + 2;
			while (j < lines.length) {
				const row = lines[j];
				if (!row.trim() || !row.includes('|') || FENCE_OPEN_REGEX.test(row)) {
					break;
				}
				tableRows.add(j);
				j++;
			}
			i = j - 1;
		}
	}
	return tableRows;
}

/**
 * 줄 내부의 인라인 코드 스팬(`` `...` ``)을 임시 플레이스홀더로 분리해 보호합니다.
 */
function maskInlineCodeSpans(line: string): { masked: string; spans: string[] } {
	if (!line.includes('`')) {
		return { masked: line, spans: [] };
	}
	const spans: string[] = [];
	let masked = '';
	let i = 0;
	while (i < line.length) {
		if (line[i] === '`') {
			let tickEnd = i;
			while (tickEnd < line.length && line[tickEnd] === '`') {
				tickEnd++;
			}
			const tickLen = tickEnd - i;
			const fence = '`'.repeat(tickLen);
			const closeIdx = line.indexOf(fence, tickEnd);
			// 정확히 동일한 길이의 닫는 백틱 런을 탐색
			let foundClose = -1;
			let searchFrom = closeIdx;
			while (searchFrom !== -1) {
				let after = searchFrom + tickLen;
				while (after < line.length && line[after] === '`') {
					after++;
				}
				if (after - searchFrom === tickLen) {
					foundClose = searchFrom;
					break;
				}
				searchFrom = line.indexOf(fence, after);
			}
			if (foundClose !== -1) {
				const codeSpan = line.slice(i, foundClose + tickLen);
				const idx = spans.length;
				spans.push(codeSpan);
				masked += `${CODE_SPAN_OPEN}${idx}${CODE_SPAN_CLOSE}`;
				i = foundClose + tickLen;
				continue;
			}
			masked += fence;
			i = tickEnd;
			continue;
		}
		masked += line[i];
		i++;
	}
	return { masked, spans };
}

function restoreInlineCodeSpans(text: string, spans: readonly string[]): string {
	if (spans.length === 0) return text;
	return text.replace(/\uE001(\d+)\uE002/g, (_match, idxStr: string) => {
		const idx = Number(idxStr);
		return spans[idx] ?? '';
	});
}

function isClosingFenceLine(line: string, fenceChar: string, fenceLen: number): boolean {
	const match = line.match(/^[ \t]*(`{3,}|~{3,})[ \t]*$/);
	if (!match) return false;
	const token = match[1];
	return token[0] === fenceChar && token.length >= fenceLen;
}

/**
 * 환각 토큰 제거 지점과 문장부호 앞 공백만 국소적으로 정리합니다.
 * (줄 시작 들여쓰기·중첩 리스트·코드블록·강제 줄바꿈 공백은 보존)
 */
function cleanupLineSpacing(body: string, hadSentinel: boolean): string {
	let result = body;
	if (hadSentinel) {
		result = result
			.replace(/[ \t]*\uE000[ \t]*([.,;:!?])/g, '$1')
			.replace(/([ \t])\uE000[ \t]+/g, '$1')
			.replace(/[ \t]+\uE000(?=$)/g, '')
			.replace(/\uE000[ \t]+/g, '')
			.replace(/\uE000/g, '');
	}
	return result.replace(/[ \t]+([.,;:!?])/g, '$1');
}

/**
 * 본문의 `[Ek]` 및 `[E1, E2]` 묶음 인용을 검증하고 볼트 위키링크 / 웹 번호로 일괄 변환합니다.
 * 펜스 코드블록·인라인 코드·들여쓰기는 손상시키지 않고 보존합니다.
 */
export function verifyAndFormatCitations(
	rawMarkdown: string,
	selectedEvidence: readonly ResearchEvidenceItem[],
	options?: CitationFormatOptions,
): CitationVerificationResult {
	const evidenceById = new Map<string, ResearchEvidenceItem>();
	let maxValidEvidenceNum = 0;
	for (const item of selectedEvidence) {
		evidenceById.set(item.id, item);
		const numMatch = item.id.match(/^E(\d+)$/);
		if (numMatch) {
			const n = Number(numMatch[1]);
			if (n > maxValidEvidenceNum) maxValidEvidenceNum = n;
		}
	}
	const duplicateBasenames = findDuplicateVaultBasenames(selectedEvidence);

	const usedSet = new Set<string>();
	const hallucinatedSet = new Set<string>();
	const webCitationNumbers: Record<string, number> = {};
	let nextWebNum = 1;

	const lineEnding = rawMarkdown.includes('\r\n') ? '\r\n' : '\n';
	const lines = rawMarkdown.split(/\r?\n/);
	const tableRowIndices = computeTableRowIndices(lines);
	// 현재 처리 중인 줄이 마크다운 표 내부인지 여부 (동명 노트 위키링크 파이프 이스케이프용)
	let inTableRow = false;

	const replaceCitationGroup = (_match: string, groupContent: string): string => {
		const formattedTokens: Array<{ type: 'vault' | 'web'; text: string }> = [];
		const seenInGroup = new Set<string>();
		let tokenMatch: RegExpExecArray | null;
		EVIDENCE_TOKEN_OR_RANGE_REGEX.lastIndex = 0;

		while ((tokenMatch = EVIDENCE_TOKEN_OR_RANGE_REGEX.exec(groupContent)) !== null) {
			const startNum = Number(tokenMatch[1]);
			const endStr = tokenMatch[2];
			const candidateIds: string[] = [];

			if (endStr === undefined) {
				candidateIds.push(`E${startNum}`);
			} else {
				const endNum = Number(endStr);
				if (endNum < startNum) {
					// 역순 범위([E5-E2])는 개별 끝점 ID로 안전 처리합니다.
					candidateIds.push(`E${startNum}`, `E${endNum}`);
				} else if (endNum - startNum <= MAX_EXPLICIT_RANGE_SPAN) {
					for (let n = startNum; n <= endNum; n++) {
						candidateIds.push(`E${n}`);
					}
				} else {
					// 초대형 비정상 범위([E1-E99999])는 유효 최대 번호까지만 확장하고 초과 끝점만 환각으로 기록합니다.
					const cappedEnd = Math.min(endNum, maxValidEvidenceNum);
					for (let n = startNum; n <= cappedEnd; n++) {
						candidateIds.push(`E${n}`);
					}
					candidateIds.push(`E${endNum}`);
				}
			}

			for (const id of candidateIds) {
				if (seenInGroup.has(id)) continue;
				seenInGroup.add(id);

				const item = evidenceById.get(id);
				if (!item) {
					hallucinatedSet.add(id);
					continue;
				}

				usedSet.add(id);
				if (item.sourceType === 'vault') {
					formattedTokens.push({
						type: 'vault',
						text: formatVaultWikilink(item, duplicateBasenames, inTableRow),
					});
				} else {
					if (webCitationNumbers[id] === undefined) {
						webCitationNumbers[id] = nextWebNum++;
					}
					formattedTokens.push({
						type: 'web',
						text: `[${webCitationNumbers[id]}]`,
					});
				}
			}
		}

		if (formattedTokens.length === 0) {
			return REMOVED_SENTINEL;
		}

		let combined = '';
		for (let i = 0; i < formattedTokens.length; i++) {
			const curr = formattedTokens[i];
			const prev = i > 0 ? formattedTokens[i - 1] : null;
			if (prev && !(prev.type === 'web' && curr.type === 'web')) {
				combined += ' ';
			}
			combined += curr.text;
		}
		return combined;
	};

	let activeFenceChar: string | null = null;
	let activeFenceLen = 0;

	const processedLines = lines.map((line, index) => {
		if (activeFenceChar !== null) {
			if (isClosingFenceLine(line, activeFenceChar, activeFenceLen)) {
				activeFenceChar = null;
				activeFenceLen = 0;
			}
			return line;
		}

		const fenceMatch = line.match(FENCE_OPEN_REGEX);
		if (fenceMatch) {
			activeFenceChar = fenceMatch[2][0];
			activeFenceLen = fenceMatch[2].length;
			return line;
		}

		const indentMatch = line.match(/^([ \t]*)(.*)$/);
		const indent = indentMatch ? indentMatch[1] : '';
		const body = indentMatch ? indentMatch[2] : line;
		if (!body) return indent;

		const { masked, spans } = maskInlineCodeSpans(body);
		inTableRow = tableRowIndices.has(index);
		const replacedBody = masked.replace(EVIDENCE_GROUP_REGEX, replaceCitationGroup);
		const hadSentinel = replacedBody.includes(REMOVED_SENTINEL);
		const cleanedBody =
			replacedBody !== masked || hadSentinel
				? cleanupLineSpacing(replacedBody, hadSentinel)
				: replacedBody;
		return `${indent}${restoreInlineCodeSpans(cleanedBody, spans)}`;
	});

	// 문서 앞뒤 빈 줄만 제거해 첫 줄 들여쓰기 및 줄 끝 마크다운 강제 줄바꿈을 보존
	const verifiedMarkdown = processedLines
		.join(lineEnding)
		.replace(/^(?:[ \t]*\r?\n)+|(?:\r?\n[ \t]*)+$/g, '');

	const usedEvidenceIds = selectedEvidence
		.map((item) => item.id)
		.filter((id) => usedSet.has(id));
	const unusedEvidenceIds = selectedEvidence
		.map((item) => item.id)
		.filter((id) => !usedSet.has(id));

	const usedItems = usedEvidenceIds
		.map((id) => evidenceById.get(id))
		.filter((item): item is ResearchEvidenceItem => item !== undefined);

	const referencesMarkdown = buildReferencesSection(
		usedItems,
		webCitationNumbers,
		options,
		duplicateBasenames,
	);

	return {
		verifiedMarkdown,
		usedEvidenceIds,
		unusedEvidenceIds,
		strippedHallucinatedIds: Array.from(hallucinatedSet),
		webCitationNumbers,
		referencesMarkdown,
	};
}

/**
 * 실제 인용된 볼트 노트와 웹 출처를 구분해 `## References` 마크다운을 조립합니다.
 */
export function buildReferencesSection(
	usedEvidence: readonly ResearchEvidenceItem[],
	webCitationNumbers: Record<string, number>,
	options?: CitationFormatOptions,
	duplicateBasenames?: ReadonlySet<string>,
): string {
	const vaultItems = usedEvidence.filter((item) => item.sourceType === 'vault');
	const webItems = usedEvidence
		.filter((item) => item.sourceType === 'web')
		.sort((a, b) => (webCitationNumbers[a.id] ?? 999) - (webCitationNumbers[b.id] ?? 999));

	if (vaultItems.length === 0 && webItems.length === 0) {
		return '';
	}

	const resolvedDuplicates = duplicateBasenames ?? findDuplicateVaultBasenames(vaultItems);
	const labels = resolveResearchHeadingLabels(options?.responseLanguage);
	const sections: string[] = [`## ${labels.references}`];
	if (vaultItems.length > 0) {
		sections.push(`### ${labels.vaultNotes}`);
		for (const item of vaultItems) {
			sections.push(`- ${formatVaultWikilink(item, resolvedDuplicates)}`);
		}
	}
	if (webItems.length > 0) {
		sections.push(`### ${labels.webSources}`);
		for (const item of webItems) {
			const num = webCitationNumbers[item.id] ?? 0;
			const safeTitle = item.title.replace(/[[\]]/g, '').trim() || item.url || item.id;
			const domainSuffix = item.domain ? ` — ${item.domain}` : '';
			if (item.url) {
				sections.push(`${num}. [${safeTitle}](${item.url})${domainSuffix}`);
			} else {
				sections.push(`${num}. ${safeTitle}${domainSuffix}`);
			}
		}
	}

	return sections.join('\n');
}

/** 수동 편집 후 본문에 남은 인용 기준으로 재집계한 결과 */
export interface ReconcileEditedDraftCitationsResult {
	/** 본문에 남아 있는 근거 ID 목록 */
	usedEvidenceIds: string[];
	/** 수집되었으나 본문에 남아 있지 않은 근거 ID 목록 */
	unusedEvidenceIds: string[];
	/** 본문 인용 기준으로 재생성된 `## References` 마크다운 */
	referencesMarkdown: string;
}

const WIKILINK_REGEX = /\[\[([^\r\n]+?)\]\]/g;
const WEB_CITATION_NUM_REGEX = /\[(\d+)\](?![(:])/g;

/**
 * 수동 편집된 보고서 본문에서 실제 남아 있는 볼트 위키링크와 웹 인용 번호를 스캔해
 * `usedEvidenceIds`·`unusedEvidenceIds`·`referencesMarkdown`을 재집계합니다.
 * 기존 `webCitationNumbers` 번호 매핑은 유지해 본문 인용 번호가 어긋나지 않도록 보호합니다.
 */
export function reconcileEditedDraftCitations(params: {
	bodyMarkdown: string;
	evidence: readonly ResearchEvidenceItem[];
	webCitationNumbers?: Record<string, number>;
	prevUsedEvidenceIds?: readonly string[];
	options?: CitationFormatOptions;
}): ReconcileEditedDraftCitationsResult {
	const evidenceById = new Map<string, ResearchEvidenceItem>();
	const vaultByPath = new Map<string, ResearchEvidenceItem>();
	const vaultByBasename = new Map<string, ResearchEvidenceItem[]>();

	for (const item of params.evidence) {
		evidenceById.set(item.id, item);
		if (item.sourceType !== 'vault') continue;
		if (item.path) {
			const pathKey = normalizePath(item.path).replace(/\.md$/i, '').toLowerCase();
			if (pathKey) vaultByPath.set(pathKey, item);
		}
		const baseKey = normalizeNoteBasename(item).toLowerCase();
		const list = vaultByBasename.get(baseKey);
		if (list) {
			list.push(item);
		} else {
			vaultByBasename.set(baseKey, [item]);
		}
	}

	const numToWebId = new Map<number, string>();
	for (const [id, num] of Object.entries(params.webCitationNumbers ?? {})) {
		numToWebId.set(num, id);
	}

	const duplicateBasenames = findDuplicateVaultBasenames(params.evidence);
	const prevUsedSet = new Set(params.prevUsedEvidenceIds ?? []);
	const usedSet = new Set<string>();

	const lines = params.bodyMarkdown.split(/\r?\n/);
	let activeFenceChar: string | null = null;
	let activeFenceLen = 0;

	for (const line of lines) {
		if (activeFenceChar !== null) {
			if (isClosingFenceLine(line, activeFenceChar, activeFenceLen)) {
				activeFenceChar = null;
				activeFenceLen = 0;
			}
			continue;
		}
		const fenceMatch = line.match(FENCE_OPEN_REGEX);
		if (fenceMatch) {
			activeFenceChar = fenceMatch[2][0];
			activeFenceLen = fenceMatch[2].length;
			continue;
		}

		const { masked } = maskInlineCodeSpans(line);

		// 위키링크 내부 `[1]` 오탐을 막기 위해 먼저 위키링크를 스캔·마스킹합니다.
		WIKILINK_REGEX.lastIndex = 0;
		const withoutWikilinks = masked.replace(WIKILINK_REGEX, (_match, rawInner: string) => {
			const rawTarget = rawInner.split(/\\?\|/, 1)[0].split('#', 1)[0].trim();
			if (!rawTarget) return ' ';
			const normTarget = normalizePath(rawTarget).replace(/\.md$/i, '').toLowerCase();
			const byPath = vaultByPath.get(normTarget);
			if (byPath) {
				usedSet.add(byPath.id);
				return ' ';
			}
			if (!normTarget.includes('/')) {
				const candidates = vaultByBasename.get(normTarget) ?? [];
				if (candidates.length === 1) {
					usedSet.add(candidates[0].id);
				} else if (candidates.length > 1) {
					// 동명 노트에서 경로 없이 제목만 적힌 경우 직전 사용 내역으로 유일하게 특정될 때만 인정
					const prevMatches = candidates.filter((c) => prevUsedSet.has(c.id));
					if (prevMatches.length === 1) {
						usedSet.add(prevMatches[0].id);
					}
				}
			}
			return ' ';
		});

		WEB_CITATION_NUM_REGEX.lastIndex = 0;
		let webMatch: RegExpExecArray | null;
		while ((webMatch = WEB_CITATION_NUM_REGEX.exec(withoutWikilinks)) !== null) {
			const webId = numToWebId.get(Number(webMatch[1]));
			if (webId && evidenceById.has(webId)) {
				usedSet.add(webId);
			}
		}
	}

	const usedEvidenceIds = params.evidence
		.map((item) => item.id)
		.filter((id) => usedSet.has(id));
	const unusedEvidenceIds = params.evidence
		.map((item) => item.id)
		.filter((id) => !usedSet.has(id));
	const usedItems = usedEvidenceIds
		.map((id) => evidenceById.get(id))
		.filter((item): item is ResearchEvidenceItem => item !== undefined);

	const referencesMarkdown = buildReferencesSection(
		usedItems,
		params.webCitationNumbers ?? {},
		params.options,
		duplicateBasenames,
	);

	return {
		usedEvidenceIds,
		unusedEvidenceIds,
		referencesMarkdown,
	};
}
