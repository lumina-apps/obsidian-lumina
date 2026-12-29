import { describe, it, expect, vi, beforeEach } from 'vitest';
import type LuminaPlugin from '../../../main';
import { DEFAULT_SETTINGS } from '../../../core/settings/defaultSettings';
import * as settingsStoreModule from '../../../core/store/settingsStore';
import { debugLogger } from '../../../shared/debugLogger';
import { resolveVaultHealthPreferences, type StaleTaskFileItem } from '../../../shared/types/health.types';
import { DEFAULT_INBOX_ARCHIVE_FOLDER } from '../fixers/gardenerReportService';
import {
	buildInboxWatchRuleDraft,
	clampStaleTaskDays,
	computeAddedInboxFolder,
	computeRemovedInboxFolder,
	normalizeInboxFolderPath,
	persistVaultHealthPreferences,
	pruneSelectedInboxPaths,
} from '../staleTasksHelper';

function makeInboxItem(path: string): StaleTaskFileItem {
	const basename = (path.split('/').pop() ?? path).replace(/\.md$/i, '');
	return {
		path,
		basename,
		folder: path.includes('/') ? path.split('/')[0] : '',
		ageDays: 40,
		mtime: 0,
		pendingTaskCount: 0,
		taskLines: [],
		isInboxNote: true,
	};
}

describe('staleTasksHelper', () => {
	beforeEach(() => {
		vi.restoreAllMocks();
	});

	it('방치 기준 일수를 1~3650 범위 정수로 보정한다', () => {
		expect(clampStaleTaskDays(Number.NaN, 30)).toBe(30);
		expect(clampStaleTaskDays(Number.POSITIVE_INFINITY, 30)).toBe(30);
		expect(clampStaleTaskDays(0, 30)).toBe(1);
		expect(clampStaleTaskDays(-10, 30)).toBe(1);
		expect(clampStaleTaskDays(5000, 30)).toBe(3650);
		expect(clampStaleTaskDays(14.9, 30)).toBe(14);
	});

	it('인박스 폴더 경로를 정규화하고 중복 없이 추가/삭제한다', () => {
		expect(normalizeInboxFolderPath('  /Capture\\Quick/ ')).toBe('Capture/Quick');
		expect(normalizeInboxFolderPath(' /// ')).toBe('');

		const base = resolveVaultHealthPreferences({ staleTaskDays: 30, inboxFolders: ['Inbox'] });
		const emptyRes = computeAddedInboxFolder(base, ' / ');
		expect(emptyRes.added).toBe(false);
		expect(emptyRes.next).toBe(base);

		const dupRes = computeAddedInboxFolder(base, '\\Inbox/');
		expect(dupRes.added).toBe(false);

		const addedRes = computeAddedInboxFolder(base, 'Triage/Unsorted/');
		expect(addedRes.added).toBe(true);
		expect(addedRes.next.inboxFolders).toEqual(['Inbox', 'Triage/Unsorted']);

		const removed = computeRemovedInboxFolder(addedRes.next, 'Inbox');
		expect(removed.inboxFolders).toEqual(['Triage/Unsorted']);
	});

	it('설정을 정규화해 저장하고 실패 시 에러를 로깅한다', async () => {
		const settings = JSON.parse(JSON.stringify(DEFAULT_SETTINGS)) as typeof DEFAULT_SETTINGS;
		const saveSettings = vi.fn(async () => undefined);
		const syncSpy = vi.spyOn(settingsStoreModule, 'syncSettingsStore');
		const plugin = { settings, saveSettings } as unknown as LuminaPlugin;

		const resolved = await persistVaultHealthPreferences(plugin, {
			staleTaskDays: 21,
			inboxFolders: ['Inbox', 'Capture'],
			requiredFrontmatterKeys: [],
		});

		expect(resolved.staleTaskDays).toBe(21);
		expect(settings.vaultHealth).toEqual(resolved);
		expect(saveSettings).toHaveBeenCalledTimes(1);
		expect(syncSpy).toHaveBeenCalledWith(settings);

		const logSpy = vi.spyOn(debugLogger, 'logError').mockImplementation(() => undefined);
		const failingPlugin = {
			settings,
			saveSettings: vi.fn(async () => {
				throw new Error('save failed');
			}),
		} as unknown as LuminaPlugin;

		await persistVaultHealthPreferences(failingPlugin, resolved);
		expect(logSpy).toHaveBeenCalledWith('health', expect.any(Error));
	});

	it('부분 패치 저장 시 최신 설정의 다른 필드를 덮어쓰지 않고 보존한다', async () => {
		const settings = JSON.parse(JSON.stringify(DEFAULT_SETTINGS)) as typeof DEFAULT_SETTINGS;
		settings.vaultHealth = {
			staleTaskDays: 14,
			inboxFolders: ['Capture'],
			requiredFrontmatterKeys: ['tags', 'status'],
		};
		const saveSettings = vi.fn(async () => undefined);
		const plugin = { settings, saveSettings } as unknown as LuminaPlugin;

		const updated = await persistVaultHealthPreferences(plugin, { staleTaskDays: 60 });
		expect(updated).toEqual({
			staleTaskDays: 60,
			inboxFolders: ['Capture'],
			requiredFrontmatterKeys: ['tags', 'status'],
		});
		expect(settings.vaultHealth).toEqual(updated);
	});

	it('유효한 경로 집합 기준으로 선택 집합을 정리한다', () => {
		expect(pruneSelectedInboxPaths(new Set(), new Set(['a.md']))).toBeNull();
		expect(pruneSelectedInboxPaths(new Set(['a.md']), new Set(['a.md', 'b.md']))).toBeNull();

		const pruned = pruneSelectedInboxPaths(new Set(['a.md', 'gone.md']), new Set(['a.md']));
		expect(pruned).not.toBeNull();
		expect(Array.from(pruned ?? [])).toEqual(['a.md']);
	});

	it('자동감시 규칙 초안을 선택 항목 및 기본 폴더 폴백에 맞춰 생성한다', () => {
		const inboxA = makeInboxItem('Capture/Daily/a.md');
		const inboxB = makeInboxItem('Triage/b.md');

		const fromSelected = buildInboxWatchRuleDraft(
			new Set(['Triage/b.md']),
			[inboxA, inboxB],
			'Archive/Done',
		);
		expect(fromSelected.sourceFolder).toBe('Triage');
		expect(fromSelected.name).toBe('Triage -> Archive/Done');
		expect(fromSelected.moveAction?.fixedTargetFolder).toBe('Archive/Done');

		const fromFirstItem = buildInboxWatchRuleDraft(new Set(), [inboxA], '');
		expect(fromFirstItem.sourceFolder).toBe('Capture/Daily');
		expect(fromFirstItem.moveAction?.fixedTargetFolder).toBe(DEFAULT_INBOX_ARCHIVE_FOLDER);

		const fallbackRoot = buildInboxWatchRuleDraft(new Set(), [], '');
		expect(fallbackRoot.sourceFolder).toBe('Inbox');
		expect(fallbackRoot.moveAction?.fixedTargetFolder).toBe(DEFAULT_INBOX_ARCHIVE_FOLDER);
	});
});
