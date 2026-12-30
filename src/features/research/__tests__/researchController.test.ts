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
import * as localeHelpers from '../../../shared/locales/helpers';
import type { ILLMProvider } from '../../../shared/types/llm.types';
import type { ResearchEvidenceItem, ResearchPersistedSession } from '../../../shared/types/research.types';
import * as proUpgradeModal from '../../../shared/utils/proUpgradeModal';
import { ResearchController } from '../researchController';
import { ResearchStateMachine } from '../engine/researchStateMachine';
import * as overwriteModal from '../ui/ResearchOverwriteConfirmModal';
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
	withIndexer?: boolean;
	ragEnabled?: boolean;
	deepResearch?: LuminaPlugin['settings']['deepResearch'];
}): {
	plugin: LuminaPlugin;
	sessionsMap: Map<string, string>;
} {
	const settings = JSON.parse(JSON.stringify(DEFAULT_SETTINGS)) as LuminaPlugin['settings'];
	if (options?.ragEnabled !== undefined) {
		settings.connections.ragEnabled = options.ragEnabled;
	}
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
	const fileContents = new Map<string, string>();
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
			create: vi.fn(async (_p: string, content: string) => {
				fileContents.set(savedFile.path, content);
				return savedFile;
			}),
			read: vi.fn(async (f: TFile) => fileContents.get(f.path) ?? ''),
			modify: vi.fn(async (f: TFile, content: string) => {
				fileContents.set(f.path, content);
			}),
		},
		fileManager: {
			trashFile: vi.fn().mockResolvedValue(undefined),
		},
		workspace: {
			getLeaf: vi.fn(() => ({ openFile: vi.fn() })),
		},
	} as unknown as App;

	const plugin = {
		app,
		settings,
		indexer:
			options?.withIndexer === false
				? null
				: { oramaDb: {}, indexedParentChunks: [{ id: 'mock-chunk' }] },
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
		// LLM이 별도로 생성한 검색 쿼리는 질문 문장 수정만으로 덮어씌워지지 않아야 함
		expect(getResearchState().plan?.subQuestions[0].vaultQuery).toBe('v1');
		expect(getResearchState().plan?.subQuestions[0].webQuery).toBe('w1');

		// enabled 토글만 할 때는 기존 LLM 생성 검색 쿼리를 유지해야 함
		ctrl.updateSubQuestion('q2', { enabled: false });
		expect(getResearchState().plan?.subQuestions[1].vaultQuery).toBe('v2');
		expect(getResearchState().plan?.subQuestions[1].webQuery).toBe('w2');
		ctrl.updateSubQuestion('q2', { enabled: true });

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

		patchResearchState({ phase: 'collecting', draft: null });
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
		expect(getResearchState().lastSaveUndoKind).toBe('trash');

		await ctrl.applyMocBacklinks();
		expect(getResearchState().mocApplyStatus).toBe(
			localeHelpers.t('deepResearch.save.mocApplyStatus', {
				applied: 1,
				skipped: 0,
				rejected: 0,
			}),
		);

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

		// 저장된 세션 복원 및 삭제 (복원 세션은 lastSaveUndoKind가 null이며 undoLastSave가 삭제하지 않음)
		await ctrl.loadPersistedSession(savedId);
		expect(getResearchState().phase).toBe('review');
		expect(getResearchState().topic).toBe('Test Report');
		expect(getResearchState().lastSaved?.filePath).toBe('Research/Test Report.md');
		expect(getResearchState().lastSaveUndoKind).toBeNull();

		const undoSpy = vi.spyOn(noteWriter, 'undoSavedResearchNote').mockResolvedValueOnce(true);
		await ctrl.undoLastSave();
		expect(undoSpy).not.toHaveBeenCalled();
		expect(getResearchState().lastSaved?.filePath).toBe('Research/Test Report.md');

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

	it('addSubQuestion은 빈 호출 시 첫 질의를 복사하지 않고 빈 질문만 있을 때 실행을 차단한다', async () => {
		vi.spyOn(entitlementStore, 'canUseProFeature').mockReturnValue(true);
		const { plugin } = createMockPlugin({ withWeb: false });
		const ctrl = new ResearchController(plugin);
		patchResearchState({
			topic: 'Initial Topic',
			scope: 'vault',
			phase: 'plan-review',
			plan: {
				topic: 'Initial Topic',
				rationale: '',
				subQuestions: [
					{ id: 'q1', question: 'Existing Q', vaultQuery: 'existing', webQuery: '', enabled: false },
				],
				estimatedLlmCalls: 1,
				estimatedWebCalls: 0,
				totalPreflightVaultHits: 0,
			},
		});

		ctrl.addSubQuestion('');
		const added = getResearchState().plan?.subQuestions[1];
		expect(added?.question).toBe('');
		expect(added?.vaultQuery).toBe('');
		expect(added?.webQuery).toBe('');

		// 유효한 활성 질문이 없으면 실행 차단
		const execSpy = vi.spyOn(ResearchStateMachine.prototype, 'execute');
		await ctrl.startExecution();
		expect(execSpy).not.toHaveBeenCalled();
		ctrl.destroy();
	});

	it('플랜 검토 중 setScope와 웹 미연결 vault-web 플랜에서 estimatedWebCalls를 정확히 동기화한다', async () => {
		vi.spyOn(entitlementStore, 'canUseProFeature').mockReturnValue(true);

		// 1. 웹 미연결 상태에서 vault-web 플랜 생성 시 estimatedWebCalls === 0
		const { plugin: noWebPlugin } = createMockPlugin({ withWeb: false });
		const noWebCtrl = new ResearchController(noWebPlugin);
		noWebCtrl.setScope('vault-web');
		await noWebCtrl.startPlanning('Local Topic');
		expect(getResearchState().phase).toBe('plan-review');
		expect(getResearchState().plan?.estimatedWebCalls).toBe(0);
		noWebCtrl.destroy();

		// 2. 웹 연결 상태에서 vault → vault-web 전환 시 estimatedWebCalls 즉시 재계산
		const { plugin: webPlugin } = createMockPlugin({ withWeb: true });
		const webCtrl = new ResearchController(webPlugin);
		webCtrl.setScope('vault');
		await webCtrl.startPlanning('Hybrid Topic');
		expect(getResearchState().plan?.estimatedWebCalls).toBe(0);

		webCtrl.setScope('vault-web');
		expect(getResearchState().plan?.estimatedWebCalls).toBe(2);

		webCtrl.setScope('vault');
		expect(getResearchState().plan?.estimatedWebCalls).toBe(0);
		webCtrl.destroy();
	});

	it('Pro 사용자가 깊이별 하위 질문 상한에 도달하면 무료 티어 잠금 문구 대신 깊이 한도 안내를 표시한다', () => {
		vi.spyOn(entitlementStore, 'canUseProFeature').mockReturnValue(true);
		const tSpy = vi.spyOn(localeHelpers, 't');
		const { plugin } = createMockPlugin();
		const ctrl = new ResearchController(plugin);
		patchResearchState({
			topic: 'Deep Topic',
			depth: 'quick',
			phase: 'plan-review',
			plan: {
				topic: 'Deep Topic',
				rationale: '',
				subQuestions: [
					{ id: 'q1', question: 'Q1', vaultQuery: 'v1', webQuery: '', enabled: true },
					{ id: 'q2', question: 'Q2', vaultQuery: 'v2', webQuery: '', enabled: true },
					{ id: 'q3', question: 'Q3', vaultQuery: 'v3', webQuery: '', enabled: true },
					{ id: 'q4', question: 'Q4', vaultQuery: 'v4', webQuery: '', enabled: true },
				],
				estimatedLlmCalls: 2,
				estimatedWebCalls: 0,
				totalPreflightVaultHits: 0,
			},
		});

		ctrl.addSubQuestion('');
		expect(getResearchState().plan?.subQuestions).toHaveLength(4);
		expect(proUpgradeModal.requestProUpgrade).not.toHaveBeenCalled();
		expect(tSpy).toHaveBeenCalledWith('deepResearch.plan.subQuestionsLimitReached', {
			depth: expect.any(String),
			max: 4,
		});
		expect(tSpy).not.toHaveBeenCalledWith('deepResearch.pro.subQuestionsLocked', expect.anything());
		ctrl.destroy();
	});

	it('플랜 생성 중 cancelActiveRun 호출 시 이전 플랜이 있어도 idle로 복귀하고 주제를 유지하며 지연 예외를 무시한다', async () => {
		vi.spyOn(entitlementStore, 'canUseProFeature').mockReturnValue(true);
		const { plugin } = createMockPlugin();
		const ctrl = new ResearchController(plugin);
		patchResearchState({
			topic: 'Old Topic',
			phase: 'idle',
			plan: {
				topic: 'Old Topic',
				rationale: '',
				subQuestions: [{ id: 'q1', question: 'Old Q', vaultQuery: 'old', webQuery: '', enabled: true }],
				estimatedLlmCalls: 1,
				estimatedWebCalls: 0,
				totalPreflightVaultHits: 0,
			},
		});

		let rejectPlan!: (err: Error) => void;
		const cancelSpy = vi.spyOn(ResearchStateMachine.prototype, 'cancelAll');
		vi.spyOn(ResearchStateMachine.prototype, 'plan').mockImplementationOnce(
			() =>
				new Promise((_resolve, reject) => {
					rejectPlan = reject;
				}),
		);

		const planPromise = ctrl.startPlanning('New Topic');
		await Promise.resolve();
		expect(getResearchState().phase).toBe('planning');

		ctrl.cancelActiveRun();
		expect(cancelSpy).toHaveBeenCalled();
		expect(getResearchState().phase).toBe('idle');
		expect(getResearchState().topic).toBe('New Topic');

		rejectPlan(new Error('Planning aborted'));
		await planPromise;

		expect(getResearchState().phase).toBe('idle');
		expect(getResearchState().errorMessage).toBeNull();
		ctrl.destroy();
	});

	it('체크박스를 해제하면 활성 질문 수 기준으로 추가를 허용하고, 한도 도달 시 재활성화를 차단한다', () => {
		const isProSpy = vi.spyOn(entitlementStore, 'canUseProFeature').mockReturnValue(false);
		const tSpy = vi.spyOn(localeHelpers, 't');
		const { plugin } = createMockPlugin();
		const ctrl = new ResearchController(plugin);
		patchResearchState({
			topic: 'Toggle Limit Topic',
			depth: 'quick',
			phase: 'plan-review',
			plan: {
				topic: 'Toggle Limit Topic',
				rationale: '',
				subQuestions: [
					{ id: 'q1', question: 'Q1', vaultQuery: 'v1', webQuery: '', enabled: true },
					{ id: 'q2', question: 'Q2', vaultQuery: 'v2', webQuery: '', enabled: true },
					{ id: 'q3', question: 'Q3', vaultQuery: 'v3', webQuery: '', enabled: true },
				],
				estimatedLlmCalls: 1,
				estimatedWebCalls: 0,
				totalPreflightVaultHits: 0,
			},
		});

		// Free 한도(3개)에서 q1을 비활성화하면 빈 질문이라도 1개 추가 허용 (전체 4개, 활성 3개)
		ctrl.updateSubQuestion('q1', { enabled: false });
		expect(getResearchState().plan?.subQuestions.filter((q) => q.enabled)).toHaveLength(2);

		ctrl.addSubQuestion('');
		expect(getResearchState().plan?.subQuestions).toHaveLength(4);
		expect(getResearchState().plan?.subQuestions.filter((q) => q.enabled)).toHaveLength(3);

		// 빈 질문도 활성 슬롯을 차지하므로 추가 호출은 차단됨
		ctrl.addSubQuestion('Q5');
		expect(getResearchState().plan?.subQuestions).toHaveLength(4);
		expect(proUpgradeModal.requestProUpgrade).toHaveBeenCalledTimes(1);

		// 이미 활성 3개이므로 꺼둔 q1을 다시 켜려 하면 차단 + 업그레이드 모달
		ctrl.updateSubQuestion('q1', { enabled: true });
		expect(getResearchState().plan?.subQuestions.find((q) => q.id === 'q1')?.enabled).toBe(false);
		expect(proUpgradeModal.requestProUpgrade).toHaveBeenCalledTimes(2);

		// Pro(Quick 최대 4개) 전환 후에는 q1 재활성화 허용, 5번째 추가 및 재활성화는 깊이 한도 Notice로 차단
		isProSpy.mockReturnValue(true);
		ctrl.updateSubQuestion('q1', { enabled: true });
		expect(getResearchState().plan?.subQuestions.find((q) => q.id === 'q1')?.enabled).toBe(true);
		expect(getResearchState().plan?.subQuestions.filter((q) => q.enabled)).toHaveLength(4);

		ctrl.updateSubQuestion('q2', { enabled: false });
		ctrl.addSubQuestion('Q5');
		expect(getResearchState().plan?.subQuestions).toHaveLength(5);
		expect(getResearchState().plan?.subQuestions.filter((q) => q.enabled)).toHaveLength(4);

		tSpy.mockClear();
		ctrl.updateSubQuestion('q2', { enabled: true });
		expect(getResearchState().plan?.subQuestions.find((q) => q.id === 'q2')?.enabled).toBe(false);
		expect(proUpgradeModal.requestProUpgrade).toHaveBeenCalledTimes(2);
		expect(tSpy).toHaveBeenCalledWith('deepResearch.plan.subQuestionsLimitReached', {
			depth: expect.any(String),
			max: 4,
		});
		ctrl.destroy();
	});

	it('customInstructions 영속화·복원, startPlanning 커스텀 템플릿 로드 및 saveReport 프론트매터 병합을 처리한다', async () => {
		vi.spyOn(entitlementStore, 'canUseProFeature').mockReturnValue(true);
		const { plugin } = createMockPlugin({ withLlm: true });
		plugin.settings.chat.responseLanguage = 'ko';

		const customFile = new TFile();
		customFile.path = 'Templates/research-fm.md';
		customFile.extension = 'md';
		const customMd = [
			'---',
			'category: architecture',
			'tags:',
			'  - adr',
			'---',
			'## 배경',
			'## 결론',
		].join('\n');
		(plugin.app.vault.getAbstractFileByPath as ReturnType<typeof vi.fn>).mockImplementation(
			(p: string) => (p === customFile.path ? customFile : null),
		);
		(plugin.app.vault as unknown as { read: ReturnType<typeof vi.fn> }).read = vi
			.fn()
			.mockResolvedValue(customMd);

		const ctrl = new ResearchController(plugin);
		ctrl.setTemplate('custom');
		ctrl.setCustomTemplatePath('Templates/research-fm.md');
		ctrl.setCustomInstructions('A'.repeat(600));
		expect(getResearchState().customInstructions).toHaveLength(500);
		ctrl.setCustomInstructions('입문자 대상 요약');

		const planSpy = vi.spyOn(ResearchStateMachine.prototype, 'plan').mockResolvedValueOnce({
			topic: 'Test FM',
			rationale: '',
			subQuestions: [{ id: 'q1', question: 'Q1', vaultQuery: 'v1', webQuery: '', enabled: true }],
			estimatedLlmCalls: 1,
			estimatedWebCalls: 0,
			totalPreflightVaultHits: 0,
		});
		await ctrl.startPlanning('Test FM');
		expect(planSpy).toHaveBeenCalledWith(
			expect.objectContaining({
				customTemplateContent: customMd,
				customInstructions: '입문자 대상 요약',
			}),
		);

		patchResearchState({
			phase: 'review',
			evidence: SAMPLE_EVIDENCE,
			draft: {
				title: 'Test FM',
				bodyMarkdown: 'Body.',
				fullMarkdown: 'Body.',
				referencesMarkdown: '## 참고 자료\n- [[Note A]]',
				usedEvidenceIds: ['E1'],
				unusedEvidenceIds: ['E2'],
				strippedHallucinatedIds: [],
				conflicts: [{ claimA: 'A', sourceA: 'Note A', claimB: 'B', sourceB: 'Web B', summary: '차이' }],
				knowledgeGaps: ['부족'],
				hasTimelineSection: false,
				createdAt: Date.UTC(2026, 11, 24),
			},
		});

		await ctrl.saveReport();
		const savedContent = (plugin.app.vault.create as ReturnType<typeof vi.fn>).mock.calls[0]?.[1] as string;
		expect(savedContent).toContain('category: architecture');
		expect(savedContent).toContain('adr');
		expect(savedContent).toContain('deep-research');
		expect(savedContent).toContain('> [!warning] 상충 가능성');
		expect(savedContent).toContain('> [!info] 지식 빈틈 및 미검증 항목');

		const savedId = getResearchState().sessionId;
		ctrl.resetSession();
		expect(getResearchState().customInstructions).toBe('');
		await ctrl.loadPersistedSession(savedId);
		expect(getResearchState().customInstructions).toBe('입문자 대상 요약');
		ctrl.destroy();
	});

	it('startExecution은 설정된 리랭커를 execute에 전달하고 미설정 시 생략한다', async () => {
		vi.spyOn(entitlementStore, 'canUseProFeature').mockReturnValue(true);
		const { plugin } = createMockPlugin({ withLlm: true });
		const ctrl = new ResearchController(plugin);
		patchResearchState({
			topic: 'Reranker Pass',
			scope: 'vault',
			depth: 'quick',
			phase: 'plan-review',
			plan: {
				topic: 'Reranker Pass',
				rationale: '',
				subQuestions: [{ id: 'q1', question: 'Q1', vaultQuery: 'v1', webQuery: '', enabled: true }],
				estimatedLlmCalls: 1,
				estimatedWebCalls: 0,
				totalPreflightVaultHits: 0,
			},
		});

		const draft = {
			title: 'Reranker Pass',
			bodyMarkdown: 'Body',
			fullMarkdown: 'Body',
			usedEvidenceIds: ['E1'],
			unusedEvidenceIds: [],
			strippedHallucinatedIds: [],
			conflicts: [],
			knowledgeGaps: [],
			hasTimelineSection: false,
			createdAt: Date.now(),
		};

		// 1. 미설정 시 reranker 미전달
		const execSpy = vi.spyOn(ResearchStateMachine.prototype, 'execute').mockResolvedValueOnce({
			evidence: SAMPLE_EVIDENCE,
			draft,
		});
		await ctrl.startExecution();
		expect(execSpy.mock.calls[0]?.[0].reranker).toBeUndefined();

		// 2. 설정 시 providerConfig + modelId 전달
		plugin.settings.connections.rerankerProviderId = 'prov-1';
		plugin.settings.connections.rerankerModelId = 'gpt-4o-mini';
		execSpy.mockResolvedValueOnce({ evidence: SAMPLE_EVIDENCE, draft });
		await ctrl.startExecution();
		expect(execSpy.mock.calls[1]?.[0].reranker).toEqual({
			providerConfig: expect.objectContaining({ id: 'prov-1' }),
			modelId: 'gpt-4o-mini',
		});
		ctrl.destroy();
	});

	it('무료 상태에서 resetSession 호출 시 잠긴 Pro 깊이·템플릿을 무료 기본값으로 보정한다', () => {
		const { plugin } = createMockPlugin();
		const ctrl = new ResearchController(plugin);
		patchResearchState({
			phase: 'review',
			depth: 'deep',
			templateId: 'comparison',
			customTemplatePath: 'Templates/custom.md',
		});

		ctrl.resetSession();

		const next = getResearchState();
		expect(next.phase).toBe('idle');
		expect(next.depth).toBe('quick');
		expect(next.templateId).toBe('briefing');
		expect(next.customTemplatePath).toBe('');
		ctrl.destroy();
	});

	it('수집 단계 전환(gap-analyzing/synthesizing)과 백그라운드 전환(visibilitychange) 시 중간 체크포인트를 저장하고 취소 후 지연 저장을 차단한다', async () => {
		vi.spyOn(entitlementStore, 'canUseProFeature').mockReturnValue(true);
		const { plugin, sessionsMap } = createMockPlugin({ withWeb: true });
		const writeSpy = plugin.app.vault.adapter.write as ReturnType<typeof vi.fn>;
		const ctrl = new ResearchController(plugin);
		patchResearchState({
			topic: 'Checkpoint Topic',
			scope: 'web',
			depth: 'standard',
			templateId: 'briefing',
			phase: 'plan-review',
			plan: {
				topic: 'Checkpoint Topic',
				rationale: '',
				subQuestions: [{ id: 'q1', question: 'Q1', vaultQuery: '', webQuery: 'w1', enabled: true }],
				estimatedLlmCalls: 2,
				estimatedWebCalls: 1,
				totalPreflightVaultHits: 0,
			},
		});

		const origVisDesc = Object.getOwnPropertyDescriptor(document, 'visibilityState');
		let resolveExec!: (v: { evidence: ResearchEvidenceItem[]; draft: never }) => void;
		let capturedCallbacks: Parameters<ResearchStateMachine['execute']>[0]['callbacks'];
		vi.spyOn(ResearchStateMachine.prototype, 'execute').mockImplementationOnce((params) => {
			capturedCallbacks = params.callbacks;
			return new Promise((resolve) => {
				resolveExec = resolve;
			});
		});

		const execPromise = ctrl.startExecution();
		await Promise.resolve();

		// 근거 업데이트 후 gap-analyzing / synthesizing 진입 시 자동 체크포인트 저장
		capturedCallbacks?.onEvidenceUpdated?.(SAMPLE_EVIDENCE);
		capturedCallbacks?.onPhaseChange?.('gap-analyzing', 'Gap check', 1);
		await vi.waitFor(() => {
			expect(writeSpy).toHaveBeenCalledTimes(1);
		});
		expect(sessionsMap.size).toBe(1);

		capturedCallbacks?.onPhaseChange?.('synthesizing', 'Synthesizing', 1);
		await vi.waitFor(() => {
			expect(writeSpy).toHaveBeenCalledTimes(2);
		});

		// 백그라운드 전환(visibilityState === 'hidden') 시 체크포인트 저장
		Object.defineProperty(document, 'visibilityState', {
			configurable: true,
			get: () => 'hidden',
		});
		document.dispatchEvent(new Event('visibilitychange'));
		await vi.waitFor(() => {
			expect(writeSpy).toHaveBeenCalledTimes(3);
		});

		// 취소 후에는 지연된 콜백 및 visibilitychange가 추가 저장을 유발하지 않음
		ctrl.cancelActiveRun();
		writeSpy.mockClear();
		capturedCallbacks?.onPhaseChange?.('synthesizing', 'Stale', 2);
		document.dispatchEvent(new Event('visibilitychange'));
		await new Promise((resolve) => setTimeout(resolve, 10));
		expect(writeSpy).not.toHaveBeenCalled();

		resolveExec({ evidence: SAMPLE_EVIDENCE, draft: null as never });
		await execPromise;

		if (origVisDesc) {
			Object.defineProperty(document, 'visibilityState', origVisDesc);
		} else {
			delete (document as unknown as { visibilityState?: string }).visibilityState;
		}
		ctrl.destroy();
	});

	it('로컬 프로바이더일 때만 startExecution/resynthesizeSelected가 reduceReasoning: off를 전달한다', async () => {
		const { plugin } = createMockPlugin({ withWeb: true });
		const ctrl = new ResearchController(plugin);
		patchResearchState({
			topic: 'Reasoning Policy Topic',
			scope: 'web',
			depth: 'quick',
			templateId: 'briefing',
			phase: 'plan-review',
			evidence: SAMPLE_EVIDENCE,
			plan: {
				topic: 'Reasoning Policy Topic',
				rationale: '',
				subQuestions: [{ id: 'q1', question: 'Q1', vaultQuery: '', webQuery: 'w1', enabled: true }],
				estimatedLlmCalls: 1,
				estimatedWebCalls: 1,
				totalPreflightVaultHits: 0,
			},
		});
		const draft = {
			title: 'Report',
			bodyMarkdown: 'Body',
			fullMarkdown: 'Body',
			usedEvidenceIds: ['E1'],
			unusedEvidenceIds: [],
			strippedHallucinatedIds: [],
			conflicts: [],
			knowledgeGaps: [],
			hasTimelineSection: false,
			createdAt: Date.now(),
		};

		// 1. 클라우드(openai)는 reduceReasoning 미전달
		const execSpy = vi.spyOn(ResearchStateMachine.prototype, 'execute').mockResolvedValueOnce({
			evidence: SAMPLE_EVIDENCE,
			draft,
		});
		await ctrl.startExecution();
		expect(execSpy.mock.calls[0]?.[0].reduceReasoning).toBeUndefined();

		const resynthSpy = vi.spyOn(ResearchStateMachine.prototype, 'resynthesize').mockResolvedValueOnce(draft);
		await ctrl.resynthesizeSelected();
		expect(resynthSpy.mock.calls[0]?.[0].reduceReasoning).toBeUndefined();

		// 2. 로컬(ollama)은 reduceReasoning: { effort: 'off' } 전달
		plugin.settings.connections.providers = [
			{
				id: 'ollama-1',
				type: 'ollama',
				baseUrl: 'http://localhost:11434',
				credential: '',
				availableModels: ['qwen4:35b-a3b'],
				isVerified: true,
			},
		];
		plugin.settings.connections.taskProviderId = 'ollama-1';
		plugin.settings.connections.taskModelId = 'qwen4:35b-a3b';

		execSpy.mockResolvedValueOnce({ evidence: SAMPLE_EVIDENCE, draft });
		await ctrl.startExecution();
		expect(execSpy.mock.calls[1]?.[0].reduceReasoning).toEqual({ effort: 'off' });

		resynthSpy.mockResolvedValueOnce(draft);
		await ctrl.resynthesizeSelected();
		expect(resynthSpy.mock.calls[1]?.[0].reduceReasoning).toEqual({ effort: 'off' });
		ctrl.destroy();
	});

	it('무료 사용자는 Pro 템플릿/깊이로 복원된 세션의 재합성(resynthesizeSelected)이 차단된다', async () => {
		const isProSpy = vi.spyOn(entitlementStore, 'canUseProFeature').mockReturnValue(true);
		const { plugin } = createMockPlugin({ withLlm: true });
		const ctrl = new ResearchController(plugin);
		const resynthSpy = vi.spyOn(ResearchStateMachine.prototype, 'resynthesize');

		// Pro 시절 저장된 세션 시뮬레이션 (comparison + deep)
		patchResearchState({
			topic: 'Legacy Pro Session',
			scope: 'vault',
			depth: 'deep',
			templateId: 'comparison',
			phase: 'review',
			evidence: SAMPLE_EVIDENCE,
			draft: {
				title: 'Legacy',
				bodyMarkdown: 'Old body',
				fullMarkdown: 'Old body',
				usedEvidenceIds: ['E1'],
				unusedEvidenceIds: ['E2'],
				strippedHallucinatedIds: [],
				conflicts: [],
				knowledgeGaps: [],
				hasTimelineSection: false,
				createdAt: Date.now(),
			},
		});

		// 무료 티어로 만료/전환 후 재합성 시도 → Pro 업그레이드 안내 후 차단
		isProSpy.mockReturnValue(false);
		await ctrl.resynthesizeSelected();
		expect(proUpgradeModal.requestProUpgrade).toHaveBeenCalledTimes(1);
		expect(resynthSpy).not.toHaveBeenCalled();

		// Pro 템플릿이 아니어도 depth가 deep이면 일괄 차단
		patchResearchState({ templateId: 'briefing', depth: 'deep' });
		await ctrl.resynthesizeSelected();
		expect(proUpgradeModal.requestProUpgrade).toHaveBeenCalledTimes(2);
		expect(resynthSpy).not.toHaveBeenCalled();
		ctrl.destroy();
	});

	it('loadPersistedSession은 이전 세션 잔여 상태(MOC·로그·강조·커스텀 템플릿)를 초기화하고 지연 복원을 무시한다', async () => {
		vi.spyOn(entitlementStore, 'canUseProFeature').mockReturnValue(true);
		const { plugin, sessionsMap } = createMockPlugin({ withLlm: true });
		const ctrl = new ResearchController(plugin);

		const savedSession: ResearchPersistedSession = {
			id: 'rs_clean_target',
			topic: 'Clean Session',
			scope: 'vault',
			depth: 'quick',
			templateId: 'briefing',
			plan: null,
			evidence: SAMPLE_EVIDENCE,
			draft: {
				title: 'Clean Draft',
				bodyMarkdown: 'Clean body.',
				fullMarkdown: 'Clean body.',
				usedEvidenceIds: ['E1'],
				unusedEvidenceIds: ['E2'],
				strippedHallucinatedIds: [],
				conflicts: [],
				knowledgeGaps: [],
				hasTimelineSection: false,
				createdAt: 100,
			},
			savedRecord: null,
			createdAt: 100,
			updatedAt: 100,
		};
		sessionsMap.set(
			'.obsidian/plugins/lumina/research-sessions.json',
			JSON.stringify({ version: 1, sessions: [savedSession] }),
		);

		patchResearchState({
			customTemplatePath: 'Templates/Old.md',
			progressMessage: 'Old progress',
			currentRound: 2,
			progressLog: [{ id: 'l1', step: 'collecting', message: 'old', timestamp: 1 }],
			highlightedEvidenceId: 'E1',
			mocTargets: [{ path: 'OldMOC.md', basename: 'OldMOC', sectionHeading: '' }],
			isApplyingMoc: true,
			mocApplyStatus: 'Applied: 1, Skipped: 0',
			stopAndSynthesizeRequested: true,
		});

		await ctrl.loadPersistedSession('rs_clean_target');
		const loaded = getResearchState();
		expect(loaded.sessionId).toBe('rs_clean_target');
		expect(loaded.customTemplatePath).toBe('');
		expect(loaded.progressMessage).toBe('');
		expect(loaded.currentRound).toBe(0);
		expect(loaded.progressLog).toEqual([]);
		expect(loaded.highlightedEvidenceId).toBeNull();
		expect(loaded.mocTargets).toEqual([]);
		expect(loaded.isApplyingMoc).toBe(false);
		expect(loaded.mocApplyStatus).toBeNull();
		expect(loaded.stopAndSynthesizeRequested).toBe(false);

		// 비동기 loadResearchSessions 대기 중 resetSession이 발생하면 복원을 무시
		let resolveRead: ((val: string) => void) | undefined;
		(plugin.app.vault.adapter.read as ReturnType<typeof vi.fn>).mockImplementationOnce(
			() =>
				new Promise<string>((resolve) => {
					resolveRead = resolve;
				}),
		);
		const pendingLoad = ctrl.loadPersistedSession('rs_clean_target');
		await vi.waitFor(() => {
			expect(resolveRead).toBeDefined();
		});
		ctrl.resetSession();
		const resetSessionId = getResearchState().sessionId;
		resolveRead?.(JSON.stringify({ version: 1, sessions: [savedSession] }));
		await pendingLoad;
		expect(getResearchState().sessionId).toBe(resetSessionId);
		expect(getResearchState().phase).toBe('idle');
		ctrl.destroy();
	});

	it('saveReport/applyMocBacklinks/undoLastSave는 중복 진입과 resetSession 이후 지연 상태 덮어쓰기를 방지한다', async () => {
		vi.spyOn(entitlementStore, 'canUseProFeature').mockReturnValue(true);
		const { plugin } = createMockPlugin({ withLlm: true });
		const ctrl = new ResearchController(plugin);

		const savedFile = new TFile();
		savedFile.path = 'Research/Race.md';
		savedFile.basename = 'Race';
		let resolveCreate!: (f: TFile) => void;
		(plugin.app.vault.create as ReturnType<typeof vi.fn>).mockImplementationOnce(
			() =>
				new Promise<TFile>((resolve) => {
					resolveCreate = resolve;
				}),
		);

		patchResearchState({
			topic: 'Race Topic',
			phase: 'review',
			targetFolder: 'Research',
			evidence: SAMPLE_EVIDENCE,
			draft: {
				title: 'Race',
				bodyMarkdown: 'Body',
				fullMarkdown: 'Body',
				usedEvidenceIds: ['E1'],
				unusedEvidenceIds: [],
				strippedHallucinatedIds: [],
				conflicts: [],
				knowledgeGaps: [],
				hasTimelineSection: false,
				createdAt: Date.now(),
			},
		});

		const savePromise1 = ctrl.saveReport();
		const savePromise2 = ctrl.saveReport(); // phase === 'saving' 중복 호출 무시
		await vi.waitFor(() => {
			expect(plugin.app.vault.create).toHaveBeenCalledTimes(1);
		});

		// 저장 도중 새 세션으로 리셋 후 이전 저장이 완료되어도 새 세션을 덮어쓰지 않아야 함
		ctrl.resetSession();
		const newSessionId = getResearchState().sessionId;
		resolveCreate(savedFile);
		await Promise.all([savePromise1, savePromise2]);
		expect(getResearchState().sessionId).toBe(newSessionId);
		expect(getResearchState().phase).toBe('idle');
		expect(getResearchState().draft).toBeNull();
		expect(getResearchState().lastSaved).toBeNull();

		// applyMocBacklinks 대기 중 resetSession 시 상태 덮어쓰기 방지
		let resolveMoc!: (res: { applied: string[]; skipped: string[]; rejected: string[] }) => void;
		vi.spyOn(backlinkAppender, 'applyMocBacklinksWithApproval').mockImplementationOnce(
			() =>
				new Promise((resolve) => {
					resolveMoc = resolve;
				}),
		);
		patchResearchState({
			phase: 'review',
			lastSaved: { filePath: 'Research/Race.md', basename: 'Race', savedAt: 1 },
			mocTargets: [{ path: 'MOC.md', basename: 'MOC', sectionHeading: '' }],
		});
		const mocPromise = ctrl.applyMocBacklinks();
		ctrl.resetSession();
		resolveMoc({ applied: ['MOC.md'], skipped: [], rejected: [] });
		await mocPromise;
		expect(getResearchState().mocApplyStatus).toBeNull();
		expect(getResearchState().isApplyingMoc).toBe(false);

		// undoLastSave 대기 중 resetSession 시 상태 덮어쓰기 방지 (saveReport 직후 정상 armed 경로)
		patchResearchState({
			topic: 'Undo Race',
			phase: 'review',
			targetFolder: 'Research',
			evidence: SAMPLE_EVIDENCE,
			draft: {
				title: 'Test Report',
				bodyMarkdown: 'Body',
				fullMarkdown: 'Body',
				usedEvidenceIds: ['E1'],
				unusedEvidenceIds: [],
				strippedHallucinatedIds: [],
				conflicts: [],
				knowledgeGaps: [],
				hasTimelineSection: false,
				createdAt: Date.now(),
			},
		});
		await ctrl.saveReport();
		expect(getResearchState().lastSaveUndoKind).toBe('trash');

		let resolveUndo!: (ok: boolean) => void;
		vi.spyOn(noteWriter, 'undoSavedResearchNote').mockImplementationOnce(
			() =>
				new Promise((resolve) => {
					resolveUndo = resolve;
				}),
		);
		const undoPromise = ctrl.undoLastSave();
		await vi.waitFor(() => {
			expect(noteWriter.undoSavedResearchNote).toHaveBeenCalledTimes(1);
		});
		ctrl.resetSession();
		patchResearchState({
			lastSaved: { filePath: 'Research/Keep.md', basename: 'Keep', savedAt: 3 },
		});
		resolveUndo(true);
		await undoPromise;
		expect(getResearchState().lastSaved?.filePath).toBe('Research/Keep.md');
		expect(getResearchState().isUndoingSave).toBe(false);
		ctrl.destroy();
	});

	it('startExecution은 web 전용 웹 미설정 차단, 근거 0건 예외 지역화, 오류 상태에서 재합성 실패 시 error 유지를 처리한다', async () => {
		vi.spyOn(entitlementStore, 'canUseProFeature').mockReturnValue(true);
		const { plugin } = createMockPlugin({ withWeb: false, withLlm: true });
		const ctrl = new ResearchController(plugin);
		const execSpy = vi.spyOn(ResearchStateMachine.prototype, 'execute');

		patchResearchState({
			topic: 'Web Guard',
			scope: 'web',
			phase: 'plan-review',
			draft: null,
			plan: {
				topic: 'Web Guard',
				rationale: '',
				subQuestions: [{ id: 'q1', question: 'Q1', vaultQuery: '', webQuery: 'w1', enabled: true }],
				estimatedLlmCalls: 1,
				estimatedWebCalls: 1,
				totalPreflightVaultHits: 0,
			},
		});
		await ctrl.startExecution();
		expect(execSpy).not.toHaveBeenCalled();

		// 근거 0건 예외 → 지역화된 안내 메시지로 error 전이
		patchResearchState({ scope: 'vault' });
		execSpy.mockRejectedValueOnce(new Error('No evidence collected to synthesize a report.'));
		await ctrl.startExecution();
		expect(getResearchState().phase).toBe('error');
		expect(getResearchState().errorMessage).toBe(
			localeHelpers.t('deepResearch.errors.noEvidenceCollected'),
		);

		// draft가 없는 error 상태에서 resynthesizeSelected() 실패 시 빈 review 대신 error 상태 유지
		patchResearchState({
			phase: 'error',
			draft: null,
			evidence: SAMPLE_EVIDENCE,
		});
		vi.spyOn(ResearchStateMachine.prototype, 'resynthesize').mockRejectedValueOnce(
			new Error('synth boom'),
		);
		await ctrl.resynthesizeSelected();
		expect(getResearchState().phase).toBe('error');
		expect(getResearchState().errorMessage).toBe('synth boom');
		ctrl.destroy();
	});

	it('재합성 취소 시 기존 draft(review)로 복귀하고, 실패/취소 시 lastSaved를 유지하며 성공 시에만 초기화한다', async () => {
		vi.spyOn(entitlementStore, 'canUseProFeature').mockReturnValue(true);
		const { plugin } = createMockPlugin();
		const ctrl = new ResearchController(plugin);
		const initialDraft = {
			title: 'Saved Draft',
			bodyMarkdown: 'Original saved body',
			fullMarkdown: '# Saved Draft\n\nOriginal saved body',
			usedEvidenceIds: ['E1'],
			unusedEvidenceIds: [],
			strippedHallucinatedIds: [],
			conflicts: [],
			knowledgeGaps: [],
			hasTimelineSection: false,
			createdAt: Date.now(),
		};
		const savedRec = {
			filePath: 'Research/Test Report.md',
			basename: 'Test Report',
			savedAt: Date.now(),
		};
		patchResearchState({
			topic: 'Resynth Cancel',
			phase: 'review',
			evidence: SAMPLE_EVIDENCE,
			draft: initialDraft,
			lastSaved: savedRec,
			plan: {
				topic: 'Resynth Cancel',
				rationale: '',
				subQuestions: [{ id: 'q1', question: 'Q1', vaultQuery: 'v1', webQuery: '', enabled: true }],
				estimatedLlmCalls: 1,
				estimatedWebCalls: 0,
				totalPreflightVaultHits: 0,
			},
		});

		// 1) 재합성 진행 중 취소 → review 복귀, streamingMarkdown 복원, lastSaved 보존
		let rejectResynth!: (err: Error) => void;
		vi.spyOn(ResearchStateMachine.prototype, 'resynthesize').mockImplementationOnce((params) => {
			params.callbacks?.onPhaseChange?.('synthesizing', 'Re-synthesizing…');
			return new Promise((_res, rej) => {
				rejectResynth = rej;
			});
		});
		const cancelRun = ctrl.resynthesizeSelected();
		await Promise.resolve();
		expect(getResearchState().phase).toBe('synthesizing');
		ctrl.cancelActiveRun();
		rejectResynth(new Error('Research cancelled'));
		await cancelRun;
		expect(getResearchState().phase).toBe('review');
		expect(getResearchState().streamingMarkdown).toBe('Original saved body');
		expect(getResearchState().lastSaved).toEqual(savedRec);

		// 2) 재합성 실패 → lastSaved 보존
		vi.spyOn(ResearchStateMachine.prototype, 'resynthesize').mockRejectedValueOnce(new Error('boom'));
		await ctrl.resynthesizeSelected();
		expect(getResearchState().phase).toBe('review');
		expect(getResearchState().lastSaved).toEqual(savedRec);

		// 3) 재합성 성공 → lastSaved 및 isDraftDirty 초기화
		patchResearchState({ isDraftDirty: true, mocApplyStatus: 'Applied: 1' });
		vi.spyOn(ResearchStateMachine.prototype, 'resynthesize').mockResolvedValueOnce({
			...initialDraft,
			bodyMarkdown: 'New synthesized body',
		});
		await ctrl.resynthesizeSelected();
		expect(getResearchState().phase).toBe('review');
		expect(getResearchState().lastSaved).toBeNull();
		expect(getResearchState().mocApplyStatus).toBeNull();
		expect(getResearchState().isDraftDirty).toBe(false);
		ctrl.destroy();
	});

	it('실행 중 toggleEvidenceSelection은 무시되고, updateDraft는 dirty 표시 및 디바운스 영속화를 수행한다', async () => {
		vi.useFakeTimers();
		try {
			const { plugin, sessionsMap } = createMockPlugin();
			const ctrl = new ResearchController(plugin);
			patchResearchState({
				topic: 'Dirty Persist',
				phase: 'collecting',
				evidence: SAMPLE_EVIDENCE,
				draft: {
					title: 'Dirty Title',
					bodyMarkdown: 'Body v1',
					fullMarkdown: '# Dirty Title\n\nBody v1',
					usedEvidenceIds: ['E1'],
					unusedEvidenceIds: [],
					strippedHallucinatedIds: [],
					conflicts: [],
					knowledgeGaps: [],
					hasTimelineSection: false,
					createdAt: Date.now(),
				},
			});

			// 실행 중 토글 무시
			ctrl.toggleEvidenceSelection('E1');
			expect(getResearchState().evidence[0].selected).toBe(true);

			// 검토 단계 편집 → isDraftDirty=true 및 800ms 디바운스 후 영속화
			patchResearchState({ phase: 'review' });
			ctrl.updateDraft({ bodyMarkdown: 'Body v2' });
			expect(getResearchState().isDraftDirty).toBe(true);
			expect(sessionsMap.size).toBe(0);

			await vi.advanceTimersByTimeAsync(850);
			expect(sessionsMap.size).toBe(1);
			const savedJson = Array.from(sessionsMap.values())[0];
			expect(savedJson).toContain('"draftDirty":true');
			ctrl.destroy();
		} finally {
			vi.useRealTimers();
		}
	});

	it('returnToStart는 plan을 비워 이후 주제 프리필과 설정 동기화를 허용하고, 기존 노트 업데이트·사본 저장·안전한 Undo 및 Undo 영속화를 처리한다', async () => {
		const { plugin, sessionsMap } = createMockPlugin();
		const existingFile = new TFile();
		existingFile.path = 'Research/Test Report.md';
		existingFile.name = 'Test Report.md';
		existingFile.basename = 'Test Report';
		let diskContent = '# Test Report\n\nOriginal';
		(plugin.app.vault.getAbstractFileByPath as ReturnType<typeof vi.fn>).mockImplementation(
			(p: string) => (p === existingFile.path ? existingFile : null),
		);
		(plugin.app.vault as unknown as { read: ReturnType<typeof vi.fn>; modify: ReturnType<typeof vi.fn> }).read =
			vi.fn(async () => diskContent);
		(plugin.app.vault as unknown as { modify: ReturnType<typeof vi.fn> }).modify = vi.fn(
			async (_f: TFile, next: string) => {
				diskContent = next;
			},
		);
		(plugin.app.vault.create as ReturnType<typeof vi.fn>).mockImplementation(
			async (_p: string, next: string) => {
				diskContent = next;
				return existingFile;
			},
		);

		const ctrl = new ResearchController(plugin);
		patchResearchState({
			topic: 'Initial Topic',
			phase: 'plan-review',
			plan: {
				topic: 'Initial Topic',
				rationale: '',
				subQuestions: [{ id: 'q1', question: 'Q1', vaultQuery: 'v1', webQuery: '', enabled: true }],
				estimatedLlmCalls: 1,
				estimatedWebCalls: 0,
				totalPreflightVaultHits: 0,
			},
		});

		ctrl.returnToStart();
		expect(getResearchState().phase).toBe('idle');
		expect(getResearchState().plan).toBeNull();
		expect(getResearchState().topic).toBe('Initial Topic');

		// 동일 경로 저장 → 업데이트 → Undo 시 파일 삭제 대신 직전 본문 복원
		patchResearchState({
			topic: 'Test Report',
			phase: 'review',
			targetFolder: 'Research',
			lastSaved: { filePath: 'Research/Test Report.md', basename: 'Test Report', savedAt: 1 },
			draft: {
				title: 'Test Report',
				bodyMarkdown: 'Edited v2',
				fullMarkdown: '# Test Report\n\nEdited v2',
				usedEvidenceIds: [],
				unusedEvidenceIds: [],
				strippedHallucinatedIds: [],
				conflicts: [],
				knowledgeGaps: [],
				hasTimelineSection: false,
				createdAt: Date.now(),
			},
		});
		expect(ctrl.canUpdateSavedNote()).toBe(true);
		await ctrl.saveReport();
		expect(plugin.app.vault.modify).toHaveBeenCalledTimes(1);
		expect(plugin.app.vault.create).not.toHaveBeenCalled();
		expect(plugin.app.workspace.getLeaf).not.toHaveBeenCalled();
		expect(diskContent).toContain('Edited v2');
		expect(getResearchState().isDraftDirty).toBe(false);
		expect(getResearchState().lastSaveUndoKind).toBe('restore');

		// 업데이트 직후 Undo → 본문 복원 + trash 미호출 + isDraftDirty=true + lastSaveUndoKind=null
		await ctrl.undoLastSave();
		expect(plugin.app.fileManager.trashFile).not.toHaveBeenCalled();
		expect(diskContent).toBe('# Test Report\n\nOriginal');
		expect(getResearchState().isDraftDirty).toBe(true);
		expect(getResearchState().lastSaveUndoKind).toBeNull();

		// 업데이트 Undo 후 2차 호출 → no-op이며 기존 노트를 휴지통으로 삭제하지 않음
		await ctrl.undoLastSave();
		expect(plugin.app.fileManager.trashFile).not.toHaveBeenCalled();
		expect(getResearchState().lastSaved?.filePath).toBe('Research/Test Report.md');

		// 사본 저장(mode='copy') → create 호출 + 탭 열기 + Undo 시 trash + 세션 savedRecord=null 영속화
		await ctrl.saveReport('copy');
		expect(plugin.app.vault.create).toHaveBeenCalledTimes(1);
		expect(plugin.app.workspace.getLeaf).toHaveBeenCalledWith('tab');
		expect(getResearchState().lastSaveUndoKind).toBe('trash');
		vi.spyOn(noteWriter, 'undoSavedResearchNote').mockResolvedValueOnce(true);
		await ctrl.undoLastSave();
		expect(getResearchState().lastSaved).toBeNull();
		expect(getResearchState().lastSaveUndoKind).toBeNull();
		const persisted = JSON.parse(Array.from(sessionsMap.values())[0]) as {
			sessions: Array<{ savedRecord: unknown }>;
		};
		expect(persisted.sessions[0].savedRecord).toBeNull();

		// 외부 삭제된 파일 askReportInChat → 안전 종료
		patchResearchState({
			lastSaved: { filePath: 'Research/Deleted.md', basename: 'Deleted', savedAt: 2 },
		});
		await ctrl.askReportInChat();
		expect(viewHelper.activateView).not.toHaveBeenCalled();
		ctrl.destroy();
	});

	it('returnToStart 및 startPlanning은 새 sessionId를 발급해 이전 최근 세션을 덮어쓰지 않고, 직접 재개 시에만 기존 sessionId를 유지한다', async () => {
		const { plugin, sessionsMap } = createMockPlugin({ withLlm: true });
		vi.spyOn(llmProviders, 'createProvider').mockReturnValue(createMockProvider());
		const ctrl = new ResearchController(plugin);

		const previousSession: ResearchPersistedSession = {
			id: 'rs_saved_prev',
			topic: 'Saved Topic',
			scope: 'vault',
			depth: 'quick',
			templateId: 'briefing',
			plan: {
				topic: 'Saved Topic',
				rationale: '',
				subQuestions: [{ id: 'q1', question: 'Q1', vaultQuery: 'v1', webQuery: '', enabled: true }],
				estimatedLlmCalls: 1,
				estimatedWebCalls: 0,
				totalPreflightVaultHits: 0,
			},
			evidence: SAMPLE_EVIDENCE,
			draft: null,
			savedRecord: null,
			createdAt: 100,
			updatedAt: 100,
		};
		const idleSession: ResearchPersistedSession = {
			...previousSession,
			id: 'rs_saved_idle',
			topic: 'Idle Topic',
			plan: null,
			evidence: [],
		};
		sessionsMap.set(
			'.obsidian/plugins/lumina/research-sessions.json',
			JSON.stringify({ version: 1, sessions: [previousSession, idleSession] }),
		);

		vi.spyOn(ResearchStateMachine.prototype, 'plan').mockResolvedValue({
			topic: 'Brand New Topic',
			rationale: '',
			subQuestions: [{ id: 'q2', question: 'Q2', vaultQuery: 'v2', webQuery: '', enabled: true }],
			estimatedLlmCalls: 1,
			estimatedWebCalls: 0,
			totalPreflightVaultHits: 0,
		});
		vi.spyOn(ResearchStateMachine.prototype, 'execute').mockResolvedValue({
			evidence: SAMPLE_EVIDENCE,
			draft: {
				title: 'New Report',
				bodyMarkdown: 'Body',
				fullMarkdown: '# New Report\n\nBody',
				usedEvidenceIds: ['E1'],
				unusedEvidenceIds: [],
				strippedHallucinatedIds: [],
				conflicts: [],
				knowledgeGaps: [],
				hasTimelineSection: false,
				createdAt: Date.now(),
			},
		});

		// 1) plan-review 복원 → returnToStart → 새 주제 실행 시 기존 세션 보존
		await ctrl.loadPersistedSession('rs_saved_prev');
		expect(getResearchState().sessionId).toBe('rs_saved_prev');
		ctrl.returnToStart();
		expect(getResearchState().sessionId).not.toBe('rs_saved_prev');
		await ctrl.startPlanning('Brand New Topic');
		const newRunSessionId = getResearchState().sessionId;
		expect(newRunSessionId).not.toBe('rs_saved_prev');
		await ctrl.startExecution();

		const afterNewRun = JSON.parse(
			sessionsMap.get('.obsidian/plugins/lumina/research-sessions.json') ?? '{}',
		) as { sessions: ResearchPersistedSession[] };
		expect(afterNewRun.sessions.some((s) => s.id === 'rs_saved_prev' && s.topic === 'Saved Topic')).toBe(true);
		expect(afterNewRun.sessions.some((s) => s.id === newRunSessionId && s.topic === 'Brand New Topic')).toBe(true);

		// 2) idle 세션 복원 후 returnToStart 없이 바로 startPlanning 호출 시에도 새 sessionId 발급
		await ctrl.loadPersistedSession('rs_saved_idle');
		expect(getResearchState().phase).toBe('idle');
		expect(getResearchState().sessionId).toBe('rs_saved_idle');
		await ctrl.startPlanning('Another Topic');
		expect(getResearchState().sessionId).not.toBe('rs_saved_idle');

		// 3) plan-review 복원 후 뒤로가기 없이 바로 startExecution 호출 시 기존 sessionId 유지
		await ctrl.loadPersistedSession('rs_saved_prev');
		expect(getResearchState().phase).toBe('plan-review');
		await ctrl.startExecution();
		expect(getResearchState().sessionId).toBe('rs_saved_prev');

		ctrl.destroy();
	});

	it('undoLastSave는 외부 수정(디스크·열린 에디터 버퍼), 파일 삭제, CRLF, 저장 중/중복 호출을 안전하게 방어한다', async () => {
		const { plugin } = createMockPlugin();
		const targetFile = new TFile();
		targetFile.path = 'Research/Safe Undo.md';
		targetFile.name = 'Safe Undo.md';
		targetFile.basename = 'Safe Undo';
		let fileExists = true;
		let diskContent = '';
		let openEditorContent: string | null = null;

		(plugin.app.vault.getAbstractFileByPath as ReturnType<typeof vi.fn>).mockImplementation((p: string) =>
			fileExists && p === targetFile.path ? targetFile : null,
		);
		(plugin.app.vault.create as ReturnType<typeof vi.fn>).mockImplementation(
			async (_p: string, content: string) => {
				fileExists = true;
				diskContent = content;
				return targetFile;
			},
		);
		(plugin.app.vault.read as ReturnType<typeof vi.fn>).mockImplementation(async () => diskContent);
		(plugin.app.vault.modify as ReturnType<typeof vi.fn>).mockImplementation(
			async (_f: TFile, content: string) => {
				diskContent = content;
			},
		);
		(plugin.app.workspace as unknown as { getLeavesOfType: ReturnType<typeof vi.fn> }).getLeavesOfType =
			vi.fn(() =>
				openEditorContent === null
					? []
					: [
							{
								view: {
									file: targetFile,
									editor: { getValue: () => openEditorContent as string },
								},
							},
						],
			);

		const ctrl = new ResearchController(plugin);
		const setDraft = (body: string) => {
			patchResearchState({
				topic: 'Safe Undo',
				phase: 'review',
				targetFolder: 'Research',
				evidence: [],
				draft: {
					title: 'Safe Undo',
					bodyMarkdown: body,
					fullMarkdown: `# Safe Undo\n\n${body}`,
					usedEvidenceIds: [],
					unusedEvidenceIds: [],
					strippedHallucinatedIds: [],
					conflicts: [],
					knowledgeGaps: [],
					hasTimelineSection: false,
					createdAt: Date.now(),
				},
			});
		};

		// 1) 새 저장 후 디스크가 외부 수정된 경우 → trash 차단 + lastSaveUndoKind 해제
		setDraft('Initial v1');
		await ctrl.saveReport();
		expect(getResearchState().lastSaveUndoKind).toBe('trash');
		diskContent += '\n\nUser manual note';
		await ctrl.undoLastSave();
		expect(plugin.app.fileManager.trashFile).not.toHaveBeenCalled();
		expect(getResearchState().lastSaveUndoKind).toBeNull();
		expect(getResearchState().lastSaved?.filePath).toBe(targetFile.path);

		// 2) 업데이트 후 열린 에디터 버퍼에만 미저장 수정이 있는 경우 → restore 덮어쓰기 차단
		// (1단계에서 디스크가 외부 수정되었으므로 업데이트 직전 덮어쓰기 확인 모달을 승인)
		setDraft('Updated v2');
		const overwriteSpy = vi
			.spyOn(overwriteModal, 'confirmResearchOverwrite')
			.mockResolvedValueOnce('overwrite');
		await ctrl.saveReport();
		expect(overwriteSpy).toHaveBeenCalledTimes(1);
		expect(getResearchState().lastSaveUndoKind).toBe('restore');
		const savedV2 = diskContent;
		openEditorContent = `${savedV2}\n\nUnsaved editor edit`;
		const modifyCallsBefore = (plugin.app.vault.modify as ReturnType<typeof vi.fn>).mock.calls.length;
		await ctrl.undoLastSave();
		expect((plugin.app.vault.modify as ReturnType<typeof vi.fn>).mock.calls.length).toBe(modifyCallsBefore);
		expect(diskContent).toBe(savedV2);
		expect(getResearchState().lastSaveUndoKind).toBeNull();

		// 3) Windows CRLF 줄바꿈만 다른 동일 본문에서는 정상 Undo(trash) 허용
		openEditorContent = null;
		await ctrl.saveReport('copy');
		expect(getResearchState().lastSaveUndoKind).toBe('trash');
		diskContent = diskContent.replace(/\n/g, '\r\n');
		await ctrl.undoLastSave();
		expect(plugin.app.fileManager.trashFile).toHaveBeenCalledTimes(1);
		expect(getResearchState().lastSaved).toBeNull();
		expect(getResearchState().lastSaveUndoKind).toBeNull();

		// 4) 저장 후 외부에서 파일이 삭제된 경우 → missing 안내 후 lastSaveUndoKind 정리
		setDraft('For missing check');
		await ctrl.saveReport();
		expect(getResearchState().lastSaveUndoKind).toBe('trash');
		fileExists = false;
		await ctrl.undoLastSave();
		expect(plugin.app.fileManager.trashFile).toHaveBeenCalledTimes(1);
		expect(getResearchState().lastSaveUndoKind).toBeNull();

		// 5) phase === 'saving' 또는 isUndoingSave 중복 호출 시 진입 차단
		fileExists = true;
		setDraft('For reentrancy check');
		await ctrl.saveReport('copy');
		expect(getResearchState().lastSaveUndoKind).toBe('trash');
		patchResearchState({ phase: 'saving' });
		await ctrl.undoLastSave();
		expect(plugin.app.fileManager.trashFile).toHaveBeenCalledTimes(1);
		expect(getResearchState().lastSaveUndoKind).toBe('trash');

		patchResearchState({ phase: 'review', isUndoingSave: true });
		await ctrl.undoLastSave();
		expect(plugin.app.fileManager.trashFile).toHaveBeenCalledTimes(1);
		expect(getResearchState().lastSaveUndoKind).toBe('trash');

		ctrl.destroy();
	});

	it('Free 사용자가 과거 Pro 세션을 복원하면 단계와 무관하게 무료 옵션으로 보정해 Dead-end를 방지한다', async () => {
		const { plugin, sessionsMap } = createMockPlugin();
		const proPlanSession: ResearchPersistedSession = {
			id: 'rs_pro_plan',
			topic: 'Legacy Pro Topic',
			scope: 'vault',
			depth: 'deep',
			templateId: 'comparison',
			customTemplatePath: 'Templates/pro.md',
			plan: {
				topic: 'Legacy Pro Topic',
				rationale: 'split',
				subQuestions: [
					{ id: 'q1', question: 'Q1', vaultQuery: 'q1', webQuery: '', enabled: true },
					{ id: 'q2', question: 'Q2', vaultQuery: 'q2', webQuery: '', enabled: true },
					{ id: 'q3', question: 'Q3', vaultQuery: 'q3', webQuery: '', enabled: true },
					{ id: 'q4', question: 'Q4', vaultQuery: 'q4', webQuery: '', enabled: true },
					{ id: 'q5', question: 'Q5', vaultQuery: 'q5', webQuery: '', enabled: true },
				],
				estimatedLlmCalls: 9,
				estimatedWebCalls: 0,
				totalPreflightVaultHits: 5,
			},
			evidence: [],
			draft: null,
			savedRecord: null,
			createdAt: Date.now(),
			updatedAt: Date.now(),
		};
		sessionsMap.set(
			'.obsidian/plugins/lumina/research-sessions.json',
			JSON.stringify({ version: 1, sessions: [proPlanSession] }),
		);

		vi.spyOn(entitlementStore, 'canUseProFeature').mockReturnValue(false);
		vi.spyOn(llmProviders, 'createProvider').mockReturnValue(createMockProvider());
		const ctrl = new ResearchController(plugin);
		await ctrl.loadPersistedSession('rs_pro_plan');

		const state = getResearchState();
		expect(state.phase).toBe('plan-review');
		expect(state.depth).toBe('quick');
		expect(state.templateId).toBe('briefing');
		expect(state.customTemplatePath).toBe('');
		// 하위 질문은 삭제되지 않고 앞 3개만 활성 유지
		expect(state.plan?.subQuestions).toHaveLength(5);
		expect(state.plan?.subQuestions.filter((q) => q.enabled).map((q) => q.id)).toEqual([
			'q1',
			'q2',
			'q3',
		]);

		// 디스크 영속 세션은 복원만으로 덮어쓰지 않음
		const stored = JSON.parse(
			sessionsMap.get('.obsidian/plugins/lumina/research-sessions.json') ?? '{}',
		) as { sessions: ResearchPersistedSession[] };
		expect(stored.sessions[0]?.depth).toBe('deep');
		expect(stored.sessions[0]?.templateId).toBe('comparison');

		ctrl.destroy();
	});

	it('handleProDowngrade는 진행 중 Pro 실행만 취소하고 무료 실행은 유지한다', () => {
		const { plugin } = createMockPlugin();
		const canProSpy = vi.spyOn(entitlementStore, 'canUseProFeature').mockReturnValue(false);
		const ctrl = new ResearchController(plugin);
		const cancelSpy = vi.spyOn(ctrl, 'cancelActiveRun');

		// 무료 호환 실행은 취소하지 않음
		patchResearchState({
			phase: 'collecting',
			depth: 'quick',
			templateId: 'briefing',
			customTemplatePath: '',
			plan: null,
		});
		ctrl.handleProDowngrade();
		expect(cancelSpy).not.toHaveBeenCalled();

		// Pro 옵션 실행은 즉시 취소하고 무료 옵션으로 보정
		patchResearchState({
			phase: 'collecting',
			depth: 'deep',
			templateId: 'comparison',
		});
		ctrl.handleProDowngrade();
		expect(cancelSpy).toHaveBeenCalledTimes(1);
		expect(getResearchState().depth).toBe('quick');
		expect(getResearchState().templateId).toBe('briefing');

		canProSpy.mockRestore();
		ctrl.destroy();
	});

	it('볼트 전용 모드에서 RAG 비활성 또는 인덱스 비어 있음 상태이면 startPlanning과 startExecution을 차단한다', async () => {
		const disabledRes = createMockPlugin({ ragEnabled: false });
		const disabledCtrl = new ResearchController(disabledRes.plugin);
		const planSpy = vi.spyOn(ResearchStateMachine.prototype, 'plan');
		const execSpy = vi.spyOn(ResearchStateMachine.prototype, 'execute');

		patchResearchState({ topic: 'Blocked Disabled', scope: 'vault' });
		await disabledCtrl.startPlanning();
		expect(planSpy).not.toHaveBeenCalled();
		expect(getResearchState().phase).toBe('idle');
		disabledCtrl.destroy();

		const emptyRes = createMockPlugin({ ragEnabled: true, withIndexer: false });
		const emptyCtrl = new ResearchController(emptyRes.plugin);
		patchResearchState({
			topic: 'Blocked Empty',
			scope: 'vault',
			phase: 'plan-review',
			plan: {
				topic: 'Blocked Empty',
				rationale: '',
				subQuestions: [{ id: 'q1', question: 'Q1', vaultQuery: 'q1', webQuery: '', enabled: true }],
				estimatedLlmCalls: 2,
				estimatedWebCalls: 0,
				totalPreflightVaultHits: 0,
			},
		});
		await emptyCtrl.startPlanning();
		await emptyCtrl.startExecution();
		expect(planSpy).not.toHaveBeenCalled();
		expect(execSpy).not.toHaveBeenCalled();
		emptyCtrl.destroy();
	});

	it('updateSubQuestion은 직전 질문과 같은 자동 파생 쿼리만 따라가고 직접 편집·공백 정규화를 보존한다', () => {
		vi.spyOn(entitlementStore, 'canUseProFeature').mockReturnValue(true);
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
				],
				estimatedLlmCalls: 1,
				estimatedWebCalls: 0,
				totalPreflightVaultHits: 0,
			},
		});

		// 추가된 질문은 쿼리가 질문과 동일하므로 질문 수정 시 양쪽 모두 따라감
		ctrl.addSubQuestion('Q3');
		const addedId = getResearchState().plan?.subQuestions[1].id ?? '';
		ctrl.updateSubQuestion(addedId, { question: 'Q3 refined' });
		expect(getResearchState().plan?.subQuestions[1].vaultQuery).toBe('Q3 refined');
		expect(getResearchState().plan?.subQuestions[1].webQuery).toBe('Q3 refined');

		// vaultQuery만 직접 편집한 뒤 질문을 수정하면 webQuery만 따라가고 vaultQuery는 유지
		ctrl.updateSubQuestion(addedId, { vaultQuery: 'custom vault kw' });
		ctrl.updateSubQuestion(addedId, { question: 'Q3 final' });
		expect(getResearchState().plan?.subQuestions[1].vaultQuery).toBe('custom vault kw');
		expect(getResearchState().plan?.subQuestions[1].webQuery).toBe('Q3 final');

		// 공백만 입력된 검색어는 질문 폴백이 동작하도록 빈 문자열로 정규화
		ctrl.updateSubQuestion(addedId, { vaultQuery: '   ', webQuery: '\t ' });
		expect(getResearchState().plan?.subQuestions[1].vaultQuery).toBe('');
		expect(getResearchState().plan?.subQuestions[1].webQuery).toBe('');

		// 직접 편집 후 질문 변경 시 기존 커스텀 쿼리 유지
		ctrl.updateSubQuestion('q1', { vaultQuery: 'manual v1' });
		ctrl.updateSubQuestion('q1', { question: 'Q1 edited' });
		expect(getResearchState().plan?.subQuestions[0].vaultQuery).toBe('manual v1');
		expect(getResearchState().plan?.subQuestions[0].webQuery).toBe('w1');
		ctrl.destroy();
	});

	it('재합성 실패 및 실행 중 취소 시 evidenceSelectionDirty를 true로 유지하고 기존 초안을 보존한다', async () => {
		vi.spyOn(entitlementStore, 'canUseProFeature').mockReturnValue(true);
		const { plugin } = createMockPlugin({ withWeb: true });
		const ctrl = new ResearchController(plugin);
		const originalDraft = {
			title: 'Original Report',
			bodyMarkdown: 'Original Body [[Note A]].',
			fullMarkdown: '# Original Report\n\nOriginal Body [[Note A]].',
			usedEvidenceIds: ['E1', 'E2'],
			unusedEvidenceIds: [],
			strippedHallucinatedIds: [],
			webCitationNumbers: { E2: 1 },
			conflicts: [],
			knowledgeGaps: [],
			hasTimelineSection: false,
			createdAt: Date.now(),
		};
		patchResearchState({
			topic: 'AI Agents',
			scope: 'vault-web',
			depth: 'standard',
			templateId: 'comparison',
			phase: 'review',
			evidence: SAMPLE_EVIDENCE.map((item) => ({ ...item, selected: true })),
			draft: originalDraft,
			evidenceSelectionDirty: false,
		});

		// (a) 실패(reject) 시 dirty 유지, review 복귀
		ctrl.toggleEvidenceSelection('E2');
		expect(getResearchState().evidenceSelectionDirty).toBe(true);
		vi.spyOn(ResearchStateMachine.prototype, 'resynthesize').mockRejectedValueOnce(
			new Error('resynth failed'),
		);
		await ctrl.resynthesizeSelected();
		expect(getResearchState().phase).toBe('review');
		expect(getResearchState().evidenceSelectionDirty).toBe(true);
		expect(getResearchState().draft?.bodyMarkdown).toBe('Original Body [[Note A]].');

		// (b) 실행 중 취소 후 늦게 resolve되어도 dirty 유지 및 기존 초안 보존
		vi.spyOn(ResearchStateMachine.prototype, 'resynthesize').mockImplementationOnce(async () => {
			ctrl.cancelActiveRun();
			return { ...originalDraft, bodyMarkdown: 'Stale Resynth Body' };
		});
		await ctrl.resynthesizeSelected();
		expect(getResearchState().phase).toBe('review');
		expect(getResearchState().evidenceSelectionDirty).toBe(true);
		expect(getResearchState().draft?.bodyMarkdown).toBe('Original Body [[Note A]].');
		ctrl.destroy();
	});

	it('saveReport(auto)는 외부 수정 감지 시 취소·사본 저장·덮어쓰기를 분기하고, Undo 복원 후 재업데이트와 copy 저장에서는 모달을 띄우지 않는다', async () => {
		const { plugin } = createMockPlugin();
		const targetFile = new TFile();
		targetFile.path = 'Research/Safe_Overwrite.md';
		targetFile.name = 'Safe_Overwrite.md';
		targetFile.basename = 'Safe_Overwrite';
		let fileExists = false;
		let diskContent = '';

		(plugin.app.vault.getAbstractFileByPath as ReturnType<typeof vi.fn>).mockImplementation(
			(p: string) => (fileExists && p === targetFile.path ? targetFile : null),
		);
		(plugin.app.vault.create as ReturnType<typeof vi.fn>).mockImplementation(
			async (p: string, content: string) => {
				if (p === targetFile.path) {
					fileExists = true;
					diskContent = content;
					return targetFile;
				}
				const copyFile = new TFile();
				copyFile.path = p;
				copyFile.basename = p.split('/').pop()?.replace(/\.md$/, '') ?? 'copy';
				return copyFile;
			},
		);
		(plugin.app.vault.read as ReturnType<typeof vi.fn>).mockImplementation(async () => diskContent);
		(plugin.app.vault.modify as ReturnType<typeof vi.fn>).mockImplementation(
			async (_f: TFile, content: string) => {
				diskContent = content;
			},
		);

		const modalSpy = vi.spyOn(overwriteModal, 'confirmResearchOverwrite');
		const ctrl = new ResearchController(plugin);
		patchResearchState({
			topic: 'Safe Overwrite',
			phase: 'review',
			targetFolder: 'Research',
			evidence: SAMPLE_EVIDENCE,
			draft: {
				title: 'Safe Overwrite',
				bodyMarkdown: 'Body v1 [[Note A]].',
				fullMarkdown: '# Safe Overwrite\n\nBody v1 [[Note A]].',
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

		// 최초 저장 (v1)
		await ctrl.saveReport('auto');
		expect(plugin.app.vault.create).toHaveBeenCalledTimes(1);
		const v1Content = diskContent;

		// 외부 수정 발생 후 재저장: cancel → 파일 무변경·review 복귀·isDraftDirty 유지
		ctrl.updateDraft({ bodyMarkdown: 'Body v2 [[Note A]].' });
		diskContent = '# Safe Overwrite\n\nExternal user edit';
		modalSpy.mockResolvedValueOnce('cancel');
		await ctrl.saveReport('auto');
		expect(modalSpy).toHaveBeenCalledTimes(1);
		expect(diskContent).toBe('# Safe Overwrite\n\nExternal user edit');
		expect(getResearchState().phase).toBe('review');
		expect(getResearchState().isDraftDirty).toBe(true);

		// saveReport('copy') 직접 호출 시에는 외부 수정 모달 미표시
		await ctrl.saveReport('copy');
		expect(modalSpy).toHaveBeenCalledTimes(1);
		expect(plugin.app.vault.create).toHaveBeenCalledTimes(2);

		// 다시 기존 파일 가리키도록 복구 후 save-copy 선택 → vault.create 새 사본 생성
		patchResearchState({
			lastSaved: {
				filePath: targetFile.path,
				basename: targetFile.basename,
				savedAt: Date.now(),
				savedFolder: 'Research',
				savedTitle: 'Safe Overwrite',
				contentHash: noteWriter.computeResearchContentHash(v1Content),
			},
		});
		modalSpy.mockResolvedValueOnce('save-copy');
		await ctrl.saveReport('auto');
		expect(modalSpy).toHaveBeenCalledTimes(2);
		expect(plugin.app.vault.create).toHaveBeenCalledTimes(3);
		expect(diskContent).toBe('# Safe Overwrite\n\nExternal user edit');

		// overwrite 선택 → vault.modify 수행 (외부 수정본은 previousContent로 Undo 보관)
		patchResearchState({
			lastSaved: {
				filePath: targetFile.path,
				basename: targetFile.basename,
				savedAt: Date.now(),
				savedFolder: 'Research',
				savedTitle: 'Safe Overwrite',
				contentHash: noteWriter.computeResearchContentHash(v1Content),
			},
		});
		modalSpy.mockResolvedValueOnce('overwrite');
		await ctrl.saveReport('auto');
		expect(modalSpy).toHaveBeenCalledTimes(3);
		expect(plugin.app.vault.modify).toHaveBeenCalledTimes(1);
		expect(diskContent).toContain('Body v2');

		// Undo 복원 후 재업데이트 → 복원된 본문 해시로 갱신되어 거짓 모달 미표시 (overwrite 1 + restore 1 + re-update 1 = modify 3)
		await ctrl.undoLastSave();
		expect(diskContent).toBe('# Safe Overwrite\n\nExternal user edit');
		await ctrl.saveReport('auto');
		expect(modalSpy).toHaveBeenCalledTimes(3);
		expect(plugin.app.vault.modify).toHaveBeenCalledTimes(3);
		ctrl.destroy();
	});

	it('updateDraft는 본문 편집 시 인용·참고문헌·저장 프론트매터 출처 수를 동기화하고 제목만 수정 시 기존 참고문헌을 유지한다', async () => {
		const { plugin } = createMockPlugin();
		const ctrl = new ResearchController(plugin);
		patchResearchState({
			topic: 'Sync Citations',
			phase: 'review',
			targetFolder: 'Research',
			evidence: SAMPLE_EVIDENCE,
			draft: {
				title: 'Sync Citations',
				bodyMarkdown: 'Vault [[Note A]] and Web [1].',
				fullMarkdown: '# Sync Citations\n\nVault [[Note A]] and Web [1].',
				referencesMarkdown: '## References\n### Vault Notes\n- [[Note A]]\n### Web Sources\n1. [Web B](https://example.org/b) — example.org',
				usedEvidenceIds: ['E1', 'E2'],
				unusedEvidenceIds: [],
				strippedHallucinatedIds: [],
				webCitationNumbers: { E2: 1 },
				conflicts: [],
				knowledgeGaps: [],
				hasTimelineSection: false,
				createdAt: Date.now(),
			},
		});

		// 제목만 변경 시 기존 참고문헌·출처 수 유지
		ctrl.updateDraft({ title: 'Renamed Sync Citations' });
		expect(getResearchState().draft?.usedEvidenceIds).toEqual(['E1', 'E2']);
		expect(getResearchState().draft?.referencesMarkdown).toContain('Web B');

		// 본문에서 [1] 삭제 → E2 제외 및 저장 프론트매터 web_sources: 0 반영
		ctrl.updateDraft({ bodyMarkdown: 'Vault [[Note A]] only.' });
		expect(getResearchState().draft?.usedEvidenceIds).toEqual(['E1']);
		expect(getResearchState().draft?.unusedEvidenceIds).toEqual(['E2']);
		expect(getResearchState().draft?.referencesMarkdown).toContain('[[Note A]]');
		expect(getResearchState().draft?.referencesMarkdown).not.toContain('Web B');

		await ctrl.saveReport();
		const savedContent = (plugin.app.vault.create as ReturnType<typeof vi.fn>).mock.calls[0]?.[1] as string;
		expect(savedContent).toContain('sources_count: 1');
		expect(savedContent).toContain('vault_sources: 1');
		expect(savedContent).toContain('web_sources: 0');
		expect(savedContent).not.toContain('Web B');
		ctrl.destroy();
	});

	it('vaultFilter/vaultFolderPath·최초 createdAt 영속화, 탭 닫힘 체크포인트 저장 및 클라우드/로컬 mapConcurrency 분기를 처리한다', async () => {
		vi.spyOn(entitlementStore, 'canUseProFeature').mockReturnValue(true);
		const { plugin, sessionsMap } = createMockPlugin({ withWeb: true, withLlm: true });
		vi.spyOn(llmProviders, 'createProvider').mockReturnValue(createMockProvider());
		const ctrl = new ResearchController(plugin);
		const execSpy = vi.spyOn(ResearchStateMachine.prototype, 'execute').mockResolvedValueOnce({
			evidence: SAMPLE_EVIDENCE,
			draft: {
				title: 'Cloud Report',
				bodyMarkdown: 'Body [[Note A]].',
				fullMarkdown: '# Cloud Report',
				usedEvidenceIds: ['E1'],
				unusedEvidenceIds: ['E2'],
				strippedHallucinatedIds: [],
				conflicts: [],
				knowledgeGaps: [],
				hasTimelineSection: false,
				createdAt: Date.now(),
			},
		});

		patchResearchState({
			topic: 'Filter Persist',
			scope: 'vault-web',
			depth: 'standard',
			templateId: 'briefing',
			vaultFilter: 'folder',
			vaultFolderPath: 'Projects/AI',
			phase: 'plan-review',
			sessionCreatedAt: 123456,
			plan: {
				topic: 'Filter Persist',
				rationale: '',
				subQuestions: [{ id: 'q1', question: 'Q1', vaultQuery: 'v1', webQuery: 'w1', enabled: true }],
				estimatedLlmCalls: 3,
				estimatedWebCalls: 2,
				totalPreflightVaultHits: 2,
			},
		});

		await ctrl.startExecution();
		// 클라우드 프로바이더 → mapConcurrency: 3
		expect(execSpy.mock.calls[0][0].mapConcurrency).toBe(3);

		const savedSessionId = getResearchState().sessionId;
		const persisted = JSON.parse(Array.from(sessionsMap.values())[0]) as {
			sessions: ResearchPersistedSession[];
		};
		expect(persisted.sessions[0].vaultFilter).toBe('folder');
		expect(persisted.sessions[0].vaultFolderPath).toBe('Projects/AI');
		expect(persisted.sessions[0].createdAt).toBe(123456);

		// 복원 시 필터·폴더·최초 createdAt 복원
		ctrl.resetSession();
		await ctrl.loadPersistedSession(savedSessionId);
		expect(getResearchState().vaultFilter).toBe('folder');
		expect(getResearchState().vaultFolderPath).toBe('Projects/AI');
		expect(getResearchState().sessionCreatedAt).toBe(123456);

		// 로컬 프로바이더 → resynthesizeSelected mapConcurrency: 1
		const resynthSpy = vi
			.spyOn(ResearchStateMachine.prototype, 'resynthesize')
			.mockResolvedValueOnce(getResearchState().draft!);
		plugin.settings.connections.providers = [
			{
				id: 'prov-local',
				type: 'ollama',
				credential: '',
				baseUrl: 'http://localhost:11434',
				availableModels: ['llama3'],
				isVerified: true,
			},
		];
		await ctrl.resynthesizeSelected();
		expect(resynthSpy.mock.calls[0][0].mapConcurrency).toBe(1);

		// 탭 닫힘({ persistCheckpoint: true }) 시 수집 근거 체크포인트 영속화
		const writeSpy = plugin.app.vault.adapter.write as ReturnType<typeof vi.fn>;
		writeSpy.mockClear();
		patchResearchState({ phase: 'collecting', evidence: SAMPLE_EVIDENCE });
		ctrl.cancelActiveRun({ persistCheckpoint: true });
		await vi.waitFor(() => {
			expect(writeSpy).toHaveBeenCalledTimes(1);
		});
		ctrl.destroy();
	});
});
