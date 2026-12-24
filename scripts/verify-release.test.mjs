/**
 * scripts/verify-release.mjs 단위 테스트 (node:test)
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
	verifyVersionConsistency,
	verifyBundleArtifacts,
	MAX_MAIN_BUNDLE_BYTES,
} from './verify-release.mjs';

/** 테스트용 임시 디렉터리를 생성하고 종료 시 정리합니다. */
function createTempDir(t) {
	const dir = mkdtempSync(join(tmpdir(), 'lumina-verify-release-'));
	t.after(() => {
		rmSync(dir, { recursive: true, force: true });
	});
	return dir;
}

/** 유효한 번들 산출물 세트를 임시 디렉터리에 작성합니다. */
function writeValidArtifacts(dir, overrides = {}) {
	const mainContent = 'mainContent' in overrides ? overrides.mainContent : 'console.log("lumina");';
	const stylesContent = 'stylesContent' in overrides ? overrides.stylesContent : 'body { color: inherit; }';
	const manifestContent =
		'manifestContent' in overrides
			? overrides.manifestContent
			: JSON.stringify({
					id: 'lumina',
					name: 'Lumina',
					version: '1.6.2',
					minAppVersion: '1.11.4',
				});

	if (mainContent !== null) writeFileSync(join(dir, 'main.js'), mainContent);
	if (stylesContent !== null) writeFileSync(join(dir, 'styles.css'), stylesContent);
	if (manifestContent !== null) writeFileSync(join(dir, 'manifest.json'), manifestContent);
}

test('verifyVersionConsistency: 정식 버전 전체 일치 시 통과한다', () => {
	const res = verifyVersionConsistency({
		tag: '1.6.2',
		manifest: { version: '1.6.2', minAppVersion: '1.11.4' },
		pkg: { version: '1.6.2' },
		versions: { '1.6.2': '1.11.4' },
	});
	assert.equal(res.ok, true);
	assert.equal(res.isPrerelease, false);
	assert.deepEqual(res.errors, []);
});

test('verifyVersionConsistency: 잘못된 태그 형식(v 접두사, 비-semver)이면 실패한다', () => {
	for (const badTag of ['v1.6.2', 'test-tag', '']) {
		const res = verifyVersionConsistency({
			tag: badTag,
			manifest: { version: badTag, minAppVersion: '1.11.4' },
			pkg: { version: badTag },
			versions: { [badTag]: '1.11.4' },
		});
		assert.equal(res.ok, false, `태그 "${badTag}" 는 실패해야 함`);
		assert.ok(res.errors.length > 0);
	}
});

test('verifyVersionConsistency: manifest.json 버전 불일치 시 실패한다', () => {
	const res = verifyVersionConsistency({
		tag: '1.6.2',
		manifest: { version: '1.6.1', minAppVersion: '1.11.4' },
		pkg: { version: '1.6.2' },
		versions: { '1.6.2': '1.11.4' },
	});
	assert.equal(res.ok, false);
	assert.ok(res.errors.some((e) => e.includes('manifest.json')));
});

test('verifyVersionConsistency: package.json 버전 불일치 시 실패한다', () => {
	const res = verifyVersionConsistency({
		tag: '1.6.2',
		manifest: { version: '1.6.2', minAppVersion: '1.11.4' },
		pkg: { version: '1.6.1' },
		versions: { '1.6.2': '1.11.4' },
	});
	assert.equal(res.ok, false);
	assert.ok(res.errors.some((e) => e.includes('package.json')));
});

test('verifyVersionConsistency: 정식 버전에서 versions.json 키 누락 시 실패한다', () => {
	const res = verifyVersionConsistency({
		tag: '1.6.2',
		manifest: { version: '1.6.2', minAppVersion: '1.11.4' },
		pkg: { version: '1.6.2' },
		versions: { '1.6.1': '1.11.4' },
	});
	assert.equal(res.ok, false);
	assert.ok(res.errors.some((e) => e.includes('versions.json')));
});

test('verifyVersionConsistency: versions.json의 minAppVersion 불일치 시 실패한다', () => {
	const res = verifyVersionConsistency({
		tag: '1.6.2',
		manifest: { version: '1.6.2', minAppVersion: '1.11.4' },
		pkg: { version: '1.6.2' },
		versions: { '1.6.2': '1.10.0' },
	});
	assert.equal(res.ok, false);
	assert.ok(res.errors.some((e) => e.includes('versions.json["1.6.2"]')));
});

