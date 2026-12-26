/**
 * Pro 전용 MCP 툴 14종(Vault Health 7, Batch Studio 3, Voice-to-Note 2, Semantic Graph 2)
 * 및 HealthMcpApprovalModal(거부/승인) E2E 검증 모듈입니다.
 */

export const PRO_MCP_DIR = '__lumina_e2e_pro_mcp__';
export const PRO_MCP_ARCHIVE_DIR = '__lumina_e2e_pro_mcp_archive__';

const PRO_MCP_DOMAIN_TOOLS = {
	health: [
		'get_vault_health_summary',
		'query_vault_health_issues',
		'get_broken_link_candidates',
		'get_orphan_link_suggestions',
		'normalize_tag_group',
		'fix_broken_links',
		'merge_duplicate_notes',
	],
	batch: [
		'queue_batch_job',
		'list_batch_history',
		'rollback_batch_run',
	],
	voice: [
		'transcribe_audio_to_note',
		'list_pending_voice_notes',
	],
	graph: [
		'get_semantic_neighbors',
		'export_semantic_graph_canvas',
	],
};

/**
 * Pro MCP E2E 실행 중 생성된 임시 폴더·승인 모달·알림을 정리합니다.
 */
export async function cleanupProMcpArtifacts(client) {
	await client.evaluate(`(async () => {
		document.querySelectorAll('.lumina-health-mcp-approval-modal .modal-close-button, .modal-close-button').forEach((b) => b.click());
		activeDocument?.querySelectorAll?.('.lumina-health-mcp-approval-modal .modal-close-button, .modal-close-button')?.forEach((b) => b.click());
		document.querySelectorAll('.notice').forEach((n) => n.remove());

		for (const p of [${JSON.stringify(PRO_MCP_DIR)}, ${JSON.stringify(PRO_MCP_ARCHIVE_DIR)}]) {
			const f = app.vault.getAbstractFileByPath(p);
			if (f) {
				try { await app.vault.delete(f, true); } catch {}
			}
		}
	})()`);
}

/**
 * 지정한 도메인의 Pro MCP 툴이 Freemium 상태에서 목록에 미노출되고
 * 직접 callTool() 호출 시에도 isError: true로 차단되는지 검증합니다.
 */
export async function runProMcpFreemiumIsolationSuite(client, reporter, domain) {
	const toolNames = PRO_MCP_DOMAIN_TOOLS[domain];
	if (!toolNames || toolNames.length === 0) return;

	const tIso = Date.now();
	const title = `Freemium Pro MCP Isolation (${domain}): ${toolNames.length} Tools Hidden & Blocked`;
	try {
		const res = await client.evaluate(`(async () => {
			const lumina = app.plugins.plugins['lumina'];
			const expected = ${JSON.stringify(toolNames)};
			const tools = lumina?.mcpManager?.getAllTools?.() ?? [];
			const visibleNames = new Set(tools.map((t) => t.name));
			const localServerHealthy = visibleNames.size > 0 && visibleNames.has('read_note');
			const leaked = expected.filter((name) => visibleNames.has(name));
			const unblocked = [];
			if (localServerHealthy) {
				for (const name of expected) {
					const out = await lumina.mcpManager.callTool('__lumina_local__', name, {});
					if (!out?.isError) {
						unblocked.push(name);
					}
				}
			}
			return {
				success: localServerHealthy && leaked.length === 0 && unblocked.length === 0,
				localServerHealthy,
				checked: expected.length,
				leaked,
				unblocked,
			};
		})()`);

		reporter.record(title, Boolean(res?.success), JSON.stringify(res), Date.now() - tIso);
	} catch (err) {
		reporter.record(title, false, err.message, Date.now() - tIso);
	}
}

/**
 * Vault Health Pro MCP 7종(조회 4종 + 치유 3종 + HealthMcpApprovalModal 거부/승인)을 검증합니다.
 */
