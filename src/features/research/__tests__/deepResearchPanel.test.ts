import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';
import type LuminaPlugin from '../../../main';
import { patchResearchState, resetResearchStore } from '../../../core/store/researchStore';
import type { ResearchDraftResult, ResearchPhase } from '../../../shared/types/research.types';
import type { ResearchController } from '../researchController';
import DeepResearchPanel from '../ui/DeepResearchPanel.svelte';

function createMockDraft(): ResearchDraftResult {
	return {
		title: 'Sample Report',
		bodyMarkdown: 'Body',
		fullMarkdown: '# Sample Report\n\nBody',
		usedEvidenceIds: [],
		unusedEvidenceIds: [],
		strippedHallucinatedIds: [],
		conflicts: [],
		knowledgeGaps: [],
		hasTimelineSection: false,
		createdAt: Date.now(),
	};
}

describe('DeepResearchPanel', () => {
	let container: HTMLDivElement;
	let mounted: Record<string, unknown> | null = null;

	function createMockPlugin(): LuminaPlugin {
		return {
			settings: {
				webSearch: {
					enabled: false,
					activeProviderId: 'tavily',
					providers: [],
				},
				deepResearch: {},
				sourceCapture: {},
				voiceNote: {},
			},
			app: {
				vault: {
					getAllLoadedFiles: () => [],
					getMarkdownFiles: () => [],
					getAbstractFileByPath: () => null,
					on: vi.fn(() => ({})),
					offref: vi.fn(),
				},
				workspace: {
					openLinkText: vi.fn(),
				},
			},
		} as unknown as LuminaPlugin;
	}

	function createMockController(): ResearchController {
		return {
			setScope: vi.fn(),
			setDepth: vi.fn(),
			setTemplate: vi.fn(),
			setCustomTemplatePath: vi.fn(),
			setCustomInstructions: vi.fn(),
			setVaultFilter: vi.fn(),
			startPlanning: vi.fn(),
			startExecution: vi.fn(),
			cancelActiveRun: vi.fn(),
			stopAndSynthesizeNow: vi.fn(),
			syncPlanEstimates: vi.fn(),
			updateSubQuestion: vi.fn(),
			addSubQuestion: vi.fn(),
			removeSubQuestion: vi.fn(),
			reorderSubQuestion: vi.fn(),
			toggleEvidenceSelection: vi.fn(),
			resynthesizeSelected: vi.fn(),
			updateDraft: vi.fn(),
			saveReport: vi.fn(),
			addMocTarget: vi.fn(),
			removeMocTarget: vi.fn(),
			applyMocBacklinks: vi.fn(),
			askReportInChat: vi.fn(),
			undoLastSave: vi.fn(),
			loadPersistedSession: vi.fn(),
			deletePersistedSession: vi.fn(),
			resetSession: vi.fn(),
		} as unknown as ResearchController;
	}

	beforeEach(() => {
		resetResearchStore();
		container = document.createElement('div');
		document.body.appendChild(container);
	});

	afterEach(() => {
		if (mounted) {
			unmount(mounted);
			mounted = null;
		}
		container.remove();
	});

	it('review·saving·error 단계에서만 새 리서치 버튼을 노출한다', () => {
		const plugin = createMockPlugin();
		const controller = createMockController();

		mounted = mount(DeepResearchPanel, {
			target: container,
			props: {
				plugin,
				controller,
				onPickFolder: vi.fn(),
				onPickMocNote: vi.fn(),
				onOpenWebSettings: vi.fn(),
			},
		});
		flushSync();

		const hiddenPhases: ResearchPhase[] = [
			'idle',
			'planning',
			'plan-review',
			'collecting',
			'gap-analyzing',
			'synthesizing',
			'verifying',
		];
		for (const phase of hiddenPhases) {
			patchResearchState({ phase });
			flushSync();
			expect(container.querySelector('.lumina-research-header')).toBeNull();
			expect(container.querySelector('.lumina-new-research-btn')).toBeNull();
		}

		const visiblePhases: ResearchPhase[] = ['review', 'saving', 'error'];
		for (const phase of visiblePhases) {
			patchResearchState({ phase, draft: phase === 'error' ? null : createMockDraft() });
			flushSync();
			expect(container.querySelector('.lumina-research-header')).not.toBeNull();
			expect(container.querySelector('.lumina-new-research-btn')).not.toBeNull();
		}
	});

	it('미저장 초안이 있을 때 2단계 확인 후 초기화하고 저장 완료 시 확인 상태를 해제한다', () => {
		const plugin = createMockPlugin();
		const controller = createMockController();

		patchResearchState({
			phase: 'review',
			draft: createMockDraft(),
			lastSaved: null,
		});

		mounted = mount(DeepResearchPanel, {
			target: container,
			props: {
				plugin,
				controller,
				onPickFolder: vi.fn(),
				onPickMocNote: vi.fn(),
				onOpenWebSettings: vi.fn(),
			},
		});
		flushSync();

		const btn = container.querySelector('.lumina-new-research-btn') as HTMLButtonElement | null;
		expect(btn).not.toBeNull();

		// 1차 클릭: 확인 모드로 전환되며 즉시 초기화하지 않음
		btn?.click();
		flushSync();
		expect(btn?.classList.contains('is-confirming')).toBe(true);
		expect(controller.resetSession).not.toHaveBeenCalled();

		// 볼트에 저장 완료되면 확인 모드가 해제됨
		patchResearchState({
			lastSaved: {
				filePath: 'Research/Sample Report.md',
				basename: 'Sample Report',
				savedAt: Date.now(),
			},
		});
		flushSync();
		expect(btn?.classList.contains('is-confirming')).toBe(false);

		// 저장 완료 후 클릭하면 1회 클릭으로 바로 초기화됨
		btn?.click();
		flushSync();
		expect(controller.resetSession).toHaveBeenCalledTimes(1);
	});
});
