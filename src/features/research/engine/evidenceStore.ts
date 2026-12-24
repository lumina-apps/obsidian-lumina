/**
 * evidenceStore.ts
 *
 * 딥리서치 수집 근거 저장소.
 * - 순차 고정 ID(`E1`, `E2`, ...) 발급
 * - 볼트 노트 경로 기준 중복 병합 및 고유 발췌 유지
 * - 웹 URL 정규화(`utm_*`/`fbclid` 등 제거) 및 도메인당 최대 2개 상한 적용
 * - 선택 토글 및 세션 복구용 직렬화/역직렬화 지원
 */

import { normalizePath } from 'obsidian';
import type {
	EvidenceExtractStatus,
	ResearchEvidenceItem,
} from '../../../shared/types/research.types';

/** 웹 동일 도메인 최대 수집 건수 */
export const MAX_WEB_SOURCES_PER_DOMAIN = 2;
/** 병합 시 단일 근거의 최대 본문 길이 */
const MAX_SINGLE_EVIDENCE_CONTENT_CHARS = 12_000;
/** 제거할 추적 쿼리 파라미터 목록 */
const TRACKING_PARAMS = new Set([
	'fbclid',
	'gclid',
	'dclid',
	'msclkid',
	'mc_cid',
	'mc_eid',
	'ref',
	'ref_src',
	'source',
]);

/** URL을 정규화하여 중복 비교 키로 변환합니다. */
export function normalizeResearchUrl(rawUrl: string): string {
	const trimmed = rawUrl.trim();
	if (!trimmed) return '';
	try {
		const url = new URL(trimmed);
		url.hash = '';
		const keysToDelete: string[] = [];
		url.searchParams.forEach((_val, key) => {
			const lower = key.toLowerCase();
			if (lower.startsWith('utm_') || TRACKING_PARAMS.has(lower)) {
				keysToDelete.push(key);
			}
		});
		for (const key of keysToDelete) {
			url.searchParams.delete(key);
		}
		url.hostname = url.hostname.toLowerCase().replace(/^www\./, '');
		if (url.pathname.length > 1 && url.pathname.endsWith('/')) {
			url.pathname = url.pathname.replace(/\/+$/, '') || '/';
		}
		return url.toString();
	} catch {
		return trimmed;
	}
}

/** URL에서 표시용 도메인 호스트를 추출합니다. */
export function extractDomainFromUrl(rawUrl: string): string {
	try {
		return new URL(rawUrl).hostname.toLowerCase().replace(/^www\./, '');
	} catch {
		return '';
	}
}

function buildSnippet(text: string, maxLen: number = 240): string {
	const clean = text.replace(/\s+/g, ' ').trim();
	if (clean.length <= maxLen) return clean;
	return `${clean.slice(0, maxLen).trim()}…`;
}

function mergeDistinctText(existing: string, incoming: string): string {
	const trimmedIn = incoming.trim();
	if (!trimmedIn) return existing;
	if (!existing.trim()) return trimmedIn.slice(0, MAX_SINGLE_EVIDENCE_CONTENT_CHARS);
	const probe = trimmedIn.slice(0, Math.min(80, trimmedIn.length));
	if (existing.includes(probe)) {
		return existing;
	}
	const combined = `${existing}\n\n${trimmedIn}`;
	return combined.length > MAX_SINGLE_EVIDENCE_CONTENT_CHARS
		? combined.slice(0, MAX_SINGLE_EVIDENCE_CONTENT_CHARS)
		: combined;
}

/** 볼트 근거 추가 입력 */
export interface AddVaultEvidenceInput {
	title: string;
	path: string;
	content: string;
	score?: number;
	mtime?: number;
	subQuestionId: string;
}

/** 웹 근거 추가 입력 */
export interface AddWebEvidenceInput {
	title: string;
	url: string;
	content: string;
	snippet?: string;
	extractStatus: EvidenceExtractStatus;
	subQuestionId: string;
}

/**
 * 딥리서치 수집 근거를 중복 없이 관리하는 저장소 클래스.
 */
export class EvidenceStore {
	private items: ResearchEvidenceItem[] = [];
	private vaultByPath = new Map<string, ResearchEvidenceItem>();
	private webByUrl = new Map<string, ResearchEvidenceItem>();
	private domainCounts = new Map<string, number>();
	private nextSeq = 1;

	/** 기존 직렬화 배열로부터 저장소를 복원합니다. */
	public static fromArray(items: readonly ResearchEvidenceItem[]): EvidenceStore {
		const store = new EvidenceStore();
		let maxSeq = 0;
		for (const item of items) {
			const clone: ResearchEvidenceItem = {
				...item,
				subQuestionIds: [...item.subQuestionIds],
			};
			store.items.push(clone);
			const match = clone.id.match(/^E(\d+)$/);
			if (match) {
				const num = Number(match[1]);
				if (Number.isFinite(num) && num > maxSeq) maxSeq = num;
			}
			if (clone.sourceType === 'vault' && clone.path) {
				store.vaultByPath.set(normalizePath(clone.path).toLowerCase(), clone);
			} else if (clone.sourceType === 'web' && clone.url) {
				const normUrl = normalizeResearchUrl(clone.url);
				store.webByUrl.set(normUrl, clone);
				const domain = clone.domain || extractDomainFromUrl(normUrl);
				if (domain) {
					store.domainCounts.set(domain, (store.domainCounts.get(domain) ?? 0) + 1);
				}
			}
		}
		store.nextSeq = maxSeq + 1;
		return store;
	}

