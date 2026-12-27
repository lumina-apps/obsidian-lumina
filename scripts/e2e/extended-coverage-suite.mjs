/**
 * 확장 E2E 커버리지 보강 스위트 (CDP).
 * 1. MCP 변경성 툴 체인, HITL Reject, 멀티턴 LLM->MCP 루프 & 로컬 HTTP MCP 인증/CORS 차단
 * 2. SecretStorage 보안 감사 (data.json 평문 미노출 검증)
 * 3. Projects(멀티 프로젝트) UI CRUD, Chat ProjectSelector 전환 & 히스토리/헬스 캐시 격리
 * 4. Frontmatter 자동생성 (autoFrontmatter) 디바운스 -> LLM 생성 -> 탭 전환 반영
 * 5. Graph View 인터랙션 (패널 확장, Global/Local 모드, 검색/슬라이더, Export to Canvas)
 * 6. 멀티 포맷 문서 파서 (DOCX/XLSX/PPTX/EPUB) & RAG Watch / 격리 프로젝트 Reindex
 * 7. Single Chat 고급 UI (ChatHistoryList CRUD, ThinkBlock, QuickSettings/ReasoningPopup, editor-menu)
 * 8. 다국어 런타임 전환 (refreshLocales) & Pro 뷰·설정 탭 확장 WCAG 대비 감사
 */

import http from 'node:http';
import {
	buildMinimalDocxBytes,
	buildMinimalEpubBytes,
	buildMinimalPptxBytes,
	buildMinimalXlsxBytes,
} from './fixture-helpers.mjs';
import { dismissObsidianNotices, physicalClick } from './click-helpers.mjs';
import { evaluateElementsContrast } from './theme-contrast-helpers.mjs';

const EXT_MCP_DIR = '__lumina_e2e_ext_mcp__';
const EXT_PARSERS_DIR = '__lumina_e2e_ext_parsers__';
const EXT_RAG_DIR = '__lumina_e2e_ext_rag_scope__';
const EXT_GRAPH_A = '__lumina_e2e_ext_graph_a__.md';
const EXT_GRAPH_B = '__lumina_e2e_ext_graph_b__.md';
const EXT_FM_NOTE = '__lumina_e2e_ext_fm__.md';
const EXT_FM_OTHER = '__lumina_e2e_ext_fm_other__.md';
const EXT_EDITOR_NOTE = '__lumina_e2e_ext_editor__.md';
const EXT_PROJ_SUBFOLDER = '__lumina_e2e_proj_hist__';

