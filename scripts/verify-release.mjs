/**
 * 릴리스 버전 정합성 및 프로덕션 번들 산출물 검증 스크립트
 *
 * CI/CD 파이프라인 및 로컬 사전 점검에서 공통으로 사용합니다.
 */

import { existsSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

/** Obsidian Sync 표준 파일 크기 상한 (5 MiB) */
export const MAX_MAIN_BUNDLE_BYTES = 5 * 1024 * 1024;

/** GitHub 릴리스에 반드시 포함되어야 하는 산출물 목록 */
export const REQUIRED_RELEASE_FILES = ['main.js', 'manifest.json', 'styles.css'];

/** 프로덕션 번들에 포함되면 안 되는 개발/테스트 전용 마커 목록 */
export const FORBIDDEN_PROD_MARKERS = ['__luminaForceMobilePlatform'];

/** semver 형식 검증 정규식 (정식 및 프리릴리스 허용, 'v' 접두사 미허용) */
const SEMVER_TAG_REGEX = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;

/**
 * 비어 있지 않은 문자열인지 확인합니다.
 * @param {unknown} value
 * @returns {value is string}
 */
function isNonEmptyString(value) {
	return typeof value === 'string' && value.trim().length > 0;
}

/**
 * JSON 파일을 읽어 파싱합니다.
 * @param {string} filePath
 * @param {string} label
 * @returns {{ data: Record<string, unknown> | null, error: string | null }}
 */
function readJsonSafe(filePath, label) {
	if (!existsSync(filePath)) {
		return { data: null, error: `${label} 파일이 존재하지 않습니다: ${filePath}` };
	}
	try {
		const raw = readFileSync(filePath, 'utf8');
		const parsed = JSON.parse(raw);
		if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
			return { data: null, error: `${label} 형식이 올바른 JSON 객체가 아닙니다.` };
		}
		return { data: parsed, error: null };
	} catch (err) {
		const message = err instanceof Error ? err.message : String(err);
		return { data: null, error: `${label} JSON 파싱 실패: ${message}` };
	}
}

/**
 * 릴리스 태그와 manifest.json, package.json, versions.json 간의 버전 정합성을 검증합니다.
 *
 * @param {{
 *   tag: string | undefined | null,
 *   manifest: Record<string, unknown> | null | undefined,
 *   pkg: Record<string, unknown> | null | undefined,
 *   versions: Record<string, unknown> | null | undefined,
 * }} params
 * @returns {{ ok: boolean, errors: string[], isPrerelease: boolean }}
 */
export function verifyVersionConsistency({ tag, manifest, pkg, versions }) {
	const errors = [];
	const normalizedTag = typeof tag === 'string' ? tag.trim() : '';
	const isPrerelease = normalizedTag.includes('-');

	if (!normalizedTag) {
		errors.push('릴리스 태그가 비어 있습니다.');
	} else if (!SEMVER_TAG_REGEX.test(normalizedTag)) {
		errors.push(`릴리스 태그 형식이 semver(X.Y.Z 또는 X.Y.Z-prerelease)와 일치하지 않습니다: "${normalizedTag}"`);
	}

	if (!manifest || typeof manifest !== 'object') {
		errors.push('manifest.json 데이터가 유효하지 않습니다.');
	}
	if (!pkg || typeof pkg !== 'object') {
		errors.push('package.json 데이터가 유효하지 않습니다.');
	}
	if (!versions || typeof versions !== 'object') {
		errors.push('versions.json 데이터가 유효하지 않습니다.');
	}

	if (errors.length > 0 && (!manifest || !pkg || !versions)) {
		return { ok: false, errors, isPrerelease };
	}

	if (!isNonEmptyString(manifest.minAppVersion)) {
		errors.push('manifest.json의 minAppVersion이 비어 있거나 문자열이 아닙니다.');
	}

	if (normalizedTag) {
		if (manifest.version !== normalizedTag) {
			errors.push(`manifest.json 버전 불일치: expected "${normalizedTag}", actual "${String(manifest.version)}"`);
		}
		if (pkg.version !== normalizedTag) {
			errors.push(`package.json 버전 불일치: expected "${normalizedTag}", actual "${String(pkg.version)}"`);
		}

		const hasVersionEntry = Object.prototype.hasOwnProperty.call(versions, normalizedTag);
		if (!isPrerelease) {
			// 정식 릴리스는 versions.json에 반드시 해당 버전과 minAppVersion이 일치해야 합니다.
			if (!hasVersionEntry) {
				errors.push(`versions.json에 "${normalizedTag}" 항목이 누락되었습니다.`);
			} else if (isNonEmptyString(manifest.minAppVersion) && versions[normalizedTag] !== manifest.minAppVersion) {
				errors.push(
					`versions.json["${normalizedTag}"] 불일치: expected "${manifest.minAppVersion}", actual "${String(versions[normalizedTag])}"`
				);
			}
		} else if (hasVersionEntry && isNonEmptyString(manifest.minAppVersion) && versions[normalizedTag] !== manifest.minAppVersion) {
			// 프리릴리스는 versions.json 누락을 허용하되, 존재할 경우 minAppVersion과 일치해야 합니다.
			errors.push(
				`versions.json["${normalizedTag}"] 불일치: expected "${manifest.minAppVersion}", actual "${String(versions[normalizedTag])}"`
			);
		}
	}

	return {
		ok: errors.length === 0,
		errors,
		isPrerelease,
	};
}

