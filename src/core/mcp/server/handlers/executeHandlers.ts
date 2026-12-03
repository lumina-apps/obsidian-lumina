import { Platform, normalizePath } from 'obsidian';
import { blockIfPathNotAllowed, getStringArg } from '../handlerHelpers';
import type { ToolArguments, ToolHandlerContext, ToolResult } from '../toolTypes';
import type { PathGuard } from '../pathGuard';
import { approvalManager } from '../../../store/approvalStore';
import { getSpawnFunction, getEnhancedEnv, ProcessManager, type NodeSpawnOptions } from '../../../llm-providers/cli/process-manager';
import { debugLogger } from '../../../../shared/debugLogger';

/** 셸 승인 대기 최대 시간 (5분) */
const APPROVAL_TIMEOUT_MS = 5 * 60 * 1000;
/** 도구 응답으로 반환할 최대 출력 문자 수 */
const MAX_OUTPUT_LEN = 5000;
/** 스트림별 메모리 누적 상한 (64KB) */
const MAX_BUFFER_CHARS = 64 * 1024;

interface NodePathLike {
	resolve: (...paths: string[]) => string;
	relative: (from: string, to: string) => string;
	isAbsolute: (p: string) => boolean;
	dirname: (p: string) => string;
	basename: (p: string) => string;
	join: (...paths: string[]) => string;
	sep: string;
}

interface NodeFsLike {
	realpathSync?: (p: string) => string;
}

/** 데스크탑 런타임에서 Node path 모듈을 동적으로 획득합니다 (모바일/번들러 정적 분석 회피). */
function getNodePathModule(): NodePathLike | null {
	try {
		const modName = ['pa', 'th'].join('');
		if (typeof window !== 'undefined') {
			const win = window as unknown as { require?: (mod: string) => NodePathLike };
			if (typeof win.require === 'function') {
				const mod = win.require(modName);
				if (mod && typeof mod.resolve === 'function' && typeof mod.relative === 'function') {
					return mod;
				}
			}
		}
		// eslint-disable-next-line @typescript-eslint/no-require-imports -- 데스크탑/테스트 런타임 폴백
		const nodeRequire = typeof require === 'function' ? (require as unknown as (mod: string) => NodePathLike) : undefined;
		if (typeof nodeRequire === 'function') {
			const mod = nodeRequire(modName);
			if (mod && typeof mod.resolve === 'function' && typeof mod.relative === 'function') {
				return mod;
			}
		}
	} catch {
		// ignore
	}
	return null;
}

/** 데스크탑 런타임에서 Node fs 모듈을 동적으로 획득합니다 (esbuild 후처리 치환 회피). */
function getNodeFsModule(): NodeFsLike | null {
	try {
		const modName = ['f', 's'].join('');
		if (typeof window !== 'undefined') {
			const win = window as unknown as { require?: (mod: string) => NodeFsLike };
			if (typeof win.require === 'function') {
				return win.require(modName);
			}
		}
		// eslint-disable-next-line @typescript-eslint/no-require-imports -- 데스크탑/테스트 런타임 폴백
		const nodeRequire = typeof require === 'function' ? (require as unknown as (mod: string) => NodeFsLike) : undefined;
		if (typeof nodeRequire === 'function') {
			return nodeRequire(modName);
		}
	} catch {
		// ignore
	}
	return null;
}

/** 상대 경로가 기준 디렉토리 바깥으로 벗어나는지 판별합니다. */
function isOutsideBase(relPath: string, pathMod: NodePathLike): boolean {
	return (
		relPath === '..' ||
		relPath.startsWith(`..${pathMod.sep}`) ||
		relPath.startsWith('../') ||
		relPath.startsWith('..\\') ||
		pathMod.isAbsolute(relPath)
	);
}