async function sleep(ms) {
	return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Electron/Chromium fetch()는 보안상 Origin 헤더를 덮어쓰므로
 * Node http 클라이언트로 로컬 HTTP MCP 서버에 요청해 인증/CORS를 검증합니다.
 */
function httpPost(port, path, headers, body) {
	return new Promise((resolve, reject) => {
		let settled = false;
		const req = http.request(
			{
				hostname: '127.0.0.1',
				port,
				path,
				method: 'POST',
				headers: {
					'Content-Length': Buffer.byteLength(body),
					...headers,
				},
			},
			(res) => {
				const status = res.statusCode ?? 0;
				const contentType = String(res.headers['content-type'] || '').toLowerCase();
				const isSse = contentType.includes('text/event-stream');
				let rawBody = '';

				const finish = () => {
					if (settled) return;
					settled = true;
					resolve({
						status,
						headers: res.headers,
						body: rawBody,
					});
				};

				res.setEncoding('utf8');
				res.on('data', (chunk) => {
					rawBody += chunk;
					if (isSse && /data:\s*\{[\s\S]*?\}\s*(?:\r?\n){2}/.test(rawBody)) {
						finish();
						res.destroy();
					}
				});
				res.on('end', finish);
				res.on('close', finish);
				res.on('error', (err) => {
					if (!settled) {
						settled = true;
						reject(err);
					}
				});
			},
		);
		req.setTimeout(5000, () => {
			if (!settled) {
				settled = true;
				req.destroy(new Error(`HTTP POST timeout (${path})`));
			}
		});
		req.on('error', (err) => {
			if (!settled) {
				settled = true;
				reject(err);
			}
		});
		req.write(body);
		req.end();
	});
}

async function waitForOrThrow(fn, description, timeoutMs = 12000, intervalMs = 150) {
	const deadline = Date.now() + timeoutMs;
	let lastErr = null;
	while (Date.now() < deadline) {
		try {
			const res = await fn();
			if (res) return res;
		} catch (err) {
			lastErr = err;
		}
		await sleep(intervalMs);
	}
	if (lastErr) {
		throw new Error(`${description} 대기 중 오류: ${lastErr.message}`);
	}
	throw new Error(`${description} 대기 시간 초과 (${timeoutMs}ms)`);
}

/**
 * 확장 커버리지 스위트가 생성한 임시 볼트 폴더/파일/히스토리/캔버스/열린 뷰를 모두 정리합니다.
 */
export async function cleanupExtendedArtifacts(client) {
	await client.evaluate(`(async () => {
		document.querySelectorAll('.lumina-pro-upgrade-modal__close-btn, .modal-close-button').forEach((b) => b.click());
		activeDocument?.querySelectorAll?.('.lumina-pro-upgrade-modal__close-btn, .modal-close-button')?.forEach((b) => b.click());
		document.querySelectorAll('.notice').forEach((n) => n.remove());

		const targetLeaves = ['lumina-chat', 'lumina-debug-panel', 'lumina-graph', 'lumina-split-chat', 'lumina-batch-studio', 'lumina-vault-health', 'lumina-source-capture', 'lumina-deep-research', 'lumina-daily-hub', 'lumina-voice-studio'];
		for (const t of targetLeaves) {
			app.workspace.getLeavesOfType(t).forEach((l) => l.detach());
		}

		const exactPaths = new Set([
			${JSON.stringify(EXT_GRAPH_A)},
			${JSON.stringify(EXT_GRAPH_B)},
			${JSON.stringify(EXT_FM_NOTE)},
			${JSON.stringify(EXT_FM_OTHER)},
			${JSON.stringify(EXT_EDITOR_NOTE)},
		]);
		app.workspace.getLeavesOfType('markdown').forEach((l) => {
			const p = l.view?.file?.path || '';
			if (
				exactPaths.has(p) ||
				p.startsWith(${JSON.stringify(EXT_MCP_DIR + '/')}) ||
				p.startsWith(${JSON.stringify(EXT_RAG_DIR + '/')})
			) {
				l.detach();
			}
		});

		const delPaths = [
			${JSON.stringify(EXT_MCP_DIR)},
			'__lumina_e2e_ext_daily__',
			${JSON.stringify(EXT_PARSERS_DIR)},
			${JSON.stringify(EXT_RAG_DIR)},
			${JSON.stringify(EXT_GRAPH_A)},
			${JSON.stringify(EXT_GRAPH_B)},
			${JSON.stringify(EXT_FM_NOTE)},
			${JSON.stringify(EXT_FM_OTHER)},
			${JSON.stringify(EXT_EDITOR_NOTE)},
		];
		for (const p of delPaths) {
			const f = app.vault.getAbstractFileByPath(p);
			if (f) {
				try { await app.vault.delete(f, true); } catch {}
			}
		}

		// 프로젝트 격리 히스토리 폴더 및 채팅 내보내기 잔여물 정리
		const lumina = app.plugins.plugins['lumina'];
		const histBase = (lumina?.settings?.chat?.historyPath || 'chatHistory').replace(/\\/+$/, '');
		const projHistDir = app.vault.getAbstractFileByPath(histBase + '/' + ${JSON.stringify(EXT_PROJ_SUBFOLDER)});
		if (projHistDir) {
			try { await app.vault.delete(projHistDir, true); } catch {}
		}

		for (const f of app.vault.getFiles()) {
			if (f.extension === 'canvas' && f.name.includes('__lumina_e2e_ext_')) {
				try { await app.vault.delete(f, true); } catch {}
			}
		}
		for (const f of app.vault.getMarkdownFiles()) {
			if (f.path.startsWith(histBase + '/')) {
				const txt = await app.vault.cachedRead(f).catch(() => '');
				if (txt.includes('E2E_EXT_HIST_MSG') || txt.includes('E2E_THINK_BLOCK') || txt.includes('E2E_MCP_LOOP_READ')) {
					try { await app.vault.delete(f, true); } catch {}
				}
			}
		}
	})()`);
}

/**
 * 확장 커버리지 E2E 스위트를 실행합니다.
 */
export async function runExtendedCoverageSuite(client, input, reporter, mockServer) {
	reporter.startSuite('Extended Coverage E2E (MCP Mutations, Security, Projects, Frontmatter, Graph, Parsers, Chat UI & i18n)');
	await cleanupExtendedArtifacts(client);

	// ── 1. MCP 변경성 툴, HITL Reject, 멀티턴 루프 & 로컬 HTTP MCP 인증 ────
	const tMcp = Date.now();
	try {
		await dismissObsidianNotices(client);
		const coreRes = await client.evaluate(`(async () => {
			const lumina = app.plugins.plugins['lumina'];
			const origProviders = JSON.parse(JSON.stringify(lumina.settings.connections.providers || []));
			const origProjects = JSON.parse(JSON.stringify(lumina.settings.projects || {}));
			const origAgentEnabled = lumina.settings.chat.agentEnabled;
			const origExecMode = lumina.settings.chat.agentExecutionMode;
			const origAutoSave = lumina.settings.chat.autoSaveHistory;

			const folder = ${JSON.stringify(EXT_MCP_DIR)};
			try {
				if (app.vault.getAbstractFileByPath(folder)) {
					await app.vault.delete(app.vault.getAbstractFileByPath(folder), true);
				}
				await app.vault.createFolder(folder);

				const mockProv = {
					id: 'e2e-mock-prov',
					type: 'custom',
					name: 'E2E Ext Mock',
					baseUrl: ${JSON.stringify(mockServer.url)},
					credential: 'e2e-mock-key',
					availableModels: ${JSON.stringify(mockServer.availableModels)},
					isVerified: true,
					useNativeTools: true,
				};
				lumina.settings.connections.providers = [mockProv, ...origProviders.filter((p) => p.id !== 'e2e-mock-prov')];
				lumina.settings.chat.agentEnabled = true;
				lumina.settings.chat.autoSaveHistory = false;
				if (Array.isArray(lumina.settings.projects?.list)) {
					for (const p of lumina.settings.projects.list) {
						p.defaultProviderId = 'e2e-mock-prov';
						p.defaultModelId = 'mock-model-a';
					}
				}
				await lumina.saveSettings();

				// A) HITL Reject: edit 모드에서 create_note 호출 후 거부 버튼 클릭 -> 파일 미생성
				lumina.settings.chat.agentExecutionMode = 'edit';
				app.commands.executeCommandById('lumina:open-chat');
				await new Promise((r) => setTimeout(r, 350));

				const tools = lumina.mcpManager.getAllTools();
				const createTool = tools.find((t) => t.name === 'create_note');
				const rejectPath = folder + '/hitl_rejected.md';
				let rejectRes = null;
				const pReject = lumina.mcpManager.callTool(createTool._serverId, 'create_note', {
					path: rejectPath,
					content: 'Should not be written',
				}).then((r) => { rejectRes = r; });

				let rejectedUi = false;
				const rDead = Date.now() + 3000;
				while (Date.now() < rDead) {
					const card = document.querySelector('.lumina-inline-approval-card');
					const rejectBtn = card ? Array.from(card.querySelectorAll('button')).find((b) => !b.classList.contains('mod-cta')) : null;
					if (rejectBtn) {
						rejectBtn.click();
						rejectedUi = true;
						break;
					}
					await new Promise((r) => setTimeout(r, 80));
				}
				await pReject;
				const rejectFileNotCreated = !app.vault.getAbstractFileByPath(rejectPath);
				const hitlRejectOk = rejectedUi && rejectRes?.isError === true && rejectFileNotCreated;

				// B) 변경성 툴 체인 (approval 자동 수락 헬퍼 + 실제 승인 카드 발동 검증)
				const callWithAutoApprove = async (toolName, args) => {
					const tool = lumina.mcpManager.getAllTools().find((t) => t.name === toolName);
					if (!tool) return { isError: true, approvalTriggered: false, reason: 'missing ' + toolName };
					let done = false;
					let out = null;
					let callErr = null;
					let approvalTriggered = false;
					const p = lumina.mcpManager.callTool(tool._serverId, toolName, args).then((r) => {
						done = true;
						out = r;
					}).catch((e) => {
						done = true;
						callErr = String(e);
					});
					const dead = Date.now() + 6000;
					while (!done && Date.now() < dead) {
						const btn = document.querySelector('.lumina-inline-approval-card button.mod-cta');
						if (btn) {
							approvalTriggered = true;
							btn.click();
							break;
						}
						await new Promise((r) => setTimeout(r, 80));
					}
					if (approvalTriggered || done) {
						await p;
					} else {
						document.querySelector('.lumina-inline-approval-card .lumina-inline-approval-btn-reject')?.click();
						return { isError: true, approvalTriggered: false, reason: 'approval timeout for ' + toolName };
					}
					if (callErr) return { isError: true, approvalTriggered, reason: callErr };
					return { ...out, approvalTriggered };
				};

				const targetA = folder + '/chain_a.md';
				const targetB = folder + '/chain_b.md';
				const rCreate = await callWithAutoApprove('create_note', {
					path: targetA,
					content: '# Chain A\\n\\nAlpha line\\nBeta line',
				});
				const rPatch = await callWithAutoApprove('patch_note', {
					path: targetA,
					target: 'Alpha line',
					replacement: 'Alpha Patched',
				});
				// replace_note로 덮어쓰기 전에 patch_note 결과를 디스크에서 직접 검증
				const fileAfterPatch = app.vault.getAbstractFileByPath(targetA);
				const patchedText = fileAfterPatch ? await app.vault.read(fileAfterPatch) : '';
				const patchVerified = patchedText.includes('Alpha Patched') && !patchedText.includes('Alpha line');

				const rFm = await callWithAutoApprove('update_frontmatter', {
					path: targetA,
					updates: { status: 'e2e-verified' },
				});
				// replace_note로 덮어쓰기 전에 update_frontmatter 결과를 디스크에서 직접 검증
				const fileAfterFm = app.vault.getAbstractFileByPath(targetA);
				const fmText = fileAfterFm ? await app.vault.read(fileAfterFm) : '';
				const fmVerified = /status:\\s*e2e-verified/.test(fmText);

				const rReplace = await callWithAutoApprove('replace_note', {
					path: targetA,
					content: '---\\nstatus: e2e-verified\\n---\\n# Replaced A\\n\\nFinal body text',
				});
				const rMove = await callWithAutoApprove('move_note', {
					sourcePath: targetA,
					targetPath: targetB,
				});
				const sourceRemovedAfterMove = !app.vault.getAbstractFileByPath(targetA);
				const rMoc = await callWithAutoApprove('generate_moc', {
					title: 'E2E MCP MOC',
					outputPath: folder + '/MOC.md',
					folder,
					overwrite: true,
				});
				const movedFile = app.vault.getAbstractFileByPath(targetB);
				const movedText = movedFile ? await app.vault.read(movedFile) : '';
				const mocFile = app.vault.getAbstractFileByPath(folder + '/MOC.md');
				const mocContent = mocFile ? await app.vault.read(mocFile) : '';
				const mocVerified = mocContent.includes('E2E MCP MOC') && mocContent.includes('chain_b');
				const rDelete = await callWithAutoApprove('delete_note', { path: targetB });
				const deletedOk = !app.vault.getAbstractFileByPath(targetB);

				const allApprovalsTriggered = [rCreate, rPatch, rFm, rReplace, rMove, rMoc, rDelete].every(
					(res) => res?.approvalTriggered === true,
				);
				const chainOk =
					allApprovalsTriggered &&
					!rCreate?.isError &&
					!rPatch?.isError &&
					patchVerified &&
					!rFm?.isError &&
					fmVerified &&
					!rReplace?.isError &&
					!rMove?.isError &&
					sourceRemovedAfterMove &&
					!rMoc?.isError &&
					mocVerified &&
					!rDelete?.isError &&
					movedText.includes('Final body text') &&
					deletedOk;

				// C) 멀티턴 LLM -> MCP read_note 루프 검증
				const loopNotePath = folder + '/loop_note.md';
				await app.vault.create(loopNotePath, '# Loop Target\\n\\nMCP_LOOP_SENTINEL_VALUE');
				lumina.settings.chat.agentExecutionMode = 'read';
				await lumina.saveSettings();

				// 새 채팅 초기화
				if (document.querySelectorAll('.lumina-message').length > 0) {
					document.querySelector('.lumina-chat__actions .lumina-chat__icon-btn:has(svg.lumina-message-plus)')?.click();
					await new Promise((r) => setTimeout(r, 150));
				}
				const ta = document.querySelector('.lumina-chat__input-area textarea');
				const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set;
				setter.call(ta, 'E2E_MCP_LOOP_READ:' + loopNotePath);
				ta.dispatchEvent(new Event('input', { bubbles: true }));
				await new Promise((r) => setTimeout(r, 100));
				document.querySelector('.lumina-chat__send-btn:not(.lumina-chat__send-btn--cancel)')?.click();

				let loopOk = false;
				const lDead = Date.now() + 10000;
				while (Date.now() < lDead) {
					const msgs = Array.from(document.querySelectorAll('.lumina-message--assistant'));
					const streaming = msgs.some((m) => m.classList.contains('is-streaming'));
					const hasCancel = Boolean(document.querySelector('.lumina-chat__send-btn--cancel'));
					if (msgs.length >= 1 && !streaming && !hasCancel) {
						const txt = msgs[msgs.length - 1]?.textContent || '';
						if (txt.includes('Tool completed:') && txt.includes('MCP_LOOP_SENTINEL_VALUE')) {
							loopOk = true;
							break;
						}
					}
					await new Promise((r) => setTimeout(r, 120));
				}

				const chainDebug = chainOk
					? undefined
					: {
							allApprovalsTriggered,
							patchVerified,
							fmVerified,
							sourceRemovedAfterMove,
							mocVerified,
							deletedOk,
							movedHasFinalBody: movedText.includes('Final body text'),
							tools: {
								create: { isError: Boolean(rCreate?.isError), approvalTriggered: Boolean(rCreate?.approvalTriggered), reason: rCreate?.reason ?? rCreate?.content?.[0]?.text },
								patch: { isError: Boolean(rPatch?.isError), approvalTriggered: Boolean(rPatch?.approvalTriggered), reason: rPatch?.reason ?? rPatch?.content?.[0]?.text },
								fm: { isError: Boolean(rFm?.isError), approvalTriggered: Boolean(rFm?.approvalTriggered), reason: rFm?.reason ?? rFm?.content?.[0]?.text },
								replace: { isError: Boolean(rReplace?.isError), approvalTriggered: Boolean(rReplace?.approvalTriggered), reason: rReplace?.reason ?? rReplace?.content?.[0]?.text },
								move: { isError: Boolean(rMove?.isError), approvalTriggered: Boolean(rMove?.approvalTriggered), reason: rMove?.reason ?? rMove?.content?.[0]?.text },
								moc: { isError: Boolean(rMoc?.isError), approvalTriggered: Boolean(rMoc?.approvalTriggered), reason: rMoc?.reason ?? rMoc?.content?.[0]?.text },
								del: { isError: Boolean(rDelete?.isError), approvalTriggered: Boolean(rDelete?.approvalTriggered), reason: rDelete?.reason ?? rDelete?.content?.[0]?.text },
							},
						};

				return {
					success: hitlRejectOk && chainOk && loopOk,
					hitlRejectOk,
					chainOk,
					loopOk,
					...(chainDebug ? { chainDebug } : {}),
				};
			} finally {
				lumina.settings.connections.providers = origProviders;
				lumina.settings.projects = origProjects;
				lumina.settings.chat.agentEnabled = origAgentEnabled;
				lumina.settings.chat.agentExecutionMode = origExecMode;
				lumina.settings.chat.autoSaveHistory = origAutoSave;
				await lumina.saveSettings();
				app.workspace.getLeavesOfType('lumina-chat').forEach((l) => l.detach());
				const d = app.vault.getAbstractFileByPath(folder);
				if (d) await app.vault.delete(d, true);
			}
		})()`);

		const coreMcpRes = {
			success: Boolean(coreRes?.hitlRejectOk && coreRes?.chainOk && coreRes?.loopOk),
			hitlRejectOk: Boolean(coreRes?.hitlRejectOk),
			chainOk: Boolean(coreRes?.chainOk),
			loopOk: Boolean(coreRes?.loopOk),
			...(coreRes?.chainDebug ? { chainDebug: coreRes.chainDebug } : {}),
		};

		reporter.record(
			'MCP Mutations, HITL Reject & Native Agent Loop',
			Boolean(coreMcpRes?.success),
			JSON.stringify(coreMcpRes),
			Date.now() - tMcp,
		);
	} catch (err) {
		reporter.record('MCP Mutations, HITL Reject & Native Agent Loop', false, err.message, Date.now() - tMcp);
	}

	// ── 1-A2. 핵심 코어 내장 MCP 11종 실실행 (Active/Append/Heading/Task/AutoLink/Metadata/Grep/Glob/Daily) ─
	const tCoreMcp11 = Date.now();
	try {
		const ext11Res = await client.evaluate(`(async () => {
			const lumina = app.plugins.plugins['lumina'];
			const origExecMode = lumina.settings.chat.agentExecutionMode;
			const configDir = (app.vault.configDir || '.obsidian').replace(/\\/+$/, '');
			const dailyCfgPath = configDir + '/daily-notes.json';
			const corePluginsPath = configDir + '/core-plugins.json';
			const folder = ${JSON.stringify(EXT_MCP_DIR)};
			const dailyDir = '__lumina_e2e_ext_daily__';

			let dailyCfgExisted = false;
			let dailyCfgRaw = null;
			let corePluginsExisted = false;
			let corePluginsRaw = null;
			try {
				dailyCfgExisted = await app.vault.adapter.exists(dailyCfgPath);
				if (dailyCfgExisted) dailyCfgRaw = await app.vault.adapter.read(dailyCfgPath);
			} catch {}
			try {
				corePluginsExisted = await app.vault.adapter.exists(corePluginsPath);
				if (corePluginsExisted) corePluginsRaw = await app.vault.adapter.read(corePluginsPath);
			} catch {}

			const openedLeaves = [];
			try {
				for (const p of [folder, dailyDir]) {
					const old = app.vault.getAbstractFileByPath(p);
					if (old) await app.vault.delete(old, true);
				}
				await app.vault.createFolder(folder);
				await app.vault.createFolder(dailyDir);

				// 임시 코어 daily-notes 설정
				let corePlugins = {};
				if (corePluginsExisted && corePluginsRaw) {
					try { corePlugins = JSON.parse(corePluginsRaw); } catch {}
				}
				if (Array.isArray(corePlugins)) {
					if (!corePlugins.includes('daily-notes')) corePlugins.push('daily-notes');
				} else if (corePlugins && typeof corePlugins === 'object') {
					corePlugins['daily-notes'] = true;
				}
				await app.vault.adapter.write(corePluginsPath, JSON.stringify(corePlugins));
				await app.vault.adapter.write(
					dailyCfgPath,
					JSON.stringify({ folder: dailyDir, format: 'YYYY-MM-DD' }),
				);

				lumina.settings.chat.agentExecutionMode = 'edit';
				const tools = lumina.mcpManager.getAllTools();
				const toolMap = new Map(tools.map((t) => [t.name, t]));
				const callLocal = (name, args) => {
					const def = toolMap.get(name);
					if (!def) return Promise.resolve({ isError: true, content: [{ type: 'text', text: 'missing ' + name }] });
					return lumina.mcpManager.callTool(def._serverId, name, args);
				};
				const callWithAutoApprove = async (name, args) => {
					const def = toolMap.get(name);
					if (!def) return { isError: true, content: [{ type: 'text', text: 'missing ' + name }] };
					let done = false;
					let out = null;
					let callErr = null;
					let approvalTriggered = false;
					const p = lumina.mcpManager.callTool(def._serverId, name, args).then((r) => {
						done = true;
						out = r;
					}).catch((e) => {
						done = true;
						callErr = String(e);
					});
					const dead = Date.now() + 8000;
					while (!done && Date.now() < dead) {
						const btn = document.querySelector('.lumina-inline-approval-card button.mod-cta');
						if (btn) {
							approvalTriggered = true;
							btn.click();
							break;
						}
						await new Promise((r) => setTimeout(r, 80));
					}
					if (approvalTriggered || done) {
						await p;
					} else {
						document.querySelector('.lumina-inline-approval-card .lumina-inline-approval-btn-reject')?.click();
						return { isError: true, content: [{ type: 'text', text: 'approval timeout for ' + name }] };
					}
					if (callErr) return { isError: true, content: [{ type: 'text', text: callErr }] };
					return out;
				};

				// 시드 노트 생성
				const activePath = folder + '/active_note.md';
				const taskPath = folder + '/task_note.md';
				const autoTargetPath = folder + '/ExtAutoLinkTarget.md';
				const autoHostPath = folder + '/auto_host.md';
				const metaPath = folder + '/meta_note.md';

				const activeFile = await app.vault.create(activePath, '# Active Note\\nE2E_ACTIVE_BODY_LINE\\n');
				await app.vault.create(taskPath, '# Task Note\\n\\n## Tasks\\n- [ ] Existing task\\n');
				await app.vault.create(autoTargetPath, '# ExtAutoLinkTarget\\nTarget note.');
				await app.vault.create(autoHostPath, '# Auto Host\\nMentioning ExtAutoLinkTarget in plain text.\\n');
				const metaFile = await app.vault.create(
					metaPath,
					'---\\ntags:\\n  - e2e-meta\\nstatus: active\\n---\\n# Meta Note\\nE2E_GREP_UNIQUE_TOKEN\\n',
				);

				// 메타데이터 캐시 반영 대기
				const mcDead = Date.now() + 4000;
				while (Date.now() < mcDead) {
					const cache = app.metadataCache.getFileCache(metaFile);
					if (cache?.frontmatter?.status === 'active') break;
					await new Promise((r) => setTimeout(r, 100));
				}

				// 1. read_active_note (마크다운 리프 활성 상태)
				const leaf = app.workspace.getLeaf(true);
				openedLeaves.push(leaf);
				await leaf.openFile(activeFile);
				app.workspace.setActiveLeaf(leaf, { focus: true });
				await new Promise((r) => setTimeout(r, 200));
				const rActive = await callLocal('read_active_note', {});
				const readActiveOk = !rActive?.isError && (rActive?.content?.[0]?.text || '').includes('E2E_ACTIVE_BODY_LINE');

				// 변경성 툴 HITL 승인 카드를 수신하기 위해 채팅 사이드바 오픈
				app.commands.executeCommandById('lumina:open-chat');
				await new Promise((r) => setTimeout(r, 300));

				// 2. append_to_note
				const rAppend = await callWithAutoApprove('append_to_note', {
					path: activePath,
					content: '\\nAppended E2E Line',
				});
				const afterAppend = await app.vault.read(activeFile);
				const appendOk = !rAppend?.isError && afterAppend.includes('Appended E2E Line');

				// 3. insert_under_heading
				const rInsert = await callWithAutoApprove('insert_under_heading', {
					path: taskPath,
					heading: 'Tasks',
					content: '- [ ] Toggle Me E2E',
					position: 'end',
				});
				const taskFile = app.vault.getAbstractFileByPath(taskPath);
				const afterInsert = await app.vault.read(taskFile);
				const insertOk = !rInsert?.isError && afterInsert.includes('- [ ] Toggle Me E2E');

				// 4. toggle_task
				const taskLines = afterInsert.split(/\\r?\\n/);
				const toggleLineNum = taskLines.findIndex((l) => l.includes('Toggle Me E2E')) + 1;
				const rToggle = toggleLineNum > 0
					? await callWithAutoApprove('toggle_task', {
						path: taskPath,
						line: toggleLineNum,
						completed: true,
						expectedText: 'Toggle Me E2E',
					})
					: { isError: true };
				const afterToggle = await app.vault.read(taskFile);
				const toggleOk = !rToggle?.isError && afterToggle.includes('- [x] Toggle Me E2E');

				// 5. auto_link_note
				const rAutoLink = await callWithAutoApprove('auto_link_note', { path: autoHostPath });
				const afterAutoLink = await app.vault.read(app.vault.getAbstractFileByPath(autoHostPath));
				const autoLinkOk = !rAutoLink?.isError && afterAutoLink.includes('[[ExtAutoLinkTarget]]');

				// 6. query_metadata
				const rMeta = await callLocal('query_metadata', {
					folder,
					tags: ['e2e-meta'],
					filters: [{ key: 'status', operator: '==', value: 'active' }],
				});
				const metaOk = !rMeta?.isError && (rMeta?.content?.[0]?.text || '').includes('meta_note.md');

				// 7. grep_search
				const rGrep = await callLocal('grep_search', {
					query: 'E2E_GREP_UNIQUE_TOKEN',
					path: folder,
				});
				const grepOk = !rGrep?.isError && (rGrep?.content?.[0]?.text || '').includes('E2E_GREP_UNIQUE_TOKEN');

				// 8. glob_files
				const rGlob = await callLocal('glob_files', {
					pattern: '**/*.md',
					path: folder,
				});
				const globText = rGlob?.content?.[0]?.text || '';
				const globOk = !rGlob?.isError && globText.includes('active_note.md') && globText.includes('meta_note.md');

				// 9. append_to_daily_note
				const rDailyAppend = await callWithAutoApprove('append_to_daily_note', {
					content: 'E2E Daily Append Marker',
					heading: 'Log',
				});
				const dailyAppendOk = !rDailyAppend?.isError;

				// 10. read_daily_note
				const rDailyRead = await callLocal('read_daily_note', {});
				const dailyReadOk = !rDailyRead?.isError && (rDailyRead?.content?.[0]?.text || '').includes('E2E Daily Append Marker');

				// 11. read_daily_notes_range
				const fmt = (d) => d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
				const today = new Date();
				const yesterday = new Date();
				yesterday.setDate(today.getDate() - 1);
				const rDailyRange = await callLocal('read_daily_notes_range', {
					startDate: fmt(yesterday),
					endDate: fmt(today),
				});
				const dailyRangeOk = !rDailyRange?.isError && (rDailyRange?.content?.[0]?.text || '').includes('E2E Daily Append Marker');

				return {
					success:
						readActiveOk &&
						appendOk &&
						insertOk &&
						toggleOk &&
						autoLinkOk &&
						metaOk &&
						grepOk &&
						globOk &&
						dailyAppendOk &&
						dailyReadOk &&
						dailyRangeOk,
					readActiveOk,
					appendOk,
					insertOk,
					toggleOk,
					autoLinkOk,
					metaOk,
					grepOk,
					globOk,
					dailyAppendOk,
					dailyReadOk,
					dailyRangeOk,
				};
			} finally {
				lumina.settings.chat.agentExecutionMode = origExecMode;
				await lumina.saveSettings();
				app.workspace.getLeavesOfType('lumina-chat').forEach((l) => l.detach());
				for (const l of openedLeaves) {
					try { l.detach(); } catch {}
				}
				for (const p of [folder, dailyDir]) {
					const f = app.vault.getAbstractFileByPath(p);
					if (f) {
						try { await app.vault.delete(f, true); } catch {}
					}
				}
				try {
					if (dailyCfgExisted && typeof dailyCfgRaw === 'string') {
						await app.vault.adapter.write(dailyCfgPath, dailyCfgRaw);
					} else if (await app.vault.adapter.exists(dailyCfgPath)) {
						await app.vault.adapter.remove(dailyCfgPath);
					}
				} catch {}
				try {
					if (corePluginsExisted && typeof corePluginsRaw === 'string') {
						await app.vault.adapter.write(corePluginsPath, corePluginsRaw);
					} else if (await app.vault.adapter.exists(corePluginsPath)) {
						await app.vault.adapter.remove(corePluginsPath);
					}
				} catch {}
			}
		})()`);

		reporter.record(
			'Core Built-in MCP Extended Tools (11 Tools: Active/Append/Heading/Task/AutoLink/Metadata/Grep/Glob/Daily)',
			Boolean(ext11Res?.success),
			JSON.stringify(ext11Res),
			Date.now() - tCoreMcp11,
		);
	} catch (err) {
		reporter.record(
			'Core Built-in MCP Extended Tools (11 Tools: Active/Append/Heading/Task/AutoLink/Metadata/Grep/Glob/Daily)',
			false,
			err.message,
			Date.now() - tCoreMcp11,
		);
	}

	// ── 1-B. 로컬 HTTP MCP 서버 인증, CORS 및 JSON-RPC 핸드셰이크 검증 (Desktop 전용) ──
	const tHttp = Date.now();
	try {
		const isMobile = await client.evaluate(`Boolean(app.isMobile)`);
		if (isMobile) {
			reporter.recordSkip(
				'Local HTTP MCP Server Auth, CORS & JSON-RPC Handshake',
				'Skipped: Local HTTP MCP server is desktop-only',
				Date.now() - tHttp,
			);
		} else {
			let httpPort = 0;
			let httpAuthOk = false;
			let httpDetails = {};
			try {
				httpPort = await client.evaluate(`(async () => {
					const lumina = app.plugins.plugins['lumina'];
					window.__luminaE2eOrigMcp = JSON.parse(JSON.stringify(lumina.settings.mcp || {}));
					lumina.settings.mcp.serverEnabled = true;
					lumina.settings.mcp.serverPort = 27189;
					lumina.settings.mcp.serverAuthToken = 'e2e-mcp-token-123';
					lumina.settings.mcp.syncCliMcp = false;
					await lumina.mcpManager.syncServers();
					return lumina.mcpManager.localServer?.port || 0;
				})()`);
				if (httpPort > 0) {
					const origin = 'http://127.0.0.1:' + httpPort;
					const rNoAuth = await httpPost(httpPort, '/message', {}, '{}');
					const rBadAuth = await httpPost(httpPort, '/message', { Authorization: 'Bearer wrong-token' }, '{}');
					const rBadOrigin = await httpPost(
						httpPort,
						'/message',
						{ Authorization: 'Bearer e2e-mcp-token-123', Origin: 'https://evil.example' },
						'{}',
					);
					const rInit = await httpPost(
						httpPort,
						'/sse',
						{
							Authorization: 'Bearer e2e-mcp-token-123',
							Origin: origin,
							'Content-Type': 'application/json',
							Accept: 'application/json, text/event-stream',
						},
						JSON.stringify({
							jsonrpc: '2.0',
							id: 1,
							method: 'initialize',
							params: {
								protocolVersion: '2025-03-26',
								capabilities: {},
								clientInfo: { name: 'lumina-e2e', version: '1.0.0' },
							},
						}),
					);
					const sessionId = String(rInit.headers?.['mcp-session-id'] || '');
					const initOk =
						rInit.status === 200 &&
						sessionId.length > 0 &&
						rInit.body.includes('"result"') &&
						!rInit.body.includes('"error"');

					let rPing = { status: 0, body: '' };
					let pingOk = false;
					let rCall = { status: 0, body: '' };
					let callOk = false;
					if (initOk) {
						rPing = await httpPost(
							httpPort,
							'/message',
							{
								Authorization: 'Bearer e2e-mcp-token-123',
								Origin: origin,
								'Mcp-Session-Id': sessionId,
								'Content-Type': 'application/json',
								Accept: 'application/json, text/event-stream',
							},
							'{"jsonrpc":"2.0","id":2,"method":"ping"}',
						);
						pingOk =
							rPing.status === 200 &&
							rPing.body.includes('"id":2') &&
							rPing.body.includes('"result"') &&
							!rPing.body.includes('"error"');

						rCall = await httpPost(
							httpPort,
							'/message',
							{
								Authorization: 'Bearer e2e-mcp-token-123',
								Origin: origin,
								'Mcp-Session-Id': sessionId,
								'Content-Type': 'application/json',
								Accept: 'application/json, text/event-stream',
							},
							JSON.stringify({
								jsonrpc: '2.0',
								id: 3,
								method: 'tools/call',
								params: {
									name: 'list_folders',
									arguments: {},
								},
							}),
						);
						callOk =
							rCall.status === 200 &&
							rCall.body.includes('"id":3') &&
							rCall.body.includes('"result"') &&
							!rCall.body.includes('"isError":true');
					}

					httpDetails = {
						httpPort,
						noAuth: rNoAuth.status,
						badAuth: rBadAuth.status,
						badOrigin: rBadOrigin.status,
						initStatus: rInit.status,
						hasSessionId: sessionId.length > 0,
						initOk,
						pingStatus: rPing.status,
						pingOk,
						callStatus: rCall.status,
						callOk,
					};
					httpAuthOk =
						rNoAuth.status === 401 &&
						rBadAuth.status === 401 &&
						rBadOrigin.status === 403 &&
						initOk &&
						pingOk &&
						callOk;
				}
			} finally {
				await client.evaluate(`(async () => {
					const lumina = app.plugins.plugins['lumina'];
					if (lumina && window.__luminaE2eOrigMcp) {
						lumina.settings.mcp = window.__luminaE2eOrigMcp;
						delete window.__luminaE2eOrigMcp;
						await lumina.saveSettings();
						await lumina.mcpManager.syncServers().catch(() => {});
					}
				})()`).catch(() => {});
			}

			reporter.record(
				'Local HTTP MCP Server Auth, CORS & JSON-RPC Handshake',
				httpAuthOk,
				JSON.stringify(httpDetails),
				Date.now() - tHttp,
			);
		}
	} catch (err) {
		reporter.record('Local HTTP MCP Server Auth, CORS & JSON-RPC Handshake', false, err.message, Date.now() - tHttp);
	}

	// ── 2. SecretStorage 보안 감사 (data.json 평문 미노출) ───────────────────
	const tSec = Date.now();
	try {
		const secRes = await client.evaluate(`(async () => {
			const lumina = app.plugins.plugins['lumina'];
			if (!app.secretStorage) {
				return { skipped: true, skippedReason: 'app.secretStorage unavailable on this Obsidian build' };
			}
			const sentinel = 'sk-e2e-sentinel-' + Date.now();
			const provId = 'e2e-secret-prov';
			const origProviders = JSON.parse(JSON.stringify(lumina.settings.connections.providers || []));
			try {
				lumina.settings.connections.providers = [
					...origProviders.filter((p) => p.id !== provId),
					{
						id: provId,
						type: 'openai',
						credential: sentinel,
						availableModels: ['gpt-4o-mini'],
						isVerified: false,
					},
				];
				await lumina.saveSettings();
				const stored = app.secretStorage.getSecret('lumina-provider-' + provId);
				const diskPath = app.vault.configDir + '/plugins/lumina/data.json';
				const rawDisk = await app.vault.adapter.read(diskPath);
				const leakedInDisk = rawDisk.includes(sentinel);
				return {
					success: stored === sentinel && !leakedInDisk,
					storedMatched: stored === sentinel,
					leakedInDisk,
				};
			} finally {
				try { app.secretStorage.setSecret('lumina-provider-' + provId, ''); } catch {}
				lumina.settings.connections.providers = origProviders;
				await lumina.saveSettings();
			}
		})()`);

		if (secRes?.skipped) {
			reporter.recordSkip(
				'SecretStorage Security Audit: API Key Isolated from data.json',
				secRes.skippedReason || 'app.secretStorage unavailable',
				Date.now() - tSec,
			);
		} else {
			reporter.record(
				'SecretStorage Security Audit: API Key Isolated from data.json',
				Boolean(secRes?.success),
				JSON.stringify(secRes),
				Date.now() - tSec,
			);
		}
	} catch (err) {
		reporter.record('SecretStorage Security Audit: API Key Isolated from data.json', false, err.message, Date.now() - tSec);
	}

	// ── 3. Projects (멀티 프로젝트) UI CRUD & 격리 ───────────────────────────
	const tProj = Date.now();
	try {
		const projRes = await client.evaluate(`(async () => {
			const lumina = app.plugins.plugins['lumina'];
			const origProjects = JSON.parse(JSON.stringify(lumina.settings.projects || {}));
			const histBase = (lumina.settings.chat?.historyPath || 'chatHistory').replace(/\\/+$/, '');
			const projHistPath = histBase + '/' + ${JSON.stringify(EXT_PROJ_SUBFOLDER)};

			try {
				const getSettingRoot = () => app.setting?.activeTab?.containerEl || document;
				const getSettingDoc = () => getSettingRoot()?.ownerDocument || document;
				const queryInAnyDoc = (sel) => getSettingDoc().querySelector(sel) || document.querySelector(sel);

				// 1) Settings -> RAG 탭에서 "+ 새 프로젝트 만들기" -> ProjectSettingsModal 생성
				lumina.settingTab?.navigateTo('rag');
				app.setting.open();
				app.setting.openTabById('lumina');
				const dead = Date.now() + 4000;
				while (Date.now() < dead) {
					if (getSettingRoot()?.querySelector('.lumina-projects-settings-anchor')) break;
					await new Promise((r) => setTimeout(r, 80));
				}
				const tabRoot = getSettingRoot();
				// Obsidian 1.15+에서 삭제 버튼에도 mod-cta가 붙으므로 destructive/warning 및 빈 아이콘 버튼을 제외합니다.
				const addProjBtn = Array.from(tabRoot?.querySelectorAll('.lumina-settings__body button.mod-cta') || []).find(
					(b) => !b.classList.contains('mod-destructive') && !b.classList.contains('mod-warning') && (b.textContent || '').trim().length > 0,
				);
				addProjBtn?.click();

				let modal = null;
				const mDead = Date.now() + 2500;
				while (Date.now() < mDead) {
					modal = queryInAnyDoc('.lumina-settings-modal');
					if (modal) break;
					await new Promise((r) => setTimeout(r, 80));
				}
				if (!modal) return { success: false, reason: 'ProjectSettingsModal did not open' };
				const inputs = modal.querySelectorAll('input[type="text"]');
				if (inputs.length < 2) return { success: false, reason: 'Project inputs missing' };

				inputs[0].value = 'E2E Isolated Project';
				inputs[0].dispatchEvent(new Event('input', { bubbles: true }));
				inputs[1].value = ${JSON.stringify(EXT_PROJ_SUBFOLDER)};
				inputs[1].dispatchEvent(new Event('input', { bubbles: true }));
				await new Promise((r) => setTimeout(r, 100));

				modal.querySelector('.lumina-sticky-save-setting button.mod-cta')?.click();
				await new Promise((r) => setTimeout(r, 300));
				app.setting.close();

				const createdProj = lumina.settings.projects.list.find((p) => p.name === 'E2E Isolated Project');
				if (!createdProj) return { success: false, reason: 'Created project not persisted' };
				// 테스트용 프로젝트 전환 시 전체 볼트를 백그라운드로 재인덱싱하지 않도록 임시 폴더로 범위 제한
				createdProj.ragIncludedPaths = [projHistPath];
				await lumina.saveSettings();

				// 2) Chat View ProjectSelector로 신규 프로젝트 전환
				app.commands.executeCommandById('lumina:open-chat');
				await new Promise((r) => setTimeout(r, 350));

				document.querySelector('.lumina-project-selector__trigger')?.click();
				await new Promise((r) => setTimeout(r, 150));
				const projItems = Array.from(document.querySelectorAll('.lumina-project-selector__item'));
				const targetItem = projItems.find((el) => (el.textContent || '').includes('E2E Isolated Project'));
				targetItem?.click();
				await new Promise((r) => setTimeout(r, 250));
				const switchedActive = lumina.settings.projects.activeProjectId === createdProj.id;

				// 3) 프로젝트별 히스토리 폴더 격리 검증
				let cur = '';
				for (const seg of projHistPath.split('/').filter(Boolean)) {
					cur = cur ? cur + '/' + seg : seg;
					if (!app.vault.getAbstractFileByPath(cur)) await app.vault.createFolder(cur);
				}
				const sessPayload = {
					id: 'e2e-proj-sess-1',
					title: 'E2E_PROJ_ISOLATED_SESSION',
					createdAt: Date.now(),
					updatedAt: Date.now(),
					providerId: 'mock',
					modelId: 'mock-model-a',
					messages: [{ id: 'm1', role: 'user', content: 'E2E_EXT_HIST_MSG', timestamp: Date.now() }],
				};
				const b64 = btoa(unescape(encodeURIComponent(JSON.stringify(sessPayload))));
				const iso = new Date(sessPayload.createdAt).toISOString();
				const projHistContent = [
					'---',
					'id: e2e-proj-sess-1',
					'title: "E2E_PROJ_ISOLATED_SESSION"',
					'provider: mock',
					'model: "mock-model-a"',
					'created: ' + iso,
					'updated: ' + iso,
					'---',
					'',
					'<!-- LUMINA_HISTORY_DATA_V2: ' + b64 + ' -->',
				].join('\\n');
				await app.vault.create(projHistPath + '/__e2e_proj_hist__.md', projHistContent);

				document.querySelector('.lumina-chat__header .lumina-chat__icon-btn:has(svg.lucide-history)')?.click();
				await new Promise((r) => setTimeout(r, 350));
				document.querySelector('.lumina-history__header > button.lumina-history__icon-btn')?.click();
				let visibleInNewProj = false;
				const hDead1 = Date.now() + 2500;
				while (Date.now() < hDead1) {
					visibleInNewProj = Array.from(document.querySelectorAll('.lumina-history__item')).some((el) =>
						(el.textContent || '').includes('E2E_PROJ_ISOLATED_SESSION'),
					);
					if (visibleInNewProj) break;
					await new Promise((r) => setTimeout(r, 100));
				}

				// Default 프로젝트로 복귀 시 실제 activeProjectId 전환 및 히스토리 패널 유지 상태에서 세션 숨김 확인
				document.querySelector('.lumina-project-selector__trigger')?.click();
				await new Promise((r) => setTimeout(r, 150));
				const defItem = Array.from(document.querySelectorAll('.lumina-project-selector__item'))[0];
				defItem?.click();
				await new Promise((r) => setTimeout(r, 200));
				const switchedBackToDefault = lumina.settings.projects.activeProjectId === 'default';
				const historyPanelStillOpen = Boolean(document.querySelector('.lumina-history'));
				let visibleInDefault = true;
				if (switchedBackToDefault && historyPanelStillOpen) {
					const hDead2 = Date.now() + 2500;
					while (Date.now() < hDead2) {
						visibleInDefault = Array.from(document.querySelectorAll('.lumina-history__item')).some((el) =>
							(el.textContent || '').includes('E2E_PROJ_ISOLATED_SESSION'),
						);
						if (!visibleInDefault) break;
						await new Promise((r) => setTimeout(r, 100));
					}
				}

				return {
					success: switchedActive && visibleInNewProj && switchedBackToDefault && historyPanelStillOpen && !visibleInDefault,
					switchedActive,
					visibleInNewProj,
					switchedBackToDefault,
					historyPanelStillOpen,
					visibleInDefault,
				};
			} finally {
				const sDoc = app.setting?.activeTab?.containerEl?.ownerDocument || document;
				sDoc.querySelectorAll('.modal-close-button').forEach((b) => b.click());
				document.querySelectorAll('.modal-close-button').forEach((b) => b.click());
				app.setting?.close?.();
				app.workspace.getLeavesOfType('lumina-chat').forEach((l) => l.detach());
				lumina.settings.projects = origProjects;
				await lumina.saveSettings();
				await lumina.loadSettings();
				const ph = app.vault.getAbstractFileByPath(projHistPath);
				if (ph) await app.vault.delete(ph, true);
			}
		})()`);

		reporter.record(
			'Projects CRUD, Chat ProjectSelector Switch & History Isolation',
			Boolean(projRes?.success),
			JSON.stringify(projRes),
			Date.now() - tProj,
		);
	} catch (err) {
		reporter.record('Projects CRUD, Chat ProjectSelector Switch & History Isolation', false, err.message, Date.now() - tProj);
	}

	// ── 4. Frontmatter 자동생성 (autoFrontmatter) 실동작 ─────────────────────
	const tFm = Date.now();
	try {
		const fmRes = await client.evaluate(`(async () => {
			const lumina = app.plugins.plugins['lumina'];
			const origProviders = JSON.parse(JSON.stringify(lumina.settings.connections.providers || []));
			const origTaskProv = lumina.settings.connections.taskProviderId;
			const origTaskModel = lumina.settings.connections.taskModelId;
			const origAutoFm = lumina.settings.misc.autoFrontmatter;

			try {
				const mockProv = {
					id: 'e2e-mock-prov',
					type: 'custom',
					name: 'E2E FM Mock',
					baseUrl: ${JSON.stringify(mockServer.url)},
					credential: 'e2e-mock-key',
					availableModels: ['mock-model-a'],
					isVerified: true,
				};
				lumina.settings.connections.providers = [mockProv, ...origProviders.filter((p) => p.id !== 'e2e-mock-prov')];
				lumina.settings.connections.taskProviderId = 'e2e-mock-prov';
				lumina.settings.connections.taskModelId = 'mock-model-a';
				lumina.settings.misc.autoFrontmatter = true;
				await lumina.saveSettings();

				lumina.frontmatterManager.registerEvents();

				const f1 = await app.vault.create(
					${JSON.stringify(EXT_FM_NOTE)},
					'# Auto Frontmatter E2E\\n\\nThis paragraph is deliberately longer than fifty characters to pass the minimum length check for automatic frontmatter generation.',
				);
				const f2 = await app.vault.create(${JSON.stringify(EXT_FM_OTHER)}, '# Other Note');

				const leaf = app.workspace.getLeaf(true);
				await leaf.openFile(f1);
				app.workspace.setActiveLeaf(leaf, { focus: true });
				await new Promise((r) => setTimeout(r, 250));

				// modify 이벤트 트리거 (8초 디바운스 시작)
				await app.vault.modify(f1, (await app.vault.read(f1)) + '\\n\\nEdited body line for autoFrontmatter trigger.');

				// 디바운스(8s) + LLM 완료 대기 후 다른 노트로 전환해 pendingUpdates 플러시
				await new Promise((r) => setTimeout(r, 9200));
				await leaf.openFile(f2);

				let applied = false;
				let finalText = '';
				const dead = Date.now() + 5000;
				while (Date.now() < dead) {
					finalText = await app.vault.read(f1);
					if (finalText.includes('e2e-alpha') && finalText.includes('description:')) {
						applied = true;
						break;
					}
					await new Promise((r) => setTimeout(r, 150));
				}

				leaf.detach();
				return {
					success: applied,
					hasTags: finalText.includes('e2e-alpha'),
					hasDesc: finalText.includes('description:'),
				};
			} finally {
				lumina.settings.connections.providers = origProviders;
				lumina.settings.connections.taskProviderId = origTaskProv;
				lumina.settings.connections.taskModelId = origTaskModel;
				lumina.settings.misc.autoFrontmatter = origAutoFm;
				await lumina.saveSettings();
				lumina.frontmatterManager.clearEvents();
				lumina.frontmatterManager.registerIfEnabled();
				app.workspace.getLeavesOfType('markdown').forEach((l) => {
					const p = l.view?.file?.path;
					if (p === ${JSON.stringify(EXT_FM_NOTE)} || p === ${JSON.stringify(EXT_FM_OTHER)}) l.detach();
				});
				for (const p of [${JSON.stringify(EXT_FM_NOTE)}, ${JSON.stringify(EXT_FM_OTHER)}]) {
					const f = app.vault.getAbstractFileByPath(p);
					if (f) await app.vault.delete(f, true);
				}
			}
		})()`, 30000);

		reporter.record(
			'Frontmatter Auto-Generation (8s Debounce, LLM JSON & File-Switch Flush)',
			Boolean(fmRes?.success),
			JSON.stringify(fmRes),
			Date.now() - tFm,
		);
	} catch (err) {
		reporter.record('Frontmatter Auto-Generation (8s Debounce, LLM JSON & File-Switch Flush)', false, err.message, Date.now() - tFm);
	}

	// ── 5. Graph View 인터랙션 & Export to Canvas ────────────────────────────
	const tGraph = Date.now();
	try {
		try {
			await client.evaluate(`(async () => {
				await app.vault.create(${JSON.stringify(EXT_GRAPH_B)}, '# Graph Ext B\\nTarget note.');
				const fa = await app.vault.create(${JSON.stringify(EXT_GRAPH_A)}, '# Graph Ext A\\nLinks to [[__lumina_e2e_ext_graph_b__]].');
				const leaf = app.workspace.getLeaf(true);
				await leaf.openFile(fa);
				app.commands.executeCommandById('lumina:open-graph-view');
			})()`);

			await waitForOrThrow(
				() => client.evaluate(`Boolean(document.querySelector('.lumina-graph-controls__header'))`),
				'Graph Controls 헤더 마운트',
				8000,
			);

			await physicalClick(client, input, '.lumina-graph-controls__header');
			await waitForOrThrow(
				() => client.evaluate(`Boolean(document.querySelector('.lumina-graph-controls.expanded'))`),
				'Graph Controls 확장',
				4000,
			);

			const modeRes = await client.evaluate(`(async () => {
				const ctrl = document.querySelector('.lumina-graph-controls');
				const segBtns = ctrl.querySelectorAll('.lumina-graph-controls__segment-btn');
				// Global -> Local 전환 시 slider-row 3개 노출
				segBtns[1]?.click();
				await new Promise((r) => setTimeout(r, 150));
				const localSliderCount = ctrl.querySelectorAll('.lumina-graph-controls__slider-row').length;
				segBtns[0]?.click();
				// Local -> Global 디바운스(250ms) 재빌드로 GraphControls가 재마운트될 수 있어 안정화를 기다립니다.
				await new Promise((r) => setTimeout(r, 600));
				return {
					localSliderCount,
					stillExpanded: Boolean(document.querySelector('.lumina-graph-controls.expanded')),
				};
			})()`);

			if (!modeRes.stillExpanded) {
				await physicalClick(client, input, '.lumina-graph-controls__header');
				await waitForOrThrow(
					() => client.evaluate(`Boolean(document.querySelector('.lumina-graph-controls.expanded'))`),
					'Graph Controls 재확장',
					4000,
				);
			}

			await client.evaluate(`(() => {
				const searchInput = document.querySelector('.lumina-graph-controls__search-input');
				const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')?.set;
				if (setter) setter.call(searchInput, 'Graph Ext');
				else searchInput.value = 'Graph Ext';
				searchInput.dispatchEvent(new Event('input', { bubbles: true }));
			})()`);

			const hasClearBtn = Boolean(
				await waitForOrThrow(
					() => client.evaluate(`Boolean(document.querySelector('.lumina-graph-controls__clear-btn'))`),
					'Graph Controls 검색 초기화 버튼 표시',
					3000,
				),
			);

			await physicalClick(client, input, '.lumina-graph-controls__clear-btn');

			const graphClearState = await client.evaluate(`(async () => {
				const ctrl = document.querySelector('.lumina-graph-controls');
				let clearedOk = false;
				let valueAfterClear = '';
				const cDead = Date.now() + 1500;
				while (Date.now() < cDead) {
					const inp = ctrl?.querySelector('.lumina-graph-controls__search-input');
					const btn = ctrl?.querySelector('.lumina-graph-controls__clear-btn');
					valueAfterClear = inp?.value ?? '';
					if (valueAfterClear === '' && !btn) {
						clearedOk = true;
						break;
					}
					await new Promise((r) => setTimeout(r, 80));
				}

				// Export 버튼이 존재하고 활성화(!disabled)될 때까지 대기 (disabled 상태 통과 차단)
				let exportFound = false;
				let exportEnabled = false;
				const btnDead = Date.now() + 5000;
				while (Date.now() < btnDead) {
					const exportBtn = ctrl?.querySelector('.lumina-graph-controls__export-btn');
					exportFound = Boolean(exportBtn);
					if (exportBtn && !exportBtn.disabled) {
						exportEnabled = true;
						break;
					}
					await new Promise((r) => setTimeout(r, 100));
				}

				return { clearedOk, valueAfterClear, exportFound, exportEnabled };
			})()`);

			let exportCreated = false;
			if (graphClearState.exportFound && graphClearState.exportEnabled) {
				const beforeCanvasPaths = await client.evaluate(
					`app.vault.getFiles().filter((f) => f.extension === 'canvas').map((f) => f.path)`,
				);
				await physicalClick(client, input, '.lumina-graph-controls__export-btn');
				exportCreated = await client.evaluate(`(async () => {
					const beforeCanvas = new Set(${JSON.stringify(beforeCanvasPaths)});
					let afterCanvas = [];
					const eDead = Date.now() + 4000;
					while (Date.now() < eDead) {
						afterCanvas = app.vault.getFiles().filter((f) => f.extension === 'canvas' && !beforeCanvas.has(f.path));
						if (afterCanvas.length >= 1) break;
						await new Promise((r) => setTimeout(r, 120));
					}
					const createdPaths = new Set(afterCanvas.map((c) => c.path));
					app.workspace.getLeavesOfType('canvas').forEach((l) => {
						if (createdPaths.has(l.view?.file?.path)) l.detach();
					});
					for (const c of afterCanvas) {
						await app.vault.delete(c, true);
					}
					return afterCanvas.length >= 1;
				})()`);
			}

			const graphCheck = {
				success:
					modeRes.localSliderCount === 3 &&
					hasClearBtn &&
					graphClearState.clearedOk &&
					graphClearState.exportFound &&
					graphClearState.exportEnabled &&
					exportCreated,
				localSliderCount: modeRes.localSliderCount,
				hasClearBtn,
				clearedOk: graphClearState.clearedOk,
				valueAfterClear: graphClearState.valueAfterClear,
				exportFound: graphClearState.exportFound,
				exportEnabled: graphClearState.exportEnabled,
				exportCreated,
			};

			reporter.record(
				'Graph View Controls Interaction (Mode Switch, Search Clear, Sliders & Export)',
				Boolean(graphCheck?.success),
				JSON.stringify(graphCheck),
				Date.now() - tGraph,
			);
		} finally {
			await client.evaluate(`(async () => {
				app.workspace.getLeavesOfType('lumina-graph').forEach((l) => l.detach());
				app.workspace.getLeavesOfType('markdown').forEach((l) => {
					const p = l.view?.file?.path;
					if (p === ${JSON.stringify(EXT_GRAPH_A)} || p === ${JSON.stringify(EXT_GRAPH_B)}) l.detach();
				});
				for (const p of [${JSON.stringify(EXT_GRAPH_A)}, ${JSON.stringify(EXT_GRAPH_B)}]) {
					const f = app.vault.getAbstractFileByPath(p);
					if (f) await app.vault.delete(f, true);
				}
			})()`).catch(() => {});
		}
	} catch (err) {
		reporter.record('Graph View Controls Interaction (Mode Switch, Search Clear, Sliders & Export)', false, err.message, Date.now() - tGraph);
	}

	// ── 6. 멀티 포맷 문서 파서 (DOCX/XLSX/PPTX/EPUB) & RAG Watch / 격리 Reindex ─
	const tParsers = Date.now();
	try {
		const docxBytes = Array.from(buildMinimalDocxBytes(['E2E_DOCX_PARSER_SENTINEL']));
		const xlsxBytes = Array.from(buildMinimalXlsxBytes('DataSheet', [['Header1', 'Header2'], ['E2E_XLSX_PARSER_SENTINEL', '99']]));
		const pptxBytes = Array.from(buildMinimalPptxBytes(['E2E_PPTX_PARSER_SENTINEL']));
		const epubBytes = Array.from(buildMinimalEpubBytes('E2E Book', ['E2E_EPUB_PARSER_SENTINEL']));

		const parseRagRes = await client.evaluate(`(async () => {
			const lumina = app.plugins.plugins['lumina'];
			const folder = ${JSON.stringify(EXT_PARSERS_DIR)};
			const origExecMode = lumina.settings.chat.agentExecutionMode;
			const origRespectExclusions = lumina.settings.mcp?.agentRespectRagExclusions;
			const origSyncMode = lumina.settings.rag?.syncMode;
			let watchedPath = '';
			let createdWatchFolder = '';

			try {
				if (app.vault.getAbstractFileByPath(folder)) await app.vault.delete(app.vault.getAbstractFileByPath(folder), true);
				await app.vault.createFolder(folder);

				await app.vault.createBinary(folder + '/sample.docx', new Uint8Array(${JSON.stringify(docxBytes)}).buffer);
				await app.vault.createBinary(folder + '/sample.xlsx', new Uint8Array(${JSON.stringify(xlsxBytes)}).buffer);
				await app.vault.createBinary(folder + '/sample.pptx', new Uint8Array(${JSON.stringify(pptxBytes)}).buffer);
				await app.vault.createBinary(folder + '/sample.epub', new Uint8Array(${JSON.stringify(epubBytes)}).buffer);

				// PathGuard 포함/제외 경로 설정과 무관하게 4종 파서 검증
				lumina.settings.mcp.agentRespectRagExclusions = false;

				const readTool = lumina.mcpManager.getAllTools().find((t) => t.name === 'read_note');
				if (!readTool) {
					return {
						success: false,
						parsersOk: false,
						ragIndexerPresent: Boolean(lumina?.indexer),
						reason: 'read_note tool missing',
					};
				}

				const readText = async (p) => {
					const res = await lumina.mcpManager.callTool(readTool._serverId, 'read_note', { path: p });
					return res?.content?.[0]?.text || '';
				};

				const docxOk = (await readText(folder + '/sample.docx')).includes('E2E_DOCX_PARSER_SENTINEL');
				const xlsxOk = (await readText(folder + '/sample.xlsx')).includes('E2E_XLSX_PARSER_SENTINEL');
				const pptxOk = (await readText(folder + '/sample.pptx')).includes('E2E_PPTX_PARSER_SENTINEL');
				const epubOk = (await readText(folder + '/sample.epub')).includes('E2E_EPUB_PARSER_SENTINEL');

				// RAG watch 증분 색인 시 4종 바이너리 픽스처가 불필요하게 함께 색인되어 지연되지 않도록 먼저 정리
				const parserDir = app.vault.getAbstractFileByPath(folder);
				if (parserDir) await app.vault.delete(parserDir, true);

				const ragIndexerPresent = Boolean(lumina.indexer);
				let ragWatchOk = false;
				let ragNote = 'RAG inactive';

				if (ragIndexerPresent) {
					// 이전 스위트에서 진행 중인 백그라운드 색인이 있으면 완료될 때까지 대기
					const idleDead = Date.now() + 10000;
					while (Date.now() < idleDead && lumina.indexer.indexing) {
						await new Promise((r) => setTimeout(r, 200));
					}

					// 사용자 실제 볼트 인덱스를 건드리지 않고, 허용된 경로에 단일 임시 파일만 생성/삭제해 RagWatchManager 증분 색인 검증
					const activeProj = lumina.settings.projects?.list?.find((p) => p.id === lumina.settings.projects?.activeProjectId);
					const included = (activeProj?.ragIncludedPaths || [])
						.map((p) => (p || '').trim().replace(/\\\\/g, '/').replace(/^\\/+|\\/+$/g, ''))
						.filter(Boolean);
					const watchBase = included.length > 0 ? included[0] : ${JSON.stringify(EXT_RAG_DIR)};
					if (!app.vault.getAbstractFileByPath(watchBase)) {
						let cur = '';
						for (const seg of watchBase.split('/').filter(Boolean)) {
							cur = cur ? cur + '/' + seg : seg;
							if (!app.vault.getAbstractFileByPath(cur)) {
								await app.vault.createFolder(cur);
								if (!createdWatchFolder) createdWatchFolder = cur;
							}
						}
					}
					watchedPath = watchBase + '/__lumina_e2e_watch_target__.md';
					const oldWatched = app.vault.getAbstractFileByPath(watchedPath);
					if (oldWatched) await app.vault.delete(oldWatched, true);

					lumina.settings.rag.syncMode = 'watch';
					lumina.watchManager.registerWatchEvents();

					// 1) create 이벤트 -> 2초 디바운스 후 자동 증분 색인 및 완료(indexing=false) 확인
					await app.vault.create(watchedPath, '# Watched Note\\n\\nRAG_WATCH_E2E_SENTINEL incremental test.');
					let watchCreatedIndexed = false;
					const cDead = Date.now() + 15000;
					while (Date.now() < cDead) {
						if (lumina.indexer.indexedPaths?.has?.(watchedPath) && !lumina.indexer.indexing) {
							watchCreatedIndexed = true;
							break;
						}
						await new Promise((r) => setTimeout(r, 200));
					}

					// 2) delete 이벤트 -> 2초 디바운스 후 인덱스 자동 제거 확인
					const wf = app.vault.getAbstractFileByPath(watchedPath);
					if (wf) await app.vault.delete(wf, true);
					let watchDeletedRemoved = false;
					const dDead = Date.now() + 15000;
					while (Date.now() < dDead) {
						if (!lumina.indexer.indexedPaths?.has?.(watchedPath)) {
							watchDeletedRemoved = true;
							break;
						}
						await new Promise((r) => setTimeout(r, 200));
					}

					ragWatchOk = watchCreatedIndexed && watchDeletedRemoved;
					ragNote = 'watchCreate=' + watchCreatedIndexed + ', watchDelete=' + watchDeletedRemoved;
				}

				return {
					parsersOk: docxOk && xlsxOk && pptxOk && epubOk,
					docxOk,
					xlsxOk,
					pptxOk,
					epubOk,
					ragIndexerPresent,
					ragWatchOk,
					ragNote,
				};
			} finally {
				lumina.settings.chat.agentExecutionMode = origExecMode;
				lumina.settings.mcp.agentRespectRagExclusions = origRespectExclusions;
				if (origSyncMode !== undefined) lumina.settings.rag.syncMode = origSyncMode;
				await lumina.saveSettings();
				if (lumina.settings.rag?.syncMode === 'watch') {
					lumina.watchManager?.registerWatchEvents?.();
				} else {
					lumina.watchManager?.clearWatchEvents?.();
				}
				if (watchedPath) {
					const wf = app.vault.getAbstractFileByPath(watchedPath);
					if (wf) await app.vault.delete(wf, true);
				}
				if (createdWatchFolder) {
					const dir = app.vault.getAbstractFileByPath(createdWatchFolder);
					if (dir) await app.vault.delete(dir, true);
				}
				const pf = app.vault.getAbstractFileByPath(folder);
				if (pf) await app.vault.delete(pf, true);
			}
		})()`, 45000);

		reporter.record(
			'Multi-Format Document Parsers (DOCX/XLSX/PPTX/EPUB)',
			Boolean(parseRagRes?.parsersOk),
			JSON.stringify({
				docxOk: parseRagRes?.docxOk,
				xlsxOk: parseRagRes?.xlsxOk,
				pptxOk: parseRagRes?.pptxOk,
				epubOk: parseRagRes?.epubOk,
			}),
			Date.now() - tParsers,
		);

		if (!parseRagRes?.ragIndexerPresent) {
			reporter.recordSkip(
				'RAG Watch Incremental Create/Delete Indexing',
				'Skipped: lumina.indexer is not active in vault settings',
				0,
			);
		} else {
			reporter.record(
				'RAG Watch Incremental Create/Delete Indexing',
				Boolean(parseRagRes?.ragWatchOk),
				String(parseRagRes?.ragNote || ''),
				Date.now() - tParsers,
			);
		}
	} catch (err) {
		reporter.record('Multi-Format Document Parsers (DOCX/XLSX/PPTX/EPUB)', false, err.message, Date.now() - tParsers);
		reporter.record('RAG Watch Incremental Create/Delete Indexing', false, err.message, Date.now() - tParsers);
	}

	// ── 6-B. RAG 인덱스 커맨드 (clear-index & reindex-vault) 격리 프로젝트 실행 검증 ──
	const tIndexCmds = Date.now();
	try {
		const idxCmdRes = await client.evaluate(`(async () => {
			const lumina = app.plugins.plugins['lumina'];
			const hasIndexer = Boolean(lumina?.indexer);
			document.querySelectorAll('.notice').forEach((n) => n.remove());

			if (!hasIndexer) {
				return {
					skipped: true,
					reason: 'Skipped: lumina.indexer is not active in vault settings',
				};
			}

			// 진행 중인 기존 백그라운드 인덱싱이 있으면 완료 대기
			const idleDead = Date.now() + 10000;
			while (Date.now() < idleDead && lumina.indexer?.indexing) {
				await new Promise((r) => setTimeout(r, 200));
			}

			const tempProjId = '__e2e_rag_cmd_proj__';
			const tempProjName = 'E2E RAG Cmd Project';
			const tempFolder = '__lumina_e2e_rag_cmd__';
			const samplePath = tempFolder + '/reindex_sample.md';
			const origProjects = JSON.parse(JSON.stringify(lumina.settings.projects));
			const origActiveId = origProjects.activeProjectId;
			const chatWasOpen = app.workspace.getLeavesOfType('lumina-chat').length > 0;
			const configDir = (app.vault.configDir || '.obsidian').replace(/\\/+$/, '');
			const tempIndexPath = configDir + '/plugins/lumina/storage/index_' + tempProjId + '.json';

			const clickProjectItem = async (predicate) => {
				const trigger = document.querySelector('.lumina-project-selector__trigger');
				if (!trigger) return false;
				trigger.click();
				await new Promise((r) => setTimeout(r, 150));
				const items = Array.from(document.querySelectorAll('.lumina-project-selector__item'));
				const target = predicate(items);
				if (!target) {
					// 열려 있는 드롭다운 닫기
					trigger.click();
					return false;
				}
				target.click();
				return true;
			};

			try {
				const existingDir = app.vault.getAbstractFileByPath(tempFolder);
				if (existingDir) await app.vault.delete(existingDir, true);
				await app.vault.createFolder(tempFolder);
				await app.vault.create(
					samplePath,
					'# RAG Cmd E2E Sample\\n\\nScoped content for clear-index and reindex-vault verification.',
				);

				lumina.settings.projects.list = [
					...lumina.settings.projects.list.filter((p) => p.id !== tempProjId),
					{
						id: tempProjId,
						name: tempProjName,
						historySubfolder: '',
						ragIncludedPaths: [tempFolder],
						ragExcludedPaths: [],
					},
				];
				await lumina.saveSettings();

				app.commands.executeCommandById('lumina:open-chat');
				const chatDead = Date.now() + 3000;
				while (Date.now() < chatDead) {
					if (document.querySelector('.lumina-project-selector__trigger')) break;
					await new Promise((r) => setTimeout(r, 100));
				}

				const switchedToTemp = await clickProjectItem((items) =>
					items.find((el) => (el.textContent || '').includes(tempProjName)),
				);
				if (!switchedToTemp) {
					return {
						success: false,
						mode: 'isolated-project',
						reason: 'Failed to select temporary RAG command project in ProjectSelector',
					};
				}

				let tempIndexerReady = false;
				const sDead = Date.now() + 15000;
				while (Date.now() < sDead) {
					if (lumina.indexer?.projectId === tempProjId && !lumina.indexer.indexing) {
						tempIndexerReady = true;
						break;
					}
					await new Promise((r) => setTimeout(r, 150));
				}
				if (!tempIndexerReady) {
					return {
						success: false,
						mode: 'isolated-project',
						reason: 'Temporary project indexer did not become ready in time',
						activeIndexerProjectId: lumina.indexer?.projectId ?? null,
						stillIndexing: Boolean(lumina.indexer?.indexing),
					};
				}

				await app.commands.executeCommandById('lumina:clear-index');
				let clearedOk = false;
				const cDead = Date.now() + 5000;
				while (Date.now() < cDead) {
					if ((lumina.indexer.indexedChildChunks?.length ?? -1) === 0 && !lumina.indexer.indexing) {
						clearedOk = true;
						break;
					}
					await new Promise((r) => setTimeout(r, 100));
				}

				await app.commands.executeCommandById('lumina:reindex-vault');
				let reindexedCount = 0;
				let sampleIndexed = false;
				let reindexCompleted = false;
				const rDead = Date.now() + 25000;
				while (Date.now() < rDead) {
					reindexedCount = lumina.indexer.indexedChildChunks?.length ?? 0;
					sampleIndexed = Boolean(lumina.indexer.indexedPaths?.has?.(samplePath));
					const stillIndexing = Boolean(lumina.indexer.indexing);
					if (reindexedCount > 0 && sampleIndexed && !stillIndexing) {
						reindexCompleted = true;
						break;
					}
					await new Promise((r) => setTimeout(r, 200));
				}

				return {
					success: clearedOk && reindexedCount > 0 && sampleIndexed && reindexCompleted,
					mode: 'isolated-project',
					clearedOk,
					reindexedCount,
					sampleIndexed,
					reindexCompleted,
				};
			} finally {
				if (lumina.indexer?.projectId === tempProjId) {
					try { await lumina.indexer.resetIndex(); } catch {}
				}

				const origIdx = origProjects.list.findIndex((p) => p.id === origActiveId);
				const origProj = origIdx >= 0 ? origProjects.list[origIdx] : origProjects.list[0];
				const restoreIdx = origIdx >= 0 ? origIdx : 0;
				await clickProjectItem((items) => {
					if (origProj?.name) {
						const byName = items.find((el) => (el.textContent || '').includes(origProj.name));
						if (byName) return byName;
					}
					return items[restoreIdx] ?? items[0] ?? null;
				});
				const backDead = Date.now() + 5000;
				while (Date.now() < backDead) {
					if (lumina.settings.projects.activeProjectId === origActiveId) break;
					await new Promise((r) => setTimeout(r, 100));
				}

				lumina.settings.projects = origProjects;
				await lumina.saveSettings();

				const dir = app.vault.getAbstractFileByPath(tempFolder);
				if (dir) {
					try { await app.vault.delete(dir, true); } catch {}
				}
				try {
					if (await app.vault.adapter.exists(tempIndexPath)) {
						await app.vault.adapter.remove(tempIndexPath);
					}
				} catch {}
				if (!chatWasOpen) {
					app.workspace.getLeavesOfType('lumina-chat').forEach((l) => l.detach());
				}
			}
		})()`, 55000);

		if (idxCmdRes?.skipped) {
			reporter.recordSkip(
				'RAG Index Commands: clear-index & reindex-vault',
				String(idxCmdRes.reason || 'Skipped: lumina.indexer is inactive'),
				Date.now() - tIndexCmds,
			);
		} else {
			reporter.record(
				'RAG Index Commands: clear-index & reindex-vault',
				Boolean(idxCmdRes?.success),
				JSON.stringify(idxCmdRes),
				Date.now() - tIndexCmds,
			);
		}
	} catch (err) {
		reporter.record('RAG Index Commands: clear-index & reindex-vault', false, err.message, Date.now() - tIndexCmds);
	}

	// ── 7. Single Chat 고급 UI (History CRUD, ThinkBlock, QuickSettings, editor-menu) ─
	const tChatAdv = Date.now();
	try {
		const chatAdvRes = await client.evaluate(`(async () => {
			const lumina = app.plugins.plugins['lumina'];
			const origProviders = JSON.parse(JSON.stringify(lumina.settings.connections.providers || []));
			const origProjects = JSON.parse(JSON.stringify(lumina.settings.projects || {}));
			const origContextMenuEnabled = lumina.settings.misc?.contextMenuEnabled;
			const origAutoSave = lumina.settings.chat.autoSaveHistory;
			const origStreaming = lumina.settings.chat.streaming;

			try {
				const mockProv = {
					id: 'e2e-mock-prov',
					type: 'custom',
					name: 'E2E Chat Adv Mock',
					baseUrl: ${JSON.stringify(mockServer.url)},
					credential: 'e2e-mock-key',
					availableModels: ['mock-model-a'],
					isVerified: true,
					useNativeTools: false,
				};
				lumina.settings.connections.providers = [mockProv];
				if (Array.isArray(lumina.settings.projects?.list)) {
					for (const p of lumina.settings.projects.list) {
						p.defaultProviderId = 'e2e-mock-prov';
						p.defaultModelId = 'mock-model-a';
					}
				}
				lumina.settings.misc.contextMenuEnabled = true;
				lumina.settings.chat.autoSaveHistory = true;
				lumina.settings.chat.streaming = true;
				await lumina.saveSettings();

				// A) editor-menu "Send to Lumina Chat / Lumina 채팅으로 보내기" 검증
				const editorNote = await app.vault.create(${JSON.stringify(EXT_EDITOR_NOTE)}, 'Selected sentence for Lumina question.');
				const edLeaf = app.workspace.getLeaf(true);
				await edLeaf.openFile(editorNote);
				app.workspace.setActiveLeaf(edLeaf, { focus: true });
				await new Promise((r) => setTimeout(r, 250));

				let askWithSelectionClick = null;
				const matchMenuItem = (it) =>
					it.icon === 'message-circle' || /Send to Lumina Chat|채팅으로 보내기|Ask|질문/i.test(it.title);
				const makeMenuItem = () => {
					const it = {
						title: '',
						icon: '',
						setTitle: (t) => { it.title = t; return it; },
						setIcon: (icon) => { it.icon = icon; return it; },
						setSubmenu: () => fakeSub,
						onClick: (cb) => {
							if (matchMenuItem(it)) askWithSelectionClick = cb;
							return it;
						},
					};
					return it;
				};
				const fakeSub = {
					addItem: (fn) => fn(makeMenuItem()),
					addSeparator: () => {},
				};
				app.workspace.trigger(
					'editor-menu',
					{
						addItem: (fn) => fn(makeMenuItem()),
					},
					{ getSelection: () => 'Selected sentence for Lumina question.' },
					{ file: editorNote },
				);
				if (typeof askWithSelectionClick === 'function') {
					await askWithSelectionClick();
				}
				let selectionChipAdded = false;
				const selDead = Date.now() + 1500;
				while (Date.now() < selDead) {
					if (document.querySelectorAll('.lumina-chat__attachment-chip').length > 0) {
						selectionChipAdded = true;
						break;
					}
					await new Promise((r) => setTimeout(r, 80));
				}
				document.querySelector('.lumina-chat__attachment-remove')?.click();

				// 채팅 입력창 마운트 보장
				if (!document.querySelector('.lumina-chat__input-area textarea')) {
					app.commands.executeCommandById('lumina:open-chat');
					const taDead = Date.now() + 4000;
					while (Date.now() < taDead) {
						if (document.querySelector('.lumina-chat__input-area textarea')) break;
						await new Promise((r) => setTimeout(r, 80));
					}
				}

				// B) QuickSettings 팝업 토글 확인
				const qsBtn = document.querySelector('.lumina-chat__actions .lumina-chat__icon-btn:has(svg.lucide-settings)');
				qsBtn?.click();
				await new Promise((r) => setTimeout(r, 150));
				const qsOpened = Boolean(document.querySelector('.lumina-qs'));
				qsBtn?.click();
				await new Promise((r) => setTimeout(r, 150));

				// C) ThinkBlock 렌더링 -> 자동 접힘 -> 수동 펼침 검증
				if (document.querySelectorAll('.lumina-message').length > 0) {
					document.querySelector('.lumina-chat__actions .lumina-chat__icon-btn:has(svg.lumina-message-plus)')?.click();
					await new Promise((r) => setTimeout(r, 150));
				}
				const ta = document.querySelector('.lumina-chat__input-area textarea');
				const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set;
				setter.call(ta, 'E2E_THINK_BLOCK');
				ta.dispatchEvent(new Event('input', { bubbles: true }));
				await new Promise((r) => setTimeout(r, 80));
				document.querySelector('.lumina-chat__send-btn:not(.lumina-chat__send-btn--cancel)')?.click();

				const tDead = Date.now() + 10000;
				while (Date.now() < tDead) {
					const msgs = Array.from(document.querySelectorAll('.lumina-message--assistant'));
					const streaming = msgs.some((m) => m.classList.contains('is-streaming'));
					const hasCancel = Boolean(document.querySelector('.lumina-chat__send-btn--cancel'));
					if (msgs.length >= 1 && !streaming && !hasCancel && document.querySelector('.lumina-message__think-block')) break;
					await new Promise((r) => setTimeout(r, 120));
				}
				// ThinkBlock $effect의 스트리밍 종료 후 자동 접힘 반영 대기
				await new Promise((r) => setTimeout(r, 200));
				const thinkEl = document.querySelector('.lumina-message__think-block');
				const thinkAutoCollapsed = Boolean(thinkEl && thinkEl.open === false);
				thinkEl?.querySelector('.lumina-message__think-summary')?.click();
				await new Promise((r) => setTimeout(r, 100));
				const thinkManualExpanded = Boolean(thinkEl && thinkEl.open === true);

				// D) ChatHistoryList 이름변경/삭제 CRUD (사용자 기존 히스토리를 건드리지 않도록 방금 만든 세션만 타깃팅)
				document.querySelector('.lumina-chat__header .lumina-chat__icon-btn:has(svg.lucide-history)')?.click();
				await new Promise((r) => setTimeout(r, 400));
				let targetItem = null;
				const hDead = Date.now() + 3000;
				while (Date.now() < hDead) {
					document.querySelector('.lumina-history__header > button.lumina-history__icon-btn')?.click();
					await new Promise((r) => setTimeout(r, 250));
					const items = Array.from(document.querySelectorAll('.lumina-history__item'));
					targetItem = items.find((el) => {
						const txt = el.textContent || '';
						return txt.includes('E2E_THINK_BLOCK') || txt.includes('E2E Comparison Title');
					}) || null;
					if (targetItem) break;
				}
				let renamedOk = false;
				let deletedOk = false;
				if (targetItem) {
					const renameBtn = targetItem.querySelector('.lumina-history__actions button');
					renameBtn?.click();
					await new Promise((r) => setTimeout(r, 120));
					const rInput = document.querySelector('.lumina-history__rename-input');
					if (rInput) {
						rInput.value = 'E2E_CHAT_RENAMED';
						rInput.dispatchEvent(new Event('input', { bubbles: true }));
						document.querySelector('.lumina-history__rename-box button')?.click();
						await new Promise((r) => setTimeout(r, 250));
						renamedOk = Array.from(document.querySelectorAll('.lumina-history__item-title')).some((el) =>
							(el.textContent || '').includes('E2E_CHAT_RENAMED'),
						);
					}
					const targetRow = Array.from(document.querySelectorAll('.lumina-history__item')).find((el) =>
						(el.textContent || '').includes('E2E_CHAT_RENAMED'),
					);
					targetRow?.querySelector('.lumina-history__action-btn--delete')?.click();
					await new Promise((r) => setTimeout(r, 200));
					document.querySelector('.modal-container button.mod-warning, .modal-container button.mod-cta')?.click();
					await new Promise((r) => setTimeout(r, 350));
					const historyStillOpen = Boolean(document.querySelector('.lumina-history'));
					deletedOk =
						historyStillOpen &&
						!Array.from(document.querySelectorAll('.lumina-history__item-title')).some((el) =>
							(el.textContent || '').includes('E2E_CHAT_RENAMED'),
						);
				}

				return {
					success: selectionChipAdded && qsOpened && thinkAutoCollapsed && thinkManualExpanded && renamedOk && deletedOk,
					selectionChipAdded,
					qsOpened,
					thinkAutoCollapsed,
					thinkManualExpanded,
					renamedOk,
					deletedOk,
				};
			} finally {
				document.querySelectorAll('.modal-close-button').forEach((b) => b.click());
				app.workspace.getLeavesOfType('lumina-chat').forEach((l) => l.detach());
				app.workspace.getLeavesOfType('markdown').forEach((l) => {
					if (l.view?.file?.path === ${JSON.stringify(EXT_EDITOR_NOTE)}) l.detach();
				});
				const ef = app.vault.getAbstractFileByPath(${JSON.stringify(EXT_EDITOR_NOTE)});
				if (ef) await app.vault.delete(ef, true);
				lumina.settings.connections.providers = origProviders;
				lumina.settings.projects = origProjects;
				lumina.settings.misc.contextMenuEnabled = origContextMenuEnabled;
				lumina.settings.chat.autoSaveHistory = origAutoSave;
				lumina.settings.chat.streaming = origStreaming;
				await lumina.saveSettings();
			}
		})()`);

		reporter.record(
			'Single Chat Advanced UI (Selection Menu, QuickSettings, ThinkBlock & History CRUD)',
			Boolean(chatAdvRes?.success),
			JSON.stringify(chatAdvRes),
			Date.now() - tChatAdv,
		);
	} catch (err) {
		reporter.record('Single Chat Advanced UI (Selection Menu, QuickSettings, ThinkBlock & History CRUD)', false, err.message, Date.now() - tChatAdv);
	}

	// ── 8. 다국어 런타임 전환 (refreshLocales) & Pro 뷰 확장 WCAG 대비 감사 ─
	const tI18nWcag = Date.now();
	try {
		const origLang = await client.evaluate(`app.plugins.plugins['lumina']?.settings?.connections?.language || 'en'`);
		const origTheme = await client.evaluate(`app.vault.getConfig?.('theme') || 'obsidian'`);

		try {
			// A) 언어 en <-> ko 실시간 전환 검증 (Obsidian 1.15+ 팝아웃 창 호환)
			const i18nRes = await client.evaluate(`(async () => {
				const lumina = app.plugins.plugins['lumina'];
				const getSettingRoot = () => app.setting?.activeTab?.containerEl || document;
				const findLangSelect = () =>
					Array.from(getSettingRoot()?.querySelectorAll('.lumina-settings__body select') || []).find(
						(sel) => Boolean(sel.querySelector('option[value="en"]')) && Boolean(sel.querySelector('option[value="ko"]')),
					);
				lumina.settingTab?.navigateTo('misc');
				app.setting.open();
				app.setting.openTabById('lumina');
				const dead = Date.now() + 4000;
				while (Date.now() < dead) {
					if (findLangSelect()) break;
					await new Promise((r) => setTimeout(r, 80));
				}
				const tabRoot = getSettingRoot();
				const langSel = findLangSelect();
				if (!langSel) {
					app.setting.close();
					return { success: false, reason: 'Language select missing' };
				}

				langSel.value = 'en';
				langSel.dispatchEvent(new Event('change', { bubbles: true }));
				await new Promise((r) => setTimeout(r, 250));
				const enHeading = tabRoot.querySelector('.lumina-settings__nav-btn')?.textContent?.trim() || '';

				const langSel2 = findLangSelect();
				if (!langSel2) {
					app.setting.close();
					return { success: false, reason: 'Language select missing after switching to en' };
				}
				langSel2.value = 'ko';
				langSel2.dispatchEvent(new Event('change', { bubbles: true }));
				await new Promise((r) => setTimeout(r, 250));
				const koHeading = tabRoot.querySelector('.lumina-settings__nav-btn')?.textContent?.trim() || '';

				// 드롭다운을 통해 원본 언어로 즉시 복원(불필요한 플러그인 disable/enable 회피)
				const langSelRestore = findLangSelect();
				if (langSelRestore && ${JSON.stringify(origLang)} !== 'system') {
					langSelRestore.value = ${JSON.stringify(origLang)};
					langSelRestore.dispatchEvent(new Event('change', { bubbles: true }));
					await new Promise((r) => setTimeout(r, 200));
				}

				app.setting.close();
				return {
					success: enHeading.length > 0 && koHeading.length > 0 && enHeading !== koHeading && /[가-힣]/.test(koHeading),
					enHeading,
					koHeading,
				};
			})()`);

			// B) Pro 뷰(Split/Batch/Health/Capture/Research/Daily) 확장 WCAG 대비 감사 (Light & Dark)
			const auditViewsContrast = async (themeName, bodyClass) => {
				await client.evaluate(`app.changeTheme(${JSON.stringify(themeName)})`);
				await waitForOrThrow(
					() => client.evaluate(`document.body.classList.contains(${JSON.stringify(bodyClass)})`),
					`${bodyClass} 테마 전환`,
					5000,
				);
				await sleep(150);

				const checks = [
					{
						cmd: 'lumina:open-split-chat',
						leafType: 'lumina-split-chat',
						waitSel: '.lumina-split-header',
						// 좁은 컨테이너(<=780px)에서는 반응형 @container 규칙으로 .lumina-split-header__title이 숨겨지므로
						// 항상 표시되는 헤더 버튼/빈 상태 제목을 폴백 셀렉터로 함께 지정
						textSelectors: ['.lumina-split-header__title, .lumina-split-header__add-btn, .lumina-split-empty h3'],
						// Obsidian 기본 --interactive-accent 배경 활성 탭은 WCAG UI 컴포넌트 기준(3.0:1)으로 검증
						uiSelectors: ['.lumina-split-header__seg-btn.is-active'],
					},
					{
						cmd: 'lumina:open-batch-studio',
						leafType: 'lumina-batch-studio',
						waitSel: '.lumina-batch-brand__title',
						textSelectors: ['.lumina-batch-brand__title'],
						uiSelectors: ['.lumina-batch-main-tab.is-active'],
					},
					{
						cmd: 'lumina:open-vault-health',
						leafType: 'lumina-vault-health',
						waitSel: '.lumina-health-brand__title',
						textSelectors: ['.lumina-health-brand__title'],
						uiSelectors: ['.lumina-health-tab.is-active'],
					},
					{
						cmd: 'lumina:open-source-capture',
						leafType: 'lumina-source-capture',
						waitSel: '.lumina-capture-header__title',
						textSelectors: ['.lumina-capture-header__title', '.lumina-capture-url-input'],
						uiSelectors: [],
					},
					{
						cmd: 'lumina:open-deep-research',
						leafType: 'lumina-deep-research',
						waitSel: '.lumina-research-hero-title',
						textSelectors: ['.lumina-research-hero-title', '.lumina-research-topic-input'],
						uiSelectors: [],
					},
					{
						cmd: 'lumina:open-daily-hub',
						leafType: 'lumina-daily-hub',
						waitSel: '.lumina-daily-hub__title',
						textSelectors: ['.lumina-daily-hub__title'],
						uiSelectors: ['.lumina-daily-hub__tab.is-active'],
					},
					{
						cmd: 'lumina:open-voice-studio',
						leafType: 'lumina-voice-studio',
						waitSel: '.lumina-voice-studio__title',
						textSelectors: ['.lumina-voice-studio__title'],
						uiSelectors: ['.lumina-vs-segment__btn.is-active'],
					},
				];

				let checkedTotal = 0;
				const allFailures = [];
				for (const item of checks) {
					await client.evaluate(`app.commands.executeCommandById(${JSON.stringify(item.cmd)})`);
					const mounted = await client.evaluate(`(async () => {
						const d = Date.now() + 3000;
						while (Date.now() < d) {
							if (document.querySelector(${JSON.stringify(item.waitSel)})) return true;
							await new Promise((r) => setTimeout(r, 80));
						}
						return false;
					})()`);
					if (!mounted) {
						allFailures.push({ view: item.leafType, reason: 'view-not-mounted' });
					} else {
						const textRes = await evaluateElementsContrast(client, item.textSelectors, 4.5);
						checkedTotal += textRes.checked.length;
						if (textRes.checked.length !== item.textSelectors.length) {
							allFailures.push({
								view: item.leafType,
								reason: 'missing-text-selectors',
								expected: item.textSelectors.length,
								checked: textRes.checked.length,
							});
						}
						if (textRes.failures.length > 0) {
							allFailures.push({ view: item.leafType, failures: textRes.failures });
						}
						if (item.uiSelectors.length > 0) {
							const uiRes = await evaluateElementsContrast(client, item.uiSelectors, 3.0);
							checkedTotal += uiRes.checked.length;
							if (uiRes.checked.length !== item.uiSelectors.length) {
								allFailures.push({
									view: item.leafType,
									reason: 'missing-ui-selectors',
									expected: item.uiSelectors.length,
									checked: uiRes.checked.length,
								});
							}
							if (uiRes.failures.length > 0) {
								allFailures.push({ view: item.leafType, failures: uiRes.failures });
							}
						}
					}
					await client.evaluate(`app.workspace.getLeavesOfType(${JSON.stringify(item.leafType)}).forEach((l) => l.detach())`);
				}
				const expectedTotal = checks.reduce(
					(sum, item) => sum + item.textSelectors.length + item.uiSelectors.length,
					0,
				);
				return { checkedTotal, expectedTotal, allFailures };
			};

			const lightRes = await auditViewsContrast('moonstone', 'theme-light');
			const darkRes = await auditViewsContrast('obsidian', 'theme-dark');
			const contrastOk =
				lightRes.checkedTotal === lightRes.expectedTotal &&
				darkRes.checkedTotal === darkRes.expectedTotal &&
				lightRes.allFailures.length === 0 &&
				darkRes.allFailures.length === 0;

			const failDetail =
				lightRes.allFailures.length > 0 || darkRes.allFailures.length > 0
					? `, Failures=${JSON.stringify({ light: lightRes.allFailures, dark: darkRes.allFailures })}`
					: '';
			reporter.record(
				'i18n Runtime Locale Switch & Pro Views WCAG Contrast Audit (Light & Dark)',
				Boolean(i18nRes?.success) && contrastOk,
				`i18n=${i18nRes?.enHeading}->${i18nRes?.koHeading}${i18nRes?.reason ? ` (${i18nRes.reason})` : ''}, LightChecked=${lightRes.checkedTotal}(fail=${lightRes.allFailures.length}), DarkChecked=${darkRes.checkedTotal}(fail=${darkRes.allFailures.length})${failDetail}`,
				Date.now() - tI18nWcag,
			);
		} finally {
			await client.evaluate(`(async () => {
				try { app.changeTheme(${JSON.stringify(origTheme)}); } catch {}
				const lumina = app.plugins.plugins['lumina'];
				if (lumina && lumina.settings.connections.language !== ${JSON.stringify(origLang)}) {
					lumina.settings.connections.language = ${JSON.stringify(origLang)};
					await lumina.saveSettings();
					// 언어 복원은 설정 드롭다운 또는 setLanguage 경로 없이 리로드로 확실히 동기화
					if (app.plugins.enabledPlugins.has('lumina')) {
						await app.plugins.disablePlugin('lumina');
						await new Promise((r) => setTimeout(r, 150));
						await app.plugins.enablePlugin('lumina');
						await new Promise((r) => setTimeout(r, 400));
					}
				}
			})()`).catch(() => {});
		}
	} catch (err) {
		reporter.record('i18n Runtime Locale Switch & Pro Views WCAG Contrast Audit (Light & Dark)', false, err.message, Date.now() - tI18nWcag);
	} finally {
		await cleanupExtendedArtifacts(client).catch(() => {});
	}
}
