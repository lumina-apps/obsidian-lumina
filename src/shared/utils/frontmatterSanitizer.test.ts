import { describe, it, expect } from 'vitest';
import { TFile, type App } from 'obsidian';
import {
	buildStrictTagPromptBlock,
	collectVaultTagVocabulary,
	sanitizeGeneratedFrontmatterData,
} from './frontmatterSanitizer';

function makeFile(path: string): TFile {
	return Object.assign(new TFile(), { path, extension: 'md' });
}

describe('frontmatterSanitizer - controlled vocabulary', () => {
	it('collectVaultTagVocabulary는 빈도 내림차순과 최빈 대표 대소문자로 중복을 제거한다', () => {
		const files = [makeFile('a.md'), makeFile('b.md'), makeFile('c.md')];
		const caches = new Map<string, { frontmatter?: { tags?: string[] }; tags?: { tag: string }[] }>([
			['a.md', { frontmatter: { tags: ['AI', 'Obsidian'] }, tags: [{ tag: '#notes' }] }],
			['b.md', { frontmatter: { tags: ['AI', 'obsidian'] } }],
			['c.md', { frontmatter: { tags: ['ai', 'Obsidian'] } }],
		]);

		const app = {
			vault: { getMarkdownFiles: () => files },
			metadataCache: { getFileCache: (f: TFile) => caches.get(f.path) ?? null },
		} as unknown as App;

		const vocab = collectVaultTagVocabulary(app);
		expect(vocab).toEqual(['AI', 'Obsidian', 'notes']);
	});

	it('sanitizeGeneratedFrontmatterData는 allowedTags 밖의 환각 태그를 제거하고 대표 표기로 정규화한다', () => {
		const sanitized = sanitizeGeneratedFrontmatterData(
			{
				tags: ['#ai', '환각태그', 'Obsidian', '없는태그'],
				description: '통제 어휘 테스트 문서입니다.',
			},
			{ allowedTags: ['AI', 'obsidian', 'RAG'] },
		);

		expect(sanitized).toEqual({
			tags: ['AI', 'obsidian'],
			description: '통제 어휘 테스트 문서입니다.',
		});

		const emptyAllowed = sanitizeGeneratedFrontmatterData(
			{ tags: ['새로운태그'], description: '' },
			{ allowedTags: [] },
		);
		expect(emptyAllowed).toBeNull();
	});

	it('buildStrictTagPromptBlock은 상위 태그 제한 및 허용 목록 블록을 생성한다', () => {
		expect(buildStrictTagPromptBlock([])).toBe('');
		const block = buildStrictTagPromptBlock(['a', 'b', 'c'], 2);
		expect(block).toContain('<allowed_vault_tags>a, b</allowed_vault_tags>');
		expect(block).not.toContain(', c');
	});
});
