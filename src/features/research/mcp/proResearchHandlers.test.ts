import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { TFile } from 'obsidian';
import {
	ALL_PRO_FEATURES,
	resetEntitlementState,
	setEntitlementState,
} from '../../../core/store/entitlementStore';
import { initProjectStore } from '../../../core/store/projectStore';
import {
	getResearchState,
	patchResearchState,
	resetResearchStore,
} from '../../../core/store/researchStore';
import { PathGuard } from '../../../core/mcp/server/pathGuard';
import type { ToolHandlerContext } from '../../../core/mcp/server/toolTypes';
import { DEFAULT_PROJECT_ID } from '../../../shared/types/project.types';
import type { ResearchPersistedSession } from '../../../shared/types/research.types';
import {
	saveMcpResearchSession,
	saveResearchSession,
} from '../researchSessionPersistence';

const mockCreateProvider = vi.fn();
const mockSaveResearchNote = vi.fn();
const mockActivateMainView = vi.fn();
const mockMachinePlan = vi.fn();
const mockMachineCollect = vi.fn();
const mockMachineExecute = vi.fn();
const mockMachineCancelAll = vi.fn();
const mockMachineRequestStop = vi.fn();

vi.mock('../../../core/llm-providers', async (importOriginal) => {
	const actual = await importOriginal<typeof import('../../../core/llm-providers')>();
	return {
		...actual,
		createProvider: (...args: unknown[]) => mockCreateProvider(...args),
	};
});

vi.mock('../../../core/views/viewHelper', () => ({
	activateMainView: (...args: unknown[]) => mockActivateMainView(...args),
}));

vi.mock('../writer/researchNoteWriter', async (importOriginal) => {
	const actual = await importOriginal<typeof import('../writer/researchNoteWriter')>();
	return {
		...actual,
		saveResearchNote: (...args: unknown[]) => mockSaveResearchNote(...args),
	};
});

vi.mock('../engine/researchStateMachine', () => ({
	ResearchStateMachine: class MockResearchStateMachine {
		public plan = (...args: unknown[]) => mockMachinePlan(...args);
		public collect = (...args: unknown[]) => mockMachineCollect(...args);
		public execute = (...args: unknown[]) => mockMachineExecute(...args);
		public cancelAll = () => mockMachineCancelAll();
		public requestStopAndSynthesize = () => mockMachineRequestStop();
	},
}));

import {
	collectEvidenceHandler,
	finalizeReportHandler,
	getResearchSessionHandler,
	listResearchSessionsHandler,
	planDeepResearchHandler,
	runDeepResearchHandler,
} from './proResearchHandlers';
import { resetMcpResearchRunSlotForTests } from './researchMcpShared';

function parseJson(res: { content: Array<{ type: string; text?: string }> }): Record<string, unknown> {
	const first = res.content[0];
	const text = first && 'text' in first && typeof first.text === 'string' ? first.text : '{}';
	return JSON.parse(text) as Record<string, unknown>;
}