test('verifyVersionConsistency: 프리릴리스 태그는 versions.json 누락을 허용하되 존재 시 minAppVersion 일치를 요구한다', () => {
	const okRes = verifyVersionConsistency({
		tag: '1.7.0-beta.1',
		manifest: { version: '1.7.0-beta.1', minAppVersion: '1.11.4' },
		pkg: { version: '1.7.0-beta.1' },
		versions: { '1.6.2': '1.11.4' },
	});
	assert.equal(okRes.ok, true);
	assert.equal(okRes.isPrerelease, true);
	assert.deepEqual(okRes.errors, []);

	const badRes = verifyVersionConsistency({
		tag: '1.7.0-beta.1',
		manifest: { version: '1.7.0-beta.1', minAppVersion: '1.11.4' },
		pkg: { version: '1.7.0-beta.1' },
		versions: { '1.7.0-beta.1': '1.9.0' },
	});
	assert.equal(badRes.ok, false);
	assert.equal(badRes.isPrerelease, true);
	assert.ok(badRes.errors.some((e) => e.includes('versions.json["1.7.0-beta.1"]')));
});

test('verifyBundleArtifacts: 정상 산출물이면 통과하고 mainSizeBytes를 반환한다', (t) => {
	const dir = createTempDir(t);
	writeValidArtifacts(dir);

	const res = verifyBundleArtifacts({ rootDir: dir });
	assert.equal(res.ok, true);
	assert.deepEqual(res.errors, []);
	assert.ok(typeof res.mainSizeBytes === 'number' && res.mainSizeBytes > 0);
});

test('verifyBundleArtifacts: 필수 파일(styles.css) 누락 시 실패한다', (t) => {
	const dir = createTempDir(t);
	writeValidArtifacts(dir, { stylesContent: null });

	const res = verifyBundleArtifacts({ rootDir: dir });
	assert.equal(res.ok, false);
	assert.ok(res.errors.some((e) => e.includes('styles.css')));
});

test('verifyBundleArtifacts: 빈 파일(main.js 0바이트)이면 실패한다', (t) => {
	const dir = createTempDir(t);
	writeValidArtifacts(dir, { mainContent: '' });

	const res = verifyBundleArtifacts({ rootDir: dir });
	assert.equal(res.ok, false);
	assert.ok(res.errors.some((e) => e.includes('main.js')));
});

test('verifyBundleArtifacts: main.js 크기 상한 초과 시 실패한다', (t) => {
	const dir = createTempDir(t);
	writeValidArtifacts(dir, { mainContent: 'x'.repeat(200) });

	const res = verifyBundleArtifacts({ rootDir: dir, maxBytes: 100 });
	assert.equal(res.ok, false);
	assert.ok(res.errors.some((e) => e.includes('크기 상한 초과')));
	assert.equal(res.mainSizeBytes, 200);
	assert.equal(MAX_MAIN_BUNDLE_BYTES, 5 * 1024 * 1024);
});

test('verifyBundleArtifacts: styles.css 크기 상한 초과 시 실패한다', (t) => {
	const dir = createTempDir(t);
	writeValidArtifacts(dir, { stylesContent: 'a'.repeat(200) });

	const res = verifyBundleArtifacts({ rootDir: dir, maxBytes: 100 });
	assert.equal(res.ok, false);
	assert.ok(res.errors.some((e) => e.includes('styles.css 크기 상한 초과')));
});

test('verifyBundleArtifacts: main.js에 개발 전용 마커 포함 시 실패한다', (t) => {
	const dir = createTempDir(t);
	writeValidArtifacts(dir, {
		mainContent: 'if (window.__luminaForceMobilePlatform) { console.log("mobile"); }',
	});

	const res = verifyBundleArtifacts({ rootDir: dir });
	assert.equal(res.ok, false);
	assert.ok(res.errors.some((e) => e.includes('__luminaForceMobilePlatform')));
});

test('verifyBundleArtifacts: manifest.json 손상 또는 필수 필드 누락 시 실패한다', (t) => {
	const dirBroken = createTempDir(t);
	writeValidArtifacts(dirBroken, { manifestContent: '{ invalid json' });
	const resBroken = verifyBundleArtifacts({ rootDir: dirBroken });
	assert.equal(resBroken.ok, false);
	assert.ok(resBroken.errors.some((e) => e.includes('JSON 파싱 실패')));

	const dirMissingField = createTempDir(t);
	writeValidArtifacts(dirMissingField, {
		manifestContent: JSON.stringify({ id: 'lumina', version: '1.6.2', minAppVersion: '' }),
	});
	const resMissing = verifyBundleArtifacts({ rootDir: dirMissingField });
	assert.equal(resMissing.ok, false);
	assert.ok(resMissing.errors.some((e) => e.includes('minAppVersion')));
});
