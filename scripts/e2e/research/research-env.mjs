/**
 * Deep Research E2E 공통 환경 상수·정리·Mock 설정 격리 헬퍼입니다.
 */

export const RESEARCH_OUT_DIR = '__lumina_e2e_research_out__';
export const RESEARCH_FIXTURE_DIR = '__lumina_e2e_research_fixtures__';
export const RESEARCH_CUSTOM_TPL_DIR = '__lumina_e2e_research_templates__';
export const RESEARCH_MOC_NOTE = '__lumina_e2e_research_moc__.md';
export const RESEARCH_SESSIONS_FILE = 'research-sessions.json';
export const RESEARCH_MCP_SESSIONS_FILE = 'research-mcp-sessions.json';

/**
 * Deep Research E2E 실행 중 생성된 임시 폴더·노트·열린 뷰·모달·세션을 정리합니다.
 */
export async function cleanupResearchArtifacts(client) {
	await client.evaluate(`(async () => {
		const lumina = app.plugins.plugins['lumina'];
		try { lumina?.deepResearchManager?.getController?.()?.cancelActiveRun?.(); } catch {}
		try { lumina?.deepResearchManager?.getController?.()?.resetSession?.(); } catch {}

		document.querySelectorAll('.lumina-pro-upgrade-modal__close-btn, .modal-close-button').forEach((b) => b.click());
		activeDocument?.querySelectorAll?.('.lumina-pro-upgrade-modal__close-btn, .modal-close-button')?.forEach((b) => b.click());
		document.querySelectorAll('.notice').forEach((n) => n.remove());

		app.workspace.getLeavesOfType('lumina-deep-research').forEach((l) => l.detach());
		app.workspace.getLeavesOfType('lumina-chat').forEach((l) => l.detach());

		const paths = [
			${JSON.stringify(RESEARCH_OUT_DIR)},
			${JSON.stringify(RESEARCH_FIXTURE_DIR)},
			${JSON.stringify(RESEARCH_CUSTOM_TPL_DIR)},
			${JSON.stringify(RESEARCH_MOC_NOTE)},
		];
		for (const p of paths) {
			const f = app.vault.getAbstractFileByPath(p);
			if (f) {
				try { await app.vault.delete(f, true); } catch {}
			}
		}

		for (const f of app.vault.getMarkdownFiles()) {
			if (f.path.startsWith(${JSON.stringify(RESEARCH_OUT_DIR + '/')})) {
				try { await app.vault.delete(f, true); } catch {}
			}
		}
	})()`);
}

/**
 * 팝아웃 설정 창 등이 활성 창으로 남아 모달이 다른 document에 렌더링되는 것을 방지합니다.
 */
export async function ensureMainWindowContext(client) {
	return client.evaluate(`(async () => {
		try { app.setting?.close?.(); } catch {}
		try { window.focus(); } catch {}
		await new Promise((r) => setTimeout(r, 250));
		return typeof activeDocument === 'undefined' || activeDocument === document;
	})()`).catch(() => false);
}

/**
 * Deep Research E2E용 Mock OpenAI/SearXNG 설정과 research-sessions.json 백업/복원을 격리합니다.
 */
