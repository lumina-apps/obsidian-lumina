import { describe, it, expect, vi, beforeEach } from 'vitest';
import { TFile, type App } from 'obsidian';
import { get } from 'svelte/store';
import type LuminaPlugin from '../../../main';
import * as llmProviders from '../../../core/llm-providers';
import { DEFAULT_SETTINGS } from '../../../core/settings/defaultSettings';
import { activeSidebarTab, pendingAttachments } from '../../../core/store/chatStore';
import * as entitlementStore from '../../../core/store/entitlementStore';
import { getResearchState, patchResearchState, resetResearchStore } from '../../../core/store/researchStore';
import * as backlinkAppender from '../../../core/vault/backlinkAppender';
import * as viewHelper from '../../../core/views/viewHelper';
import { CHAT_VIEW_TYPE } from '../../../shared/constants/viewTypes';
import type { ILLMProvider } from '../../../shared/types/llm.types';
import type { ResearchEvidenceItem, ResearchPersistedSession } from '../../../shared/types/research.types';
import * as proUpgradeModal from '../../../shared/utils/proUpgradeModal';
import { ResearchController } from '../researchController';
import { ResearchStateMachine } from '../engine/researchStateMachine';
import * as noteWriter from '../writer/researchNoteWriter';

function createMockProvider(): ILLMProvider {
	return {
		providerId: 'mock',
		listModels: vi.fn().mockResolvedValue(['gpt-4o-mini']),
		chat: vi.fn().mockResolvedValue({
			content: JSON.stringify({
				rationale: 'split',
				subQuestions: [
					{ question: 'Q1', vaultQuery: 'v1', webQuery: 'w1' },
					{ question: 'Q2', vaultQuery: 'v2', webQuery: 'w2' },
				],
			}),
		}),
		stream: vi.fn(async (_m, _o, onChunk: (c: string) => void) => {
			onChunk('Draft [E1].');
			return {};
		}),
		embed: vi.fn().mockResolvedValue([]),
	};
}

function createMockPlugin(options?: {
	withLlm?: boolean;
	withWeb?: boolean;
	deepResearch?: LuminaPlugin['settings']['deepResearch'];
}): {
	plugin: LuminaPlugin;
	sessionsMap: Map<string, string>;
} {
	const settings = JSON.parse(JSON.stringify(DEFAULT_SETTINGS)) as LuminaPlugin['settings'];
	if (options?.withLlm !== false) {
		settings.connections.providers = [
			{
				id: 'prov-1',
				type: 'openai',
				credential: 'sk-test',
				availableModels: ['gpt-4o-mini'],
				isVerified: true,
			},
		];
		settings.connections.taskProviderId = 'prov-1';
		settings.connections.taskModelId = 'gpt-4o-mini';
	} else {
		settings.connections.providers = [];
	}

	if (options?.withWeb) {
		settings.webSearch = {
			enabled: true,
			activeProviderId: 'searxng',
			providers: [{ type: 'searxng', baseUrl: 'http://localhost:8080' }],
			maxResults: 5,
			maxContentLength: 2000,
		};
	} else {
		settings.webSearch = {
			enabled: false,
			activeProviderId: 'searxng',
			providers: [],
			maxResults: 5,
			maxContentLength: 2000,
		};
	}

	if (options?.deepResearch) {
		settings.deepResearch = { ...options.deepResearch };
	}

	const sessionsMap = new Map<string, string>();
	const savedFile = new TFile();
	savedFile.path = 'Research/Test Report.md';
	savedFile.name = 'Test Report.md';
	savedFile.basename = 'Test Report';

	const app = {
		vault: {
			adapter: {
				exists: vi.fn(async (p: string) => sessionsMap.has(p)),
				read: vi.fn(async (p: string) => sessionsMap.get(p) ?? ''),
				write: vi.fn(async (p: string, data: string) => {
					sessionsMap.set(p, data);
				}),
			},
			getAbstractFileByPath: vi.fn((p: string) => (p === savedFile.path ? savedFile : null)),
			getFiles: vi.fn(() => [savedFile]),
			createFolder: vi.fn().mockResolvedValue(undefined),
			create: vi.fn().mockResolvedValue(savedFile),
			trash: vi.fn().mockResolvedValue(undefined),
		},
		workspace: {
			getLeaf: vi.fn(() => ({ openFile: vi.fn() })),
		},
	} as unknown as App;

	const plugin = {
		app,
		settings,
		indexer: null,
		manifest: { dir: '.obsidian/plugins/lumina' },
		saveSettings: vi.fn().mockResolvedValue(undefined),
	} as unknown as LuminaPlugin;

	return { plugin, sessionsMap };
}

