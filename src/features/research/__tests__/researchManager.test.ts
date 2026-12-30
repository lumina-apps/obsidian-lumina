import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { WorkspaceLeaf } from 'obsidian';
import type LuminaPlugin from '../../../main';
import { DEFAULT_SETTINGS } from '../../../core/settings/defaultSettings';
import * as entitlementStore from '../../../core/store/entitlementStore';
import { getResearchState, patchResearchState, resetResearchStore } from '../../../core/store/researchStore';
import * as viewHelper from '../../../core/views/viewHelper';
import { DEEP_RESEARCH_VIEW_TYPE } from '../../../shared/constants/viewTypes';
import { DeepResearchManager } from '../researchManager';

function createMockPlugin(): LuminaPlugin {
	return {
		app: {
			vault: {
				adapter: {
					exists: vi.fn().mockResolvedValue(false),
					read: vi.fn().mockResolvedValue(''),
					write: vi.fn().mockResolvedValue(undefined),
				},
			},
			workspace: {
				getLeavesOfType: vi.fn(() => []),
			},
		},
		settings: JSON.parse(JSON.stringify(DEFAULT_SETTINGS)),
		manifest: { dir: '.obsidian/plugins/lumina' },
		saveSettings: vi.fn().mockResolvedValue(undefined),
	} as unknown as LuminaPlugin;
}

describe('DeepResearchManager', () => {
	beforeEach(() => {
		vi.restoreAllMocks();
		resetResearchStore();
		vi.spyOn(entitlementStore, 'canUseFeature').mockReturnValue(true);
		vi.spyOn(viewHelper, 'activateMainView').mockResolvedValue(undefined);
	});

	it('init과 getController는 동일한 컨트롤러 인스턴스를 반환한다', () => {
		const manager = new DeepResearchManager(createMockPlugin());
		manager.init();
		const c1 = manager.getController();
		const c2 = manager.getController();
		expect(c1).toBe(c2);
		manager.destroy();
	});

	it('openStudio는 유휴 상태에서만 초기 주제를 프리필하고 권한이 없으면 무시한다', async () => {
		const plugin = createMockPlugin();
		const manager = new DeepResearchManager(plugin);

		await manager.openStudio('  Obsidian RAG  ');
		expect(getResearchState().topic).toBe('Obsidian RAG');
		expect(viewHelper.activateMainView).toHaveBeenCalledWith(plugin.app.workspace, DEEP_RESEARCH_VIEW_TYPE);

		// 이미 플랜이 존재하는 경우 기존 주제 보존
		patchResearchState({
			topic: 'Existing Topic',
			phase: 'plan-review',
			plan: {
				topic: 'Existing Topic',
				rationale: '',
				subQuestions: [],
				estimatedLlmCalls: 1,
				estimatedWebCalls: 0,
				totalPreflightVaultHits: 0,
			},
		});
		await manager.openStudio('New Topic Should Not Overwrite');
		expect(getResearchState().topic).toBe('Existing Topic');

		// 권한 없음 시 뷰 열기 생략
		vi.spyOn(entitlementStore, 'canUseFeature').mockReturnValue(false);
		vi.mocked(viewHelper.activateMainView).mockClear();
		await manager.openStudio('Blocked');
		expect(viewHelper.activateMainView).not.toHaveBeenCalled();

		manager.destroy();
	});

	it('cancelActiveRunIfNoOtherViews는 다른 열린 Studio 리프가 없을 때만 실행을 중단한다', () => {
		const leafA = { id: 'a' } as unknown as WorkspaceLeaf;
		const leafB = { id: 'b' } as unknown as WorkspaceLeaf;
		const plugin = createMockPlugin();
		const manager = new DeepResearchManager(plugin);
		const cancelSpy = vi.spyOn(manager.getController(), 'cancelActiveRun');

		vi.mocked(plugin.app.workspace.getLeavesOfType).mockReturnValue([leafA, leafB]);
		manager.cancelActiveRunIfNoOtherViews(leafA);
		expect(cancelSpy).not.toHaveBeenCalled();

		vi.mocked(plugin.app.workspace.getLeavesOfType).mockReturnValue([leafA]);
		manager.cancelActiveRunIfNoOtherViews(leafA);
		expect(cancelSpy).toHaveBeenCalledTimes(1);
		expect(cancelSpy).toHaveBeenCalledWith({ persistCheckpoint: true });

		manager.destroy();
		expect(getResearchState().topic).toBe('');
	});

	it('handleProDowngrade는 컨트롤러 생성 여부에 따라 Pro 실행을 중단하고 무료 옵션으로 보정한다', () => {
		vi.spyOn(entitlementStore, 'canUseProFeature').mockReturnValue(false);
		const plugin = createMockPlugin();
		const manager = new DeepResearchManager(plugin);

		// 컨트롤러 미생성 상태에서도 스토어 보정
		patchResearchState({
			depth: 'deep',
			templateId: 'comparison',
			customTemplatePath: 'Templates/custom.md',
			mocTargets: [{ path: 'MOC.md', basename: 'MOC', sectionHeading: '' }],
		});
		manager.handleProDowngrade();
		expect(getResearchState().depth).toBe('quick');
		expect(getResearchState().templateId).toBe('briefing');
		expect(getResearchState().customTemplatePath).toBe('');
		expect(getResearchState().mocTargets).toEqual([]);

		// 컨트롤러 생성 상태에서 진행 중 Pro 실행 중단
		const cancelSpy = vi.spyOn(manager.getController(), 'cancelActiveRun');
		patchResearchState({
			phase: 'collecting',
			depth: 'standard',
			templateId: 'briefing',
		});
		manager.handleProDowngrade();
		expect(cancelSpy).toHaveBeenCalledTimes(1);
		expect(getResearchState().depth).toBe('quick');
		expect(getResearchState().phase).toBe('idle');

		manager.destroy();
	});
});
