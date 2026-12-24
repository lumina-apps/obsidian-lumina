/**
 * citationVerifier.ts
 *
 * 보고서 본문 내 `[Ek]` 인라인 인용을 전수 검증합니다.
 * - 존재하지 않는 환각 ID는 제거하고 기록합니다.
 * - 볼트 출처는 `[[노트명]]` 위키링크로, 웹 출처는 등장 순서대로 `[1]`, `[2]` 번호로 치환합니다.
 * - 실제 인용된 출처만으로 `## References` 섹션을 생성합니다.
 */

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

const EVIDENCE_TOKEN_REGEX = /\[E(\d+)\]/g;

function normalizeNoteBasename(item: ResearchEvidenceItem): string {
	const raw = item.title.trim() || item.path?.split('/').pop() || item.id;
	return raw.replace(/\.md$/i, '').replace(/[[\]|]/g, '');
}

/**
 * 본문의 `[Ek]` 인용을 검증하고 볼트 위키링크 / 웹 번호로 일괄 변환합니다.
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

	const usedSet = new Set<string>();
	const hallucinatedSet = new Set<string>();
	const webCitationNumbers: Record<string, number> = {};
	let nextWebNum = 1;

	const replaced = rawMarkdown.replace(EVIDENCE_TOKEN_REGEX, (_match, numStr: string) => {
		const id = `E${numStr}`;
		const item = evidenceById.get(id);
		if (!item) {
			hallucinatedSet.add(id);
			return '';
		}

		usedSet.add(id);
		if (item.sourceType === 'vault') {
			return `[[${normalizeNoteBasename(item)}]]`;
		}

		if (webCitationNumbers[id] === undefined) {
			webCitationNumbers[id] = nextWebNum++;
		}
		return `[${webCitationNumbers[id]}]`;
	});

	// 환각 제거 후 남은 연속 공백·빈 괄호 정리
	const verifiedMarkdown = replaced
		.replace(/[ \t]+([.,;:!?])/g, '$1')
		.replace(/ {2,}/g, ' ')
		.trim();

	const usedEvidenceIds = selectedEvidence
		.map((item) => item.id)
		.filter((id) => usedSet.has(id));
	const unusedEvidenceIds = selectedEvidence
		.map((item) => item.id)
		.filter((id) => !usedSet.has(id));

	const usedItems = usedEvidenceIds
		.map((id) => evidenceById.get(id))
		.filter((item): item is ResearchEvidenceItem => item !== undefined);

	const referencesMarkdown = buildReferencesSection(usedItems, webCitationNumbers, options);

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
): string {
	const vaultItems = usedEvidence.filter((item) => item.sourceType === 'vault');
	const webItems = usedEvidence
		.filter((item) => item.sourceType === 'web')
		.sort((a, b) => (webCitationNumbers[a.id] ?? 999) - (webCitationNumbers[b.id] ?? 999));

	if (vaultItems.length === 0 && webItems.length === 0) {
		return '';
	}

	const labels = resolveResearchHeadingLabels(options?.responseLanguage);
	const sections: string[] = [`## ${labels.references}`];
	if (vaultItems.length > 0) {
		sections.push(`### ${labels.vaultNotes}`);
		for (const item of vaultItems) {
			sections.push(`- [[${normalizeNoteBasename(item)}]]`);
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
