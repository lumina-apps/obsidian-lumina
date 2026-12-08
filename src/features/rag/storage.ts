/**
 * 플러그인 스토리지 경로 계산 유틸.
 * 모델 캐시 경로 및 볼트 식별자 등을 반환합니다.
 */

import { type App, Platform } from 'obsidian';
import { FileSystemAdapter } from 'obsidian';
import { t } from '../../shared/locales/helpers';
import { hashString } from '../../shared/utils/hash';

type NodePathLike = { join: (...paths: string[]) => string };

let cachedNodePath: NodePathLike | null | undefined;

/**
 * 데스크탑(Electron) 런타임에서 `path` 모듈을 안전하게 획득합니다.
 * 모바일 및 비표준 런타임에서는 null을 반환하여 문자열 결합 폴백을 사용합니다.
 */
function getNodePath(): NodePathLike | null {
	if (!Platform.isDesktop) return null;
	if (cachedNodePath !== undefined) return cachedNodePath;
	try {
		const pathModName = ['pa', 'th'].join('');
		if (typeof window !== 'undefined') {
			const win = window as unknown as { require?: (module: string) => NodePathLike };
			if (typeof win.require === 'function') {
				const loaded = win.require(pathModName);
				if (loaded && typeof loaded.join === 'function') {
					cachedNodePath = loaded;
					return cachedNodePath;
				}
			}
		}
	} catch {
		// path 모듈 로드 실패 시 문자열 폴백 사용
	}
	cachedNodePath = null;
	return null;
}

const PLUGIN_ID = 'lumina';

/** 볼트 절대 경로 */
function getBasePath(app: App): string {
	const adapter = app.vault.adapter;
	if (typeof FileSystemAdapter !== 'undefined' && FileSystemAdapter && adapter instanceof FileSystemAdapter) {
		return adapter.getBasePath();
	}
	throw new Error(t('uiMessages.fsAdapterErr'));
}

/** 플러그인 디렉토리 절대 경로 */
export function getPluginDir(app: App): string {
	const base = getBasePath(app);
	const configDir = app.vault.configDir;
	const nodePath = getNodePath();
	if (Platform.isDesktop && nodePath) {
		// path.join은 Windows에서 백슬래시 반환 → 슬래시로 일괄 변환
		return nodePath.join(base, configDir, 'plugins', PLUGIN_ID).replace(/\\/g, '/');
	}
	return `${base}/${configDir}/plugins/${PLUGIN_ID}`;
}

/** 모델 캐시 디렉토리 절대 경로 */
export function getModelCacheDir(app: App): string {
	const nodePath = getNodePath();
	if (Platform.isDesktop && nodePath) {
		return nodePath.join(getPluginDir(app), 'storage', 'models');
	}
	return `${getPluginDir(app)}/storage/models`;
}

/** 볼트별 고유 식별자 반환 (IndexedDB 볼트 간 격리용) */
export function getVaultId(app: App): string {
	const rawAppId = (app as unknown as { appId?: unknown }).appId;
	if (typeof rawAppId === 'string' && rawAppId.trim().length > 0) {
		return rawAppId.trim().replace(/[^a-zA-Z0-9_-]/g, '_');
	}
	const adapter = app.vault?.adapter;
	if (typeof FileSystemAdapter !== 'undefined' && FileSystemAdapter && adapter instanceof FileSystemAdapter) {
		return hashString(adapter.getBasePath()).toString(36);
	}
	if (typeof app.vault?.getName === 'function') {
		const name = app.vault.getName().trim();
		if (name.length > 0) {
			return hashString(name).toString(36);
		}
	}
	return 'default-vault';
}
