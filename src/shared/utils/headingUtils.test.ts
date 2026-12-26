import { describe, it, expect } from 'vitest';
import {
	parseMarkdownHeadings,
	normalizeHeadingQuery,
	findHeadingSection,
	applyHeadingEdit,
} from './headingUtils';

describe('headingUtils', () => {
	const sampleDoc = [
		'---',
		'title: Sample',
		'# yaml comment should be ignored',
		'---',
		'# Project A',
		'Intro text',
		'```markdown',
		'## Fake Heading Inside Code Fence',
		'```',
		'## Tasks',
		'- [ ] Task A',
		'### Subtasks',
		'- [ ] Subtask A1',
		'',
		'# Project B',
		'## Tasks',
		'- [ ] Task B',
	].join('\n');

	it('프론트매터와 코드 펜스 내부의 # 줄을 무시하고 실제 헤딩과 경로를 파싱한다', () => {
		const headings = parseMarkdownHeadings(sampleDoc.split('\n'));
		expect(headings.map((h) => h.pathParts.join(' > '))).toEqual([
			'Project A',
			'Project A > Tasks',
			'Project A > Tasks > Subtasks',
			'Project B',
			'Project B > Tasks',
		]);
	});

	it('normalizeHeadingQuery가 # 접두사와 계층 구분자(>)를 정규화한다', () => {
		expect(normalizeHeadingQuery('## Tasks')).toEqual(['Tasks']);
		expect(normalizeHeadingQuery(' # Project A > ## Tasks ')).toEqual(['Project A', 'Tasks']);
	});

	it('findHeadingSection이 하위 헤딩을 포함한 섹션 경계를 계산하고 동명 헤딩 모호성을 감지한다', () => {
		const ambiguous = findHeadingSection(sampleDoc, 'Tasks');
		expect(ambiguous.ok).toBe(false);
		if (!ambiguous.ok) {
			expect(ambiguous.reason).toBe('ambiguous');
			expect(ambiguous.message).toContain('Project A > Tasks');
			expect(ambiguous.message).toContain('Project B > Tasks');
		}

		// 경로 지정 매칭 시 하위 ### Subtasks까지 포함하고 # Project B 직전에서 끊김
		const byPath = findHeadingSection(sampleDoc, 'Project A > Tasks');
		expect(byPath.ok).toBe(true);
		if (byPath.ok) {
			const sliced = byPath.lines.slice(byPath.section.startLineIndex, byPath.section.endLineIndex).join('\n');
			expect(sliced).toContain('## Tasks');
			expect(sliced).toContain('### Subtasks');
			expect(sliced).not.toContain('# Project B');
		}

		// occurrence 지정 매칭
		const second = findHeadingSection(sampleDoc, 'Tasks', 2);
		expect(second.ok).toBe(true);
		if (second.ok) {
			expect(second.section.pathParts).toEqual(['Project B', 'Tasks']);
		}
	});

	it('applyHeadingEdit이 end/start/replace/createIfMissing과 CRLF를 정확히 처리한다', () => {
		// end: 기존 후행 빈 줄 앞에 삽입해 다음 헤딩과 간격 유지
		const endRes = applyHeadingEdit(sampleDoc, {
			heading: 'Project A > Tasks',
			insertContent: '- [ ] Added at end',
			position: 'end',
		});
		expect(endRes.ok).toBe(true);
		if (endRes.ok) {
			expect(endRes.proposedContent).toContain('- [ ] Subtask A1\n- [ ] Added at end\n\n# Project B');
		}

		// start: 헤딩 바로 다음 줄에 삽입
		const startRes = applyHeadingEdit(sampleDoc, {
			heading: 'Project B > Tasks',
			insertContent: '- [ ] First B',
			position: 'start',
		});
		expect(startRes.ok).toBe(true);
		if (startRes.ok) {
			expect(startRes.proposedContent).toContain('## Tasks\n- [ ] First B\n- [ ] Task B');
		}

		// replace: 섹션 본문만 교체하고 다음 헤딩 유지
		const replaceRes = applyHeadingEdit(sampleDoc, {
			heading: 'Project A > Tasks',
			insertContent: 'Replaced body',
			position: 'replace',
		});
		expect(replaceRes.ok).toBe(true);
		if (replaceRes.ok) {
			expect(replaceRes.proposedContent).toContain('## Tasks\nReplaced body\n\n# Project B');
			expect(replaceRes.proposedContent).not.toContain('Subtask A1');
		}

		// createIfMissing + CRLF 보존
		const crlfDoc = '# Top\r\nHello';
		const createRes = applyHeadingEdit(crlfDoc, {
			heading: 'Notes',
			insertContent: 'Line 1\nLine 2',
			position: 'end',
			createIfMissing: true,
			headingLevel: 3,
		});
		expect(createRes.ok).toBe(true);
		if (createRes.ok) {
			expect(createRes.createdHeading).toBe(true);
			expect(createRes.proposedContent).toBe('# Top\r\nHello\r\n\r\n### Notes\r\nLine 1\r\nLine 2');
		}
	});

	it('콜아웃/인용구 삽입 시 start의 lazy continuation과 end의 인용구 병합을 빈 줄로 방지한다', () => {
		const morningDoc = '## Briefing\n일반 문단 텍스트입니다.\n\n## Next';
		const startQuote = applyHeadingEdit(morningDoc, {
			heading: 'Briefing',
			insertContent: '> [!tip]- Morning Briefing (2026-12-26)\n> - Task 1',
			position: 'start',
		});
		expect(startQuote.ok).toBe(true);
		if (startQuote.ok) {
			expect(startQuote.proposedContent).toBe(
				'## Briefing\n> [!tip]- Morning Briefing (2026-12-26)\n> - Task 1\n\n일반 문단 텍스트입니다.\n\n## Next',
			);
		}

		const eveningDoc = '## Wrap-up\n> 기존 인용구입니다.\n\n## Next';
		const endQuote = applyHeadingEdit(eveningDoc, {
			heading: 'Wrap-up',
			insertContent: '> [!summary]- Evening Wrap-up (2026-12-26)\n> - Done 1',
			position: 'end',
		});
		expect(endQuote.ok).toBe(true);
		if (endQuote.ok) {
			expect(endQuote.proposedContent).toBe(
				'## Wrap-up\n> 기존 인용구입니다.\n\n> [!summary]- Evening Wrap-up (2026-12-26)\n> - Done 1\n\n## Next',
			);
		}

		const explicitSep = applyHeadingEdit('## Notes\nParagraph A\n', {
			heading: 'Notes',
			insertContent: 'Paragraph B',
			position: 'end',
			ensureBlockSeparation: true,
		});
		expect(explicitSep.ok).toBe(true);
		if (explicitSep.ok) {
			expect(explicitSep.proposedContent).toBe('## Notes\nParagraph A\n\nParagraph B\n');
		}
	});
});
