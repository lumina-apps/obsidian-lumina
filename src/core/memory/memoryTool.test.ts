import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
	DELETE_MEMORY_TOOL_NAME,
	SAVE_MEMORY_TOOL_NAME,
	SEARCH_MEMORY_TOOL_NAME,
	UPDATE_MEMORY_TOOL_NAME,
	executeLongTermMemoryTool,
	getLongTermMemoryReadToolDefinitions,
	getLongTermMemoryToolDefinitions,
} from './memoryTool';
import type { MemoryManager } from './memoryManager';
import { approvalManager } from '../store/approvalStore';

vi.mock('../store/approvalStore', () => ({
	approvalManager: {
		requestActionApproval: vi.fn(),
	},
}));

function createMockMemoryManager() {
	const manager = {
		getScopeEntries: vi.fn(async () => ({
			filePath: 'Lumina/Memory/global.md',
			entries: [{ id: 'm1', content: '기존 기억', scope: 'global' as const }],
		})),
		saveMemory: vi.fn(async () => ({
			entry: { id: 'm2', content: '새 기억', scope: 'global' as const },
			deduplicated: false,
			event: {
				id: 'evt-1',
				action: 'save' as const,
				scope: 'global' as const,
				entryId: 'm2',
				content: '새 기억',
				filePath: 'Lumina/Memory/global.md',
			},
		})),
		updateMemory: vi.fn(async () => ({
			entry: { id: 'm1', content: '바뀐 기억', scope: 'global' as const },
			event: {
				id: 'evt-2',
				action: 'update' as const,
				scope: 'global' as const,
				entryId: 'm1',
				content: '바뀐 기억',
				previousContent: '기존 기억',
				filePath: 'Lumina/Memory/global.md',
			},
		})),
		deleteMemory: vi.fn(async () => ({
			deleted: { id: 'm1', content: '기존 기억', scope: 'global' as const },
			event: {
				id: 'evt-3',
				action: 'delete' as const,
				scope: 'global' as const,
				entryId: 'm1',
				content: '기존 기억',
				filePath: 'Lumina/Memory/global.md',
			},
		})),
		searchMemories: vi.fn(async () => [
			{
				entry: { id: 'm1', content: '오래된 핵심 선호: 한국어', scope: 'global' as const },
				score: 1.2,
			},
		]),
	};
	return manager as unknown as MemoryManager;
}

