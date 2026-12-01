import { describe, it, expect } from 'vitest';
import {
	allocateNextMemoryId,
	applyMemoryTokenBudget,
	parseMemoryMarkdown,
	serializeMemoryMarkdown,
} from './memoryParser';
import type { MemoryEntry } from '../../shared/types/memory.types';

describe('memoryParser', () => {
	describe('parseMemoryMarkdown', () => {
		it('frontmatter, 헤딩, ID 포함 불릿 및 수기 불릿을 모두 파싱한다', () => {
			const md = [
				'---',
				'scope: global',
				'---',
				'',
				'# Global Memory',
				'',
				'- [m1] 주석은 한국어로 작성',
				'* [m3] Svelte 5 Runes 사용',
				'- 수기로 직접 추가한 규칙',
				'-   ',
			].join('\n');

			const entries = parseMemoryMarkdown(md, 'global');
			expect(entries).toEqual([
				{ id: 'm1', content: '주석은 한국어로 작성', scope: 'global' },
				{ id: 'm3', content: 'Svelte 5 Runes 사용', scope: 'global' },
				{ id: 'm4', content: '수기로 직접 추가한 규칙', scope: 'global' },
			]);
		});

		it('중복된 ID가 있으면 후속 항목에 새 고유 ID를 부여한다', () => {
			const md = ['- [m1] 첫 번째', '- [m1] 두 번째'].join('\n');
			const entries = parseMemoryMarkdown(md, 'project');
			expect(entries[0]).toEqual({ id: 'm1', content: '첫 번째', scope: 'project' });
			expect(entries[1]).toEqual({ id: 'm2', content: '두 번째', scope: 'project' });
		});
	});

	describe('serializeMemoryMarkdown', () => {
		it('프로젝트 메타데이터와 항목 리스트를 마크다운으로 직렬화한다', () => {
			const entries: MemoryEntry[] = [
				{ id: 'm1', content: '주인공 이름은 이서진', scope: 'project' },
			];
			const output = serializeMemoryMarkdown(entries, {
				scope: 'project',
				projectId: 'novel-1',
				projectName: 'My Novel',
			});

			expect(output).toContain('scope: project');
			expect(output).toContain('projectId: "novel-1"');
			expect(output).toContain('projectName: "My Novel"');
			expect(output).toContain('# Project Memory — My Novel');
			expect(output).toContain('- [m1] 주인공 이름은 이서진');

			const reparsed = parseMemoryMarkdown(output, 'project');
			expect(reparsed).toEqual(entries);
		});
	});

	describe('allocateNextMemoryId', () => {
		it('기존 최대 숫자 + 1 형태의 ID를 반환한다', () => {
			expect(allocateNextMemoryId([])).toBe('m1');
			expect(allocateNextMemoryId([{ id: 'm2' }, { id: 'm5' }])).toBe('m6');
		});
	});

	describe('applyMemoryTokenBudget', () => {
		it('예산 초과 시 최신 항목을 우선 유지하며 전역/프로젝트 균형을 맞춘다', () => {
			const globalEntries: MemoryEntry[] = Array.from({ length: 10 }, (_, idx) => ({
				id: `m${idx + 1}`,
				content: `Global preference item number ${idx + 1} with some extra text`,
				scope: 'global',
			}));
			const projectEntries: MemoryEntry[] = Array.from({ length: 10 }, (_, idx) => ({
				id: `m${idx + 1}`,
				content: `Project context item number ${idx + 1} with some extra text`,
				scope: 'project',
			}));

			const res = applyMemoryTokenBudget(globalEntries, projectEntries, 120);
			expect(res.truncated).toBe(true);
			expect(res.globalEntries.length).toBeGreaterThan(0);
			expect(res.projectEntries.length).toBeGreaterThan(0);
			expect(res.globalTokens + res.projectTokens).toBeLessThanOrEqual(120);
			// 가장 최신 항목이 유지되어야 함
			expect(res.globalEntries[res.globalEntries.length - 1].id).toBe('m10');
			expect(res.projectEntries[res.projectEntries.length - 1].id).toBe('m10');
		});
	});
});
