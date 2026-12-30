import { describe, it, expect } from 'vitest';
import { setLanguage } from '../../../shared/locales/helpers';
import {
	reconcileEditedDraftCitations,
	verifyAndFormatCitations,
} from '../engine/citationVerifier';
import type { ResearchEvidenceItem } from '../../../shared/types/research.types';

const SAMPLE_EVIDENCE: ResearchEvidenceItem[] = [
	{
		id: 'E1',
		sourceType: 'vault',
		title: 'PKM Notes',
		path: 'Notes/PKM Notes.md',
		content: 'Vault content',
		snippet: 'Vault content',
		extractStatus: 'full',
		subQuestionIds: ['q1'],
		selected: true,
	},
	{
		id: 'E2',
		sourceType: 'web',
		title: 'Web Article',
		url: 'https://example.org/article',
		domain: 'example.org',
		content: 'Web content',
		snippet: 'Web content',
		extractStatus: 'full',
		subQuestionIds: ['q1'],
		selected: true,
	},
	{
		id: 'E3',
		sourceType: 'web',
		title: 'Unused Web',
		url: 'https://unused.example.org/x',
		domain: 'unused.example.org',
		content: 'Unused',
		snippet: 'Unused',
		extractStatus: 'snippet',
		subQuestionIds: ['q2'],
		selected: true,
	},
];