describe('memoryTool', () => {
	beforeEach(() => {
		vi.clearAllMocks();
	});

	it('3종의 장기메모리 내장 도구 정의를 반환한다', () => {
		const defs = getLongTermMemoryToolDefinitions();
		expect(defs.map((d) => d.name)).toEqual([
			SAVE_MEMORY_TOOL_NAME,
			UPDATE_MEMORY_TOOL_NAME,
			DELETE_MEMORY_TOOL_NAME,
		]);
	});

	it('auto 모드에서는 승인 요청 없이 즉시 저장하고 이벤트를 반환한다', async () => {
		const manager = createMockMemoryManager();
		const res = await executeLongTermMemoryTool(
			SAVE_MEMORY_TOOL_NAME,
			{ scope: 'global', content: '새 기억' },
			{ memoryManager: manager, writeMode: 'auto' },
		);

		expect(approvalManager.requestActionApproval).not.toHaveBeenCalled();
		expect(res.text).toContain('[Memory Saved: m2 (global)]');
		expect(res.event?.entryId).toBe('m2');
	});

	it('approval 모드에서 사용자가 거절하면 파일을 수정하지 않고 이벤트를 남기지 않는다', async () => {
		vi.mocked(approvalManager.requestActionApproval).mockResolvedValue(false);
		const manager = createMockMemoryManager();

		const res = await executeLongTermMemoryTool(
			UPDATE_MEMORY_TOOL_NAME,
			{ scope: 'global', id: 'm1', content: '바뀐 기억' },
			{ memoryManager: manager, writeMode: 'approval' },
		);

		expect(approvalManager.requestActionApproval).toHaveBeenCalledWith(
			'memory',
			'Lumina/Memory/global.md',
			expect.objectContaining({
				action: 'update',
				scope: 'global',
				entryId: 'm1',
				previousContent: '기존 기억',
				content: '바뀐 기억',
			}),
			expect.any(Object),
		);
		expect(manager.updateMemory).not.toHaveBeenCalled();
		expect(res.event).toBeUndefined();
		expect(res.text).toContain('rejected');
	});

	it('approval 모드에서 사용자가 승인하면 삭제를 실행하고 이벤트를 반환한다', async () => {
		vi.mocked(approvalManager.requestActionApproval).mockResolvedValue(true);
		const manager = createMockMemoryManager();

		const res = await executeLongTermMemoryTool(
			DELETE_MEMORY_TOOL_NAME,
			{ scope: 'global', id: 'm1' },
			{ memoryManager: manager, writeMode: 'approval' },
		);

		expect(manager.deleteMemory).toHaveBeenCalledWith('global', 'm1', undefined, undefined);
		expect(res.event?.action).toBe('delete');
	});

	it('유사 중복 기억이 이미 존재하면 approval 모드에서도 승인 팝업 없이 update 안내를 반환한다', async () => {
		const manager = createMockMemoryManager();
		vi.mocked(manager.getScopeEntries).mockResolvedValue({
			filePath: 'Lumina/Memory/global.md',
			entries: [
				{
					id: 'm3',
					content: 'User prefers dark mode in Obsidian workspace',
					scope: 'global',
				},
			],
		});

		const res = await executeLongTermMemoryTool(
			SAVE_MEMORY_TOOL_NAME,
			{ scope: 'global', content: 'User prefers dark mode inside Obsidian workspace.' },
			{ memoryManager: manager, writeMode: 'approval' },
		);

		expect(approvalManager.requestActionApproval).not.toHaveBeenCalled();
		expect(manager.saveMemory).not.toHaveBeenCalled();
		expect(res.text).toContain('[Memory Similar Entry Exists: m3 (global)]');
		expect(res.text).toContain(UPDATE_MEMORY_TOOL_NAME);
	});

	it('읽기 전용 검색 도구 정의 1종을 별도로 제공하고 approval 모드에서도 승인 없이 검색한다', async () => {
		const readDefs = getLongTermMemoryReadToolDefinitions();
		expect(readDefs.map((d) => d.name)).toEqual([SEARCH_MEMORY_TOOL_NAME]);

		const manager = createMockMemoryManager();
		const res = await executeLongTermMemoryTool(
			SEARCH_MEMORY_TOOL_NAME,
			{ query: '한국어', scope: 'all', limit: 5 },
			{ memoryManager: manager, writeMode: 'approval' },
		);

		expect(approvalManager.requestActionApproval).not.toHaveBeenCalled();
		expect(manager.searchMemories).toHaveBeenCalledWith('한국어', {
			scope: 'all',
			projectId: undefined,
			limit: 5,
		});
		expect(res.text).toContain('[Long-Term Memory Search Results (1)]');
		expect(res.text).toContain('오래된 핵심 선호: 한국어');
	});

	it('save 시 숫자 변경 충돌 후보가 있으면 비차단 경고 안내를 덧붙이고 이벤트는 정상 반환한다', async () => {
		const manager = createMockMemoryManager();
		vi.mocked(manager.getScopeEntries).mockResolvedValue({
			filePath: 'Lumina/Memory/global.md',
			entries: [
				{
					id: 'm1',
					content: '로컬 개발 API 서버는 포트 3000번을 사용한다',
					scope: 'global',
				},
			],
		});
		vi.mocked(manager.saveMemory).mockResolvedValue({
			entry: {
				id: 'm2',
				content: '로컬 개발 API 서버는 포트 8080번을 사용한다',
				scope: 'global',
			},
			deduplicated: false,
			event: {
				id: 'evt-conflict',
				action: 'save',
				scope: 'global',
				entryId: 'm2',
				content: '로컬 개발 API 서버는 포트 8080번을 사용한다',
				filePath: 'Lumina/Memory/global.md',
			},
		});

		const res = await executeLongTermMemoryTool(
			SAVE_MEMORY_TOOL_NAME,
			{ scope: 'global', content: '로컬 개발 API 서버는 포트 8080번을 사용한다' },
			{ memoryManager: manager, writeMode: 'auto' },
		);

		expect(res.text).toContain('[Memory Saved: m2 (global)]');
		expect(res.text).toContain('[Potential Outdated/Conflicting Memories]');
		expect(res.text).toContain('[m1] 로컬 개발 API 서버는 포트 3000번을 사용한다');
		expect(res.event?.entryId).toBe('m2');
	});
});