	/** 볼트 노트 근거를 추가하거나 기존 항목에 병합합니다. */
	public addVaultEvidence(input: AddVaultEvidenceInput, maxVaultSources: number): ResearchEvidenceItem | null {
		const normalizedPath = normalizePath(input.path);
		const key = normalizedPath.toLowerCase();
		const existing = this.vaultByPath.get(key);
		if (existing) {
			if (!existing.subQuestionIds.includes(input.subQuestionId)) {
				existing.subQuestionIds.push(input.subQuestionId);
			}
			if (typeof input.score === 'number' && (existing.score === undefined || input.score > existing.score)) {
				existing.score = input.score;
			}
			if (typeof input.mtime === 'number' && (!existing.mtime || input.mtime > existing.mtime)) {
				existing.mtime = input.mtime;
			}
			existing.content = mergeDistinctText(existing.content, input.content);
			if (!existing.snippet) {
				existing.snippet = buildSnippet(existing.content);
			}
			return existing;
		}

		if (this.getCountByType('vault') >= maxVaultSources) {
			return null;
		}

		const content = input.content.trim().slice(0, MAX_SINGLE_EVIDENCE_CONTENT_CHARS);
		const item: ResearchEvidenceItem = {
			id: `E${this.nextSeq++}`,
			sourceType: 'vault',
			title: input.title.trim() || normalizedPath,
			path: normalizedPath,
			content,
			snippet: buildSnippet(content),
			score: input.score,
			mtime: input.mtime,
			extractStatus: 'full',
			subQuestionIds: [input.subQuestionId],
			selected: true,
		};
		this.items.push(item);
		this.vaultByPath.set(key, item);
		return item;
	}

	/** 웹 근거를 추가하거나 기존 항목에 병합합니다 (도메인당 최대 2개). */
	public addWebEvidence(
		input: AddWebEvidenceInput,
		maxWebSources: number,
		maxPerDomain: number = MAX_WEB_SOURCES_PER_DOMAIN,
	): ResearchEvidenceItem | null {
		const normUrl = normalizeResearchUrl(input.url);
		if (!normUrl) return null;

		const existing = this.webByUrl.get(normUrl);
		if (existing) {
			if (!existing.subQuestionIds.includes(input.subQuestionId)) {
				existing.subQuestionIds.push(input.subQuestionId);
			}
			// 스니펫만 있던 항목에 전문이 뒤늦게 도착하면 승격
			if (existing.extractStatus !== 'full' && input.extractStatus === 'full' && input.content.trim().length > existing.content.length) {
				existing.content = input.content.trim().slice(0, MAX_SINGLE_EVIDENCE_CONTENT_CHARS);
				existing.extractStatus = 'full';
				existing.snippet = buildSnippet(input.snippet || existing.content);
			}
			return existing;
		}

		if (this.getCountByType('web') >= maxWebSources) {
			return null;
		}

		const domain = extractDomainFromUrl(normUrl);
		if (domain) {
			const currentDomainCount = this.domainCounts.get(domain) ?? 0;
			if (currentDomainCount >= maxPerDomain) {
				return null;
			}
			this.domainCounts.set(domain, currentDomainCount + 1);
		}

		const content = input.content.trim().slice(0, MAX_SINGLE_EVIDENCE_CONTENT_CHARS);
		const item: ResearchEvidenceItem = {
			id: `E${this.nextSeq++}`,
			sourceType: 'web',
			title: input.title.trim() || domain || normUrl,
			url: normUrl,
			domain,
			content,
			snippet: buildSnippet(input.snippet || content),
			extractStatus: input.extractStatus,
			subQuestionIds: [input.subQuestionId],
			selected: true,
		};
		this.items.push(item);
		this.webByUrl.set(normUrl, item);
		return item;
	}

	/** 웹 근거의 추출 상태를 갱신합니다. */
	public markWebExtractStatus(rawUrl: string, status: EvidenceExtractStatus): boolean {
		const normUrl = normalizeResearchUrl(rawUrl);
		const existing = this.webByUrl.get(normUrl);
		if (!existing || existing.extractStatus === 'full') return false;
		existing.extractStatus = status;
		return true;
	}

	/** 특정 근거의 선택 여부를 토글합니다. */
	public toggleSelection(id: string): boolean {
		const item = this.items.find((entry) => entry.id === id);
		if (!item) return false;
		item.selected = !item.selected;
		return item.selected;
	}

	/** 선택된 근거 목록을 반환합니다. */
	public getSelected(): ResearchEvidenceItem[] {
		return this.items.filter((item) => item.selected);
	}

	/** 출처 유형별 개수를 반환합니다. */
	public getCountByType(type: 'vault' | 'web'): number {
		let count = 0;
		for (const item of this.items) {
			if (item.sourceType === type) count++;
		}
		return count;
	}

	/** 전체 근거 수 */
	public get size(): number {
		return this.items.length;
	}

	/** 직렬화용 얕은 복사 배열 반환 */
	public toArray(): ResearchEvidenceItem[] {
		return this.items.map((item) => ({
			...item,
			subQuestionIds: [...item.subQuestionIds],
		}));
	}
}
