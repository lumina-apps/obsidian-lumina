import { describe, it, expect } from 'vitest';
import {
	parseFrontmatterYaml,
	serializeFrontmatter,
} from '../ui/captureFrontmatterUtils';

describe('captureFrontmatterUtils', () => {
	it('serializeFrontmatter는 undefined, 빈 객체, undefined 값만 있는 객체를 빈 문자열로 정규화한다', () => {
		expect(serializeFrontmatter(undefined)).toBe('');
		expect(serializeFrontmatter({})).toBe('');
		expect(serializeFrontmatter({ title: undefined, tags: undefined })).toBe('');

		const serialized = serializeFrontmatter({
			title: 'Captured Note',
			tags: ['source-capture', 'ai'],
		});
		expect(serialized).toContain('title: Captured Note');
		expect(serialized).toContain('source-capture');
	});

	it('parseFrontmatterYaml은 빈 문자열, 유효 YAML 객체, 스칼라/배열/잘못된 YAML을 올바르게 판별한다', () => {
		expect(parseFrontmatterYaml('')).toEqual({
			ok: true,
			frontmatter: {},
			normalizedSnapshot: '',
		});
		expect(parseFrontmatterYaml('   \n  ')).toEqual({
			ok: true,
			frontmatter: {},
			normalizedSnapshot: '',
		});

		const valid = parseFrontmatterYaml('title: Hello World\ntags:\n  - note\n');
		expect(valid.ok).toBe(true);
		if (valid.ok) {
			expect(valid.frontmatter).toEqual({ title: 'Hello World', tags: ['note'] });
			expect(valid.normalizedSnapshot).toContain('title: Hello World');
		}

		expect(parseFrontmatterYaml('just a scalar string')).toEqual({ ok: false });
		expect(parseFrontmatterYaml('- item1\n- item2')).toEqual({ ok: false });
		expect(parseFrontmatterYaml('title: [unclosed')).toEqual({ ok: false });
	});
});