/** 심볼릭 링크를 추적해 가장 가까운 존재하는 상위 디렉토리 기준 실제 경로를 해석합니다. */
function resolveRealTargetWithAncestors(targetPath: string, pathMod: NodePathLike, realpathSync: (p: string) => string): string | null {
	const trailingSegments: string[] = [];
	let current = targetPath;
	for (let i = 0; i < 64; i++) {
		try {
			const resolved = realpathSync(current);
			return trailingSegments.length > 0
				? pathMod.join(resolved, ...trailingSegments.reverse())
				: resolved;
		} catch {
			const parent = pathMod.dirname(current);
			if (!parent || parent === current) {
				return null;
			}
			trailingSegments.push(pathMod.basename(current));
			current = parent;
		}
	}
	return null;
}

/**
 * 요청된 cwd를 볼트 루트 기준으로 해석하고, 볼트 경계 이탈 및 PathGuard 제외 경로를 차단합니다.
 */
function resolveAndValidateCwd(
	rawCwd: string | undefined,
	basePath: string,
	ctx: ToolHandlerContext,
	pathGuard: PathGuard,
): { cwd: string } | { error: ToolResult } {
	const trimmedCwd = rawCwd?.trim();
	if (!basePath) {
		if (trimmedCwd) {
			return {
				error: {
					isError: true,
					content: [{ type: 'text', text: 'Working directory cannot be validated because vault base path is unavailable.' }],
				},
			};
		}
		return { cwd: '' };
	}

	if (!trimmedCwd) {
		return { cwd: basePath };
	}

	const pathMod = getNodePathModule();
	if (!pathMod) {
		return {
			error: {
				isError: true,
				content: [{ type: 'text', text: 'Path resolution is unavailable in this environment.' }],
			},
		};
	}

	const resolvedBase = pathMod.resolve(basePath);
	const resolvedTarget = pathMod.resolve(resolvedBase, trimmedCwd);
	const lexicalRel = pathMod.relative(resolvedBase, resolvedTarget);
	if (isOutsideBase(lexicalRel, pathMod)) {
		debugLogger.logWarn('mcp', `Shell cwd blocked (outside vault): ${trimmedCwd}`);
		return {
			error: {
				isError: true,
				content: [{ type: 'text', text: `Working directory must stay within the vault root: ${trimmedCwd}` }],
			},
		};
	}

	// 실제 디스크에 볼트 루트가 존재하는 경우 심볼릭 링크를 통한 볼트 외부 탈출까지 차단
	const fsMod = getNodeFsModule();
	if (fsMod && typeof fsMod.realpathSync === 'function') {
		try {
			const realBase = fsMod.realpathSync(resolvedBase);
			const realTarget = resolveRealTargetWithAncestors(resolvedTarget, pathMod, fsMod.realpathSync);
			if (realTarget) {
				const realRel = pathMod.relative(realBase, realTarget);
				if (isOutsideBase(realRel, pathMod)) {
					debugLogger.logWarn('mcp', `Shell cwd blocked (symlink escapes vault): ${trimmedCwd}`);
					return {
						error: {
							isError: true,
							content: [{ type: 'text', text: `Working directory must stay within the vault root: ${trimmedCwd}` }],
						},
					};
				}
			}
		} catch {
			// 가상 경로 테스트 등 볼트 루트가 실제 디스크에 없는 경우 어휘적 경로 검증 결과 유지
		}
	}

	// 볼트 하위 경로에 대해 PathGuard(RAG 제외 폴더 및 채팅 히스토리 루트) 적용
	if (lexicalRel) {
		const normalizedRel = normalizePath(lexicalRel.replace(/\\/g, '/'));
		if (normalizedRel && normalizedRel !== '.') {
			const blocked = blockIfPathNotAllowed(normalizedRel, ctx, pathGuard);
			if (blocked) {
				debugLogger.logWarn('mcp', `Shell cwd blocked by PathGuard: ${normalizedRel}`);
				return { error: blocked };
			}
		}
	}

	return { cwd: resolvedTarget };
}

