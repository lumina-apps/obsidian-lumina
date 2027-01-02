/**
 * Obsidian Lumina E2E Automated Test Runner via CDP (Chrome DevTools Protocol)
 * Connects to Obsidian on port 9222 and executes automated integration tests
 * simulating genuine physical mouse clicks, keyboard input, and lifecycle flows.
 * open -a Obsidian --args --remote-debugging-port=9222
 */

import { readFileSync } from 'fs';
import { startMockOpenAiServer } from './e2e/mock-openai-server.mjs';
import { createRuntimeErrorMonitor } from './e2e/runtime-error-monitor.mjs';
import {
	dismissObsidianNotices,
	physicalClick as physicalClickWithOcclusion,
	physicalClickByFinder,
} from './e2e/click-helpers.mjs';
import {
	cleanupProArtifacts,
	runBatchFreemiumSuite,
	runBatchStudioProSuite,
	runFreemiumSuite,
	runHealthFreemiumSuite,
	runMobileProSuites,
	runProEntitlementGateSuite,
	runSplitChatProSuite,
	runVaultHealthProSuite,
	runVoiceToNoteProSuite,
} from './e2e/pro-suites.mjs';
import {
	cleanupMemoryArtifacts,
	runLongTermMemorySuite,
} from './e2e/memory-suite.mjs';
import {
	cleanupSkillArtifacts,
	runAgentSkillsSuite,
} from './e2e/skills-suite.mjs';
import {
	cleanupCoreFeatureArtifacts,
	runCoreFeaturesSuite,
} from './e2e/core-features-suite.mjs';
import {
	cleanupCaptureArtifacts,
	runCaptureFreemiumSuite,
	runCaptureProSuite,
} from './e2e/capture-suite.mjs';
import {
	cleanupResearchArtifacts,
	runResearchFreemiumSuite,
	runResearchProSuite,
} from './e2e/research-suite.mjs';
import {
	cleanupDailyArtifacts,
	runDailyFreemiumSuite,
	runDailyProSuite,
} from './e2e/daily-suite.mjs';
import { cleanupProMcpArtifacts } from './e2e/pro-mcp-suite.mjs';
import {
	cleanupExtendedArtifacts,
	runExtendedCoverageSuite,
} from './e2e/extended-coverage-suite.mjs';
import {
	cleanupSecurityCoverageArtifacts,
	runSecurityAndCoverageSuite,
} from './e2e/security-and-coverage-suite.mjs';
import {
	restoreVaultConfigSnapshot,
	snapshotVaultConfig,
} from './e2e/vault-config-snapshot.mjs';

const CDP_PORT = 9222;
const localManifest = JSON.parse(readFileSync('./manifest.json', 'utf8'));

async function sleep(ms) {
	return new Promise((resolve) => setTimeout(resolve, ms));
}

class CDPClient {
	constructor(wsUrl) {
		this.wsUrl = wsUrl;
		this.ws = null;
		this.msgId = 1;
		this.pending = new Map();
		this.eventListeners = new Map();
	}

	onEvent(method, handler) {
		if (!this.eventListeners.has(method)) {
			this.eventListeners.set(method, new Set());
		}
		this.eventListeners.get(method).add(handler);
	}

	offEvent(method, handler) {
		this.eventListeners.get(method)?.delete(handler);
	}

	async connect() {
		this.ws = new WebSocket(this.wsUrl);
		return new Promise((resolve, reject) => {
			this.ws.onopen = () => {
				this.ws.onmessage = (event) => {
					try {
						const data = JSON.parse(event.data);
						if (data.id && this.pending.has(data.id)) {
							const { resolve, reject } = this.pending.get(data.id);
							this.pending.delete(data.id);
							if (data.error) {
								reject(new Error(`CDP Error: ${JSON.stringify(data.error)}`));
							} else {
								resolve(data.result);
							}
						} else if (data.method && this.eventListeners.has(data.method)) {
							for (const listener of this.eventListeners.get(data.method)) {
								try {
									listener(data.params);
								} catch (err) {
									console.error(`CDP event listener error (${data.method}):`, err);
								}
							}
						}
					} catch (e) {
						console.error('Failed to parse CDP message:', e);
					}
				};
				// 웹소켓 종료 시 대기 중인 CDP 요청을 즉시 reject하고 타이머를 정리합니다.
				this.ws.onclose = () => {
					for (const [id, entry] of this.pending.entries()) {
						this.pending.delete(id);
						entry.reject(new Error('CDP WebSocket connection closed'));
					}
				};
				resolve();
			};
			this.ws.onerror = reject;
		});
	}

	async send(method, params = {}, timeoutMs = 25000) {
		const id = this.msgId++;
		return new Promise((resolve, reject) => {
			const timer = setTimeout(() => {
				if (this.pending.has(id)) {
					this.pending.delete(id);
					reject(new Error(`CDP request timed out after ${timeoutMs}ms: ${method}`));
				}
			}, timeoutMs);
			this.pending.set(id, {
				resolve: (res) => {
					clearTimeout(timer);
					resolve(res);
				},
				reject: (err) => {
					clearTimeout(timer);
					reject(err);
				},
			});
			try {
				this.ws.send(JSON.stringify({ id, method, params }));
			} catch (err) {
				clearTimeout(timer);
				this.pending.delete(id);
				reject(err);
			}
		});
	}

	async evaluate(expression, timeoutMs = 25000) {
		const result = await this.send('Runtime.evaluate', {
			expression,
			returnByValue: true,
			awaitPromise: true,
		}, timeoutMs);
		if (result.exceptionDetails) {
			const desc = result.exceptionDetails.exception?.description || result.exceptionDetails.text;
			throw new Error(`Evaluation Exception: ${desc}`);
		}
		return result.result?.value;
	}

	close() {
		if (this.ws) {
			this.ws.close();
		}
	}
}

/**
 * Controller for physical mouse & keyboard simulation using CDP Input domain
 */
class InputController {
	constructor(client) {
		this.client = client;
	}

	async getElementRect(selector) {
		return await this.client.evaluate(`(() => {
			const el = document.querySelector(${JSON.stringify(selector)});
			if (!el) return null;
			const r = el.getBoundingClientRect();
			return {
				x: r.left + r.width / 2,
				y: r.top + r.height / 2,
				width: r.width,
				height: r.height,
				visible: r.width > 0 && r.height > 0
			};
		})()`);
	}

	async click(selector, options = {}) {
		await physicalClickWithOcclusion(this.client, this, selector, options);
	}

	async clickCoords(x, y) {
		await this.client.send('Input.dispatchMouseEvent', {
			type: 'mouseMoved',
			x,
			y,
		});
		await sleep(20);
		await this.client.send('Input.dispatchMouseEvent', {
			type: 'mousePressed',
			x,
			y,
			button: 'left',
			clickCount: 1,
		});
		await sleep(50);
		await this.client.send('Input.dispatchMouseEvent', {
			type: 'mouseReleased',
			x,
			y,
			button: 'left',
			clickCount: 1,
		});
	}

	async type(selector, text) {
		await this.click(selector);
		await sleep(100);
		await this.client.send('Input.insertText', { text });
	}

	async pressKey(key, code = key, keyCode = 0, modifiers = 0) {
		await this.client.send('Input.dispatchKeyEvent', {
			type: 'rawKeyDown',
			key,
			code,
			windowsVirtualKeyCode: keyCode,
			modifiers,
		});
		await sleep(50);
		await this.client.send('Input.dispatchKeyEvent', {
			type: 'keyUp',
			key,
			code,
			windowsVirtualKeyCode: keyCode,
			modifiers,
		});
	}

	async pressEscape() {
		await this.pressKey('Escape', 'Escape', 27);
	}

	async pressEnter() {
		await this.pressKey('Enter', 'Enter', 13);
	}
}

class TestReporter {
	constructor() {
		this.results = [];
		this.currentSuite = '';
		this.suiteListener = null;
	}

	setSuiteListener(fn) {
		this.suiteListener = typeof fn === 'function' ? fn : null;
	}

	startSuite(name) {
		this.currentSuite = name;
		if (this.suiteListener) {
			this.suiteListener(name);
		}
		console.log(`\n==================================================`);
		console.log(`▶ SUITE: ${name}`);
		console.log(`==================================================`);
	}

	record(testName, passed, details = '', durationMs = 0) {
		const item = {
			suite: this.currentSuite,
			test: testName,
			passed,
			skipped: false,
			details,
			durationMs,
		};
		this.results.push(item);
		const icon = passed ? '✅ PASS' : '❌ FAIL';
		console.log(`  ${icon} [${durationMs}ms] ${testName}`);
		if (details) {
			console.log(`     └─ ${details}`);
		}
	}

	recordSkip(testName, reason = '', durationMs = 0) {
		const item = {
			suite: this.currentSuite,
			test: testName,
			passed: true,
			skipped: true,
			details: reason,
			durationMs,
		};
		this.results.push(item);
		console.log(`  ⚠️ SKIP [${durationMs}ms] ${testName}`);
		if (reason) {
			console.log(`     └─ ${reason}`);
		}
	}

	summary() {
		const total = this.results.length;
		const skipped = this.results.filter((r) => r.skipped).length;
		const passed = this.results.filter((r) => r.passed && !r.skipped).length;
		const failed = this.results.filter((r) => !r.passed).length;
		console.log(`\n==================================================`);
		console.log(`🏁 TEST EXECUTION SUMMARY`);
		console.log(`==================================================`);
		console.log(`Total: ${total} | Passed: ${passed} | Skipped: ${skipped} | Failed: ${failed}`);
		if (skipped > 0) {
			console.log(`\nSkipped Tests:`);
			for (const r of this.results.filter((r) => r.skipped)) {
				console.log(`  ⚠️ [${r.suite}] ${r.test}: ${r.details}`);
			}
		}
		if (failed > 0) {
			console.log(`\nFailed Tests:`);
			for (const r of this.results.filter((r) => !r.passed)) {
				console.log(`  ❌ [${r.suite}] ${r.test}: ${r.details}`);
			}
		}
		console.log(`==================================================\n`);
		return { total, passed, skipped, failed, results: this.results };
	}
}

