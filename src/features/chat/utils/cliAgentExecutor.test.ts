import { describe, it, expect, vi, beforeEach } from 'vitest';
import { executeCliAgentCall } from './cliAgentExecutor';
import { CliAgentProvider } from '../../../core/llm-providers/cli/cli-agent.provider';
import {
	resetChat,
	addMessage,
	getMessages,
	activeCliExecution,
} from '../../../core/store/chatStore';
import { get } from 'svelte/store';
import type { ResolvedContext } from './contextBuilder';
import type { LLMProviderConfig } from '../../../shared/types/settings.types';
import type { CliEvent, CliExecution } from '../../../shared/types/cliAgent.types';
import type LuminaPlugin from '../../../main';
import { debugLogger } from '../../../shared/debugLogger';
import { estimateTokens } from '../../../shared/utils/tokenEstimator';
import {
	backfillCliFileEditContents,
	backupCliEditedFile,
	captureFileSnapshot,
	getFileContentSafely,
	getVaultBasePath,
	reconcileSnapshotBackups,
	toVaultRelativePath,
} from './cliFileBackupHelper';

vi.mock('./cliFileBackupHelper', () => ({
	getVaultBasePath: vi.fn(() => '/vault'),
	toVaultRelativePath: vi.fn((_plugin: unknown, p: string) => p.replace(/^\/vault\//, '')),
	getFileContentSafely: vi.fn(async () => 'after body'),
	captureFileSnapshot: vi.fn(async (_plugin: unknown, map: Map<string, string | null>, rawPath: string) => {
		if (!map.has(rawPath)) {
			map.set(rawPath, 'before body');
		}
	}),
	backupCliEditedFile: vi.fn(async () => undefined),
	reconcileSnapshotBackups: vi.fn(async () => undefined),
	backfillCliFileEditContents: vi.fn(async () => undefined),
}));

vi.mock('../../../core/store/projectStore', () => ({
	getActiveProject: vi.fn(() => ({
		id: 'default',
		name: 'Default',
		ragExcludedPaths: ['Private/'],
		ragIncludedPaths: ['Notes/'],
	})),
}));

/** 테스트용 CliExecution 스트림 생성 헬퍼 */
function createFakeExecution(
	events: CliEvent[],
	exitCode: number | null = 0,
): CliExecution {
	return {
		events: (async function* () {
			for (const ev of events) {
				yield ev;
			}
		})(),
		waitForExit: vi.fn().mockResolvedValue({ exitCode, signal: null }),
		writeStdin: vi.fn(),
		kill: vi.fn(),
	};
}

describe('cliAgentExecutor', () => {
	const cliConfig: LLMProviderConfig = {
		id: 'cli-claude',
		type: 'cli-claude-code',
		credential: '',
		isVerified: true,
		availableModels: ['sonnet'],
	};

	let mockPlugin: LuminaPlugin;

	beforeEach(() => {
		vi.restoreAllMocks();
		vi.clearAllMocks();
		resetChat();
		addMessage({
			id: 'ast-1',
			role: 'assistant',
			content: '',
			timestamp: 1,
			isStreaming: true,
		});
		mockPlugin = {
			app: {
				vault: { configDir: '.obsidian' },
			},
			settings: {
				mcp: { agentRespectRagExclusions: true },
				chat: { historyPath: 'chatHistory', agentExecutionMode: 'edit', temperature: 0.2, maxOutputTokens: 2048 },
			},
		} as unknown as LuminaPlugin;
	});

	it('프롬프트 조립, 이벤트 스트림(text/thinking/tool/file_edit/usage) 처리 및 스냅샷 백업을 수행한다', async () => {
		const exec = createFakeExecution([
			{ type: 'thinking', content: 'analyzing...' },
			{ type: 'raw_log', content: '{"type":"delta","text":"raw"}' },
			{ type: 'activity_status', content: 'Working...' },
			{ type: 'tool_call', toolCall: { name: 'write_file', arguments: { path: '/vault/Notes/a.md' } } },
			{ type: 'tool_result', toolResult: { name: 'write_file', output: 'ok' } },
			{ type: 'file_edit', fileEdit: { path: '/vault/Notes/a.md', action: 'modify' } },
			{ type: 'file_edit', fileEdit: { path: '/vault/Notes/deleted.md', action: 'delete' } },
			{ type: 'text', content: 'Hello CLI' },
			{ type: 'text', content: 'Hello CLI', raw: { type: 'result' } },
			{ type: 'usage', usage: { inputTokens: 10, outputTokens: 5, totalTokens: 15 } },
			{ type: 'status', content: 'Almost done' },
		]);
		const spyExec = vi.spyOn(CliAgentProvider.prototype, 'executeRaw').mockReturnValue(exec);

		const ctx: ResolvedContext = {
			llmMessages: [
				{ role: 'system', content: 'System instruction' },
				{ role: 'user', content: 'Check files' },
			],
			attachments: [
				{ type: 'active_note', name: 'a.md', path: 'Notes/a.md', content: 'body' },
				{ type: 'external_file', name: 'pic.png', path: '/tmp/pic.png', content: '' },
				{ type: 'selection', name: 'img', path: '', content: 'data:image/png;base64,AAA' },
				{ type: 'selection', name: 'snippet', path: '', content: 'inline snippet' },
			],
			ragChunksForLog: undefined,
			useTextTools: false,
			mcpTools: [],
			toolServerMap: {},
		};

		const res = await executeCliAgentCall(
			mockPlugin,
			ctx,
			cliConfig,
			'sonnet',
			mockPlugin.settings.chat,
			undefined,
			'ast-1',
		);

		expect(spyExec).toHaveBeenCalledTimes(1);
		const sentPrompt = spyExec.mock.calls[0][0];
		expect(sentPrompt).toContain('[VAULT PATH ACCESS POLICY - STRICTLY ENFORCED]');
		expect(sentPrompt).toContain('Private/');
		expect(sentPrompt).toContain('Notes/');
		expect(sentPrompt).toContain('[Attached Image Files]:');
		expect(sentPrompt).toContain('[Active Note / Referenced Files]:');
		expect(sentPrompt).toContain('inline snippet');

		expect(res.fullResponse).toBe('Hello CLI');
		expect(res.tokenUsage?.totalTokens).toBe(15);
		expect(getVaultBasePath).toHaveBeenCalledTimes(1);
		expect(captureFileSnapshot).toHaveBeenCalled();
		expect(backupCliEditedFile).toHaveBeenCalledTimes(2);
		expect(toVaultRelativePath).toHaveBeenCalled();
		expect(getFileContentSafely).toHaveBeenCalledTimes(1);
		expect(reconcileSnapshotBackups).toHaveBeenCalledTimes(1);
		expect(backfillCliFileEditContents).toHaveBeenCalledTimes(1);
		expect(get(activeCliExecution)).toBeNull();

		const msg = getMessages().find((m) => m.id === 'ast-1');
		expect(msg?.thinking).toBe('analyzing...');
		expect(msg?.cliToolCalls?.[0].status).toBe('completed');
		expect(msg?.cliFileEdits).toHaveLength(2);
		expect(msg?.cliFileEdits?.[1].afterContent).toBe('');
	});

	it('에러 이벤트와 본문 누락 시 오류 메시지·rawLogs 폴백·비정상 종료 코드를 정리한다', async () => {
		const errExec = createFakeExecution(
			[
				{ type: 'tool_call', toolCall: { name: 'Edit', arguments: { file_path: 'x.md' } } },
				{ type: 'tool_result', toolResult: { name: 'Edit', output: '', error: 'denied' } },
				{ type: 'error', content: 'Permission denied' },
				{ type: 'error', content: 'CLI process exited with code 1' },
			],
			1,
		);
		vi.spyOn(CliAgentProvider.prototype, 'executeRaw').mockReturnValueOnce(errExec);

		const ctx: ResolvedContext = {
			llmMessages: [{ role: 'user', content: 'edit' }],
			attachments: [],
			ragChunksForLog: undefined,
			useTextTools: false,
			mcpTools: [],
			toolServerMap: {},
		};

		const res1 = await executeCliAgentCall(mockPlugin, ctx, cliConfig, 'sonnet', undefined, undefined, 'ast-1');
		expect(res1.fullResponse).toContain('Permission denied');
		expect(getMessages()[0].cliToolCalls?.[0].status).toBe('failed');

		// 본문 없이 rawLogs만 있는 경우 JSON/텍스트 추출 폴백 검증
		resetChat();
		addMessage({ id: 'ast-2', role: 'assistant', content: '', timestamp: 2, isStreaming: true });
		const rawExec = createFakeExecution(
			[
				{ type: 'raw_log', content: '{"text":"Recovered from JSON log"}\nINFO: ignored\nPlain fallback line\n' },
			],
			0,
		);
		vi.spyOn(CliAgentProvider.prototype, 'executeRaw').mockReturnValueOnce(rawExec);
		const res2 = await executeCliAgentCall(mockPlugin, ctx, cliConfig, 'sonnet', undefined, undefined, 'ast-2');
		expect(res2.fullResponse).toContain('Recovered from JSON log');
		expect(res2.fullResponse).toContain('Plain fallback line');

		// 에러 이벤트·본문·추출 가능 로그 없이 비정상 종료 코드만 있는 경우
		resetChat();
		addMessage({ id: 'ast-3', role: 'assistant', content: '', timestamp: 3, isStreaming: true });
		const crashExec = createFakeExecution([{ type: 'raw_log', content: 'ERROR: fatal crash\n' }], 2);
		vi.spyOn(CliAgentProvider.prototype, 'executeRaw').mockReturnValueOnce(crashExec);
		const res3 = await executeCliAgentCall(mockPlugin, ctx, cliConfig, 'sonnet', undefined, undefined, 'ast-3');
		expect(res3.fullResponse).toContain('종료 코드: 2');
	});

	it('실행 중 예외가 발생하면 activeCliExecution을 정리하고 예외를 다시 던진다', async () => {
		const ac = new AbortController();
		const failingExec: CliExecution = {
			events: (async function* () {
				yield { type: 'text', content: 'partial' } as CliEvent;
				throw new Error('spawn crashed');
			})(),
			waitForExit: vi.fn(),
			writeStdin: vi.fn(),
			kill: vi.fn(),
		};
		vi.spyOn(CliAgentProvider.prototype, 'executeRaw').mockReturnValueOnce(failingExec);

		const ctx: ResolvedContext = {
			llmMessages: [{ role: 'user', content: 'run' }],
			attachments: [],
			ragChunksForLog: undefined,
			useTextTools: false,
			mcpTools: [],
			toolServerMap: {},
		};

		await expect(
			executeCliAgentCall(mockPlugin, ctx, cliConfig, 'sonnet', undefined, ac.signal, 'ast-1'),
		).rejects.toThrow('spawn crashed');
		expect(get(activeCliExecution)).toBeNull();
		expect(getMessages()[0].activityStatus).toBeUndefined();
	});

	it('사용자 abort 상태에서 비정상 종료 코드와 error 이벤트가 발생해도 오류 안내 문구를 추가하지 않는다', async () => {
		const ac = new AbortController();
		const abortedExec: CliExecution = {
			events: (async function* () {
				ac.abort();
				yield { type: 'error', content: 'Terminated by SIGTERM' } as CliEvent;
			})(),
			waitForExit: vi.fn().mockResolvedValue({ exitCode: 143, signal: 'SIGTERM' }),
			writeStdin: vi.fn(),
			kill: vi.fn(),
		};
		vi.spyOn(CliAgentProvider.prototype, 'executeRaw').mockReturnValueOnce(abortedExec);

		const ctx: ResolvedContext = {
			llmMessages: [{ role: 'user', content: 'run' }],
			attachments: [],
			ragChunksForLog: undefined,
			useTextTools: false,
			mcpTools: [],
			toolServerMap: {},
		};

		const res = await executeCliAgentCall(mockPlugin, ctx, cliConfig, 'sonnet', undefined, ac.signal, 'ast-1');
		expect(res.fullResponse).toBe('');
		expect(getMessages()[0].content).toBe('');
		expect(get(activeCliExecution)).toBeNull();
	});

	it('컨텍스트 예산 초과 히스토리를 프루닝하고 폴백 첨부를 복구하며 최종 prompt 기준으로 estimatedInputTokens를 기록한다', async () => {
		const exec = createFakeExecution([{ type: 'text', content: 'ok' }]);
		const spyExec = vi.spyOn(CliAgentProvider.prototype, 'executeRaw').mockReturnValue(exec);
		const logReqSpy = vi.spyOn(debugLogger, 'logRequest');

		const ctx: ResolvedContext = {
			llmMessages: [
				{ role: 'system', content: 'System instruction' },
				{ role: 'user', content: `OLD_HUGE_TURN ${'x'.repeat(550_000)}` },
				{ role: 'assistant', content: 'old reply' },
				{ role: 'user', content: 'Current question' },
			],
			attachments: [{ type: 'file', name: 'doc.md', path: 'Notes/doc.md' }],
			dedupedCurrentAttachmentFallbacks: [{ sourceTurnId: 'u1', text: 'RECOVERED_CLI_DOC' }],
			ragChunksForLog: undefined,
			useTextTools: false,
			mcpTools: [],
			toolServerMap: {},
		};

		await executeCliAgentCall(
			mockPlugin,
			ctx,
			cliConfig,
			'sonnet',
			mockPlugin.settings.chat,
			undefined,
			'ast-1',
		);

		const sentPrompt = spyExec.mock.calls[0][0];
		expect(sentPrompt).not.toContain('OLD_HUGE_TURN');
		expect(sentPrompt).toContain('RECOVERED_CLI_DOC');
		expect(sentPrompt).toContain('Current question');

		expect(logReqSpy).toHaveBeenCalledTimes(1);
		expect(logReqSpy.mock.calls[0][0].estimatedInputTokens).toBe(
			estimateTokens(sentPrompt, cliConfig.type),
		);
	});
});