export async function runHealthProMcpTests(client, reporter) {
	const tHealth = Date.now();
	try {
		const res = await client.evaluate(`(async () => {
			const lumina = app.plugins.plugins['lumina'];
			const dir = ${JSON.stringify(PRO_MCP_DIR)};
			const archDir = ${JSON.stringify(PRO_MCP_ARCHIVE_DIR)};
			const origExecMode = lumina.settings.chat.agentExecutionMode;

			const parseJson = (r) => {
				const txt = r?.content?.[0]?.text || '';
				try { return JSON.parse(txt); } catch { return null; }
			};

			const callHealthModalAction = async (toolDef, args, action) => {
				let done = false;
				let out = null;
				let callErr = null;
				const p = lumina.mcpManager.callTool(toolDef._serverId, toolDef.name, args).then((r) => {
					done = true;
					out = r;
				}).catch((e) => {
					done = true;
					callErr = String(e);
				});
				let modalSeen = false;
				const dead = Date.now() + 8000;
				while (!done && Date.now() < dead) {
					const modal = document.querySelector('.lumina-health-mcp-approval-modal');
					if (modal) {
						modalSeen = true;
						const btn = action === 'approve'
							? modal.querySelector('button.mod-cta, button.mod-warning')
							: modal.querySelector('button:not(.mod-cta):not(.mod-warning)');
						if (btn) {
							btn.click();
							break;
						}
					}
					await new Promise((r) => setTimeout(r, 80));
				}
				if (modalSeen || done) {
					await p;
				}
				return { modalSeen, out, callErr };
			};

			try {
				for (const p of [dir, archDir]) {
					const existing = app.vault.getAbstractFileByPath(p);
					if (existing) await app.vault.delete(existing, true);
				}
				await app.vault.createFolder(dir);

				const brokenTargetPath = dir + '/BrokenTargetE2E_Real.md';
				const brokenSourcePath = dir + '/BrokenSource.md';
				const tagCanonicalPath = dir + '/TagCanonical.md';
				const dupAPath = dir + '/DupMcpA.md';
				const dupBPath = dir + '/DupMcpB.md';
				const dupBacklinkPath = dir + '/DupBacklink.md';
				const orphanPath = dir + '/OrphanMcp.md';

				const sharedDupBody = [
					'Obsidian knowledge graph architecture enables long-term personal memory.',
					'Semantic vector search combines BM25 keyword matching with dense embeddings.',
					'Automated vault health checks detect broken links, duplicates, and tag fragments.',
				].join('\\n\\n');

				await app.vault.create(brokenTargetPath, '# Broken Target Real\\nReal destination note for MCP health E2E.');
				await app.vault.create(brokenSourcePath, '# Broken Source\\nSee [[BrokenTargetE2E]] for details.\\n#E2E-Tag-MCP');
				await app.vault.create(tagCanonicalPath, '# Tag Canonical\\n#e2e-tag-mcp');
				await app.vault.create(dupAPath, '# Dup Alpha\\n' + sharedDupBody + '\\n\\nUnique alpha insight.');
				await app.vault.create(dupBPath, '# Dup Beta\\n' + sharedDupBody + '\\n\\nUnique beta insight.');
				await app.vault.create(dupBacklinkPath, '# Dup Backlink\\nReferences [[DupMcpB]].');
				await app.vault.create(orphanPath, '# Orphan MCP\\nIsolated note with knowledge graph semantic search terms.');

				// 메타데이터 캐시 반영 대기
				const mcDead = Date.now() + 4000;
				while (Date.now() < mcDead) {
					const unresolved = app.metadataCache.unresolvedLinks?.[brokenSourcePath] || {};
					const tagFile = app.vault.getAbstractFileByPath(brokenSourcePath);
					const tagCache = tagFile ? app.metadataCache.getFileCache(tagFile) : null;
					if ('BrokenTargetE2E' in unresolved && tagCache) break;
					await new Promise((r) => setTimeout(r, 100));
				}

				const tools = lumina?.mcpManager?.getAllTools?.() ?? [];
				const toolMap = new Map(tools.map((t) => [t.name, t]));
				const required = ${JSON.stringify(PRO_MCP_DOMAIN_TOOLS.health)};
				const missing = required.filter((name) => !toolMap.has(name));
				if (missing.length > 0) {
					return { success: false, reason: 'Missing health MCP tools', missing };
				}

				const callLocal = (name, args) => {
					const def = toolMap.get(name);
					return lumina.mcpManager.callTool(def._serverId, name, args);
				};

				// 1. get_vault_health_summary
				const sumRaw = await callLocal('get_vault_health_summary', { rescan: true });
				const sumJson = parseJson(sumRaw);
				const summaryOk = !sumRaw?.isError && Boolean(sumJson && (sumJson.counts || sumJson.summary || typeof sumJson.totalFiles === 'number'));

				// 2. query_vault_health_issues (broken_links & tag_fragments)
				const brokenIssuesRaw = await callLocal('query_vault_health_issues', {
					category: 'broken_links',
					folder: dir,
				});
				const brokenIssuesJson = parseJson(brokenIssuesRaw);
				const brokenIssuesOk =
					!brokenIssuesRaw?.isError &&
					Array.isArray(brokenIssuesJson?.items) &&
					brokenIssuesJson.items.some((it) => it.targetLink === 'BrokenTargetE2E');

				const tagIssuesRaw = await callLocal('query_vault_health_issues', {
					category: 'tag_fragments',
					search: 'e2e-tag-mcp',
				});
				const tagIssuesJson = parseJson(tagIssuesRaw);
				const tagIssuesOk =
					!tagIssuesRaw?.isError &&
					Array.isArray(tagIssuesJson?.items) &&
					tagIssuesJson.items.length >= 1;

				// 3. get_broken_link_candidates
				const candRaw = await callLocal('get_broken_link_candidates', {
					targetLinks: ['BrokenTargetE2E'],
					maxCandidates: 5,
				});
				const candJson = parseJson(candRaw);
				const candOk =
					!candRaw?.isError &&
					JSON.stringify(candJson || {}).includes('BrokenTargetE2E_Real');

				// 4. get_orphan_link_suggestions
				const orphanRaw = await callLocal('get_orphan_link_suggestions', {
					path: orphanPath,
					topK: 5,
				});
				const orphanJson = parseJson(orphanRaw);
				const orphanOk =
					!orphanRaw?.isError &&
					Array.isArray(orphanJson?.suggestions) &&
					orphanJson.suggestions.length >= 1;

				// 5. 치유 툴 3종 (edit 모드 보장 + HealthMcpApprovalModal 거부/승인)
				lumina.settings.chat.agentExecutionMode = 'edit';

				// 5-A. normalize_tag_group: 거부 경로 -> 파일 미변경 확인
				const tagPrevRejectRaw = await callLocal('normalize_tag_group', {
					mode: 'preview',
					targetTag: 'e2e-tag-mcp',
					variantTags: ['E2E-Tag-MCP'],
					paths: [brokenSourcePath],
				});
				const tagPrevRejectJson = parseJson(tagPrevRejectRaw);
				const tagRejectProposalId = tagPrevRejectJson?.proposalId || '';
				const tagRejectRes = tagRejectProposalId
					? await callHealthModalAction(
						toolMap.get('normalize_tag_group'),
						{ mode: 'apply', proposalId: tagRejectProposalId },
						'reject',
					)
					: { modalSeen: false, out: { isError: true } };
				const afterTagReject = await app.vault.read(app.vault.getAbstractFileByPath(brokenSourcePath));
				const tagRejectOk =
					Boolean(tagRejectProposalId) &&
					tagRejectRes.modalSeen &&
					tagRejectRes.out?.isError === true &&
					afterTagReject.includes('#E2E-Tag-MCP');

				// 5-B. normalize_tag_group: 승인 경로 -> 태그 변경 확인
				const tagPrevApproveRaw = await callLocal('normalize_tag_group', {
					mode: 'preview',
					targetTag: 'e2e-tag-mcp',
					variantTags: ['E2E-Tag-MCP'],
					paths: [brokenSourcePath],
				});
				const tagPrevApproveJson = parseJson(tagPrevApproveRaw);
				const tagApproveProposalId = tagPrevApproveJson?.proposalId || '';
				const tagApproveRes = tagApproveProposalId
					? await callHealthModalAction(
						toolMap.get('normalize_tag_group'),
						{ mode: 'apply', proposalId: tagApproveProposalId },
						'approve',
					)
					: { modalSeen: false, out: { isError: true } };
				const afterTagApprove = await app.vault.read(app.vault.getAbstractFileByPath(brokenSourcePath));
				const tagApproveOk =
					Boolean(tagApproveProposalId) &&
					tagApproveRes.modalSeen &&
					!tagApproveRes.out?.isError &&
					afterTagApprove.includes('#e2e-tag-mcp') &&
					!afterTagApprove.includes('#E2E-Tag-MCP');

				// 6. fix_broken_links (preview -> apply + 승인 모달)
				const fixPrevRaw = await callLocal('fix_broken_links', {
					mode: 'preview',
					fixes: [{
						targetLink: 'BrokenTargetE2E',
						replacementPath: brokenTargetPath,
						sourcePaths: [brokenSourcePath],
					}],
				});
				const fixPrevJson = parseJson(fixPrevRaw);
				const fixProposalId = fixPrevJson?.proposalId || '';
				const fixApplyRes = fixProposalId
					? await callHealthModalAction(
						toolMap.get('fix_broken_links'),
						{ mode: 'apply', proposalId: fixProposalId },
						'approve',
					)
					: { modalSeen: false, out: { isError: true } };
				const afterFix = await app.vault.read(app.vault.getAbstractFileByPath(brokenSourcePath));
				const fixOk =
					Boolean(fixProposalId) &&
					fixApplyRes.modalSeen &&
					!fixApplyRes.out?.isError &&
					afterFix.includes('BrokenTargetE2E_Real');

				// 7. merge_duplicate_notes (preview -> apply + 승인 모달)
				const mergePrevRaw = await callLocal('merge_duplicate_notes', {
					mode: 'preview',
					keepPath: dupAPath,
					archivePath: dupBPath,
					cleanupMode: 'archive',
					archiveFolder: archDir,
				});
				const mergePrevJson = parseJson(mergePrevRaw);
				const mergeProposalId = mergePrevJson?.proposalId || '';
				const mergeApplyRes = mergeProposalId
					? await callHealthModalAction(
						toolMap.get('merge_duplicate_notes'),
						{ mode: 'apply', proposalId: mergeProposalId },
						'approve',
					)
					: { modalSeen: false, out: { isError: true } };
				const dupAContent = await app.vault.read(app.vault.getAbstractFileByPath(dupAPath));
				const dupBacklinkContent = await app.vault.read(app.vault.getAbstractFileByPath(dupBacklinkPath));
				const dupBacklinkUpdated =
					dupBacklinkContent.includes('[[DupMcpA]]') &&
					!dupBacklinkContent.includes('[[DupMcpB]]');
				const dupBMoved =
					!app.vault.getAbstractFileByPath(dupBPath) &&
					Boolean(app.vault.getAbstractFileByPath(archDir + '/DupMcpB.md'));
				const mergeOk =
					Boolean(mergeProposalId) &&
					mergeApplyRes.modalSeen &&
					!mergeApplyRes.out?.isError &&
					dupAContent.includes('Merged E2E Canonical Note') &&
					dupBMoved &&
					dupBacklinkUpdated;

				return {
					success:
						summaryOk &&
						brokenIssuesOk &&
						tagIssuesOk &&
						candOk &&
						orphanOk &&
						tagRejectOk &&
						tagApproveOk &&
						fixOk &&
						mergeOk,
					summaryOk,
					brokenIssuesOk,
					tagIssuesOk,
					candOk,
					orphanOk,
					tagRejectOk,
					tagApproveOk,
					fixOk,
					mergeOk,
					dupBacklinkUpdated,
				};
			} finally {
				lumina.settings.chat.agentExecutionMode = origExecMode;
				await lumina.saveSettings();
				document.querySelectorAll('.lumina-health-mcp-approval-modal .modal-close-button').forEach((b) => b.click());
				for (const p of [dir, archDir]) {
					const f = app.vault.getAbstractFileByPath(p);
					if (f) {
						try { await app.vault.delete(f, true); } catch {}
					}
				}
			}
		})()`);

		reporter.record(
			'Pro Vault Health MCP Tools (7 Tools + HealthMcpApprovalModal Reject/Approve)',
			Boolean(res?.success),
			JSON.stringify(res),
			Date.now() - tHealth,
		);
	} catch (err) {
		reporter.record(
			'Pro Vault Health MCP Tools (7 Tools + HealthMcpApprovalModal Reject/Approve)',
			false,
			err.message,
			Date.now() - tHealth,
		);
	}
}

