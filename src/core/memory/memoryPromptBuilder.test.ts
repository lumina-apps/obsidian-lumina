import { describe, it, expect } from 'vitest';
import {
	buildLongTermMemoryPrompt,
	injectMemoryIntoSystemMessages,
} from './memoryPromptBuilder';
import type { MemorySnapshot } from '../../shared/types/memory.types';
import type { ChatMessage } from '../../shared/types/llm.types';

const emptySnapshot: MemorySnapshot = {
	globalScope: {
		scope: 'global',
		filePath: 'Lumina/Memory/global.md',
		entries: [],
		estimatedTokens: 0,
	},
	projectScope: {
		scope: 'project',
		filePath: 'Lumina/Memory/projects/default.md',
		projectId: 'default',
		projectName: 'Default',
		entries: [],
		estimatedTokens: 0,
	},
	totalCount: 0,
	totalEstimatedTokens: 0,
	truncated: false,
};

const populatedSnapshot: MemorySnapshot = {
	globalScope: {
		scope: 'global',
		filePath: 'Lumina/Memory/global.md',
		entries: [{ id: 'm1', content: '한국어 선호', scope: 'global' }],
		estimatedTokens: 12,
	},
	projectScope: {
		scope: 'project',
		filePath: 'Lumina/Memory/projects/novel.md',
		projectId: 'novel',
		projectName: 'Novel',
		entries: [{ id: 'm2', content: '주인공 이름은 서진', scope: 'project' }],
		estimatedTokens: 15,
	},
	totalCount: 2,
	totalEstimatedTokens: 27,
	truncated: false,
};

describe('memoryPromptBuilder', () => {
	describe('buildLongTermMemoryPrompt', () => {
		it('메모리가 비어 있고 쓰기 비활성(canWrite=false)이면 빈 문자열을 반환한다', () => {
			expect(buildLongTermMemoryPrompt(emptySnapshot, { canWrite: false })).toBe('');
		});

		it('메모리가 비어 있어도 쓰기 가능(canWrite=true)이면 지침 블록만 반환한다', () => {
			const block = buildLongTermMemoryPrompt(emptySnapshot, { canWrite: true });
			expect(block).toContain('[Long-Term Memory Instruction]');
			expect(block).not.toContain('<long_term_memory>');
		});

		it('전역과 프로젝트 메모리를 XML 구조로 포맷한다', () => {
			const block = buildLongTermMemoryPrompt(populatedSnapshot, { canWrite: true });
			expect(block).toContain('<long_term_memory>');
			expect(block).toContain('<global_memory>\n- [m1] 한국어 선호\n</global_memory>');
			expect(block).toContain('<project_memory name="Novel">\n- [m2] 주인공 이름은 서진\n</project_memory>');
			expect(block).toContain('[Long-Term Memory Instruction]');
		});

		it('truncated이고 canSearch=true일 때만 lumina_search_memory 안내 라인을 포함한다', () => {
			const truncatedSnapshot: MemorySnapshot = {
				...populatedSnapshot,
				truncated: true,
				omittedCount: 5,
			};
			const withSearch = buildLongTermMemoryPrompt(truncatedSnapshot, {
				canWrite: false,
				canSearch: true,
			});
			expect(withSearch).toContain('5 older memories omitted due to token budget');
			expect(withSearch).toContain('lumina_search_memory');

			const notTruncated = buildLongTermMemoryPrompt(populatedSnapshot, {
				canWrite: false,
				canSearch: true,
			});
			expect(notTruncated).not.toContain('lumina_search_memory');
		});
	});

	describe('injectMemoryIntoSystemMessages', () => {
		it('프롬프트 캐시 유지를 위해 <context> 섹션 직전에 삽입한다', () => {
			const msgs: ChatMessage[] = [
				{
					role: 'system',
					content: 'Base system prompt\n\n<context>\nActive note\n</context>',
				},
				{ role: 'user', content: '안녕' },
			];

			const updated = injectMemoryIntoSystemMessages(msgs, '<long_term_memory>\n...\n</long_term_memory>');
			const sys = updated[0].content as string;
			expect(sys.indexOf('Base system prompt')).toBeLessThan(sys.indexOf('<long_term_memory>'));
			expect(sys.indexOf('<long_term_memory>')).toBeLessThan(sys.indexOf('<context>'));
		});

		it('[이전 대화 요약]이 <context>보다 앞에 있으면 그 직전에 삽입한다', () => {
			const msgs: ChatMessage[] = [
				{
					role: 'system',
					content: 'Base\n\n[이전 대화 요약]\n요약 내용\n\n<context>\n첨부\n</context>',
				},
			];
			const updated = injectMemoryIntoSystemMessages(msgs, '<long_term_memory>mem</long_term_memory>');
			const sys = updated[0].content as string;
			expect(sys.indexOf('<long_term_memory>')).toBeLessThan(sys.indexOf('[이전 대화 요약]'));
		});
	});
});