async function run() {
	console.log(`Connecting to Obsidian CDP on port ${CDP_PORT}...`);
	const res = await fetch(`http://127.0.0.1:${CDP_PORT}/json/list`);
	const targets = await res.json();
	const pageTarget = targets.find((t) => t.type === 'page' && t.url.includes('obsidian.md'));

	if (!pageTarget) {
		console.error('Obsidian page target not found! Available targets:', targets);
		process.exit(1);
	}

	console.log(`Found Obsidian Target: "${pageTarget.title}"`);
	const client = new CDPClient(pageTarget.webSocketDebuggerUrl);
	await client.connect();
	console.log('Connected successfully to Obsidian runtime!');

	const input = new InputController(client);
	const reporter = new TestReporter();
	let mockServer = null;
	let runtimeMonitor = null;

	try {
	// 이전 비정상 종료 실행에서 남은 테스트 파일 및 탭 정리
	await client.evaluate(`(async () => {
		const cleanupPaths = [
			'__lumina_e2e_test__.md',
			'__lumina_e2e_mcp_test__.md',
			'__lumina_e2e_voice_test__.md',
			'__lumina_discovery_e2e__.md',
			'__lumina_e2e_strip_test__.md',
			'__lumina_read_test__.md',
			'__lumina_search_test__.md',
			'__lumina_mobile_agent_e2e__.md',
			'__lumina_mobile_promptbar_e2e__.md',
			'__lumina_mobile_parser_e2e__.pdf',
			'__lumina_e2e_batch_test__',
			'__lumina_e2e_skills__',
		];
		for (const p of cleanupPaths) {
			const f = app.vault.getAbstractFileByPath(p);
			if (f) await app.vault.delete(f, true);
		}
		app.workspace.getLeavesOfType('lumina-chat').forEach(l => l.detach());
		app.workspace.getLeavesOfType('lumina-debug-panel').forEach(l => l.detach());
		app.workspace.getLeavesOfType('lumina-graph').forEach(l => l.detach());
		app.workspace.getLeavesOfType('lumina-split-chat').forEach(l => l.detach());
		app.workspace.getLeavesOfType('lumina-batch-studio').forEach(l => l.detach());
		app.workspace.getLeavesOfType('lumina-vault-health').forEach(l => l.detach());
		app.workspace.getLeavesOfType('lumina-source-capture').forEach(l => l.detach());
		app.workspace.getLeavesOfType('lumina-deep-research').forEach(l => l.detach());
		app.workspace.getLeavesOfType('lumina-daily-hub').forEach(l => l.detach());
		app.workspace.getLeavesOfType('lumina-voice-studio').forEach(l => l.detach());
	})()`);
	await cleanupProArtifacts(client);
	await cleanupMemoryArtifacts(client);
	await cleanupSkillArtifacts(client);
	await cleanupCoreFeatureArtifacts(client);
	await cleanupCaptureArtifacts(client);
	await cleanupResearchArtifacts(client);
	await cleanupDailyArtifacts(client);
	await cleanupProMcpArtifacts(client);
	await cleanupExtendedArtifacts(client);
	await cleanupSecurityCoverageArtifacts(client);
	await snapshotVaultConfig(client);

	const mobileOnly = process.argv.includes('--mobile-only');
	const proOnly = process.argv.includes('--pro-only');
	const batchOnly = process.argv.includes('--batch-only');
	const healthOnly = process.argv.includes('--health-only');
	const captureOnly = process.argv.includes('--capture-only');
	const researchOnly = process.argv.includes('--research-only');
	const dailyOnly = process.argv.includes('--daily-only');
	const extendedOnly = process.argv.includes('--extended-only');
	const securityOnly = process.argv.includes('--security-only');
	const memoryOnly = process.argv.includes('--memory-only');
	const skillsOnly = process.argv.includes('--skills-only');
	const coreFeaturesOnly = process.argv.includes('--core-features-only');
	const liveLlmOnly = process.argv.includes('--live-llm-only');
	const includeLiveLlm = liveLlmOnly || process.argv.includes('--live-llm');
	const strictNoSkip = process.argv.includes('--strict-no-skip');
	const requiredMode = process.argv.includes('--require-pro')
		? 'pro-active'
		: process.argv.includes('--require-free') || process.argv.includes('--require-freemium')
			? 'freemium'
			: null;

	mockServer = await startMockOpenAiServer();
	console.log(`Started Mock OpenAI Server at ${mockServer.url}`);

	runtimeMonitor = createRuntimeErrorMonitor(client);
	reporter.setSuiteListener((name) => runtimeMonitor.setCurrentSuite(name));
	await runtimeMonitor.start();

	async function finishRun() {
		const tAudit = Date.now();
		const { luminaErrors, unattributedErrors = [], externalErrors } = await runtimeMonitor.collect();
		reporter.startSuite('Global Runtime Exception Audit');
		const totalBlockingErrors = luminaErrors.length + unattributedErrors.length;
		const sampleErrors = [...luminaErrors, ...unattributedErrors]
			.slice(0, 5)
			.map((e) => `[${e.suite || 'unknown'}] ${e.message.split('\n')[0]} (${e.url || e.source})`)
			.join(' | ');
		const externalSample = externalErrors
			.slice(0, 2)
			.map((e) => `[${e.suite || 'unknown'}] ${e.message.split('\n')[0]} (${e.url || e.source})`)
			.join(' | ');
		const externalSuffix = externalErrors.length > 0
			? `External noise ignored: ${externalErrors.length} (samples: ${externalSample})`
			: 'External noise ignored: 0';
		const details = totalBlockingErrors === 0
			? `Zero Lumina/unattributed runtime errors (${externalSuffix})`
			: `${luminaErrors.length} Lumina + ${unattributedErrors.length} unattributed runtime error(s): ${sampleErrors} (${externalSuffix})`;
		reporter.record('Zero Uncaught Lumina Runtime Exceptions & Unhandled Rejections', totalBlockingErrors === 0, details, Date.now() - tAudit);
		if (strictNoSkip) {
			const skippedList = reporter.results.filter((r) => r.skipped);
			reporter.record(
				'Strict No-Skip Policy (--strict-no-skip)',
				skippedList.length === 0,
				skippedList.length === 0
					? '0 skipped tests'
					: `${skippedList.length} skipped test(s): ${skippedList.map((s) => s.test).join(', ')}`,
				0,
			);
		}
		return reporter.summary();
	}

	const requiresRagForStrict =
		strictNoSkip &&
		!liveLlmOnly &&
		!batchOnly &&
		!healthOnly &&
		!captureOnly &&
		!researchOnly &&
		!dailyOnly &&
		!proOnly &&
		!mobileOnly &&
		!coreFeaturesOnly;
	if (requiresRagForStrict) {
		const ragPreflight = await client.evaluate(`(() => {
			const lumina = app.plugins.plugins['lumina'];
			return {
				ragEnabled: Boolean(lumina?.settings?.connections?.ragEnabled),
				hasIndexer: Boolean(lumina?.indexer),
			};
		})()`);
		if (!ragPreflight?.ragEnabled && !ragPreflight?.hasIndexer) {
			reporter.startSuite('Pre-flight Check (--strict-no-skip)');
			reporter.record(
				'RAG Prerequisite Check (--strict-no-skip)',
				false,
				'Pre-flight failed for --strict-no-skip: RAG is disabled in vault settings. Enable RAG in Lumina settings or run without --strict-no-skip.',
				0,
			);
			return await finishRun();
		}
	}

		if (liveLlmOnly) {
			await runLiveLlmSuite(client, input, reporter);
			return await finishRun();
		}

		if (skillsOnly) {
			await runAgentSkillsSuite(client, input, reporter, mockServer);
			return await finishRun();
		}
		if (coreFeaturesOnly) {
			await runCoreFeaturesSuite(client, input, reporter, mockServer);
			return await finishRun();
		}
		if (memoryOnly) {
			await runLongTermMemorySuite(client, input, reporter, mockServer);
			return await finishRun();
		}
		if (mobileOnly) {
			await runMobileSuite(client, input, reporter, mockServer, { requiredMode });
			return await finishRun();
		}
		if (batchOnly) {
			const { mode } = await runProEntitlementGateSuite(client, input, reporter, {
				requiredMode,
			});
			if (mode === 'freemium') {
				await runBatchFreemiumSuite(client, input, reporter, mockServer);
			} else if (mode === 'pro-active') {
				await runBatchStudioProSuite(client, input, reporter, mockServer);
			} else {
				reporter.record('Batch Suite Mode Dispatch', false, `Unexpected entitlement mode: ${String(mode)}`, 0);
			}
			return await finishRun();
		}
		if (healthOnly) {
			const { mode } = await runProEntitlementGateSuite(client, input, reporter, {
				requiredMode,
			});
			if (mode === 'freemium') {
				await runHealthFreemiumSuite(client, input, reporter, mockServer);
			} else if (mode === 'pro-active') {
				await runVaultHealthProSuite(client, input, reporter, mockServer);
			} else {
				reporter.record('Health Suite Mode Dispatch', false, `Unexpected entitlement mode: ${String(mode)}`, 0);
			}
			return await finishRun();
		}
		if (captureOnly) {
			const { mode } = await runProEntitlementGateSuite(client, input, reporter, {
				requiredMode,
			});
			if (mode === 'freemium') {
				await runCaptureFreemiumSuite(client, input, reporter, mockServer);
			} else if (mode === 'pro-active') {
				await runCaptureProSuite(client, input, reporter, mockServer);
			} else {
				reporter.record('Capture Suite Mode Dispatch', false, `Unexpected entitlement mode: ${String(mode)}`, 0);
			}
			return await finishRun();
		}
		if (researchOnly) {
			const { mode } = await runProEntitlementGateSuite(client, input, reporter, {
				requiredMode,
			});
			if (mode === 'freemium') {
				await runResearchFreemiumSuite(client, input, reporter, mockServer);
			} else if (mode === 'pro-active') {
				await runResearchProSuite(client, input, reporter, mockServer);
			} else {
				reporter.record('Research Suite Mode Dispatch', false, `Unexpected entitlement mode: ${String(mode)}`, 0);
			}
			return await finishRun();
		}
		if (dailyOnly) {
			const { mode } = await runProEntitlementGateSuite(client, input, reporter, {
				requiredMode,
			});
			if (mode === 'freemium') {
				await runDailyFreemiumSuite(client, input, reporter, mockServer);
			} else if (mode === 'pro-active') {
				await runDailyProSuite(client, input, reporter, mockServer);
			} else {
				reporter.record('Daily Suite Mode Dispatch', false, `Unexpected entitlement mode: ${String(mode)}`, 0);
			}
			return await finishRun();
		}
		if (extendedOnly) {
			await runExtendedCoverageSuite(client, input, reporter, mockServer);
			return await finishRun();
		}
		if (securityOnly) {
			await runSecurityAndCoverageSuite(client, input, reporter, mockServer);
			return await finishRun();
		}
		if (proOnly) {
			await runAllProSuites(client, input, reporter, mockServer, { requiredMode });
			await runMobileSuite(client, input, reporter, mockServer, { requiredMode });
			return await finishRun();
		}

	// ─── SUITE 1: Core Lifecycle & Registrations ─────────────────────────────
	reporter.startSuite('Core Lifecycle & Registrations');
	{
		const t0 = Date.now();
		try {
			const info = await client.evaluate(`(async () => {
				if (typeof app.plugins.loadManifests === 'function') {
					await app.plugins.loadManifests();
				}
				const p = app.plugins.plugins['lumina'];
				const origShowRibbon = Boolean(p?.settings?.misc?.showRibbonIcon);
				const origShowGraphRibbon = Boolean(p?.settings?.misc?.showGraphRibbonIcon);
				let temporarilyEnabled = false;
				let hasRibbon = false;
				try {
					if (!origShowRibbon && !origShowGraphRibbon && p?.settings?.misc) {
						p.settings.misc.showRibbonIcon = true;
						p.updateRibbonIcon?.();
						temporarilyEnabled = true;
						await new Promise((r) => setTimeout(r, 100));
					}
					hasRibbon = !!document.querySelector('.side-dock-ribbon-action[aria-label*="Lumina"]');
				} finally {
					if (temporarilyEnabled && p?.settings?.misc) {
						p.settings.misc.showRibbonIcon = origShowRibbon;
						p.updateRibbonIcon?.();
					}
				}
				return {
					loaded: !!p,
					manifestVersion: app.plugins.manifests['lumina']?.version,
					vaultName: app.vault.getName(),
					temporarilyEnabled,
					hasRibbon
				};
			})()`);

			reporter.record('Plugin Loaded & Version Match', info.loaded && info.manifestVersion === localManifest.version, `Version: ${info.manifestVersion}`, Date.now() - t0);
			reporter.record('Ribbon Icon Present', info.hasRibbon, `Vault: ${info.vaultName}${info.temporarilyEnabled ? ' (temp enabled)' : ''}`, Date.now() - t0);
		} catch (err) {
			reporter.record('Plugin Loaded & Version Match', false, err.message, Date.now() - t0);
			reporter.record('Ribbon Icon Present', false, err.message, Date.now() - t0);
		}

		// Verify Core Feature Managers
		const tManagers = Date.now();
		try {
			const managers = await client.evaluate(`(() => {
				const p = app.plugins.plugins['lumina'];
				return {
					hasCanvas: !!p?.canvasManager,
					hasEvents: !!p?.eventManager,
					hasCommands: !!p?.commandManager,
					hasSettings: !!p?.settingsManager
				};
			})()`);

			reporter.record(
				'Core Feature Managers Initialized',
				managers.hasCanvas && managers.hasEvents && managers.hasCommands && managers.hasSettings,
				`Canvas: ${managers.hasCanvas}, Events: ${managers.hasEvents}, Commands: ${managers.hasCommands}, Settings: ${managers.hasSettings}`,
				Date.now() - tManagers
			);
		} catch (err) {
			reporter.record('Core Feature Managers Initialized', false, err.message, Date.now() - tManagers);
		}

		// Verify Dynamic Plugin Reload & Re-initialization
		const tReload = Date.now();
		try {
			const reloadResult = await client.evaluate(`(async () => {
				if (app.plugins.enabledPlugins.has('lumina')) {
					await app.plugins.disablePlugin('lumina');
					await new Promise(r => setTimeout(r, 200));
					const unloaded = !app.plugins.plugins['lumina'];
					if (window.require && window.require.cache) {
						for (const k of Object.keys(window.require.cache)) {
							if (k.includes('obsidian-lumina') || k.includes('plugins/lumina')) {
								delete window.require.cache[k];
							}
						}
					}
					await app.plugins.enablePlugin('lumina');
					await new Promise(r => setTimeout(r, 500));
					const p = app.plugins.plugins['lumina'];
					const reloaded = !!p && !!p.commandManager && !!p.mcpManager;
					return { success: unloaded && reloaded, unloaded, reloaded };
				}
				return { success: false, reason: 'plugin not enabled' };
			})()`);

			reporter.record(
				'Plugin Reload & Lifecycle Cycle',
				reloadResult.success,
				`Clean unload: ${reloadResult.unloaded}, Re-enable: ${reloadResult.reloaded}`,
				Date.now() - tReload
			);
		} catch (err) {
			reporter.record('Plugin Reload & Lifecycle Cycle', false, err.message, Date.now() - tReload);
		}

		const t1 = Date.now();
		try {
			const cmds = await client.evaluate(`(() => {
				const expected = [
					'lumina:open-chat',
					'lumina:open-devlog',
					'lumina:open-graph-view',
					'lumina:reindex-vault',
					'lumina:clear-index',
					'lumina:strip-frontmatter-metadata',
					'lumina:auto-link-current-note',
					'lumina:visualize-canvas-current-note',
					'lumina:restore-note-backup',
					'lumina:open-inline-prompt-bar',
					'lumina:qa-summarize',
					'lumina:qa-translate',
					'lumina:qa-explain'
				];
				const registered = Object.keys(app.commands.commands);
				const missing = expected.filter(id => !registered.includes(id));
				return { missing, totalLuminaCommands: registered.filter(id => id.startsWith('lumina')).length };
			})()`);

			reporter.record('Registered Commands', cmds.missing.length === 0, cmds.missing.length === 0 ? `Total Lumina commands: ${cmds.totalLuminaCommands}` : `Missing: ${cmds.missing.join(', ')}`, Date.now() - t1);
		} catch (err) {
			reporter.record('Registered Commands', false, err.message, Date.now() - t1);
		}

		const t2 = Date.now();
		try {
			const views = await client.evaluate(`(() => {
				const expected = ['lumina-chat', 'lumina-debug-panel', 'lumina-graph'];
				const reg = Object.keys(app.viewRegistry.viewByType);
				const missing = expected.filter(id => !reg.includes(id));
				return { missing, registered: reg.filter(id => id.includes('lumina')) };
			})()`);

			reporter.record('Registered View Types', views.missing.length === 0, `Views: ${views.registered.join(', ')}`, Date.now() - t2);
		} catch (err) {
			reporter.record('Registered View Types', false, err.message, Date.now() - t2);
		}
	}

	// ─── SUITE 1.5: Empty Workspace Resilience (Edge Cases) ──────────────────
	reporter.startSuite('Empty Workspace Resilience (Edge Cases)');
	try {
		const tEmptyAll = Date.now();
		const emptyResilience = await client.evaluate(`(async () => {
			// 1. Close ALL markdown leaves
			app.workspace.getLeavesOfType('markdown').forEach(l => l.detach());
			await new Promise(r => setTimeout(r, 100));
			
			// 2. Open all UI panels that might depend on activeFile
			const registered = Object.keys(app.viewRegistry.viewByType);
			const cmdPairs = [
				['lumina-chat', 'lumina:open-chat'],
				['lumina-graph', 'lumina:open-graph-view'],
				['lumina-debug-panel', 'lumina:open-devlog'],
				['lumina-split-chat', 'lumina:open-split-chat'],
				['lumina-batch-studio', 'lumina:open-batch-studio'],
				['lumina-vault-health', 'lumina:open-vault-health'],
				['lumina-source-capture', 'lumina:open-source-capture'],
				['lumina-deep-research', 'lumina:open-deep-research'],
				['lumina-daily-hub', 'lumina:open-daily-hub'],
				['lumina-voice-studio', 'lumina:open-voice-studio'],
			].filter(([viewType]) => registered.includes(viewType));

			for (const [, cmdId] of cmdPairs) {
				app.commands.executeCommandById(cmdId);
			}
			
			await new Promise(r => setTimeout(r, 800)); // Wait for all to mount

			const mounted = cmdPairs.every(([viewType]) => app.workspace.getLeavesOfType(viewType).length > 0);
			
			// Cleanup for next suite
			for (const [viewType] of cmdPairs) {
				app.workspace.getLeavesOfType(viewType).forEach(l => l.detach());
			}
			await new Promise(r => setTimeout(r, 200));

			return { success: mounted, checkedViews: cmdPairs.map(([v]) => v) };
		})()`);

		reporter.record(
			'Mount All Views on Empty Workspace without Crash',
			emptyResilience.success,
			`Rendered safely with null activeFile: ${(emptyResilience.checkedViews || []).join(', ')}`,
			Date.now() - tEmptyAll
		);
	} catch (err) {
		reporter.record('Mount All Views on Empty Workspace without Crash', false, err.message, 0);
	}

	// ─── SUITE 2: Chat View (Physical Mouse Click & Typing Simulation) ───────
	reporter.startSuite('Chat View (Physical Mouse & Keyboard Interaction)');
	try {
		// 1. Ensure any previous chat leaf is detached
		await client.evaluate(`(() => {
			const leaves = app.workspace.getLeavesOfType('lumina-chat');
			leaves.forEach(l => l.detach());
		})()`);
		await sleep(300);

		// 2. Physical Mouse Click on Ribbon Icon
		const t0 = Date.now();
		let tempEnabledChatRibbon = false;
		try {
			// 사용자 설정에서 채팅 리본 아이콘이 꺼져 있으면 테스트 동안만 임시 활성화
			tempEnabledChatRibbon = await client.evaluate(`(async () => {
				const p = app.plugins.plugins['lumina'];
				if (p?.settings?.misc && !p.settings.misc.showRibbonIcon) {
					p.settings.misc.showRibbonIcon = true;
					p.updateRibbonIcon?.();
					await new Promise((r) => setTimeout(r, 100));
					return true;
				}
				return false;
			})()`);

			// plugin.ribbonEl을 우선 타겟팅해 Graph 등 다른 Lumina 리본 아이콘 오클릭 방지
			const chatRibbonFinderExpr = `(() => {
				const p = app.plugins.plugins['lumina'];
				if (p?.ribbonEl && p.ribbonEl.isConnected) return p.ribbonEl;
				return document.querySelector('.side-dock-ribbon-action[aria-label*="Lumina Chat"], .side-dock-ribbon-action[aria-label*="Lumina"]');
			})()`;

			const waitForChatLeaf = async (timeoutMs) => {
				const deadline = Date.now() + timeoutMs;
				while (Date.now() < deadline) {
					const created = await client.evaluate(`app.workspace.getLeavesOfType('lumina-chat').length > 0`);
					if (created) return true;
					await sleep(100);
				}
				return false;
			};

			const waitForChatTextarea = async (timeoutMs) => {
				const deadline = Date.now() + timeoutMs;
				while (Date.now() < deadline) {
					const mounted = await client.evaluate(`!!document.querySelector('.lumina-chat-view textarea')`);
					if (mounted) return true;
					await sleep(100);
				}
				return false;
			};

			await dismissObsidianNotices(client);

			let clickedCoords = null;
			let leafCreated = false;
			let attempts = 0;

			// 1차 물리 클릭 후 창 포커스 흡수·드래그 간섭 등으로 유실된 경우 1회만 순수 물리 클릭 재시도
			for (let attempt = 1; attempt <= 2; attempt++) {
				attempts = attempt;
				clickedCoords = await physicalClickByFinder(
					client,
					input,
					chatRibbonFinderExpr,
					'Lumina Chat ribbon button',
				);
				leafCreated = await waitForChatLeaf(1500);
				if (leafCreated) break;
				await sleep(150);
			}

			const textareaMounted = leafCreated ? await waitForChatTextarea(1500) : false;

			let details;
			if (leafCreated) {
				details = `Clicked at (${clickedCoords.x.toFixed(1)}, ${clickedCoords.y.toFixed(1)}) -> chat leaf opened (attempts: ${attempts}, textareaMounted: ${textareaMounted})`;
			} else {
				const diag = await client.evaluate(`((x, y) => {
					const p = app.plugins.plugins['lumina'];
					const topEl = document.elementFromPoint(x, y);
					return {
						ribbonLabel: p?.ribbonEl?.getAttribute?.('aria-label') ?? null,
						ribbonConnected: Boolean(p?.ribbonEl?.isConnected),
						topEl: topEl ? (topEl.tagName.toLowerCase() + (topEl.className ? '.' + String(topEl.className).trim().split(/\\s+/).slice(0, 2).join('.') : '')) : null,
						hasFocus: document.hasFocus(),
						modals: document.querySelectorAll('.modal-container').length,
						rightSplitCollapsed: Boolean(app.workspace.rightSplit?.collapsed),
					};
				})(${clickedCoords.x}, ${clickedCoords.y})`);
				details = `Clicked at (${clickedCoords.x.toFixed(1)}, ${clickedCoords.y.toFixed(1)}) -> chat leaf NOT opened after ${attempts} attempts (label=${diag.ribbonLabel}, connected=${diag.ribbonConnected}, topEl=${diag.topEl}, focus=${diag.hasFocus}, modals=${diag.modals}, rightCollapsed=${diag.rightSplitCollapsed})`;
			}

			reporter.record(
				'Physical Mouse Click on Ribbon Icon',
				leafCreated && textareaMounted,
				details,
				Date.now() - t0
			);
		} catch (err) {
			reporter.record('Physical Mouse Click on Ribbon Icon', false, err.message, Date.now() - t0);
		} finally {
			if (tempEnabledChatRibbon) {
				await client.evaluate(`(() => {
					const p = app.plugins.plugins['lumina'];
					if (p?.settings?.misc) {
						p.settings.misc.showRibbonIcon = false;
						p.updateRibbonIcon?.();
					}
				})()`).catch(() => {});
			}
		}

		// 3. Physical Click and Typing into Chat Input Textarea
		const t1 = Date.now();
		try {
			const textareaSelector = '.lumina-chat-view textarea';
			const testMessage = '안녕하세요! Lumina 플러그인 실제 마우스/키보드 E2E 테스트입니다.';

			await input.type(textareaSelector, testMessage);
			await sleep(200);

			const currentVal = await client.evaluate(`document.querySelector('.lumina-chat-view textarea')?.value || ''`);
			const typedMatch = currentVal.includes('Lumina');

			reporter.record(
				'Physical Textarea Focus & Keyboard Typing',
				typedMatch,
				`Typed length: ${currentVal.length} chars ("${currentVal.slice(0, 30)}...")`,
				Date.now() - t1
			);
		} catch (err) {
			reporter.record('Physical Textarea Focus & Keyboard Typing', false, err.message, Date.now() - t1);
		}

		// 4. Physical Tab Switching via Mouse Clicks
		const t2 = Date.now();
		try {
			// Click Smart Discovery Tab (2nd button)
			await input.click('.lumina-sidebar__tab:nth-child(2)');
			await sleep(300);

			const discoveryStatus = await client.evaluate(`(() => {
				const tabs = document.querySelectorAll('.lumina-sidebar__tab');
				const isTabActive = tabs[1]?.classList.contains('is-active');
				const hasDiscovery = !!document.querySelector('.lumina-discovery');
				return { isTabActive, hasDiscovery };
			})()`);

			// Click AI Chat Tab back (1st button)
			await input.click('.lumina-sidebar__tab:nth-child(1)');
			await sleep(300);

			const chatStatus = await client.evaluate(`(() => {
				const tabs = document.querySelectorAll('.lumina-sidebar__tab');
				const isTabActive = tabs[0]?.classList.contains('is-active');
				const hasChatTextarea = !!document.querySelector('.lumina-chat-view textarea');
				return { isTabActive, hasChatTextarea };
			})()`);

			reporter.record(
				'Physical Tab Click & Navigation',
				discoveryStatus.isTabActive && discoveryStatus.hasDiscovery && chatStatus.isTabActive && chatStatus.hasChatTextarea,
				`Switched to Discovery (active: ${discoveryStatus.isTabActive}, mounted: ${discoveryStatus.hasDiscovery}) -> Switched back to Chat (active: ${chatStatus.isTabActive}, mounted: ${chatStatus.hasChatTextarea})`,
				Date.now() - t2
			);
		} catch (err) {
			reporter.record('Physical Tab Click & Navigation', false, err.message, Date.now() - t2);
		}

		// 5. Chat Controls Readiness Check
		const t3 = Date.now();
		try {
			const controls = await client.evaluate(`(() => {
				const chatView = document.querySelector('.lumina-chat-view');
				return {
					hasSendBtn: !!chatView?.querySelector('.lumina-chat__send-btn'),
					hasToolbar: !!chatView?.querySelector('.lumina-chat__toolbar, .lumina-chat__input-container'),
					hasModelSelector: !!chatView?.querySelector('.lumina-model-selector__trigger')
				};
			})()`);

			reporter.record(
				'Chat Controls & UI Components Mounted',
				controls.hasSendBtn && controls.hasToolbar && controls.hasModelSelector,
				`Send button: ${controls.hasSendBtn}, Toolbar: ${controls.hasToolbar}, ModelSelector: ${controls.hasModelSelector}`,
				Date.now() - t3
			);
		} catch (err) {
			reporter.record('Chat Controls & UI Components Mounted', false, err.message, Date.now() - t3);
		}

		// 6. Chat History List Toggle & Back Navigation
		const tHistory = Date.now();
		try {
			// 헤더의 히스토리 버튼을 물리 클릭으로 눌러 실제 마우스/z-index 경로 검증 (DOM .click() 폴백 제거)
			const historyBtnSelector = '.lumina-chat__header .lumina-chat__icon-btn:has(svg.lucide-history)';
			await dismissObsidianNotices(client);
			await physicalClickWithOcclusion(client, input, historyBtnSelector);
			await sleep(300);

			const historyMounted = await client.evaluate(`(() => {
				return !!document.querySelector('.lumina-history');
			})()`);

			if (!historyMounted) {
				throw new Error('Chat history view failed to mount via physical click');
			}

			// 히스토리 헤더 뒤로가기 버튼도 물리 클릭으로 검증
			await dismissObsidianNotices(client);
			await physicalClickWithOcclusion(client, input, '.lumina-history__header-title button');
			await sleep(300);

			const historyClosed = await client.evaluate(`(() => {
				const historyEl = document.querySelector('.lumina-history');
				const textareaEl = document.querySelector('.lumina-chat-view textarea');
				return !historyEl && !!textareaEl;
			})()`);

			reporter.record(
				'Chat History Toggle & Back Navigation',
				historyMounted && historyClosed,
				`History mounted: ${historyMounted}, Closed & Textarea restored: ${historyClosed}`,
				Date.now() - tHistory
			);
		} catch (err) {
			reporter.record('Chat History Toggle & Back Navigation', false, err.message, Date.now() - tHistory);
		}
	} finally {
		// Teardown: close leaves
		await client.evaluate(`(() => {
			const leaves = app.workspace.getLeavesOfType('lumina-chat');
			leaves.forEach(l => l.detach());
		})()`);
		await sleep(200);
	}

	// ─── SUITE: Chat Context & Attachment Interactions ──────────────────────
	reporter.startSuite('Chat Context & Attachment Interactions');
	try {
		// Ensure chat view is open
		await client.evaluate(`app.commands.executeCommandById('lumina:open-chat')`);
		await sleep(500);

		// 1. Context Selector Popup & Attachment Lifecycle
		const tAttach = Date.now();
		try {
			// 툴바 @ 버튼을 물리 클릭해 컨텍스트 팝업 오픈 검증 (textarea @ 주입 폴백 제거)
			await dismissObsidianNotices(client);
			await physicalClickWithOcclusion(client, input, '.lumina-chat__toolbar-btn:has(svg.lumina-at-sign)');
			await sleep(400);

			const popupMounted = await client.evaluate(`(() => {
				return !!document.querySelector('.lumina-popup-selector');
			})()`);

			// Select first category / item inside popup
			let chipAdded = false;
			if (popupMounted) {
				await client.evaluate(`(() => {
					const firstItem = document.querySelector('.lumina-popup-selector .lumina-popup-selector__item');
					firstItem?.click();
				})()`);
				await sleep(400);

				// If it entered a category (e.g. Files), click first file item inside category
				const stillInPopup = await client.evaluate(`!!document.querySelector('.lumina-popup-selector')`);
				if (stillInPopup) {
					await client.evaluate(`(() => {
						const subItem = document.querySelector('.lumina-popup-selector .lumina-popup-selector__item');
						subItem?.click();
					})()`);
					await sleep(400);
				}

				chipAdded = await client.evaluate(`(() => {
					const chips = document.querySelectorAll('.lumina-chat__attachment-chip');
					return chips.length > 0;
				})()`);
			}

			// Remove attachment chip
			let chipRemoved = false;
			if (chipAdded) {
				await client.evaluate(`(() => {
					const removeBtn = document.querySelector('.lumina-chat__attachment-chip .lumina-chat__attachment-remove');
					removeBtn?.click();
				})()`);
				await sleep(300);

				chipRemoved = await client.evaluate(`(() => {
					return document.querySelectorAll('.lumina-chat__attachment-chip').length === 0;
				})()`);
			}

			reporter.record(
				'Context Selector & Attachment Chip Lifecycle',
				popupMounted && chipAdded && chipRemoved,
				`Popup: ${popupMounted}, Chip Added: ${chipAdded}, Chip Removed: ${chipRemoved}`,
				Date.now() - tAttach
			);
		} catch (err) {
			reporter.record('Context Selector & Attachment Chip Lifecycle', false, err.message, Date.now() - tAttach);
		}

		// 2. Active Note Context Toggle & Token Estimation Badge
		const tActiveNote = Date.now();
		try {
			const toggleResult = await client.evaluate(`(async () => {
				const badges = Array.from(document.querySelectorAll('.lumina-chat__context-badge'));
				if (badges.length === 0) return { success: false, reason: 'Badge not found' };
				// Active Note 토글 배지는 툴바 우측 마지막 .lumina-chat__context-badge
				const noteBadge = badges[badges.length - 1];
				const ta = document.querySelector('.lumina-chat-view textarea');
				const prevValue = ta ? ta.value : '';
				const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value')?.set;

				const setTextarea = (val) => {
					if (!ta) return;
					if (setter) setter.call(ta, val);
					else ta.value = val;
					ta.dispatchEvent(new Event('input', { bubbles: true }));
				};

				const getBadgeState = (el) => ({
					isActive: el.classList.contains('is-active'),
					isUnavailable: el.classList.contains('is-unavailable'),
					label: (el.textContent || '').trim(),
					ariaLabel: el.getAttribute('aria-label') || '',
				});

				try {
					// estimatedInputTokens > 0 상태로 만들어 실제 토큰 추정 배지(.lumina-chat__token-stats) 렌더링 검증
					if (ta && !prevValue.trim()) {
						setTextarea('Lumina E2E token estimation check sentence.');
						await new Promise(r => setTimeout(r, 150));
					}

					const before = getBadgeState(noteBadge);
					noteBadge.click();
					await new Promise(r => setTimeout(r, 120));
					const after = getBadgeState(noteBadge);
					const tokenStatsEl = document.querySelector('.lumina-chat__token-stats');
					const tokenText = (tokenStatsEl?.textContent || '').trim();
					const hasTokenBadge = Boolean(tokenStatsEl) && /\\d/.test(tokenText);
					// toggle back to original
					noteBadge.click();
					await new Promise(r => setTimeout(r, 100));

					const stateChanged =
						before.isActive !== after.isActive ||
						before.isUnavailable !== after.isUnavailable ||
						before.label !== after.label ||
						before.ariaLabel !== after.ariaLabel;

					return {
						success: stateChanged && hasTokenBadge,
						stateChanged,
						initialActive: before.isActive,
						toggledActive: after.isActive,
						beforeLabel: before.label,
						afterLabel: after.label,
						hasTokenBadge,
						tokenText,
					};
				} finally {
					if (ta && ta.value !== prevValue) {
						setTextarea(prevValue);
						await new Promise(r => setTimeout(r, 80));
					}
				}
			})()`);

			reporter.record(
				'Active Note Context Toggle & Token Badge',
				toggleResult.success,
				`Toggled: ${toggleResult.initialActive} (${toggleResult.beforeLabel}) -> ${toggleResult.toggledActive} (${toggleResult.afterLabel}), Token badge: ${toggleResult.hasTokenBadge} (${toggleResult.tokenText || 'none'})`,
				Date.now() - tActiveNote
			);
		} catch (err) {
			reporter.record('Active Note Context Toggle & Token Badge', false, err.message, Date.now() - tActiveNote);
		}

		// 3. Drag & Drop Visual State and Internal Obsidian Note Drop
		const tDrop = Date.now();
		try {
			const dropResult = await client.evaluate(`(async () => {
				const area = document.querySelector('.lumina-chat__input-area');
				if (!area) return { success: false, reason: 'Input area not found' };

				// 1) Test dragenter -> wait for Svelte 5 DOM flush -> check .is-dragover
				area.dispatchEvent(new DragEvent('dragenter', { bubbles: true, cancelable: true }));
				await new Promise(r => setTimeout(r, 100));
				const hasDragOver = area.classList.contains('is-dragover');

				// 2) Test dragleave -> wait for Svelte 5 DOM flush -> check removed .is-dragover
				area.dispatchEvent(new DragEvent('dragleave', { bubbles: true, cancelable: true }));
				await new Promise(r => setTimeout(r, 100));
				const dragOverRemoved = !area.classList.contains('is-dragover');

				// 3) Test native Obsidian note drop
				const files = app.vault.getMarkdownFiles();
				if (files.length === 0) return { success: false, reason: 'No markdown files in vault' };
				const targetNote = files.find(f => app.metadataCache.getFirstLinkpathDest(f.basename, '')?.path === f.path) || files[0];

				const dropEvent = new DragEvent('drop', { bubbles: true, cancelable: true });
				Object.defineProperty(dropEvent, 'dataTransfer', {
					value: {
						files: [],
						getData: (format) => format === 'text/plain' ? '[[' + targetNote.basename + ']]' : '',
					}
				});
				area.dispatchEvent(dropEvent);
				await new Promise(r => setTimeout(r, 400));

				const chips = document.querySelectorAll('.lumina-chat__attachment-chip');
				const chipMounted = chips.length > 0;
				const chipName = document.querySelector('.lumina-chat__attachment-name')?.textContent || '';

				// 4) Test click attachment chip to open note in editor
				const chip = document.querySelector('.lumina-chat__attachment-chip');
				chip?.click();
				await new Promise(r => setTimeout(r, 400));
				const activeFileOpened = app.workspace.getActiveFile()?.path === targetNote.path;

				// Cleanup chip
				document.querySelector('.lumina-chat__attachment-remove')?.click();
				await new Promise(r => setTimeout(r, 200));

				return {
					success: hasDragOver && dragOverRemoved && chipMounted && activeFileOpened,
					hasDragOver,
					dragOverRemoved,
					chipMounted,
					activeFileOpened,
					chipName: chipName.trim()
				};
			})()`);

			reporter.record(
				'Drag & Drop Dragover Feedback & Native Note Drop & Click-to-Open',
				dropResult.success,
				`Dragover: ${dropResult.hasDragOver}, Note: "${dropResult.chipName}", Click-to-Open: ${dropResult.activeFileOpened}`,
				Date.now() - tDrop
			);
		} catch (err) {
			reporter.record('Drag & Drop Dragover Feedback & Native Note Drop', false, err.message, Date.now() - tDrop);
		}

		// 4. Pasted Image Attachment & Vault Auto-Save
		const tPaste = Date.now();
		try {
			const pasteResult = await client.evaluate(`(async () => {
				const inputArea = document.querySelector('.lumina-chat__input-area');
				if (!inputArea) return { success: false, reason: 'Input area not found' };

				// 기존 사용자 이미지 파일을 보호하기 위해 붙여넣기 전 파일 목록을 스냅샷
				const beforePaths = new Set(app.vault.getFiles().map(f => f.path));

				const pngBytes = new Uint8Array([
					137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82,
					0, 0, 0, 1, 0, 0, 0, 1, 8, 6, 0, 0, 0, 31, 21, 196,
					137, 0, 0, 0, 10, 73, 68, 65, 84, 120, 156, 99, 0, 1, 0, 0,
					5, 0, 1, 13, 10, 45, 180, 0, 0, 0, 0, 73, 69, 78, 68,
					174, 66, 96, 130
				]);
				const testFile = new File([pngBytes], 'Pasted_Image_E2E_Test.png', { type: 'image/png' });

				const pasteEvent = new Event('paste', { bubbles: true, cancelable: true });
				Object.defineProperty(pasteEvent, 'clipboardData', {
					value: {
						files: [testFile],
						items: [
							{
								kind: 'file',
								type: 'image/png',
								getAsFile: () => testFile
							}
						],
						getData: (format) => ''
					}
				});

				let createdImage = null;
				try {
					inputArea.dispatchEvent(pasteEvent);
					await new Promise(r => setTimeout(r, 600));

					const chips = Array.from(document.querySelectorAll('.lumina-chat__attachment-chip'));
					const chipMounted = chips.some(c => c.textContent.includes('Pasted_image_') || c.textContent.includes('Pasted_Image') || c.textContent.includes('Pasted image'));

					const vaultFiles = app.vault.getFiles();
					createdImage = vaultFiles.find(f => !beforePaths.has(f.path) && f.extension === 'png') || null;
					const vaultFileCreated = !!createdImage;

					// Cleanup chip
					document.querySelector('.lumina-chat__attachment-remove')?.click();
					await new Promise(r => setTimeout(r, 200));

					return {
						success: chipMounted && vaultFileCreated,
						chipMounted,
						vaultFileCreated,
						createdPath: createdImage?.path || ''
					};
				} finally {
					// 새로 생성된 테스트 이미지 파일만 안전하게 삭제
					const targetToDelete = createdImage || app.vault.getFiles().find(f => !beforePaths.has(f.path) && f.extension === 'png');
					if (targetToDelete) {
						try { await app.vault.delete(targetToDelete, true); } catch {}
					}
				}
			})()`);

			reporter.record(
				'Pasted Image Attachment to Vault & Input Chip Lifecycle',
				pasteResult.success,
				`Chip Mounted: ${pasteResult.chipMounted}, Vault File Created: ${pasteResult.vaultFileCreated} (${pasteResult.createdPath})`,
				Date.now() - tPaste
			);
		} catch (err) {
			reporter.record('Pasted Image Attachment to Vault & Input Chip Lifecycle', false, err.message, Date.now() - tPaste);
		}

		// 5. Chat History Session Persistence & Attachment Restore Click-to-Open
		const tHistoryRestore = Date.now();
		try {
			const historyResult = await client.evaluate(`(async () => {
				const cleanSeg = (s) => (s || '').trim().replace(/\\\\/g, '/').replace(/^\\/+|\\/+$/g, '');
				const ensureFolder = async (folderPath) => {
					let cur = '';
					for (const seg of folderPath.split('/').filter(Boolean)) {
						cur = cur ? cur + '/' + seg : seg;
						if (!app.vault.getAbstractFileByPath(cur)) {
							await app.vault.createFolder(cur);
						}
					}
				};

				const lumina = app.plugins.plugins['lumina'];
				const rootHistoryDir = cleanSeg(lumina.settings.chat.historyPath) || 'chatHistory';
				const projSettings = lumina.settings.projects;
				const activeProj = projSettings?.list?.find(p => p.id === projSettings?.activeProjectId);
				const subFolder = cleanSeg(activeProj?.historySubfolder);
				const historyDir = subFolder ? rootHistoryDir + '/' + subFolder : rootHistoryDir;

				const files = app.vault.getMarkdownFiles().filter(f => !f.path.startsWith(rootHistoryDir + '/') && !f.path.startsWith('LuminaExports') && !f.path.startsWith('Lumina Exports'));
				if (files.length === 0) return { success: false, chipMounted: false, chipText: '', fileOpened: false, targetPath: 'No markdown files in vault' };
				const targetNote = files.find(f => app.metadataCache.getFirstLinkpathDest(f.basename, '')?.path === f.path) || files[0];

				await ensureFolder(historyDir);

				const testSessionId = 'e2e-restore-test-' + Date.now();
				const sessionData = {
					id: testSessionId,
					title: 'E2E Attachment History Test',
					createdAt: Date.now(),
					updatedAt: Date.now(),
					providerId: 'google',
					modelId: 'gemini-2.5-flash',
					messages: [
						{
							id: 'msg-user-1',
							role: 'user',
							content: '노트 첨부파일을 확인합니다.',
							timestamp: Date.now(),
							attachments: [
								{
									type: 'external_file',
									path: '',
									name: targetNote.basename
								}
							]
						},
						{
							id: 'msg-asst-1',
							role: 'assistant',
							content: '노트 확인이 완료되었습니다.',
							timestamp: Date.now() + 1000,
							isStreaming: false
						}
					]
				};

				const jsonStr = JSON.stringify(sessionData);
				const b64 = btoa(unescape(encodeURIComponent(jsonStr)));
				const mdContent = [
					'---',
					'id: ' + testSessionId,
					'title: "E2E Attachment History Test"',
					'created: ' + new Date().toISOString(),
					'updated: ' + new Date().toISOString(),
					'---',
					'',
					'**👤 You**',
					'',
					'노트 첨부파일을 확인합니다.',
					'',
					'---',
					'',
					'**✦ Lumina**',
					'',
					'노트 확인이 완료되었습니다.',
					'',
					'<!-- LUMINA_HISTORY_DATA_V2: ' + b64 + ' -->'
				].join('\\n');

				const filePath = historyDir + '/__e2e_history_test__.md';
				const existing = app.vault.getAbstractFileByPath(filePath);
				if (existing) await app.vault.delete(existing, true);
				await app.vault.create(filePath, mdContent);

				try {
					// Open history view if not already open
					if (!document.querySelector('.lumina-history')) {
						const histBtn = document.querySelector('.lumina-chat__header .lumina-chat__icon-btn:has(svg.lucide-history)');
						histBtn?.click();
						await new Promise(r => setTimeout(r, 400));
					}

					// Click refresh button in history header
					const refreshBtn = document.querySelector('.lumina-history__header > button.lumina-history__icon-btn');
					refreshBtn?.click();
					await new Promise(r => setTimeout(r, 500));

					// Find test session item
					const items = Array.from(document.querySelectorAll('.lumina-history__item'));
					const targetItem = items.find(el => el.textContent.includes('E2E Attachment History Test'));
					if (!targetItem) {
						return {
							success: false,
							chipMounted: false,
							chipText: '',
							fileOpened: false,
							targetPath: 'History item not rendered in ' + historyDir
						};
					}

					// Click history item to restore session
					targetItem.click();
					await new Promise(r => setTimeout(r, 600));

					// Verify message bubble attachment chip rendered
					const messageChips = document.querySelectorAll('.lumina-message__attachment-chip');
					const chipMounted = messageChips.length > 0;
					const chipText = messageChips[0]?.textContent?.trim() || '';

					// 이전 테스트에서 이미 targetNote가 열려 있어 가짜 통과하는 것을 방지
					app.workspace.getLeavesOfType('markdown').forEach(l => l.detach());
					await new Promise(r => setTimeout(r, 150));
					const closedBeforeClick = app.workspace.getActiveFile()?.path !== targetNote.path;

					// Click attachment chip in message bubble (testing linkpath fallback for path: "")
					messageChips[0]?.click();
					await new Promise(r => setTimeout(r, 600));

					const activeAfter = app.workspace.getActiveFile()?.path;
					const fileOpened = closedBeforeClick && activeAfter === targetNote.path;

					return {
						success: chipMounted && fileOpened,
						chipMounted,
						chipText,
						fileOpened,
						targetPath: targetNote.path
					};
				} finally {
					const f = app.vault.getAbstractFileByPath(filePath);
					if (f) await app.vault.delete(f, true);
					if (document.querySelector('.lumina-history')) {
						document.querySelector('.lumina-history__header-title button')?.click();
						await new Promise(r => setTimeout(r, 200));
					}
				}
			})()`);

			reporter.record(
				'Chat History Session Restore & Bubble Attachment Fallback Click',
				historyResult.success,
				`Chip Restored: ${historyResult.chipMounted} ("${historyResult.chipText}"), Click-to-Open: ${historyResult.fileOpened} (${historyResult.targetPath})`,
				Date.now() - tHistoryRestore
			);
		} catch (err) {
			reporter.record('Chat History Session Restore & Bubble Attachment Fallback Click', false, err.message, Date.now() - tHistoryRestore);
		}

		// 6. Chat Bubble Document Link & Wikilink Click-to-Open
		const tDocLink = Date.now();
		try {
			const linkResult = await client.evaluate(`(async () => {
				const cleanSeg = (s) => (s || '').trim().replace(/\\\\/g, '/').replace(/^\\/+|\\/+$/g, '');
				const ensureFolder = async (folderPath) => {
					let cur = '';
					for (const seg of folderPath.split('/').filter(Boolean)) {
						cur = cur ? cur + '/' + seg : seg;
						if (!app.vault.getAbstractFileByPath(cur)) {
							await app.vault.createFolder(cur);
						}
					}
				};

				const lumina = app.plugins.plugins['lumina'];
				const rootHistoryDir = cleanSeg(lumina.settings.chat.historyPath) || 'chatHistory';
				const projSettings = lumina.settings.projects;
				const activeProj = projSettings?.list?.find(p => p.id === projSettings?.activeProjectId);
				const subFolder = cleanSeg(activeProj?.historySubfolder);
				const historyDir = subFolder ? rootHistoryDir + '/' + subFolder : rootHistoryDir;

				const files = app.vault.getMarkdownFiles().filter(f => !f.path.startsWith(rootHistoryDir + '/') && !f.path.startsWith('chatHistory') && !f.path.startsWith('LuminaExports') && !f.path.startsWith('Lumina Exports'));
				if (files.length === 0) return { success: false, targetPath: 'No markdown files', openedPath: '', linksFound: 0 };
				const targetNote = files.find(f => app.metadataCache.getFirstLinkpathDest(f.basename, '')?.path === f.path) || files[0];

				await ensureFolder(historyDir);

				const testSessionId = 'e2e-link-test-' + Date.now();
				const basePath = app.vault.adapter.basePath;
				const fileUrl = 'file://' + basePath + '/' + encodeURI(targetNote.path);

				const sessionData = {
					id: testSessionId,
					title: 'E2E Document Link Test',
					createdAt: Date.now(),
					updatedAt: Date.now(),
					providerId: 'google',
					modelId: 'gemini-2.5-flash',
					messages: [
						{
							id: 'link-msg-1',
							role: 'user',
							content: '문서 링크 열기 테스트',
							timestamp: Date.now()
						},
						{
							id: 'link-msg-2',
							role: 'assistant',
							content: '참고 문서: [[' + targetNote.basename + ']] 및 [직접 링크](' + fileUrl + ')',
							timestamp: Date.now() + 100,
							isStreaming: false
						}
					]
				};

				const jsonStr = JSON.stringify(sessionData);
				const b64 = btoa(unescape(encodeURIComponent(jsonStr)));
				const mdContent = [
					'---',
					'id: ' + testSessionId,
					'title: "E2E Document Link Test"',
					'created: ' + new Date().toISOString(),
					'updated: ' + new Date().toISOString(),
					'---',
					'',
					'**👤 You**',
					'',
					'문서 링크 열기 테스트',
					'',
					'---',
					'',
					'**✦ Lumina**',
					'',
					'참고 문서: [[' + targetNote.basename + ']] 및 [직접 링크](' + fileUrl + ')',
					'',
					'<!-- LUMINA_HISTORY_DATA_V2: ' + b64 + ' -->'
				].join('\\n');

				const filePath = historyDir + '/' + testSessionId + '.md';
				await app.vault.create(filePath, mdContent);

				try {
					if (!document.querySelector('.lumina-history')) {
						const histBtn = document.querySelector('.lumina-chat__header .lumina-chat__icon-btn:has(svg.lucide-history)');
						histBtn?.click();
						await new Promise(r => setTimeout(r, 400));
					}

					const refreshBtn = document.querySelector('.lumina-history__header > button.lumina-history__icon-btn');
					refreshBtn?.click();
					await new Promise(r => setTimeout(r, 500));

					const items = Array.from(document.querySelectorAll('.lumina-history__item'));
					const targetItem = items.find(el => el.textContent.includes('E2E Document Link Test'));
					if (!targetItem) return { success: false, targetPath: 'History item not rendered in ' + historyDir, openedPath: '', linksFound: 0 };

					targetItem.click();
					await new Promise(r => setTimeout(r, 600));

					const messageEls = document.querySelectorAll('.lumina-message__content');
					const lastMsg = messageEls[messageEls.length - 1];
					const links = Array.from(lastMsg?.querySelectorAll('a') || []);

					if (links.length === 0) return { success: false, targetPath: targetNote.path, openedPath: 'No links rendered', linksFound: 0 };

					// 이전 테스트에서 이미 targetNote가 열려 있어 가짜 통과하는 것을 방지
					app.workspace.getLeavesOfType('markdown').forEach(l => l.detach());
					await new Promise(r => setTimeout(r, 150));
					const closedBeforeClick = app.workspace.getActiveFile()?.path !== targetNote.path;
					const hasDirectFileLink = links.some(a => (a.getAttribute('href') || '').startsWith('file://'));

					// Click the link inside the assistant message bubble
					const wikiLink = links.find(a => a.textContent.includes(targetNote.basename)) || links[0];
					wikiLink.click();
					await new Promise(r => setTimeout(r, 500));

					const activeAfter = app.workspace.getActiveFile()?.path;
					const opened = closedBeforeClick && activeAfter === targetNote.path;

					return {
						success: opened && hasDirectFileLink,
						targetPath: targetNote.path,
						openedPath: activeAfter,
						linksFound: links.length,
						hasDirectFileLink,
					};
				} finally {
					const f = app.vault.getAbstractFileByPath(filePath);
					if (f) await app.vault.delete(f, true);
					if (document.querySelector('.lumina-history')) {
						document.querySelector('.lumina-history__header-title button')?.click();
						await new Promise(r => setTimeout(r, 200));
					}
				}
			})()`);

			reporter.record(
				'Chat Bubble Document Link & Wikilink Click-to-Open',
				linkResult.success,
				`Target: "${linkResult.targetPath}", Opened: ${linkResult.openedPath} (Links: ${linkResult.linksFound})`,
				Date.now() - tDocLink
			);
		} catch (err) {
			reporter.record('Chat Bubble Document Link & Wikilink Click-to-Open', false, err.message, Date.now() - tDocLink);
		}
	} finally {
		// Cleanup chat leaf
		await client.evaluate(`(() => {
			app.workspace.getLeavesOfType('lumina-chat').forEach(l => l.detach());
		})()`);
		await sleep(200);
	}

	// ─── SUITE 3: Debug Panel View ──────────────────────────────────────────
	reporter.startSuite('Debug Panel (Logging System)');
	try {
		const t0 = Date.now();
		try {
			await client.evaluate(`app.commands.executeCommandById('lumina:open-devlog')`);
			await sleep(600);

			const debugStatus = await client.evaluate(`(() => {
				const leaves = app.workspace.getLeavesOfType('lumina-debug-panel');
				if (leaves.length === 0) return { open: false };
				const el = leaves[0].view?.contentEl;
				return {
					open: true,
					hasContainer: !!el?.querySelector('.lumina-debug-view, .debug-panel, div'),
					hasPanel: !!el?.querySelector('.lumina-debug'),
					hasHeader: !!el?.querySelector('.lumina-debug__header'),
					hasFilters: !!el?.querySelector('.lumina-debug__filters')
				};
			})()`);

			reporter.record('Open Debug Panel via Command', debugStatus.open, 'lumina-debug-panel leaf created', Date.now() - t0);
			reporter.record(
				'Debug Panel Subcomponents Mounted',
				debugStatus.hasPanel && debugStatus.hasHeader && debugStatus.hasFilters,
				`Header: ${debugStatus.hasHeader}, Filters: ${debugStatus.hasFilters}`,
				Date.now() - t0
			);

			// Test view lifecycle
			const logTest = await client.evaluate(`(() => {
				const leaves = app.workspace.getLeavesOfType('lumina-debug-panel');
				return {
					leafExists: leaves.length > 0,
					viewType: leaves[0]?.view?.getViewType()
				};
			})()`);
			reporter.record('Debug Panel View Lifecycle', logTest.leafExists && logTest.viewType === 'lumina-debug-panel', `ViewType: ${logTest.viewType}`, Date.now() - t0);
		} catch (err) {
			reporter.record('Open Debug Panel via Command', false, err.message, Date.now() - t0);
		}
	} finally {
		// Teardown
		await client.evaluate(`(() => {
			const leaves = app.workspace.getLeavesOfType('lumina-debug-panel');
			leaves.forEach(l => l.detach());
		})()`);
		await sleep(200);
	}

	// ─── SUITE 4: Graph View ────────────────────────────────────────────────
	reporter.startSuite('Graph View (Semantic Visualizer)');
	try {
		const t0 = Date.now();
		try {
			await client.evaluate(`app.commands.executeCommandById('lumina:open-graph-view')`);

			const graphStatus = await client.evaluate(`(async () => {
				const deadline = Date.now() + 10000;
				let last = { open: false, hasContainer: false, hasPanel: false, hasControls: false };
				while (Date.now() < deadline) {
					const leaves = app.workspace.getLeavesOfType('lumina-graph');
					if (leaves.length > 0) {
						const el = leaves[0].view?.contentEl;
						last = {
							open: true,
							hasContainer: !!el?.querySelector('.lumina-graph-view, .lumina-graph-panel'),
							hasPanel: !!el?.querySelector('.lumina-graph-panel'),
							hasControls: !!el?.querySelector('.lumina-graph-controls')
						};
						if (last.hasContainer && last.hasControls) return last;
					}
					await new Promise(r => setTimeout(r, 200));
				}
				return last;
			})()`);

			reporter.record('Open Graph View via Command', graphStatus.open, 'lumina-graph leaf created in workspace', Date.now() - t0);
			reporter.record('Graph Container Initialized', graphStatus.hasContainer && graphStatus.hasControls, 'DOM container and controls mounted without crash', Date.now() - t0);
		} catch (err) {
			reporter.record('Open Graph View via Command', false, err.message, Date.now() - t0);
		}
	} finally {
		// Teardown
		await client.evaluate(`(() => {
			const leaves = app.workspace.getLeavesOfType('lumina-graph');
			leaves.forEach(l => l.detach());
		})()`);
		await sleep(200);
	}

	// ─── SUITE 5: RAG & Indexing System ─────────────────────────────────────
	reporter.startSuite('RAG Engine & Worker Bridge');
	{
		const t0 = Date.now();
		try {
			const ragState = await client.evaluate(`(() => {
				const lumina = app.plugins.plugins['lumina'];
				return {
					ragEnabled: !!lumina.settings.connections.ragEnabled,
					embeddingMode: lumina.settings.connections?.embedding?.mode || 'auto',
					hasIndexer: !!lumina.indexer,
					hasWorker: !!lumina.embeddingWorker,
					indexedFileCount: lumina.indexer ? lumina.indexer.indexedFileCount : 0,
					parentChunkCount: lumina.indexer ? lumina.indexer.indexedParentChunks.length : 0,
					childChunkCount: lumina.indexer ? lumina.indexer.indexedChildChunks.length : 0
				};
			})()`);

			if (!ragState.ragEnabled && !ragState.hasIndexer) {
				reporter.recordSkip('RAG Indexer & Worker Ready', 'Skipped: RAG is disabled in vault settings', Date.now() - t0);
				reporter.recordSkip('Embedding Generation via Worker', 'Skipped: RAG is disabled in vault settings', Date.now() - t0);
				reporter.recordSkip('Live Vault Hybrid Search (RAG)', 'Skipped: RAG is disabled in vault settings', Date.now() - t0);
			} else {
				const ragReady = ragState.embeddingMode === 'auto'
					? (ragState.hasIndexer && ragState.hasWorker)
					: ragState.hasIndexer;
				reporter.record('RAG Indexer & Worker Ready', ragReady, `Mode: ${ragState.embeddingMode}, Files: ${ragState.indexedFileCount}, Parent Chunks: ${ragState.parentChunkCount}, Child Chunks: ${ragState.childChunkCount}`, Date.now() - t0);

				// Test Embedding functionality via Worker
				const embedTest = await client.evaluate(`(async () => {
					const lumina = app.plugins.plugins['lumina'];
					if (!lumina.indexer) return { success: false, reason: 'no indexer' };
					const start = Date.now();
					const vectors = await lumina.indexer.embed(['Lumina E2E embedding test sentence']);
					return {
						success: Array.isArray(vectors) && vectors.length === 1 && vectors[0].length > 0,
						dim: vectors[0]?.length,
						duration: Date.now() - start
					};
				})()`);

				reporter.record('Embedding Generation via Worker', embedTest.success, `Vector Dimension: ${embedTest.dim}, Latency: ${embedTest.duration}ms`, Date.now() - t0);

				// Test Live Vault Hybrid Search (Orama + BM25)
				const t1 = Date.now();
				try {
					const ragSearchTest = await client.evaluate(`(async () => {
						const lumina = app.plugins.plugins['lumina'];
						const tools = lumina.mcpManager?.getAllTools() || [];
						const ragTool = tools.find(t => t.name === 'rag_search');
						if (!ragTool) return { success: false, reason: 'no rag_search tool' };
						if (!lumina.indexer) return { success: false, reason: 'no indexer' };

						// 인덱스된 청크가 없는 경우 증분 색인 실행
						if (lumina.indexer.indexedParentChunks.length === 0) {
							await lumina.indexer.updateIndex();
						}

						// 기존 인덱스에서 실제 존재하는 키워드 동적 추출 (언어/볼트 독립성 보장)
						let query = 'test';
						const firstChunk = lumina.indexer.indexedParentChunks[0];
						if (firstChunk && firstChunk.text) {
							const sampleWords = firstChunk.text.match(/[\\p{L}\\p{N}]{2,}/gu);
							if (sampleWords && sampleWords.length > 0) {
								query = sampleWords[0];
							}
						}

						const indexedPaths = Array.from(
							new Set(
								lumina.indexer.indexedParentChunks
									.map((c) => c?.path)
									.filter((p) => typeof p === 'string' && p.length > 0),
							),
						);

						const start = Date.now();
						const res = await lumina.mcpManager.callTool(ragTool._serverId, 'rag_search', { query, top_k: 3 });
						const text = res?.content?.[0]?.text || '';
						const hasMatchedDoc = text.includes('[1]') && indexedPaths.some((p) => text.includes(p));
						return {
							success: !res?.isError && text.length > 0 && hasMatchedDoc,
							hasMatchedDoc,
							summary: text.split('\\n')[0],
							duration: Date.now() - start
						};
					})()`);

					reporter.record(
						'Live Vault Hybrid Search (RAG)',
						ragSearchTest.success,
						`${ragSearchTest.summary || 'Search completed'} (MatchedDoc: ${ragSearchTest.hasMatchedDoc}, Latency: ${ragSearchTest.duration}ms)`,
						Date.now() - t1
					);
				} catch (searchErr) {
					reporter.record('Live Vault Hybrid Search (RAG)', false, searchErr.message, Date.now() - t1);
				}
			}
		} catch (err) {
			reporter.record('RAG Indexer & Worker Ready', false, err.message, Date.now() - t0);
		}
	}

	// ─── SUITE 5.5: Discovery Panel UI (Smart Discovery) ────────────────────
	reporter.startSuite('Discovery Panel UI (Smart Discovery)');
	let discoveryTestPath = '__lumina_discovery_e2e__.md';
	let discoveryCreatedFolder = null;
	let savedRerankerConfig = null;
	try {
		const hasDiscoveryIndexer = await client.evaluate(`Boolean(app.plugins.plugins['lumina']?.indexer)`);
		if (!hasDiscoveryIndexer) {
			reporter.recordSkip('Discovery Panel UI (Smart Discovery)', 'Skipped: RAG indexer is not active in vault settings', 0);
		} else {
		// 볼트 설정의 외부/로컬 LLM 리랭커(예: Ollama) 호출로 컨텍스트 로딩이 지연되지 않도록 메모리에서만 일시 격리
		savedRerankerConfig = await client.evaluate(`(() => {
			const conn = app.plugins.plugins['lumina']?.settings?.connections;
			if (!conn) return null;
			const prev = {
				rerankerProviderId: conn.rerankerProviderId ?? '',
				rerankerModelId: conn.rerankerModelId ?? '',
			};
			conn.rerankerProviderId = '';
			conn.rerankerModelId = '';
			return prev;
		})()`);
		// 0. Empty State Mounting (No Active File) to prevent effect_update_depth_exceeded regressions
		const tEmptyState = Date.now();
		await client.evaluate(`(() => {
			app.workspace.getLeavesOfType('markdown').forEach(l => l.detach());
			app.commands.executeCommandById('lumina:open-chat');
		})()`);
		await sleep(500);
		await client.evaluate(`(() => {
			const tabs = document.querySelectorAll('.lumina-sidebar__tab');
			if (tabs.length > 1) tabs[1].click();
		})()`);
		await sleep(800);
		const emptyStateCheck = await client.evaluate(`(() => {
			const panel = document.querySelector('.lumina-discovery');
			const emptyState = document.querySelector('.lumina-discovery__empty');
			return {
				panelMounted: !!panel,
				emptyStateVisible: !!emptyState
			};
		})()`);

		reporter.record(
			'Empty State Mounts without Crash (No Active File)',
			emptyStateCheck.panelMounted && emptyStateCheck.emptyStateVisible,
			`Panel: ${emptyStateCheck.panelMounted}, EmptyState: ${emptyStateCheck.emptyStateVisible}`,
			Date.now() - tEmptyState
		);

		const tCtx = Date.now();
		// 1. 고유 토큰을 포함한 테스트 노트 생성 및 증분 색인 후 Context Mode 진입
		const discoveryFileMeta = await client.evaluate(`(async () => {
			const lumina = app.plugins.plugins['lumina'];
			const activeProj = lumina.settings.projects?.list?.find((p) => p.id === lumina.settings.projects?.activeProjectId);
			const included = (activeProj?.ragIncludedPaths || [])
				.map((p) => (p || '').trim().replace(/\\\\/g, '/').replace(/^\\/+|\\/+$/g, ''))
				.filter(Boolean);
			let createdFolder = null;
			let testPath = '__lumina_discovery_e2e__.md';
			if (included.length > 0) {
				const baseDir = included[0];
				if (!app.vault.getAbstractFileByPath(baseDir)) {
					let cur = '';
					for (const seg of baseDir.split('/').filter(Boolean)) {
						cur = cur ? cur + '/' + seg : seg;
						if (!app.vault.getAbstractFileByPath(cur)) {
							await app.vault.createFolder(cur);
							if (!createdFolder) createdFolder = cur;
						}
					}
				}
				testPath = baseDir + '/__lumina_discovery_e2e__.md';
			}
			let file = app.vault.getAbstractFileByPath(testPath);
			if (!file) {
				file = await app.vault.create(testPath, '# LuminaDiscoveryE2EToken\\n\\nLuminaDiscoveryE2EToken context discovery verification note.');
			}
			await lumina.indexer.updateIndex();
			const leaf = app.workspace.getLeaf(true);
			await leaf.openFile(file);
			app.commands.executeCommandById('lumina:open-chat');
			return { testPath, createdFolder };
		})()`);
		if (discoveryFileMeta?.testPath) discoveryTestPath = discoveryFileMeta.testPath;
		if (discoveryFileMeta?.createdFolder) discoveryCreatedFolder = discoveryFileMeta.createdFolder;
		await sleep(300);
		await client.evaluate(`(() => {
			const tabs = document.querySelectorAll('.lumina-sidebar__tab');
			if (tabs.length > 1) tabs[1].click();
		})()`);

		// 600ms 디바운스 후 컨텍스트 검색이 완료되어 ContextView가 마운트될 때까지 대기
		await sleep(750);
		const ctxDeadline = Date.now() + 5000;
		let contextCheck = { panelMounted: false, contextViewMounted: false, loading: false };
		while (Date.now() < ctxDeadline) {
			contextCheck = await client.evaluate(`(() => {
				const panel = document.querySelector('.lumina-discovery');
				const contextView = document.querySelector('.lumina-discovery__context-view');
				const loading = document.querySelector('.lumina-discovery__loading');
				return {
					panelMounted: !!panel,
					contextViewMounted: !!contextView,
					loading: !!loading
				};
			})()`);
			if (contextCheck.panelMounted && contextCheck.contextViewMounted && !contextCheck.loading) {
				break;
			}
			await sleep(150);
		}
		reporter.record(
			'Active Note Context Mode',
			contextCheck.panelMounted && contextCheck.contextViewMounted && !contextCheck.loading,
			`Panel: ${contextCheck.panelMounted}, ContextView: ${contextCheck.contextViewMounted}, Loading: ${contextCheck.loading}`,
			Date.now() - tCtx
		);

		// 디바운스(400ms) 및 Electron 백그라운드 타이머 스로틀링(최대 ~1000ms)을 감안해 목표 상태 도달까지 폴링
		const pollDiscoverySearchState = async (predicate, timeoutMs = 4000, initialDelayMs = 450) => {
			await sleep(initialDelayMs);
			const deadline = Date.now() + timeoutMs;
			let state = {
				cardCount: 0,
				loading: true,
				updating: false,
				hasEmptyUI: false,
				hasFilterBadge: false,
			};
			while (Date.now() < deadline) {
				state = await client.evaluate(`({
					cardCount: document.querySelectorAll('.lumina-discovery__card').length,
					loading: Boolean(document.querySelector('.lumina-discovery__loading')),
					updating: Boolean(document.querySelector('.lumina-discovery__search-results.is-updating')),
					hasEmptyUI: Boolean(document.querySelector('.lumina-discovery__empty')),
					hasFilterBadge: Boolean(document.querySelector('.lumina-discovery__mode-filter-badge')),
				})`);
				if (!state.loading && !state.updating && predicate(state)) {
					return state;
				}
				await sleep(100);
			}
			return state;
		};

		// 2. Search & Filter Reactivity
		const tSearch = Date.now();
		const hasSearchInputs = await client.evaluate(`(() => {
			const searchInput = document.querySelector('.lumina-discovery__search-input');
			const filterInput = document.querySelector('.lumina-discovery__filter-input');
			if (!searchInput || !filterInput) return false;
			const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
			setter.call(searchInput, 'LuminaDiscoveryE2EToken');
			searchInput.dispatchEvent(new Event('input', { bubbles: true }));
			return true;
		})()`);
		let searchCheck;
		if (!hasSearchInputs) {
			searchCheck = { success: false, reason: 'Missing search/filter inputs' };
		} else {
			const initialSearchState = await pollDiscoverySearchState((s) => s.cardCount > 0);
			const resultCount = initialSearchState.cardCount;

			await client.evaluate(`(() => {
				const filterInput = document.querySelector('.lumina-discovery__filter-input');
				const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
				setter.call(filterInput, 'nonexistent_filter_tag_query');
				filterInput.dispatchEvent(new Event('input', { bubbles: true }));
			})()`);
			const filteredState = await pollDiscoverySearchState((s) => s.cardCount === 0 && s.hasFilterBadge);

			await client.evaluate(`(() => {
				const clearFilterBtn = document.querySelector('.lumina-discovery__field--filter .lumina-discovery__clear-btn');
				if (clearFilterBtn) {
					clearFilterBtn.click();
				} else {
					const filterInput = document.querySelector('.lumina-discovery__filter-input');
					const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
					setter.call(filterInput, '');
					filterInput.dispatchEvent(new Event('input', { bubbles: true }));
					filterInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
				}
			})()`);
			const restoredState = await pollDiscoverySearchState(
				(s) => !s.hasFilterBadge && s.cardCount === resultCount
			);
			searchCheck = {
				success: resultCount > 0 && filteredState.cardCount === 0 && filteredState.hasFilterBadge && restoredState.cardCount === resultCount,
				resultCount,
				zeroFiltered: filteredState.cardCount,
				hasFilterBadge: filteredState.hasFilterBadge,
				restoredFiltered: restoredState.cardCount,
			};
		}
		reporter.record('Search & Filter Reactivity', searchCheck.success, `Search Results: ${searchCheck.resultCount}, Zero Filtered: ${searchCheck.zeroFiltered}, FilterBadge: ${searchCheck.hasFilterBadge}, Restored: ${searchCheck.restoredFiltered}`, Date.now() - tSearch);

		// 2.5 Zero Results State Check
		const tZeroSearch = Date.now();
		const zeroInputState = await client.evaluate(`({
			hasSearchInput: Boolean(document.querySelector('.lumina-discovery__search-input')),
			hasFilterInput: Boolean(document.querySelector('.lumina-discovery__filter-input')),
		})`);
		let zeroCheck;
		if (!zeroInputState.hasSearchInput) {
			zeroCheck = { success: false, hasEmptyUI: false, resultCount: 0 };
		} else {
			try {
				await client.evaluate(`(() => {
					const searchInput = document.querySelector('.lumina-discovery__search-input');
					const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
					setter.call(searchInput, '@@@@NOT_FOUND_QUERY_1234@@@@');
					searchInput.dispatchEvent(new Event('input', { bubbles: true }));
				})()`);
				// 벡터 검색은 임계값에 따라 결과가 1건 이상 남을 수 있으므로 0건 빈 상태를 1.5초간 기다린 뒤 idle 상태를 확정
				let zeroState = await pollDiscoverySearchState((s) => s.cardCount === 0 && s.hasEmptyUI, 1500, 450);

				let filterUsed = false;
				// 볼트 데이터/커스텀 임베딩 임계값에 따라 벡터 검색 결과가 남을 경우, 결정적 필터로 0건 빈 상태 검증
				if (zeroState.cardCount > 0 && zeroInputState.hasFilterInput) {
					filterUsed = true;
					await client.evaluate(`(() => {
						const filterInput = document.querySelector('.lumina-discovery__filter-input');
						const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
						setter.call(filterInput, '__lumina_nonexistent_filter_9999__');
						filterInput.dispatchEvent(new Event('input', { bubbles: true }));
					})()`);
					zeroState = await pollDiscoverySearchState((s) => s.cardCount === 0 && s.hasEmptyUI);
				}

				zeroCheck = {
					success: zeroState.cardCount === 0 && zeroState.hasEmptyUI,
					hasEmptyUI: zeroState.hasEmptyUI,
					resultCount: zeroState.cardCount,
					filterUsed,
				};
			} finally {
				// 다음 스테이징 테스트로 필터가 누수되지 않도록 항상 초기화
				await client.evaluate(`(() => {
					const searchInput = document.querySelector('.lumina-discovery__search-input');
					const filterInput = document.querySelector('.lumina-discovery__filter-input');
					const clearFilterBtn = document.querySelector('.lumina-discovery__field--filter .lumina-discovery__clear-btn');
					const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
					if (clearFilterBtn) {
						clearFilterBtn.click();
					} else if (filterInput) {
						setter.call(filterInput, '');
						filterInput.dispatchEvent(new Event('input', { bubbles: true }));
						filterInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
					}
					if (searchInput) {
						setter.call(searchInput, 'LuminaDiscoveryE2EToken');
						searchInput.dispatchEvent(new Event('input', { bubbles: true }));
					}
				})()`);
				await pollDiscoverySearchState((s) => !s.hasFilterBadge && s.cardCount > 0);
			}
		}
		reporter.record('Zero Results Empty State', zeroCheck.success && zeroCheck.hasEmptyUI, `Results: ${zeroCheck.resultCount}, Empty UI: ${zeroCheck.hasEmptyUI}, FilterUsed: ${Boolean(zeroCheck.filterUsed)}`, Date.now() - tZeroSearch);

		// 3. File-based Staging & Token Calculation
		const tStage = Date.now();
		let hasCardForStage = false;
		const stageCardDeadline = Date.now() + 2500;
		while (Date.now() < stageCardDeadline) {
			hasCardForStage = await client.evaluate(`!!document.querySelector('.lumina-discovery__card')`);
			if (hasCardForStage) break;
			await sleep(100);
		}
		let stageCheck;
		if (!hasCardForStage) {
			stageCheck = { success: false, reason: 'No card' };
		} else {
			await client.evaluate(`(() => {
				const card = document.querySelector('.lumina-discovery__card');
				card?.dispatchEvent(new MouseEvent('mouseenter', { bubbles: true }));
			})()`);
			await sleep(100);
			const clickedAdd = await client.evaluate(`(() => {
				const card = document.querySelector('.lumina-discovery__card');
				const actionBtns = card?.querySelectorAll('.lumina-discovery__action-btn') || [];
				if (actionBtns.length === 0) return false;
				actionBtns[actionBtns.length - 1].click();
				return true;
			})()`);
			if (!clickedAdd) {
				stageCheck = { success: false, reason: 'No action buttons' };
			} else {
				await sleep(400);
				stageCheck = await client.evaluate(`(() => {
					const stagedItems = document.querySelectorAll('.lumina-discovery__staging-chip');
					const stagingArea = document.querySelector('.lumina-discovery__staging-area');
					const tokenText = (document.querySelector('.lumina-token-progress-text')?.textContent || '').trim();
					const hasTokenCalc = /\\d/.test(tokenText);
					return {
						success: stagedItems.length > 0 && !!stagingArea && hasTokenCalc,
						stagedCount: stagedItems.length,
						tokenText
					};
				})()`);
			}
		}
		reporter.record('File-based Staging & Token Calculation', stageCheck.success, `Staged Items: ${stageCheck.stagedCount}, Tokens: "${stageCheck.tokenText || ''}"`, Date.now() - tStage);

		// 4. State Preservation (Mount Persistence)
		const tPersist = Date.now();
		const tabCount = await client.evaluate(`document.querySelectorAll('.lumina-sidebar__tab').length`);
		if (tabCount > 1) {
			await client.evaluate(`document.querySelectorAll('.lumina-sidebar__tab')[0]?.click()`);
			await sleep(200);
			await client.evaluate(`document.querySelectorAll('.lumina-sidebar__tab')[1]?.click()`);
			await sleep(200);
		}
		const persistCheck = await client.evaluate(`(() => {
			const inputs = document.querySelectorAll('.lumina-discovery__search-input');
			const stagedItems = document.querySelectorAll('.lumina-discovery__staging-chip');
			const tabs = document.querySelectorAll('.lumina-sidebar__tab');
			return {
				success: tabs.length > 1 && inputs[0]?.value === 'LuminaDiscoveryE2EToken' && stagedItems.length > 0,
				preservedQuery: inputs[0]?.value,
				tabCount: tabs.length
			};
		})()`);
		reporter.record('State Preservation (Mount Persistence)', persistCheck.success, `Preserved Query: ${persistCheck.preservedQuery}`, Date.now() - tPersist);
		}
	} catch (err) {
		reporter.record('Discovery Panel UI (Smart Discovery)', false, err.message, 0);
	} finally {
		await client.evaluate(`(async () => {
			const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')?.set;
			const clearFilterBtn = document.querySelector('.lumina-discovery__field--filter .lumina-discovery__clear-btn');
			if (clearFilterBtn) {
				clearFilterBtn.click();
			} else {
				const filterInput = document.querySelector('.lumina-discovery__filter-input');
				if (filterInput && filterInput.value !== '') {
					if (setter) setter.call(filterInput, '');
					else filterInput.value = '';
					filterInput.dispatchEvent(new Event('input', { bubbles: true }));
				}
				if (filterInput) {
					filterInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
				}
			}
			document.querySelectorAll('.lumina-discovery__search-input').forEach((inputEl) => {
				if (setter) setter.call(inputEl, '');
				else inputEl.value = '';
				inputEl.dispatchEvent(new Event('input', { bubbles: true }));
			});
			app.workspace.getLeavesOfType('markdown').forEach((l) => {
				if (l.view?.file?.path === ${JSON.stringify(discoveryTestPath)}) l.detach();
			});
			app.workspace.getLeavesOfType('lumina-chat').forEach((l) => l.detach());
			const file = app.vault.getAbstractFileByPath(${JSON.stringify(discoveryTestPath)});
			if (file) await app.vault.delete(file);
			const createdDirPath = ${JSON.stringify(discoveryCreatedFolder)};
			if (createdDirPath) {
				const createdDir = app.vault.getAbstractFileByPath(createdDirPath);
				if (createdDir) await app.vault.delete(createdDir, true);
			}
		})()`);
		if (savedRerankerConfig) {
			await client.evaluate(`(() => {
				const conn = app.plugins.plugins['lumina']?.settings?.connections;
				if (!conn) return;
				conn.rerankerProviderId = ${JSON.stringify(savedRerankerConfig.rerankerProviderId)};
				conn.rerankerModelId = ${JSON.stringify(savedRerankerConfig.rerankerModelId)};
			})()`).catch(() => {});
		}
		await sleep(200);
	}

	// ─── SUITE 6: Editor Extension & QuickAction Smoke ─────────────────────
	reporter.startSuite('Editor Extension & QuickAction Smoke');
	try {
		const t0 = Date.now();
		try {
			const editorCheck = await client.evaluate(`(async () => {
				const lumina = app.plugins.plugins['lumina'];
				const testPath = '__lumina_e2e_test__.md';
				const origProviders = JSON.parse(JSON.stringify(lumina.settings.connections.providers || []));
				const origQaProv = lumina.settings.connections.quickActionProviderId;
				const origQaModel = lumina.settings.connections.quickActionModelId;
				try {
					lumina.settings.connections.providers = [{
						id: 'e2e-suite6-prov',
						type: 'openai',
						credential: 'sk-test',
						availableModels: ['gpt-4o-mini'],
						isVerified: true,
					}];
					lumina.settings.connections.quickActionProviderId = 'e2e-suite6-prov';
					lumina.settings.connections.quickActionModelId = 'gpt-4o-mini';

					let file = app.vault.getAbstractFileByPath(testPath);
					if (!file) {
						file = await app.vault.create(testPath, '# Lumina E2E Test Note\\n\\nThis is a test paragraph for Quick Actions.');
					}
					const leaf = app.workspace.getLeaf(true);
					await leaf.openFile(file, { state: { mode: 'source' } });
					app.workspace.setActiveLeaf(leaf, { focus: true });
					await new Promise(r => setTimeout(r, 400));

					const editor = leaf?.view?.editor || app.workspace.activeEditor?.editor;
					const hasEditor = Boolean(editor);
					const hasQuickAction = Boolean(lumina.quickActionHandler);
					let promptBarOpened = false;
					let promptBarClosed = false;
					if (editor) {
						editor.focus();
						editor.setSelection({ line: 2, ch: 0 }, { line: 2, ch: 14 });
						app.commands.executeCommandById('lumina:open-inline-prompt-bar');
						const deadline = Date.now() + 3000;
						while (Date.now() < deadline) {
							if (document.querySelector('.lumina-promptbar')) {
								promptBarOpened = true;
								break;
							}
							await new Promise(r => setTimeout(r, 100));
						}
						const bar = document.querySelector('.lumina-promptbar');
						if (bar) {
							bar.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
							document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
							const cDead = Date.now() + 1500;
							while (Date.now() < cDead) {
								if (!document.querySelector('.lumina-promptbar')) {
									promptBarClosed = true;
									break;
								}
								await new Promise(r => setTimeout(r, 50));
							}
						}
					}
					return { hasEditor, hasQuickAction, promptBarOpened, promptBarClosed };
				} finally {
					lumina.settings.connections.providers = origProviders;
					lumina.settings.connections.quickActionProviderId = origQaProv;
					lumina.settings.connections.quickActionModelId = origQaModel;
				}
			})()`);

			reporter.record('Active Note Opened in Editor', editorCheck.hasEditor, 'Test note opened in leaf', Date.now() - t0);
			reporter.record(
				'Quick Action Handler & Inline PromptBar Smoke',
				editorCheck.hasQuickAction && editorCheck.promptBarOpened && editorCheck.promptBarClosed,
				`Handler=${editorCheck.hasQuickAction}, PromptBarOpen=${editorCheck.promptBarOpened}, Closed=${editorCheck.promptBarClosed}`,
				Date.now() - t0
			);
		} catch (err) {
			reporter.record('Editor & Quick Actions', false, err.message, Date.now() - t0);
		}
	} finally {
		// Teardown: 테스트 노트 전용 리프만 정확히 닫고 파일 삭제
		await client.evaluate(`(async () => {
			app.workspace.getLeavesOfType('markdown').forEach(l => {
				if (l.view?.file?.path === '__lumina_e2e_test__.md') l.detach();
			});
			const file = app.vault.getAbstractFileByPath('__lumina_e2e_test__.md');
			if (file) await app.vault.delete(file, true);
		})()`);
		await sleep(200);
	}

	// ─── SUITE 7: Frontmatter Strip Modal (Physical Keyboard Escape) ─────────
	reporter.startSuite('Frontmatter Tools (Modal UI & Keyboard Close)');
	{
		const t0 = Date.now();
		try {
			// Create a temporary Lumina-stamped file so the command opens the modal
			// (if count === 0, the command shows a Notice and returns without modal)
			// Use processFrontMatter to ensure metadataCache properly indexes the key
			await client.evaluate(`(async () => {
				const path = '__lumina_e2e_strip_test__.md';
				let file = app.vault.getAbstractFileByPath(path);
				if (!file) {
					file = await app.vault.create(path, '# Strip Test');
				}
				await app.fileManager.processFrontMatter(file, (fm) => {
					fm.luminaModified = true;
				});
				for (let i = 0; i < 30; i++) {
					const cache = app.metadataCache.getFileCache(file);
					if (cache?.frontmatter && 'luminaModified' in cache.frontmatter) break;
					await new Promise(r => setTimeout(r, 100));
				}
			})()`);
			await sleep(300);

			await client.evaluate(`app.commands.executeCommandById('lumina:strip-frontmatter-metadata')`);
			await sleep(500);

			const modalOpened = await client.evaluate(`!!document.querySelector('.modal-container')`);

			// Close modal using genuine physical Escape key
			await input.pressEscape();
			await sleep(300);

			const modalClosed = await client.evaluate(`!document.querySelector('.modal-container')`);

			reporter.record(
				'Strip Modal Opened & Closed via Physical Escape Key',
				modalOpened && modalClosed,
				`Opened: ${modalOpened}, Closed with Escape key: ${modalClosed}`,
				Date.now() - t0
			);

			// Re-open and actually trigger strip action to verify metadata removal
			const tStrip = Date.now();
			let stripModalOpened = false;
			try {
				await client.evaluate(`app.commands.executeCommandById('lumina:strip-frontmatter-metadata')`);
				await sleep(500);
				stripModalOpened = true;

				const stripExecuted = await client.evaluate(`(async () => {
					const path = '__lumina_e2e_strip_test__.md';
					const targetFile = app.vault.getAbstractFileByPath(path);
					if (!targetFile) return false;

					// 백그라운드 리스너가 먼저 호출해도 실제 사용자 노트가 노출되지 않도록 finally까지 지속적으로 테스트 파일 1건만 반환
					const hadOwnGetMarkdownFiles = Object.prototype.hasOwnProperty.call(app.vault, 'getMarkdownFiles');
					const origGetMarkdownFiles = app.vault.getMarkdownFiles;
					app.vault.getMarkdownFiles = () => [targetFile];
					try {
						const confirmBtn = document.querySelector('.modal-container button.mod-warning') || document.querySelector('.modal-container button.mod-cta') || document.querySelector('.modal-container button');
						if (confirmBtn) {
							confirmBtn.click();
							const dead = Date.now() + 3000;
							while (Date.now() < dead) {
								const content = await app.vault.read(targetFile);
								if (!content.includes('luminaModified')) {
									return true;
								}
								await new Promise(r => setTimeout(r, 100));
							}
						}
						const content = await app.vault.read(targetFile);
						return !content.includes('luminaModified');
					} finally {
						if (hadOwnGetMarkdownFiles) {
							app.vault.getMarkdownFiles = origGetMarkdownFiles;
						} else {
							delete app.vault.getMarkdownFiles;
						}
					}
				})()`);

				reporter.record(
					'Frontmatter Metadata Actually Stripped from Vault Note',
					stripExecuted,
					`Metadata stripped successfully: ${stripExecuted}`,
					Date.now() - tStrip
				);
			} catch (stripErr) {
				reporter.record(
					stripModalOpened
						? 'Frontmatter Metadata Actually Stripped from Vault Note'
						: 'Strip Modal Opened & Closed via Physical Escape Key',
					false,
					stripErr.message,
					Date.now() - tStrip
				);
			}
		} catch (err) {
			reporter.record('Strip Modal Opened & Closed via Physical Escape Key', false, err.message, Date.now() - t0);
		} finally {
			// 모달 잔여물 및 임시 파일 정리
			await client.evaluate(`(async () => {
				document.querySelectorAll('.modal-container .modal-close-button').forEach(b => b.click());
				const file = app.vault.getAbstractFileByPath('__lumina_e2e_strip_test__.md');
				if (file) await app.vault.delete(file, true);
			})()`).catch(() => {});
			await sleep(200);
		}
	}

	// ─── SUITE 8: Settings Tab (Physical Navigation & Dismissal) ────────────
	reporter.startSuite('Settings Tab & Persistence');
	{
		const t0 = Date.now();
		try {
			// Open settings modal
			await client.evaluate(`(() => { app.setting.open(); })()`);
			await sleep(300);

			// Click the Lumina tab item in the settings sidebar
			await client.evaluate(`(() => { app.setting.openTabById('lumina'); })()`);
			await sleep(600);

			const settingsStatus = await client.evaluate(`(() => {
				const activeTab = app.setting.activeTab;
				const isLuminaTab = activeTab?.id === 'lumina';
				const container = activeTab?.containerEl;
				const sectionsCount = container?.querySelectorAll('.setting-item, h2, h3').length || 0;
				return { isLuminaTab, sectionsCount };
			})()`);

			// Close settings modal using genuine physical Escape key
			await input.pressEscape();
			await sleep(300);

			const settingsClosed = await client.evaluate(`!document.querySelector('.modal-container')`);

			reporter.record(
				'Settings Tab Loaded & Dismissed via Physical Escape',
				settingsStatus.isLuminaTab && settingsStatus.sectionsCount > 0 && settingsClosed,
				`Rendered ${settingsStatus.sectionsCount} elements, Dismissed with Escape: ${settingsClosed}`,
				Date.now() - t0
			);
		} catch (err) {
			reporter.record('Settings Tab Loaded & Dismissed via Physical Escape', false, err.message, Date.now() - t0);
		} finally {
			// Escape 실패나 중간 예외 시에도 설정 모달이 남아 후속 물리 클릭을 가리지 않도록 정리
			await client.evaluate(`(() => { app.setting.close(); })()`).catch(() => {});
		}

		// 2. Settings Disk Persistence & Reload Verification
		const t1 = Date.now();
		try {
			const persistResult = await client.evaluate(`(async () => {
				const lumina = app.plugins.plugins['lumina'];
				const hasOriginal = Object.prototype.hasOwnProperty.call(lumina.settings.rag, 'maxResults');
				const originalMaxResults = lumina.settings.rag?.maxResults ?? 5;
				const testVal = originalMaxResults === 7 ? 8 : 7;
				const originalCredentials = new Map(
					(lumina.settings.connections?.providers || []).map((p) => [p.id, p.credential || ''])
				);

				try {
					// 1. Mutate setting in memory & save to disk
					lumina.settings.rag.maxResults = testVal;
					await lumina.saveSettings();

					// 2. Read directly from Obsidian vault adapter (raw disk file)
					const dataPath = app.vault.configDir + '/plugins/lumina/data.json';
					const rawData = await app.vault.adapter.read(dataPath);
					const diskJson = JSON.parse(rawData);

					// 3. 메모리 값을 덮어쓴 뒤 loadSettings()로 디스크 값 및 시크릿 복원(리로드) 검증
					lumina.settings.rag.maxResults = testVal + 100;
					await lumina.loadSettings();
					const reloadedVal = lumina.settings.rag?.maxResults;
					const secretsPreserved = (lumina.settings.connections?.providers || []).every((p) => {
						const prev = originalCredentials.get(p.id) || '';
						return !prev || p.credential === prev;
					});

					return {
						success: diskJson.rag?.maxResults === testVal && reloadedVal === testVal && secretsPreserved,
						savedVal: diskJson.rag?.maxResults,
						reloadedVal,
						expected: testVal,
						secretsPreserved
					};
				} finally {
					// 4. 예외 여부와 무관하게 원본 설정 및 시크릿 복원 (구버전 번들 대상 실행 시에도 키 유실 방지)
					if (typeof lumina.settingsManager?.loadSecrets === 'function') {
						await lumina.settingsManager.loadSecrets();
					}
					for (const p of lumina.settings.connections?.providers || []) {
						const prev = originalCredentials.get(p.id) || '';
						if (prev && !p.credential) {
							p.credential = prev;
						}
					}
					if (hasOriginal) {
						lumina.settings.rag.maxResults = originalMaxResults;
					} else {
						delete lumina.settings.rag.maxResults;
					}
					await lumina.saveSettings();
				}
			})()`);

			reporter.record(
				'Settings Disk Persistence & Reload',
				persistResult.success,
				`Persisted to data.json: ${persistResult.savedVal}, Reloaded via loadSettings(): ${persistResult.reloadedVal} (expected: ${persistResult.expected}), Secrets preserved: ${persistResult.secretsPreserved} -> restored`,
				Date.now() - t1
			);
		} catch (err) {
			reporter.record('Settings Disk Persistence & Reload', false, err.message, Date.now() - t1);
		}

		// 3. Settings Reactive UI Effect Verification
		const t2 = Date.now();
		try {
			const toggleResult = await client.evaluate(`(() => {
				const lumina = app.plugins.plugins['lumina'];
				const orig = lumina.settings.misc.showRibbonIcon;
				const origGraph = lumina.settings.misc.showGraphRibbonIcon;

				try {
					// Clean up any pre-existing orphan ribbon elements not tracked by current plugin instance
					document.querySelectorAll(".side-dock-ribbon-action[aria-label*='Lumina']").forEach(el => {
						if (el !== lumina.ribbonEl && el !== lumina.graphRibbonEl) {
							el.detach();
						}
					});

					// 1. Turn off ribbon icons
					lumina.settings.misc.showRibbonIcon = false;
					lumina.settings.misc.showGraphRibbonIcon = false;
					lumina.updateRibbonIcon();
					const off = !document.querySelector(".side-dock-ribbon-action[aria-label*='Lumina']");

					// 2. Turn on chat ribbon icon
					lumina.settings.misc.showRibbonIcon = true;
					lumina.updateRibbonIcon();
					const on = !!document.querySelector(".side-dock-ribbon-action[aria-label*='Lumina']");

					return { offWorked: off, restoreWorked: on };
				} finally {
					// 3. 예외 여부와 무관하게 원본 리본 설정 및 아이콘 복원
					lumina.settings.misc.showRibbonIcon = orig;
					lumina.settings.misc.showGraphRibbonIcon = origGraph;
					lumina.updateRibbonIcon();
				}
			})()`);

			reporter.record(
				'Settings Reactive UI Update (Ribbon Toggle)',
				toggleResult.offWorked && toggleResult.restoreWorked,
				`Hidden on false: ${toggleResult.offWorked}, Restored on true: ${toggleResult.restoreWorked}`,
				Date.now() - t2
			);
		} catch (err) {
			reporter.record('Settings Reactive UI Update (Ribbon Toggle)', false, err.message, Date.now() - t2);
		}

		// 4. System Prompt Management & Settings Search Verification
		const t3 = Date.now();
		try {
			await client.evaluate(`(() => {
				app.setting.open();
				app.setting.openTabById('lumina');
			})()`);
			await sleep(400);

			let promptTestResult;
			let savedPromptState = null;
			try {
				const step1 = await client.evaluate(`(async () => {
					const lumina = app.plugins.plugins['lumina'];
					const origPrompts = JSON.parse(JSON.stringify(lumina.settings.chat.systemPrompts || []));
					const origProjects = JSON.parse(JSON.stringify(lumina.settings.projects.list || []));
					const realTab = lumina.settingTab?.realTab;
					if (!realTab) return { ready: false, reason: 'realTab not loaded' };

					realTab.activeTab = 'chat';
					realTab.searchQuery = '';
					realTab.refreshDisplay(false);

					const container = realTab.containerEl;
					const getSysPromptCards = () => Array.from(
						container.querySelectorAll('.lumina-prompt-card')
					).filter(c => !!c.querySelector('input.lumina-prompt-card__name'));

					const initialCards = getSysPromptCards().length;
					const addBtn = container.querySelector('.lumina-settings-add-prompt-container button');
					if (!addBtn) return { ready: false, reason: 'addBtn not found', origPrompts, origProjects };
					addBtn.click();
					await new Promise(r => setTimeout(r, 120));

					const cardsAfterAdd = getSysPromptCards();
					const newCard = cardsAfterAdd[cardsAfterAdd.length - 1];
					const autoOpened = cardsAfterAdd.length === initialCards + 1 && newCard?.open === true;
					const nameInput = newCard?.querySelector('input.lumina-prompt-card__name');
					if (!nameInput) return { ready: false, reason: 'nameInput not found', origPrompts, origProjects };
					// 실제 CDP 물리 Space 키 입력이 <details><summary>를 토글하지 않는지 검증하기 위해 포커스만 부여
					nameInput.focus();
					return { ready: true, autoOpened, origPrompts, origProjects };
				})()`);

				if (step1?.origPrompts) {
					savedPromptState = { origPrompts: step1.origPrompts, origProjects: step1.origProjects };
				}
				if (!step1?.ready) {
					promptTestResult = { success: false, reason: step1?.reason || 'setup failed' };
				} else {
					await input.pressKey(' ', 'Space', 32);
					await sleep(100);

					promptTestResult = await client.evaluate(`(async () => {
						const lumina = app.plugins.plugins['lumina'];
						const realTab = lumina.settingTab?.realTab;
						const container = realTab.containerEl;
						const getSysPromptCards = () => Array.from(
							container.querySelectorAll('.lumina-prompt-card')
						).filter(c => !!c.querySelector('input.lumina-prompt-card__name'));
						const cards = getSysPromptCards();
						const newCard = cards[cards.length - 1];
						const stayedOpenOnSpace = newCard?.open === true;
						const nameInput = newCard?.querySelector('input.lumina-prompt-card__name');
						if (!nameInput) return { success: false, reason: 'nameInput missing after Space' };

						const testName = 'E2E Space Persona';
						nameInput.value = testName;
						nameInput.dispatchEvent(new Event('input', { bubbles: true }));

						const selectEl = container.querySelector('select[data-role="default-system-prompt-select"]');
						const dropdownSynced = selectEl
							? Array.from(selectEl.options).some(o => o.text === testName)
							: false;

						realTab.searchQuery = 'e2e space persona';
						realTab.refreshDisplay();
						const visibleCardsOnMatch = getSysPromptCards()
							.filter(c => c.style.display !== 'none');
						const searchMatched = visibleCardsOnMatch.length === 1;

						realTab.searchQuery = '';
						realTab.refreshDisplay();

						const addedId = lumina.settings.chat.systemPrompts[lumina.settings.chat.systemPrompts.length - 1]?.id;
						if (lumina.settings.projects.list[0] && addedId) {
							lumina.settings.projects.list[0].systemPromptId = addedId;
						}
						let deleteClicks = 0;
						for (let guard = 0; guard < 10; guard++) {
							const sysCards = getSysPromptCards();
							const delBtn = sysCards[sysCards.length - 1]?.querySelector('.lumina-prompt-card__btn-delete');
							if (!delBtn) break;
							delBtn.click();
							deleteClicks++;
							await new Promise(r => setTimeout(r, 100));
							if (lumina.settings.chat.systemPrompts.length === 1 && lumina.settings.chat.systemPrompts[0].id === 'default') {
								break;
							}
						}
						const fallbackRestored =
							deleteClicks > 0 &&
							lumina.settings.chat.systemPrompts.length === 1 &&
							lumina.settings.chat.systemPrompts[0].id === 'default';
						const orphanCleaned = lumina.settings.projects.list[0]?.systemPromptId === '';

						return {
							success: ${JSON.stringify(step1.autoOpened)} && stayedOpenOnSpace && dropdownSynced && searchMatched && fallbackRestored && orphanCleaned,
							autoOpened: ${JSON.stringify(step1.autoOpened)},
							stayedOpenOnSpace,
							dropdownSynced,
							searchMatched,
							fallbackRestored,
							orphanCleaned,
							deleteClicks,
						};
					})()`);
				}
			} finally {
				if (savedPromptState) {
					await client.evaluate(`(async () => {
						const lumina = app.plugins.plugins['lumina'];
						if (!lumina) return;
						lumina.settings.chat.systemPrompts = ${JSON.stringify(savedPromptState.origPrompts)};
						lumina.settings.projects.list = ${JSON.stringify(savedPromptState.origProjects)};
						await lumina.saveSettings();
						const realTab = lumina.settingTab?.realTab;
						if (realTab) {
							realTab.activeTab = 'connections';
							realTab.searchQuery = '';
							realTab.refreshDisplay(false);
						}
					})()`).catch(() => {});
				}
			}

			await input.pressEscape();
			await sleep(250);
			const settingsClosed = await client.evaluate(`!document.querySelector('.modal-container .mod-settings')`);
			if (!settingsClosed && promptTestResult) {
				promptTestResult.success = false;
				promptTestResult.settingsClosed = false;
			}

			reporter.record(
				'System Prompt Management & Settings Search',
				promptTestResult.success,
				promptTestResult.success
					? `AutoOpen: ${promptTestResult.autoOpened}, SpaceSafe: ${promptTestResult.stayedOpenOnSpace}, LiveSync: ${promptTestResult.dropdownSynced}, Search: ${promptTestResult.searchMatched}, Fallback: ${promptTestResult.fallbackRestored}`
					: `Failed: ${JSON.stringify(promptTestResult)}`,
				Date.now() - t3
			);
		} catch (err) {
			reporter.record('System Prompt Management & Settings Search', false, err.message, Date.now() - t3);
		} finally {
			// Escape 실패나 중간 예외 시에도 설정 모달이 남아 SUITE 9 이후 테스트를 가리지 않도록 정리
			await client.evaluate(`(() => { app.setting.close(); })()`).catch(() => {});
		}
		await sleep(200);
	}

	// ─── SUITE 9: MCP Tool Execution Engine ─────────────────────────────────
	reporter.startSuite('MCP Tool Execution Engine (Real Vault Actions)');
	{
		const t0 = Date.now();
		try {
			const mcpInfo = await client.evaluate(`(() => {
				const lumina = app.plugins.plugins['lumina'];
				const tools = lumina.mcpManager?.getAllTools() || [];
				return {
					ready: !!lumina.mcpManager,
					toolsCount: tools.length,
					hasEssentialTools: ['list_tags', 'search_notes', 'read_note', 'rag_search'].every(name =>
						tools.some(t => t.name === name)
					)
				};
			})()`);

			reporter.record(
				'MCP Tools Collection & Server Ready',
				mcpInfo.ready && mcpInfo.hasEssentialTools && mcpInfo.toolsCount >= 20,
				`Registered tools: ${mcpInfo.toolsCount}, Essential tools verified`,
				Date.now() - t0
			);
		} catch (err) {
			reporter.record('MCP Tools Collection & Server Ready', false, err.message, Date.now() - t0);
		}

		// Test list_tags tool
		const t1 = Date.now();
		try {
			const tagToolResult = await client.evaluate(`(async () => {
				const lumina = app.plugins.plugins['lumina'];
				const tools = lumina.mcpManager.getAllTools();
				const tagTool = tools.find(t => t.name === 'list_tags');
				if (!tagTool) return { success: false, reason: 'no list_tags tool' };
				const start = Date.now();
				const res = await lumina.mcpManager.callTool(tagTool._serverId, 'list_tags', {});
				const text = res?.content?.[0]?.text || '';
				return {
					success: !res?.isError && (text.includes('Tags in vault') || text.includes('#') || text.includes('No tags')),
					snippet: text.split('\\n').slice(0, 3).join(', '),
					duration: Date.now() - start
				};
			})()`);

			reporter.record(
				'Live Metadata Tool Execution (list_tags)',
				tagToolResult.success,
				`${tagToolResult.snippet} (Latency: ${tagToolResult.duration}ms)`,
				Date.now() - t1
			);
		} catch (err) {
			reporter.record('Live Metadata Tool Execution (list_tags)', false, err.message, Date.now() - t1);
		}

		// Test search_notes tool
		const t2 = Date.now();
		try {
			const searchToolResult = await client.evaluate(`(async () => {
				const lumina = app.plugins.plugins['lumina'];
				const tools = lumina.mcpManager.getAllTools();
				const searchTool = tools.find(t => t.name === 'search_notes');
				if (!searchTool) return { success: false, reason: 'no search_notes tool' };

				// RAG 포함 경로 설정이 있는 경우 허용된 하위 경로에 임시 노트를 생성
				const activeProj = lumina.settings.projects?.list?.find(p => p.id === lumina.settings.projects?.activeProjectId);
				const ragIncluded = (activeProj?.ragIncludedPaths || [])
					.map(p => (p || '').trim().replace(/\\\\/g, '/').replace(/^\\/+|\\/+$/g, ''))
					.filter(Boolean);
				const respectRag = lumina.settings.mcp?.agentRespectRagExclusions !== false;
				const baseFolder = respectRag && ragIncluded.length > 0 ? ragIncluded[0] : '';
				if (baseFolder) {
					let cur = '';
					for (const seg of baseFolder.split('/').filter(Boolean)) {
						cur = cur ? cur + '/' + seg : seg;
						if (!app.vault.getAbstractFileByPath(cur)) {
							await app.vault.createFolder(cur);
						}
					}
				}

				const tempPath = (baseFolder ? baseFolder + '/' : '') + '__lumina_search_test__.md';
				const existing = app.vault.getAbstractFileByPath(tempPath);
				if (existing) await app.vault.delete(existing, true);

				const token = '__lumina_e2e_search_token_' + Date.now() + '__';
				await app.vault.create(tempPath, '# Lumina MCP Search Test\\n\\n' + token);

				try {
					const start = Date.now();
					const res = await lumina.mcpManager.callTool(searchTool._serverId, 'search_notes', { query: token });
					const text = res?.content?.[0]?.text || '';
					return {
						success: !res?.isError && text.includes(tempPath),
						snippet: text.split('\\n')[0],
						duration: Date.now() - start
					};
				} finally {
					const tempFile = app.vault.getAbstractFileByPath(tempPath);
					if (tempFile) await app.vault.delete(tempFile, true);
				}
			})()`);

			reporter.record(
				'Live Vault Search Tool Execution (search_notes)',
				searchToolResult.success,
				`${searchToolResult.snippet} (Latency: ${searchToolResult.duration}ms)`,
				Date.now() - t2
			);
		} catch (err) {
			reporter.record('Live Vault Search Tool Execution (search_notes)', false, err.message, Date.now() - t2);
		}

		// Test read_note tool (Success + Error Handling + RAG PathGuard Security Blocking)
		const t3 = Date.now();
		try {
			const readToolResult = await client.evaluate(`(async () => {
				const lumina = app.plugins.plugins['lumina'];
				const tools = lumina.mcpManager.getAllTools();
				const readTool = tools.find(t => t.name === 'read_note');
				if (!readTool) return { success: false, reason: 'no read_note tool' };

				const origRespectExclusions = lumina.settings.mcp.agentRespectRagExclusions;
				lumina.settings.mcp.agentRespectRagExclusions = true;

				const start = Date.now();
				let targetPath = '';
				let createdTemp = false;
				let excludedPath = '';
				let createdExcludedTemp = false;

				try {
					// 1. Read existing note (select a note permitted by RAG/path exclusion settings)
					const files = app.vault.getMarkdownFiles();
					const pathGuard = lumina.mcpManager?.pathGuard ?? lumina.mcpManager?.localServer?.pathGuard;
					const cleanPrefix = (p) => (p || '').trim().replace(/\\\\/g, '/').replace(/^\\/+|\\/+$/g, '').toLowerCase();
					const historyRoot = cleanPrefix(lumina.settings.chat.historyPath) || 'chathistory';
					const activeProj = lumina.settings.projects?.list?.find(p => p.id === lumina.settings.projects?.activeProjectId);
					const ragExcluded = (activeProj?.ragExcludedPaths || []).map(cleanPrefix).filter(Boolean);
					const ragIncluded = (activeProj?.ragIncludedPaths || []).map(cleanPrefix).filter(Boolean);
					const isFallbackAllowed = (filePath) => {
						const lower = filePath.toLowerCase();
						const matchesPrefix = (prefix) => lower === prefix || lower.startsWith(prefix + '/');
						if (ragIncluded.length > 0 && !ragIncluded.some(matchesPrefix)) return false;
						const defaultExcluded = ['templates', '_templates', 'chathistory', 'backups', historyRoot];
						return !defaultExcluded.some(matchesPrefix) && !ragExcluded.some(matchesPrefix);
					};

					const candidate = files.find(f => {
						if (f.stat && f.stat.size === 0) return false;
						if (pathGuard && typeof pathGuard.isAgentPathAllowed === 'function') {
							return pathGuard.isAgentPathAllowed(f.path, lumina);
						}
						return isFallbackAllowed(f.path);
					});

					targetPath = candidate?.path || '';
					if (!targetPath) {
						targetPath = '__lumina_read_test__.md';
						await app.vault.create(targetPath, '# Lumina MCP Read Test\\nLine 2\\nLine 3');
						createdTemp = true;
					}

					// 2. Locate or create a note in an excluded path (verify RAG PathGuard security blocking)
					excludedPath = files.find(f => {
						if (pathGuard && typeof pathGuard.isAgentPathAllowed === 'function') {
							return !pathGuard.isAgentPathAllowed(f.path, lumina);
						}
						return !isFallbackAllowed(f.path);
					})?.path || '';
					if (!excludedPath) {
						const historyFolder = (lumina.settings.chat.historyPath || 'chatHistory').trim().replace(/\\\\/g, '/').replace(/^\\/+|\\/+$/g, '') || 'chatHistory';
						let cur = '';
						for (const seg of historyFolder.split('/').filter(Boolean)) {
							cur = cur ? cur + '/' + seg : seg;
							if (!app.vault.getAbstractFileByPath(cur)) {
								await app.vault.createFolder(cur);
							}
						}
						excludedPath = historyFolder + '/__lumina_excluded_test__.md';
						await app.vault.create(excludedPath, '# Excluded note');
						createdExcludedTemp = true;
					}

					// Test A: Normal note read
					const existRes = await lumina.mcpManager.callTool(readTool._serverId, 'read_note', { path: targetPath, endLine: 5 });
					const existText = existRes?.content?.[0]?.text || '';
					const existSuccess = !existRes?.isError && existText.length > 0;

					// Test B: Read non-existent note (verify not found error handling)
					const nonExistRes = await lumina.mcpManager.callTool(readTool._serverId, 'read_note', { path: '__non_existent_note_12345__.md' });
					const nonExistSuccess = nonExistRes?.isError === true;

					// Test C: Read excluded note (verify RAG PathGuard security blocks unauthorized path)
					const excludedRes = await lumina.mcpManager.callTool(readTool._serverId, 'read_note', { path: excludedPath });
					const excludedMsg = excludedRes?.content?.[0]?.text || '';
					const excludedSuccess = excludedRes?.isError === true && (excludedMsg.includes('제한된 경로') || excludedMsg.toLowerCase().includes('restricted'));

					return {
						success: existSuccess && nonExistSuccess && excludedSuccess,
						existSnippet: existText.split('\\n')[0],
						nonExistHandled: nonExistSuccess,
						excludedBlocked: excludedSuccess,
						duration: Date.now() - start
					};
				} finally {
					lumina.settings.mcp.agentRespectRagExclusions = origRespectExclusions;
					if (createdTemp && targetPath) {
						const tempFile = app.vault.getAbstractFileByPath(targetPath);
						if (tempFile) await app.vault.delete(tempFile);
					}
					if (createdExcludedTemp && excludedPath) {
						const tempFile = app.vault.getAbstractFileByPath(excludedPath);
						if (tempFile) await app.vault.delete(tempFile);
					}
				}
			})()`);

			reporter.record(
				'Live Vault Note Read & Error Handling (read_note)',
				readToolResult.success,
				`Existing: "${readToolResult.existSnippet?.slice(0, 30)}...", NonExist: ${readToolResult.nonExistHandled}, ExcludedBlocked: ${readToolResult.excludedBlocked} (Latency: ${readToolResult.duration}ms)`,
				Date.now() - t3
			);
		} catch (err) {
			reporter.record('Live Vault Note Read & Error Handling (read_note)', false, err.message, Date.now() - t3);
		}

		// Test security guard: Read mode blocks mutating tools
		const tSecurity = Date.now();
		try {
			const guardResult = await client.evaluate(`(async () => {
				const lumina = app.plugins.plugins['lumina'];
				const origMode = lumina.settings.chat.agentExecutionMode;
				lumina.settings.chat.agentExecutionMode = 'read';
				try {
					const tools = lumina.mcpManager.getAllTools();
					const createTool = tools.find(t => t.name === 'create_note');
					if (!createTool) return { success: false, reason: 'no create_note tool' };

					const res = await lumina.mcpManager.callTool(createTool._serverId, 'create_note', {
						path: '__lumina_security_test__.md',
						content: 'test'
					});
					const blockedMsg = /수정 모드|Edit Mode|Read Mode|읽기 모드|編輯模式|編集モード/i.test(res?.content?.[0]?.text || '');
					const notCreated = !app.vault.getAbstractFileByPath('__lumina_security_test__.md');
					return { success: res?.isError === true && blockedMsg && notCreated, reason: res?.content?.[0]?.text, notCreated };
				} finally {
					lumina.settings.chat.agentExecutionMode = origMode;
					const leaked = app.vault.getAbstractFileByPath('__lumina_security_test__.md');
					if (leaked) { try { await app.vault.delete(leaked, true); } catch {} }
				}
			})()`);

			reporter.record(
				'Security Guard: Read Mode Blocks Mutating Tools',
				guardResult.success,
				guardResult.success ? 'create_note blocked in read mode as expected' : `Failed: ${guardResult.reason}`,
				Date.now() - tSecurity
			);
		} catch (err) {
			reporter.record('Security Guard: Read Mode Blocks Mutating Tools', false, err.message, Date.now() - tSecurity);
		}

		// Test HITL Approval flow & mutating tool execution in edit mode (physicalClick)
		const tHitl = Date.now();
		try {
			const origMode = await client.evaluate(`(() => {
				const lumina = app.plugins.plugins['lumina'];
				const prev = lumina.settings.chat.agentExecutionMode;
				lumina.settings.chat.agentExecutionMode = 'edit';
				return prev;
			})()`);
			try {
				const initHitl = await client.evaluate(`(async () => {
					const lumina = app.plugins.plugins['lumina'];
					app.commands.executeCommandById('lumina:open-chat');
					await new Promise(r => setTimeout(r, 400));
					const createTool = lumina.mcpManager.getAllTools().find(t => t.name === 'create_note');
					if (!createTool) return { ready: false, reason: 'no create_note tool' };

					window.__e2eHitlState = { finished: false, result: null, error: null };
					lumina.mcpManager.callTool(createTool._serverId, 'create_note', {
						path: '__lumina_e2e_mcp_test__.md',
						content: '# Lumina E2E Note\\nCreated by MCP tool'
					}).then(res => {
						window.__e2eHitlState = { finished: true, result: res, error: null };
					}).catch(err => {
						window.__e2eHitlState = { finished: true, result: null, error: String(err) };
					});
					return { ready: true };
				})()`);

				let approved = false;
				if (initHitl?.ready) {
					for (let i = 0; i < 25; i++) {
						await sleep(100);
						const doneEarly = await client.evaluate(`Boolean(window.__e2eHitlState?.finished)`);
						if (doneEarly) break;
						const hasAcceptBtn = await client.evaluate(`Boolean(document.querySelector('.lumina-inline-approval-card button.mod-cta'))`);
						if (hasAcceptBtn) {
							await input.click('.lumina-inline-approval-card button.mod-cta');
							approved = true;
							break;
						}
					}
				}

				const hitlResult = await client.evaluate(`(async () => {
					for (let i = 0; i < 25; i++) {
						if (window.__e2eHitlState?.finished) break;
						await new Promise(r => setTimeout(r, 100));
					}
					const state = window.__e2eHitlState;
					const toolResult = state?.result;
					delete window.__e2eHitlState;
					const file = app.vault.getAbstractFileByPath('__lumina_e2e_mcp_test__.md');
					const fileExists = !!file;
					let snippet = '';
					if (fileExists) {
						snippet = await app.vault.read(file);
						await app.vault.delete(file, true);
					}
					const hasTitle = snippet.includes('# Lumina E2E Note');
					const hasBody = snippet.includes('Created by MCP tool');
					return {
						success: ${JSON.stringify(approved)} && Boolean(state?.finished) && !state?.error && fileExists && !toolResult?.isError && hasTitle && hasBody,
						approved: ${JSON.stringify(approved)},
						fileExists,
						hasTitle,
						hasBody,
						error: state?.error || null,
					};
				})()`);

				reporter.record(
					'HITL Approval & Live Note Creation (create_note)',
					hitlResult.success,
					`Approval received: ${hitlResult.approved}, Vault file created: ${hitlResult.fileExists}, ContentVerified: ${hitlResult.hasTitle && hitlResult.hasBody}`,
					Date.now() - tHitl
				);
			} finally {
				await client.evaluate(`(() => {
					const lumina = app.plugins.plugins['lumina'];
					if (lumina) lumina.settings.chat.agentExecutionMode = ${JSON.stringify(origMode || 'read')};
					delete window.__e2eHitlState;
				})()`).catch(() => {});
			}
		} catch (err) {
			reporter.record('HITL Approval & Live Note Creation (create_note)', false, err.message, Date.now() - tHitl);
		} finally {
			// Guarantee cleanup of test file and leaf
			await client.evaluate(`(async () => {
				const p = '__lumina_e2e_mcp_test__.md';
				const f = app.vault.getAbstractFileByPath(p);
				if (f) await app.vault.delete(f, true);
				app.workspace.getLeavesOfType('lumina-chat').forEach(l => l.detach());
			})()`);
		}
	}

	// ─── SUITE 10: Live LLM Provider Test (--live-llm / --live-llm-only 옵트인) ─
		if (includeLiveLlm) {
			await runLiveLlmSuite(client, input, reporter);
		}

	// ─── SUITE 11~16: Agent Skills, Long-Term Memory, Core Features & Pro Suites ─
		await runAgentSkillsSuite(client, input, reporter, mockServer);
		await runLongTermMemorySuite(client, input, reporter, mockServer);
		await runCoreFeaturesSuite(client, input, reporter, mockServer);
		await runExtendedCoverageSuite(client, input, reporter, mockServer);
		await runSecurityAndCoverageSuite(client, input, reporter, mockServer);
		await runAllProSuites(client, input, reporter, mockServer, { requiredMode });
		await runMobileSuite(client, input, reporter, mockServer, { requiredMode });
		return await finishRun();
	} finally {
		if (runtimeMonitor) await runtimeMonitor.stop().catch(() => {});
		await cleanupSkillArtifacts(client).catch(() => {});
		await cleanupMemoryArtifacts(client).catch(() => {});
		await cleanupCoreFeatureArtifacts(client).catch(() => {});
		await cleanupExtendedArtifacts(client).catch(() => {});
		await cleanupSecurityCoverageArtifacts(client).catch(() => {});
		await cleanupCaptureArtifacts(client).catch(() => {});
		await cleanupResearchArtifacts(client).catch(() => {});
		await cleanupDailyArtifacts(client).catch(() => {});
		await cleanupProMcpArtifacts(client).catch(() => {});
		await cleanupProArtifacts(client).catch(() => {});
		await restoreVaultConfigSnapshot(client).catch(() => {});
		if (mockServer) await mockServer.close().catch(() => {});
		client.close();
	}
}