/**
 * Batch Studio Pro MCP 3종(queue_batch_job, list_batch_history, rollback_batch_run)을 검증합니다.
 */
export async function runBatchProMcpTests(client, reporter) {
	const tBatch = Date.now();
	try {
		const res = await client.evaluate(`(async () => {
			const lumina = app.plugins.plugins['lumina'];
			const dir = ${JSON.stringify(PRO_MCP_DIR)};
			const origExecMode = lumina.settings.chat.agentExecutionMode;
			const parseJson = (r) => {
				const txt = r?.content?.[0]?.text || '';
				try { return JSON.parse(txt); } catch { return null; }
			};

			try {
				const existingDir = app.vault.getAbstractFileByPath(dir);
				if (existingDir) await app.vault.delete(existingDir, true);
				await app.vault.createFolder(dir);
				const seedPath = dir + '/batch_mcp_seed.md';
				const seedOrig = '# Batch MCP Seed\\nBody line for queue_batch_job E2E execution and rollback verification.';
				await app.vault.create(seedPath, seedOrig);

				const tools = lumina?.mcpManager?.getAllTools?.() ?? [];
				const toolMap = new Map(tools.map((t) => [t.name, t]));
				const required = ${JSON.stringify(PRO_MCP_DOMAIN_TOOLS.batch)};
				const missing = required.filter((name) => !toolMap.has(name));
				if (missing.length > 0) {
					return { success: false, reason: 'Missing batch MCP tools', missing };
				}

				const callLocal = (name, args) => {
					const def = toolMap.get(name);
					return lumina.mcpManager.callTool(def._serverId, name, args);
				};

				// read 모드에서 변경성 툴 차단 확인 후 edit 모드 전환
				lumina.settings.chat.agentExecutionMode = 'read';
				const readBlocked = await callLocal('queue_batch_job', {
					paths: [seedPath],
					recipeId: 'custom-prompt',
					customPrompt: 'E2E_CUSTOM_RECIPE',
					openView: false,
				});
				const readBlockedOk = readBlocked?.isError === true;

				lumina.settings.chat.agentExecutionMode = 'edit';

				// 1. queue_batch_job (뷰를 열어 실제 seedPath 배치 실행 → 반영 → 롤백까지 자체 검증)
				const queueRaw = await callLocal('queue_batch_job', {
					paths: [seedPath],
					recipeId: 'custom-prompt',
					customPrompt: 'E2E_CUSTOM_RECIPE',
					customOutputMode: 'append',
					openView: true,
				});
				const queueJson = parseJson(queueRaw);
				const queueOk = !queueRaw?.isError && Number(queueJson?.queuedCount) >= 1;

				let appliedSeedOk = false;
				if (queueOk) {
					let studio = null;
					const viewDead = Date.now() + 3000;
					while (Date.now() < viewDead) {
						studio = document.querySelector('div.lumina-batch-studio');
						if (studio) break;
						await new Promise((r) => setTimeout(r, 100));
					}
					if (studio) {
						const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')?.set;
						studio.querySelector('.lumina-batch-main-tab[data-tab="workspace"]')?.click();
						await new Promise((r) => setTimeout(r, 100));
						studio.querySelector('.lumina-batch-collapsed-bar button')?.click();
						await new Promise((r) => setTimeout(r, 100));
						studio.querySelectorAll('.lumina-batch-segmented button')[1]?.click();
						await new Promise((r) => setTimeout(r, 100));
						const tagInput = studio.querySelector('.lumina-batch-field-split input[type="text"]');
						if (tagInput && tagInput.value && setter) {
							setter.call(tagInput, '');
							tagInput.dispatchEvent(new Event('input', { bubbles: true }));
						}
						const minCharsInput = studio.querySelector('.lumina-batch-inline-num input[type="number"]');
						if (minCharsInput && setter) {
							setter.call(minCharsInput, '0');
							minCharsInput.dispatchEvent(new Event('input', { bubbles: true }));
						}
						const folderIn = studio.querySelector('.lumina-batch-field .lumina-folder-select__input');
						if (folderIn && setter) {
							setter.call(folderIn, dir);
							folderIn.dispatchEvent(new Event('input', { bubbles: true }));
						}
						await new Promise((r) => setTimeout(r, 200));
						studio.querySelector('.lumina-batch-start-btn')?.click();
						let applyBtn = null;
						const runDead = Date.now() + 8000;
						while (Date.now() < runDead) {
							const done = Boolean(studio.querySelector('.lumina-batch-status-pill.is-completed'));
							const candidate = studio.querySelector('.lumina-batch-bulk-apply-btn');
							if (done && candidate && !candidate.disabled) {
								applyBtn = candidate;
								break;
							}
							await new Promise((r) => setTimeout(r, 100));
						}
						if (applyBtn) {
							applyBtn.click();
							const seedFile = app.vault.getAbstractFileByPath(seedPath);
							const apDead = Date.now() + 4000;
							while (Date.now() < apDead) {
								if (seedFile && (await app.vault.read(seedFile)) !== seedOrig) {
									appliedSeedOk = true;
									break;
								}
								await new Promise((r) => setTimeout(r, 100));
							}
						}
					}
				}

				// 2. list_batch_history
				const histRaw = await callLocal('list_batch_history', {
					limit: 20,
					source: 'all',
					includeRolledBack: true,
				});
				const histJson = parseJson(histRaw);
				const histItems = Array.isArray(histJson?.items) ? histJson.items : [];
				const listOk = !histRaw?.isError && histItems.length >= 1;

				// 3. rollback_batch_run (방금 seedPath에 반영된 히스토리 엔트리를 대상으로 dryRun -> apply -> 원문 복구 확인)
				const rollbackTarget = histItems.find(
					(it) =>
						it.rollbackAvailable &&
						it.id &&
						Array.isArray(it.samplePaths) &&
						it.samplePaths.includes(seedPath),
				);
				let dryRunOk = false;
				let rollbackOk = false;
				let restoredCount = 0;
				let seedRestoredOk = false;
				if (rollbackTarget) {
					const dryRaw = await callLocal('rollback_batch_run', {
						historyId: rollbackTarget.id,
						dryRun: true,
					});
					const dryJson = parseJson(dryRaw);
					dryRunOk = !dryRaw?.isError && dryJson?.dryRun === true && Number(dryJson?.snapshotCount) >= 1;

					const applyRaw = await callLocal('rollback_batch_run', {
						historyId: rollbackTarget.id,
						dryRun: false,
					});
					const applyJson = parseJson(applyRaw);
					restoredCount = Number(applyJson?.restoredCount ?? 0);
					const seedFileAfter = app.vault.getAbstractFileByPath(seedPath);
					seedRestoredOk = Boolean(seedFileAfter && (await app.vault.read(seedFileAfter)) === seedOrig);
					rollbackOk = !applyRaw?.isError && applyJson?.dryRun === false && restoredCount >= 1 && seedRestoredOk;
				} else {
					const missingRaw = await callLocal('rollback_batch_run', {
						historyId: '__non_existent_history_id__',
						dryRun: true,
					});
					dryRunOk = missingRaw?.isError === true;
					rollbackOk = false;
				}

				return {
					success: readBlockedOk && queueOk && appliedSeedOk && listOk && dryRunOk && rollbackOk,
					readBlockedOk,
					queueOk,
					appliedSeedOk,
					listOk,
					hadRollbackTarget: Boolean(rollbackTarget),
					dryRunOk,
					rollbackOk,
					restoredCount,
					seedRestoredOk,
					historyCount: histItems.length,
				};
			} finally {
				lumina.settings.chat.agentExecutionMode = origExecMode;
				await lumina.saveSettings();
				const f = app.vault.getAbstractFileByPath(dir);
				if (f) {
					try { await app.vault.delete(f, true); } catch {}
				}
			}
		})()`);

		reporter.record(
			'Pro Batch Studio MCP Tools (queue_batch_job, list_batch_history, rollback_batch_run)',
			Boolean(res?.success),
			JSON.stringify(res),
			Date.now() - tBatch,
		);
	} catch (err) {
		reporter.record(
			'Pro Batch Studio MCP Tools (queue_batch_job, list_batch_history, rollback_batch_run)',
			false,
			err.message,
			Date.now() - tBatch,
		);
	}
}

