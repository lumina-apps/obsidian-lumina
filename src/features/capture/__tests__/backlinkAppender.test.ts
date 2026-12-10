import { describe, it, expect, vi, beforeEach } from 'vitest';
import { TFile, type App } from 'obsidian';
import { approvalManager } from '../../../core/store/approvalStore';
import {
	applyMocBacklinksWithApproval,
	buildMocBacklinkProposal,
} from '../linking/backlinkAppender';

describe('backlinkAppender (A안 MOC 역링크 반영)', () => {
	beforeEach(() => {
		vi.restoreAllMocks();
	});

	it('지정 섹션이 존재하면 해당 섹션 끝에 링크를 삽입하고 원본 줄바꿈(CRLF)을 보존한다', () => {
		const base = '# AI MOC\r\n\r\n## 자료\r\n- [[Old Note]]\r\n\r\n## 메모\r\nBody\r\n';
		const res = buildMocBacklinkProposal(base, 'Attention Paper', '자료');

		expect(res.alreadyLinked).toBe(false);
		expect(res.changed).toBe(true);
		expect(res.proposedContent).toBe(
			'# AI MOC\r\n\r\n## 자료\r\n- [[Old Note]]\r\n- [[Attention Paper]]\r\n\r\n## 메모\r\nBody\r\n',
		);
	});

	it('지정 섹션이 없으면 파일 맨 끝에 새 섹션을 생성해 링크를 추가한다', () => {
		const base = '# AI MOC\n\nExisting content.\n';
		const res = buildMocBacklinkProposal(base, 'New Note', '참고 자료');

		expect(res.changed).toBe(true);
		expect(res.proposedContent).toBe('# AI MOC\n\nExisting content.\n\n## 참고 자료\n- [[New Note]]\n');
	});

	it('섹션 헤딩이 비어 있으면 파일 맨 끝에 추가하고, 이미 링크가 있으면 중복 삽입을 건너뛴다', () => {
		const base = '# Hub\n- [[Existing]]\n';
		const appended = buildMocBacklinkProposal(base, 'New Note', '');
		expect(appended.proposedContent).toBe('# Hub\n- [[Existing]]\n- [[New Note]]\n');

		const dup = buildMocBacklinkProposal('# Hub\n- [[New Note|Alias]]\n', 'New Note', '자료');
		expect(dup.alreadyLinked).toBe(true);
		expect(dup.changed).toBe(false);
	});

	it('applyMocBacklinksWithApproval은 approvalManager 승인을 통과한 MOC만 수정한다', async () => {
		const mocA = new TFile();
		mocA.path = 'MOC/AI.md';
		mocA.basename = 'AI';

		const mocB = new TFile();
		mocB.path = 'MOC/ML.md';
		mocB.basename = 'ML';

		const files: Record<string, string> = {
			'MOC/AI.md': '# AI\n## 자료\n',
			'MOC/ML.md': '# ML\n## 자료\n',
		};

		const modifySpy = vi.fn(async (f: TFile, next: string) => {
			files[f.path] = next;
		});

		const app = {
			vault: {
				getAbstractFileByPath: vi.fn((p: string) => {
					if (p === mocA.path) return mocA;
					if (p === mocB.path) return mocB;
					return null;
				}),
				read: vi.fn(async (f: TFile) => files[f.path]),
				modify: modifySpy,
			},
		} as unknown as App;

		const reqSpy = vi
			.spyOn(approvalManager, 'requestApproval')
			.mockResolvedValueOnce({
				approved: true,
				content: '# AI\n## 자료\n- [[Captured Note]]\n',
			})
			.mockResolvedValueOnce({
				approved: false,
				content: '',
			});

		const result = await applyMocBacklinksWithApproval(
			app,
			[
				{ path: 'MOC/AI.md', basename: 'AI', sectionHeading: '자료' },
				{ path: 'MOC/ML.md', basename: 'ML', sectionHeading: '자료' },
				{ path: 'MOC/Missing.md', basename: 'Missing', sectionHeading: '자료' },
			],
			'Captured Note',
		);

		expect(reqSpy).toHaveBeenCalledTimes(2);
		expect(modifySpy).toHaveBeenCalledTimes(1);
		expect(files['MOC/AI.md']).toContain('[[Captured Note]]');
		expect(files['MOC/ML.md']).toBe('# ML\n## 자료\n');
		expect(result).toEqual({
			applied: ['MOC/AI.md'],
			skipped: ['MOC/Missing.md'],
			rejected: ['MOC/ML.md'],
		});
	});

	it('배치 저장된 여러 노트 목록을 전달하면 이미 연결된 노트를 제외하고 1회 Diff 승인으로 일괄 추가한다', () => {
		const base = '# Batch Hub\n## 자료\n- [[Batch 1]]\n';
		const proposal = buildMocBacklinkProposal(base, ['Batch 1', 'Batch 2', 'Batch 3'], '자료');
		expect(proposal.changed).toBe(true);
		expect(proposal.proposedContent).toBe(
			'# Batch Hub\n## 자료\n- [[Batch 1]]\n- [[Batch 2]]\n- [[Batch 3]]\n',
		);
	});
});
