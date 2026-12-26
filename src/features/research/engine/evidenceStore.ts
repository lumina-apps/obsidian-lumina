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
	/** 교체 비교 전용 점수 (미지정 시 score 사용) */
	evictionScore?: number;
	mtime?: number;
	subQuestionId: string;
}

/** 볼트 근거 추가 옵션 */
export interface AddVaultEvidenceOptions {
	/** 상한 도달 시 낮은 점수 항목을 교체할지 여부 */
	allowScoreEviction?: boolean;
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
	private vaultEvictionScores = new Map<string, number>();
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
				if (typeof clone.score === 'number') {
					store.vaultEvictionScores.set(clone.id, clone.score);
				}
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

	/** 볼트 근거의 교체 비교 점수를 반환합니다. */
	private getVaultEvictionScore(item: ResearchEvidenceItem): number | undefined {
		return this.vaultEvictionScores.get(item.id) ?? item.score;
	}

	/** 볼트 노트 근거를 추가하거나 기존 항목에 병합합니다. */
	public addVaultEvidence(
		input: AddVaultEvidenceInput,
		maxVaultSources: number,
		options?: AddVaultEvidenceOptions,
	): ResearchEvidenceItem | null {
		const normalizedPath = normalizePath(input.path);
		const key = normalizedPath.toLowerCase();
		const incomingEvictionScore = input.evictionScore ?? input.score;
		const existing = this.vaultByPath.get(key);
		if (existing) {
			if (!existing.subQuestionIds.includes(input.subQuestionId)) {
				existing.subQuestionIds.push(input.subQuestionId);
			}
			if (typeof input.score === 'number' && (existing.score === undefined || input.score > existing.score)) {
				existing.score = input.score;
			}
			if (typeof incomingEvictionScore === 'number') {
				const prevEvictionScore = this.getVaultEvictionScore(existing);
				if (prevEvictionScore === undefined || incomingEvictionScore > prevEvictionScore) {
					this.vaultEvictionScores.set(existing.id, incomingEvictionScore);
				}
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

		if (maxVaultSources <= 0) {
			return null;
		}

		let replaceIndex = -1;
		if (this.getCountByType('vault') >= maxVaultSources) {
			if (!options?.allowScoreEviction || typeof incomingEvictionScore !== 'number') {
				return null;
			}

			// 하위 질문별 볼트 지지 근거 수를 집계해 질문 기아를 방지
			const subQuestionVaultCounts = new Map<string, number>();
			for (const entry of this.items) {
				if (entry.sourceType !== 'vault') continue;
				for (const qId of entry.subQuestionIds) {
					subQuestionVaultCounts.set(qId, (subQuestionVaultCounts.get(qId) ?? 0) + 1);
				}
			}

			// 다중 질문 지지 노트(subQuestionIds.length > 1)는 엄격히 보호하고 단일 질문 노트만 후보로 선정
			const tier1Indices: number[] = [];
			const tier2Indices: number[] = [];
			for (let i = 0; i < this.items.length; i++) {
				const entry = this.items[i];
				if (entry.sourceType !== 'vault' || entry.subQuestionIds.length > 1) continue;
				const singleQId = entry.subQuestionIds[0];
				const supportsMultipleForQuestion = singleQId !== undefined && (subQuestionVaultCounts.get(singleQId) ?? 0) > 1;
				if (supportsMultipleForQuestion || singleQId === input.subQuestionId) {
					tier1Indices.push(i);
				} else {
					tier2Indices.push(i);
				}
			}

			const candidateIndices = tier1Indices.length > 0 ? tier1Indices : tier2Indices;
			if (candidateIndices.length === 0) {
				return null;
			}

			let lowestScore = Number.POSITIVE_INFINITY;
			let victimIndex = -1;
			for (const idx of candidateIndices) {
				const candidateScore = this.getVaultEvictionScore(this.items[idx]) ?? Number.NEGATIVE_INFINITY;
				if (candidateScore < lowestScore) {
					lowestScore = candidateScore;
					victimIndex = idx;
				}
			}

			if (victimIndex === -1 || incomingEvictionScore <= lowestScore) {
				return null;
			}

			const victim = this.items[victimIndex];
			if (victim.path) {
				this.vaultByPath.delete(normalizePath(victim.path).toLowerCase());
			}
			this.vaultEvictionScores.delete(victim.id);
			replaceIndex = victimIndex;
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
		if (replaceIndex !== -1) {
			// 갭 분석·인사이트 앞쪽 슬라이스 가시성을 유지하기 위해 제자리 치환
			this.items[replaceIndex] = item;
		} else {
			this.items.push(item);
		}
		this.vaultByPath.set(key, item);
		if (typeof incomingEvictionScore === 'number') {
			this.vaultEvictionScores.set(item.id, incomingEvictionScore);
		}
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

/**
 * 대용량 근거 목록에서 볼트/웹 풀 비율과 하위 질문·라운드(앞/뒤) 다양성을 보존해 균등 샘플링합니다.
 * (`items.length <= maxItems`인 소규모 실행은 원본 순서를 그대로 반환)
 */
export function selectBalancedEvidenceSample(
	items: readonly ResearchEvidenceItem[],
	maxItems: number,
): ResearchEvidenceItem[] {
	if (maxItems <= 0) return [];
	if (items.length <= maxItems) return [...items];

	type IndexedItem = { item: ResearchEvidenceItem; index: number };
	const vaultPool: IndexedItem[] = [];
	const webPool: IndexedItem[] = [];
	for (let i = 0; i < items.length; i++) {
		const entry = items[i];
		if (entry.sourceType === 'vault') {
			vaultPool.push({ item: entry, index: i });
		} else {
			webPool.push({ item: entry, index: i });
		}
	}

	let vaultQuota = 0;
	let webQuota = 0;
	if (vaultPool.length === 0) {
		webQuota = Math.min(webPool.length, maxItems);
	} else if (webPool.length === 0) {
		vaultQuota = Math.min(vaultPool.length, maxItems);
	} else {
		const minPerPool = Math.max(1, Math.floor(maxItems * 0.4));
		vaultQuota = Math.min(vaultPool.length, minPerPool);
		webQuota = Math.min(webPool.length, minPerPool);
		let remaining = maxItems - vaultQuota - webQuota;
		// 남은 슬롯은 여유가 있는 풀에 교대로 배분
		while (remaining > 0 && (vaultQuota < vaultPool.length || webQuota < webPool.length)) {
			if (vaultQuota < vaultPool.length) {
				vaultQuota++;
				remaining--;
			}
			if (remaining > 0 && webQuota < webPool.length) {
				webQuota++;
				remaining--;
			}
		}
	}

	const pickStratified = (pool: readonly IndexedItem[], quota: number): IndexedItem[] => {
		if (quota <= 0 || pool.length === 0) return [];
		if (pool.length <= quota) return [...pool];

		const groups = new Map<string, IndexedItem[]>();
		for (const entry of pool) {
			const key = entry.item.subQuestionIds[0] ?? '';
			const list = groups.get(key) ?? [];
			list.push(entry);
			groups.set(key, list);
		}
		const groupLists = Array.from(groups.values());
		const picked: IndexedItem[] = [];
		const takeFromTail = new Array<boolean>(groupLists.length).fill(false);

		// 하위 질문별 라운드로빈 + 그룹 내부 앞/뒤 교차 추출로 초기·후속 라운드 근거를 고르게 포함
		while (picked.length < quota) {
			let progressed = false;
			for (let g = 0; g < groupLists.length && picked.length < quota; g++) {
				const list = groupLists[g];
				if (list.length === 0) continue;
				const next = takeFromTail[g] ? list.pop() : list.shift();
				takeFromTail[g] = !takeFromTail[g];
				if (next) {
					picked.push(next);
					progressed = true;
				}
			}
			if (!progressed) break;
		}
		return picked;
	};

	const combined = [
		...pickStratified(vaultPool, vaultQuota),
		...pickStratified(webPool, webQuota),
	];
	combined.sort((a, b) => a.index - b.index);
	return combined.map((entry) => entry.item);
}
