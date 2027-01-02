import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { flushSync, mount, tick, unmount } from 'svelte';
import { TFile, type App } from 'obsidian';
import type LuminaPlugin from '../../../main';
import { DEFAULT_SETTINGS } from '../../../core/settings/defaultSettings';
import { getBatchState, resetBatchStore } from '../../../core/store/batchStore';
import { resetEntitlementState, setEntitlementState } from '../../../core/store/entitlementStore';
import { getHealthState, openVaultHealthAt, resetHealthStore } from '../../../core/store/healthStore';
import { initProjectStore, setActiveProject } from '../../../core/store/projectStore';
import { t } from '../../../shared/locales/helpers';
import type { BatchHistoryEntry } from '../../../shared/types/batch.types';
import type {
	BrokenLinkIssue,
	DuplicateNotePair,
	TagFragmentGroup,
} from '../../../shared/types/health.types';
import { DEFAULT_PROJECT_ID } from '../../../shared/types/project.types';
import BatchHistoryPane from '../../../shared/ui/BatchHistoryPane.svelte';
import * as proUpgradeModal from '../../../shared/utils/proUpgradeModal';
import * as brokenLinkFixer from '../fixers/brokenLinkFixer';
import * as duplicateMergeFixer from '../fixers/duplicateMergeFixer';
import * as tagNormalizerFixer from '../fixers/tagNormalizerFixer';
import HealthBrokenLinksPane from '../ui/HealthBrokenLinksPane.svelte';
import HealthDuplicatesPane from '../ui/HealthDuplicatesPane.svelte';
import HealthTagHygienePane from '../ui/HealthTagHygienePane.svelte';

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
		resetHealthStore();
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
		resetHealthStore();
		resetEntitlementState();
		initProjectStore([], DEFAULT_PROJECT_ID);
		vi.restoreAllMocks();
	});

	it('HealthBrokenLinksPane: 일치율 85%+ 선택 버튼만 고신뢰도 후보를 체크하고, 일괄 수정 버튼은 선택 전 비활성화되며 검토 화면 전환·내부 편집·접이식 Diff·프로젝트 전환 초기화를 지원한다', async () => {
		const targetHigh = makeFile('Notes/Exact.md');
		const targetAlt = makeFile('Notes/ExactAlt.md');
		const targetLow = makeFile('Notes/Maybe.md');
		const previewSpy = vi
			.spyOn(brokenLinkFixer, 'previewBrokenLinkFixes')
			.mockImplementation(async (_app, mappings) =>
				mappings.map((m, idx) => ({
					path: `Notes/src-${idx}.md`,
					beforeContent: '[[old]]',
					afterContent: `[[${m.replacementPath}]]`,
					diffLines: [{ type: 'added', text: `[[${m.replacementPath}]]` }],
					replacedTargets: [m.targetLink],
				})),
			);

		const settings = JSON.parse(JSON.stringify(DEFAULT_SETTINGS)) as LuminaPlugin['settings'];
		const plugin = {
			app: {
				vault: {
					getMarkdownFiles: () => [targetHigh, targetAlt, targetLow],
					getAbstractFileByPath: (p: string) =>
						p === targetHigh.path
							? targetHigh
							: p === targetAlt.path
								? targetAlt
								: p === targetLow.path
									? targetLow
									: null,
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
					{ path: targetAlt.path, basename: 'ExactAlt', score: 0.86, reason: 'fuzzy-name' },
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

		// 모든 항목에 이미 후보가 있으면 RAG 재검색 버튼은 숨겨져야 함
		expect(container.querySelector('.lumina-health-rag-btn')).toBeNull();

		// 목록 화면의 정렬 및 대체 노트 <select>가 Obsidian 네이티브 dropdown 클래스를 유지해야 함
		const cardSelects = Array.from(
			container.querySelectorAll<HTMLSelectElement>('select.lumina-health-single-select'),
		);
		expect(cardSelects).toHaveLength(2);
		expect(cardSelects.every((s) => s.classList.contains('dropdown'))).toBe(true);
		const sortSelect = container.querySelector<HTMLSelectElement>('select.lumina-health-sort-select')!;
		expect(sortSelect).not.toBeNull();
		expect(sortSelect.classList.contains('dropdown')).toBe(true);

		// 아무것도 체크하지 않은 상태에서는 일괄 수정 버튼이 비활성화되어야 함
		const openBtn = container.querySelector<HTMLButtonElement>('.lumina-health-review-btn')!;
		expect(openBtn.disabled).toBe(true);

		// 일치율 85%+ 선택 버튼 클릭 시 고신뢰도(0.9)만 체크되고 저신뢰도(0.6)는 미선택 유지 (Pro에서는 자물쇠 숨김)
		const quickSelectBtn = container.querySelector<HTMLButtonElement>('.lumina-health-quick-select-btn')!;
		expect(quickSelectBtn.textContent).not.toContain('🔒');
		quickSelectBtn.click();
		flushSync();
		expect(openBtn.disabled).toBe(false);
		expect(openBtn.textContent).toContain('(1)');

		openBtn.click();
		await vi.waitFor(() => {
			flushSync();
			expect(container.querySelector('.lumina-health-fix-panel')).not.toBeNull();
			expect(previewSpy).toHaveBeenCalledTimes(1);
			expect(container.querySelector('.lumina-health-diff-file__toggle')).not.toBeNull();
		});

		// 패널 내 화면 전환 시 기존 깨진 링크 목록이 숨겨져야 함
		expect(container.querySelector('.lumina-health-list')).toBeNull();

		const passedMappings = previewSpy.mock.calls[0][1];
		expect(passedMappings).toHaveLength(1);
		expect(passedMappings[0].targetLink).toBe('HighMatch');

		// 상세 Diff는 기본 접힘 상태이며 클릭 시 펼쳐져야 함
		expect(container.querySelector('.lumina-health-diff-file__body')).toBeNull();
		const diffToggle = container.querySelector<HTMLButtonElement>('.lumina-health-diff-file__toggle')!;
		expect(diffToggle.getAttribute('aria-expanded')).toBe('false');
		diffToggle.click();
		flushSync();
		expect(diffToggle.getAttribute('aria-expanded')).toBe('true');
		expect(container.querySelector('.lumina-health-diff-file__body')).not.toBeNull();

		// 검토 화면 내부에서도 <select class="dropdown"> 변경 및 체크 해제가 즉시 반영되어야 함
		const reviewSelect = container.querySelector<HTMLSelectElement>('.lumina-health-review-select')!;
		expect(reviewSelect.classList.contains('dropdown')).toBe(true);
		reviewSelect.value = targetAlt.path;
		reviewSelect.dispatchEvent(new Event('change', { bubbles: true }));
		await vi.waitFor(() => {
			flushSync();
			expect(previewSpy).toHaveBeenCalledTimes(2);
		});
		expect(previewSpy.mock.calls[1][1][0].replacementPath).toBe(targetAlt.path);

		const reviewCheckbox = container.querySelector<HTMLInputElement>('.lumina-health-review-checkbox')!;
		reviewCheckbox.click();
		await vi.waitFor(() => {
			flushSync();
			const applyBtn = container.querySelector<HTMLButtonElement>('.lumina-health-fix-panel .lumina-health-pro-btn')!;
			expect(applyBtn.disabled).toBe(true);
		});

		// 프로젝트 전환 시 검토 화면이 닫히고 목록 화면으로 초기화되어야 함
		setActiveProject('proj-2');
		flushSync();
		expect(container.querySelector('.lumina-health-fix-panel')).toBeNull();
		expect(container.querySelector('.lumina-health-list')).not.toBeNull();

		await unmount(comp);
	});

	it('HealthBrokenLinksPane: Free 상태에서는 일치율 85%+ 선택 버튼에 자물쇠가 표시되고 클릭 시 Pro 업그레이드를 요청한다', async () => {
		setEntitlementState({
			tier: 'free',
			status: 'inactive',
			enabledFeatures: new Set(),
		});
		const upgradeSpy = vi.spyOn(proUpgradeModal, 'requestProUpgrade').mockImplementation(() => {});
		const targetHigh = makeFile('Notes/Exact.md');
		const settings = JSON.parse(JSON.stringify(DEFAULT_SETTINGS)) as LuminaPlugin['settings'];
		const plugin = {
			app: {
				vault: {
					getMarkdownFiles: () => [targetHigh],
					getAbstractFileByPath: (p: string) => (p === targetHigh.path ? targetHigh : null),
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
		];

		const comp = mount(HealthBrokenLinksPane, {
			target: container,
			props: { plugin, issues },
		});
		flushSync();

		const quickSelectBtn = container.querySelector<HTMLButtonElement>('.lumina-health-quick-select-btn')!;
		expect(quickSelectBtn).not.toBeNull();
		expect(quickSelectBtn.textContent).toContain('🔒');
		expect(quickSelectBtn.title).toBe(t('vaultHealth.proLockedReason'));

		quickSelectBtn.click();
		flushSync();
		expect(upgradeSpy).toHaveBeenCalledTimes(1);
		const checkbox = container.querySelector<HTMLInputElement>('.lumina-health-item-checkbox')!;
		expect(checkbox.checked).toBe(false);

		await unmount(comp);
	});

	it('HealthBrokenLinksPane: 일치율 85%+ 선택 버튼은 재클릭 시 85%+ 항목만 체크 해제하는 토글로 동작하며 수동 체크된 저신뢰도 항목을 유지한다', async () => {
		const targetHighA = makeFile('Notes/HighA.md');
		const targetHighB = makeFile('Notes/HighB.md');
		const targetLow = makeFile('Notes/Low.md');
		const settings = JSON.parse(JSON.stringify(DEFAULT_SETTINGS)) as LuminaPlugin['settings'];
		const plugin = {
			app: {
				vault: {
					getMarkdownFiles: () => [targetHighA, targetHighB, targetLow],
					getAbstractFileByPath: (p: string) =>
						p === targetHighA.path
							? targetHighA
							: p === targetHighB.path
								? targetHighB
								: p === targetLow.path
									? targetLow
									: null,
				},
				workspace: {},
			} as unknown as App,
			settings,
		} as unknown as LuminaPlugin;

		const issues: BrokenLinkIssue[] = [
			{
				targetLink: 'HighA',
				sourcePaths: ['Notes/a.md'],
				count: 3,
				candidates: [{ path: targetHighA.path, basename: 'HighA', score: 0.92, reason: 'fuzzy-name' }],
			},
			{
				targetLink: 'HighB',
				sourcePaths: ['Notes/b.md'],
				count: 2,
				candidates: [{ path: targetHighB.path, basename: 'HighB', score: 0.85, reason: 'fuzzy-name' }],
			},
			{
				targetLink: 'LowC',
				sourcePaths: ['Notes/c.md'],
				count: 1,
				candidates: [{ path: targetLow.path, basename: 'Low', score: 0.62, reason: 'fuzzy-name' }],
			},
		];

		const comp = mount(HealthBrokenLinksPane, {
			target: container,
			props: { plugin, issues },
		});
		flushSync();

		const quickSelectBtn = container.querySelector<HTMLButtonElement>('.lumina-health-quick-select-btn')!;
		const getCheckboxes = () =>
			Array.from(container.querySelectorAll<HTMLInputElement>('.lumina-health-item-checkbox'));

		// 초기 상태: 비활성 + 선택 라벨
		expect(quickSelectBtn.classList.contains('is-active')).toBe(false);
		expect(quickSelectBtn.getAttribute('aria-pressed')).toBe('false');
		expect(quickSelectBtn.textContent).toContain(
			t('vaultHealth.brokenLinkSelectHighConfidenceBtn', { count: 2 }),
		);

		// 저신뢰도 항목(LowC)을 수동 체크한 뒤 85%+ 버튼 클릭 → 기존 수동 체크 유지 + 85%+ 일괄 체크
		getCheckboxes()[2].click();
		flushSync();
		expect(getCheckboxes().map((cb) => cb.checked)).toEqual([false, false, true]);

		quickSelectBtn.click();
		flushSync();
		expect(getCheckboxes().map((cb) => cb.checked)).toEqual([true, true, true]);
		expect(quickSelectBtn.classList.contains('is-active')).toBe(true);
		expect(quickSelectBtn.getAttribute('aria-pressed')).toBe('true');
		expect(quickSelectBtn.textContent).toContain(
			t('vaultHealth.brokenLinkDeselectHighConfidenceBtn', { count: 2 }),
		);

		// 85%+ 항목 중 1개를 수동 해제하면 버튼이 비활성(재선택 가능) 상태로 전환
		getCheckboxes()[0].click();
		flushSync();
		expect(getCheckboxes().map((cb) => cb.checked)).toEqual([false, true, true]);
		expect(quickSelectBtn.classList.contains('is-active')).toBe(false);
		expect(quickSelectBtn.getAttribute('aria-pressed')).toBe('false');

		// 다시 클릭하면 누락된 85%+ 항목이 채워지며 활성 상태로 복귀
		quickSelectBtn.click();
		flushSync();
		expect(getCheckboxes().map((cb) => cb.checked)).toEqual([true, true, true]);
		expect(quickSelectBtn.classList.contains('is-active')).toBe(true);

		// 모든 85%+ 항목이 체크된 상태에서 재클릭하면 85%+ 항목만 해제되고 수동 체크한 LowC는 유지
		quickSelectBtn.click();
		flushSync();
		expect(getCheckboxes().map((cb) => cb.checked)).toEqual([false, false, true]);
		expect(quickSelectBtn.classList.contains('is-active')).toBe(false);
		expect(quickSelectBtn.getAttribute('aria-pressed')).toBe('false');
		expect(quickSelectBtn.textContent).toContain(
			t('vaultHealth.brokenLinkSelectHighConfidenceBtn', { count: 2 }),
		);

		await unmount(comp);
	});

	it('HealthBrokenLinksPane: RAG로 후보 다시 검색 버튼은 후보가 없는 항목이 있을 때만 노출되고, 해당 항목만 검색하며 체크 상태나 화면 모드를 건드리지 않는다', async () => {
		const targetExisting = makeFile('Notes/Existing.md');
		const targetRag = makeFile('Notes/SemanticMatch.md');
		const ragSpy = vi
			.spyOn(brokenLinkFixer, 'findRagCandidatesForBrokenLinksBatch')
			.mockResolvedValue({
				GhostLink: [
					{ path: targetRag.path, basename: 'SemanticMatch', score: 0.91, reason: 'rag' },
				],
			});

		const settings = JSON.parse(JSON.stringify(DEFAULT_SETTINGS)) as LuminaPlugin['settings'];
		const plugin = {
			app: {
				vault: {
					getMarkdownFiles: () => [targetExisting, targetRag],
					getAbstractFileByPath: (p: string) =>
						p === targetExisting.path
							? targetExisting
							: p === targetRag.path
								? targetRag
								: null,
				},
				workspace: {},
			} as unknown as App,
			settings,
		} as unknown as LuminaPlugin;

		const issues: BrokenLinkIssue[] = [
			{
				targetLink: 'AlreadyMatched',
				sourcePaths: ['Notes/a.md'],
				count: 1,
				candidates: [
					{ path: targetExisting.path, basename: 'Existing', score: 0.92, reason: 'fuzzy-name' },
				],
			},
			{
				targetLink: 'GhostLink',
				sourcePaths: ['Notes/b.md'],
				count: 1,
				candidates: [],
			},
		];

		const comp = mount(HealthBrokenLinksPane, {
			target: container,
			props: { plugin, issues },
		});
		flushSync();

		const ragBtn = container.querySelector<HTMLButtonElement>('.lumina-health-rag-btn')!;
		expect(ragBtn).not.toBeNull();
		expect(ragBtn.textContent).toContain(t('vaultHealth.proBrokenLinkBtn', { count: 1 }));
		ragBtn.click();
		await vi.waitFor(() => {
			flushSync();
			expect(ragSpy).toHaveBeenCalledTimes(1);
			expect(container.querySelector('.lumina-health-rag-badge')).not.toBeNull();
		});

		// 후보가 없는 GhostLink만 RAG 검색 대상으로 전달되어야 함
		expect(ragSpy.mock.calls[0][2]).toHaveLength(1);
		expect(ragSpy.mock.calls[0][2][0].targetLink).toBe('GhostLink');

		// 목록 화면 유지 + 자동 체크하지 않음 + 실행 후 완료 배지와 되돌리기 버튼 표시
		expect(container.querySelector('.lumina-health-fix-panel')).toBeNull();
		expect(container.querySelector('.lumina-health-list')).not.toBeNull();
		const checkboxes = Array.from(container.querySelectorAll<HTMLInputElement>('.lumina-health-item-checkbox'));
		expect(checkboxes.every((cb) => !cb.checked)).toBe(true);
		expect(container.querySelector('.lumina-health-rag-status')?.textContent).toContain(
			t('vaultHealth.brokenLinkRagAddedStatus', { count: 1 }),
		);

		// RAG로 채워진 항목을 체크했다가 'RAG 결과 지우기'를 누르면 후보·체크 모두 초기화되고 검색 버튼이 복원되어야 함
		checkboxes[1].click();
		flushSync();
		expect(container.querySelector('.lumina-health-review-btn')?.textContent).toContain('(1)');

		const resetBtn = container.querySelector<HTMLButtonElement>('.lumina-health-rag-reset-btn')!;
		expect(resetBtn).not.toBeNull();
		resetBtn.click();
		flushSync();

		expect(container.querySelector('.lumina-health-rag-badge')).toBeNull();
		expect(container.querySelector('.lumina-health-rag-status')).toBeNull();
		expect(container.querySelector('.lumina-health-rag-btn')?.textContent).toContain(
			t('vaultHealth.proBrokenLinkBtn', { count: 1 }),
		);
		expect((container.querySelector('.lumina-health-review-btn') as HTMLButtonElement).disabled).toBe(true);

		await unmount(comp);
	});

	it('HealthBrokenLinksPane: 정렬 드롭다운으로 참조 많은 순·후보 없는 항목 먼저·일치율 높은 순·이름순 정렬이 정확히 동작한다', async () => {
		const targetA = makeFile('Notes/Alpha.md');
		const targetB = makeFile('Notes/Beta.md');
		const settings = JSON.parse(JSON.stringify(DEFAULT_SETTINGS)) as LuminaPlugin['settings'];
		const plugin = {
			app: {
				vault: {
					getMarkdownFiles: () => [targetA, targetB],
					getAbstractFileByPath: (p: string) =>
						p === targetA.path ? targetA : p === targetB.path ? targetB : null,
				},
				workspace: {},
			} as unknown as App,
			settings,
		} as unknown as LuminaPlugin;

		const issues: BrokenLinkIssue[] = [
			{
				targetLink: 'Zebra',
				sourcePaths: ['Notes/1.md', 'Notes/2.md', 'Notes/3.md'],
				count: 3,
				candidates: [
					{ path: targetA.path, basename: 'Alpha', score: 0.65, reason: 'fuzzy-name' },
				],
			},
			{
				targetLink: 'Alpha',
				sourcePaths: ['Notes/1.md'],
				count: 1,
				candidates: [
					{ path: targetB.path, basename: 'Beta', score: 0.95, reason: 'fuzzy-name' },
				],
			},
			{
				targetLink: 'MiddleMissing',
				sourcePaths: ['Notes/1.md', 'Notes/2.md'],
				count: 2,
				candidates: [],
			},
		];

		const comp = mount(HealthBrokenLinksPane, {
			target: container,
			props: { plugin, issues },
		});
		flushSync();

		const getDisplayedTargets = () =>
			Array.from(container.querySelectorAll('.lumina-health-broken-target')).map((el) =>
				el.textContent?.trim(),
			);

		// 기본값: 참조 많은 순 (3 -> 2 -> 1)
		expect(getDisplayedTargets()).toEqual(['[[Zebra]]', '[[MiddleMissing]]', '[[Alpha]]']);

		const sortSelect = container.querySelector<HTMLSelectElement>('.lumina-health-sort-select')!;

		// 후보 없는 항목 먼저
		sortSelect.value = 'no-candidates-first';
		sortSelect.dispatchEvent(new Event('change', { bubbles: true }));
		flushSync();
		expect(getDisplayedTargets()).toEqual(['[[MiddleMissing]]', '[[Zebra]]', '[[Alpha]]']);

		// 일치율 높은 순 (0.95 -> 0.65 -> 후보 없음)
		sortSelect.value = 'score-desc';
		sortSelect.dispatchEvent(new Event('change', { bubbles: true }));
		flushSync();
		expect(getDisplayedTargets()).toEqual(['[[Alpha]]', '[[Zebra]]', '[[MiddleMissing]]']);

		// 이름순
		sortSelect.value = 'name-asc';
		sortSelect.dispatchEvent(new Event('change', { bubbles: true }));
		flushSync();
		expect(getDisplayedTargets()).toEqual(['[[Alpha]]', '[[MiddleMissing]]', '[[Zebra]]']);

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

		expect(selects).toHaveLength(3);
		expect(selects.every((s) => s.classList.contains('dropdown'))).toBe(true);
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

	it('HealthDuplicatesPane: 초안 생성 후 링크 표시명 유지 체크박스를 토글해도 초안이 유지되고 적용 시 최신 옵션이 반영된다', async () => {
		vi.spyOn(duplicateMergeFixer, 'proposeDuplicateMerge').mockResolvedValue({
			pairId: 'pair-alias',
			keepPath: 'Notes/A.md',
			archivePath: 'Notes/B.md',
			archiveFolder: 'Archive/Duplicates',
			originalKeepContent: 'a',
			mergedContent: 'ab',
			diffLines: [{ type: 'added', text: 'ab' }],
			backlinkPaths: ['Notes/Ref.md'],
			tokensUsed: 15,
			cleanupMode: 'archive',
			preserveContextAlias: false,
		});
		const applySpy = vi.spyOn(duplicateMergeFixer, 'applyDuplicateMerge').mockResolvedValue({
			keepPath: 'Notes/A.md',
			movedToPath: 'Archive/Duplicates/B.md',
			trashed: false,
			migratedBacklinks: 1,
			preservedBacklinks: 0,
			skippedStaleBacklinks: [],
			snapshots: [],
		});

		const pair: DuplicateNotePair = {
			id: 'pair-alias',
			pathA: 'Notes/A.md',
			pathB: 'Notes/B.md',
			basenameA: 'A',
			basenameB: 'B',
			similarity: 0.95,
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

		// 병합 패널을 열기 전에도 상단 체크박스 아래에 일반 설명이 표시되어야 함
		expect(container.querySelector('.lumina-health-checkbox-hint')?.textContent?.trim()).toBe(
			t('vaultHealth.mergePreserveAliasGenericHint'),
		);

		(container.querySelector('.is-pro-action') as HTMLButtonElement).click();
		flushSync();

		// 병합 패널을 열면 상단 체크박스 아래 설명이 해당 쌍의 실제 노트 이름과 [[A|B]] 예시로 전환됨
		const aliasHint = container.querySelector('.lumina-health-checkbox-hint');
		expect(aliasHint?.textContent).toContain('"B"');
		expect(aliasHint?.textContent).toContain('"A"');
		expect(aliasHint?.textContent).toContain('[[A|B]]');

		const draftBtn = Array.from(container.querySelectorAll('button')).find((b) =>
			b.textContent?.includes(t('vaultHealth.mergeDraftBtn')),
		) as HTMLButtonElement;
		draftBtn.click();
		await vi.waitFor(() => {
			flushSync();
			expect(container.querySelector('.lumina-health-merge-preview')).not.toBeNull();
		});

		// 체크박스 토글 후에도 초안 미리보기가 사라지지 않아야 함
		const aliasCheckbox = container.querySelector<HTMLInputElement>(
			'.lumina-health-checkbox-label input[type="checkbox"]',
		)!;
		expect(aliasCheckbox.checked).toBe(false);
		aliasCheckbox.click();
		flushSync();

		expect(aliasCheckbox.checked).toBe(true);
		expect(container.querySelector('.lumina-health-merge-preview')).not.toBeNull();

		// 적용 버튼 클릭 시 갱신된 preserveContextAlias: true가 전달되어야 함
		const applyBtn = Array.from(container.querySelectorAll('button')).find((b) =>
			b.textContent?.includes(t('vaultHealth.mergeApplyBtn')),
		) as HTMLButtonElement;
		applyBtn.click();
		await vi.waitFor(() => {
			expect(applySpy).toHaveBeenCalledTimes(1);
		});
		expect(applySpy.mock.calls[0][1].preserveContextAlias).toBe(true);

		await unmount(comp);
	});

	it('HealthDuplicatesPane: 상단 공통 바에서 고른 모델·옵션이 다른 쌍을 열어도 유지되고 초안 생성에 전달된다', async () => {
		const proposeSpy = vi.spyOn(duplicateMergeFixer, 'proposeDuplicateMerge').mockResolvedValue({
			pairId: 'pair-2',
			keepPath: 'Notes/C.md',
			archivePath: 'Notes/D.md',
			archiveFolder: 'Archive/Duplicates',
			originalKeepContent: 'c',
			mergedContent: 'cd',
			diffLines: [{ type: 'added', text: 'cd' }],
			backlinkPaths: [],
			tokensUsed: 10,
		});

		const pairs: DuplicateNotePair[] = [
			{
				id: 'pair-1',
				pathA: 'Notes/A.md',
				pathB: 'Notes/B.md',
				basenameA: 'A',
				basenameB: 'B',
				similarity: 0.96,
				sizeA: 300,
				sizeB: 280,
				mtimeA: 1000,
				mtimeB: 1000,
			},
			{
				id: 'pair-2',
				pathA: 'Notes/C.md',
				pathB: 'Notes/D.md',
				basenameA: 'C',
				basenameB: 'D',
				similarity: 0.91,
				sizeA: 320,
				sizeB: 290,
				mtimeA: 1000,
				mtimeB: 1000,
			},
		];

		const settings = JSON.parse(JSON.stringify(DEFAULT_SETTINGS)) as LuminaPlugin['settings'];
		settings.connections.providers = [
			{
				id: 'openai-1',
				type: 'openai',
				credential: 'sk-test',
				baseUrl: '',
				isVerified: true,
				availableModels: ['gpt-4.1-mini', 'gpt-4.1'],
			},
		];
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
			props: { plugin, ragAvailable: true, pairs },
		});
		flushSync();

		// 상단 공통 바의 접이식 토글 버튼이 aria-expanded와 요약을 정상 반영하는지 확인
		const toggleBtn = container.querySelector<HTMLButtonElement>('.lumina-health-dup-bar__toggle')!;
		expect(toggleBtn).not.toBeNull();
		expect(toggleBtn.getAttribute('aria-expanded')).toBe('false');
		expect(container.querySelector('.lumina-health-dup-bar')?.classList.contains('is-expanded')).toBe(
			false,
		);
		toggleBtn.click();
		flushSync();
		expect(toggleBtn.getAttribute('aria-expanded')).toBe('true');
		expect(container.querySelector('.lumina-health-dup-bar')?.classList.contains('is-expanded')).toBe(
			true,
		);

		// 상단 공통 바에서 모델 선택 및 링크 글자 유지 체크
		const modelSelect = container.querySelector<HTMLSelectElement>(
			'select[data-duplicate-model-select="true"]',
		)!;
		expect(modelSelect).not.toBeNull();
		modelSelect.value = 'openai-1::gpt-4.1';
		modelSelect.dispatchEvent(new Event('change', { bubbles: true }));
		flushSync();
		expect(container.querySelector('.lumina-health-dup-bar__summary')?.textContent).toContain(
			'gpt-4.1',
		);

		const aliasCheckbox = container.querySelector<HTMLInputElement>(
			'.lumina-health-checkbox-label input[type="checkbox"]',
		)!;
		aliasCheckbox.click();
		flushSync();

		// 첫 번째 쌍을 열었다가 두 번째 쌍을 열어도 공통 옵션이 유지되고 초안 생성에 전달되어야 함
		const openBtns = Array.from(container.querySelectorAll<HTMLButtonElement>('.is-pro-action'));
		openBtns[0].click();
		flushSync();
		openBtns[1].click();
		flushSync();

		const draftBtn = Array.from(container.querySelectorAll('button')).find((b) =>
			b.textContent?.includes(t('vaultHealth.mergeDraftBtn')),
		) as HTMLButtonElement;
		draftBtn.click();
		await vi.waitFor(() => {
			expect(proposeSpy).toHaveBeenCalledTimes(1);
		});
		expect(proposeSpy.mock.calls[0][3].providerId).toBe('openai-1');
		expect(proposeSpy.mock.calls[0][3].modelId).toBe('gpt-4.1');
		expect(proposeSpy.mock.calls[0][3].preserveContextAlias).toBe(true);

		await unmount(comp);
	});

	it('HealthDuplicatesPane: 병합 버튼의 활성 토글 상태가 표시되고, 패널을 닫거나 다른 쌍으로 이동해도 쌍별 초안과 배지가 유지된다', async () => {
		vi.spyOn(duplicateMergeFixer, 'proposeDuplicateMerge')
			.mockResolvedValueOnce({
				pairId: 'pair-1',
				keepPath: 'Notes/A.md',
				archivePath: 'Notes/B.md',
				archiveFolder: 'Archive/Duplicates',
				originalKeepContent: 'a',
				mergedContent: 'merged-pair-1',
				diffLines: [{ type: 'added', text: 'merged-pair-1' }],
				backlinkPaths: [],
				tokensUsed: 10,
			})
			.mockResolvedValueOnce({
				pairId: 'pair-2',
				keepPath: 'Notes/C.md',
				archivePath: 'Notes/D.md',
				archiveFolder: 'Archive/Duplicates',
				originalKeepContent: 'c',
				mergedContent: 'merged-pair-2',
				diffLines: [{ type: 'added', text: 'merged-pair-2' }],
				backlinkPaths: [],
				tokensUsed: 10,
			});

		const pairs: DuplicateNotePair[] = [
			{
				id: 'pair-1',
				pathA: 'Notes/A.md',
				pathB: 'Notes/B.md',
				basenameA: 'A',
				basenameB: 'B',
				similarity: 0.96,
				sizeA: 300,
				sizeB: 280,
				mtimeA: 1000,
				mtimeB: 1000,
			},
			{
				id: 'pair-2',
				pathA: 'Notes/C.md',
				pathB: 'Notes/D.md',
				basenameA: 'C',
				basenameB: 'D',
				similarity: 0.91,
				sizeA: 320,
				sizeB: 290,
				mtimeA: 1000,
				mtimeB: 1000,
			},
		];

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
			props: { plugin, ragAvailable: true, pairs },
		});
		flushSync();

		const openBtns = Array.from(container.querySelectorAll<HTMLButtonElement>('.is-pro-action'));
		expect(openBtns[0].classList.contains('is-active')).toBe(false);
		expect(openBtns[0].getAttribute('aria-expanded')).toBe('false');

		// 첫 번째 쌍 열기 → 버튼 활성 상태 확인 → 초안 생성
		openBtns[0].click();
		flushSync();
		expect(openBtns[0].classList.contains('is-active')).toBe(true);
		expect(openBtns[0].getAttribute('aria-expanded')).toBe('true');

		const draftBtn1 = Array.from(container.querySelectorAll('button')).find((b) =>
			b.textContent?.includes(t('vaultHealth.mergeDraftBtn')),
		) as HTMLButtonElement;
		draftBtn1.click();
		await vi.waitFor(() => {
			flushSync();
			expect(container.textContent).toContain('merged-pair-1');
		});

		// 첫 번째 쌍 버튼 재클릭으로 닫아도 초안 배지가 남고, 다시 열면 초안이 그대로 복원됨
		openBtns[0].click();
		flushSync();
		expect(openBtns[0].classList.contains('is-active')).toBe(false);
		expect(openBtns[0].getAttribute('aria-expanded')).toBe('false');
		expect(container.querySelector('.lumina-health-draft-badge')?.textContent?.trim()).toBe(
			t('vaultHealth.mergeDraftSavedBadge'),
		);

		// 두 번째 쌍 열고 초안 생성
		openBtns[1].click();
		flushSync();
		expect(openBtns[1].classList.contains('is-active')).toBe(true);
		const draftBtn2 = Array.from(container.querySelectorAll('button')).find((b) =>
			b.textContent?.includes(t('vaultHealth.mergeDraftBtn')),
		) as HTMLButtonElement;
		draftBtn2.click();
		await vi.waitFor(() => {
			flushSync();
			expect(container.textContent).toContain('merged-pair-2');
		});

		// 다시 첫 번째 쌍을 열면 첫 번째 쌍 초안이 그대로 유지되어 있어야 함
		openBtns[0].click();
		flushSync();
		expect(openBtns[0].classList.contains('is-active')).toBe(true);
		expect(openBtns[1].classList.contains('is-active')).toBe(false);
		expect(container.textContent).toContain('merged-pair-1');

		// 하단 '취소' 버튼은 1차 클릭 시 2단계 확인 상태('초안 삭제 확인')로 전환되고, 2차 클릭 시 첫 번째 쌍 초안만 폐기·닫힘 처리됨
		const footerCancelBtn = container.querySelector<HTMLButtonElement>(
			'.lumina-health-merge-footer button:not(.mod-cta)',
		)!;
		footerCancelBtn.click();
		flushSync();
		expect(footerCancelBtn.classList.contains('is-confirming')).toBe(true);
		expect(footerCancelBtn.textContent?.trim()).toBe(t('vaultHealth.mergeDiscardConfirmBtn'));
		expect(openBtns[0].classList.contains('is-active')).toBe(true);

		footerCancelBtn.click();
		flushSync();
		expect(openBtns[0].classList.contains('is-active')).toBe(false);
		expect(container.querySelectorAll('.lumina-health-draft-badge')).toHaveLength(1);

		await unmount(comp);
	});

	it('HealthDuplicatesPane: 동명 중복 노트의 자동 유지 백링크(replacedCount=0)는 (0) 대신 자동 유지 안내·태그로 표시된다', async () => {
		vi.spyOn(duplicateMergeFixer, 'proposeDuplicateMerge').mockResolvedValue({
			pairId: 'pair-same-name',
			keepPath: 'Shared.md',
			archivePath: 'Sub/Shared.md',
			archiveFolder: 'Archive/Duplicates',
			originalKeepContent: 'keep',
			mergedContent: 'merged',
			diffLines: [{ type: 'added', text: 'merged' }],
			backlinkPaths: ['Ref1.md', 'Ref2.md'],
			affectedBacklinks: [
				{
					path: 'Ref1.md',
					isCanvas: false,
					replacedCount: 0,
					hasEmbed: false,
					lostSubpaths: [],
					staleCacheSkipped: false,
				},
				{
					path: 'Ref2.md',
					isCanvas: false,
					replacedCount: 0,
					hasEmbed: false,
					lostSubpaths: [],
					staleCacheSkipped: false,
				},
			],
			tokensUsed: 12,
		});

		const pair: DuplicateNotePair = {
			id: 'pair-same-name',
			pathA: 'Shared.md',
			pathB: 'Sub/Shared.md',
			basenameA: 'Shared',
			basenameB: 'Shared',
			similarity: 0.99,
			sizeA: 100,
			sizeB: 100,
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

		(container.querySelector('.is-pro-action') as HTMLButtonElement).click();
		flushSync();

		const draftBtn = Array.from(container.querySelectorAll('button')).find((b) =>
			b.textContent?.includes(t('vaultHealth.mergeDraftBtn')),
		) as HTMLButtonElement;
		draftBtn.click();
		await vi.waitFor(() => {
			flushSync();
			expect(container.querySelector('.lumina-health-merge-preview')).not.toBeNull();
		});

		expect(container.querySelector('.lumina-health-backlink-hint')?.textContent?.trim()).toBe(
			t('vaultHealth.mergeBacklinksAutoKeptNotice', { count: 2 }),
		);
		const affectedPaths = Array.from(
			container.querySelectorAll('.lumina-health-affected-path'),
		).map((el) => el.textContent?.trim() ?? '');
		expect(affectedPaths[0]).toContain(t('vaultHealth.mergeBacklinkAutoKeptTag'));
		expect(affectedPaths[0]).not.toContain('(0)');

		await unmount(comp);
	});

	it('HealthDuplicatesPane: 초안 생성 중 패널을 닫거나 다른 쌍을 열어도 생성은 계속되고 완료 시 해당 쌍에 초안 있음 배지와 초안이 저장된다', async () => {
		let resolvePair1Draft!: (val: duplicateMergeFixer.DuplicateMergeProposal) => void;
		let capturedSignal: AbortSignal | undefined;
		vi.spyOn(duplicateMergeFixer, 'proposeDuplicateMerge').mockImplementation((_app, _plugin, _pair, opts) => {
			capturedSignal = opts.signal;
			return new Promise((resolve) => {
				resolvePair1Draft = resolve;
			});
		});

		const pairs: DuplicateNotePair[] = [
			{
				id: 'pair-1',
				pathA: 'Notes/A.md',
				pathB: 'Notes/B.md',
				basenameA: 'A',
				basenameB: 'B',
				similarity: 0.96,
				sizeA: 300,
				sizeB: 280,
				mtimeA: 1000,
				mtimeB: 1000,
			},
			{
				id: 'pair-2',
				pathA: 'Notes/C.md',
				pathB: 'Notes/D.md',
				basenameA: 'C',
				basenameB: 'D',
				similarity: 0.91,
				sizeA: 320,
				sizeB: 290,
				mtimeA: 1000,
				mtimeB: 1000,
			},
		];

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
			props: { plugin, ragAvailable: true, pairs },
		});
		flushSync();

		const openBtns = Array.from(container.querySelectorAll<HTMLButtonElement>('.is-pro-action'));
		openBtns[0].click();
		flushSync();

		const draftBtn1 = Array.from(container.querySelectorAll('button')).find((b) =>
			b.textContent?.includes(t('vaultHealth.mergeDraftBtn')),
		) as HTMLButtonElement;
		draftBtn1.click();
		flushSync();

		// 생성 시작 후 첫 번째 패널을 닫아도 abort되지 않고 생성 중 배지가 유지됨
		openBtns[0].click();
		flushSync();
		expect(capturedSignal?.aborted).toBe(false);
		expect(container.querySelector('.lumina-health-generating-badge')?.textContent?.trim()).toBe(
			t('vaultHealth.mergeGenerating'),
		);

		// 두 번째 쌍을 열어도 첫 번째 생성은 유지되고, 두 번째 쌍의 초안 생성 버튼은 동시 실행 방지로 비활성화됨
		openBtns[1].click();
		flushSync();
		expect(capturedSignal?.aborted).toBe(false);
		const draftBtn2 = container.querySelector<HTMLButtonElement>('.lumina-health-draft-btn')!;
		expect(draftBtn2.disabled).toBe(true);
		expect(draftBtn2.textContent).toContain(t('vaultHealth.mergeDraftBtn'));

		// 첫 번째 쌍의 생성이 완료되면 두 번째 패널을 유지한 채 첫 번째 쌍에 '초안 있음' 배지가 표시됨
		resolvePair1Draft({
			pairId: 'pair-1',
			keepPath: 'Notes/A.md',
			archivePath: 'Notes/B.md',
			archiveFolder: 'Archive/Duplicates',
			originalKeepContent: 'a',
			mergedContent: 'bg-merged-pair-1',
			diffLines: [{ type: 'added', text: 'bg-merged-pair-1' }],
			backlinkPaths: [],
			tokensUsed: 15,
		});
		await vi.waitFor(() => {
			flushSync();
			expect(container.querySelector('.lumina-health-generating-badge')).toBeNull();
			expect(container.querySelector('.lumina-health-draft-badge')?.textContent?.trim()).toBe(
				t('vaultHealth.mergeDraftSavedBadge'),
			);
		});

		// 첫 번째 쌍을 다시 열면 완료된 초안 미리보기가 바로 표시됨
		openBtns[0].click();
		flushSync();
		expect(container.textContent).toContain('bg-merged-pair-1');

		// 이미 초안이 있을 때 '병합 초안 생성' 버튼은 1차 클릭 시 확인 상태로 전환되고 2차 클릭 시에만 재생성됨
		const regenSpy = vi.mocked(duplicateMergeFixer.proposeDuplicateMerge);
		expect(regenSpy).toHaveBeenCalledTimes(1);
		const regenBtn = container.querySelector<HTMLButtonElement>('.lumina-health-draft-btn')!;
		regenBtn.click();
		flushSync();
		expect(regenBtn.classList.contains('is-confirming')).toBe(true);
		expect(regenBtn.textContent).toContain(t('vaultHealth.mergeRegenerateConfirmBtn'));
		expect(regenSpy).toHaveBeenCalledTimes(1);

		regenBtn.click();
		flushSync();
		expect(regenSpy).toHaveBeenCalledTimes(2);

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

	it('HealthTagHygienePane: Diff를 열어둔 채 왼쪽 변형 태그를 선택하면 Diff가 닫히지 않고 새 대표 태그 기준으로 갱신된다', async () => {
		let resolveSlowPreview!: (val: tagNormalizerFixer.TagNormalizationFilePreview[]) => void;
		let callCount = 0;
		const previewSpy = vi
			.spyOn(tagNormalizerFixer, 'previewTagNormalization')
			.mockImplementation((_app, _group, targetTag) => {
				callCount += 1;
				if (callCount === 2) {
					return new Promise((resolve) => {
						resolveSlowPreview = resolve;
					});
				}
				return Promise.resolve([
					{
						path: 'Notes/TagSample.md',
						beforeContent: '#old',
						afterContent: `#${targetTag}`,
						diffLines: [
							{ type: 'removed', text: '#old' },
							{ type: 'added', text: `#${targetTag}` },
						],
					},
				]);
			});

		const group: TagFragmentGroup = {
			canonicalKey: 'ai-note',
			recommendedTag: 'ai-note',
			totalOccurrences: 5,
			affectedFiles: ['Notes/TagSample.md'],
			variants: [
				{ tag: 'ai-note', count: 2, files: ['Notes/TagSample.md'] },
				{ tag: 'AI_note', count: 2, files: ['Notes/TagSample.md'] },
				{ tag: 'Ai-Note', count: 1, files: ['Notes/TagSample.md'] },
			],
		};

		const openLinkText = vi.fn().mockResolvedValue(undefined);
		const settings = JSON.parse(JSON.stringify(DEFAULT_SETTINGS)) as LuminaPlugin['settings'];
		const plugin = {
			app: {
				vault: {},
				workspace: { openLinkText },
			} as unknown as App,
			settings,
		} as unknown as LuminaPlugin;

		const comp = mount(HealthTagHygienePane, {
			target: container,
			props: {
				plugin,
				tagFragments: [group],
				tagFragmentSuggestions: [],
				missingFrontmatter: [],
				onRescan: vi.fn(),
			},
		});
		flushSync();

		const chips = Array.from(
			container.querySelectorAll<HTMLButtonElement>('.lumina-health-variant-chip'),
		);
		expect(chips).toHaveLength(3);

		// 1. Diff 미리보기 열기 (기본 추천 태그 #ai-note)
		const previewBtn = Array.from(container.querySelectorAll<HTMLButtonElement>('button')).find(
			(b) => b.textContent?.includes(t('vaultHealth.previewDiffBtn')),
		)!;
		previewBtn.click();
		await vi.waitFor(() => {
			flushSync();
			expect(container.querySelector('.lumina-health-diff-stack')).not.toBeNull();
		});
		expect(previewSpy).toHaveBeenCalledTimes(1);
		expect(container.querySelector('.lumina-health-diff-stack')?.textContent).toContain('#ai-note');

		// 1-1. Diff 파일 헤더는 전체 경로(경로/파일명.md)를 표시하고, 클릭 시 해당 노트를 연다
		const fileLinkBtn = container.querySelector<HTMLButtonElement>('.lumina-health-diff-file__link')!;
		expect(fileLinkBtn).not.toBeNull();
		expect(container.querySelector('.lumina-health-diff-file__path')?.textContent).toBe(
			'Notes/TagSample.md',
		);
		fileLinkBtn.click();
		await vi.waitFor(() => {
			expect(openLinkText).toHaveBeenCalledWith('Notes/TagSample.md', '', false);
		});

		// 2. 이미 선택된 대표 태그 칩을 다시 클릭해도 Diff가 닫히지 않고 중복 호출되지 않아야 함
		chips[0].click();
		flushSync();
		expect(container.querySelector('.lumina-health-diff-stack')).not.toBeNull();
		expect(previewSpy).toHaveBeenCalledTimes(1);

		// 3. 다른 변형 태그(#AI_note -> #Ai-Note)로 연속 전환 시 Diff가 열려 있는 상태를 유지하고 최신 선택 결과만 반영되어야 함
		chips[1].click();
		flushSync();
		expect(container.querySelector('.lumina-health-diff-stack')).not.toBeNull();
		expect(previewSpy).toHaveBeenCalledTimes(2);
		expect(previewSpy).toHaveBeenLastCalledWith(plugin.app, group, 'AI_note');

		chips[2].click();
		await vi.waitFor(() => {
			flushSync();
			expect(container.querySelector('.lumina-health-diff-stack')?.textContent).toContain('#Ai-Note');
		});
		expect(previewSpy).toHaveBeenCalledTimes(3);
		expect(previewSpy).toHaveBeenLastCalledWith(plugin.app, group, 'Ai-Note');

		// 이전 느린 요청(#AI_note)이 뒤늦게 완료되어도 최신 Diff(#Ai-Note)를 덮어쓰지 않아야 함
		resolveSlowPreview([
			{
				path: 'Notes/TagSample.md',
				beforeContent: '#old',
				afterContent: '#AI_note',
				diffLines: [{ type: 'added', text: '#AI_note' }],
			},
		]);
		await Promise.resolve();
		flushSync();
		expect(container.querySelector('.lumina-health-diff-stack')?.textContent).toContain('#Ai-Note');
		expect(container.querySelector('.lumina-health-diff-stack')?.textContent).not.toContain('#AI_note');

		// 4. 열린 상태에서 Diff 미리보기 버튼을 다시 클릭하면 미리보기가 닫혀야 함
		expect(previewBtn.getAttribute('aria-expanded')).toBe('true');
		previewBtn.click();
		flushSync();
		expect(container.querySelector('.lumina-health-diff-stack')).toBeNull();
		expect(previewBtn.getAttribute('aria-expanded')).toBe('false');

		await unmount(comp);
	});

	it('HealthTagHygienePane: 누락 프론트매터에 내장 키와 커스텀 키가 함께 있으면 커스텀 키별 배치 이동 버튼으로 각 키를 연결한다', async () => {
		resetBatchStore();
		setEntitlementState({
			tier: 'pro',
			status: 'active',
			enabledFeatures: new Set(['vault-health', 'batch-studio']),
		});
		const settings = JSON.parse(JSON.stringify(DEFAULT_SETTINGS)) as LuminaPlugin['settings'];
		settings.vaultHealth = {
			staleTaskDays: 14,
			inboxFolders: ['Inbox'],
			...settings.vaultHealth,
			requiredFrontmatterKeys: ['tags', 'asd', 'qwe'],
		};
		const plugin = {
			app: {
				vault: {},
				workspace: {
					getLeavesOfType: () => [],
					getLeaf: () => ({
						setViewState: vi.fn().mockResolvedValue(undefined),
					}),
					revealLeaf: vi.fn(),
				},
			} as unknown as App,
			settings,
		} as unknown as LuminaPlugin;

		const comp = mount(HealthTagHygienePane, {
			target: container,
			props: {
				plugin,
				tagFragments: [],
				tagFragmentSuggestions: [],
				missingFrontmatter: [
					{
						path: 'Notes/Missing.md',
						basename: 'Missing',
						folder: 'Notes',
						missingKeys: ['tags', 'asd', 'qwe'],
						mtime: 100,
					},
				],
				onRescan: vi.fn(),
			},
		});
		flushSync();

		// 누락 프론트매터 서브탭으로 전환
		const subtabs = container.querySelectorAll<HTMLButtonElement>('.lumina-health-subtab');
		subtabs[1].click();
		flushSync();

		// 커스텀 키별 버튼(asd, qwe) 2개가 노출되며 Pro에서는 잠금 표시가 없어야 함
		const customBtns = Array.from(
			container.querySelectorAll<HTMLButtonElement>('.lumina-health-custom-key-batch-btn'),
		);
		expect(customBtns).toHaveLength(2);
		expect(customBtns[0].textContent).toContain('asd');
		expect(customBtns[1].textContent).toContain('qwe');
		expect(customBtns[0].textContent).not.toContain('🔒');
		expect(customBtns[1].textContent).not.toContain('🔒');

		// qwe 버튼 클릭 시 custom-prompt + customFrontmatterKey='qwe' + minContentLength=0 + applyHealthIgnoreRules=true 세팅
		customBtns[1].click();
		flushSync();
		const state = getBatchState();
		expect(state.activeRecipeId).toBe('custom-prompt');
		expect(state.recipeOptions.customOutputMode).toBe('frontmatter-key');
		expect(state.recipeOptions.customFrontmatterKey).toBe('qwe');
		expect(state.scopeConfig.minContentLength).toBe(0);
		expect(state.scopeConfig.applyHealthIgnoreRules).toBe(true);

		resetBatchStore();
		await unmount(comp);
	});

	it('HealthTagHygienePane: 무료 티어에서 커스텀 키 채우기 버튼은 잠금 표시와 함께 Pro 업그레이드 안내를 띄우고 내장 키 채우기는 정상 연결한다', async () => {
		resetBatchStore();
		resetEntitlementState();
		const upgradeSpy = vi.spyOn(proUpgradeModal, 'requestProUpgrade').mockImplementation(() => {});
		const revealLeaf = vi.fn();

		const makePlugin = (requiredFrontmatterKeys: string[]) => {
			const settings = JSON.parse(JSON.stringify(DEFAULT_SETTINGS)) as LuminaPlugin['settings'];
			settings.vaultHealth = {
				staleTaskDays: 14,
				inboxFolders: ['Inbox'],
				...settings.vaultHealth,
				requiredFrontmatterKeys,
			};
			return {
				app: {
					vault: {},
					workspace: {
						getLeavesOfType: () => [],
						getLeaf: () => ({
							setViewState: vi.fn().mockResolvedValue(undefined),
						}),
						revealLeaf,
					},
				} as unknown as App,
				settings,
			} as unknown as LuminaPlugin;
		};

		// 1) 내장 키(tags) + 커스텀 키(asd) 혼재: 메인 버튼은 무료 허용, 커스텀 키 버튼은 잠금
		const mixedPlugin = makePlugin(['tags', 'asd']);
		const mixedComp = mount(HealthTagHygienePane, {
			target: container,
			props: {
				plugin: mixedPlugin,
				tagFragments: [],
				tagFragmentSuggestions: [],
				missingFrontmatter: [
					{
						path: 'Notes/Missing.md',
						basename: 'Missing',
						folder: 'Notes',
						missingKeys: ['tags', 'asd'],
						mtime: 100,
					},
				],
				onRescan: vi.fn(),
			},
		});
		flushSync();

		container.querySelectorAll<HTMLButtonElement>('.lumina-health-subtab')[1].click();
		flushSync();

		const mainFillBtn = container.querySelector<HTMLButtonElement>(
			'.lumina-health-toolbar__actions button.mod-cta',
		)!;
		const customFillBtn = container.querySelector<HTMLButtonElement>(
			'.lumina-health-custom-key-batch-btn',
		)!;
		expect(mainFillBtn.textContent).toContain(
			t('vaultHealth.proFrontmatterFillCustomKeyBtn', { key: 'tags' }),
		);
		expect(mainFillBtn.textContent).not.toContain('🔒');
		expect(customFillBtn.textContent).toContain(
			t('vaultHealth.proFrontmatterFillCustomKeyBtn', { key: 'asd' }),
		);
		expect(customFillBtn.textContent).toContain('🔒');

		// 커스텀 키 버튼 클릭 시 Batch Studio로 이동하지 않고 Pro 업그레이드 모달만 호출
		customFillBtn.click();
		flushSync();
		expect(upgradeSpy).toHaveBeenCalledTimes(1);
		expect(upgradeSpy).toHaveBeenCalledWith(mixedPlugin.app, {
			focusFeature: 'batch-studio',
			reasonMessage: t('batchStudio.proCustomPromptNotice'),
		});
		expect(getBatchState().activeRecipeId).toBe('frontmatter');
		expect(getBatchState().recipeOptions.customFrontmatterKey).not.toBe('asd');
		expect(revealLeaf).not.toHaveBeenCalled();

		// 내장 키 메인 버튼 클릭 시에는 무료 Batch Studio(frontmatter)로 정상 이동
		mainFillBtn.click();
		flushSync();
		expect(upgradeSpy).toHaveBeenCalledTimes(1);
		expect(getBatchState().activeRecipeId).toBe('frontmatter');
		expect(getBatchState().recipeOptions.generateTags).toBe(true);
		expect(getBatchState().recipeOptions.generateDescription).toBe(false);

		await unmount(mixedComp);
		resetBatchStore();
		upgradeSpy.mockClear();
		revealLeaf.mockClear();

		// 2) 커스텀 키 1개만 설정(['asd']): 메인 버튼 자체가 커스텀 프롬프트 진입점이므로 잠금 표시 및 업그레이드 안내
		const customOnlyPlugin = makePlugin(['asd']);
		const customOnlyComp = mount(HealthTagHygienePane, {
			target: container,
			props: {
				plugin: customOnlyPlugin,
				tagFragments: [],
				tagFragmentSuggestions: [],
				missingFrontmatter: [
					{
						path: 'Notes/Missing.md',
						basename: 'Missing',
						folder: 'Notes',
						missingKeys: ['asd'],
						mtime: 100,
					},
				],
				onRescan: vi.fn(),
			},
		});
		flushSync();

		container.querySelectorAll<HTMLButtonElement>('.lumina-health-subtab')[1].click();
		flushSync();

		const customOnlyMainBtn = container.querySelector<HTMLButtonElement>(
			'.lumina-health-toolbar__actions button.mod-cta',
		)!;
		expect(customOnlyMainBtn.textContent).toContain(
			t('vaultHealth.proFrontmatterFillCustomKeyBtn', { key: 'asd' }),
		);
		expect(customOnlyMainBtn.textContent).toContain('🔒');
		customOnlyMainBtn.click();
		flushSync();
		expect(upgradeSpy).toHaveBeenCalledTimes(1);
		expect(upgradeSpy).toHaveBeenCalledWith(customOnlyPlugin.app, {
			focusFeature: 'batch-studio',
			reasonMessage: t('batchStudio.proCustomPromptNotice'),
		});
		expect(getBatchState().activeRecipeId).toBe('frontmatter');
		expect(getBatchState().recipeOptions.customFrontmatterKey).not.toBe('asd');
		expect(revealLeaf).not.toHaveBeenCalled();

		upgradeSpy.mockRestore();
		resetBatchStore();
		await unmount(customOnlyComp);
	});

	it('HealthDuplicatesPane: (source, target) 쌍을 우선 매칭·스크롤하고 2.2초 후 강조를 해제하며 재요청 시 다시 강조한다', async () => {
		vi.useFakeTimers();
		try {
			const settings = JSON.parse(JSON.stringify(DEFAULT_SETTINGS)) as LuminaPlugin['settings'];
			const plugin = {
				app: {
					vault: {
						getMarkdownFiles: () => [],
						getAllLoadedFiles: () => [],
						getAbstractFileByPath: () => null,
					},
					metadataCache: {
						resolvedLinks: {},
					},
					workspace: {},
				} as unknown as App,
				settings,
			} as unknown as LuminaPlugin;

			const pairs: DuplicateNotePair[] = [
				{
					id: 'pair-other',
					pathA: 'Notes/Other.md',
					pathB: 'Notes/Target.md',
					basenameA: 'Other',
					basenameB: 'Target',
					similarity: 0.96,
					sizeA: 300,
					sizeB: 300,
					mtimeA: 1000,
					mtimeB: 1000,
				},
				{
					id: 'pair-exact',
					pathA: 'Notes/Active.md',
					pathB: 'Notes/Target.md',
					basenameA: 'Active',
					basenameB: 'Target',
					similarity: 0.92,
					sizeA: 300,
					sizeB: 300,
					mtimeA: 1000,
					mtimeB: 1000,
				},
			];

			const originalScrollIntoView = Element.prototype.scrollIntoView;
			const scrollSpy = vi.fn();
			Element.prototype.scrollIntoView = scrollSpy;

			try {
				// 1) source+target이 정확히 일치하는 두 번째 카드 1개만 강조·스크롤
				openVaultHealthAt('duplicates', 'Notes/Target.md', 'Notes/Active.md');
				const comp = mount(HealthDuplicatesPane, {
					target: container,
					props: {
						plugin,
						ragAvailable: true,
						pairs,
						focusedPath: getHealthState().focusedDuplicatePath,
						focusedSourcePath: getHealthState().focusedDuplicateSourcePath,
						focusRequestSeq: getHealthState().focusedDuplicateSeq,
					},
				});
				flushSync();
				await tick();

				let cards = Array.from(container.querySelectorAll<HTMLElement>('article.lumina-health-item'));
				expect(cards).toHaveLength(2);
				expect(cards[0].classList.contains('is-focused')).toBe(false);
				expect(cards[0].getAttribute('data-focused')).toBeNull();
				expect(cards[1].classList.contains('is-focused')).toBe(true);
				expect(cards[1].getAttribute('data-focused')).toBe('true');
				expect(scrollSpy).toHaveBeenCalledTimes(1);
				expect(scrollSpy.mock.instances[0]).toBe(cards[1]);

				// 2) 2.2초 경과 후 시각 강조와 스토어 포커스가 자동 해제
				vi.advanceTimersByTime(2200);
				flushSync();
				expect(cards[1].classList.contains('is-focused')).toBe(false);
				expect(cards[1].getAttribute('data-focused')).toBeNull();
				expect(getHealthState().focusedDuplicatePath).toBeNull();
				expect(getHealthState().focusedDuplicateSourcePath).toBeNull();

				await unmount(comp);

				// 3) 동일 쌍으로 focusRequestSeq 증가 시 다시 강조·스크롤 재실행
				scrollSpy.mockClear();
				openVaultHealthAt('duplicates', 'Notes/Target.md', 'Notes/Active.md');
				const comp2 = mount(HealthDuplicatesPane, {
					target: container,
					props: {
						plugin,
						ragAvailable: true,
						pairs,
						focusedPath: getHealthState().focusedDuplicatePath,
						focusedSourcePath: getHealthState().focusedDuplicateSourcePath,
						focusRequestSeq: getHealthState().focusedDuplicateSeq,
					},
				});
				flushSync();
				await tick();

				cards = Array.from(container.querySelectorAll<HTMLElement>('article.lumina-health-item'));
				expect(cards[1].classList.contains('is-focused')).toBe(true);
				expect(scrollSpy).toHaveBeenCalledTimes(1);
				expect(scrollSpy.mock.instances[0]).toBe(cards[1]);

				await unmount(comp2);

				// 4) focusedSourcePath 미지정 또는 불일치 시 focusedPath가 포함된 첫 번째 쌍으로 폴백
				scrollSpy.mockClear();
				openVaultHealthAt('duplicates', 'Notes/Target.md', 'Notes/NoMatch.md');
				const comp3 = mount(HealthDuplicatesPane, {
					target: container,
					props: {
						plugin,
						ragAvailable: true,
						pairs,
						focusedPath: getHealthState().focusedDuplicatePath,
						focusedSourcePath: getHealthState().focusedDuplicateSourcePath,
						focusRequestSeq: getHealthState().focusedDuplicateSeq,
					},
				});
				flushSync();
				await tick();

				cards = Array.from(container.querySelectorAll<HTMLElement>('article.lumina-health-item'));
				expect(cards[0].classList.contains('is-focused')).toBe(true);
				expect(cards[1].classList.contains('is-focused')).toBe(false);
				expect(scrollSpy).toHaveBeenCalledTimes(1);
				expect(scrollSpy.mock.instances[0]).toBe(cards[0]);

				await unmount(comp3);

				// 5) 상위 100건 절단 등으로 pairs에 없는 쌍이어도 볼트에 두 파일이 있으면 최상단에 폴백 카드를 표시하고 강조 후 카드는 유지
				scrollSpy.mockClear();
				const missingSource = makeFile('Notes/Atlas.md');
				const missingTarget = makeFile('Notes/Atlas (2).md');
				const pluginWithMissing = {
					app: {
						vault: {
							getMarkdownFiles: () => [missingSource, missingTarget],
							getAllLoadedFiles: () => [missingSource, missingTarget],
							getAbstractFileByPath: (p: string) =>
								p === missingSource.path
									? missingSource
									: p === missingTarget.path
										? missingTarget
										: null,
						},
						metadataCache: {
							resolvedLinks: {},
						},
						workspace: {},
					} as unknown as App,
					settings,
				} as unknown as LuminaPlugin;

				openVaultHealthAt('duplicates', missingTarget.path, missingSource.path, 0.98);
				const comp4 = mount(HealthDuplicatesPane, {
					target: container,
					props: {
						plugin: pluginWithMissing,
						ragAvailable: true,
						pairs,
						focusedPath: getHealthState().focusedDuplicatePath,
						focusedSourcePath: getHealthState().focusedDuplicateSourcePath,
						focusedSimilarity: getHealthState().focusedDuplicateSimilarity,
						focusRequestSeq: getHealthState().focusedDuplicateSeq,
					},
				});
				flushSync();
				await tick();

				cards = Array.from(container.querySelectorAll<HTMLElement>('article.lumina-health-item'));
				expect(cards).toHaveLength(3);
				expect(cards[0].textContent).toContain('Atlas (2)');
				expect(cards[0].textContent).toContain('98%');
				expect(cards[0].classList.contains('is-focused')).toBe(true);
				expect(scrollSpy).toHaveBeenCalledTimes(1);
				expect(scrollSpy.mock.instances[0]).toBe(cards[0]);

				// 2.2초 후 강조 효과만 사라지고 폴백 카드는 비교·병합을 위해 유지되어야 함
				vi.advanceTimersByTime(2200);
				flushSync();
				cards = Array.from(container.querySelectorAll<HTMLElement>('article.lumina-health-item'));
				expect(cards).toHaveLength(3);
				expect(cards[0].classList.contains('is-focused')).toBe(false);
				expect(getHealthState().focusedDuplicatePath).toBeNull();

				await unmount(comp4);
			} finally {
				Element.prototype.scrollIntoView = originalScrollIntoView;
			}
		} finally {
			vi.useRealTimers();
		}
	});
});
