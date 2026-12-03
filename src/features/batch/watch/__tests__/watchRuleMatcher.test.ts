/**
 * watchRuleMatcher.test.ts
 *
 * watchRuleMatcher 순수/준순수 규칙 매칭 및 대상 필터링 단위 테스트.
 */

import { describe, it, expect } from 'vitest';
import { TFile, type App } from 'obsidian';
import { createDefaultFolderMoveConfig } from '../../../../core/store/batchStore';
import type { FolderWatchRule } from '../../../../shared/types/batchWatch.types';
import {
	isEligibleWatchMarkdownFile,
	isPathManagedByFrontmatterRule,
	matchesWatchRuleFolder,
	matchesWatchRuleTagFilter,
} from '../watchRuleMatcher';

function makeFile(path: string, ext = 'md'): TFile {
	const name = path.split('/').pop() ?? path;
	const basename = name.replace(/\.md$/i, '');
	return Object.assign(new TFile(), {
		path,
		name,
		basename,
		extension: ext,
		stat: { ctime: 0, mtime: 0, size: 100 },
	});
}

function makeRule(overrides: Partial<FolderWatchRule> = {}): FolderWatchRule {
	return {
		id: 'rule-1',
		name: 'Inbox',
		enabled: true,
		sourceFolder: '00_Inbox',
		includeSubfolders: false,
		triggerMode: 'on-create',
		debounceSec: 5,
		intervalMin: 15,
		tagFilter: '',
		minContentLength: 20,
		skipIfAlreadyHasTarget: true,
		recipes: ['frontmatter'],
		recipeOptions: {
			fmMergeMode: 'empty-only',
			generateTags: true,
			generateDescription: true,
			calloutTitle: 'Summary',
			customPrompt: '',
			customOutputMode: 'frontmatter-key',
			customFrontmatterKey: 'ai_summary',
			providerId: 'openai',
			modelId: 'gpt-4o-mini',
		},
		moveAction: createDefaultFolderMoveConfig(),
		executionMode: 'auto-stage',
		...overrides,
	};
}

describe('watchRuleMatcher', () => {
	it('matchesWatchRuleFolder는 하위 폴더 포함 옵션에 따라 정확히 매칭한다', () => {
		const shallowRule = makeRule({ sourceFolder: '00_Inbox', includeSubfolders: false });
		const deepRule = makeRule({ sourceFolder: '00_Inbox', includeSubfolders: true });

		expect(matchesWatchRuleFolder('00_Inbox/note.md', shallowRule)).toBe(true);
		expect(matchesWatchRuleFolder('00_Inbox/sub/note.md', shallowRule)).toBe(false);
		expect(matchesWatchRuleFolder('00_Inbox/sub/note.md', deepRule)).toBe(true);
	});

	it('isEligibleWatchMarkdownFile은 비마크다운, 숨김 파일, 제외 경로를 걸러낸다', () => {
		expect(isEligibleWatchMarkdownFile(makeFile('00_Inbox/a.md'), ['Archive'])).toBe(true);
		expect(isEligibleWatchMarkdownFile(makeFile('00_Inbox/img.png', 'png'), [])).toBe(false);
		expect(isEligibleWatchMarkdownFile(makeFile('.obsidian/a.md'), [])).toBe(false);
		expect(isEligibleWatchMarkdownFile(makeFile('Archive/a.md'), ['Archive'])).toBe(false);
	});

	it('matchesWatchRuleTagFilter는 프론트매터·인라인 계층 태그를 매칭한다', () => {
		const file = makeFile('00_Inbox/tagged.md');
		const mockApp = {
			metadataCache: {
				getFileCache: () => ({
					frontmatter: { tags: ['project/alpha'] },
					tags: [{ tag: '#inbox' }],
				}),
			},
		} as unknown as App;

		expect(matchesWatchRuleTagFilter(mockApp, file, '#project')).toBe(true);
		expect(matchesWatchRuleTagFilter(mockApp, file, 'inbox')).toBe(true);
		expect(matchesWatchRuleTagFilter(mockApp, file, 'other')).toBe(false);
	});

	it('isPathManagedByFrontmatterRule은 frontmatter 레시피 활성 규칙 여부와 제외 경로를 반영한다', () => {
		const fmRule = makeRule({ recipes: ['frontmatter'] });
		const summaryOnlyRule = makeRule({ recipes: ['summary-callout'] });

		expect(isPathManagedByFrontmatterRule('00_Inbox/a.md', [fmRule], [])).toBe(true);
		expect(isPathManagedByFrontmatterRule('00_Inbox/a.md', [fmRule], ['00_Inbox'])).toBe(false);
		expect(isPathManagedByFrontmatterRule('00_Inbox/a.md', [summaryOnlyRule], [])).toBe(false);
	});
});
