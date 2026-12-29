import { describe, it, expect } from 'vitest';
import { TFile, type App } from 'obsidian';
import type LuminaPlugin from '../../../../main';
import {
	DEFAULT_DUPLICATE_ARCHIVE_FOLDER,
	DEFAULT_INBOX_ARCHIVE_FOLDER,
} from '../../../../shared/types/health.types';
import {
	DEFAULT_ORPHAN_PREFERENCES,
	MS_PER_DAY,
	resolveEffectiveHealthIgnoredFolders,
} from '../../../../shared/utils/orphanUtils';
import { calculateHealthScore, isMetadataCacheReady, runVaultHealthScan } from '../healthScanner';

describe('healthScanner calculateHealthScore', () => {
	it('이슈가 0건이면 100점을 반환한다', () => {
		const res = calculateHealthScore(
			100,
			{ duplicates: 0, orphans: 0, brokenLinks: 0, tagHygiene: 0, staleTasks: 0 },
			true,
		);
		expect(res.score).toBe(100);
	});

	it('RAG 비활성 시 중복 항목을 제외하고 4개 항목(각 최대 25점)으로 정규화한다', () => {
		const res = calculateHealthScore(
			10,
			{ duplicates: 0, orphans: 10, brokenLinks: 10, tagHygiene: 10, staleTasks: 10 },
			false,
		);
		expect(res.breakdown.duplicates.skipped).toBe(true);
		expect(res.breakdown.duplicates.maxPenalty).toBe(0);
		expect(res.breakdown.orphans.maxPenalty).toBe(25);
		expect(res.score).toBe(0);
	});
});

describe('isMetadataCacheReady', () => {
	it('initialized가 명시적으로 false일 때만 미완료로 판정한다', () => {
		expect(isMetadataCacheReady({ metadataCache: { initialized: false } } as unknown as App)).toBe(
			false,
		);
		expect(isMetadataCacheReady({ metadataCache: { initialized: true } } as unknown as App)).toBe(
			true,
		);
		expect(isMetadataCacheReady({ metadataCache: {} } as unknown as App)).toBe(true);
		expect(isMetadataCacheReady(null)).toBe(true);
	});
});

describe('resolveEffectiveHealthIgnoredFolders & runVaultHealthScan archive exclusion', () => {
	it('원본 ignoredFolders를 변경하지 않고 기본/사용자 아카이브 폴더를 제외 목록에 포함한다', () => {
		const prefs = {
			...DEFAULT_ORPHAN_PREFERENCES,
			archiveFolder: '99_Archive/Orphans/',
			ignoredFolders: ['Drafts'],
		};
		const effective = resolveEffectiveHealthIgnoredFolders(prefs);

		expect(effective).toEqual([
			'Drafts',
			'99_Archive/Orphans',
			DEFAULT_DUPLICATE_ARCHIVE_FOLDER,
			DEFAULT_INBOX_ARCHIVE_FOLDER,
		]);
		expect(prefs.ignoredFolders).toEqual(['Drafts']);
	});

	it('runVaultHealthScan은 Archive/Orphans, Archive/Duplicates, Archive/Processed 문서를 진단에서 제외한다', async () => {
		const oldMtime = Date.now() - 45 * MS_PER_DAY;
		const makeMd = (path: string) => {
			const name = path.split('/').pop() ?? path;
			return Object.assign(new TFile(), {
				path,
				name,
				basename: name.replace(/\.md$/i, ''),
				extension: 'md',
				stat: { ctime: oldMtime, mtime: oldMtime, size: 300 },
			});
		};
		const normal = makeMd('Notes/active.md');
		const archivedOrphan = makeMd('Archive/Orphans/old.md');
		const archivedDup = makeMd('Archive/Duplicates/copy.md');
		const archivedInbox = makeMd('Archive/Processed/triaged.md');

		const app = {
			vault: {
				getMarkdownFiles: () => [normal, archivedOrphan, archivedDup, archivedInbox],
				getFiles: () => [normal, archivedOrphan, archivedDup, archivedInbox],
				getAllLoadedFiles: () => [normal, archivedOrphan, archivedDup, archivedInbox],
			},
			metadataCache: {
				resolvedLinks: {},
				unresolvedLinks: {},
				getFileCache: (f: TFile) =>
					f.path === normal.path
						? { sections: [{ type: 'paragraph' }] }
						: {
								sections: [{ type: 'paragraph' }],
								listItems: [{ task: ' ', position: { start: { line: 0 } } }],
							},
			},
		} as unknown as App;

		const plugin = {
			app,
			settings: {
				projects: { activeProjectId: '', list: [] },
				orphanNotes: { ...DEFAULT_ORPHAN_PREFERENCES, gracePeriodDays: 0 },
				vaultHealth: { staleTaskDays: 30, inboxFolders: [], requiredFrontmatterKeys: [] },
				batchWatch: { rules: [] },
			},
			indexer: {
				indexedChildChunks: [],
				documentCentroids: new Map<string, Float32Array>([
					[normal.path, new Float32Array([1, 0, 0])],
					[archivedDup.path, new Float32Array([1, 0, 0])],
				]),
			},
		} as unknown as LuminaPlugin;

		const report = await runVaultHealthScan(plugin);
		expect(report.orphans.map((o) => o.path)).toEqual(['Notes/active.md']);
		expect(report.staleTasks).toEqual([]);
		expect(report.duplicates).toEqual([]);
	});
});
