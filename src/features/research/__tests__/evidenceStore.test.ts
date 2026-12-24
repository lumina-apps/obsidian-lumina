import { describe, it, expect } from 'vitest';
import {
	EvidenceStore,
	MAX_WEB_SOURCES_PER_DOMAIN,
	normalizeResearchUrl,
} from '../engine/evidenceStore';

describe('EvidenceStore', () => {
	it('normalizes URLs by stripping tracking params, hash, www, and trailing slash', () => {
		expect(
			normalizeResearchUrl('https://www.Example.com/post/?utm_source=x&fbclid=123&a=1#top'),
		).toBe('https://example.com/post?a=1');
	});

	it('deduplicates vault evidence by path and merges subQuestionIds and distinct text', () => {
		const store = new EvidenceStore();
		const first = store.addVaultEvidence(
			{ title: 'NoteA', path: 'folder/NoteA.md', content: 'Alpha paragraph.', score: 0.6, mtime: 100, subQuestionId: 'q1' },
			10,
		);
		const second = store.addVaultEvidence(
			{ title: 'NoteA', path: 'folder/NoteA.md', content: 'Beta paragraph.', score: 0.9, mtime: 200, subQuestionId: 'q2' },
			10,
		);

		expect(store.size).toBe(1);
		expect(second?.id).toBe(first?.id);
		expect(second?.score).toBe(0.9);
		expect(second?.mtime).toBe(200);
		expect(second?.subQuestionIds).toEqual(['q1', 'q2']);
		expect(second?.content).toContain('Alpha paragraph.');
		expect(second?.content).toContain('Beta paragraph.');
	});

	it('enforces max web sources per domain and promotes snippet to full text', () => {
		const store = new EvidenceStore();
		const s1 = store.addWebEvidence(
			{ title: 'P1', url: 'https://example.com/1', content: 'short', extractStatus: 'snippet', subQuestionId: 'q1' },
			10,
		);
		expect(s1?.extractStatus).toBe('snippet');

		// 동일 URL 전문 업그레이드
		const promoted = store.addWebEvidence(
			{ title: 'P1', url: 'https://example.com/1?utm_medium=email', content: 'much longer full text content', extractStatus: 'full', subQuestionId: 'q2' },
			10,
		);
		expect(promoted?.id).toBe(s1?.id);
		expect(promoted?.extractStatus).toBe('full');

		// 같은 도메인 2번째 허용, 3번째 차단
		expect(
			store.addWebEvidence(
				{ title: 'P2', url: 'https://example.com/2', content: 'doc2', extractStatus: 'snippet', subQuestionId: 'q1' },
				10,
			),
		).not.toBeNull();
		expect(MAX_WEB_SOURCES_PER_DOMAIN).toBe(2);
		expect(
			store.addWebEvidence(
				{ title: 'P3', url: 'https://example.com/3', content: 'doc3', extractStatus: 'snippet', subQuestionId: 'q1' },
				10,
			),
		).toBeNull();
	});

	it('marks blocked fallback only when not already full text and supports selection toggle & serialization', () => {
		const store = new EvidenceStore();
		store.addWebEvidence(
			{ title: 'Blocked', url: 'https://paywall.example/a', content: 'snip', extractStatus: 'snippet', subQuestionId: 'q1' },
			10,
		);
		expect(store.markWebExtractStatus('https://paywall.example/a', 'blocked-fallback')).toBe(true);
		const arr = store.toArray();
		expect(arr[0].extractStatus).toBe('blocked-fallback');

		const restored = EvidenceStore.fromArray(arr);
		expect(restored.toggleSelection(arr[0].id)).toBe(false);
		expect(restored.getSelected()).toHaveLength(0);
		const next = restored.addVaultEvidence(
			{ title: 'New', path: 'New.md', content: 'body', subQuestionId: 'q1' },
			10,
		);
		expect(next?.id).toBe('E2');
	});
});
