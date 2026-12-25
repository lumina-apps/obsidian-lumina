import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { Platform, TFile, type App } from 'obsidian';
import { approvalManager } from '../../../core/store/approvalStore';
import {
	applyMocBacklinksWithApproval,
	buildMocBacklinkProposal,
} from '../../../core/vault/backlinkAppender';

describe('backlinkAppender (A안 MOC 역링크 반영)', () => {
	beforeEach(() => {
		vi.restoreAllMocks();
	});

	afterEach(() => {
		(Platform as { isMobile: boolean }).isMobile = false;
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

	it('모바일에서 이미 열린 MOC 탭과 미열림 MOC 파일 모두 승인 직전 포커스 및 revealLeaf를 호출한다', async () => {
		(Platform as { isMobile: boolean }).isMobile = true;

		const openMoc = new TFile();
		openMoc.path = 'MOC/Open.md';
		openMoc.basename = 'Open';

		const closedMoc = new TFile();
		closedMoc.path = 'MOC/Closed.md';
		closedMoc.basename = 'Closed';

		const existingLeaf = {
			view: { file: openMoc },
			openFile: vi.fn(),
		};
		const newLeaf = {
			view: { file: undefined as TFile | undefined },
			openFile: vi.fn(async (f: TFile) => {
				newLeaf.view.file = f;
			}),
		};
		const setActiveLeaf = vi.fn();
		const revealLeaf = vi.fn().mockResolvedValue(undefined);
		const getLeaf = vi.fn().mockReturnValue(newLeaf);

		const files: Record<string, string> = {
			'MOC/Open.md': '# Open\n## 자료\n',
			'MOC/Closed.md': '# Closed\n## 자료\n',
		};

		const app = {
			vault: {
				getAbstractFileByPath: vi.fn((p: string) => {
					if (p === openMoc.path) return openMoc;
					if (p === closedMoc.path) return closedMoc;
					return null;
				}),
				read: vi.fn(async (f: TFile) => files[f.path]),
				modify: vi.fn(async (f: TFile, next: string) => {
					files[f.path] = next;
				}),
			},
			workspace: {
				getLeavesOfType: vi.fn().mockReturnValue([existingLeaf]),
				getLeaf,
				setActiveLeaf,
				revealLeaf,
			},
		} as unknown as App;

		const callOrder: string[] = [];
		setActiveLeaf.mockImplementation((leaf) => {
			callOrder.push(leaf === existingLeaf ? 'focus-open' : 'focus-closed');
		});
		vi.spyOn(approvalManager, 'requestApproval').mockImplementation(async (filePath) => {
			callOrder.push(`approve-${filePath}`);
			return { approved: false, content: '' };
		});

		await applyMocBacklinksWithApproval(
			app,
			[
				{ path: 'MOC/Open.md', basename: 'Open', sectionHeading: '자료' },
				{ path: 'MOC/Closed.md', basename: 'Closed', sectionHeading: '자료' },
			],
			'New Capture',
		);

		expect(getLeaf).toHaveBeenCalledTimes(1);
		expect(getLeaf).toHaveBeenCalledWith('tab');
		expect(newLeaf.openFile).toHaveBeenCalledWith(closedMoc);
		expect(setActiveLeaf).toHaveBeenNthCalledWith(1, existingLeaf, { focus: true });
		expect(setActiveLeaf).toHaveBeenNthCalledWith(2, newLeaf, { focus: true });
		expect(revealLeaf).toHaveBeenNthCalledWith(1, existingLeaf);
		expect(revealLeaf).toHaveBeenNthCalledWith(2, newLeaf);
		expect(callOrder).toEqual([
			'focus-open',
			'approve-MOC/Open.md',
			'focus-closed',
			'approve-MOC/Closed.md',
		]);
	});
});