describe('proResearchHandlers', () => {
	let adapterStore: Map<string, string>;
	let ctx: ToolHandlerContext;
	let pathGuard: PathGuard;

	const PLUGIN_DIR = '.obsidian/plugins/obsidian-lumina';
	const UI_FILE = `${PLUGIN_DIR}/research-sessions.json`;
	const MCP_FILE = `${PLUGIN_DIR}/research-mcp-sessions.json`;

	beforeEach(() => {
		vi.clearAllMocks();
		resetEntitlementState();
		resetResearchStore();
		resetMcpResearchRunSlotForTests();
		adapterStore = new Map<string, string>();
		pathGuard = new PathGuard();

		initProjectStore(
			[
				{
					id: DEFAULT_PROJECT_ID,
					name: 'Default',
					ragIncludedPaths: [],
					ragExcludedPaths: ['Private/**'],
					historySubfolder: '',
					defaultProviderId: '',
					defaultModelId: '',
					systemPromptId: '',
					createdAt: 0,
				},
			],
			DEFAULT_PROJECT_ID,
		);

		mockCreateProvider.mockReturnValue({
			providerId: 'mock',
			listModels: vi.fn().mockResolvedValue(['gpt-test']),
			chat: vi.fn().mockResolvedValue({ content: '{}' }),
			stream: vi.fn(),
			embed: vi.fn().mockResolvedValue([]),
		});

		mockSaveResearchNote.mockResolvedValue({
			filePath: 'Research/Saved Report.md',
			basename: 'Saved Report',
			savedAt: 1000,
		});

		mockActivateMainView.mockResolvedValue(undefined);
		mockMachineRequestStop.mockReturnValue(true);

		const publicFile = new TFile();
		publicFile.path = 'Notes/Public.md';
		publicFile.name = 'Public.md';
		publicFile.extension = 'md';

		const privateFile = new TFile();
		privateFile.path = 'Private/Secret.md';
		privateFile.name = 'Secret.md';
		privateFile.extension = 'md';

		const tplFile = new TFile();
		tplFile.path = 'Templates/Research.md';
		tplFile.name = 'Research.md';
		tplFile.extension = 'md';

		const filesByPath = new Map<string, TFile>([
			[publicFile.path, publicFile],
			[privateFile.path, privateFile],
			[tplFile.path, tplFile],
		]);

		ctx = {
			plugin: {
				manifest: { dir: PLUGIN_DIR },
				app: {
					workspace: { getLeavesOfType: () => [] },
					vault: {
						configDir: '.obsidian',
						getFiles: () => Array.from(filesByPath.values()),
						getAbstractFileByPath: (p: string) => filesByPath.get(p) ?? null,
						read: vi.fn(async (f: TFile) => (f.path === tplFile.path ? '## Custom Section' : '')),
						adapter: {
							exists: vi.fn(async (p: string) => adapterStore.has(p)),
							read: vi.fn(async (p: string) => adapterStore.get(p) ?? ''),
							write: vi.fn(async (p: string, data: string) => {
								adapterStore.set(p, data);
							}),
						},
					},
				},
				indexer: {
					indexedParentChunks: [
						{ id: 'c1', path: 'Notes/Public.md', text: 'public text' },
						{ id: 'c2', path: 'Private/Secret.md', text: 'secret text' },
					],
				},
				settings: {
					connections: {
						providers: [
							{
								id: 'prov-1',
								type: 'openai',
								name: 'OpenAI',
								isVerified: true,
								availableModels: ['gpt-test'],
								apiKey: 'k',
								baseUrl: '',
							},
						],
						taskProviderId: 'prov-1',
						taskModelId: 'gpt-test',
					},
					rag: { minSimilarity: 0.1, hybridAlpha: 0.5 },
					chat: { responseLanguage: 'en', historyPath: 'Lumina/History' },
					mcp: { agentRespectRagExclusions: true },
					webSearch: { enabled: false, activeProviderId: '', providers: [] },
					deepResearch: { defaultFolder: 'Research', defaultScope: 'vault' },
				},
			} as unknown as ToolHandlerContext['plugin'],
			limitRead: 2000,
			limitAppend: 1000,
			snippetLen: 300,
			maxResults: 10,
			origin: 'local',
		};
	});

	afterEach(() => {
		resetMcpResearchRunSlotForTests();
		vi.useRealTimers();
	});

	function enableDeepResearchPro(): void {
		setEntitlementState({
			tier: 'pro',
			status: 'active',
			enabledFeatures: new Set(['deep-research']),
		});
	}

	it('blocks all 6 handlers when Free, expired, or only another Pro feature is active', async () => {
		const handlers = [
			() => collectEvidenceHandler({ topic: 'T' }, ctx, pathGuard),
			() => finalizeReportHandler({ sessionId: 's1', draftMarkdown: 'x' }, ctx, pathGuard),
			() => runDeepResearchHandler({ topic: 'T' }, ctx, pathGuard),
			() => listResearchSessionsHandler({}, ctx, pathGuard),
			() => getResearchSessionHandler({ sessionId: 's1' }, ctx, pathGuard),
			() => planDeepResearchHandler({ topic: 'T' }, ctx, pathGuard),
		];

		// Free
		for (const call of handlers) {
			expect((await call()).isError).toBe(true);
		}

		// Expired Pro
		setEntitlementState({ tier: 'pro', status: 'expired', enabledFeatures: new Set(ALL_PRO_FEATURES) });
		for (const call of handlers) {
			expect((await call()).isError).toBe(true);
		}

		// Partial Pro without deep-research
		setEntitlementState({ tier: 'pro', status: 'active', enabledFeatures: new Set(['source-capture']) });
		for (const call of handlers) {
			expect((await call()).isError).toBe(true);
		}
	});

	it('collect_research_evidence skips planner LLM on manual subQuestions, filters private paths, tags web untrusted, and isolates MCP sessions', async () => {
		enableDeepResearchPro();
		mockMachineCollect.mockResolvedValue({
			evidence: [
				{
					id: 'E1',
					sourceType: 'vault',
					title: 'Public',
					path: 'Notes/Public.md',
					content: 'A'.repeat(1500),
					snippet: 'public snippet',
					extractStatus: 'full',
					subQuestionIds: ['q1'],
					selected: true,
				},
				{
					id: 'E2',
					sourceType: 'vault',
					title: 'Secret',
					path: 'Private/Secret.md',
					content: 'TOP SECRET',
					snippet: 'secret snippet',
					extractStatus: 'full',
					subQuestionIds: ['q1'],
					selected: true,
				},
				{
					id: 'E3',
					sourceType: 'web',
					title: 'Web Doc',
					url: 'https://example.com/doc',
					domain: 'example.com',
					content: 'B'.repeat(1500),
					snippet: 'web snippet',
					extractStatus: 'full',
					subQuestionIds: ['q1'],
					selected: true,
				},
			],
			knowledgeGaps: [],
			roundsCompleted: 1,
			stoppedEarly: false,
		});

		const res = await collectEvidenceHandler(
			{
				topic: 'Test Topic',
				subQuestions: ['Q1?', 'Q2?'],
				rounds: 1,
				gapAnalysis: false,
				includeContent: 'full',
				maxChars: 1000,
			},
			ctx,
			pathGuard,
		);

		expect(res.isError).toBeUndefined();
		const data = parseJson(res);
		expect(mockMachinePlan).not.toHaveBeenCalled();
		expect(mockCreateProvider).not.toHaveBeenCalled();
		expect(data.usedPlannerLlm).toBe(false);
		expect(data.filteredOutVaultCount).toBe(1);
		expect(data.evidenceCount).toBe(2);

		const evidence = data.evidence as Array<Record<string, unknown>>;
		expect(evidence.some((e) => e.path === 'Private/Secret.md')).toBe(false);
		const webItem = evidence.find((e) => e.id === 'E3');
		expect(webItem?.untrusted).toBe(true);
		expect(webItem?.truncated).toBe(true);
		expect((webItem?.content as string).length).toBeLessThanOrEqual(501);

		// MCP 전용 파일에만 저장되고 UI 파일은 생성·수정되지 않음
		expect(adapterStore.has(MCP_FILE)).toBe(true);
		expect(adapterStore.has(UI_FILE)).toBe(false);

		// allowedPaths 사전 필터링 확인
		const collectCall = mockMachineCollect.mock.calls[0][0] as { allowedPaths: string[] | null };
		expect(collectCall.allowedPaths).toEqual(['Notes/Public.md']);

		// allowedPaths에 차단 경로가 직접 전달되면 거부
		const blockedPathRes = await collectEvidenceHandler(
			{ topic: 'Blocked', allowedPaths: ['Private/Secret.md'], subQuestions: ['Q1?'] },
			ctx,
			pathGuard,
		);
		expect(blockedPathRes.isError).toBe(true);
	});

	it('finalize_research_report strips hallucinated citations, filters private evidence, supports dryRun and openAfterSave=false', async () => {
		enableDeepResearchPro();
		const session: ResearchPersistedSession = {
			id: 'rs_mcp_1',
			origin: 'mcp',
			topic: 'AI Agents',
			scope: 'vault-web',
			depth: 'standard',
			templateId: 'briefing',
			plan: null,
			evidence: [
				{
					id: 'E1',
					sourceType: 'vault',
					title: 'Public',
					path: 'Notes/Public.md',
					content: 'Vault fact',
					snippet: 'Vault fact',
					extractStatus: 'full',
					subQuestionIds: ['q1'],
					selected: true,
				},
				{
					id: 'E2',
					sourceType: 'vault',
					title: 'Secret',
					path: 'Private/Secret.md',
					content: 'Secret fact',
					snippet: 'Secret fact',
					extractStatus: 'full',
					subQuestionIds: ['q1'],
					selected: true,
				},
				{
					id: 'E3',
					sourceType: 'web',
					title: 'WebRef',
					url: 'https://example.com',
					content: 'Web fact',
					snippet: 'Web fact',
					extractStatus: 'full',
					subQuestionIds: ['q1'],
					selected: true,
				},
			],
			draft: null,
			savedRecord: null,
			createdAt: 100,
			updatedAt: 100,
		};
		await saveMcpResearchSession(ctx.plugin.app, session, PLUGIN_DIR);

		const dryRes = await finalizeReportHandler(
			{
				sessionId: 'rs_mcp_1',
				draftMarkdown: '# Custom Title\n\nFact [E1], secret [E2], web [E3], fake [E99].',
				dryRun: true,
			},
			ctx,
			pathGuard,
		);
		expect(dryRes.isError).toBeUndefined();
		const dryData = parseJson(dryRes);
		expect(dryData.dryRun).toBe(true);
		expect(dryData.usedEvidenceIds).toEqual(['E1', 'E3']);
		expect(dryData.strippedHallucinatedIds).toEqual(['E2', 'E99']);
		expect(dryData.fullMarkdown).toContain('[[Public]]');
		expect(dryData.fullMarkdown).toContain('[1]');
		expect(mockSaveResearchNote).not.toHaveBeenCalled();

		// 보호된 경로 저장 차단
		const protectedRes = await finalizeReportHandler(
			{
				sessionId: 'rs_mcp_1',
				draftMarkdown: 'Fact [E1].',
				targetFolder: '.obsidian',
			},
			ctx,
			pathGuard,
		);
		expect(protectedRes.isError).toBe(true);

		// 실제 저장 시 openAfterSave: false
		const saveRes = await finalizeReportHandler(
			{
				sessionId: 'rs_mcp_1',
				draftMarkdown: 'Fact [E1] and [E3].',
				dryRun: false,
			},
			ctx,
			pathGuard,
		);
		expect(saveRes.isError).toBeUndefined();
		expect(mockSaveResearchNote).toHaveBeenCalledWith(
			ctx.plugin.app,
			expect.objectContaining({ openAfterSave: false, targetFolder: 'Research' }),
		);
		expect(adapterStore.has(UI_FILE)).toBe(false);
	});

	it('run_deep_research switches defaults by origin, supports maxDurationMs partial synthesis, abort, and concurrency lock', async () => {
		enableDeepResearchPro();
		mockMachinePlan.mockResolvedValue({
			topic: 'Topic',
			rationale: 'r',
			subQuestions: [{ id: 'q1', question: 'Q', vaultQuery: 'Q', webQuery: 'Q', enabled: true }],
			estimatedLlmCalls: 2,
			estimatedWebCalls: 0,
			totalPreflightVaultHits: 1,
		});
		mockMachineExecute.mockResolvedValue({
			evidence: [
				{
					id: 'E1',
					sourceType: 'vault',
					title: 'Public',
					path: 'Notes/Public.md',
					content: 'c',
					snippet: 's',
					extractStatus: 'full',
					subQuestionIds: ['q1'],
					selected: true,
				},
			],
			draft: {
				title: 'Report',
				bodyMarkdown: 'Body [[Public]].',
				fullMarkdown: '---\n---\n\n# Report\n\nBody [[Public]].',
				usedEvidenceIds: ['E1'],
				unusedEvidenceIds: [],
				strippedHallucinatedIds: [],
				conflicts: [],
				knowledgeGaps: [],
				hasTimelineSection: false,
				createdAt: 1000,
			},
		});

		const beforeStore = getResearchState();

		// local 기본 깊이: standard
		const localRes = await runDeepResearchHandler({ topic: 'Local Run', dryRun: true }, ctx, pathGuard);
		expect(localRes.isError).toBeUndefined();
		expect(parseJson(localRes).depth).toBe('standard');
		expect(getResearchState()).toEqual(beforeStore);

		// remote 기본 깊이: quick + maxDurationMs 만료 시 부분 합성
		vi.useFakeTimers();
		mockMachineExecute.mockImplementationOnce(async () => {
			await new Promise((resolve) => setTimeout(resolve, 35_000));
			return {
				evidence: [],
				draft: {
					title: 'Partial',
					bodyMarkdown: 'Partial body.',
					fullMarkdown: '# Partial\n\nPartial body.',
					usedEvidenceIds: [],
					unusedEvidenceIds: [],
					strippedHallucinatedIds: [],
					conflicts: [],
					knowledgeGaps: [],
					hasTimelineSection: false,
					createdAt: 1000,
				},
			};
		});

		const remoteCtx: ToolHandlerContext = { ...ctx, origin: 'remote' };
		const remotePromise = runDeepResearchHandler({ topic: 'Remote Run', dryRun: true }, remoteCtx, pathGuard);
		// 동시 실행 2번째 요청 차단 확인
		const concurrentRes = await runDeepResearchHandler({ topic: 'Second', dryRun: true }, ctx, pathGuard);
		expect(concurrentRes.isError).toBe(true);

		await vi.advanceTimersByTimeAsync(36_000);
		const remoteRes = await remotePromise;
		expect(remoteRes.isError).toBeUndefined();
		const remoteData = parseJson(remoteRes);
		expect(remoteData.depth).toBe('quick');
		expect(remoteData.partial).toBe(true);
		expect(mockMachineRequestStop).toHaveBeenCalledTimes(1);
		vi.useRealTimers();

		// 외부 signal 취소 확인
		const ac = new AbortController();
		mockMachinePlan.mockImplementationOnce(async () => {
			ac.abort();
			throw new Error('Research cancelled');
		});
		const abortedRes = await runDeepResearchHandler(
			{ topic: 'Cancelled' },
			{ ...ctx, signal: ac.signal },
			pathGuard,
		);
		expect(abortedRes.isError).toBe(true);

		// 종료 후 슬롯 해제 확인
		const afterRes = await runDeepResearchHandler({ topic: 'After Release', dryRun: true }, ctx, pathGuard);
		expect(afterRes.isError).toBeUndefined();
	});

	it('list_research_sessions and get_research_session merge UI/MCP sessions and mask disallowed paths', async () => {
		enableDeepResearchPro();
		await saveResearchSession(
			ctx.plugin.app,
			{
				id: 'rs_ui_1',
				topic: 'UI Topic',
				scope: 'vault',
				depth: 'quick',
				templateId: 'briefing',
				plan: {
					topic: 'UI Topic',
					rationale: 'r',
					subQuestions: [
						{
							id: 'q1',
							question: 'Q',
							vaultQuery: 'Q',
							webQuery: '',
							enabled: true,
							preflightVaultHits: 2,
							preflightVaultPaths: ['Notes/Public.md', 'Private/Secret.md'],
						},
					],
					estimatedLlmCalls: 1,
					estimatedWebCalls: 0,
					totalPreflightVaultHits: 2,
				},
				evidence: [
					{
						id: 'E1',
						sourceType: 'vault',
						title: 'Secret',
						path: 'Private/Secret.md',
						content: 'hidden',
						snippet: 'hidden',
						extractStatus: 'full',
						subQuestionIds: ['q1'],
						selected: true,
					},
				],
				draft: null,
				savedRecord: { filePath: 'Private/Report.md', basename: 'Report', savedAt: 10 },
				createdAt: 10,
				updatedAt: 10,
			},
			PLUGIN_DIR,
		);
		await saveMcpResearchSession(
			ctx.plugin.app,
			{
				id: 'rs_mcp_2',
				origin: 'mcp',
				topic: 'MCP Topic',
				scope: 'vault',
				depth: 'standard',
				templateId: 'briefing',
				plan: null,
				evidence: [],
				draft: null,
				savedRecord: { filePath: 'Notes/Public.md', basename: 'Public', savedAt: 20 },
				createdAt: 20,
				updatedAt: 20,
			},
			PLUGIN_DIR,
		);

		const listRes = await listResearchSessionsHandler({ origin: 'all' }, ctx, pathGuard);
		const listData = parseJson(listRes);
		expect(listData.total).toBe(2);
		const list = listData.sessions as Array<Record<string, unknown>>;
		const uiItem = list.find((s) => s.id === 'rs_ui_1');
		const mcpItem = list.find((s) => s.id === 'rs_mcp_2');
		expect(uiItem?.origin).toBe('ui');
		expect(uiItem?.savedPath).toBeUndefined();
		expect(mcpItem?.origin).toBe('mcp');
		expect(mcpItem?.savedPath).toBe('Notes/Public.md');

		const getRes = await getResearchSessionHandler({ sessionId: 'rs_ui_1' }, ctx, pathGuard);
		const getData = parseJson(getRes);
		expect(getData.filteredOutVaultCount).toBe(1);
		expect(getData.evidence).toEqual([]);
		expect(getData.savedPath).toBeUndefined();
		const plan = getData.plan as { totalPreflightVaultHits: number; subQuestions: Array<{ preflightVaultPaths: string[] }> };
		expect(plan.totalPreflightVaultHits).toBe(1);
		expect(plan.subQuestions[0].preflightVaultPaths).toEqual(['Notes/Public.md']);
	});

	it('plan_deep_research isolates store when openView=false, injects when idle, and blocks when Studio is busy', async () => {
		enableDeepResearchPro();
		mockMachinePlan.mockResolvedValue({
			topic: 'Plan Topic',
			rationale: 'r',
			subQuestions: [
				{
					id: 'q1',
					question: 'Q1',
					vaultQuery: 'Q1',
					webQuery: '',
					enabled: true,
					preflightVaultHits: 2,
					preflightVaultPaths: ['Notes/Public.md', 'Private/Secret.md'],
				},
			],
			estimatedLlmCalls: 2,
			estimatedWebCalls: 0,
			totalPreflightVaultHits: 2,
		});

		// openView=false: store 변경 없음
		const headlessRes = await planDeepResearchHandler({ topic: 'Plan Topic', openView: false }, ctx, pathGuard);
		expect(headlessRes.isError).toBeUndefined();
		expect(getResearchState().plan).toBeNull();
		expect(mockActivateMainView).not.toHaveBeenCalled();
		const headlessPlan = (parseJson(headlessRes).plan as { totalPreflightVaultHits: number });
		expect(headlessPlan.totalPreflightVaultHits).toBe(1);

		// Studio 실행 중일 때 openView=true 거부
		patchResearchState({ phase: 'collecting' });
		const busyRes = await planDeepResearchHandler({ topic: 'Plan Topic', openView: true }, ctx, pathGuard);
		expect(busyRes.isError).toBe(true);
		expect(getResearchState().phase).toBe('collecting');

		// 유휴 상태일 때 openView=true 주입 + 탭 열기
		patchResearchState({ phase: 'idle' });
		const openRes = await planDeepResearchHandler({ topic: 'Plan Topic', openView: true }, ctx, pathGuard);
		expect(openRes.isError).toBeUndefined();
		expect(parseJson(openRes).openedView).toBe(true);
		expect(getResearchState().phase).toBe('plan-review');
		expect(getResearchState().plan?.totalPreflightVaultHits).toBe(1);
		expect(mockActivateMainView).toHaveBeenCalledTimes(1);
	});

	it('sessionHandlers: 잘못된 origin/limit/sessionId/includeContent 및 미존재 세션 오류를 처리한다', async () => {
		enableDeepResearchPro();
		await saveMcpResearchSession(
			ctx.plugin.app,
			{
				id: 'rs_with_draft',
				origin: 'mcp',
				topic: 'Draft Session',
				scope: 'web',
				depth: 'quick',
				templateId: 'briefing',
				customInstructions: 'Focus on facts',
				plan: null,
				evidence: [
					{
						id: 'E1',
						sourceType: 'web',
						title: 'Web Source',
						url: 'https://example.com',
						snippet: 'snip',
						content: 'full web body content',
						extractStatus: 'full',
						subQuestionIds: ['q1'],
						selected: true,
					},
				],
				draft: {
					title: 'Saved Draft',
					bodyMarkdown: 'body',
					fullMarkdown: '# Saved Draft\n\nbody',
					usedEvidenceIds: ['E1'],
					unusedEvidenceIds: [],
					strippedHallucinatedIds: [],
					conflicts: [],
					knowledgeGaps: [],
					hasTimelineSection: false,
					createdAt: 1,
				},
				savedRecord: null,
				createdAt: 1,
				updatedAt: 1,
			},
			PLUGIN_DIR,
		);

		expect((await listResearchSessionsHandler({ origin: 'invalid' }, ctx, pathGuard)).isError).toBe(true);
		const mcpOnlyRes = parseJson(
			await listResearchSessionsHandler({ origin: 'mcp', limit: 1 }, ctx, pathGuard),
		);
		expect(mcpOnlyRes.total).toBe(1);

		expect((await getResearchSessionHandler({ sessionId: '  ' }, ctx, pathGuard)).isError).toBe(true);
		expect(
			(await getResearchSessionHandler({ sessionId: 'rs_with_draft', includeContent: 'bad' }, ctx, pathGuard)).isError,
		).toBe(true);
		expect((await getResearchSessionHandler({ sessionId: 'missing' }, ctx, pathGuard)).isError).toBe(true);

		const fullGet = parseJson(
			await getResearchSessionHandler(
				{ sessionId: 'rs_with_draft', includeContent: 'full', includeDraftMarkdown: true },
				ctx,
				pathGuard,
			),
		);
		expect(fullGet.customInstructions).toBe('Focus on facts');
		expect((fullGet.draft as { fullMarkdown?: string }).fullMarkdown).toContain('# Saved Draft');
		expect(((fullGet.evidence as Array<{ content?: string }>)[0]).content).toBe('full web body content');
	});

	it('finalizeReportHandler: 입력 검증·초과 길이·미존재 세션·경로 차단·conflicts/selectedEvidenceIds/예외를 검증한다', async () => {
		enableDeepResearchPro();

		expect((await finalizeReportHandler({ sessionId: '', draftMarkdown: 'x' }, ctx, pathGuard)).isError).toBe(true);
		expect((await finalizeReportHandler({ sessionId: 's', draftMarkdown: '  ' }, ctx, pathGuard)).isError).toBe(true);
		expect(
			(await finalizeReportHandler({ sessionId: 's', draftMarkdown: 'a'.repeat(200_001) }, ctx, pathGuard)).isError,
		).toBe(true);
		expect((await finalizeReportHandler({ sessionId: 'missing', draftMarkdown: '# T' }, ctx, pathGuard)).isError).toBe(
			true,
		);

		await saveMcpResearchSession(
			ctx.plugin.app,
			{
				id: 'rs_fin_edge',
				origin: 'mcp',
				topic: 'Finalize Edge',
				scope: 'vault-web',
				depth: 'quick',
				templateId: 'briefing',
				plan: null,
				evidence: [
					{
						id: 'E1',
						sourceType: 'vault',
						title: 'Secret',
						path: 'Private/Secret.md',
						snippet: 's',
						content: 'secret',
						extractStatus: 'full',
						subQuestionIds: ['q1'],
						selected: true,
					},
					{
						id: 'E2',
						sourceType: 'web',
						title: 'Allowed Web',
						url: 'https://example.com',
						snippet: 's2',
						content: 'web',
						extractStatus: 'full',
						subQuestionIds: ['q1'],
						selected: true,
					},
				],
				draft: null,
				savedRecord: null,
				createdAt: 1,
				updatedAt: 1,
			},
			PLUGIN_DIR,
		);

		// 잘못된 templateId
		expect(
			(await finalizeReportHandler({ sessionId: 'rs_fin_edge', draftMarkdown: '# T', templateId: 'nope' }, ctx, pathGuard))
				.isError,
		).toBe(true);
		// 비허용 볼트 근거만 지정 시 허용 근거 0건 오류
		expect(
			(
				await finalizeReportHandler(
					{ sessionId: 'rs_fin_edge', draftMarkdown: '# T [E1]', selectedEvidenceIds: ['E1'] },
					ctx,
					pathGuard,
				)
			).isError,
		).toBe(true);
		// targetFolder pathGuard 차단
		expect(
			(
				await finalizeReportHandler(
					{ sessionId: 'rs_fin_edge', draftMarkdown: '# T [E2]', targetFolder: 'Private/Out' },
					ctx,
					pathGuard,
				)
			).isError,
		).toBe(true);

		// dryRun + conflicts/knowledgeGaps 파싱 + selectedEvidenceIds 필터링
		const dryRes = await finalizeReportHandler(
			{
				sessionId: 'rs_fin_edge',
				draftMarkdown: '# Custom Title\n\nBody [E2]',
				selectedEvidenceIds: ['E2'],
				conflicts: [
					{ claimA: 'A', sourceA: 'S1', claimB: 'B', sourceB: 'S2', summary: 'diff' },
					{ bad: true },
				],
				knowledgeGaps: ['gap1', '  ', 123],
				dryRun: true,
			},
			ctx,
			pathGuard,
		);
		expect(dryRes.isError).toBeUndefined();
		const dryJson = parseJson(dryRes);
		expect(dryJson.dryRun).toBe(true);
		expect(dryJson.usedEvidenceIds).toEqual(['E2']);
		expect(mockSaveResearchNote).not.toHaveBeenCalled();

		// saveResearchNote 예외 처리
		mockSaveResearchNote.mockRejectedValueOnce(new Error('write boom'));
		const failSave = await finalizeReportHandler(
			{ sessionId: 'rs_fin_edge', draftMarkdown: '# Title\n\nBody [E2]', dryRun: false },
			ctx,
			pathGuard,
		);
		expect(failSave.isError).toBe(true);
	});

	it('collectEvidenceHandler / planResearchHandler / runResearchHandler: 파라미터 오류·웹 미설정·동시성 슬롯을 처리한다', async () => {
		enableDeepResearchPro();

		// collect_research_evidence 오류 분기
		expect((await collectEvidenceHandler({ topic: '' }, ctx, pathGuard)).isError).toBe(true);
		expect((await collectEvidenceHandler({ topic: 'T', scope: 'bad' }, ctx, pathGuard)).isError).toBe(true);
		expect((await collectEvidenceHandler({ topic: 'T', depth: 'bad' }, ctx, pathGuard)).isError).toBe(true);
		expect((await collectEvidenceHandler({ topic: 'T', templateId: 'bad' }, ctx, pathGuard)).isError).toBe(true);
		expect(
			(await collectEvidenceHandler({ topic: 'T', customInstructions: 'a'.repeat(2001) }, ctx, pathGuard)).isError,
		).toBe(true);
		expect((await collectEvidenceHandler({ topic: 'T', subQuestions: 'not-array' }, ctx, pathGuard)).isError).toBe(
			true,
		);
		expect((await collectEvidenceHandler({ topic: 'T', subQuestions: ['   '] }, ctx, pathGuard)).isError).toBe(true);

		// web 미설정 시 scope='web' 차단
		const origWeb = ctx.plugin.settings.webSearch;
		ctx.plugin.settings.webSearch = {
			enabled: false,
			activeProviderId: 'tavily',
			providers: [],
			maxResults: 5,
			maxContentLength: 2000,
		};
		expect((await collectEvidenceHandler({ topic: 'T', scope: 'web' }, ctx, pathGuard)).isError).toBe(true);
		expect((await planDeepResearchHandler({ topic: 'T', scope: 'web' }, ctx, pathGuard)).isError).toBe(true);
		expect((await runDeepResearchHandler({ topic: 'T', scope: 'web' }, ctx, pathGuard)).isError).toBe(true);
		ctx.plugin.settings.webSearch = origWeb;

		// run_deep_research 유효성 오류 및 targetFolder 차단
		expect((await runDeepResearchHandler({ topic: '' }, ctx, pathGuard)).isError).toBe(true);
		expect((await runDeepResearchHandler({ topic: 'T', depth: 'nope' }, ctx, pathGuard)).isError).toBe(true);
		expect(
			(await runDeepResearchHandler({ topic: 'T', targetFolder: 'Private/Denied' }, ctx, pathGuard)).isError,
		).toBe(true);

		// plan_deep_research 유효성 오류
		expect((await planDeepResearchHandler({ topic: '' }, ctx, pathGuard)).isError).toBe(true);
		expect((await planDeepResearchHandler({ topic: 'T', scope: 'nope' }, ctx, pathGuard)).isError).toBe(true);

		// LLM 미설정 오류
		const origProviders = ctx.plugin.settings.connections.providers;
		ctx.plugin.settings.connections.providers = [];
		expect((await planDeepResearchHandler({ topic: 'T' }, ctx, pathGuard)).isError).toBe(true);
		expect((await runDeepResearchHandler({ topic: 'T' }, ctx, pathGuard)).isError).toBe(true);
		ctx.plugin.settings.connections.providers = origProviders;
	});

	it('run_deep_research와 collect_research_evidence는 플래닝 타임아웃·합성 보호·하드 타임아웃을 정확히 처리한다', async () => {
		enableDeepResearchPro();
		vi.useFakeTimers();

		// 1. run_deep_research: 플래닝 단계가 collectBudgetMs를 초과하면 즉시 중단하고 execute를 호출하지 않음
		mockMachinePlan.mockImplementationOnce(
			(params: { signal?: AbortSignal }) =>
				new Promise((_resolve, reject) => {
					params.signal?.addEventListener('abort', () => reject(new Error('Research cancelled')), { once: true });
				}),
		);
		const planTimeoutPromise = runDeepResearchHandler(
			{ topic: 'Slow Plan', maxDurationMs: 20_000, dryRun: true },
			ctx,
			pathGuard,
		);
		await vi.advanceTimersByTimeAsync(5_500);
		const planTimeoutRes = await planTimeoutPromise;
		expect(planTimeoutRes.isError).toBe(true);
		expect(planTimeoutRes.content[0]).toMatchObject({
			text: expect.stringContaining('timed out after 20000ms'),
		});
		expect(mockMachineExecute).not.toHaveBeenCalled();

		// 2. run_deep_research: plan 완료 후 합성 중(requestStopAndSynthesize === false)에는 collectBudgetMs에서 중단하지 않음
		mockMachinePlan.mockResolvedValueOnce({
			topic: 'Fast Plan',
			rationale: 'r',
			subQuestions: [{ id: 'q1', question: 'Q', vaultQuery: 'Q', webQuery: '', enabled: true }],
			estimatedLlmCalls: 2,
			estimatedWebCalls: 0,
			totalPreflightVaultHits: 1,
		});
		mockMachineRequestStop.mockReturnValueOnce(false);
		mockMachineExecute.mockImplementationOnce(async () => {
			await new Promise((resolve) => setTimeout(resolve, 10_000));
			return {
				evidence: [],
				draft: {
					title: 'Finished Synth',
					bodyMarkdown: 'Body.',
					fullMarkdown: '# Finished Synth\n\nBody.',
					usedEvidenceIds: [],
					unusedEvidenceIds: [],
					strippedHallucinatedIds: [],
					conflicts: [],
					knowledgeGaps: [],
					hasTimelineSection: false,
					createdAt: 1000,
				},
			};
		});
		const synthOkPromise = runDeepResearchHandler(
			{ topic: 'Fast Plan', maxDurationMs: 20_000, dryRun: true },
			ctx,
			pathGuard,
		);
		await vi.advanceTimersByTimeAsync(11_000);
		const synthOkRes = await synthOkPromise;
		expect(synthOkRes.isError).toBeUndefined();
		expect(parseJson(synthOkRes).partial).toBe(false);

		// 3. run_deep_research: maxDurationMs 하드 타임아웃 초과 시 합성 중에도 중단
		mockMachinePlan.mockResolvedValueOnce({
			topic: 'Hard Timeout',
			rationale: 'r',
			subQuestions: [{ id: 'q1', question: 'Q', vaultQuery: 'Q', webQuery: '', enabled: true }],
			estimatedLlmCalls: 2,
			estimatedWebCalls: 0,
			totalPreflightVaultHits: 1,
		});
		mockMachineRequestStop.mockReturnValueOnce(false);
		mockMachineExecute.mockImplementationOnce(
			(params: { signal?: AbortSignal }) =>
				new Promise((_resolve, reject) => {
					params.signal?.addEventListener('abort', () => reject(new Error('Research cancelled')), { once: true });
				}),
		);
		const hardTimeoutPromise = runDeepResearchHandler(
			{ topic: 'Hard Timeout', maxDurationMs: 20_000, dryRun: true },
			ctx,
			pathGuard,
		);
		await vi.advanceTimersByTimeAsync(20_500);
		const hardTimeoutRes = await hardTimeoutPromise;
		expect(hardTimeoutRes.isError).toBe(true);
		expect(hardTimeoutRes.content[0]).toMatchObject({
			text: expect.stringContaining('timed out after 20000ms'),
		});

		// 4. collect_research_evidence: 플래닝 중 타임아웃 시 타임아웃 전용 오류 메시지 반환
		mockMachineRequestStop.mockReturnValueOnce(false);
		mockMachinePlan.mockImplementationOnce(
			(params: { signal?: AbortSignal }) =>
				new Promise((_resolve, reject) => {
					params.signal?.addEventListener('abort', () => reject(new Error('Research cancelled')), { once: true });
				}),
		);
		const collectTimeoutPromise = collectEvidenceHandler(
			{ topic: 'Slow Collect Plan', maxDurationMs: 10_000 },
			ctx,
			pathGuard,
		);
		await vi.advanceTimersByTimeAsync(10_500);
		const collectTimeoutRes = await collectTimeoutPromise;
		expect(collectTimeoutRes.isError).toBe(true);
		expect(collectTimeoutRes.content[0]).toMatchObject({
			text: expect.stringContaining('timed out after 10000ms'),
		});
	});

	it('경로 순회(..) 입력을 targetFolder·folderPath·allowedPaths·customTemplatePath에서 차단하고 명시적 루트는 허용한다', async () => {
		enableDeepResearchPro();
		mockMachinePlan.mockResolvedValue({
			topic: 'Root OK',
			rationale: 'r',
			subQuestions: [{ id: 'q1', question: 'Q', vaultQuery: 'Q', webQuery: '', enabled: true }],
			estimatedLlmCalls: 1,
			estimatedWebCalls: 0,
			totalPreflightVaultHits: 0,
		});
		mockMachineExecute.mockResolvedValue({
			evidence: [],
			draft: {
				title: 'Root Report',
				bodyMarkdown: 'Body.',
				fullMarkdown: '# Root Report\n\nBody.',
				usedEvidenceIds: [],
				unusedEvidenceIds: [],
				strippedHallucinatedIds: [],
				conflicts: [],
				knowledgeGaps: [],
				hasTimelineSection: false,
				createdAt: 1000,
			},
		});

		// targetFolder 경로 순회 차단
		for (const badFolder of ['../..', '../secret', 'Research/../../outside', '..\\secret']) {
			const res = await runDeepResearchHandler({ topic: 'T', targetFolder: badFolder, dryRun: true }, ctx, pathGuard);
			expect(res.isError).toBe(true);
		}

		// folderPath, allowedPaths, customTemplatePath 경로 순회 차단
		expect(
			(await collectEvidenceHandler({ topic: 'T', folderPath: '../Notes', subQuestions: ['Q?'] }, ctx, pathGuard))
				.isError,
		).toBe(true);
		expect(
			(
				await collectEvidenceHandler(
					{ topic: 'T', allowedPaths: ['../Notes/Public.md'], subQuestions: ['Q?'] },
					ctx,
					pathGuard,
				)
			).isError,
		).toBe(true);
		expect(
			(
				await runDeepResearchHandler(
					{ topic: 'T', templateId: 'custom', customTemplatePath: '../Templates/Research.md', dryRun: true },
					ctx,
					pathGuard,
				)
			).isError,
		).toBe(true);

		// 명시적 루트('', '/', '.')는 정상 허용
		for (const rootFolder of ['', '/', '.']) {
			const res = await runDeepResearchHandler(
				{ topic: 'Root OK', targetFolder: rootFolder, dryRun: true },
				ctx,
				pathGuard,
			);
			expect(res.isError).toBeUndefined();
		}
	});

	it('plan_deep_research(openView=true)는 새 sessionId를 발급하고 이전 잔여 상태를 초기화하며 선호/최근 세션은 유지한다', async () => {
		enableDeepResearchPro();
		mockMachinePlan.mockResolvedValue({
			topic: 'Fresh Plan',
			rationale: 'r',
			subQuestions: [{ id: 'q1', question: 'Q1', vaultQuery: 'Q1', webQuery: '', enabled: true }],
			estimatedLlmCalls: 1,
			estimatedWebCalls: 0,
			totalPreflightVaultHits: 0,
		});

		patchResearchState({
			sessionId: 'rs_old_session',
			phase: 'review',
			targetFolder: 'Research/Saved',
			recentSessions: [
				{
					id: 'rs_recent_1',
					topic: 'Recent',
					scope: 'vault',
					depth: 'quick',
					evidenceCount: 1,
					createdAt: 1,
					updatedAt: 1,
				},
			],
			mocTargets: [{ path: 'MOC.md', basename: 'MOC', sectionHeading: '' }],
			isApplyingMoc: true,
			mocApplyStatus: 'Applied: 1',
			progressLog: [{ id: 'l1', step: 'collecting', message: 'old', timestamp: 1 }],
			currentRound: 2,
			highlightedEvidenceId: 'E1',
			streamingMarkdown: 'old stream',
			stopAndSynthesizeRequested: true,
			evidenceSelectionDirty: true,
		});

		const res = await planDeepResearchHandler({ topic: 'Fresh Plan', openView: true }, ctx, pathGuard);
		expect(res.isError).toBeUndefined();

		const next = getResearchState();
		expect(next.sessionId).not.toBe('rs_old_session');
		expect(next.phase).toBe('plan-review');
		expect(next.mocTargets).toEqual([]);
		expect(next.isApplyingMoc).toBe(false);
		expect(next.mocApplyStatus).toBeNull();
		expect(next.progressLog).toEqual([]);
		expect(next.currentRound).toBe(0);
		expect(next.highlightedEvidenceId).toBeNull();
		expect(next.streamingMarkdown).toBe('');
		expect(next.stopAndSynthesizeRequested).toBe(false);
		expect(next.evidenceSelectionDirty).toBe(false);
		// 선호 설정 및 최근 세션 목록 유지 확인
		expect(next.targetFolder).toBe('Research/Saved');
		expect(next.recentSessions).toHaveLength(1);
	});

	it('plan_deep_research(openView=true)는 folderPath를 vaultFilter/vaultFolderPath에 주입하고 미지정 시 초기화한다', async () => {
		enableDeepResearchPro();
		mockMachinePlan.mockResolvedValue({
			topic: 'Folder Scoped Plan',
			rationale: 'r',
			subQuestions: [{ id: 'q1', question: 'Q1', vaultQuery: 'Q1', webQuery: '', enabled: true }],
			estimatedLlmCalls: 1,
			estimatedWebCalls: 0,
			totalPreflightVaultHits: 0,
		});

		const scopedRes = await planDeepResearchHandler(
			{ topic: 'Folder Scoped Plan', folderPath: 'Notes/Sub', openView: true },
			ctx,
			pathGuard,
		);
		expect(scopedRes.isError).toBeUndefined();
		expect(getResearchState().vaultFilter).toBe('folder');
		expect(getResearchState().vaultFolderPath).toBe('Notes/Sub');

		// 후속 호출에서 folderPath가 없으면 이전 UI 폴더 필터를 'all' / ''로 초기화
		const globalRes = await planDeepResearchHandler(
			{ topic: 'Global Plan', openView: true },
			ctx,
			pathGuard,
		);
		expect(globalRes.isError).toBeUndefined();
		expect(getResearchState().vaultFilter).toBe('all');
		expect(getResearchState().vaultFolderPath).toBe('');
	});
});
