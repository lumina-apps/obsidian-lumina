import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';
import { tStore } from '../../../shared/locales/index';
import {
	approvalManager,
	approvalStore,
	type ApprovalRequest,
} from '../utils/approvalManager';
import InlineApprovalQueue from './InlineApprovalQueue.svelte';

/**
 * InlineApprovalQueue 컴포넌트 diff 청크 승인/거절 상태 전이 단위 테스트.
 */
describe('InlineApprovalQueue.svelte', () => {
	let container: HTMLDivElement;
	let mounted: Record<string, unknown> | null = null;

	beforeEach(() => {
		approvalStore.set({ queue: [], undoStack: [] });
		container = document.createElement('div');
		document.body.appendChild(container);
	});

	afterEach(() => {
		if (mounted) {
			void unmount(mounted);
			mounted = null;
		}
		approvalStore.set({ queue: [], undoStack: [] });
		container.remove();
		vi.restoreAllMocks();
	});

	function makeEditRequest(): ApprovalRequest {
		return {
			id: 'req-edit-1',
			filePath: 'Notes/Test.md',
			baseContent: 'old line 1\nkeep\nold line 2',
			proposedContent: 'new line 1\nkeep\nnew line 2',
			actionType: 'edit',
			chunks: [
				{
					id: 'chunk-1',
					status: 'pending',
					startLine: 1,
					changes: [
						{ value: 'old line 1\n', removed: true, added: false, count: 1 },
						{ value: 'new line 1\n', added: true, removed: false, count: 1 },
					],
				},
				{
					id: 'chunk-2',
					status: 'pending',
					startLine: 3,
					changes: [
						{ value: 'added standalone line\n', added: true, removed: false, count: 1 },
					],
				},
			],
			allChanges: [],
			resolve: vi.fn(),
		};
	}

	it('승인 대기 큐가 비어 있으면 아무 카드도 렌더링하지 않는다', () => {
		mounted = mount(InlineApprovalQueue, {
			target: container,
			props: { tStore },
		});
		flushSync();

		expect(container.querySelectorAll('.lumina-inline-approval-card')).toHaveLength(0);
	});

	it('edit 요청에서 diff 청크 부분 수락·진행률 표시·전체 버튼 disabled 전이를 처리한다', () => {
		const acceptChunkSpy = vi.spyOn(approvalManager, 'acceptChunk').mockImplementation(() => undefined);
		const rejectChunkSpy = vi.spyOn(approvalManager, 'rejectChunk').mockImplementation(() => undefined);

		const req = makeEditRequest();
		approvalStore.set({ queue: [req], undoStack: [] });

		mounted = mount(InlineApprovalQueue, {
			target: container,
			props: { tStore },
		});
		flushSync();

		expect(container.querySelectorAll('.lumina-diff-chunk')).toHaveLength(2);
		expect(container.querySelector('.lumina-diff-line--merged')).not.toBeNull();
		expect(container.querySelector('.lumina-diff-inline-removed')).not.toBeNull();
		expect(container.querySelector('.lumina-diff-inline-added')).not.toBeNull();
		expect(container.querySelector('.lumina-diff-line--added')).not.toBeNull();

		// 1번 청크 Accept 클릭
		const acceptChunkBtns = container.querySelectorAll<HTMLButtonElement>('.lumina-inline-approval-btn-accept-chunk');
		acceptChunkBtns[0].click();
		expect(acceptChunkSpy).toHaveBeenCalledWith('req-edit-1', 'chunk-1');

		// 1번 청크를 accepted 상태로 갱신 -> 1/2 진행 배지 표시 및 전체 버튼 활성화 유지
		approvalStore.set({
			queue: [
				{
					...req,
					chunks: [
						{ ...req.chunks[0], status: 'accepted' },
						req.chunks[1],
					],
				},
			],
			undoStack: [],
		});
		flushSync();

		expect(container.querySelector('.lumina-inline-approval-progress-text')?.textContent?.trim()).toBe('1/2');
		const rejectAllBtn = container.querySelector('.lumina-inline-approval-btn-reject') as HTMLButtonElement;
		const acceptAllBtn = container.querySelector('.lumina-inline-approval-footer .mod-cta') as HTMLButtonElement;
		expect(rejectAllBtn.disabled).toBe(false);
		expect(acceptAllBtn.disabled).toBe(false);

		// 2번 청크 Reject 클릭 및 두 청크 모두 결정 완료 시 전체 버튼 disabled 전환
		const rejectChunkBtns = container.querySelectorAll<HTMLButtonElement>('.lumina-inline-approval-btn-reject-chunk');
		rejectChunkBtns[0].click();
		expect(rejectChunkSpy).toHaveBeenCalledWith('req-edit-1', 'chunk-2');

		approvalStore.set({
			queue: [
				{
					...req,
					chunks: [
						{ ...req.chunks[0], status: 'accepted' },
						{ ...req.chunks[1], status: 'rejected' },
					],
				},
			],
			undoStack: [],
		});
		flushSync();

		expect(rejectAllBtn.disabled).toBe(true);
		expect(acceptAllBtn.disabled).toBe(true);
	});

	it('create_note 요청의 코드 프리뷰를 렌더링하고 Accept All / Reject All 동작을 호출한다', () => {
		const acceptAllSpy = vi.spyOn(approvalManager, 'acceptAll').mockImplementation(() => undefined);
		const rejectAllSpy = vi.spyOn(approvalManager, 'rejectAll').mockImplementation(() => undefined);

		const req: ApprovalRequest = {
			id: 'req-create-1',
			filePath: 'Notes/NewNote.md',
			baseContent: '',
			proposedContent: '# New Title',
			actionType: 'create_note',
			metadata: { content: '# New Title\nBody' },
			chunks: [],
			allChanges: [],
			resolve: vi.fn(),
		};
		approvalStore.set({ queue: [req], undoStack: [] });

		mounted = mount(InlineApprovalQueue, {
			target: container,
			props: { tStore },
		});
		flushSync();

		expect(container.querySelector('.lumina-inline-approval-code')?.textContent).toContain('# New Title');

		const rejectBtn = container.querySelector('.lumina-inline-approval-btn-reject') as HTMLButtonElement;
		const acceptBtn = container.querySelector('.lumina-inline-approval-footer .mod-cta') as HTMLButtonElement;
		acceptBtn.click();
		rejectBtn.click();

		expect(acceptAllSpy).toHaveBeenCalledWith('req-create-1');
		expect(rejectAllSpy).toHaveBeenCalledWith('req-create-1');
	});

	it('frontmatter 배치(entries) 및 단일 키 폴백 메타데이터를 모두 렌더링한다', () => {
		const batchReq: ApprovalRequest = {
			id: 'req-fm-batch',
			filePath: 'Notes/Frontmatter.md',
			baseContent: '',
			proposedContent: '',
			actionType: 'frontmatter',
			metadata: {
				key: 'status, obsolete',
				value: 'status: active, obsolete: (deleted)',
				entries: [
					{ key: 'status', value: 'active', deleted: false },
					{ key: 'obsolete', value: '(deleted)', deleted: true },
				],
			},
			chunks: [],
			allChanges: [],
			resolve: vi.fn(),
		};
		const legacyReq: ApprovalRequest = {
			id: 'req-fm-legacy',
			filePath: 'Notes/Legacy.md',
			baseContent: '',
			proposedContent: '',
			actionType: 'frontmatter',
			metadata: { key: 'author', value: 'Haein' },
			chunks: [],
			allChanges: [],
			resolve: vi.fn(),
		};
		approvalStore.set({ queue: [batchReq, legacyReq], undoStack: [] });

		mounted = mount(InlineApprovalQueue, {
			target: container,
			props: { tStore },
		});
		flushSync();

		const fmListItems = container.querySelectorAll('.lumina-inline-approval-fm-list li');
		expect(fmListItems).toHaveLength(2);
		expect(fmListItems[0].textContent).toContain('status');
		expect(fmListItems[0].textContent).toContain('active');
		expect(container.querySelector('.lumina-inline-approval-fm-deleted')?.textContent).toBe('(deleted)');
		expect(container.textContent).toContain('author → Haein');
	});
});