/**
 * Voice-to-Note Pro MCP 2종(list_pending_voice_notes, transcribe_audio_to_note)을 검증합니다.
 */
export async function runVoiceProMcpTests(client, reporter) {
	const tVoice = Date.now();
	try {
		const res = await client.evaluate(`(async () => {
			const lumina = app.plugins.plugins['lumina'];
			const dir = ${JSON.stringify(PRO_MCP_DIR)};
			const origExecMode = lumina.settings.chat.agentExecutionMode;
			const parseJson = (r) => {
				const txt = r?.content?.[0]?.text || '';
				try { return JSON.parse(txt); } catch { return null; }
			};

			// 최소 유효 RIFF/WAVE PCM(무음 0.1초) 버퍼 생성
			const buildMinimalWav = () => {
				const sampleRate = 8000;
				const numSamples = 800;
				const dataSize = numSamples * 2;
				const buffer = new ArrayBuffer(44 + dataSize);
				const view = new DataView(buffer);
				const writeStr = (off, str) => {
					for (let i = 0; i < str.length; i++) view.setUint8(off + i, str.charCodeAt(i));
				};
				writeStr(0, 'RIFF');
				view.setUint32(4, 36 + dataSize, true);
				writeStr(8, 'WAVE');
				writeStr(12, 'fmt ');
				view.setUint32(16, 16, true);
				view.setUint16(20, 1, true);
				view.setUint16(22, 1, true);
				view.setUint32(24, sampleRate, true);
				view.setUint32(28, sampleRate * 2, true);
				view.setUint16(32, 2, true);
				view.setUint16(34, 16, true);
				writeStr(36, 'data');
				view.setUint32(40, dataSize, true);
				return buffer;
			};

			try {
				const existingDir = app.vault.getAbstractFileByPath(dir);
				if (existingDir) await app.vault.delete(existingDir, true);
				await app.vault.createFolder(dir);

				const audioPath = dir + '/sample.wav';
				const pendingPath = dir + '/pending_voice.md';
				await app.vault.createBinary(audioPath, buildMinimalWav());
				await app.vault.create(
					pendingPath,
					'# Pending Voice E2E\\n<!-- lumina-voice:pending id="e2e-mcp-voice-1" audio="' + audioPath + '" template="clean" -->\\nPending audio\\n<!-- /lumina-voice:pending -->\\n',
				);

				const tools = lumina?.mcpManager?.getAllTools?.() ?? [];
				const toolMap = new Map(tools.map((t) => [t.name, t]));
				const required = ${JSON.stringify(PRO_MCP_DOMAIN_TOOLS.voice)};
				const missing = required.filter((name) => !toolMap.has(name));
				if (missing.length > 0) {
					return { success: false, reason: 'Missing voice MCP tools', missing };
				}

				const callLocal = (name, args) => {
					const def = toolMap.get(name);
					return lumina.mcpManager.callTool(def._serverId, name, args);
				};

				// 1. list_pending_voice_notes
				const pendingRaw = await callLocal('list_pending_voice_notes', {
					folder: dir,
					status: 'all',
				});
				const pendingJson = parseJson(pendingRaw);
				const pendingOk =
					!pendingRaw?.isError &&
					Array.isArray(pendingJson?.items) &&
					pendingJson.items.some((it) => it.notePath === pendingPath && it.status === 'ready');

				// 2. transcribe_audio_to_note (raw_transcript)
				lumina.settings.chat.agentExecutionMode = 'edit';
				const rawStt = await callLocal('transcribe_audio_to_note', {
					audioPath,
					outputMode: 'raw_transcript',
				});
				const rawJson = parseJson(rawStt);
				const rawTranscriptOk =
					!rawStt?.isError &&
					String(rawJson?.rawTranscript || '').includes('Hello from E2E voice recording');

				// 3. transcribe_audio_to_note (formatted_note 저장)
				const fmtRes = await callLocal('transcribe_audio_to_note', {
					audioPath,
					outputMode: 'formatted_note',
					templateId: 'clean',
					targetFolder: dir,
					title: 'MCP Voice E2E',
					dryRun: false,
				});
				const fmtJson = parseJson(fmtRes);
				const createdPath = fmtJson?.createdPath || '';
				const createdFile = createdPath ? app.vault.getAbstractFileByPath(createdPath) : null;
				const createdBody = createdFile ? await app.vault.read(createdFile) : '';
				const formattedNoteOk =
					!fmtRes?.isError &&
					Boolean(createdFile) &&
					createdPath.startsWith(dir + '/') &&
					createdBody.includes('VoiceTargetLink');

				return {
					success: pendingOk && rawTranscriptOk && formattedNoteOk,
					pendingOk,
					rawTranscriptOk,
					formattedNoteOk,
					createdPath,
				};
			} finally {
				lumina.settings.chat.agentExecutionMode = origExecMode;
				await lumina.saveSettings();
				const f = app.vault.getAbstractFileByPath(dir);
				if (f) {
					try { await app.vault.delete(f, true); } catch {}
				}
			}
		})()`);

		reporter.record(
			'Pro Voice-to-Note MCP Tools (list_pending_voice_notes, transcribe_audio_to_note)',
			Boolean(res?.success),
			JSON.stringify(res),
			Date.now() - tVoice,
		);
	} catch (err) {
		reporter.record(
			'Pro Voice-to-Note MCP Tools (list_pending_voice_notes, transcribe_audio_to_note)',
			false,
			err.message,
			Date.now() - tVoice,
		);
	}
}

