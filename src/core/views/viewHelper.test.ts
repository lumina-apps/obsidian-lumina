import { describe, it, expect, vi } from 'vitest';
import type { Workspace, WorkspaceLeaf } from 'obsidian';
import { activateMainView } from './viewHelper';

function createMockLeaf(): WorkspaceLeaf {
	return {
		setViewState: vi.fn().mockResolvedValue(undefined),
	} as unknown as WorkspaceLeaf;
}

describe('activateMainView', () => {
	it('이미 열린 동일 뷰가 있으면 새 탭을 만들지 않고 기존 leaf를 포커스한다', async () => {
		const existingLeaf = createMockLeaf();
		const getLeaf = vi.fn();
		const revealLeaf = vi.fn().mockResolvedValue(undefined);
		const workspace = {
			getLeavesOfType: vi.fn(() => [existingLeaf]),
			getLeaf,
			revealLeaf,
		} as unknown as Workspace;

		await activateMainView(workspace, 'lumina-vault-health');

		expect(getLeaf).not.toHaveBeenCalled();
		expect(revealLeaf).toHaveBeenCalledWith(existingLeaf);
	});

	it('rootSplit이 없는 단순 환경에서 정상적으로 workspace.getLeaf("tab")으로 새 탭을 연다', async () => {
		const newLeaf = createMockLeaf();
		const getLeaf = vi.fn(() => newLeaf);
		const revealLeaf = vi.fn().mockResolvedValue(undefined);
		const workspace = {
			getLeavesOfType: vi.fn(() => []),
			getLeaf,
			revealLeaf,
		} as unknown as Workspace;

		await activateMainView(workspace, 'lumina-split-chat');

		expect(getLeaf).toHaveBeenCalledWith('tab');
		expect(newLeaf.setViewState).toHaveBeenCalledWith({
			type: 'lumina-split-chat',
			active: true,
		});
		expect(revealLeaf).toHaveBeenCalledWith(newLeaf);
	});

	it('rootSplit에 기존 루트 leaf가 있으면 setActiveLeaf 후 getLeaf("tab")으로 새 탭을 연다', async () => {
		const existingRootLeaf = createMockLeaf();
		const newTabLeaf = createMockLeaf();
		const rootSplit = { id: 'root-split' };
		const setActiveLeaf = vi.fn();
		const getLeaf = vi.fn(() => newTabLeaf);
		const revealLeaf = vi.fn().mockResolvedValue(undefined);
		const workspace = {
			getLeavesOfType: vi.fn(() => []),
			rootSplit,
			getMostRecentLeaf: vi.fn(() => existingRootLeaf),
			setActiveLeaf,
			getLeaf,
			revealLeaf,
		} as unknown as Workspace;

		await activateMainView(workspace, 'lumina-vault-health');

		expect(setActiveLeaf).toHaveBeenCalledWith(existingRootLeaf, { focus: true });
		expect(getLeaf).toHaveBeenCalledWith('tab');
		expect(newTabLeaf.setViewState).toHaveBeenCalledWith({
			type: 'lumina-vault-health',
			active: true,
		});
		expect(revealLeaf).toHaveBeenCalledWith(newTabLeaf);
	});

	it('rootSplit에 열린 탭이 0개이면 getLeaf(false)로 사이드바를 잡지 않고 createLeafInParent(rootSplit, 0)로 생성한다', async () => {
		const rootLeaf = createMockLeaf();
		const rootSplit = { id: 'root-split' };
		const getLeaf = vi.fn(() => createMockLeaf());
		const createLeafInParent = vi.fn(() => rootLeaf);
		const revealLeaf = vi.fn().mockResolvedValue(undefined);
		const workspace = {
			getLeavesOfType: vi.fn(() => []),
			rootSplit,
			getMostRecentLeaf: vi.fn(() => null),
			iterateRootLeaves: vi.fn(),
			getLeaf,
			createLeafInParent,
			revealLeaf,
		} as unknown as Workspace;

		await activateMainView(workspace, 'lumina-split-chat');

		expect(createLeafInParent).toHaveBeenCalledWith(rootSplit, 0);
		expect(getLeaf).not.toHaveBeenCalled();
		expect(rootLeaf.setViewState).toHaveBeenCalledWith({
			type: 'lumina-split-chat',
			active: true,
		});
		expect(revealLeaf).toHaveBeenCalledWith(rootLeaf);
	});

	it('rootSplit이 없고 getLeaf("tab")이 "No tab group found." 오류를 던지면 getLeaf(false)로 폴백한다', async () => {
		const fallbackLeaf = createMockLeaf();
		const getLeaf = vi.fn((arg?: unknown) => {
			if (arg === 'tab') {
				throw new Error('No tab group found.');
			}
			return fallbackLeaf;
		});
		const revealLeaf = vi.fn().mockResolvedValue(undefined);
		const workspace = {
			getLeavesOfType: vi.fn(() => []),
			getLeaf,
			revealLeaf,
		} as unknown as Workspace;

		await activateMainView(workspace, 'lumina-vault-health');

		expect(getLeaf).toHaveBeenNthCalledWith(1, 'tab');
		expect(getLeaf).toHaveBeenNthCalledWith(2, false);
		expect(fallbackLeaf.setViewState).toHaveBeenCalledWith({
			type: 'lumina-vault-health',
			active: true,
		});
		expect(revealLeaf).toHaveBeenCalledWith(fallbackLeaf);
	});

	it('createLeafInParent가 예외를 던져도 getLeaf("tab") / getLeaf(false) 폴백으로 안전하게 복구한다', async () => {
		const fallbackLeaf = createMockLeaf();
		const rootSplit = { id: 'root-split' };
		const createLeafInParent = vi.fn(() => {
			throw new Error('Internal rootSplit error');
		});
		const getLeaf = vi.fn((arg?: unknown) => {
			if (arg === 'tab') {
				throw new Error('No tab group found.');
			}
			return fallbackLeaf;
		});
		const revealLeaf = vi.fn().mockResolvedValue(undefined);
		const workspace = {
			getLeavesOfType: vi.fn(() => []),
			rootSplit,
			getMostRecentLeaf: vi.fn(() => null),
			iterateRootLeaves: vi.fn(),
			createLeafInParent,
			getLeaf,
			revealLeaf,
		} as unknown as Workspace;

		await activateMainView(workspace, 'lumina-split-chat');

		expect(createLeafInParent).toHaveBeenCalledWith(rootSplit, 0);
		expect(getLeaf).toHaveBeenNthCalledWith(1, 'tab');
		expect(getLeaf).toHaveBeenNthCalledWith(2, false);
		expect(fallbackLeaf.setViewState).toHaveBeenCalledWith({
			type: 'lumina-split-chat',
			active: true,
		});
		expect(revealLeaf).toHaveBeenCalledWith(fallbackLeaf);
	});
});
