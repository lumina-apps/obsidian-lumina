import { describe, it, expect } from 'vitest';
import type { MemoryEntry } from '../../shared/types/memory.types';
import {
	computeMemorySimilarity,
	findConflictingMemoryCandidates,
	findMatchingMemoryEntry,
	normalizeForComparison,
	scoreMemorySearchQuery,
} from './memorySimilarity';

function makeEntry(id: string, content: string): MemoryEntry {
	return { id, content, scope: 'global' };
}

describe('memorySimilarity', () => {
	it('normalizeForComparison은 대소문자와 구두점을 정규화한다', () => {
		expect(normalizeForComparison('  Always reply concisely!! ')).toBe('always reply concisely');
		expect(normalizeForComparison('TypeScript "strict" mode — preferred.')).toBe(
			'typescript strict mode preferred',
		);
	});

	it('표현이나 조사가 조금 다른 유사 기억은 similar로 감지한다', () => {
		const entries = [
			makeEntry('m1', 'User prefers dark mode in Obsidian workspace'),
			makeEntry('m2', '프로젝트의 모든 신규 주석은 한국어로 작성한다'),
		];

		const enMatch = findMatchingMemoryEntry(entries, 'User prefers dark mode inside Obsidian workspace.');
		expect(enMatch?.matchType).toBe('similar');
		expect(enMatch?.entry.id).toBe('m1');

		const koMatch = findMatchingMemoryEntry(entries, '프로젝트의 모든 신규 주석은 한국어로 작성함');
		expect(koMatch?.matchType).toBe('similar');
		expect(koMatch?.entry.id).toBe('m2');
	});

	it('숫자(포트/연도/버전)나 핵심 개체가 다른 사실은 중복으로 오탐하지 않는다', () => {
		const entries = [
			makeEntry('m1', '로컬 개발 API 서버는 포트 3000번을 사용한다'),
			makeEntry('m2', '주인공 이름은 서진이다'),
		];

		expect(
			findMatchingMemoryEntry(entries, '로컬 개발 API 서버는 포트 8080번을 사용한다'),
		).toBeNull();
		expect(findMatchingMemoryEntry(entries, '주인공 이름은 민수이다')).toBeNull();
		expect(
			computeMemorySimilarity(
				'Use Node 20 for builds',
				'Use Node 22 for builds',
			),
		).toBeLessThan(0.5);
	});

	it('findConflictingMemoryCandidates는 숫자 변경 및 주제 중복 충돌 후보를 감지한다', () => {
		const entries = [
			makeEntry('m1', '로컬 개발 API 서버는 포트 3000번을 사용한다'),
			makeEntry('m2', 'Use Node 20 for builds'),
			makeEntry('m3', 'Prefer concise answers in Korean language'),
			makeEntry('m4', '완전히 무관한 취미 메모'),
		];

		const portConflicts = findConflictingMemoryCandidates(
			entries,
			'로컬 개발 API 서버는 포트 8080번을 사용한다',
		);
		expect(portConflicts[0]).toMatchObject({
			entry: { id: 'm1' },
			reason: 'value-change',
		});

		const nodeConflicts = findConflictingMemoryCandidates(entries, 'Use Node 22 for builds');
		expect(nodeConflicts[0]).toMatchObject({
			entry: { id: 'm2' },
			reason: 'value-change',
		});

		const topicConflicts = findConflictingMemoryCandidates(
			entries,
			'Prefer concise answers in English language',
		);
		expect(topicConflicts.some((c) => c.entry.id === 'm3' && c.reason === 'topic-overlap')).toBe(true);
		expect(topicConflicts.some((c) => c.entry.id === 'm4')).toBe(false);
	});

	it('scoreMemorySearchQuery는 한국어/영어 키워드 및 부분문자열 일치를 점수화한다', () => {
		const koScore = scoreMemorySearchQuery('프로젝트의 모든 신규 주석은 한국어로 작성한다', '한국어 주석');
		const enScore = scoreMemorySearchQuery('Local API dev server runs on port 3000', 'port 3000');
		const zeroScore = scoreMemorySearchQuery('주인공 이름은 서진이다', '빌드 캐시 설정');

		expect(koScore).toBeGreaterThan(0);
		expect(enScore).toBeGreaterThan(0.5);
		expect(zeroScore).toBe(0);
	});
});