/**
 * Semantic Graph Pro MCP 2종(get_semantic_neighbors, export_semantic_graph_canvas)을 검증합니다.
 * RAG 비활성 볼트에서도 동작하도록 픽스처 3건의 정규화 벡터를 일시 주입 후 finally에서 정확히 복원합니다.
 */
export async function runGraphProMcpTests(client, reporter) {
	const tGraph = Date.now();
	try {
		const res = await client.evaluate(`(async () => {
			const lumina = app.plugins.plugins['lumina'];
			const dir = ${JSON.stringify(PRO_MCP_DIR)};
			const origExecMode = lumina.settings.chat.agentExecutionMode;
			const origIndexer = lumina.indexer;
			const hadIndexer = Boolean(origIndexer);
			let origChildDesc = null;
			let origParentDesc = null;
			let origCentroidDesc = null;

			const parseJson = (r) => {
				const txt = r?.content?.[0]?.text || '';
				try { return JSON.parse(txt); } catch { return null; }
			};

			try {
				const existingDir = app.vault.getAbstractFileByPath(dir);
				if (existingDir) await app.vault.delete(existingDir, true);
				await app.vault.createFolder(dir);

				const pathA = dir + '/GraphA.md';
				const pathB = dir + '/GraphB.md';
				const pathC = dir + '/GraphC.md';
				const canvasPath = dir + '/semantic_e2e.canvas';

				await app.vault.create(pathA, '# Graph A\\nVector seed note alpha.');
				await app.vault.create(pathB, '# Graph B\\nVector seed note beta close to alpha.');
				await app.vault.create(pathC, '# Graph C\\nVector seed note gamma orthogonal.');

				const vecA = [1, 0, 0, 0];
				const vecB = [0.95, 0.3122499, 0, 0];
				const vecC = [0, 1, 0, 0];

				const seedChildren = [
					{ id: 'e2e-g-a', parentId: 'e2e-gp-a', path: pathA, chunkIndex: 0, text: 'Vector seed note alpha.', embedding: vecA },
					{ id: 'e2e-g-b', parentId: 'e2e-gp-b', path: pathB, chunkIndex: 0, text: 'Vector seed note beta close to alpha.', embedding: vecB },
					{ id: 'e2e-g-c', parentId: 'e2e-gp-c', path: pathC, chunkIndex: 0, text: 'Vector seed note gamma orthogonal.', embedding: vecC },
				];
				const seedParents = [
					{ id: 'e2e-gp-a', path: pathA, chunkIndex: 0, text: 'Vector seed note alpha.' },
					{ id: 'e2e-gp-b', path: pathB, chunkIndex: 0, text: 'Vector seed note beta close to alpha.' },
					{ id: 'e2e-gp-c', path: pathC, chunkIndex: 0, text: 'Vector seed note gamma orthogonal.' },
				];
				const seedCentroids = new Map([
					[pathA, new Float32Array(vecA)],
					[pathB, new Float32Array(vecB)],
					[pathC, new Float32Array(vecC)],
				]);

				if (hadIndexer) {
					// 기존 볼트 임베딩 차원과 충돌하지 않도록 테스트 구간 동안 시드 3건으로 일시 격리 후 finally에서 원복
					origChildDesc = Object.getOwnPropertyDescriptor(origIndexer, 'indexedChildChunks') || null;
					origParentDesc = Object.getOwnPropertyDescriptor(origIndexer, 'indexedParentChunks') || null;
					origCentroidDesc = Object.getOwnPropertyDescriptor(origIndexer, 'documentCentroids') || null;
					Object.defineProperty(origIndexer, 'indexedChildChunks', {
						configurable: true,
						get: () => seedChildren,
					});
					Object.defineProperty(origIndexer, 'indexedParentChunks', {
						configurable: true,
						get: () => seedParents,
					});
					Object.defineProperty(origIndexer, 'documentCentroids', {
						configurable: true,
						get: () => seedCentroids,
					});
				} else {
					lumina.indexer = {
						indexedChildChunks: seedChildren,
						indexedParentChunks: seedParents,
						documentCentroids: seedCentroids,
					};
				}

				const tools = lumina?.mcpManager?.getAllTools?.() ?? [];
				const toolMap = new Map(tools.map((t) => [t.name, t]));
				const required = ${JSON.stringify(PRO_MCP_DOMAIN_TOOLS.graph)};
				const missing = required.filter((name) => !toolMap.has(name));
				if (missing.length > 0) {
					return { success: false, reason: 'Missing graph MCP tools', missing };
				}

				const callLocal = (name, args) => {
					const def = toolMap.get(name);
					return lumina.mcpManager.callTool(def._serverId, name, args);
				};

				// 1. get_semantic_neighbors
				const neighRaw = await callLocal('get_semantic_neighbors', {
					path: pathA,
					topK: 5,
					minSimilarity: 0.5,
				});
				const neighJson = parseJson(neighRaw);
				const neighbors = Array.isArray(neighJson?.neighbors) ? neighJson.neighbors : [];
				const hasB = neighbors.some((n) => n.path === pathB);
				const excludesC = !neighbors.some((n) => n.path === pathC);
				const neighborsOk = !neighRaw?.isError && hasB && excludesC;

				// 2. export_semantic_graph_canvas (edit 모드 보장)
				lumina.settings.chat.agentExecutionMode = 'edit';
				const canvasRaw = await callLocal('export_semantic_graph_canvas', {
					outputPath: canvasPath,
					mode: 'local',
					focusPath: pathA,
					minSimilarity: 0.5,
					dryRun: false,
					overwrite: true,
				});
				const canvasJson = parseJson(canvasRaw);
				const canvasFile = app.vault.getAbstractFileByPath(canvasPath);
				const savedCanvas = canvasFile ? JSON.parse(await app.vault.read(canvasFile)) : null;
				const canvasNodeRefs = Array.isArray(savedCanvas?.nodes)
					? savedCanvas.nodes.map((n) => String(n?.file || n?.text || ''))
					: [];
				const canvasHasABOnly =
					canvasNodeRefs.some((ref) => ref.includes(pathA)) &&
					canvasNodeRefs.some((ref) => ref.includes(pathB)) &&
					!canvasNodeRefs.some((ref) => ref.includes(pathC));
				const canvasOk =
					!canvasRaw?.isError &&
					Number(canvasJson?.nodeCount) >= 2 &&
					Number(canvasJson?.edgeCount) >= 1 &&
					Array.isArray(savedCanvas?.nodes) &&
					savedCanvas.nodes.length >= 2 &&
					canvasHasABOnly &&
					Array.isArray(savedCanvas?.edges) &&
					savedCanvas.edges.length >= 1;

				return {
					success: neighborsOk && canvasOk,
					neighborsOk,
					hasB,
					excludesC,
					canvasOk,
					canvasHasABOnly,
					nodeCount: savedCanvas?.nodes?.length ?? 0,
					edgeCount: savedCanvas?.edges?.length ?? 0,
					...(canvasOk ? {} : { canvasErr: canvasRaw?.isError, canvasText: canvasRaw?.content?.[0]?.text || '' }),
				};
			} finally {
				lumina.settings.chat.agentExecutionMode = origExecMode;
				await lumina.saveSettings();
				if (!hadIndexer) {
					lumina.indexer = origIndexer;
				} else if (origIndexer) {
					if (origChildDesc) Object.defineProperty(origIndexer, 'indexedChildChunks', origChildDesc);
					else delete origIndexer.indexedChildChunks;
					if (origParentDesc) Object.defineProperty(origIndexer, 'indexedParentChunks', origParentDesc);
					else delete origIndexer.indexedParentChunks;
					if (origCentroidDesc) Object.defineProperty(origIndexer, 'documentCentroids', origCentroidDesc);
					else delete origIndexer.documentCentroids;
				}
				const f = app.vault.getAbstractFileByPath(dir);
				if (f) {
					try { await app.vault.delete(f, true); } catch {}
				}
			}
		})()`);

		reporter.record(
			'Pro Semantic Graph MCP Tools (get_semantic_neighbors, export_semantic_graph_canvas)',
			Boolean(res?.success),
			JSON.stringify(res),
			Date.now() - tGraph,
		);
	} catch (err) {
		reporter.record(
			'Pro Semantic Graph MCP Tools (get_semantic_neighbors, export_semantic_graph_canvas)',
			false,
			err.message,
			Date.now() - tGraph,
		);
	}
}