/**
 * 프로덕션 빌드 산출물의 존재 여부, 크기 상한, 금지 마커 및 manifest 필드를 검증합니다.
 *
 * @param {{
 *   rootDir?: string,
 *   maxBytes?: number,
 *   requiredFiles?: string[],
 *   forbiddenMarkers?: string[],
 * }} [options]
 * @returns {{ ok: boolean, errors: string[], mainSizeBytes: number | null }}
 */
export function verifyBundleArtifacts(options = {}) {
	const {
		rootDir = process.cwd(),
		maxBytes = MAX_MAIN_BUNDLE_BYTES,
		requiredFiles = REQUIRED_RELEASE_FILES,
		forbiddenMarkers = FORBIDDEN_PROD_MARKERS,
	} = options;

	const errors = [];
	let mainSizeBytes = null;

	for (const relPath of requiredFiles) {
		const fullPath = join(rootDir, relPath);
		if (!existsSync(fullPath)) {
			errors.push(`필수 릴리스 파일이 누락되었습니다: ${relPath}`);
			continue;
		}
		const stat = statSync(fullPath);
		if (!stat.isFile() || stat.size <= 0) {
			errors.push(`필수 릴리스 파일이 비어 있거나 일반 파일이 아닙니다: ${relPath} (${stat.size} bytes)`);
			continue;
		}
		if (relPath === 'main.js') {
			mainSizeBytes = stat.size;
		} else if (relPath === 'styles.css' && stat.size > maxBytes) {
			const actualMB = (stat.size / (1024 * 1024)).toFixed(2);
			const limitMB = (maxBytes / (1024 * 1024)).toFixed(2);
			errors.push(`styles.css 크기 상한 초과: ${actualMB} MB (${stat.size} bytes) > ${limitMB} MB (${maxBytes} bytes)`);
		}
	}

	const mainJsPath = join(rootDir, 'main.js');
	if (existsSync(mainJsPath)) {
		const stat = statSync(mainJsPath);
		if (mainSizeBytes === null) {
			mainSizeBytes = stat.size;
		}
		if (stat.size > maxBytes) {
			const actualMB = (stat.size / (1024 * 1024)).toFixed(2);
			const limitMB = (maxBytes / (1024 * 1024)).toFixed(2);
			errors.push(`main.js 크기 상한 초과: ${actualMB} MB (${stat.size} bytes) > ${limitMB} MB (${maxBytes} bytes)`);
		}

		const mainContent = readFileSync(mainJsPath, 'utf8');
		for (const marker of forbiddenMarkers) {
			if (mainContent.includes(marker)) {
				errors.push(`프로덕션 main.js에 금지된 개발 전용 마커가 포함되어 있습니다: ${marker}`);
			}
		}
	}

	const manifestPath = join(rootDir, 'manifest.json');
	const { data: manifest, error: manifestError } = readJsonSafe(manifestPath, 'manifest.json');
	if (manifestError) {
		errors.push(manifestError);
	} else if (manifest) {
		for (const field of ['id', 'version', 'minAppVersion']) {
			if (!isNonEmptyString(manifest[field])) {
				errors.push(`manifest.json 필수 문자열 필드가 누락되었거나 비어 있습니다: ${field}`);
			}
		}
	}

	return {
		ok: errors.length === 0,
		errors,
		mainSizeBytes,
	};
}

