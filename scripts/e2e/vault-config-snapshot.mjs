/**
 * E2E 실행 전후 라이브 볼트 설정 파일 및 localStorage 스냅샷 백업·자동 복구 모듈.
 * - 정상 종료 시 `finally`에서 원복하며, SIGKILL/크래시로 백업 파일이 남아 있으면
 *   다음 실행 시작 시 자동으로 선복구한 뒤 새 스냅샷을 저장합니다.
 */

export const CONFIG_BACKUP_SUFFIX = '/plugins/lumina/storage/__e2e_config_backup__.json';

/** configDir 기준 상대 경로로 백업할 볼트 설정 파일 목록 */
export const TRACKED_CONFIG_FILES = [
	'plugins/lumina/data.json',
	'daily-notes.json',
	'core-plugins.json',
];

/** 백업할 window.localStorage 키 목록 */
export const TRACKED_LOCAL_STORAGE_KEYS = [
	'lumina-batch-watch-device-enabled',
	'lumina-batch-watch-daily-usage',
	'lumina-license-state',
];

/**
 * 저장된 스냅샷 파일이 있으면 변경된 파일과 localStorage 키를 원복하고 백업 파일을 삭제합니다.
 * @param {{ evaluate: Function }} client
 * @param {{ reloadPluginSettings?: boolean }} [options]
 */
export async function restoreVaultConfigSnapshot(client, options = {}) {
	const { reloadPluginSettings = true } = options;
	const res = await client.evaluate(`(async () => {
		const adapter = app?.vault?.adapter;
		const configDir = app?.vault?.configDir || '.obsidian';
		const backupPath = configDir + ${JSON.stringify(CONFIG_BACKUP_SUFFIX)};
		if (!adapter || typeof adapter.exists !== 'function' || !(await adapter.exists(backupPath))) {
			return { restored: false, reason: 'no-backup', restoredFiles: [], restoredStorageKeys: [] };
		}

		let snapshot = null;
		try {
			const raw = await adapter.read(backupPath);
			snapshot = raw ? JSON.parse(raw) : null;
		} catch (err) {
			try { await adapter.remove(backupPath); } catch {}
			return {
				restored: false,
				reason: 'invalid-backup: ' + String(err?.message || err),
				restoredFiles: [],
				restoredStorageKeys: [],
			};
		}

		const restoredFiles = [];
		const files = snapshot && typeof snapshot.files === 'object' && snapshot.files ? snapshot.files : {};
		for (const [relPath, entry] of Object.entries(files)) {
			const fullPath = configDir + '/' + relPath;
			const curExists = await adapter.exists(fullPath);
			const curContent = curExists ? await adapter.read(fullPath) : null;
			const wantExists = Boolean(entry?.exists);
			const wantContent = wantExists ? String(entry?.content ?? '') : null;

			if (wantExists) {
				if (!curExists || curContent !== wantContent) {
					const slashIdx = fullPath.lastIndexOf('/');
					if (slashIdx > 0 && typeof adapter.mkdir === 'function') {
						const parentDir = fullPath.slice(0, slashIdx);
						if (!(await adapter.exists(parentDir))) {
							await adapter.mkdir(parentDir);
						}
					}
					await adapter.write(fullPath, wantContent);
					restoredFiles.push(relPath);
				}
			} else if (curExists && typeof adapter.remove === 'function') {
				await adapter.remove(fullPath);
				restoredFiles.push(relPath);
			}
		}

		const restoredStorageKeys = [];
		const storage = snapshot && typeof snapshot.localStorage === 'object' && snapshot.localStorage ? snapshot.localStorage : {};
		if (typeof window !== 'undefined' && window.localStorage) {
			for (const [key, entry] of Object.entries(storage)) {
				const curVal = window.localStorage.getItem(key);
				const wantExists = Boolean(entry?.exists);
				const wantVal = wantExists ? String(entry?.value ?? '') : null;
				if (wantExists) {
					if (curVal !== wantVal) {
						window.localStorage.setItem(key, wantVal);
						restoredStorageKeys.push(key);
					}
				} else if (curVal !== null) {
					window.localStorage.removeItem(key);
					restoredStorageKeys.push(key);
				}
			}
		}

		if (${Boolean(reloadPluginSettings)} && restoredFiles.includes('plugins/lumina/data.json')) {
			const lumina = app?.plugins?.plugins?.['lumina'];
			if (lumina && typeof lumina.loadSettings === 'function') {
				try { await lumina.loadSettings(); } catch {}
			}
		}

		if (typeof adapter.remove === 'function') {
			await adapter.remove(backupPath).catch(() => {});
		}

		return { restored: true, restoredFiles, restoredStorageKeys };
	})()`);
	return res || { restored: false, reason: 'empty-result', restoredFiles: [], restoredStorageKeys: [] };
}

