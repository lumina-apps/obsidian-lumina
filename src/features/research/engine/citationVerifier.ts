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

/** 단일 `[E1]` 또는 묶음 `[E1, E2]` / `[E1; E2]` 인용 토큰 매칭 정규식 */
const EVIDENCE_GROUP_REGEX = /\[(\s*E\d+(?:\s*[,;]\s*E\d+)*\s*)\]/g;
const EVIDENCE_SINGLE_REGEX = /E(\d+)/g;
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
 * 볼트 근거 위키링크를 생성합니다. 동명 노트가 존재하면 `[[경로|제목]]`으로 구분합니다.
 */
function formatVaultWikilink(
	item: ResearchEvidenceItem,
	duplicateBasenames: ReadonlySet<string>,
): string {
	const basename = normalizeNoteBasename(item);
	if (duplicateBasenames.has(basename.toLowerCase()) && item.path) {
		const cleanPath = normalizePath(item.path).replace(/\.md$/i, '').replace(/[[\]|]/g, '');
		if (cleanPath && cleanPath.toLowerCase() !== basename.toLowerCase()) {
			return `[[${cleanPath}|${basename}]]`;
		}
	}
	return `[[${basename}]]`;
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
	for (const item of selectedEvidence) {
		evidenceById.set(item.id, item);
	}
	const duplicateBasenames = findDuplicateVaultBasenames(selectedEvidence);

	const usedSet = new Set<string>();
	const hallucinatedSet = new Set<string>();
	const webCitationNumbers: Record<string, number> = {};
	let nextWebNum = 1;

	const replaceCitationGroup = (_match: string, groupContent: string): string => {
		const formattedTokens: Array<{ type: 'vault' | 'web'; text: string }> = [];
		const seenInGroup = new Set<string>();
		let tokenMatch: RegExpExecArray | null;
		EVIDENCE_SINGLE_REGEX.lastIndex = 0;

		while ((tokenMatch = EVIDENCE_SINGLE_REGEX.exec(groupContent)) !== null) {
			const id = `E${tokenMatch[1]}`;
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
					text: formatVaultWikilink(item, duplicateBasenames),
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

	const lineEnding = rawMarkdown.includes('\r\n') ? '\r\n' : '\n';
	const lines = rawMarkdown.split(/\r?\n/);
	let activeFenceChar: string | null = null;
	let activeFenceLen = 0;

	const processedLines = lines.map((line) => {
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
