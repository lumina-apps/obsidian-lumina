import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {
	CONFIG_BACKUP_SUFFIX,
	restoreVaultConfigSnapshot,
	snapshotVaultConfig,
} from './vault-config-snapshot.mjs';

function createMockClient({ initialFiles = {}, initialStorage = {} } = {}) {
	const files = new Map(Object.entries(initialFiles));
	const storage = new Map(Object.entries(initialStorage));
	const writes = [];
	const removes = [];
	let loadSettingsCalls = 0;

	const adapter = {
		async exists(path) {
			return files.has(path);
		},
		async read(path) {
			if (!files.has(path)) throw new Error(`ENOENT: ${path}`);
			return files.get(path);
		},
		async write(path, content) {
			writes.push(path);
			files.set(path, String(content));
		},
		async remove(path) {
			removes.push(path);
			files.delete(path);
		},
		async mkdir() {},
	};

	const localStorage = {
		getItem(key) {
			return storage.has(key) ? storage.get(key) : null;
		},
		setItem(key, value) {
			storage.set(key, String(value));
		},
		removeItem(key) {
			storage.delete(key);
		},
	};

	const client = {
		files,
		storage,
		writes,
		removes,
		get loadSettingsCalls() {
			return loadSettingsCalls;
		},
		resetCounters() {
			writes.length = 0;
			removes.length = 0;
			loadSettingsCalls = 0;
		},
		async evaluate(expr) {
			const sandbox = {
				app: {
					vault: {
						configDir: '.obsidian',
						adapter,
					},
					plugins: {
						plugins: {
							lumina: {
								async loadSettings() {
									loadSettingsCalls += 1;
								},
							},
						},
					},
				},
				window: { localStorage },
				console,
			};
			return vm.runInNewContext(expr, sandbox);
		},
	};

	return client;
}

test('snapshotVaultConfig captures files and localStorage, and restoreVaultConfigSnapshot reverts changes & reloads settings', async () => {
	const client = createMockClient({
		initialFiles: {
			'.obsidian/plugins/lumina/data.json': '{"orig":true}',
			'.obsidian/core-plugins.json': '{"daily-notes":true}',
		},
		initialStorage: {
			'lumina-license-state': 'pro-active',
		},
	});
	const backupPath = `.obsidian${CONFIG_BACKUP_SUFFIX}`;

	const snap = await snapshotVaultConfig(client);
	assert.equal(snap.recoveredFromCrash, false);
	assert.equal(snap.backupPath, backupPath);
	assert.equal(client.files.has(backupPath), true);

	// 테스트 도중 설정·파일·localStorage 변조 시뮬레이션
	client.files.set('.obsidian/plugins/lumina/data.json', '{"mutated":true}');
	client.files.set('.obsidian/daily-notes.json', '{"folder":"tmp"}');
	client.storage.set('lumina-license-state', 'freemium');
	client.storage.set('lumina-batch-watch-daily-usage', '{"count":9}');
	client.resetCounters();

	const res = await restoreVaultConfigSnapshot(client);
	assert.equal(res.restored, true);
	assert.deepEqual([...res.restoredFiles].sort(), ['daily-notes.json', 'plugins/lumina/data.json']);
	assert.deepEqual([...res.restoredStorageKeys].sort(), ['lumina-batch-watch-daily-usage', 'lumina-license-state']);

	// 변경 없는 core-plugins.json은 쓰기 호출을 하지 않아야 함
	assert.equal(client.writes.includes('.obsidian/core-plugins.json'), false);
	assert.equal(client.files.get('.obsidian/plugins/lumina/data.json'), '{"orig":true}');
	assert.equal(client.files.has('.obsidian/daily-notes.json'), false);
	assert.equal(client.storage.get('lumina-license-state'), 'pro-active');
	assert.equal(client.storage.has('lumina-batch-watch-daily-usage'), false);
	assert.equal(client.loadSettingsCalls, 1);
	assert.equal(client.files.has(backupPath), false);
});

test('snapshotVaultConfig automatically recovers leftover backup from a crashed prior run', async () => {
	const backupPath = `.obsidian${CONFIG_BACKUP_SUFFIX}`;
	const client = createMockClient({
		initialFiles: {
			'.obsidian/plugins/lumina/data.json': '{"dirty":true}',
			[backupPath]: JSON.stringify({
				createdAt: 1,
				files: {
					'plugins/lumina/data.json': { exists: true, content: '{"clean":true}' },
					'daily-notes.json': { exists: false, content: null },
					'core-plugins.json': { exists: false, content: null },
				},
				localStorage: {
					'lumina-batch-watch-device-enabled': { exists: false, value: null },
					'lumina-batch-watch-daily-usage': { exists: false, value: null },
					'lumina-license-state': { exists: true, value: 'clean-license' },
				},
			}),
		},
		initialStorage: {
			'lumina-license-state': 'dirty-license',
		},
	});

	const snap = await snapshotVaultConfig(client);
	assert.equal(snap.recoveredFromCrash, true);
	assert.equal(client.files.get('.obsidian/plugins/lumina/data.json'), '{"clean":true}');
	assert.equal(client.storage.get('lumina-license-state'), 'clean-license');
	assert.equal(client.loadSettingsCalls, 1);

	// 새 스냅샷에는 복구된 깨끗한 상태가 기록되어야 함
	const newSnap = JSON.parse(client.files.get(backupPath));
	assert.equal(newSnap.files['plugins/lumina/data.json'].content, '{"clean":true}');
	assert.equal(newSnap.localStorage['lumina-license-state'].value, 'clean-license');
});

test('restoreVaultConfigSnapshot is a no-op when no backup exists', async () => {
	const client = createMockClient();
	const res = await restoreVaultConfigSnapshot(client);
	assert.equal(res.restored, false);
	assert.equal(res.reason, 'no-backup');
	assert.equal(client.loadSettingsCalls, 0);
});