/**
 * 현재 볼트 설정 파일 및 localStorage 상태를 스냅샷으로 저장합니다.
 * 이전 비정상 종료로 백업 파일이 남아 있으면 먼저 복구를 수행한 뒤 새 스냅샷을 작성합니다.
 * @param {{ evaluate: Function }} client
 */
export async function snapshotVaultConfig(client) {
	const existingCheck = await client.evaluate(`(async () => {
		const adapter = app?.vault?.adapter;
		const configDir = app?.vault?.configDir || '.obsidian';
		const backupPath = configDir + ${JSON.stringify(CONFIG_BACKUP_SUFFIX)};
		return Boolean(adapter && typeof adapter.exists === 'function' && (await adapter.exists(backupPath)));
	})()`);

	let recoveredFromCrash = false;
	if (existingCheck) {
		const recovery = await restoreVaultConfigSnapshot(client, { reloadPluginSettings: true });
		recoveredFromCrash = Boolean(recovery?.restored);
		if (recoveredFromCrash) {
			console.warn(
				`[E2E Snapshot] Recovered vault config from previous crash backup: files=${JSON.stringify(recovery.restoredFiles)}, storage=${JSON.stringify(recovery.restoredStorageKeys)}`,
			);
		}
	}

	return client.evaluate(`(async () => {
		const adapter = app?.vault?.adapter;
		const configDir = app?.vault?.configDir || '.obsidian';
		const backupPath = configDir + ${JSON.stringify(CONFIG_BACKUP_SUFFIX)};
		const trackedFiles = ${JSON.stringify(TRACKED_CONFIG_FILES)};
		const trackedKeys = ${JSON.stringify(TRACKED_LOCAL_STORAGE_KEYS)};

		const files = {};
		for (const relPath of trackedFiles) {
			const fullPath = configDir + '/' + relPath;
			const exists = adapter && typeof adapter.exists === 'function' ? await adapter.exists(fullPath) : false;
			const content = exists && typeof adapter.read === 'function' ? await adapter.read(fullPath) : null;
			files[relPath] = { exists, content };
		}

		const storage = {};
		if (typeof window !== 'undefined' && window.localStorage) {
			for (const key of trackedKeys) {
				const value = window.localStorage.getItem(key);
				storage[key] = { exists: value !== null, value };
			}
		}

		const storageDir = configDir + '/plugins/lumina/storage';
		if (adapter && typeof adapter.mkdir === 'function' && typeof adapter.exists === 'function') {
			if (!(await adapter.exists(storageDir))) {
				await adapter.mkdir(storageDir);
			}
		}
		if (adapter && typeof adapter.write === 'function') {
			await adapter.write(
				backupPath,
				JSON.stringify({
					createdAt: Date.now(),
					files,
					localStorage: storage,
				}),
			);
		}

		return {
			backupPath,
			recoveredFromCrash: ${JSON.stringify(recoveredFromCrash)},
			capturedFiles: trackedFiles,
			capturedStorageKeys: trackedKeys,
		};
	})()`);
}