export async function withResearchMockEnvironment(client, mockServer, fn) {
	const backupJson = await client.evaluate(`(async () => {
		const lumina = app.plugins.plugins['lumina'];
		if (!lumina) throw new Error('Lumina plugin not loaded');
		const pluginDir = (lumina.manifest?.dir || '.obsidian/plugins/lumina').replace(/\\/+$/, '');
		const sessionsPath = pluginDir + '/' + ${JSON.stringify(RESEARCH_SESSIONS_FILE)};
		const mcpSessionsPath = pluginDir + '/' + ${JSON.stringify(RESEARCH_MCP_SESSIONS_FILE)};
		let sessionsExisted = false;
		let sessionsRaw = null;
		let mcpSessionsExisted = false;
		let mcpSessionsRaw = null;
		try {
			sessionsExisted = await app.vault.adapter.exists(sessionsPath);
			if (sessionsExisted) sessionsRaw = await app.vault.adapter.read(sessionsPath);
		} catch {}
		try {
			mcpSessionsExisted = await app.vault.adapter.exists(mcpSessionsPath);
			if (mcpSessionsExisted) mcpSessionsRaw = await app.vault.adapter.read(mcpSessionsPath);
		} catch {}
		return JSON.stringify({
			providers: lumina.settings.connections.providers || [],
			taskProviderId: lumina.settings.connections.taskProviderId ?? '',
			taskModelId: lumina.settings.connections.taskModelId ?? '',
			deepResearch: lumina.settings.deepResearch ?? null,
			webSearch: lumina.settings.webSearch ?? null,
			agentExecutionMode: lumina.settings.chat?.agentExecutionMode ?? 'read',
			sessionsPath,
			sessionsExisted,
			sessionsRaw,
			mcpSessionsPath,
			mcpSessionsExisted,
			mcpSessionsRaw,
		});
	})()`);

	// 셋업 중 예외가 발생해도 기존 설정/세션 파일이 원복되도록 즉시 try/finally로 보호
	try {
		await client.evaluate(`(async () => {
			const lumina = app.plugins.plugins['lumina'];
			const b = ${backupJson};
			// 이전 세션 오염 방지를 위해 테스트 시작 전 기존 세션 파일을 격리 제거(종료 시 finally에서 원복)
			for (const p of [b.sessionsPath, b.mcpSessionsPath]) {
				try {
					if (await app.vault.adapter.exists(p)) {
						await app.vault.adapter.remove(p);
					}
				} catch {}
			}
			const mockProv = {
				id: 'e2e-mock-prov',
				type: 'custom',
				name: 'E2E Research Mock',
				baseUrl: ${JSON.stringify(mockServer.url)},
				credential: 'e2e-mock-key',
				availableModels: ${JSON.stringify(mockServer.availableModels)},
				isVerified: true,
				useNativeTools: false,
			};
			const filtered = (lumina.settings.connections.providers || []).filter((p) => p.id !== 'e2e-mock-prov');
			lumina.settings.connections.providers = [mockProv, ...filtered];
			lumina.settings.connections.taskProviderId = 'e2e-mock-prov';
			lumina.settings.connections.taskModelId = 'mock-model-a';
			lumina.settings.deepResearch = {
				...(lumina.settings.deepResearch || {}),
				defaultFolder: ${JSON.stringify(RESEARCH_OUT_DIR)},
				defaultScope: 'web',
				defaultDepth: 'quick',
				defaultTemplate: 'briefing',
				llmProviderId: 'e2e-mock-prov',
				llmModelId: 'mock-model-a',
			};
			lumina.settings.webSearch = {
				enabled: true,
				activeProviderId: 'searxng',
				providers: [{ type: 'searxng', baseUrl: ${JSON.stringify(mockServer.baseUrl)} }],
				maxResults: 5,
				maxContentLength: 2000,
			};
			await lumina.saveSettings();
			lumina.updateRibbonIcon?.();
		})()`);

		mockServer.clearRequests();
		mockServer.setSearchMode('research');
		return await fn();
	} finally {
		mockServer.setSearchMode('ok');
		mockServer.setBatchDelayMs(0);
		await cleanupResearchArtifacts(client).catch(() => {});
		if (backupJson) {
			await client.evaluate(`(async () => {
				const lumina = app.plugins.plugins['lumina'];
				if (!lumina) return;
				const b = ${backupJson};
				lumina.settings.connections.providers = b.providers;
				lumina.settings.connections.taskProviderId = b.taskProviderId;
				lumina.settings.connections.taskModelId = b.taskModelId;
				lumina.settings.chat.agentExecutionMode = b.agentExecutionMode;
				if (b.deepResearch === null) delete lumina.settings.deepResearch;
				else lumina.settings.deepResearch = b.deepResearch;
				if (b.webSearch === null) delete lumina.settings.webSearch;
				else lumina.settings.webSearch = b.webSearch;
				await lumina.saveSettings();
				try {
					if (b.sessionsExisted && typeof b.sessionsRaw === 'string') {
						await app.vault.adapter.write(b.sessionsPath, b.sessionsRaw);
					} else if (await app.vault.adapter.exists(b.sessionsPath)) {
						await app.vault.adapter.remove(b.sessionsPath);
					}
				} catch {}
				try {
					if (b.mcpSessionsExisted && typeof b.mcpSessionsRaw === 'string') {
						await app.vault.adapter.write(b.mcpSessionsPath, b.mcpSessionsRaw);
					} else if (await app.vault.adapter.exists(b.mcpSessionsPath)) {
						await app.vault.adapter.remove(b.mcpSessionsPath);
					}
				} catch {}
				lumina.updateRibbonIcon?.();
			})()`).catch(() => {});
		}
	}
}