/**
 * 실제 Lumina Chat UI / ChatController 경로를 통해 활성 LLM 프로바이더 응답을 검증합니다.
 * (`--live-llm` 또는 `--live-llm-only` 지정 시 실행, 타 프로바이더 폴백 없이 단일 활성 프로바이더만 검증)
 */
async function runLiveLlmSuite(client, input, reporter) {
	reporter.startSuite('Live LLM Provider (Real Chat UI Completion)');
	const t0 = Date.now();
	try {
		const activeCheck = await client.evaluate(`(() => {
			const lumina = app.plugins.plugins['lumina'];
			if (!lumina) return { ok: false, reason: 'Lumina plugin not loaded' };
			const providers = lumina.settings.connections.providers || [];
			const activeProject = lumina.settings.projects?.list?.find(p => p.id === lumina.settings.projects?.activeProjectId);
			const activeId = activeProject?.defaultProviderId || lumina.settings.connections.taskProviderId || providers[0]?.id;
			const prov = providers.find(p => p.id === activeId);
			if (!prov) return { ok: false, reason: 'No active LLM provider configured' };
			if (typeof prov.type === 'string' && prov.type.startsWith('cli-')) {
				return { ok: false, reason: 'Active provider is CLI (' + prov.type + '), HTTP/SDK provider required' };
			}
			const isLocalOrCustom = prov.type === 'ollama' || prov.type === 'lmstudio' || prov.type === 'custom';
			const rawSecret = app.secretStorage?.getSecret('lumina-provider-' + prov.id) || prov.credential || '';
			if (isLocalOrCustom && !(prov.baseUrl || '').trim() && prov.type === 'custom') {
				return { ok: false, reason: 'Custom provider baseUrl is missing' };
			}
			if (!isLocalOrCustom && !rawSecret.trim()) {
				return { ok: false, reason: 'Active provider (' + prov.type + ') has no credential configured' };
			}
			return {
				ok: true,
				providerType: prov.type,
				providerId: prov.id,
				modelId: activeProject?.defaultModelId || lumina.settings.connections.taskModelId || prov.availableModels?.[0] || '',
			};
		})()`);

		if (!activeCheck?.ok) {
			reporter.record('Live LLM Provider Completion (Chat UI)', false, activeCheck?.reason || 'Active provider check failed', Date.now() - t0);
			return;
		}

		await client.evaluate(`app.commands.executeCommandById('lumina:open-chat')`);
		const mountDeadline = Date.now() + 8000;
		let mounted = false;
		while (Date.now() < mountDeadline) {
			mounted = await client.evaluate(`Boolean(document.querySelector('.lumina-chat__input-area textarea'))`);
			if (mounted) break;
			await sleep(100);
		}
		if (!mounted) {
			throw new Error('Chat view textarea did not mount');
		}

		await dismissObsidianNotices(client);
		if (await client.evaluate(`document.querySelectorAll('.lumina-message').length > 0`)) {
			await physicalClickWithOcclusion(client, input, '.lumina-chat__actions .lumina-chat__icon-btn:has(svg.lumina-message-plus)');
			await sleep(250);
		}

		const beforeCount = await client.evaluate(`document.querySelectorAll('.lumina-message--assistant').length`);
		const filled = await client.evaluate(`(() => {
			const ta = document.querySelector('.lumina-chat__input-area textarea');
			if (!ta) return false;
			ta.focus();
			const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set;
			if (setter) setter.call(ta, 'Say "PONG" and nothing else.');
			else ta.value = 'Say "PONG" and nothing else.';
			ta.dispatchEvent(new Event('input', { bubbles: true }));
			return true;
		})()`);
		if (!filled) {
			throw new Error('Failed to fill Chat textarea');
		}

		await sleep(150);
		await dismissObsidianNotices(client);
		await physicalClickWithOcclusion(client, input, '.lumina-chat__send-btn:not(.lumina-chat__send-btn--cancel)');

		const replyDeadline = Date.now() + 45000;
		let replyResult = null;
		while (Date.now() < replyDeadline) {
			replyResult = await client.evaluate(`(() => {
				const msgs = Array.from(document.querySelectorAll('.lumina-message--assistant'));
				if (msgs.length <= ${beforeCount}) return null;
				const streaming = msgs.some((m) => m.classList.contains('is-streaming'));
				const hasCancel = Boolean(document.querySelector('.lumina-chat__send-btn--cancel'));
				if (streaming || hasCancel) return null;
				const last = msgs[msgs.length - 1];
				const text = (last?.querySelector('.lumina-message__content')?.textContent || last?.textContent || '').trim();
				if (text.length === 0) return null;
				return { text };
			})()`);
			if (replyResult) break;
			await sleep(200);
		}

		if (!replyResult) {
			throw new Error('Timed out waiting for Live LLM response via Chat UI');
		}

		const ok = !replyResult.text.includes('⚠️') && /pong/i.test(replyResult.text);
		reporter.record(
			'Live LLM Provider Completion (Chat UI)',
			ok,
			`[${activeCheck.providerType}] Model: ${activeCheck.modelId || 'default'}, Output: "${replyResult.text.slice(0, 120)}"`,
			Date.now() - t0,
		);
	} catch (err) {
		reporter.record('Live LLM Provider Completion (Chat UI)', false, err.message, Date.now() - t0);
	} finally {
		await client.evaluate(`app.workspace.getLeavesOfType('lumina-chat').forEach((l) => l.detach())`).catch(() => {});
	}
}

