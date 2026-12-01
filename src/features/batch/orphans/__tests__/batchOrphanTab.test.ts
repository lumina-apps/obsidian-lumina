import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { mount, unmount, flushSync } from 'svelte';
import { TFile, type App } from 'obsidian';
import type LuminaPlugin from '../../../../main';
import { DEFAULT_SETTINGS } from '../../../../core/settings/defaultSettings';
import { resetBatchStore } from '../../../../core/store/batchStore';
import { DEFAULT_ORPHAN_PREFERENCES } from '../../../../shared/utils/orphanUtils';
import {
	resetEntitlementState,
	setEntitlementState,
} from '../../../../core/store/entitlementStore';
import BatchOrphanTab from '../../ui/BatchOrphanTab.svelte';

function makeFile(path: string, size = 200): TFile {
	const name = path.split('/').pop() ?? path;
	const basename = name.replace(/\.md$/i, '');
	return Object.assign(new TFile(), {
		path,
		name,
		basename,
		extension: 'md',
		stat: { ctime: 0, mtime: 0, size },
	});
}

describe('BatchOrphanTab HITL 확인 다이얼로그 (ORP-10)', () => {
	let container: HTMLDivElement;

	beforeEach(() => {
		resetBatchStore();
		setEntitlementState({
			tier: 'pro',
			status: 'active',
			enabledFeatures: new Set(['batch-studio']),
		});
		container = document.createElement('div');
		document.body.appendChild(container);
	});

	afterEach(() => {
		container.remove();
		resetBatchStore();
		resetEntitlementState();
		vi.restoreAllMocks();
	});

	it('일괄 휴지통 이동 시 HITL 확인 바가 표시되며 취소하면 파일이 삭제되지 않고, 확인하면 휴지통으로 이동한다(ORP-10)', async () => {
		const orphanA = makeFile('Orphan/a.md', 150);
		const orphanB = makeFile('Orphan/b.md', 180);
		const fileMap: Record<string, TFile> = {
			[orphanA.path]: orphanA,
			[orphanB.path]: orphanB,
		};
		const contentMap: Record<string, string> = {
			[orphanA.path]: '고아 노트 A 본문입니다.',
			[orphanB.path]: '고아 노트 B 본문입니다.',
		};

		const trashFile = vi.fn(async (file: TFile) => {
			delete fileMap[file.path];
		});

		const mockApp = {
			vault: {
				configDir: '.obsidian',
				getMarkdownFiles: () => Object.values(fileMap),
				getAllLoadedFiles: () => Object.values(fileMap),
				getAbstractFileByPath: (p: string) => fileMap[p] ?? null,
				read: vi.fn(async (f: TFile) => contentMap[f.path] ?? ''),
				cachedRead: vi.fn(async (f: TFile) => contentMap[f.path] ?? ''),
				on: vi.fn(() => ({})),
				offref: vi.fn(),
			},
			metadataCache: {
				resolvedLinks: {},
				getFileCache: () => null,
				on: vi.fn(() => ({})),
				offref: vi.fn(),
			},
			fileManager: {
				trashFile,
			},
			workspace: {
				openLinkText: vi.fn(),
			},
		} as unknown as App;

		const settings = JSON.parse(JSON.stringify(DEFAULT_SETTINGS)) as typeof DEFAULT_SETTINGS;
		settings.orphanNotes = {
			...DEFAULT_ORPHAN_PREFERENCES,
			...settings.orphanNotes,
			gracePeriodDays: 0,
		};

		const mockPlugin = {
			app: mockApp,
			settings,
			saveSettings: vi.fn(async () => undefined),
		} as unknown as LuminaPlugin;

		const component = mount(BatchOrphanTab, {
			target: container,
			props: { plugin: mockPlugin },
		});

		// 초기 스캔 완료 대기
		await vi.waitFor(() => {
			flushSync();
			expect(container.querySelectorAll('.lumina-orphan-item')).toHaveLength(2);
		});

		// 첫 번째 고아 노트 체크박스 선택
		const firstCheckbox = container.querySelector(
			'.lumina-orphan-item input[type="checkbox"]',
		) as HTMLInputElement;
		expect(firstCheckbox).not.toBeNull();
		firstCheckbox.checked = true;
		firstCheckbox.dispatchEvent(new Event('change', { bubbles: true }));
		flushSync();

		// 일괄 휴지통 버튼 클릭 -> 즉시 삭제하지 않고 HITL 확인 행 노출
		const bulkTrashBtn = container.querySelector(
			'.lumina-orphan-bulk-bar .lumina-orphan-btn.is-danger',
		) as HTMLButtonElement;
		expect(bulkTrashBtn).not.toBeNull();
		expect(bulkTrashBtn.disabled).toBe(false);
		bulkTrashBtn.click();
		flushSync();

		expect(trashFile).not.toHaveBeenCalled();
		const confirmRow = container.querySelector('.lumina-orphan-confirm-row');
		expect(confirmRow).not.toBeNull();

		// 취소 클릭 -> 확인 행 닫히고 파일 변경 없음
		const cancelBtn = confirmRow?.querySelector('button:not(.mod-warning)') as HTMLButtonElement;
		expect(cancelBtn).not.toBeNull();
		cancelBtn.click();
		flushSync();

		expect(container.querySelector('.lumina-orphan-confirm-row')).toBeNull();
		expect(trashFile).not.toHaveBeenCalled();
		expect(fileMap[orphanA.path]).toBeDefined();

		// 다시 일괄 휴지통 버튼 클릭 후 확인 클릭 -> trashFile 호출됨
		const bulkTrashBtnAgain = container.querySelector(
			'.lumina-orphan-bulk-bar .lumina-orphan-btn.is-danger',
		) as HTMLButtonElement;
		bulkTrashBtnAgain.click();
		flushSync();

		const confirmBtn = container.querySelector(
			'.lumina-orphan-confirm-row button.mod-warning',
		) as HTMLButtonElement;
		expect(confirmBtn).not.toBeNull();
		confirmBtn.click();

		await vi.waitFor(() => {
			expect(trashFile).toHaveBeenCalledTimes(1);
			expect(trashFile).toHaveBeenCalledWith(orphanA);
		});

		await unmount(component);
	});
});