const SAMPLE_EVIDENCE: ResearchEvidenceItem[] = [
	{
		id: 'E1',
		sourceType: 'vault',
		title: 'Note A',
		path: 'Notes/Note A.md',
		content: 'Vault fact',
		snippet: 'Vault fact',
		extractStatus: 'full',
		subQuestionIds: ['q1'],
		selected: true,
	},
	{
		id: 'E2',
		sourceType: 'web',
		title: 'Web B',
		url: 'https://example.org/b',
		domain: 'example.org',
		content: 'Web fact',
		snippet: 'Web fact',
		extractStatus: 'snippet',
		subQuestionIds: ['q2'],
		selected: true,
	},
];

describe('ResearchController', () => {
	beforeEach(() => {
		vi.restoreAllMocks();
		resetResearchStore();
		activeSidebarTab.set('chat');
		pendingAttachments.set([]);
		vi.spyOn(llmProviders, 'createProvider').mockReturnValue(createMockProvider());
		vi.spyOn(proUpgradeModal, 'requestProUpgrade').mockImplementation(() => undefined);
		vi.spyOn(viewHelper, 'activateView').mockResolvedValue(undefined);
	});

	it('syncInitialPreferences와 옵션 setter는 Free 티어에서 Pro 항목을 보정·차단한다', () => {
		vi.spyOn(entitlementStore, 'canUseProFeature').mockReturnValue(false);
		const { plugin } = createMockPlugin({
			deepResearch: {
				defaultScope: 'vault-web',
				defaultDepth: 'deep',
				defaultTemplate: 'comparison',
				defaultFolder: 'Research',
			},
		});
		const ctrl = new ResearchController(plugin);

		const state = getResearchState();
		expect(state.scope).toBe('vault-web');
		expect(state.depth).toBe('quick');
		expect(state.templateId).toBe('briefing');
		expect(state.targetFolder).toBe('Research');

		ctrl.setDepth('standard');
		expect(getResearchState().depth).toBe('quick');
		expect(proUpgradeModal.requestProUpgrade).toHaveBeenCalledTimes(1);

		ctrl.setTemplate('decision-memo');
		expect(getResearchState().templateId).toBe('briefing');
		expect(proUpgradeModal.requestProUpgrade).toHaveBeenCalledTimes(2);

		ctrl.setScope('web');
		ctrl.setVaultFilter('folder', 'Notes');
		expect(getResearchState().scope).toBe('web');
		expect(getResearchState().vaultFilter).toBe('folder');
		expect(getResearchState().vaultFolderPath).toBe('Notes');
		ctrl.destroy();
	});

	it('startPlanning은 웹 검색 미설정 및 LLM 미설정 시 차단하고 정상/오류 상태를 전이한다', async () => {
		vi.spyOn(entitlementStore, 'canUseProFeature').mockReturnValue(false);

		// 1. web-only + 웹 검색 미설정 차단
		const { plugin: noWebPlugin } = createMockPlugin({ withWeb: false });
		const noWebCtrl = new ResearchController(noWebPlugin);
		noWebCtrl.setScope('web');
		await noWebCtrl.startPlanning('Topic');
		expect(getResearchState().phase).toBe('idle');
		noWebCtrl.destroy();

		// 2. LLM 프로바이더 없음 차단
		const { plugin: noLlmPlugin } = createMockPlugin({ withLlm: false });
		const noLlmCtrl = new ResearchController(noLlmPlugin);
		noLlmCtrl.setScope('vault');
		await noLlmCtrl.startPlanning('Topic');
		expect(getResearchState().phase).toBe('idle');
		noLlmCtrl.destroy();

		// 3. 정상 플랜 생성 → plan-review
		const { plugin } = createMockPlugin({ withLlm: true });
		const ctrl = new ResearchController(plugin);
		await ctrl.startPlanning('PKM Graph');
		expect(getResearchState().phase).toBe('plan-review');
		expect(getResearchState().plan?.subQuestions).toHaveLength(2);

		// 4. 플랜 생성 오류 시 idle 복귀 및 errorMessage 기록
		vi.spyOn(ResearchStateMachine.prototype, 'plan').mockRejectedValueOnce(new Error('plan boom'));
		await ctrl.startPlanning('Fail Topic');
		expect(getResearchState().phase).toBe('idle');
		expect(getResearchState().errorMessage).toBe('plan boom');
		ctrl.destroy();
	});

	it('플랜 하위 질문 편집·추가 한도(Free 잠금)·삭제(최소 1개)·재정렬을 처리한다', () => {
		vi.spyOn(entitlementStore, 'canUseProFeature').mockReturnValue(false);
		const { plugin } = createMockPlugin();
		const ctrl = new ResearchController(plugin);
		patchResearchState({
			topic: 'Topic',
			phase: 'plan-review',
			plan: {
				topic: 'Topic',
				rationale: '',
				subQuestions: [
					{ id: 'q1', question: 'Q1', vaultQuery: 'v1', webQuery: 'w1', enabled: true },
					{ id: 'q2', question: 'Q2', vaultQuery: 'v2', webQuery: 'w2', enabled: true },
				],
				estimatedLlmCalls: 1,
				estimatedWebCalls: 0,
				totalPreflightVaultHits: 0,
			},
		});

		ctrl.updateSubQuestion('q1', { question: 'Q1 updated' });
		expect(getResearchState().plan?.subQuestions[0].question).toBe('Q1 updated');

		// Free 한도 3개 도달까지 추가 허용 후 4번째는 잠금 모달
		ctrl.addSubQuestion('Q3');
		expect(getResearchState().plan?.subQuestions).toHaveLength(3);
		ctrl.addSubQuestion('Q4');
		expect(getResearchState().plan?.subQuestions).toHaveLength(3);
		expect(proUpgradeModal.requestProUpgrade).toHaveBeenCalledTimes(1);

		// 재정렬
		ctrl.reorderSubQuestion('q2', 'up');
		expect(getResearchState().plan?.subQuestions[0].id).toBe('q2');
		ctrl.reorderSubQuestion('q2', 'up'); // 경계 무시
		expect(getResearchState().plan?.subQuestions[0].id).toBe('q2');

		// 최소 1개 유지
		const ids = getResearchState().plan?.subQuestions.map((q) => q.id) ?? [];
		ctrl.removeSubQuestion(ids[0]);
		ctrl.removeSubQuestion(ids[1]);
		expect(getResearchState().plan?.subQuestions).toHaveLength(1);
		ctrl.removeSubQuestion(ids[2]);
		expect(getResearchState().plan?.subQuestions).toHaveLength(1);
		ctrl.destroy();
	});

	it('실행·즉시 합성 전환·취소·재합성·초안 편집을 처리하고 세션을 영속화한다', async () => {
		vi.spyOn(entitlementStore, 'canUseProFeature').mockReturnValue(true);
		const { plugin, sessionsMap } = createMockPlugin({ withWeb: true });
		const ctrl = new ResearchController(plugin);
		patchResearchState({
			topic: 'AI Agents',
			scope: 'web',
			depth: 'standard',
			templateId: 'comparison',
			phase: 'plan-review',
			plan: {
				topic: 'AI Agents',
				rationale: '',
				subQuestions: [{ id: 'q1', question: 'Q1', vaultQuery: 'v1', webQuery: 'w1', enabled: true }],
				estimatedLlmCalls: 3,
				estimatedWebCalls: 2,
				totalPreflightVaultHits: 0,
			},
		});

		const draft = {
			title: 'AI Agents',
			bodyMarkdown: 'Body [[Note A]] [1].',
			fullMarkdown: '---\n---\n# AI Agents\n\nBody [[Note A]] [1].\n\n## References\n- [[Note A]]',
			usedEvidenceIds: ['E1', 'E2'],
			unusedEvidenceIds: [],
			strippedHallucinatedIds: [],
			webCitationNumbers: { E2: 1 },
			conflicts: [],
			knowledgeGaps: ['Gap 1'],
			hasTimelineSection: false,
			createdAt: Date.now(),
		};

		vi.spyOn(ResearchStateMachine.prototype, 'execute').mockResolvedValueOnce({
			evidence: SAMPLE_EVIDENCE,
			draft,
		});

		await ctrl.startExecution();
		expect(getResearchState().phase).toBe('review');
		expect(getResearchState().evidence).toHaveLength(2);
		expect(sessionsMap.size).toBe(1);

		// 근거 선택 토글 및 재합성
		ctrl.toggleEvidenceSelection('E2');
		expect(getResearchState().evidenceSelectionDirty).toBe(true);
		vi.spyOn(ResearchStateMachine.prototype, 'resynthesize').mockResolvedValueOnce({
			...draft,
			bodyMarkdown: 'Resynthesized [[Note A]].',
		});
		await ctrl.resynthesizeSelected();
		expect(getResearchState().draft?.bodyMarkdown).toBe('Resynthesized [[Note A]].');
		expect(getResearchState().evidenceSelectionDirty).toBe(false);

		// 초안 편집
		ctrl.updateDraft({ title: 'Edited Title', bodyMarkdown: 'Edited Body' });
		expect(getResearchState().draft?.title).toBe('Edited Title');

		// stopAndSynthesizeNow / cancelActiveRun
		const stopSpy = vi.spyOn(ResearchStateMachine.prototype, 'requestStopAndSynthesize').mockReturnValue(true);
		ctrl.stopAndSynthesizeNow();
		expect(stopSpy).toHaveBeenCalledTimes(1);
		expect(getResearchState().stopAndSynthesizeRequested).toBe(true);

		patchResearchState({ phase: 'collecting' });
		ctrl.cancelActiveRun();
		expect(getResearchState().phase).toBe('plan-review');
		expect(getResearchState().stopAndSynthesizeRequested).toBe(false);
		ctrl.destroy();
	});

	it('보고서 저장·Undo·채팅 이어가기·MOC 역링크(Free 잠금/Pro 승인)·세션 복원/삭제를 처리한다', async () => {
		const isProSpy = vi.spyOn(entitlementStore, 'canUseProFeature').mockReturnValue(false);
		vi.spyOn(backlinkAppender, 'applyMocBacklinksWithApproval').mockResolvedValue({
			applied: ['MOC.md'],
			skipped: [],
			rejected: [],
		});
		const { plugin } = createMockPlugin();
		const ctrl = new ResearchController(plugin);

		patchResearchState({
			topic: 'Test Report',
			phase: 'review',
			targetFolder: 'Research',
			evidence: SAMPLE_EVIDENCE,
			draft: {
				title: 'Test Report',
				bodyMarkdown: 'Body text.',
				fullMarkdown: '## References\n- [[Note A]]',
				usedEvidenceIds: ['E1'],
				unusedEvidenceIds: ['E2'],
				strippedHallucinatedIds: [],
				conflicts: [],
				knowledgeGaps: [],
				hasTimelineSection: false,
				createdAt: Date.now(),
			},
		});

		// Free 상태에서 MOC 잠금
		ctrl.addMocTarget({ path: 'MOC.md', basename: 'MOC', sectionHeading: '' });
		expect(getResearchState().mocTargets).toHaveLength(0);
		expect(proUpgradeModal.requestProUpgrade).toHaveBeenCalledTimes(1);

		// Pro 전환 후 MOC 등록·저장·역링크 적용·채팅 이어가기·Undo
		isProSpy.mockReturnValue(true);
		ctrl.addMocTarget({ path: 'MOC.md', basename: 'MOC', sectionHeading: '' });
		expect(getResearchState().mocTargets).toHaveLength(1);

		await ctrl.saveReport();
		expect(getResearchState().lastSaved?.filePath).toBe('Research/Test Report.md');

		await ctrl.applyMocBacklinks();
		expect(getResearchState().mocApplyStatus).toBe('Applied: 1, Skipped: 0');

		ctrl.removeMocTarget('MOC.md');
		expect(getResearchState().mocTargets).toHaveLength(0);

		await ctrl.askReportInChat();
		expect(get(activeSidebarTab)).toBe('chat');
		expect(get(pendingAttachments)).toEqual([
			{ type: 'file', path: 'Research/Test Report.md', name: 'Test Report.md' },
		]);
		expect(viewHelper.activateView).toHaveBeenCalledWith(plugin.app.workspace, CHAT_VIEW_TYPE);

		const savedId = getResearchState().sessionId;
		ctrl.resetSession();
		expect(getResearchState().phase).toBe('idle');

		// 저장된 세션 복원 및 삭제
		await ctrl.loadPersistedSession(savedId);
		expect(getResearchState().phase).toBe('review');
		expect(getResearchState().topic).toBe('Test Report');

		vi.spyOn(noteWriter, 'undoSavedResearchNote').mockResolvedValueOnce(true);
		await ctrl.undoLastSave();
		expect(getResearchState().lastSaved).toBeNull();

		await ctrl.deletePersistedSession(savedId);
		expect(getResearchState().recentSessions).toEqual([]);
		ctrl.destroy();
	});

	it('존재하지 않는 세션 로드 요청은 현재 상태를 유지한다', async () => {
		const { plugin } = createMockPlugin();
		const ctrl = new ResearchController(plugin);
		patchResearchState({ topic: 'Keep Me', phase: 'idle' });
		await ctrl.loadPersistedSession('non-existent' as ResearchPersistedSession['id']);
		expect(getResearchState().topic).toBe('Keep Me');
		ctrl.destroy();
	});

	it('setCustomTemplatePath 잠금/반영, 잘못된 커스텀 경로 실행 차단, 세션 customTemplatePath 영속화/복원을 처리한다', async () => {
		const isProSpy = vi.spyOn(entitlementStore, 'canUseProFeature').mockReturnValue(false);
		const { plugin } = createMockPlugin();
		const ctrl = new ResearchController(plugin);

		// Free 사용자는 커스텀 템플릿 경로 설정 차단
		ctrl.setCustomTemplatePath('Templates/custom.md');
		expect(getResearchState().customTemplatePath).toBe('');
		expect(proUpgradeModal.requestProUpgrade).toHaveBeenCalledTimes(1);

		// Pro 사용자: 빈 경로 / 미존재 경로에서 plan·execute·resynthesize 차단
		isProSpy.mockReturnValue(true);
		ctrl.setTemplate('custom');
		ctrl.setCustomTemplatePath('Templates/missing.md');
		expect(getResearchState().customTemplatePath).toBe('Templates/missing.md');

		const planSpy = vi.spyOn(ResearchStateMachine.prototype, 'plan');
		const execSpy = vi.spyOn(ResearchStateMachine.prototype, 'execute');
		const resynthSpy = vi.spyOn(ResearchStateMachine.prototype, 'resynthesize');

		await ctrl.startPlanning('Custom Topic');
		expect(planSpy).not.toHaveBeenCalled();

		patchResearchState({
			topic: 'Custom Topic',
			phase: 'plan-review',
			evidence: SAMPLE_EVIDENCE,
			plan: {
				topic: 'Custom Topic',
				rationale: '',
				subQuestions: [{ id: 'q1', question: 'Q1', vaultQuery: 'v1', webQuery: 'w1', enabled: true }],
				estimatedLlmCalls: 1,
				estimatedWebCalls: 0,
				totalPreflightVaultHits: 0,
			},
		});
		await ctrl.startExecution();
		expect(execSpy).not.toHaveBeenCalled();

		await ctrl.resynthesizeSelected();
		expect(resynthSpy).not.toHaveBeenCalled();

		// 유효한 파일 설정 후 실행 시 세션에 customTemplatePath 영속화 및 복원
		const customFile = new TFile();
		customFile.path = 'Templates/custom.md';
		customFile.extension = 'md';
		(plugin.app.vault.getAbstractFileByPath as ReturnType<typeof vi.fn>).mockImplementation(
			(p: string) => (p === customFile.path ? customFile : null),
		);
		(plugin.app.vault as unknown as { read: ReturnType<typeof vi.fn> }).read = vi
			.fn()
			.mockResolvedValue('## Custom Heading\nWrite concisely.');

		ctrl.setCustomTemplatePath('Templates/custom.md');
		execSpy.mockResolvedValueOnce({
			evidence: SAMPLE_EVIDENCE,
			draft: {
				title: 'Custom Report',
				bodyMarkdown: 'Body',
				fullMarkdown: '## References',
				usedEvidenceIds: ['E1'],
				unusedEvidenceIds: ['E2'],
				strippedHallucinatedIds: [],
				conflicts: [],
				knowledgeGaps: [],
				hasTimelineSection: false,
				createdAt: Date.now(),
			},
		});
		await ctrl.startExecution();
		expect(execSpy).toHaveBeenCalledTimes(1);

		const savedId = getResearchState().sessionId;
		ctrl.resetSession();
		patchResearchState({ customTemplatePath: '' });
		await ctrl.loadPersistedSession(savedId);
		expect(getResearchState().customTemplatePath).toBe('Templates/custom.md');
		ctrl.destroy();
	});

	it('saveReport는 본문에 ## References 문구가 있어도 draft.referencesMarkdown을 우선 사용한다', async () => {
		const { plugin } = createMockPlugin();
		const ctrl = new ResearchController(plugin);
		patchResearchState({
			topic: 'Refs Safety',
			phase: 'review',
			targetFolder: 'Research',
			evidence: SAMPLE_EVIDENCE,
			draft: {
				title: 'Refs Safety',
				bodyMarkdown: 'Intro mentioning ## References inside body text.',
				fullMarkdown: '---\n---\n# Refs Safety\n\nIntro mentioning ## References inside body text.\n\nWRONG OLD TAIL',
				referencesMarkdown: '## References\n### Vault Notes\n- [[Note A]]',
				usedEvidenceIds: ['E1'],
				unusedEvidenceIds: ['E2'],
				strippedHallucinatedIds: [],
				conflicts: [],
				knowledgeGaps: [],
				hasTimelineSection: false,
				createdAt: Date.now(),
			},
		});

		await ctrl.saveReport();
		const savedContent = (plugin.app.vault.create as ReturnType<typeof vi.fn>).mock.calls[0]?.[1] as string;
		expect(savedContent).toContain('Intro mentioning ## References inside body text.');
		expect(savedContent).toContain('## References\n### Vault Notes\n- [[Note A]]');
		expect(savedContent).not.toContain('WRONG OLD TAIL');
		ctrl.destroy();
	});

	it('실행 중 cancelActiveRun 호출 후 비동기 중단 예외가 발생해도 plan-review 상태를 유지하고 error로 덮어쓰지 않는다', async () => {
		vi.spyOn(entitlementStore, 'canUseProFeature').mockReturnValue(true);
		const { plugin } = createMockPlugin({ withWeb: true });
		const ctrl = new ResearchController(plugin);
		patchResearchState({
			topic: 'Abort Test',
			scope: 'web',
			depth: 'standard',
			templateId: 'briefing',
			phase: 'plan-review',
			plan: {
				topic: 'Abort Test',
				rationale: '',
				subQuestions: [{ id: 'q1', question: 'Q1', vaultQuery: 'v1', webQuery: 'w1', enabled: true }],
				estimatedLlmCalls: 2,
				estimatedWebCalls: 1,
				totalPreflightVaultHits: 0,
			},
		});

		let rejectExec!: (err: Error) => void;
		let capturedCallbacks: Parameters<ResearchStateMachine['execute']>[0]['callbacks'];
		vi.spyOn(ResearchStateMachine.prototype, 'execute').mockImplementationOnce((params) => {
			capturedCallbacks = params.callbacks;
			params.callbacks?.onPhaseChange?.('collecting', 'Collecting…', 1);
			return new Promise((_resolve, reject) => {
				rejectExec = reject;
			});
		});

		const execPromise = ctrl.startExecution();
		await Promise.resolve();
		expect(getResearchState().phase).toBe('collecting');

		ctrl.cancelActiveRun();
		expect(getResearchState().phase).toBe('plan-review');

		// 취소 직후 이전 실행의 지연 콜백과 중단 예외가 도착해도 상태를 덮어쓰지 않아야 함
		capturedCallbacks?.onPhaseChange?.('synthesizing', 'Stale phase');
		rejectExec(new Error('Research cancelled'));
		await execPromise;

		expect(getResearchState().phase).toBe('plan-review');
		expect(getResearchState().errorMessage).toBeNull();
		ctrl.destroy();
	});
});