/**
 * Pro 권한 게이트 감지 결과에 따라 Desktop Pro 또는 Freemium 스위트를 실행합니다.
 */
async function runAllProSuites(client, input, reporter, mockServer, options = {}) {
	const { mode } = await runProEntitlementGateSuite(client, input, reporter, {
		requiredMode: options.requiredMode ?? null,
	});

	if (mode === 'freemium') {
		await runFreemiumSuite(client, input, reporter, mockServer);
	} else if (mode === 'pro-active') {
		await runSplitChatProSuite(client, input, reporter, mockServer);
		await runBatchStudioProSuite(client, input, reporter, mockServer);
		await runVoiceToNoteProSuite(client, input, reporter, mockServer);
		await runVaultHealthProSuite(client, input, reporter, mockServer);
		await runCaptureProSuite(client, input, reporter, mockServer);
		await runResearchProSuite(client, input, reporter, mockServer);
		await runDailyProSuite(client, input, reporter, mockServer);
	} else {
		reporter.record('Pro Suite Mode Dispatch', false, `Unexpected entitlement mode: ${String(mode)}`, 0);
	}
}

/**
 * SUITE 15: 모바일 환경 에뮬레이션 및 호환성 검증 스위트
 * - CDP 모바일 뷰포트(390x844) + 터치 에뮬레이션
 * - Platform.isMobile = true 전환 및 Node.js 전용 모듈(path, http, child_process 등) require 차단 상태에서 콜드 부팅
 * - 모바일 설정 탭(로컬/CLI 프로바이더 필터링, RAG 클라우드 임베딩 선택기 노출, MCP 로컬/외부 서버 숨김)
 * - 모바일 채팅 뷰(MCP 팝업 데스크탑 항목 숨김, .is-mobile 터치 액션 버튼 상시 노출)
 */
