import { describe, it, expect } from 'vitest';
import {
	mergeFrontmatterDeterministically,
	stripLeadingFrontmatter,
} from '../frontmatterMerger';

describe('frontmatterMerger', () => {
	it('tags는 합집합, aliases에는 흡수 노트(B) 제목과 별칭을 편입하고 충돌 속성은 유지 노트(A)를 우선한다', () => {
		const keepRaw = [
			'---',
			'title: Primary Note',
			'created: 2025-01-01',
			'status: active',
			'tags: [PKM, obsidian]',
			'aliases:',
			'  - 메인노트',
			'---',
			'# Primary',
			'Keep body',
		].join('\n');

		const archiveRaw = [
			'---',
			'created: 2025-05-05',
			'status: draft',
			'author: haein',
			'tag: "#pkm, Knowledge"',
			'alias: 서브별칭',
			'ref: "[[Primary]]"',
			'related:',
			'  - "[[Secondary]]"',
			'  - "[[OtherNote]]"',
			'---',
			'# Secondary',
			'Archive body',
		].join('\n');

		const res = mergeFrontmatterDeterministically({
			keepRaw,
			archiveRaw,
			keepBasename: 'Primary',
			archiveBasename: 'Secondary',
		});

		expect(res.keepBody).toBe('# Primary\nKeep body');
		expect(res.archiveBody).toBe('# Secondary\nArchive body');
		expect(res.mergedAliasesAdded).toEqual(['서브별칭', 'Secondary']);

		expect(res.frontmatterBlock).toContain('title: Primary Note');
		expect(res.frontmatterBlock).toContain('created: 2025-01-01');
		expect(res.frontmatterBlock).toContain('status: active');
		// B에만 있는 속성은 유실 없이 보존
		expect(res.frontmatterBlock).toContain('author: haein');
		// tags는 대소문자 무시 합집합(A 표기 우선)
		expect(res.frontmatterBlock).toContain('  - PKM');
		expect(res.frontmatterBlock).toContain('  - obsidian');
		expect(res.frontmatterBlock).toContain('  - Knowledge');
		expect(res.frontmatterBlock).not.toMatch(/\n\s*-\s*pkm\b/);
		// aliases 합집합 + B 제목 편입
		expect(res.frontmatterBlock).toContain('  - 메인노트');
		expect(res.frontmatterBlock).toContain('  - 서브별칭');
		expect(res.frontmatterBlock).toContain('  - Secondary');
		// 자기 참조 링크 제거
		expect(res.frontmatterBlock).not.toContain('ref:');
		expect(res.frontmatterBlock).toContain('  - "[[OtherNote]]"');
		expect(res.frontmatterBlock).not.toContain('"[[Secondary]]"');
	});

	it('다른 폴더의 동명 파일 병합 시 aliases에 자기 제목을 중복 편입하지 않는다', () => {
		const res = mergeFrontmatterDeterministically({
			keepRaw: '# Note\nBody A',
			archiveRaw: '# Note\nBody B',
			keepBasename: 'Meeting Note',
			archiveBasename: 'meeting note',
		});

		expect(res.mergedAliasesAdded).toEqual([]);
		expect(res.frontmatterBlock).toBe('');
	});

	it('프론트매터가 없던 노트에 다른 이름의 노트를 병합하면 aliases에 B 제목을 자동 추가한다', () => {
		const res = mergeFrontmatterDeterministically({
			keepRaw: '# Alpha\nBody A',
			archiveRaw: '# Beta\nBody B',
			keepBasename: 'Alpha',
			archiveBasename: 'Beta',
		});

		expect(res.mergedAliasesAdded).toEqual(['Beta']);
		expect(res.frontmatterBlock).toBe('---\naliases:\n  - Beta\n---\n');
	});

	it('유지 노트(A)의 YAML 파싱이 실패하면 원본 프론트매터 블록을 손상 없이 그대로 보존한다', () => {
		const brokenKeepRaw = '---\ninvalid yaml line without colon\n---\nBody';
		const archiveRaw = '---\ntags: [one]\n---\nBody B';

		const res = mergeFrontmatterDeterministically({
			keepRaw: brokenKeepRaw,
			archiveRaw,
			keepBasename: 'A',
			archiveBasename: 'B',
		});

		expect(res.frontmatterBlock).toBe('---\ninvalid yaml line without colon\n---\n');
		expect(res.keepBody).toBe('Body');
	});

	it('stripLeadingFrontmatter는 LLM 출력 선두의 우발적 프론트매터만 제거한다', () => {
		const withFm = '---\ntags: [hallucinated]\n---\n\n# Heading\nBody';
		expect(stripLeadingFrontmatter(withFm)).toBe('# Heading\nBody');

		const withoutFm = '# Heading\n---\nHorizontal rule inside body';
		expect(stripLeadingFrontmatter(withoutFm)).toBe(withoutFm);
	});
});