/** 중단 오류 객체를 생성합니다. */
function createAbortError(message = 'Shell command execution was aborted by user.'): Error {
	const err = new Error(message);
	err.name = 'AbortError';
	return err;
}

export const runShellCommandHandler = async (
	args: ToolArguments,
	ctx: ToolHandlerContext,
	pathGuard: PathGuard,
): Promise<ToolResult> => {
	// 모바일(Capacitor WebView)에서는 child_process 미지원 → 승인 모달 전 즉시 차단
	if (typeof Platform !== 'undefined' && !Platform.isDesktop) {
		return {
			isError: true,
			content: [{ type: 'text', text: 'Shell command execution is only supported on Desktop.' }],
		};
	}

	if (!ctx.plugin.settings.mcp.serverEnableShellCommands) {
		return {
			isError: true,
			content: [{ type: 'text', text: 'Shell command execution is disabled in Lumina settings.' }],
		};
	}

	const command = getStringArg(args, 'command');
	const cwd = typeof args.cwd === 'string' ? args.cwd : undefined;

	// Use the vault root as default cwd if not provided.
	// Cast adapter to unknown first to avoid unsafe member access if it's implicitly any.
	const adapter = ctx.plugin.app.vault.adapter as unknown;
	const isFileSystemAdapter = adapter && typeof adapter === 'object' && 'getBasePath' in adapter && typeof adapter.getBasePath === 'function';
	const basePath = isFileSystemAdapter ? ((adapter as { getBasePath: () => string }).getBasePath() || '') : '';

	const cwdValidation = resolveAndValidateCwd(cwd, basePath, ctx, pathGuard);
	if ('error' in cwdValidation) {
		return cwdValidation.error;
	}
	const finalCwd = cwdValidation.cwd;

	// ── 위험 패턴 사전 차단 (오류 방지용 보조 필터이며 보안 경계가 아님 — 실질적 보안 통제는 아래 사용자 승인(HITL)에 의존) ──
	const BLOCKED_PATTERNS: Array<{ pattern: RegExp; reason: string }> = [
		{ pattern: new RegExp('rm\\s+-[a-z]*r[a-z]*f?\\s+(/|~[/\\s]|\\.\\./)', 'i'), reason: 'Recursive deletion of root/home directory is not allowed.' },
		{ pattern: new RegExp(':\\(\\)\\s*\\{'),                                reason: 'Fork bomb pattern is not allowed.' },
		{ pattern: new RegExp('(curl|wget)\\s+.+\\|\\s*(bash|sh|zsh|fish|python)', 'i'), reason: 'Piping remote content directly to a shell is not allowed.' },
		{ pattern: new RegExp('>\\s*/dev/(sda|hda|nvme)', 'i'),                 reason: 'Writing directly to block devices is not allowed.' },
		{ pattern: new RegExp('chmod\\s+[0-9]*7[0-9]*\\s+/', 'i'),              reason: 'Changing permissions on root directory is not allowed.' },
		{ pattern: new RegExp('mkfs\\.', 'i'),                                  reason: 'Formatting file systems is not allowed.' },
		// Windows 위험 명령어 차단 패턴
		// 1) 슬래시 또는 백슬래시 경로 모두 매칭
		{ pattern: new RegExp('(del|erase)\\s+(/\\w+\\s+)*[a-zA-Z]:[\\\\/]', 'i'), reason: 'File deletion via del/erase is not allowed.' },
		{ pattern: new RegExp('rmdir\\s+/[a-z]*s[a-z]*', 'i'),                  reason: 'Recursive directory deletion (rmdir /s) is not allowed.' },
		{ pattern: new RegExp('rd\\s+/[a-z]*s[a-z]*', 'i'),                     reason: 'Recursive directory deletion (rd /s) is not allowed.' },
		{ pattern: new RegExp('format\\s+[a-zA-Z]:[\\\\/]', 'i'),               reason: 'Formatting drives is not allowed.' },
		{ pattern: new RegExp('icacls\\s+[a-zA-Z]:[\\\\/]', 'i'),               reason: 'Modifying file permissions via icacls is not allowed.' },
		{ pattern: new RegExp('takeown\\s+(/\\w+\\s+)*[a-zA-Z]:[\\\\/]', 'i'),  reason: 'Taking ownership of files is not allowed.' },
		{ pattern: new RegExp('diskpart', 'i'),                                 reason: 'Disk partition operations are not allowed.' },
		// 2) PowerShell / 대체 명령어 우회 차단
		{ pattern: new RegExp('remove-item\\b', 'i'),                           reason: 'PowerShell Remove-Item is not allowed.' },
		{ pattern: new RegExp('invoke-expression\\b|\\biex\\s+', 'i'),          reason: 'PowerShell code execution via Invoke-Expression is not allowed.' },
		{ pattern: new RegExp('(powershell|pwsh)(\\.exe)?\\s+.*-enc(odedcommand)?\\b', 'i'), reason: 'Encoded PowerShell commands are not allowed.' },
		{ pattern: new RegExp('Start-Process\\s+.*-Verb\\s+RunAs', 'i'),        reason: 'Elevated process execution (Start-Process -Verb RunAs) is not allowed.' },
		{ pattern: new RegExp('reg\\s+(add|delete|copy)\\s+HK', 'i'),           reason: 'Modifying Windows registry is not allowed.' },
		// 3) 간접 실행 / 스크립트 파일 차단
		{ pattern: new RegExp('(wscript|cscript|mshta|rundll32)\\b', 'i'),      reason: 'Indirect script execution (wscript/cscript/mshta/rundll32) is not allowed.' },
		{ pattern: new RegExp('certutil\\s+.*-decode', 'i'),                    reason: 'Decoding payloads via certutil is not allowed.' },
	];

	for (const { pattern, reason } of BLOCKED_PATTERNS) {
		if (pattern.test(command)) {
			debugLogger.logWarn('mcp', `Shell command blocked by security policy (${reason}): ${command}`);
			return {
				isError: true,
				content: [{ type: 'text', text: `Command blocked by security policy: ${reason}` }],
			};
		}
	}
	// ── 위험 패턴 차단 끝 ──────────────────────────────────────────────

	const approved = await approvalManager.requestActionApproval(
		'shell',
		'Terminal Command',
		{ code: command, ...(finalCwd ? { cwd: finalCwd } : {}) },
		{ timeoutMs: APPROVAL_TIMEOUT_MS, ...(ctx.signal ? { signal: ctx.signal } : {}) },
	);
	if (!approved) {
		debugLogger.logSystem('mcp', `Shell command rejected by user or timeout: ${command}`);
		return { isError: true, content: [{ type: 'text', text: 'User explicitly rejected the shell command execution. DO NOT retry this action. Acknowledge the rejection and ask the user how to proceed.' }] };
	}

	try {
		const spawnFn = getSpawnFunction();
		if (!spawnFn) {
			throw new Error('child_process is unavailable. Note: Shell execution is only supported on Desktop.');
		}

		const SHELL_TIMEOUT_MS = 60 * 1000;
		const mergedEnv = getEnhancedEnv();

		const runSpawn = (exe: string, spawnArgs: string[]): Promise<{
			error: Error | null;
			stdout: string;
			stderr: string;
			stdoutTruncated: boolean;
			stderrTruncated: boolean;
		}> => {
			if (ctx.signal?.aborted) {
				return Promise.resolve({
					error: createAbortError(),
					stdout: '',
					stderr: '',
					stdoutTruncated: false,
					stderrTruncated: false,
				});
			}
			return new Promise((resolveExec) => {
				let settled = false;
				let timer: number | null = null;
				let onAbort: (() => void) | null = null;
				try {
					const isPosix = !Platform.isWin;
					const spawnOpts: NodeSpawnOptions = {
						cwd: finalCwd || undefined,
						env: mergedEnv,
						windowsHide: true,
						// POSIX에서는 쉘이 띄운 하위 프로세스까지 즉시 종료할 수 있도록 프로세스 그룹 분리
						...(isPosix ? { detached: true } : {}),
					};
					const child = spawnFn(exe, spawnArgs, spawnOpts);
					// 멀티바이트 UTF-8 문자가 청크 경계에서 분할되어도 깨지지 않도록 스트리밍 디코더 사용
					const stdoutDecoder = new TextDecoder('utf-8');
					const stderrDecoder = new TextDecoder('utf-8');
					let stdout = '';
					let stderr = '';
					let stdoutTruncated = false;
					let stderrTruncated = false;
					if (child.stdout) {
						child.stdout.on('data', (chunk: Buffer | Uint8Array | string) => {
							if (stdoutTruncated) return;
							const text = typeof chunk === 'string' ? chunk : stdoutDecoder.decode(chunk, { stream: true });
							const remaining = MAX_BUFFER_CHARS - stdout.length;
							if (text.length > remaining) {
								stdout += text.slice(0, Math.max(0, remaining));
								stdoutTruncated = true;
							} else {
								stdout += text;
							}
						});
					}
					if (child.stderr) {
						child.stderr.on('data', (chunk: Buffer | Uint8Array | string) => {
							if (stderrTruncated) return;
							const text = typeof chunk === 'string' ? chunk : stderrDecoder.decode(chunk, { stream: true });
							const remaining = MAX_BUFFER_CHARS - stderr.length;
							if (text.length > remaining) {
								stderr += text.slice(0, Math.max(0, remaining));
								stderrTruncated = true;
							} else {
								stderr += text;
							}
						});
					}

					const finish = (error: Error | null) => {
						if (settled) return;
						settled = true;
						if (timer !== null) {
							window.clearTimeout(timer);
							timer = null;
						}
						if (ctx.signal && onAbort) {
							ctx.signal.removeEventListener('abort', onAbort);
							onAbort = null;
						}
						if (!stdoutTruncated) {
							const tail = stdoutDecoder.decode();
							const remaining = MAX_BUFFER_CHARS - stdout.length;
							if (tail.length > remaining) {
								stdout += tail.slice(0, Math.max(0, remaining));
								stdoutTruncated = true;
							} else {
								stdout += tail;
							}
						}
						if (!stderrTruncated) {
							const tail = stderrDecoder.decode();
							const remaining = MAX_BUFFER_CHARS - stderr.length;
							if (tail.length > remaining) {
								stderr += tail.slice(0, Math.max(0, remaining));
								stderrTruncated = true;
							} else {
								stderr += tail;
							}
						}
						resolveExec({ error, stdout, stderr, stdoutTruncated, stderrTruncated });
					};

					onAbort = () => {
						debugLogger.logSystem('mcp', `Shell command aborted by user signal: ${command}`);
						ProcessManager.killProcess(child);
						finish(createAbortError());
					};
					if (ctx.signal) {
						ctx.signal.addEventListener('abort', onAbort, { once: true });
					}

					timer = window.setTimeout(() => {
						ProcessManager.killProcess(child);
						finish(new Error(`Command timed out after ${SHELL_TIMEOUT_MS / 1000}s`));
					}, SHELL_TIMEOUT_MS);

					child.on('error', (err: Error | number | null) => {
						finish(err instanceof Error ? err : new Error(String(err)));
					});
					child.on('close', (code: Error | number | null) => {
						if (code === 0) {
							finish(null);
						} else {
							finish(new Error(`Command exited with code ${String(code)}`));
						}
					});
				} catch (e) {
					if (ctx.signal && onAbort) {
						ctx.signal.removeEventListener('abort', onAbort);
					}
					resolveExec({
						error: e instanceof Error ? e : new Error(String(e)),
						stdout: '',
						stderr: '',
						stdoutTruncated: false,
						stderrTruncated: false,
					});
				}
			});
		};

		let result: {
			error: Error | null;
			stdout: string;
			stderr: string;
			stdoutTruncated: boolean;
			stderrTruncated: boolean;
		};
		if (ctx.signal?.aborted) {
			result = {
				error: createAbortError(),
				stdout: '',
				stderr: '',
				stdoutTruncated: false,
				stderrTruncated: false,
			};
		} else if (Platform.isWin) {
			const isShellAvailable = async (exe: string): Promise<boolean> => {
				if (ctx.signal?.aborted) return false;
				const check = await runSpawn('where.exe', [exe]);
				return !check.error && check.stdout.trim().length > 0;
			};

			// 한국어 등 비영어권 Windows 콘솔(CP949 등)의 출력 깨짐을 방지하기 위해 승인 이후 실행 명령에만 UTF-8 출력 인코딩 지정
			const psCommand = `[Console]::OutputEncoding = $OutputEncoding = (New-Object System.Text.UTF8Encoding $false); ${command}`;
			const pwshAvailable = await isShellAvailable('pwsh.exe');
			if (ctx.signal?.aborted) {
				result = {
					error: createAbortError(),
					stdout: '',
					stderr: '',
					stdoutTruncated: false,
					stderrTruncated: false,
				};
			} else if (pwshAvailable) {
				result = await runSpawn('pwsh.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', psCommand]);
			} else {
				const powershellAvailable = await isShellAvailable('powershell.exe');
				if (ctx.signal?.aborted) {
					result = {
						error: createAbortError(),
						stdout: '',
						stderr: '',
						stdoutTruncated: false,
						stderrTruncated: false,
					};
				} else if (powershellAvailable) {
					result = await runSpawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', psCommand]);
				} else {
					result = await runSpawn('cmd.exe', ['/c', `chcp 65001>nul & ${command}`]);
				}
			}
		} else {
			result = await runSpawn('/bin/sh', ['-c', command]);
		}

		let outStr = typeof result.stdout === 'string' ? result.stdout : (result.stdout && typeof (result.stdout as { toString: () => string }).toString === 'function' ? String(result.stdout) : '');
		let errStr = typeof result.stderr === 'string' ? result.stderr : (result.stderr && typeof (result.stderr as { toString: () => string }).toString === 'function' ? String(result.stderr) : '');

		if (outStr.length > MAX_OUTPUT_LEN || result.stdoutTruncated) {
			outStr = outStr.substring(0, MAX_OUTPUT_LEN) + '\n... (truncated)';
		}
		if (errStr.length > MAX_OUTPUT_LEN || result.stderrTruncated) {
			errStr = errStr.substring(0, MAX_OUTPUT_LEN) + '\n... (truncated)';
		}

		if (result.error) {
			debugLogger.logWarn('mcp', `Shell command failed (${result.error.message}): ${command}`);
			return { isError: true, content: [{ type: 'text', text: `Command failed with error: ${result.error.message}\n\nSTDOUT:\n${outStr}\n\nSTDERR:\n${errStr}` }] };
		} else {
			debugLogger.logSystem('mcp', `Shell command completed (stdout=${outStr.length} chars, stderr=${errStr.length} chars): ${command}`);
			return { content: [{ type: 'text', text: `Command executed successfully.\n\nSTDOUT:\n${outStr}\n\nSTDERR:\n${errStr}` }] };
		}
	} catch (e) {
		debugLogger.logError('mcp', e instanceof Error ? e : new Error(`Shell command error: ${String(e)}`));
		return { isError: true, content: [{ type: 'text', text: `Failed to execute shell command: ${e instanceof Error ? e.message : String(e)}\nNote: Shell execution is only supported on Desktop.` }] };
	}
};