async function runMobileSuite(client, input, reporter, mockServer, options = {}) {
	reporter.startSuite('Mobile Environment Emulation & Compatibility');
	const tMobileStart = Date.now();

	try {
		// 1. CDP 모바일 뷰포트 및 터치 에뮬레이션 활성화
		await client.send('Emulation.setDeviceMetricsOverride', {
			width: 390,
			height: 844,
			deviceScaleFactor: 3,
			mobile: true,
		});
		await client.send('Emulation.setTouchEmulationEnabled', {
			enabled: true,
			maxTouchPoints: 5,
		});

		// 2. 모바일 모드 전환 + Node.js built-in require 차단 훅 + 플러그인 콜드 리로드
		const tBoot = Date.now();
		const bootResult = await client.evaluate(`(async () => {
			// 원본 상태 백업 (window.__luminaMobileE2EBackup)
			const luminaBefore = app.plugins.plugins['lumina'];
			const manifestObj = app.plugins.manifests['lumina'];
			const adapter = app.vault.adapter;
			const origAdapterRead = adapter.read.bind(adapter);
			const origAdapterGetBasePath = typeof adapter.getBasePath === 'function' ? adapter.getBasePath.bind(adapter) : null;
			// 시크릿이 평문으로 저장되지 않도록 원본 디스크 data.json 원문도 별도 백업 (커스텀 configDir 대응)
			const dataJsonPath = (app.vault.configDir || '.obsidian') + '/plugins/lumina/data.json';
			let rawDataJson = null;
			try {
				rawDataJson = await origAdapterRead(dataJsonPath);
			} catch {}

			window.__luminaMobileE2EBackup = {
				appIsMobile: app.isMobile,
				manifestIsDesktopOnly: manifestObj ? manifestObj.isDesktopOnly : true,
				leftSplitCollapsed: Boolean(app.workspace.leftSplit?.collapsed),
				rightSplitCollapsed: Boolean(app.workspace.rightSplit?.collapsed),
				bodyClasses: {
					isMobile: document.body.classList.contains('is-mobile'),
					isPhone: document.body.classList.contains('is-phone'),
					isDesktop: document.body.classList.contains('is-desktop'),
				},
				origRequire: window.require,
				origAdapterRead,
				origAdapterGetBasePath,
				settingsJson: luminaBefore ? JSON.stringify(luminaBefore.settings) : null,
				rawDataJson,
			};

			// 플러그인 언로드
			if (app.plugins.enabledPlugins.has('lumina')) {
				await app.plugins.disablePlugin('lumina');
				await new Promise(r => setTimeout(r, 200));
			}

			// require.cache에서 lumina 번들 제거
			if (window.require && window.require.cache) {
				for (const k of Object.keys(window.require.cache)) {
					if (k.includes('obsidian-lumina') || k.includes('plugins/lumina')) {
						delete window.require.cache[k];
					}
				}
			}

			// 이전 빌드에서 남아 있는 Lumina Svelte 스타일 태그를 제거하여 새 번들의 CSS가 정상 주입되도록 보장
			document.head.querySelectorAll('style[id^="svelte-"]').forEach((el) => {
				if ((el.textContent || '').includes('lumina-')) el.remove();
			});

			// app 및 body 클래스를 모바일로 전환 (manifest.isDesktopOnly도 메모리에서 임시 해제)
			window.__luminaForceMobilePlatform = true;
			app.isMobile = true;
			if (manifestObj) manifestObj.isDesktopOnly = false;
			document.body.classList.remove('is-desktop');
			document.body.classList.add('is-mobile', 'is-phone');
			// 데스크탑 Obsidian DOM에는 WorkspaceMobile의 .mod-visible 관리자가 없으므로
			// 모바일 에뮬레이션 동안 활성 rootSplit 및 확장된 우측 사이드바 드로어만 표시되도록 임시 스타일 주입 (finally에서 제거)
			let mobileCompatStyle = document.getElementById('__lumina-mobile-e2e-compat__');
			if (!mobileCompatStyle) {
				mobileCompatStyle = document.createElement('style');
				mobileCompatStyle.id = '__lumina-mobile-e2e-compat__';
				mobileCompatStyle.textContent = [
					'body.is-phone .mod-root .workspace-tabs.mod-active { display: flex !important; }',
					'body.is-phone .workspace:not(.is-right-sidedock-collapsed) .workspace-split.mod-right-split:not(.is-sidedock-collapsed) { display: flex !important; position: fixed !important; inset: 0 !important; width: 100vw !important; max-width: 100vw !important; height: 100vh !important; z-index: 20 !important; background: var(--background-primary); }',
					'body.is-phone .workspace:not(.is-right-sidedock-collapsed) .workspace-split.mod-right-split:not(.is-sidedock-collapsed) .workspace-tabs { display: flex !important; width: 100% !important; height: 100% !important; }',
					'body.is-phone .workspace:not(.is-right-sidedock-collapsed) .workspace-split.mod-right-split:not(.is-sidedock-collapsed) .workspace-leaf.mod-active { display: flex !important; width: 100% !important; height: 100% !important; }',
				].join('\\n');
				document.head.appendChild(mobileCompatStyle);
			}
			app.workspace.rightSplit?.collapse?.();

			// 이미 로드된 __luminaObsidianMod가 있으면 즉시 Platform도 모바일로 전환
			if (window.__luminaObsidianMod && window.__luminaObsidianMod.Platform) {
				const p = window.__luminaObsidianMod.Platform;
				if (!window.__luminaOrigPlatform) {
					window.__luminaOrigPlatform = {
						isMobile: p.isMobile,
						isDesktop: p.isDesktop,
						isDesktopApp: p.isDesktopApp,
						isMobileApp: p.isMobileApp,
						isPhone: p.isPhone,
						isIosApp: p.isIosApp,
					};
				}
				Object.defineProperty(p, 'isMobile', { value: true, configurable: true, writable: true });
				Object.defineProperty(p, 'isDesktop', { value: false, configurable: true, writable: true });
				Object.defineProperty(p, 'isDesktopApp', { value: false, configurable: true, writable: true });
				Object.defineProperty(p, 'isMobileApp', { value: true, configurable: true, writable: true });
				Object.defineProperty(p, 'isPhone', { value: true, configurable: true, writable: true });
				Object.defineProperty(p, 'isIosApp', { value: true, configurable: true, writable: true });
			}

			// Obsidian eval 소스(# sourceURL=plugin:lumina) 및 경로 기반 스택 프레임 판별
			const isFromLuminaStack = (stack) => {
				return stack.includes('plugin:lumina')
					|| stack.includes('plugins/lumina')
					|| stack.includes('obsidian-lumina')
					|| stack.includes('eval at loadPlugin');
			};
			window.__luminaMobileE2EIsFromLuminaStack = isFromLuminaStack;

			// CapacitorAdapter(모바일) 환경 시뮬레이션: Lumina 스택에서의 getBasePath 호출만 차단·기록
			const blockedGetBasePathCalls = [];
			window.__luminaMobileE2EBlockedGetBasePath = blockedGetBasePathCalls;
			if (origAdapterGetBasePath) {
				adapter.getBasePath = function() {
					const stack = (new Error().stack || '');
					if (isFromLuminaStack(stack)) {
						blockedGetBasePathCalls.push(stack.split('\\n')[1]?.trim() || 'lumina');
						throw new Error('Mobile WebView simulation: FileSystemAdapter.getBasePath is not available');
					}
					return origAdapterGetBasePath();
				};
			}

			// Node.js / Electron 전용 모듈 require 차단 훅 설치 (Lumina 번들에서 호출 시 기록 및 예외 발생)
			const origReq = window.__luminaMobileE2EBackup.origRequire;
			const blockedModules = new Set([
				'path', 'node:path',
				'child_process', 'node:child_process',
				'http', 'node:http',
				'https', 'node:https',
				'http2', 'node:http2',
				'net', 'node:net',
				'crypto', 'node:crypto',
				'stream', 'node:stream',
				'fs', 'node:fs',
				'os', 'node:os',
				'buffer', 'node:buffer',
				'util', 'node:util',
				'zlib', 'node:zlib',
				'url', 'node:url',
				'events', 'node:events',
				'electron', 'node:electron',
				'worker_threads', 'node:worker_threads',
				'perf_hooks', 'node:perf_hooks',
				'tty', 'node:tty',
				'dns', 'node:dns',
				'tls', 'node:tls',
			]);
			const blockedCalls = [];
			window.__luminaMobileE2EBlockedRequire = blockedCalls;
			const hookedRequire = function(modId) {
				if (blockedModules.has(modId)) {
					const stack = (new Error().stack || '');
					if (isFromLuminaStack(stack)) {
						blockedCalls.push(modId);
						throw new Error('Mobile WebView simulation: Node module "' + modId + '" is not available');
					}
				}
				return origReq.apply(this, arguments);
			};
			Object.assign(hookedRequire, origReq);
			hookedRequire.cache = origReq.cache;
			hookedRequire.resolve = origReq.resolve;
			window.require = hookedRequire;

			// 훅 셀프 체크: plugin:lumina 스택 매칭 및 차단 예외 동작 확인 후 카운터 초기화
			const hookSelfCheckOk = Boolean(
				isFromLuminaStack('at load (plugin:lumina:1:1)') &&
				(() => {
					try {
						const fn = new Function('return window.require("child_process");//# sourceURL=plugin:lumina');
						fn();
						return false;
					} catch {
						return blockedCalls.length > 0;
					}
				})()
			);
			blockedCalls.length = 0;
			blockedGetBasePathCalls.length = 0;

			// 모바일 상태에서 Lumina 콜드 부팅
			await app.plugins.enablePlugin('lumina');
			await new Promise(r => setTimeout(r, 600));

			const lumina = app.plugins.plugins['lumina'];
			const Platform = window.__luminaObsidianMod?.Platform;
			const isMobileFlag = Boolean(Platform && Platform.isMobile && !Platform.isDesktop);
			const prevAgentEnabled = lumina?.settings?.chat?.agentEnabled;
			if (lumina?.settings?.chat) {
				lumina.settings.chat.agentEnabled = true;
			}
			const tools = lumina?.mcpManager?.getAllTools?.() || [];
			if (lumina?.settings?.chat && prevAgentEnabled !== undefined) {
				lumina.settings.chat.agentEnabled = prevAgentEnabled;
			}
			const hasBuiltInTools = tools.length > 0;
			const hasShellTool = tools.some(t => t.name === 'run_shell_command');
			const localHttpServerStopped = !lumina?.mcpManager?.localServer;

			return {
				loaded: !!lumina,
				isMobileFlag,
				hookSelfCheckOk,
				platformHookMissing: !isMobileFlag,
				blockedCalls,
				blockedGetBasePathCalls,
				localHttpServerStopped,
				hasBuiltInTools,
				hasShellTool,
				toolCount: tools.length,
			};
		})()`);

		reporter.record(
			'Mobile Cold Boot, Zero Node.js Require & Built-in Agent Tool Filtering',
			bootResult.loaded &&
				bootResult.isMobileFlag &&
				bootResult.hookSelfCheckOk &&
				bootResult.blockedCalls.length === 0 &&
				bootResult.blockedGetBasePathCalls.length === 0 &&
				bootResult.localHttpServerStopped &&
				bootResult.hasBuiltInTools &&
				!bootResult.hasShellTool,
			bootResult.platformHookMissing
				? 'Platform hook missing (build with npm run build:dev or LUMINA_MOBILE_TEST=true npm run build)'
				: `Loaded: ${bootResult.loaded}, HookSelfCheck: ${bootResult.hookSelfCheckOk}, BlockedNodeRequires: ${bootResult.blockedCalls.length}, BlockedGetBasePath: ${bootResult.blockedGetBasePathCalls.length}, LocalHTTP: ${!bootResult.localHttpServerStopped ? 'running(ERR)' : 'stopped(OK)'}, Tools: ${bootResult.toolCount} (shell=${bootResult.hasShellTool})`,
			Date.now() - tBoot
		);

		// 3. 모바일 설정 탭 검증 (로컬/CLI 프로바이더 제외, RAG 클라우드 임베딩 선택기 노출, MCP 로컬/외부 서버 숨김)
		const tSettings = Date.now();
		const settingsResult = await client.evaluate(`(async () => {
			const lumina = app.plugins.plugins['lumina'];
			const origProviders = JSON.parse(JSON.stringify(lumina.settings.connections.providers || []));
			const origRagEnabled = lumina.settings.connections.ragEnabled;
			const origEmbedding = JSON.parse(JSON.stringify(lumina.settings.connections.embedding));

			try {
				if (lumina.settings.connections.providers.length === 0) {
					lumina.settings.connections.providers.push({
						id: 'mobile-e2e-temp-provider',
						type: 'openai',
						credential: '',
						availableModels: ['text-embedding-3-small'],
						isVerified: true,
					});
				}
				lumina.settings.connections.ragEnabled = false;
				lumina.settings.connections.embedding = { mode: 'auto', providerId: '', modelId: '' };

				app.setting.open();
				app.setting.openTabById('lumina');
				const deadline = Date.now() + 3000;
				while (Date.now() < deadline) {
					if (document.querySelector('.lumina-settings__nav-btn')) break;
					await new Promise(r => setTimeout(r, 100));
				}
				await new Promise(r => setTimeout(r, 200));

				const container = app.setting.activeTab?.containerEl;
				const initNavBtns = Array.from(container?.querySelectorAll('.lumina-settings__nav-btn') || []);
				if (initNavBtns[0] && !initNavBtns[0].classList.contains('is-active')) {
					initNavBtns[0].click();
					await new Promise(r => setTimeout(r, 200));
				}
				const providerSelect = container?.querySelector('.lumina-provider-card__setting-type select');
				const optionValues = Array.from(providerSelect?.options || []).map(o => o.value);
				const forbiddenTypes = ['ollama', 'lmstudio', 'cli-claude-code', 'cli-codex', 'cli-opencode', 'cli-antigravity'];
				const hasForbiddenProvider = optionValues.some(v => forbiddenTypes.includes(v));

				// 인라인 고급 접기(details.lumina-advanced-details) 내부에서 모바일 auto 잠금 상태에서도 클라우드 임베딩 선택기가 노출되는지 확인
				const ragAdvDetails = container?.querySelector('details.lumina-advanced-details');
				if (ragAdvDetails && !ragAdvDetails.hasAttribute('open')) {
					ragAdvDetails.querySelector('summary')?.click();
					await new Promise(r => setTimeout(r, 150));
				}
				const warningBoxes = container?.querySelectorAll('.lumina-settings__info-box--warning') || [];
				const hasEmbeddingSelectorInAdvanced =
					Boolean(ragAdvDetails?.hasAttribute('open')) &&
					Boolean(ragAdvDetails?.querySelector('.lumina-settings__info-box--warning')) &&
					Boolean(ragAdvDetails?.querySelector('select.dropdown option[value="auto"]')) &&
					warningBoxes.length >= 2;

				// MCP 탭 전환 → 모바일에서는 내장 에이전트/에이전트 스킬 섹션(헤딩 2개)만 노출되고 로컬/외부 서버는 숨겨져야 함
				const navBtns = Array.from(container?.querySelectorAll('.lumina-settings__nav-btn') || []);
				const mcpTabBtn = navBtns[3]; // connections(0), chat(1), rag(2), mcp(3)
				mcpTabBtn?.click();
				await new Promise(r => setTimeout(r, 200));

				const mcpHeadings = container?.querySelectorAll('.lumina-settings__section-heading') || [];
				const mcpAddServerCta = container?.querySelector('.lumina-setting-cta');
				const mcpMobileIsolated = mcpHeadings.length === 2 && !mcpAddServerCta;

				return {
					success: optionValues.length > 0 && !hasForbiddenProvider && hasEmbeddingSelectorInAdvanced && mcpMobileIsolated,
					optionCount: optionValues.length,
					hasForbiddenProvider,
					hasEmbeddingSelectorInAdvanced,
					warningCount: warningBoxes.length,
					mcpHeadingsCount: mcpHeadings.length,
					mcpMobileIsolated,
				};
			} finally {
				lumina.settings.connections.providers = origProviders;
				lumina.settings.connections.ragEnabled = origRagEnabled;
				lumina.settings.connections.embedding = origEmbedding;
				app.setting.close();
				// 모바일 모달 닫힘 애니메이션 완료까지 대기
				const closeDeadline = Date.now() + 1500;
				while (Date.now() < closeDeadline) {
					if (!document.querySelector('.modal-container')) break;
					await new Promise(r => setTimeout(r, 50));
				}
			}
		})()`);

		reporter.record(
			'Mobile Settings: Local/CLI Filtered, RAG Cloud Selector Accessible & MCP Tab Isolated',
			settingsResult.success,
			`CloudOptions: ${settingsResult.optionCount} (forbidden=${settingsResult.hasForbiddenProvider}), RAGSelectorVisible: ${settingsResult.hasEmbeddingSelectorInAdvanced} (warnings=${settingsResult.warningCount}), MCPHeadings: ${settingsResult.mcpHeadingsCount}`,
			Date.now() - tSettings
		);

		// 3-B. Synced Vault Resilience & Mobile Settings Responsive Overflow 검증
		const tSyncedSettings = Date.now();
		const syncedSettingsResult = await client.evaluate(`(async () => {
			const lumina = app.plugins.plugins['lumina'];
			const origProviders = JSON.parse(JSON.stringify(lumina.settings.connections.providers || []));
			const origRagEnabled = lumina.settings.connections.ragEnabled;
			const origEmbedding = JSON.parse(JSON.stringify(lumina.settings.connections.embedding));

			try {
				lumina.settings.connections.providers = [
					{
						id: 'sync-ollama',
						type: 'ollama',
						credential: '',
						availableModels: ['llama3'],
						isVerified: true,
					},
					{
						id: 'sync-cli',
						type: 'cli-claude-code',
						credential: '',
						availableModels: ['claude-sonnet-4'],
						isVerified: true,
					},
					{
						id: 'sync-openai-missing-key',
						type: 'openai',
						credential: '',
						availableModels: ['gpt-4o'],
						isVerified: true,
					},
				];
				lumina.settings.connections.ragEnabled = true;
				lumina.settings.connections.embedding = { mode: 'auto', providerId: '', modelId: '' };
				await lumina.saveSettings();

				app.setting.open();
				app.setting.openTabById('lumina');
				const navDeadline = Date.now() + 3000;
				while (Date.now() < navDeadline) {
					if (document.querySelector('.lumina-settings__nav-btn')) break;
					await new Promise(r => setTimeout(r, 100));
				}
				const container = app.setting.activeTab?.containerEl;
				const navBtns = Array.from(container?.querySelectorAll('.lumina-settings__nav-btn') || []);
				if (navBtns[0] && !navBtns[0].classList.contains('is-active')) {
					navBtns[0].click();
				}
				const deadline = Date.now() + 3000;
				while (Date.now() < deadline) {
					if (container?.querySelector('.lumina-provider-card')) break;
					await new Promise(r => setTimeout(r, 100));
				}
				await new Promise(r => setTimeout(r, 250));
				const desktopOnlyCards = container?.querySelectorAll('.lumina-provider-card.is-desktop-only-mobile').length || 0;
				const missingKeyCards = container?.querySelectorAll('.lumina-provider-card.is-missing-key').length || 0;
				const ragPreserved = lumina.settings.connections.ragEnabled === true;

				const cs = container ? getComputedStyle(container) : null;
				const padLeft = cs ? parseFloat(cs.paddingLeft || '0') : 999;
				const padRight = cs ? parseFloat(cs.paddingRight || '0') : 999;
				const noHorizontalOverflow = container ? container.scrollWidth <= container.clientWidth + 4 : false;
				const compactPadding = padLeft <= 20 && padRight <= 20;
				const offenders = [];
				if (container && !noHorizontalOverflow) {
					const cRect = container.getBoundingClientRect();
					for (const child of Array.from(container.querySelectorAll('*'))) {
						const r = child.getBoundingClientRect();
						if (r.right > cRect.right + 2) {
							offenders.push(String(child.tagName).toLowerCase() + '.' + String(child.className || '').trim().split(/\\s+/).slice(0, 2).join('.') + '=' + Math.round(r.right) + '/' + Math.round(r.width));
							if (offenders.length >= 3) break;
						}
					}
				}

				return {
					success: ragPreserved && desktopOnlyCards === 2 && missingKeyCards === 1 && noHorizontalOverflow && compactPadding,
					ragPreserved,
					desktopOnlyCards,
					missingKeyCards,
					noHorizontalOverflow,
					padLeft,
					padRight,
					scrollWidth: container?.scrollWidth ?? -1,
					clientWidth: container?.clientWidth ?? -1,
					offenders,
				};
			} finally {
				lumina.settings.connections.providers = origProviders;
				lumina.settings.connections.ragEnabled = origRagEnabled;
				lumina.settings.connections.embedding = origEmbedding;
				await lumina.saveSettings();
				app.setting.close();
				// 모바일 모달 닫힘 애니메이션 완료까지 대기
				const closeDeadline = Date.now() + 1500;
				while (Date.now() < closeDeadline) {
					if (!document.querySelector('.modal-container')) break;
					await new Promise(r => setTimeout(r, 50));
				}
			}
		})()`);

		reporter.record(
			'Mobile Synced Vault Resilience & Settings Responsive Overflow',
			syncedSettingsResult.success,
			`ragPreserved=${syncedSettingsResult.ragPreserved}, desktopOnlyCards=${syncedSettingsResult.desktopOnlyCards}, missingKeyCards=${syncedSettingsResult.missingKeyCards}, overflowOK=${syncedSettingsResult.noHorizontalOverflow} (${syncedSettingsResult.scrollWidth}/${syncedSettingsResult.clientWidth}), pad=(${syncedSettingsResult.padLeft},${syncedSettingsResult.padRight})${syncedSettingsResult.offenders?.length ? `, offenders=[${syncedSettingsResult.offenders.join(', ')}]` : ''}`,
			Date.now() - tSyncedSettings
		);

		// 3-C. Mobile ChatTab(자동완성 잠금+원본보존) & RagTab(모바일 경고+프로젝트 전환 무오류) 검증
		const tChatRagTabs = Date.now();
		const chatRagTabsResult = await client.evaluate(`(async () => {
			const lumina = app.plugins.plugins['lumina'];
			const origChatEnableAutocomplete = lumina.settings.chat.enableAutocomplete;
			const origTaskProviderId = lumina.settings.connections.taskProviderId;
			const origTaskModelId = lumina.settings.connections.taskModelId;
			const origProviders = JSON.parse(JSON.stringify(lumina.settings.connections.providers || []));
			const origRagEnabled = lumina.settings.connections.ragEnabled;
			const origEmbedding = JSON.parse(JSON.stringify(lumina.settings.connections.embedding));
			const origProjects = JSON.parse(JSON.stringify(lumina.settings.projects.list || []));
			const origActiveProj = lumina.settings.projects.activeProjectId;

			try {
				lumina.settings.connections.providers = [{
					id: 'mobile-chat-rag-prov',
					type: 'openai',
					credential: 'sk-test',
					availableModels: ['gpt-4o-mini'],
					isVerified: true,
				}];
				lumina.settings.connections.taskProviderId = 'mobile-chat-rag-prov';
				lumina.settings.connections.taskModelId = 'gpt-4o-mini';
				lumina.settings.chat.enableAutocomplete = true;
				lumina.settings.connections.ragEnabled = true;
				lumina.settings.connections.embedding = { mode: 'auto', providerId: '', modelId: '' };
				if (!lumina.settings.projects.list.some(p => p.id === '__mobile_e2e_proj__')) {
					lumina.settings.projects.list.push({
						id: '__mobile_e2e_proj__',
						name: 'Mobile E2E Project',
						historySubfolder: '',
						ragIncludedPaths: [],
						ragExcludedPaths: [],
					});
				}
				await lumina.saveSettings();

				app.setting.open();
				app.setting.openTabById('lumina');
				const navDeadline = Date.now() + 3000;
				while (Date.now() < navDeadline) {
					if (document.querySelector('.lumina-settings__nav-btn')) break;
					await new Promise(r => setTimeout(r, 100));
				}
				await new Promise(r => setTimeout(r, 200));

				const container = app.setting.activeTab?.containerEl;
				// Chat 탭(index 1) — refreshDisplay()로 DOM이 재렌더링되므로 클릭 후 재조회
				container?.querySelectorAll('.lumina-settings__nav-btn')?.[1]?.click();
				await new Promise(r => setTimeout(r, 200));
				const chatTabActive = Boolean(container?.querySelectorAll('.lumina-settings__nav-btn')?.[1]?.classList.contains('is-active'));
				const chatTabNoOverflow = container ? container.clientWidth > 0 && container.scrollWidth <= container.clientWidth + 4 : false;
				const subSettingsHidden = chatTabActive && !container?.querySelector('.lumina-autocomplete-prompt-setting');
				const originalAutocompletePreserved = lumina.settings.chat.enableAutocomplete === true;

				// Rag 탭(index 2) — 클릭 후 재조회로 활성 상태 확인
				container?.querySelectorAll('.lumina-settings__nav-btn')?.[2]?.click();
				await new Promise(r => setTimeout(r, 200));
				const ragTabActive = Boolean(container?.querySelectorAll('.lumina-settings__nav-btn')?.[2]?.classList.contains('is-active'));
				const ragWarnings = container?.querySelectorAll('.lumina-settings__info-box--warning')?.length || 0;
				const ragTabNoOverflow = container ? container.clientWidth > 0 && container.scrollWidth <= container.clientWidth + 4 : false;

				// 프로젝트 전환 버튼 클릭 시 모바일 auto 상태에서 실제 activeProjectId가 전환되고 indexer를 띄우지 않아야 함
				const activateBtns = Array.from(container?.querySelectorAll('.lumina-feature-card button') || [])
					.filter(b => b.textContent?.trim() && !b.querySelector('svg'));
				let switchCompleted = false;
				if (activateBtns.length > 0) {
					activateBtns[activateBtns.length - 1].click();
					await new Promise(r => setTimeout(r, 250));
					switchCompleted =
						lumina.settings.projects.activeProjectId === '__mobile_e2e_proj__' &&
						!lumina.indexer;
				}

				return {
					success: chatTabNoOverflow && subSettingsHidden && originalAutocompletePreserved && ragTabActive && ragWarnings >= 1 && ragTabNoOverflow && switchCompleted,
					chatTabNoOverflow,
					subSettingsHidden,
					originalAutocompletePreserved,
					ragTabActive,
					ragWarnings,
					ragTabNoOverflow,
					switchCompleted,
				};
			} finally {
				lumina.settings.chat.enableAutocomplete = origChatEnableAutocomplete;
				lumina.settings.connections.taskProviderId = origTaskProviderId;
				lumina.settings.connections.taskModelId = origTaskModelId;
				lumina.settings.connections.providers = origProviders;
				lumina.settings.connections.ragEnabled = origRagEnabled;
				lumina.settings.connections.embedding = origEmbedding;
				lumina.settings.projects.list = origProjects;
				lumina.settings.projects.activeProjectId = origActiveProj;
				await lumina.saveSettings();
				app.setting.close();
				// 모바일 모달 닫힘 애니메이션 완료까지 대기
				const closeDeadline = Date.now() + 1500;
				while (Date.now() < closeDeadline) {
					if (!document.querySelector('.modal-container')) break;
					await new Promise(r => setTimeout(r, 50));
				}
			}
		})()`);

		reporter.record(
			'Mobile ChatTab & RagTab: Autocomplete Locked Safely, RAG Warning & Project Switch',
			chatRagTabsResult.success,
			`ChatOverflowOK=${chatRagTabsResult.chatTabNoOverflow}, AutocompleteSubHidden=${chatRagTabsResult.subSettingsHidden}, OrigPreserved=${chatRagTabsResult.originalAutocompletePreserved}, RagWarnings=${chatRagTabsResult.ragWarnings}, RagOverflowOK=${chatRagTabsResult.ragTabNoOverflow}, SwitchSafe=${chatRagTabsResult.switchCompleted}`,
			Date.now() - tChatRagTabs
		);

		// 4. 모바일 채팅 뷰, ModelSelector 뷰포트 경계/필터링, MCP Quick Popup 및 터치 액션 버튼 상시 노출 검증
		const tChatUi = Date.now();
		const chatUiResult = await client.evaluate(`(async () => {
			const lumina = app.plugins.plugins['lumina'];
			const origProviders = JSON.parse(JSON.stringify(lumina.settings.connections.providers || []));
			const origProjects = JSON.parse(JSON.stringify(lumina.settings.projects.list || []));

			try {
				// CLI/로컬 프로바이더가 함께 존재해도 클라우드 모델만 노출되고, MCP 버튼이 활성화되는지 검증
				lumina.settings.connections.providers = [
					{
						id: 'mobile-chat-cloud-prov',
						type: 'openai',
						credential: 'sk-test',
						availableModels: ['gpt-4o'],
						isVerified: true,
					},
					{
						id: 'mobile-chat-ollama-prov',
						type: 'ollama',
						credential: '',
						availableModels: ['llama3'],
						isVerified: true,
					},
				];
				for (const proj of lumina.settings.projects.list) {
					proj.defaultProviderId = 'mobile-chat-cloud-prov';
					proj.defaultModelId = 'gpt-4o';
				}
				await lumina.saveSettings();

				app.workspace.getLeavesOfType('lumina-chat').forEach(l => l.detach());
				app.commands.executeCommandById('lumina:open-chat');
				const deadline = Date.now() + 3000;
				let commandOpened = false;
				while (Date.now() < deadline) {
					if (app.workspace.rightSplit?.collapsed) app.workspace.rightSplit.expand();
					const chatLeaf = app.workspace.getLeavesOfType('lumina-chat')[0];
					if (chatLeaf) {
						app.workspace.revealLeaf(chatLeaf);
						app.workspace.setActiveLeaf(chatLeaf, { focus: true });
					}
					const trig = document.querySelector('.lumina-model-selector__trigger');
					if (chatLeaf && document.querySelector('.lumina-chat') && trig && trig.getBoundingClientRect().width > 0) {
						commandOpened = true;
						break;
					}
					await new Promise(r => setTimeout(r, 100));
				}
				if (!commandOpened) {
					const diag = {
						leafCount: app.workspace.getLeavesOfType('lumina-chat').length,
						hasChatEl: Boolean(document.querySelector('.lumina-chat')),
						rightSplitCollapsed: Boolean(app.workspace.rightSplit?.collapsed),
						rightSplitWidth: Math.round(document.querySelector('.workspace-split.mod-right-split')?.getBoundingClientRect()?.width ?? -1),
						trigWidth: Math.round(document.querySelector('.lumina-model-selector__trigger')?.getBoundingClientRect()?.width ?? -1),
					};
					throw new Error('lumina:open-chat command failed to open visible mobile chat view (' + JSON.stringify(diag) + ')');
				}
				await new Promise(r => setTimeout(r, 300));

				// ModelSelector 드롭다운 경계(0 <= left, right <= 390) 및 데스크탑 전용(ollama/llama3) 제외 검증
				const modelTrigger = document.querySelector('.lumina-model-selector__trigger');
				modelTrigger?.click();
				await new Promise(r => setTimeout(r, 200));
				const modelDropdown = document.querySelector('.lumina-model-selector__dropdown');
				const ddRect = modelDropdown?.getBoundingClientRect();
				const dropdownInBounds = Boolean(modelDropdown && ddRect && ddRect.width > 0 && ddRect.height > 0 && ddRect.left >= 0 && ddRect.right <= 390);
				const dropdownItems = Array.from(modelDropdown?.querySelectorAll('.lumina-popup-selector__item') || []);
				const dropdownText = dropdownItems
					.map(el => (el.textContent || '').toLowerCase())
					.join(' | ');
				const desktopModelsExcluded =
					dropdownItems.length > 0 &&
					dropdownText.includes('gpt-4o') &&
					!dropdownText.includes('llama3') &&
					!dropdownText.includes('ollama');
				modelTrigger?.click();
				await new Promise(r => setTimeout(r, 100));

				// 채팅 하단 툴바에서 MCP(Agent & MCP Tools) 아이콘 버튼 클릭
				const mcpBtn = document.querySelector('.lumina-chat__toolbar-btn:has(svg.lucide-bot)');
				mcpBtn?.click();
				await new Promise(r => setTimeout(r, 200));

				const popup = document.querySelector('.lumina-mcp-popup');
				const hasAgentToggle = !!popup?.querySelector('.lumina-mcp-popup__item-agent');
				const hasDesktopAdvancedToggle = !!popup?.querySelector('.lumina-mcp-popup__advanced-toggle');
				const hasLocalServerToggle = !!popup?.querySelector('.lumina-mcp-popup__item-local');

				// 팝업 닫기
				mcpBtn?.click();
				await new Promise(r => setTimeout(r, 100));

				// 히스토리 항목이 0건인 볼트에서도 computed opacity를 실측할 수 있도록 임시 세션 1건 시드
				const cleanSeg = (s) => (s || '').trim().replace(/\\\\/g, '/').replace(/^\\/+|\\/+$/g, '');
				const rootHistDir = cleanSeg(lumina.settings.chat.historyPath) || 'chatHistory';
				const activeProj = lumina.settings.projects?.list?.find(p => p.id === lumina.settings.projects?.activeProjectId);
				const subDir = cleanSeg(activeProj?.historySubfolder);
				const histDir = subDir ? rootHistDir + '/' + subDir : rootHistDir;
				let curDir = '';
				for (const seg of histDir.split('/').filter(Boolean)) {
					curDir = curDir ? curDir + '/' + seg : seg;
					if (!app.vault.getAbstractFileByPath(curDir)) await app.vault.createFolder(curDir);
				}
				const tempHistPath = histDir + '/__lumina_mobile_opacity_e2e__.md';
				const existingTempHist = app.vault.getAbstractFileByPath(tempHistPath);
				if (existingTempHist) await app.vault.delete(existingTempHist, true);
				await app.vault.create(tempHistPath, ['---', 'id: mobile-opacity-e2e', 'title: "Mobile Opacity E2E"', 'created: ' + new Date().toISOString(), 'updated: ' + new Date().toISOString(), '---', '', 'Test'].join('\\n'));

				// 히스토리 버튼을 열어 ChatHistoryList 컴포넌트를 마운트시키고 .is-mobile CSS 규칙 및 computed opacity 확인
				const historySvg = document.querySelector('.lumina-chat__header svg.lucide-history');
				const historyBtn = historySvg?.closest('button');
				historyBtn?.click();
				let historyActionsEl = null;
				const histDead = Date.now() + 2500;
				while (Date.now() < histDead) {
					historyActionsEl = document.querySelector('.lumina-history__actions');
					if (historyActionsEl) break;
					await new Promise(r => setTimeout(r, 80));
				}

				const styleTags = Array.from(document.querySelectorAll('style'));
				const touchActionsVisible = styleTags.some(s => {
					const txt = s.textContent || '';
					return txt.includes('.is-mobile') &&
						(txt.includes('lumina-history__actions') || txt.includes('lumina-message__actions'));
				});
				const historyActionsOpacity = historyActionsEl ? getComputedStyle(historyActionsEl).opacity : null;
				const historyOpacityOk = Boolean(historyActionsEl) && historyActionsOpacity === '1';

				historyBtn?.click();
				await new Promise(r => setTimeout(r, 100));

				return {
					success: !!popup && hasAgentToggle && !hasDesktopAdvancedToggle && !hasLocalServerToggle && touchActionsVisible && dropdownInBounds && desktopModelsExcluded && historyOpacityOk,
					popupOpened: !!popup,
					hasAgentToggle,
					hasDesktopAdvancedToggle,
					hasLocalServerToggle,
					touchActionsVisible,
					dropdownInBounds,
					ddLeft: ddRect?.left ?? -1,
					ddRight: ddRect?.right ?? -1,
					ddWidth: ddRect?.width ?? -1,
					desktopModelsExcluded,
					historyActionsOpacity,
				};
			} finally {
				const cleanSeg = (s) => (s || '').trim().replace(/\\\\/g, '/').replace(/^\\/+|\\/+$/g, '');
				const rootHistDir = cleanSeg(lumina.settings.chat.historyPath) || 'chatHistory';
				const activeProj = lumina.settings.projects?.list?.find(p => p.id === lumina.settings.projects?.activeProjectId);
				const subDir = cleanSeg(activeProj?.historySubfolder);
				const histDir = subDir ? rootHistDir + '/' + subDir : rootHistDir;
				const tempHist = app.vault.getAbstractFileByPath(histDir + '/__lumina_mobile_opacity_e2e__.md');
				if (tempHist) { try { await app.vault.delete(tempHist, true); } catch {} }
				app.workspace.getLeavesOfType('lumina-chat').forEach(l => l.detach());
				app.workspace.rightSplit?.collapse?.();
				lumina.settings.connections.providers = origProviders;
				lumina.settings.projects.list = origProjects;
				await lumina.saveSettings();
			}
		})()`);

		reporter.record(
			'Mobile Chat UI: ModelSelector Bounds/Filter, MCP Isolation & Touch Opacity',
			chatUiResult.success,
			`Popup: ${chatUiResult.popupOpened}, ModelBounds: ${chatUiResult.dropdownInBounds} (${Math.round(chatUiResult.ddLeft)}..${Math.round(chatUiResult.ddRight)}, w=${Math.round(chatUiResult.ddWidth ?? -1)}), OllamaFiltered: ${chatUiResult.desktopModelsExcluded}, TouchCssRule: ${chatUiResult.touchActionsVisible}, HistoryOpacity: ${chatUiResult.historyActionsOpacity ?? 'n/a'}`,
			Date.now() - tChatUi
		);

		// 4-B. Mobile Built-in Agent Execution Without embeddingWorker (create_note & read_note)
		const tAgentExec = Date.now();
		const agentExecResult = await client.evaluate(`(async () => {
			const lumina = app.plugins.plugins['lumina'];
			const origAgentEnabled = lumina.settings.chat.agentEnabled;
			const origExecutionMode = lumina.settings.chat.agentExecutionMode;
			const origRespectExclusions = lumina.settings.mcp.agentRespectRagExclusions;
			const tempNotePath = '__lumina_mobile_agent_e2e__.md';
			const abortController = new AbortController();

			try {
				lumina.settings.chat.agentEnabled = true;
				lumina.settings.chat.agentExecutionMode = 'edit';
				lumina.settings.mcp.agentRespectRagExclusions = false;

				if (!document.querySelector('.lumina-chat')) {
					app.commands.executeCommandById('lumina:open-chat');
					const chatDeadline = Date.now() + 3000;
					while (Date.now() < chatDeadline) {
						if (document.querySelector('.lumina-chat')) break;
						await new Promise(r => setTimeout(r, 100));
					}
				}
				await new Promise(r => setTimeout(r, 250));

				const existing = app.vault.getAbstractFileByPath(tempNotePath);
				if (existing) {
					await app.vault.delete(existing, true);
				}

				const noWorker = lumina.embeddingWorker === null;
				const tools = lumina.mcpManager?.getAllTools?.() || [];
				const createTool = tools.find(t => t.name === 'create_note');
				const readTool = tools.find(t => t.name === 'read_note');
				if (!createTool || !readTool) {
					return { success: false, noWorker, approved: false, createError: false, readMatched: false, reason: 'missing create_note/read_note' };
				}

				const createPromise = lumina.mcpManager.callTool(
					createTool._serverId,
					'create_note',
					{
						path: tempNotePath,
						content: '# Mobile Agent E2E\\nExecuted without embeddingWorker',
					},
					abortController.signal,
				);

				let approved = false;
				for (let i = 0; i < 30; i++) {
					await new Promise(r => setTimeout(r, 100));
					const acceptBtn = document.querySelector('.lumina-inline-approval-card button.mod-cta');
					if (acceptBtn) {
						acceptBtn.click();
						approved = true;
						break;
					}
				}
				if (!approved) {
					abortController.abort();
				}

				let createTimerId = null;
				const createRes = await Promise.race([
					createPromise,
					new Promise((resolve) => {
						createTimerId = setTimeout(() => {
							abortController.abort();
							resolve({ isError: true, timedOut: true, content: [{ type: 'text', text: 'create_note timed out after 5000ms' }] });
						}, 5000);
					}),
				]);
				if (createTimerId !== null) clearTimeout(createTimerId);

				let readRes = null;
				let readText = '';
				if (approved && !createRes?.isError) {
					readRes = await lumina.mcpManager.callTool(readTool._serverId, 'read_note', {
						path: tempNotePath,
					});
					readText = readRes?.content?.[0]?.text || '';
				}
				const readMatched = readText.includes('Executed without embeddingWorker');
				const ok = noWorker && approved && !createRes?.isError && !readRes?.isError && readMatched;

				return {
					success: ok,
					noWorker,
					approved,
					createError: Boolean(createRes?.isError),
					readError: Boolean(readRes?.isError),
					readMatched,
				};
			} finally {
				abortController.abort();
				app.workspace.getLeavesOfType('lumina-chat').forEach(l => l.detach());
				app.workspace.rightSplit?.collapse?.();
				// 모바일 에뮬레이션 중 MarkdownView 생성 실패로 file/editor가 없는 손상 리프가 남을 수 있어 함께 정리
				app.workspace.getLeavesOfType('markdown').forEach(l => {
					if (l.view?.file?.path === tempNotePath || !l.view?.editor) l.detach();
				});
				const f = app.vault.getAbstractFileByPath(tempNotePath);
				if (f) {
					try { await app.vault.delete(f, true); } catch {}
				}
				lumina.settings.chat.agentEnabled = origAgentEnabled;
				lumina.settings.chat.agentExecutionMode = origExecutionMode;
				lumina.settings.mcp.agentRespectRagExclusions = origRespectExclusions;
				await lumina.saveSettings();
			}
		})()`);

		reporter.record(
			'Mobile Built-in Agent Execution (create_note & read_note without Worker)',
			agentExecResult.success,
			`NoWorker: ${agentExecResult.noWorker}, Approved: ${agentExecResult.approved}, CreateErr: ${agentExecResult.createError}, ReadMatched: ${agentExecResult.readMatched}`,
			Date.now() - tAgentExec
		);

		// 4-C. Debug Panel ConfirmModal & Graph View Mobile Mount
		const tDebugGraph = Date.now();
		const debugGraphResult = await client.evaluate(`(async () => {
			const lumina = app.plugins.plugins['lumina'];
			const origDebugMode = lumina.settings.misc.debugMode;
			let debugOverflowOk = false;
			let modalOpened = false;
			let modalCanceled = false;
			let graphMounted = false;
			let graphOverflowOk = false;

			try {
				lumina.settings.misc.debugMode = true;
				await lumina.saveSettings();

				app.workspace.getLeavesOfType('lumina-debug-panel').forEach(l => l.detach());
				app.commands.executeCommandById('lumina:open-devlog');
				const dbgDeadline = Date.now() + 3000;
				while (Date.now() < dbgDeadline) {
					if (document.querySelector('.lumina-debug')) break;
					await new Promise(r => setTimeout(r, 100));
				}
				await new Promise(r => setTimeout(r, 250));

				const dbgLeaf = app.workspace.getLeavesOfType('lumina-debug-panel')[0];
				const dbgEl = dbgLeaf?.view?.contentEl;
				debugOverflowOk = dbgEl ? dbgEl.scrollWidth <= dbgEl.clientWidth + 4 : false;

				let clearBtn = document.querySelector('.lumina-debug__action-btn--danger');
				if (clearBtn && clearBtn.disabled) {
					// debugMode가 방금 켜졌을 때 기존 로그가 0건이면 system 로그를 1건 발생시켜 Clear 모달 경로를 보장
					app.commands.executeCommandById('lumina:open-chat');
					await new Promise(r => setTimeout(r, 200));
					app.workspace.getLeavesOfType('lumina-chat').forEach(l => l.detach());
					clearBtn = document.querySelector('.lumina-debug__action-btn--danger');
				}
				if (clearBtn && !clearBtn.disabled) {
					clearBtn.click();
					let modal = null;
					const modalOpenDeadline = Date.now() + 1500;
					while (Date.now() < modalOpenDeadline) {
						modal = document.querySelector('.modal-container .modal');
						if (modal) break;
						await new Promise(r => setTimeout(r, 50));
					}
					modalOpened = !!modal;
					if (modal) {
						const cancelBtn = Array.from(modal.querySelectorAll('.modal-content button'))
							.find(b => !b.classList.contains('mod-warning') && !b.classList.contains('mod-cta'))
							|| Array.from(modal.querySelectorAll('button'))
								.find(b => !b.classList.contains('mod-warning') && !b.classList.contains('mod-cta'))
							|| modal.querySelector('.modal-close-button')
							|| modal.querySelector('.modal-header-button');
						cancelBtn?.click();
						// 모바일 모달 닫힘 애니메이션(animateClose) 완료까지 폴링 대기
						const modalCloseDeadline = Date.now() + 1500;
						while (Date.now() < modalCloseDeadline) {
							if (!document.querySelector('.modal-container .modal')) {
								modalCanceled = true;
								break;
							}
							await new Promise(r => setTimeout(r, 50));
						}
					}
				}

				app.workspace.leftSplit?.collapse?.();
				app.workspace.rightSplit?.collapse?.();
				app.workspace.getLeavesOfType('lumina-graph').forEach(l => l.detach());
				app.commands.executeCommandById('lumina:open-graph-view');
				const grpDeadline = Date.now() + 3000;
				while (Date.now() < grpDeadline) {
					if (document.querySelector('.lumina-graph-panel')) break;
					await new Promise(r => setTimeout(r, 100));
				}
				await new Promise(r => setTimeout(r, 250));

				const grpLeaf = app.workspace.getLeavesOfType('lumina-graph')[0];
				const grpEl = grpLeaf?.view?.contentEl;
				const hasGraphPanel = !!grpEl?.querySelector('.lumina-graph-panel');
				const emptyIconText = grpEl?.querySelector('.lumina-graph-panel__empty-icon')?.textContent || '';
				const hasGraphError = emptyIconText.includes('⚠️');
				const hasGraphSub = Boolean(grpEl?.querySelector('.lumina-graph-controls') || grpEl?.querySelector('.lumina-graph-panel__empty'));
				graphMounted = hasGraphPanel && hasGraphSub && !hasGraphError;
				graphOverflowOk = grpEl ? grpEl.clientWidth > 0 && grpEl.scrollWidth <= grpEl.clientWidth + 4 : false;

				return {
					success: debugOverflowOk && modalOpened && modalCanceled && graphMounted && graphOverflowOk,
					debugOverflowOk,
					modalOpened,
					modalCanceled,
					graphMounted,
					graphOverflowOk,
				};
			} finally {
				document.querySelectorAll('.modal-container .modal-close-button, .modal-container .modal-header-button').forEach(b => b.click());
				const cleanupDeadline = Date.now() + 800;
				while (Date.now() < cleanupDeadline) {
					if (!document.querySelector('.modal-container')) break;
					await new Promise(r => setTimeout(r, 50));
				}
				app.workspace.getLeavesOfType('lumina-debug-panel').forEach(l => l.detach());
				app.workspace.getLeavesOfType('lumina-graph').forEach(l => l.detach());
				lumina.settings.misc.debugMode = origDebugMode;
				await lumina.saveSettings();
			}
		})()`);

		reporter.record(
			'Mobile Debug Panel ConfirmModal & Graph View Mount',
			debugGraphResult.success,
			`DebugOverflowOK: ${debugGraphResult.debugOverflowOk}, ConfirmModal: ${debugGraphResult.modalOpened}->${debugGraphResult.modalCanceled}, GraphMounted: ${debugGraphResult.graphMounted}, GraphOverflowOK: ${debugGraphResult.graphOverflowOk}`,
			Date.now() - tDebugGraph
		);

		// 4-D. Mobile PromptBar Enter Newline & PdfParser End-to-End Smoke
		const tPromptPdf = Date.now();
		const promptPdfResult = await client.evaluate(`(async () => {
			const lumina = app.plugins.plugins['lumina'];
			const tempNotePath = '__lumina_mobile_promptbar_e2e__.md';
			const tempPdfPath = '__lumina_mobile_parser_e2e__.pdf';
			const origProviders = JSON.parse(JSON.stringify(lumina.settings.connections.providers || []));
			const origQaProv = lumina.settings.connections.quickActionProviderId;
			const origQaModel = lumina.settings.connections.quickActionModelId;

			const buildMinimalPdf = (text) => {
				const esc = text.replace(/([()\\\\])/g, '\\\\$1');
				const stream = 'BT\\n/F1 12 Tf\\n72 720 Td\\n(' + esc + ') Tj\\nET';
				const objs = [
					'1 0 obj\\n<< /Type /Catalog /Pages 2 0 R >>\\nendobj\\n',
					'2 0 obj\\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\\nendobj\\n',
					'3 0 obj\\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>\\nendobj\\n',
					'4 0 obj\\n<< /Length ' + stream.length + ' >>\\nstream\\n' + stream + '\\nendstream\\nendobj\\n',
					'5 0 obj\\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\\nendobj\\n',
				];
				let pdf = '%PDF-1.4\\n';
				const offsets = [0];
				for (const o of objs) {
					offsets.push(pdf.length);
					pdf += o;
				}
				const xrefOffset = pdf.length;
				pdf += 'xref\\n0 ' + (objs.length + 1) + '\\n0000000000 65535 f \\n';
				for (let i = 1; i <= objs.length; i++) {
					pdf += String(offsets[i]).padStart(10, '0') + ' 00000 n \\n';
				}
				pdf += 'trailer\\n<< /Size ' + (objs.length + 1) + ' /Root 1 0 R >>\\nstartxref\\n' + xrefOffset + '\\n%%EOF\\n';
				const bytes = new Uint8Array(pdf.length);
				for (let i = 0; i < pdf.length; i++) bytes[i] = pdf.charCodeAt(i) & 0xff;
				return bytes.buffer;
			};

			let promptBarOpened = false;
			let promptBarWithinViewport = false;
			let promptBarLeft = -1;
			let promptBarRight = -1;
			let promptBarWidth = -1;
			let viewportWidth = window.innerWidth;
			let enterDidNotPreventDefault = false;
			let hasEditor = false;
			let pdfParsedText = false;

			try {
				lumina.settings.connections.providers = [{
					id: 'mobile-prompt-prov',
					type: 'openai',
					credential: 'sk-test',
					availableModels: ['gpt-4o-mini'],
					isVerified: true,
				}];
				lumina.settings.connections.quickActionProviderId = 'mobile-prompt-prov';
				lumina.settings.connections.quickActionModelId = 'gpt-4o-mini';

				// 모바일 390px 에디터 공간 확보를 위해 좌/우 사이드바 접기
				app.workspace.leftSplit?.collapse?.();
				app.workspace.rightSplit?.collapse?.();

				// 1) 마크다운 노트 열고 인라인 프롬프트 바 호출 → Enter 시 제출(preventDefault)되지 않고 줄바꿈 허용 확인
				const oldNote = app.vault.getAbstractFileByPath(tempNotePath);
				if (oldNote) await app.vault.delete(oldNote, true);
				const noteFile = await app.vault.create(tempNotePath, 'Sample mobile paragraph for prompt bar test.');
				let existingRootLeaf = app.workspace.getMostRecentLeaf(app.workspace.rootSplit);
				if (!existingRootLeaf) {
					app.workspace.iterateRootLeaves((l) => {
						if (!existingRootLeaf) existingRootLeaf = l;
					});
				}
				const leaf = existingRootLeaf
					? (app.workspace.setActiveLeaf(existingRootLeaf, { focus: true }), app.workspace.getLeaf('tab'))
					: app.workspace.createLeafInParent(app.workspace.rootSplit, 0);
				const setMobileFlags = (mob) => {
					const p = window.__luminaObsidianMod?.Platform;
					if (p) {
						Object.defineProperty(p, 'isMobile', { value: mob, configurable: true, writable: true });
						Object.defineProperty(p, 'isDesktop', { value: !mob, configurable: true, writable: true });
						Object.defineProperty(p, 'isDesktopApp', { value: !mob, configurable: true, writable: true });
						Object.defineProperty(p, 'isMobileApp', { value: mob, configurable: true, writable: true });
						Object.defineProperty(p, 'isPhone', { value: mob, configurable: true, writable: true });
						Object.defineProperty(p, 'isIosApp', { value: mob, configurable: true, writable: true });
					}
					app.isMobile = mob;
				};
				// 데스크탑 Obsidian의 MarkdownView 생성자가 Platform.isMobile=true 시 없는 mobileToolbar.isVisible를
				// 참조해 NPE가 발생하므로, 뷰 생성(openFile) 구간만 일시 해제 후 즉시 모바일 플래그 복원
				setMobileFlags(false);
				try {
					// 이전 테스트에서 모바일 플래그 상태로 생성된 손상된 markdown 뷰(editor 없음)를 getLeaf('tab')이 재사용할 수 있으므로 empty로 초기화 후 새 MarkdownView를 생성
					if (leaf.view?.getViewType?.() !== 'empty') await leaf.setViewState({ type: 'empty' });
					await leaf.openFile(noteFile, { state: { mode: 'source' } });
				} finally {
					setMobileFlags(true);
				}
				app.workspace.setActiveLeaf(leaf, { focus: true });
				await new Promise(r => setTimeout(r, 350));
				const mdView = leaf.view;
				hasEditor = Boolean(mdView?.editor);
				if (mdView?.editor) {
					mdView.editor.focus();
					mdView.editor.setSelection({ line: 0, ch: 0 }, { line: 0, ch: 6 });
					app.commands.executeCommandById('lumina:open-inline-prompt-bar');
					const pbDeadline = Date.now() + 3000;
					while (Date.now() < pbDeadline) {
						const b = document.querySelector('.lumina-promptbar');
						if (b && b.getBoundingClientRect().width > 0) break;
						await new Promise(r => setTimeout(r, 100));
					}
					const bar = document.querySelector('.lumina-promptbar');
					if (bar) {
						promptBarOpened = true;
						const rect = bar.getBoundingClientRect();
						promptBarLeft = Math.round(rect.left);
						promptBarRight = Math.round(rect.right);
						promptBarWidth = Math.round(rect.width);
						viewportWidth = window.innerWidth;
						promptBarWithinViewport = rect.width > 50 && rect.right <= window.innerWidth + 2 && rect.left >= -2;
						const ta = bar.querySelector('textarea');
						if (ta) {
							ta.value = 'Line1';
							const ev = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true });
							const notCancelled = ta.dispatchEvent(ev);
							enterDidNotPreventDefault = notCancelled && Boolean(document.querySelector('.lumina-promptbar'));
							ta.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
						}
						document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
						bar.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
					}
				}

				// 2) 실제 PDF 바이너리를 볼트에 생성 후 내장 read_note MCP 툴로 PdfParser.parse() 스모크 검증
				const oldPdf = app.vault.getAbstractFileByPath(tempPdfPath);
				if (oldPdf) await app.vault.delete(oldPdf, true);
				await app.vault.createBinary(tempPdfPath, buildMinimalPdf('Mobile PDF Smoke'));
				const prevAgentEnabled = lumina.settings.chat.agentEnabled;
				try {
					lumina.settings.chat.agentEnabled = true;
					const tools = lumina.mcpManager?.getAllTools?.() || [];
					const readTool = tools.find(t => t.name === 'read_note');
					if (readTool) {
						const pdfRes = await lumina.mcpManager.callTool(readTool._serverId, 'read_note', { path: tempPdfPath });
						const extracted = pdfRes?.content?.[0]?.text || '';
						pdfParsedText = !pdfRes?.isError && extracted.includes('Mobile PDF Smoke');
					}
				} finally {
					lumina.settings.chat.agentEnabled = prevAgentEnabled;
				}

				return {
					success: promptBarOpened && promptBarWithinViewport && enterDidNotPreventDefault && pdfParsedText,
					promptBarOpened,
					promptBarWithinViewport,
					promptBarLeft,
					promptBarRight,
					promptBarWidth,
					viewportWidth,
					enterDidNotPreventDefault,
					hasEditor,
					pdfParsedText,
				};
			} finally {
				app.workspace.getLeavesOfType('markdown').forEach(l => {
					if (l.view?.file?.path === tempNotePath) l.detach();
				});
				for (const p of [tempNotePath, tempPdfPath]) {
					const f = app.vault.getAbstractFileByPath(p);
					if (f) { try { await app.vault.delete(f, true); } catch {} }
				}
				lumina.settings.connections.providers = origProviders;
				lumina.settings.connections.quickActionProviderId = origQaProv;
				lumina.settings.connections.quickActionModelId = origQaModel;
			}
		})()`);

		reporter.record(
			'Mobile PromptBar Enter Newline & PdfParser End-to-End Smoke',
			promptPdfResult.success,
			`PromptBar=${promptPdfResult.promptBarOpened} (hasEditor=${promptPdfResult.hasEditor}, inBounds=${promptPdfResult.promptBarWithinViewport} [${promptPdfResult.promptBarLeft}..${promptPdfResult.promptBarRight}/${promptPdfResult.viewportWidth}, w=${promptPdfResult.promptBarWidth}], enterNewlineOK=${promptPdfResult.enterDidNotPreventDefault}), PdfExtracted=${promptPdfResult.pdfParsedText}`,
			Date.now() - tPromptPdf
		);

		// 5. 모바일 Pro 기능 종합 검증 (Split Chat, Voice-to-Note 독립/모바일 경로, Batch Studio)
		await runMobileProSuites(client, input, reporter, mockServer, {
			requiredMode: options.requiredMode ?? null,
		});

		// 6. 전체 모바일 시나리오 종료 후 Node.js require / getBasePath 호출 재감사
		const tFinalAudit = Date.now();
		const finalAudit = await client.evaluate(`(() => {
			const blockedReq = window.__luminaMobileE2EBlockedRequire || [];
			const blockedBasePath = window.__luminaMobileE2EBlockedGetBasePath || [];
			return {
				success: blockedReq.length === 0 && blockedBasePath.length === 0,
				blockedReq,
				blockedBasePath,
			};
		})()`);

		reporter.record(
			'Mobile Final Runtime Audit: Zero Blocked Node.js Require & getBasePath Calls',
			finalAudit.success,
			`BlockedRequires: ${finalAudit.blockedReq.length}${finalAudit.blockedReq.length ? ` [${finalAudit.blockedReq.join(', ')}]` : ''}, BlockedGetBasePath: ${finalAudit.blockedBasePath.length}`,
			Date.now() - tFinalAudit
		);
	} catch (err) {
		reporter.record('Mobile Environment Emulation & Compatibility', false, err.message, Date.now() - tMobileStart);
	} finally {
		// 5. 데스크탑 환경 100% 원상복구
		try {
			await client.send('Emulation.clearDeviceMetricsOverride');
			await client.send('Emulation.setTouchEmulationEnabled', { enabled: false });
		} catch {}

		try {
			await client.evaluate(`(async () => {
				const backup = window.__luminaMobileE2EBackup;
				if (!backup) return;

				try {
					if (backup.origRequire) {
						window.require = backup.origRequire;
					}
					if (backup.origAdapterRead) {
						app.vault.adapter.read = backup.origAdapterRead;
					}
					if (backup.origAdapterGetBasePath) {
						app.vault.adapter.getBasePath = backup.origAdapterGetBasePath;
					}

					window.__luminaForceMobilePlatform = false;
					const Platform = window.__luminaObsidianMod?.Platform;
					const origPlatform = window.__luminaOrigPlatform;
					if (Platform && origPlatform) {
						Object.defineProperty(Platform, 'isMobile', { value: origPlatform.isMobile, configurable: true, writable: true });
						Object.defineProperty(Platform, 'isDesktop', { value: origPlatform.isDesktop, configurable: true, writable: true });
						Object.defineProperty(Platform, 'isDesktopApp', { value: origPlatform.isDesktopApp, configurable: true, writable: true });
						Object.defineProperty(Platform, 'isMobileApp', { value: origPlatform.isMobileApp, configurable: true, writable: true });
						Object.defineProperty(Platform, 'isPhone', { value: origPlatform.isPhone, configurable: true, writable: true });
						Object.defineProperty(Platform, 'isIosApp', { value: origPlatform.isIosApp, configurable: true, writable: true });
					}

					app.isMobile = backup.appIsMobile;
					if (app.plugins.manifests['lumina']) {
						app.plugins.manifests['lumina'].isDesktopOnly = backup.manifestIsDesktopOnly;
					}

					if (!backup.bodyClasses.isMobile) document.body.classList.remove('is-mobile');
					if (!backup.bodyClasses.isPhone) document.body.classList.remove('is-phone');
					if (backup.bodyClasses.isDesktop) document.body.classList.add('is-desktop');
					document.getElementById('__lumina-mobile-e2e-compat__')?.remove();

					if (backup.leftSplitCollapsed) app.workspace.leftSplit?.collapse?.();
					else app.workspace.leftSplit?.expand?.();
					if (backup.rightSplitCollapsed) app.workspace.rightSplit?.collapse?.();
					else app.workspace.rightSplit?.expand?.();

					// 플러그인 재활성화 실패 시에도 설정 복원 및 전역 정리가 중단되지 않도록 격리
					try {
						if (app.plugins.enabledPlugins.has('lumina')) {
							await app.plugins.disablePlugin('lumina');
							await new Promise(r => setTimeout(r, 200));
						}
						// 테스트 종료 후 플러그인 재활성화 전 Lumina Svelte 스타일 캐시도 함께 정리
						document.head.querySelectorAll('style[id^="svelte-"]').forEach((el) => {
							if ((el.textContent || '').includes('lumina-')) el.remove();
						});
						await app.plugins.enablePlugin('lumina');
						await new Promise(r => setTimeout(r, 500));
					} catch (reloadErr) {
						console.error('[Mobile E2E] Plugin reload failed during restore:', reloadErr);
					}

					const lumina = app.plugins.plugins['lumina'];
					let restoredViaPlugin = false;
					if (lumina && backup.settingsJson) {
						try {
							lumina.settings = JSON.parse(backup.settingsJson);
							await lumina.saveSettings();
							restoredViaPlugin = true;
						} catch (saveErr) {
							console.error('[Mobile E2E] saveSettings failed during restore:', saveErr);
						}
					}
					if (!restoredViaPlugin && typeof backup.rawDataJson === 'string') {
						const dataJsonPath = (app.vault.configDir || '.obsidian') + '/plugins/lumina/data.json';
						await app.vault.adapter.write(dataJsonPath, backup.rawDataJson);
					}
				} finally {
					delete window.__luminaMobileE2EBackup;
					delete window.__luminaMobileE2EBlockedGetBasePath;
					delete window.__luminaMobileE2EBlockedRequire;
					delete window.__luminaMobileE2EIsFromLuminaStack;
					delete window.__luminaObsidianMod;
					delete window.__luminaOrigPlatform;
				}
			})()`);
		} catch (restoreErr) {
			console.error('Mobile E2E restore failed:', restoreErr);
		}
	}
}

run()
	.then(({ failed }) => {
		process.exit(failed > 0 ? 1 : 0);
	})
	.catch((err) => {
		console.error('Fatal error running E2E tests:', err);
		process.exit(1);
	});
