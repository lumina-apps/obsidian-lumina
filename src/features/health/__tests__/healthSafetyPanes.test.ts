import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';
import { TFile, type App } from 'obsidian';
import type LuminaPlugin from '../../../main';
import { DEFAULT_SETTINGS } from '../../../core/settings/defaultSettings';
import { resetEntitlementState, setEntitlementState } from '../../../core/store/entitlementStore';
import { initProjectStore, setActiveProject } from '../../../core/store/projectStore';
import { t } from '../../../shared/locales/helpers';
import type { BatchHistoryEntry } from '../../../shared/types/batch.types';
import type { BrokenLinkIssue, DuplicateNotePair } from '../../../shared/types/health.types';
import { DEFAULT_PROJECT_ID } from '../../../shared/types/project.types';
import BatchHistoryPane from '../../../shared/ui/BatchHistoryPane.svelte';
import * as brokenLinkFixer from '../fixers/brokenLinkFixer';
import * as duplicateMergeFixer from '../fixers/duplicateMergeFixer';
import HealthBrokenLinksPane from '../ui/HealthBrokenLinksPane.svelte';
import HealthDuplicatesPane from '../ui/HealthDuplicatesPane.svelte';

function makeFile(path: string): TFile {
	const name = path.split('/').pop() ?? path;
	return Object.assign(new TFile(), {
		path,
		name,
		basename: name.replace(/\.md$/i, ''),
		extension: 'md',
		stat: { ctime: 0, mtime: 0, size: 100 },
	});
}

