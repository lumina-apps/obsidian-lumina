/**
 * Daily Note AI E2E 공통 환경 상수·정리·Mock 설정 격리 헬퍼입니다.
 */

export const DAILY_E2E_FOLDER = '__lumina_e2e_daily_notes__';
export const DAILY_E2E_ROLLUP_DIR = '__lumina_e2e_daily_rollups__';
export const DAILY_E2E_TPL_DIR = '__lumina_e2e_daily_templates__';
export const DAILY_E2E_MEMORY_DIR = '__lumina_e2e_daily_memory__';

/**
 * Daily Note AI E2E 실행 중 생성된 임시 폴더·열린 뷰·모달·알림을 정리합니다.
 */
export async function cleanupDailyArtifacts(client) {
	await client.evaluate(`(async () => {
		const lumina = app.plugins.plugins['lumina'];
		try { lumina?.dailyNoteManager?.cancelBriefingInHub?.(); } catch {}
		try { lumina?.dailyNoteManager?.cancelRollupInHub?.(); } catch {}

		document.querySelectorAll('.lumina-pro-upgrade-modal__close-btn, .modal-close-button').forEach((b) => b.click());
		activeDocument?.querySelectorAll?.('.lumina-pro-upgrade-modal__close-btn, .modal-close-button')?.forEach((b) => b.click());
		document.querySelectorAll('.notice').forEach((n) => n.remove());

		app.workspace.getLeavesOfType('lumina-daily-hub').forEach((l) => l.detach());
		app.workspace.getLeavesOfType('lumina-chat').forEach((l) => l.detach());

		const paths = [
			${JSON.stringify(DAILY_E2E_FOLDER)},
			${JSON.stringify(DAILY_E2E_ROLLUP_DIR)},
			${JSON.stringify(DAILY_E2E_TPL_DIR)},
			${JSON.stringify(DAILY_E2E_MEMORY_DIR)},
		];
		for (const p of paths) {
			const f = app.vault.getAbstractFileByPath(p);
			if (f) {
				try { await app.vault.delete(f, true); } catch {}
			}
		}
		try {
			if (await app.vault.adapter.exists(${JSON.stringify(DAILY_E2E_MEMORY_DIR)})) {
				await app.vault.adapter.rmdir(${JSON.stringify(DAILY_E2E_MEMORY_DIR)}, true);
			}
		} catch {}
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
 * Daily Note AI E2E용 Mock 프로바이더·코어 daily-notes.json·샘플 데일리노트 백업/복원을 격리합니다.
 */
export async function withDailyMockEnvironment(client, mockServer, fn, opts = {}) {
	const enableMemory = Boolean(opts.enableMemory);
	const backupJson = await client.evaluate(`(async () => {
		const lumina = app.plugins.plugins['lumina'];
		if (!lumina) throw new Error('Lumina plugin not loaded');
		const configDir = (app.vault.configDir || '.obsidian').replace(/\\/+$/, '');
		const dailyCfgPath = configDir + '/daily-notes.json';
		const corePluginsPath = configDir + '/core-plugins.json';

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

		return JSON.stringify({
			providers: lumina.settings.connections.providers || [],
			taskProviderId: lumina.settings.connections.taskProviderId ?? '',
			taskModelId: lumina.settings.connections.taskModelId ?? '',
			agentExecutionMode: lumina.settings.chat?.agentExecutionMode ?? 'read',
			dailyNote: lumina.settings.dailyNote ?? null,
			memory: lumina.settings.memory ? { ...lumina.settings.memory } : null,
			dailyCfgPath,
			dailyCfgExisted,
			dailyCfgRaw,
			corePluginsPath,
			corePluginsExisted,
			corePluginsRaw,
		});
	})()`);

	// 셋업 중 예외가 발생해도 설정·코어 daily-notes.json·픽스처가 반드시 원복되도록 즉시 try/finally로 보호
	try {
		await client.evaluate(`(async () => {
			const lumina = app.plugins.plugins['lumina'];
			const configDir = (app.vault.configDir || '.obsidian').replace(/\\/+$/, '');
			const dailyFolder = ${JSON.stringify(DAILY_E2E_FOLDER)};
			const rollupFolder = ${JSON.stringify(DAILY_E2E_ROLLUP_DIR)};

			// 코어 daily-notes 설정을 임시 격리 폴더로 지정
			const corePluginsPath = configDir + '/core-plugins.json';
			let corePlugins = {};
			try {
				if (await app.vault.adapter.exists(corePluginsPath)) {
					corePlugins = JSON.parse(await app.vault.adapter.read(corePluginsPath));
				}
			} catch {}
			if (Array.isArray(corePlugins)) {
				if (!corePlugins.includes('daily-notes')) corePlugins.push('daily-notes');
			} else if (corePlugins && typeof corePlugins === 'object') {
				corePlugins['daily-notes'] = true;
			}
			await app.vault.adapter.write(corePluginsPath, JSON.stringify(corePlugins));
			await app.vault.adapter.write(
				configDir + '/daily-notes.json',
				JSON.stringify({ folder: dailyFolder, format: 'YYYY-MM-DD' }),
			);

			// 최근 2일치 샘플 데일리노트 시드 생성
			const fmt = (d) => {
				const y = d.getFullYear();
				const m = String(d.getMonth() + 1).padStart(2, '0');
				const day = String(d.getDate()).padStart(2, '0');
				return y + '-' + m + '-' + day;
			};
			if (!app.vault.getAbstractFileByPath(dailyFolder)) {
				await app.vault.createFolder(dailyFolder);
			}
			const d1 = new Date(); d1.setDate(d1.getDate() - 1);
			const d2 = new Date(); d2.setDate(d2.getDate() - 2);
			const p1 = dailyFolder + '/' + fmt(d1) + '.md';
			const p2 = dailyFolder + '/' + fmt(d2) + '.md';
			if (!app.vault.getAbstractFileByPath(p1)) {
				await app.vault.create(p1, '# Yesterday\\n- [ ] Carry over E2E task\\n- [x] Finished review\\n');
			}
			if (!app.vault.getAbstractFileByPath(p2)) {
				await app.vault.create(p2, '# Two days ago\\n- [ ] Carry over E2E task\\n- [x] Initial draft\\n');
			}

			// Mock 프로바이더 및 데일리노트 설정 주입
			const mockProv = {
				id: 'e2e-mock-prov',
				type: 'custom',
				name: 'E2E Daily Mock',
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
			lumina.settings.dailyNote = {
				...(lumina.settings.dailyNote || {}),
				briefingLookbackDays: 3,
				rollupOutputFolder: rollupFolder,
				customBriefingTemplatePath: '',
				customWrapupTemplatePath: '',
				customRollupTemplatePath: '',
				llmProviderId: 'e2e-mock-prov',
				llmModelId: 'mock-model-a',
			};
			if (${JSON.stringify(enableMemory)}) {
				lumina.settings.memory = {
					...(lumina.settings.memory || {}),
					enabled: true,
					rootPath: ${JSON.stringify(DAILY_E2E_MEMORY_DIR)},
				};
			}
			await lumina.saveSettings();
			// 설정 주입 직후 지연 로드되는 MemoryManager를 명시적으로 초기화
			if (${JSON.stringify(enableMemory)}) {
				await lumina.ensureMemoryManager?.();
			}
		})()`);

		mockServer.clearRequests();
		return await fn();
	} finally {
		await cleanupDailyArtifacts(client).catch(() => {});
		if (backupJson) {
			await client.evaluate(`(async () => {
				const lumina = app.plugins.plugins['lumina'];
				if (!lumina) return;
				const b = ${backupJson};
				lumina.settings.connections.providers = b.providers;
				lumina.settings.connections.taskProviderId = b.taskProviderId;
				lumina.settings.connections.taskModelId = b.taskModelId;
				lumina.settings.chat.agentExecutionMode = b.agentExecutionMode;
				if (b.memory === null) delete lumina.settings.memory;
				else lumina.settings.memory = b.memory;
				if (b.dailyNote === null) delete lumina.settings.dailyNote;
				else lumina.settings.dailyNote = b.dailyNote;
				await lumina.saveSettings();
				try {
					if (b.dailyCfgExisted && typeof b.dailyCfgRaw === 'string') {
						await app.vault.adapter.write(b.dailyCfgPath, b.dailyCfgRaw);
					} else if (await app.vault.adapter.exists(b.dailyCfgPath)) {
						await app.vault.adapter.remove(b.dailyCfgPath);
					}
				} catch {}
				try {
					if (b.corePluginsExisted && typeof b.corePluginsRaw === 'string') {
						await app.vault.adapter.write(b.corePluginsPath, b.corePluginsRaw);
					} else if (await app.vault.adapter.exists(b.corePluginsPath)) {
						await app.vault.adapter.remove(b.corePluginsPath);
					}
				} catch {}
			})()`).catch(() => {});
		}
	}
}