describe('verifyAndFormatCitations', () => {
	it('replaces vault IDs with wikilinks, web IDs with sequential numbers, and strips hallucinations', () => {
		const raw = 'Obsidian helps [E1]. Research shows [E2] and maybe [E99] .';
		const result = verifyAndFormatCitations(raw, SAMPLE_EVIDENCE);

		expect(result.verifiedMarkdown).toBe('Obsidian helps [[PKM Notes]]. Research shows [1] and maybe.');
		expect(result.usedEvidenceIds).toEqual(['E1', 'E2']);
		expect(result.unusedEvidenceIds).toEqual(['E3']);
		expect(result.strippedHallucinatedIds).toEqual(['E99']);
		expect(result.webCitationNumbers).toEqual({ E2: 1 });
		expect(result.referencesMarkdown).toContain('### Vault Notes');
		expect(result.referencesMarkdown).toContain('- [[PKM Notes]]');
		expect(result.referencesMarkdown).toContain('### Web Sources');
		expect(result.referencesMarkdown).toContain('1. [Web Article](https://example.org/article) — example.org');
		expect(result.referencesMarkdown).not.toContain('Unused Web');
	});

	it('동일 웹 출처 반복 인용 시 같은 번호를 유지하고 인용 0건 및 특수문자 제목을 처리한다', () => {
		const repeatRes = verifyAndFormatCitations('First [E2], again [E2].', SAMPLE_EVIDENCE);
		expect(repeatRes.verifiedMarkdown).toBe('First [1], again [1].');
		expect(repeatRes.webCitationNumbers).toEqual({ E2: 1 });
		expect(repeatRes.referencesMarkdown).not.toContain('### Vault Notes');

		const noneRes = verifyAndFormatCitations('No citations here.', SAMPLE_EVIDENCE);
		expect(noneRes.usedEvidenceIds).toEqual([]);
		expect(noneRes.referencesMarkdown).toBe('');

		const specialRes = verifyAndFormatCitations('Check [E1].', [
			{
				...SAMPLE_EVIDENCE[0],
				title: 'Note [[Alias|Name]].md',
			},
		]);
		expect(specialRes.verifiedMarkdown).toBe('Check [[Note AliasName]].');
		expect(specialRes.referencesMarkdown).not.toContain('### Web Sources');
	});

	it('responseLanguage 설정 및 auto UI 언어에 맞춰 참고 자료 헤딩을 현지화한다', async () => {
		const koRes = verifyAndFormatCitations('Obsidian [E1] and web [E2].', SAMPLE_EVIDENCE, {
			responseLanguage: 'ko',
		});
		expect(koRes.referencesMarkdown).toContain('## 참고 자료');
		expect(koRes.referencesMarkdown).toContain('### 볼트 노트');
		expect(koRes.referencesMarkdown).toContain('### 웹 출처');

		const jaRes = verifyAndFormatCitations('Obsidian [E1].', SAMPLE_EVIDENCE, {
			responseLanguage: 'ja',
		});
		expect(jaRes.referencesMarkdown).toContain('## 参考文献');
		expect(jaRes.referencesMarkdown).toContain('### ボルトノート');

		try {
			await setLanguage('ko');
			const autoRes = verifyAndFormatCitations('Obsidian [E1] and web [E2].', SAMPLE_EVIDENCE, {
				responseLanguage: 'auto',
			});
			expect(autoRes.referencesMarkdown).toContain('## 참고 자료');
			expect(autoRes.referencesMarkdown).toContain('### 웹 출처');
		} finally {
			await setLanguage('en');
		}
	});

	it('중첩 리스트 들여쓰기, 4칸 코드, 펜스 코드블록, 인라인 코드 및 강제 줄바꿈 공백을 보존한다', () => {
		const raw = [
			'- 상위 항목 [E1]',
			'  - 중첩 항목 [E99] 계속',
			'    - 깊은 항목  두칸유지',
			'강제 줄바꿈 [E2]  ',
			'다음 줄',
			'    const x = 1;  const y = 2; // [E1]',
			'```ts',
			'  const ref = "[E1]";  // [E99]',
			'```',
			'~~~md',
			'  - fence [E2]   keep',
			'~~~',
			'인라인 코드 `[E1]` 와 환각 [E99] 뒤 `code` 그리고 [E2].',
		].join('\n');

		const result = verifyAndFormatCitations(raw, SAMPLE_EVIDENCE);

		expect(result.verifiedMarkdown).toContain('- 상위 항목 [[PKM Notes]]');
		expect(result.verifiedMarkdown).toContain('  - 중첩 항목 계속');
		expect(result.verifiedMarkdown).toContain('    - 깊은 항목  두칸유지');
		expect(result.verifiedMarkdown).toContain('강제 줄바꿈 [1]  \n다음 줄');
		expect(result.verifiedMarkdown).toContain('    const x = 1;  const y = 2; // [[PKM Notes]]');
		expect(result.verifiedMarkdown).toContain('  const ref = "[E1]";  // [E99]');
		expect(result.verifiedMarkdown).toContain('  - fence [E2]   keep');
		expect(result.verifiedMarkdown).toContain('인라인 코드 `[E1]` 와 환각 뒤 `code` 그리고 [1].');
		expect(result.strippedHallucinatedIds).toEqual(['E99']);
	});

	it('묶음 인용([E1, E2], [E1; E99], [E98, E99], [E1, E1])을 개별 검증하고 중복을 제거한다', () => {
		const raw = 'Both [E1, E2]. Mixed [E2; E99]. Web [E2, E3]. Dup [E1, E1]. Ghost [E98, E99] .';
		const result = verifyAndFormatCitations(raw, SAMPLE_EVIDENCE);

		expect(result.verifiedMarkdown).toBe('Both [[PKM Notes]] [1]. Mixed [1]. Web [1][2]. Dup [[PKM Notes]]. Ghost.');
		expect(result.usedEvidenceIds).toEqual(['E1', 'E2', 'E3']);
		expect(result.strippedHallucinatedIds).toEqual(['E99', 'E98']);
		expect(result.webCitationNumbers).toEqual({ E2: 1, E3: 2 });
	});

	it('동명 볼트 노트는 [[경로|제목]]으로 구분하고 고유 노트는 [[제목]]을 유지한다', () => {
		const duplicateEvidence: ResearchEvidenceItem[] = [
			{
				...SAMPLE_EVIDENCE[0],
				id: 'E1',
				title: 'Summary',
				path: 'FolderA/Summary.md',
			},
			{
				...SAMPLE_EVIDENCE[0],
				id: 'E2',
				title: 'Summary',
				path: 'FolderB/Summary.md',
			},
			{
				...SAMPLE_EVIDENCE[0],
				id: 'E3',
				title: 'Unique Note',
				path: 'Notes/Unique Note.md',
			},
		];

		const result = verifyAndFormatCitations('Compare [E1] and [E2] with [E3].', duplicateEvidence);
		expect(result.verifiedMarkdown).toBe(
			'Compare [[FolderA/Summary|Summary]] and [[FolderB/Summary|Summary]] with [[Unique Note]].',
		);
		expect(result.referencesMarkdown).toContain('- [[FolderA/Summary|Summary]]');
		expect(result.referencesMarkdown).toContain('- [[FolderB/Summary|Summary]]');
		expect(result.referencesMarkdown).toContain('- [[Unique Note]]');
	});

	it('마크다운 표 내부 동명 볼트 노트는 [[경로\\|제목]]으로 이스케이프하고 표 밖·참고문헌·코드펜스·고유 노트는 보존한다', () => {
		const duplicateEvidence: ResearchEvidenceItem[] = [
			{
				...SAMPLE_EVIDENCE[0],
				id: 'E1',
				title: 'Summary',
				path: 'FolderA/Summary.md',
			},
			{
				...SAMPLE_EVIDENCE[0],
				id: 'E2',
				title: 'Summary',
				path: 'FolderB/Summary.md',
			},
			{
				...SAMPLE_EVIDENCE[0],
				id: 'E3',
				title: 'Unique Note',
				path: 'Notes/Unique Note.md',
			},
		];

		const input = [
			'Paragraph outside [E1].',
			'',
			'| Item | Source |',
			'| --- | --- |',
			'| Row 1 | [E1] and [E3] |',
			'| Row 2 | [E2] |',
			'',
			'Col A | Col B',
			'--- | ---',
			'Val | [E2]',
			'',
			'```markdown',
			'| Code | [E1] |',
			'| --- | --- |',
			'| Row | [E2] |',
			'```',
		].join('\n');

		const result = verifyAndFormatCitations(input, duplicateEvidence);
		expect(result.verifiedMarkdown).toContain('Paragraph outside [[FolderA/Summary|Summary]].');
		expect(result.verifiedMarkdown).toContain('| Row 1 | [[FolderA/Summary\\|Summary]] and [[Unique Note]] |');
		expect(result.verifiedMarkdown).toContain('| Row 2 | [[FolderB/Summary\\|Summary]] |');
		expect(result.verifiedMarkdown).toContain('Val | [[FolderB/Summary\\|Summary]]');
		expect(result.verifiedMarkdown).toContain('| Code | [E1] |');
		expect(result.verifiedMarkdown).toContain('| Row | [E2] |');
		expect(result.referencesMarkdown).toContain('- [[FolderA/Summary|Summary]]');
		expect(result.referencesMarkdown).toContain('- [[FolderB/Summary|Summary]]');
		expect(result.referencesMarkdown).not.toContain('\\|');
	});

	it('reconcileEditedDraftCitations는 수동 편집 후 남은 인용 기준으로 참고문헌과 출처 수를 재집계하고 번호를 유지한다', () => {
		const evidence: ResearchEvidenceItem[] = [
			{
				...SAMPLE_EVIDENCE[0],
				id: 'E1',
				title: 'Summary',
				path: 'FolderA/Summary.md',
			},
			{
				...SAMPLE_EVIDENCE[0],
				id: 'E2',
				title: 'Summary',
				path: 'FolderB/Summary.md',
			},
			{
				...SAMPLE_EVIDENCE[1],
				id: 'E3',
				title: 'Web One',
				url: 'https://one.example.org',
				domain: 'one.example.org',
			},
			{
				...SAMPLE_EVIDENCE[1],
				id: 'E4',
				title: 'Web Two',
				url: 'https://two.example.org',
				domain: 'two.example.org',
			},
			{
				...SAMPLE_EVIDENCE[1],
				id: 'E5',
				title: 'Web Three',
				url: 'https://three.example.org',
				domain: 'three.example.org',
			},
		];
		const webCitationNumbers = { E3: 1, E4: 2, E5: 3 };

		// [2](E4)와 E2를 삭제, 표 내부 이스케이프 동명 위키링크(E1) 및 [1][3] 유지
		// 코드블록·인라인코드·마크다운 링크 [2](url)·참조 정의 [2]: url·무관 위키링크는 무시
		const edited = [
			'| Item | Ref |',
			'| --- | --- |',
			'| Row | [[FolderA/Summary\\|Summary]] |',
			'',
			'Claims [1][3] and [[My Personal Note]] plus [2](https://other.example.com).',
			'Inline `[2]` and `[[FolderB/Summary|Summary]]` must be ignored.',
			'[2]: https://ref.example.com',
			'```md',
			'[[FolderB/Summary|Summary]] [2]',
			'```',
		].join('\n');

		const reconciled = reconcileEditedDraftCitations({
			bodyMarkdown: edited,
			evidence,
			webCitationNumbers,
			prevUsedEvidenceIds: ['E1', 'E2', 'E3', 'E4', 'E5'],
		});
		expect(reconciled.usedEvidenceIds).toEqual(['E1', 'E3', 'E5']);
		expect(reconciled.unusedEvidenceIds).toEqual(['E2', 'E4']);
		expect(reconciled.referencesMarkdown).toContain('[[FolderA/Summary|Summary]]');
		expect(reconciled.referencesMarkdown).not.toContain('FolderB/Summary');
		expect(reconciled.referencesMarkdown).toContain('1. [Web One](https://one.example.org)');
		expect(reconciled.referencesMarkdown).not.toContain('Web Two');
		expect(reconciled.referencesMarkdown).toContain('3. [Web Three](https://three.example.org)');

		// [2] 복원 시 다시 포함됨
		const restored = reconcileEditedDraftCitations({
			bodyMarkdown: `${edited}\n\nRestored [2].`,
			evidence,
			webCitationNumbers,
			prevUsedEvidenceIds: reconciled.usedEvidenceIds,
		});
		expect(restored.usedEvidenceIds).toEqual(['E1', 'E3', 'E4', 'E5']);

		// 모든 인용 제거 시 빈 referencesMarkdown
		const cleared = reconcileEditedDraftCitations({
			bodyMarkdown: 'No citations left here.',
			evidence,
			webCitationNumbers,
		});
		expect(cleared.usedEvidenceIds).toEqual([]);
		expect(cleared.unusedEvidenceIds).toEqual(['E1', 'E2', 'E3', 'E4', 'E5']);
		expect(cleared.referencesMarkdown).toBe('');
	});

	it('대소문자 무관 [e1], 범위 [E1-E3]/[E1–E3], 혼합 묶음, 역순·초대형 비정상 범위를 안전하게 처리한다', () => {
		const evidence: ResearchEvidenceItem[] = [
			{ ...SAMPLE_EVIDENCE[0], id: 'E1', title: 'Note 1', path: 'Note 1.md' },
			{ ...SAMPLE_EVIDENCE[1], id: 'E2', title: 'Web 2', url: 'https://2.example.org', domain: '2.example.org' },
			{ ...SAMPLE_EVIDENCE[1], id: 'E3', title: 'Web 3', url: 'https://3.example.org', domain: '3.example.org' },
			{ ...SAMPLE_EVIDENCE[1], id: 'E4', title: 'Web 4', url: 'https://4.example.org', domain: '4.example.org' },
		];

		// 소문자 [e1] + 하이픈 범위 [E2-E3] + 엔대시 범위 [E3–E4] + 혼합 묶음 [e1, e2-e3]
		const basic = verifyAndFormatCitations(
			'Single [e1]. Range [E2-E3]. En-dash [E3–E4]. Mixed [e1, e2-e3].',
			evidence,
		);
		expect(basic.verifiedMarkdown).toBe(
			'Single [[Note 1]]. Range [1][2]. En-dash [2][3]. Mixed [[Note 1]] [1][2].',
		);
		expect(basic.usedEvidenceIds).toEqual(['E1', 'E2', 'E3', 'E4']);
		expect(basic.strippedHallucinatedIds).toEqual([]);

		// 초대형 비정상 범위 [E1-E99999] → 유효 최대 ID(E4)까지만 확장하고 E99999만 환각 기록
		const huge = verifyAndFormatCitations('Huge [E1-E99999].', evidence);
		expect(huge.usedEvidenceIds).toEqual(['E1', 'E2', 'E3', 'E4']);
		expect(huge.strippedHallucinatedIds).toEqual(['E99999']);
		expect(huge.strippedHallucinatedIds).toHaveLength(1);

		// 역순 범위 [E3-E1] → 개별 끝점(E3, E1)만 처리
		const reversed = verifyAndFormatCitations('Rev [E3-E1].', evidence);
		expect(reversed.usedEvidenceIds).toEqual(['E1', 'E3']);
		expect(reversed.unusedEvidenceIds).toEqual(['E2', 'E4']);
	});
});