describe('Vault Health 안전장치 UI 회귀 테스트', () => {
	let container: HTMLDivElement;

	beforeEach(() => {
		setEntitlementState({
			tier: 'pro',
			status: 'active',
			enabledFeatures: new Set(['vault-health']),
		});
		initProjectStore(
			[
				{
					id: DEFAULT_PROJECT_ID,
					name: 'Default',
					ragIncludedPaths: [],
					ragExcludedPaths: [],
					historySubfolder: '',
					defaultProviderId: '',
					defaultModelId: '',
					systemPromptId: '',
					createdAt: 0,
				},
				{
					id: 'proj-2',
					name: 'Project 2',
					ragIncludedPaths: [],
					ragExcludedPaths: [],
					historySubfolder: '',
					defaultProviderId: '',
					defaultModelId: '',
					systemPromptId: '',
					createdAt: 0,
				},
			],
			DEFAULT_PROJECT_ID,
		);
		container = document.createElement('div');
		document.body.appendChild(container);
	});

	afterEach(() => {
		container.remove();
		resetEntitlementState();
		initProjectStore([], DEFAULT_PROJECT_ID);
		vi.restoreAllMocks();
	});

	it('HealthBrokenLinksPane: 저신뢰도(0.85 미만) 후보는 자동 선택하지 않고, 프로젝트 전환 시 일괄 수정 패널과 프리뷰를 초기화한다', async () => {
		const targetHigh = makeFile('Notes/Exact.md');
		const targetLow = makeFile('Notes/Maybe.md');
		const previewSpy = vi
			.spyOn(brokenLinkFixer, 'previewBrokenLinkFixes')
			.mockImplementation(async (_app, mappings) =>
				mappings.map((m, idx) => ({
					path: `Notes/src-${idx}.md`,
					beforeContent: '[[old]]',
					afterContent: '[[new]]',
					diffLines: [{ type: 'added', text: '[[new]]' }],
					replacedTargets: [m.targetLink],
				})),
			);

		const settings = JSON.parse(JSON.stringify(DEFAULT_SETTINGS)) as LuminaPlugin['settings'];
		const plugin = {
			app: {
				vault: {
					getMarkdownFiles: () => [targetHigh, targetLow],
					getAbstractFileByPath: (p: string) =>
						p === targetHigh.path ? targetHigh : p === targetLow.path ? targetLow : null,
				},
				workspace: {},
			} as unknown as App,
			settings,
		} as unknown as LuminaPlugin;

		const issues: BrokenLinkIssue[] = [
			{
				targetLink: 'HighMatch',
				sourcePaths: ['Notes/a.md'],
				count: 1,
				candidates: [
					{ path: targetHigh.path, basename: 'Exact', score: 0.9, reason: 'fuzzy-name' },
				],
			},
			{
				targetLink: 'LowMatch',
				sourcePaths: ['Notes/b.md'],
				count: 1,
				candidates: [
					{ path: targetLow.path, basename: 'Maybe', score: 0.6, reason: 'fuzzy-name' },
				],
			},
		];

		const comp = mount(HealthBrokenLinksPane, {
			target: container,
			props: { plugin, issues },
		});
		flushSync();

		const openBtn = Array.from(container.querySelectorAll('button')).find((b) =>
			b.textContent?.includes(t('vaultHealth.brokenLinkOpenFixBtn')),
		) as HTMLButtonElement;
		openBtn.click();
		await vi.waitFor(() => {
			flushSync();
			expect(container.querySelector('.lumina-health-fix-panel')).not.toBeNull();
			expect(previewSpy).toHaveBeenCalledTimes(1);
		});

		// 고신뢰도(0.9)만 자동 선택되고 저신뢰도(0.6)는 미선택('') 유지
		const passedMappings = previewSpy.mock.calls[0][1];
		expect(passedMappings).toHaveLength(1);
		expect(passedMappings[0].targetLink).toBe('HighMatch');

		// 프로젝트 전환 시 일괄 수정 패널이 닫히고 프리뷰가 초기화되어야 함
		setActiveProject('proj-2');
		flushSync();
		expect(container.querySelector('.lumina-health-fix-panel')).toBeNull();

		await unmount(comp);
	});

	it('HealthDuplicatesPane: AI 병합 초안 생성 중에는 정리 모드·보관 폴더·별칭 보존 옵션이 모두 비활성화된다', async () => {
		let resolveDraft!: (val: duplicateMergeFixer.DuplicateMergeProposal) => void;
		vi.spyOn(duplicateMergeFixer, 'proposeDuplicateMerge').mockImplementation(
			() =>
				new Promise((resolve) => {
					resolveDraft = resolve;
				}),
		);

		const pair: DuplicateNotePair = {
			id: 'pair-1',
			pathA: 'Notes/A.md',
			pathB: 'Notes/B.md',
			basenameA: 'A',
			basenameB: 'B',
			similarity: 0.94,
			sizeA: 300,
			sizeB: 280,
			mtimeA: 1000,
			mtimeB: 1000,
		};

		const settings = JSON.parse(JSON.stringify(DEFAULT_SETTINGS)) as LuminaPlugin['settings'];
		const plugin = {
			app: {
				vault: {
					getMarkdownFiles: () => [],
					getAllLoadedFiles: () => [],
					getAbstractFileByPath: () => null,
				},
				metadataCache: { resolvedLinks: {} },
				workspace: {},
			} as unknown as App,
			settings,
		} as unknown as LuminaPlugin;

		const comp = mount(HealthDuplicatesPane, {
			target: container,
			props: { plugin, ragAvailable: true, pairs: [pair] },
		});
		flushSync();

		const openMergeBtn = container.querySelector('.is-pro-action') as HTMLButtonElement;
		openMergeBtn.click();
		flushSync();

		const draftBtn = Array.from(container.querySelectorAll('button')).find((b) =>
			b.textContent?.includes(t('vaultHealth.mergeDraftBtn')),
		) as HTMLButtonElement;
		draftBtn.click();
		flushSync();

		const selects = Array.from(container.querySelectorAll<HTMLSelectElement>('.lumina-health-select'));
		const folderInput = container.querySelector<HTMLInputElement>('.lumina-folder-select__input');
		const aliasCheckbox = container.querySelector<HTMLInputElement>(
			'.lumina-health-checkbox-label input[type="checkbox"]',
		);

		expect(selects.every((s) => s.disabled)).toBe(true);
		expect(folderInput?.disabled).toBe(true);
		expect(aliasCheckbox?.disabled).toBe(true);

		resolveDraft({
			pairId: pair.id,
			keepPath: pair.pathA,
			archivePath: pair.pathB,
			archiveFolder: 'Archive/Duplicates',
			originalKeepContent: 'a',
			mergedContent: 'ab',
			diffLines: [{ type: 'added', text: 'ab' }],
			backlinkPaths: [],
			tokensUsed: 10,
		});
		await vi.waitFor(() => {
			flushSync();
			expect(container.querySelector('.lumina-health-merge-preview')).not.toBeNull();
		});

		await unmount(comp);
	});

	it('BatchHistoryPane: 비동기 롤백 진행 중에는 버튼이 잠기고 중복 호출되지 않는다', async () => {
		let releaseRollback!: (n: number) => void;
		const onRollback = vi.fn(
			() =>
				new Promise<number>((resolve) => {
					releaseRollback = resolve;
				}),
		);

		const history: BatchHistoryEntry[] = [
			{
				id: 'h-lock-1',
				timestamp: Date.now(),
				recipeId: 'autolink',
				appliedCount: 2,
				rolledBack: false,
				source: 'health',
				actionLabel: 'Fix 2 links',
				snapshots: [{ path: 'Notes/a.md', originalRawContent: 'orig' }],
			},
		];

		const comp = mount(BatchHistoryPane, {
			target: container,
			props: {
				history,
				getRecipeLabel: (id: string) => id,
				formatTimestamp: () => 'now',
				onRollback,
			},
		});
		flushSync();

		const rollbackBtn = container.querySelector('.lumina-batch-btn') as HTMLButtonElement;
		rollbackBtn.click();
		flushSync();

		const confirmBtn = container.querySelector('.lumina-batch-confirm-inline button.mod-warning') as HTMLButtonElement;
		confirmBtn.click();
		flushSync();

		expect(onRollback).toHaveBeenCalledTimes(1);
		const busyBtn = container.querySelector('.lumina-batch-btn') as HTMLButtonElement;
		expect(busyBtn.disabled).toBe(true);
		expect(busyBtn.textContent).toContain(t('batchStudio.history.rollingBackBtn'));

		releaseRollback(1);
		await vi.waitFor(() => {
			flushSync();
			expect((container.querySelector('.lumina-batch-btn') as HTMLButtonElement).disabled).toBe(false);
		});

		await unmount(comp);
	});
});