/**
 * CLI 인자를 파싱합니다.
 * @param {string[]} argv
 * @returns {{ checkVersion: boolean, tag: string | undefined, checkBundle: boolean, dir: string, unknownArgs: string[] }}
 */
function parseArgs(argv) {
	let checkVersion = false;
	let tag = undefined;
	let checkBundle = false;
	let dir = process.cwd();
	const unknownArgs = [];

	for (let i = 0; i < argv.length; i++) {
		const arg = argv[i];
		if (arg === '--version') {
			checkVersion = true;
			const next = argv[i + 1];
			if (next !== undefined && !next.startsWith('--')) {
				tag = next;
				i++;
			} else {
				tag = process.env.GITHUB_REF_NAME;
			}
		} else if (arg === '--bundle') {
			checkBundle = true;
		} else if (arg === '--dir') {
			const next = argv[i + 1];
			if (next !== undefined && !next.startsWith('--')) {
				dir = resolve(next);
				i++;
			} else {
				unknownArgs.push('--dir (경로 값 누락)');
			}
		} else {
			unknownArgs.push(arg);
		}
	}

	return { checkVersion, tag, checkBundle, dir, unknownArgs };
}

function printUsage() {
	console.error('사용법: node scripts/verify-release.mjs [--version [tag]] [--bundle] [--dir <path>]');
}

function main() {
	const { checkVersion, tag, checkBundle, dir, unknownArgs } = parseArgs(process.argv.slice(2));

	if (unknownArgs.length > 0) {
		console.error(`알 수 없는 인자: ${unknownArgs.join(', ')}`);
		printUsage();
		process.exit(1);
	}

	if (!checkVersion && !checkBundle) {
		console.error('최소 하나의 검사 옵션(--version 또는 --bundle)을 지정해야 합니다.');
		printUsage();
		process.exit(1);
	}

	const allErrors = [];

	if (checkVersion) {
		const manifestRes = readJsonSafe(join(dir, 'manifest.json'), 'manifest.json');
		const pkgRes = readJsonSafe(join(dir, 'package.json'), 'package.json');
		const versionsRes = readJsonSafe(join(dir, 'versions.json'), 'versions.json');

		if (manifestRes.error) allErrors.push(manifestRes.error);
		if (pkgRes.error) allErrors.push(pkgRes.error);
		if (versionsRes.error) allErrors.push(versionsRes.error);

		if (!manifestRes.error && !pkgRes.error && !versionsRes.error) {
			const versionResult = verifyVersionConsistency({
				tag,
				manifest: manifestRes.data,
				pkg: pkgRes.data,
				versions: versionsRes.data,
			});
			if (!versionResult.ok) {
				allErrors.push(...versionResult.errors);
			} else {
				const releaseType = versionResult.isPrerelease ? 'prerelease' : 'stable';
				console.log(`✅ 버전 정합성 검증 통과: ${tag} (${releaseType})`);
			}
		}
	}

	if (checkBundle) {
		const bundleResult = verifyBundleArtifacts({ rootDir: dir });
		if (!bundleResult.ok) {
			allErrors.push(...bundleResult.errors);
		} else {
			const sizeMB = bundleResult.mainSizeBytes !== null
				? (bundleResult.mainSizeBytes / (1024 * 1024)).toFixed(2)
				: 'unknown';
			console.log(`✅ 프로덕션 번들 검증 통과: main.js ${sizeMB} MB (${bundleResult.mainSizeBytes} bytes)`);
		}
	}

	if (allErrors.length > 0) {
		console.error('❌ 릴리스 검증 실패:');
		for (const err of allErrors) {
			console.error(`  - ${err}`);
		}
		process.exit(1);
	}

	process.exit(0);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
	main();
}
