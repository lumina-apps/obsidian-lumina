import { describe, it, expect } from 'vitest';
import {
	EvidenceStore,
	MAX_WEB_SOURCES_PER_DOMAIN,
	normalizeResearchUrl,
	selectBalancedEvidenceSample,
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

	it('점수 기반 교체 시 제자리 치환, 동점/저점수 거부, nextSeq 단조 증가 및 maxVaultSources<=0 방어를 수행한다', () => {
		const store = new EvidenceStore();
		expect(
			store.addVaultEvidence({ title: 'Zero', path: 'Zero.md', content: 'x', score: 0.9, subQuestionId: 'q1' }, 0, { allowScoreEviction: true }),
		).toBeNull();

		store.addVaultEvidence({ title: 'Low', path: 'Low.md', content: 'low', score: 0.4, subQuestionId: 'q1' }, 2);
		store.addVaultEvidence({ title: 'High', path: 'High.md', content: 'high', score: 0.8, subQuestionId: 'q1' }, 2);

		// 동점·저점수 거부
		expect(
			store.addVaultEvidence({ title: 'Tie', path: 'Tie.md', content: 'tie', score: 0.4, subQuestionId: 'q1' }, 2, { allowScoreEviction: true }),
		).toBeNull();
		expect(
			store.addVaultEvidence({ title: 'Lower', path: 'Lower.md', content: 'lower', score: 0.2, subQuestionId: 'q1' }, 2, { allowScoreEviction: true }),
		).toBeNull();

		// 고점수 교체 시 기존 E1 인덱스(0) 자리에 E3로 치환되고 nextSeq는 감소하지 않음
		const replaced = store.addVaultEvidence(
			{ title: 'Better', path: 'Better.md', content: 'better', score: 0.9, subQuestionId: 'q1' },
			2,
			{ allowScoreEviction: true },
		);
		expect(replaced?.id).toBe('E3');
		const items = store.toArray();
		expect(items).toHaveLength(2);
		expect(items[0].id).toBe('E3');
		expect(items[0].path).toBe('Better.md');
		expect(items[1].id).toBe('E2');

		// 교체된 이전 경로는 다시 추가 가능하며 새 ID(E4)를 발급
		const readded = store.addVaultEvidence(
			{ title: 'LowAgain', path: 'Low.md', content: 'again', score: 0.95, subQuestionId: 'q1' },
			2,
			{ allowScoreEviction: true },
		);
		expect(readded?.id).toBe('E4');
	});

	it('다중 질문 지지 노트를 엄격히 보호하고 유일 근거 질문 기아를 방지한다', () => {
		const store = new EvidenceStore();
		// E1: q1+q2 다중 지지(최저점이지만 엄격 보호 대상)
		store.addVaultEvidence({ title: 'Shared', path: 'Shared.md', content: 'shared', score: 0.1, subQuestionId: 'q1' }, 4);
		store.addVaultEvidence({ title: 'Shared', path: 'Shared.md', content: 'shared2', score: 0.1, subQuestionId: 'q2' }, 4);
		// E2: q3 유일 근거(점수는 낮지만 q3 기아 방지로 Tier 2)
		store.addVaultEvidence({ title: 'UniqueQ3', path: 'UniqueQ3.md', content: 'u3', score: 0.3, subQuestionId: 'q3' }, 4);
		// E3, E4: q4 다수 근거(Tier 1 교체 후보)
		store.addVaultEvidence({ title: 'Q4A', path: 'Q4A.md', content: 'a', score: 0.5, subQuestionId: 'q4' }, 4);
		store.addVaultEvidence({ title: 'Q4B', path: 'Q4B.md', content: 'b', score: 0.6, subQuestionId: 'q4' }, 4);

		// q5 신규 고득점 유입 → Shared(보호)와 UniqueQ3(유일 근거)는 남고 Q4A(Tier 1 최저점)가 교체되어야 함
		const inserted = store.addVaultEvidence(
			{ title: 'Q5', path: 'Q5.md', content: 'new', score: 0.9, subQuestionId: 'q5' },
			4,
			{ allowScoreEviction: true },
		);
		expect(inserted?.path).toBe('Q5.md');
		const paths = store.toArray().map((i) => i.path);
		expect(paths).toContain('Shared.md');
		expect(paths).toContain('UniqueQ3.md');
		expect(paths).not.toContain('Q4A.md');
		expect(paths).toContain('Q4B.md');

		// 모든 항목이 다중 질문 지지 노트면 교체 거부
		const allShared = new EvidenceStore();
		allShared.addVaultEvidence({ title: 'S1', path: 'S1.md', content: 'a', score: 0.1, subQuestionId: 'q1' }, 1);
		allShared.addVaultEvidence({ title: 'S1', path: 'S1.md', content: 'b', score: 0.1, subQuestionId: 'q2' }, 1);
		expect(
			allShared.addVaultEvidence(
				{ title: 'High', path: 'High.md', content: 'c', score: 0.99, subQuestionId: 'q3' },
				1,
				{ allowScoreEviction: true },
			),
		).toBeNull();
	});

	it('evictionScore를 UI 표시용 score와 분리해 교체 비교에 사용한다', () => {
		const store = new EvidenceStore();
		store.addVaultEvidence(
			{ title: 'LowEvict', path: 'LowEvict.md', content: 'a', score: 0.85, evictionScore: 0.25, subQuestionId: 'q1' },
			1,
		);
		const replaced = store.addVaultEvidence(
			{ title: 'HighEvict', path: 'HighEvict.md', content: 'b', score: 0.4, evictionScore: 0.8, subQuestionId: 'q1' },
			1,
			{ allowScoreEviction: true },
		);
		expect(replaced?.path).toBe('HighEvict.md');
		// UI 표시용 score는 오염되지 않고 원래 전달값 유지
		expect(replaced?.score).toBe(0.4);
	});

	it('selectBalancedEvidenceSample은 소규모 배열을 유지하고 대용량 vault+web에서 웹·후속 라운드를 균등 포함한다', () => {
		const small = [
			{
				id: 'E1',
				sourceType: 'vault' as const,
				title: 'V1',
				path: 'V1.md',
				content: 'c',
				snippet: 's',
				extractStatus: 'full' as const,
				subQuestionIds: ['q1'],
				selected: true,
			},
		];
		expect(selectBalancedEvidenceSample(small, 18)).toEqual(small);

		const large = [
			...Array.from({ length: 40 }, (_, i) => ({
				id: `E${i + 1}`,
				sourceType: 'vault' as const,
				title: `Vault ${i + 1}`,
				path: `Vault/${i + 1}.md`,
				content: 'c',
				snippet: 's',
				extractStatus: 'full' as const,
				subQuestionIds: [`q${(i % 3) + 1}`],
				selected: true,
			})),
			...Array.from({ length: 20 }, (_, i) => ({
				id: `E${41 + i}`,
				sourceType: 'web' as const,
				title: `Web ${i + 1}`,
				url: `https://w${i + 1}.example.com`,
				content: 'c',
				snippet: 's',
				extractStatus: 'full' as const,
				subQuestionIds: [`q${(i % 2) + 1}`],
				selected: true,
			})),
		];

		const sample18 = selectBalancedEvidenceSample(large, 18);
		expect(sample18).toHaveLength(18);
		expect(sample18.filter((x) => x.sourceType === 'vault')).toHaveLength(9);
		expect(sample18.filter((x) => x.sourceType === 'web')).toHaveLength(9);
		// 앞쪽과 뒤쪽(후속 라운드) 웹 근거 모두 포함 확인
		expect(sample18.some((x) => x.id === 'E41')).toBe(true);
		expect(sample18.some((x) => x.id === 'E60')).toBe(true);

		const sample30 = selectBalancedEvidenceSample(large, 30);
		expect(sample30).toHaveLength(30);
		expect(sample30.filter((x) => x.sourceType === 'vault')).toHaveLength(15);
		expect(sample30.filter((x) => x.sourceType === 'web')).toHaveLength(15);
	});
});
