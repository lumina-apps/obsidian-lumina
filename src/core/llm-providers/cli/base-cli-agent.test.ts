import { describe, it, expect, vi, beforeEach } from 'vitest';
import { BaseCliAgent, type CliAgentConfig } from './base-cli-agent';
import { ProcessManager, type ProcessStreams } from './process-manager';
import type { CliEvent, CliExecuteOptions } from '../../../shared/types/cliAgent.types';

/** 테스트용 BaseCliAgent 구체 구현체 */
class TestCliAgent extends BaseCliAgent {
	readonly displayName = 'TestCLI';

	public buildCommandArgs(prompt: string, options: CliExecuteOptions): string[] {
		return ['--model', options.model ?? this.config.defaultModel ?? 'default', prompt];
	}

	protected mapEvent(raw: unknown): CliEvent | CliEvent[] | null {
		if (!raw || typeof raw !== 'object') return null;
		const obj = raw as { kind?: string; text?: string };
		if (obj.kind === 'multi') {
			return [
				{ type: 'text', content: 'part1' },
				{ type: 'text', content: 'part2' },
			];
		}
		if (obj.text) {
			return { type: 'text', content: obj.text };
		}
		return null;
	}

	protected getDefaultBinary(): string {
		return 'test-cli';
	}

	public async listModels(): Promise<string[]> {
		return ['default'];
	}
}

/** ProcessManager.spawn 모의 스트림 생성 헬퍼 */
function createMockProcessStreams(): {
	streams: ProcessStreams;
	emitStdout: (chunk: string) => void;
	emitStderr: (chunk: string) => void;
	resolveExit: (exitCode: number) => void;
} {
	let stdoutCb: ((data: string) => void) | undefined;
	let stderrCb: ((data: string) => void) | undefined;
	let exitResolve!: (res: { exitCode: number; signal?: string }) => void;

	const exitPromise = new Promise<{ exitCode: number; signal?: string }>((resolve) => {
		exitResolve = resolve;
	});

	const streams: ProcessStreams = {
		process: {
			killed: false,
			stdin: null,
			stdout: null,
			stderr: null,
			on: vi.fn(),
			kill: vi.fn(() => true),
		},
		onStdout: vi.fn((cb) => {
			stdoutCb = cb;
		}),
		onStderr: vi.fn((cb) => {
			stderrCb = cb;
		}),
		closeStdin: vi.fn(),
		waitForExit: vi.fn(() => exitPromise),
		writeStdin: vi.fn(),
		kill: vi.fn(),
	};

	return {
		streams,
		emitStdout: (chunk: string) => stdoutCb?.(chunk),
		emitStderr: (chunk: string) => stderrCb?.(chunk),
		resolveExit: (exitCode: number) => exitResolve({ exitCode }),
	};
}

describe('BaseCliAgent', () => {
	const baseConfig: CliAgentConfig = {
		id: 'test-cli',
		type: 'claude-code',
		binaryPath: '',
		defaultModel: 'fast-model',
		autoApprove: true,
		extraArgs: ['--verbose'],
		env: { BASE_ENV: '1' },
		timeoutSeconds: 30,
		isVerified: true,
	};

	beforeEach(() => {
		vi.restoreAllMocks();
	});

	it('checkAvailability는 종료 코드 0, 비정상 종료, spawn 예외를 각각 구분해 반환한다', async () => {
		const agent = new TestCliAgent(baseConfig);

		const okProc = createMockProcessStreams();
		vi.spyOn(ProcessManager, 'spawn').mockReturnValueOnce(okProc.streams);
		const pOk = agent.checkAvailability('/vault');
		okProc.emitStdout('1.2.3\n');
		okProc.resolveExit(0);
		await expect(pOk).resolves.toEqual({ available: true, version: '1.2.3' });

		const failProc = createMockProcessStreams();
		vi.spyOn(ProcessManager, 'spawn').mockReturnValueOnce(failProc.streams);
		const pFail = agent.checkAvailability();
		failProc.emitStderr('command not found');
		failProc.resolveExit(127);
		await expect(pFail).resolves.toEqual({ available: false, error: 'command not found' });

		vi.spyOn(ProcessManager, 'spawn').mockImplementationOnce(() => {
			throw new Error('ENOENT');
		});
		await expect(agent.checkAvailability()).resolves.toEqual({ available: false, error: 'ENOENT' });
	});

	it('execute는 stdout NDJSON, stderr 상태, flush, 비정상 종료 에러 이벤트를 AsyncIterable로 방출한다', async () => {
		const agent = new TestCliAgent(baseConfig);
		const proc = createMockProcessStreams();
		const spawnSpy = vi.spyOn(ProcessManager, 'spawn').mockReturnValueOnce(proc.streams);

		const execution = agent.execute('hello', { cwd: '/vault', env: { EXTRA: '2' } });
		expect(spawnSpy).toHaveBeenCalledWith(
			expect.objectContaining({
				command: 'test-cli',
				args: ['--model', 'fast-model', 'hello', '--verbose'],
				env: { BASE_ENV: '1', EXTRA: '2' },
			}),
		);

		const collected: CliEvent[] = [];
		const consumePromise = (async () => {
			for await (const ev of execution.events) {
				collected.push(ev);
			}
		})();

		proc.emitStdout('{"text":"alpha"}\n{"kind":"mu');
		proc.emitStdout('lti"}\n{"text":"tail"}');
		proc.emitStderr('warning detail\n');
		proc.resolveExit(1);

		await execution.waitForExit();
		await consumePromise;

		expect(collected.some((e) => e.type === 'text' && e.content === 'alpha')).toBe(true);
		expect(collected.some((e) => e.type === 'text' && e.content === 'part1')).toBe(true);
		expect(collected.some((e) => e.type === 'text' && e.content === 'part2')).toBe(true);
		expect(collected.some((e) => e.type === 'text' && e.content === 'tail')).toBe(true);
		expect(collected.some((e) => e.type === 'status' && e.content === 'warning detail')).toBe(true);
		expect(collected.some((e) => e.type === 'error' && e.content === 'warning detail')).toBe(true);
	});

	it('writeStdin, kill 및 abort가 현재 프로세스에 정상 위임된다', () => {
		const agent = new TestCliAgent(baseConfig);
		const proc = createMockProcessStreams();
		vi.spyOn(ProcessManager, 'spawn').mockReturnValueOnce(proc.streams);

		const execution = agent.execute('hi', { cwd: '/vault' });
		execution.writeStdin?.('yes\n');
		expect(proc.streams.writeStdin).toHaveBeenCalledWith('yes\n');

		execution.kill();
		expect(proc.streams.kill).toHaveBeenCalledTimes(1);

		agent.abort();
		expect(proc.streams.kill).toHaveBeenCalledTimes(2);
		// 이미 abort 후에는 추가 kill을 호출하지 않음
		agent.abort();
		expect(proc.streams.kill).toHaveBeenCalledTimes(2);
	});
});
