import { describe, it, expect } from 'vitest';
import type { ChatMessage } from '../types/llm.types';
import {
	SYSTEM_CONTEXT_MARKER,
	SYSTEM_SUMMARY_MARKER,
	findSystemDynamicSectionIndex,
	injectBlockIntoSystemMessages,
	insertBeforeSystemDynamicSections,
} from './systemPromptUtils';

describe('systemPromptUtils', () => {
	it('findSystemDynamicSectionIndex()는 가장 먼저 등장하는 동적 섹션 마커 위치를 반환한다', () => {
		expect(findSystemDynamicSectionIndex('기본 프롬프트')).toBe(-1);
		expect(findSystemDynamicSectionIndex(`A\n${SYSTEM_CONTEXT_MARKER}ctx`)).toBe(2);
		expect(findSystemDynamicSectionIndex(`A\n${SYSTEM_SUMMARY_MARKER}sum`)).toBe(2);
		expect(
			findSystemDynamicSectionIndex(`Base\n\n${SYSTEM_SUMMARY_MARKER}sum\n\n${SYSTEM_CONTEXT_MARKER}ctx`),
		).toBe(6);
		expect(
			findSystemDynamicSectionIndex(`Base\n\n${SYSTEM_CONTEXT_MARKER}ctx\n\n${SYSTEM_SUMMARY_MARKER}sum`),
		).toBe(6);
	});

	it('insertBeforeSystemDynamicSections()는 append-paragraph와 append-raw 모드를 정확히 구분한다', () => {
		expect(insertBeforeSystemDynamicSections('Base\n\n', '  Block  ', 'append-paragraph')).toBe(
			'Base\n\nBlock',
		);
		expect(insertBeforeSystemDynamicSections('', 'Block', 'append-paragraph')).toBe('Block');
		expect(insertBeforeSystemDynamicSections('Base', '\n\nRawBlock', 'append-raw')).toBe(
			'Base\n\nRawBlock',
		);
		expect(insertBeforeSystemDynamicSections('Base', 'RawBlock', 'append-raw')).toBe(
			'BaseRawBlock',
		);
	});

	it('insertBeforeSystemDynamicSections()는 동적 섹션 마커 직전에 블록을 삽입한다', () => {
		const content = `Base\n\n${SYSTEM_CONTEXT_MARKER}note\n</context>`;
		expect(insertBeforeSystemDynamicSections(content, '\n\nToolBlock', 'append-raw')).toBe(
			`Base\n\nToolBlock\n\n${SYSTEM_CONTEXT_MARKER}note\n</context>`,
		);
		expect(
			insertBeforeSystemDynamicSections(`${SYSTEM_SUMMARY_MARKER}sum`, 'MemBlock', 'append-paragraph'),
		).toBe(`MemBlock\n\n${SYSTEM_SUMMARY_MARKER}sum`);
	});

	it('injectBlockIntoSystemMessages()는 원본 배열/객체를 변이하지 않고 불변 복사본을 반환한다', () => {
		const original: ChatMessage[] = [
			{ role: 'system', content: `Base\n\n${SYSTEM_CONTEXT_MARKER}note` },
			{ role: 'user', content: 'hi' },
		];
		const updated = injectBlockIntoSystemMessages(original, '  AddedBlock  ');
		expect(updated).not.toBe(original);
		expect(updated[0]).not.toBe(original[0]);
		expect(original[0].content).toBe(`Base\n\n${SYSTEM_CONTEXT_MARKER}note`);
		expect(updated[0].content).toBe(`Base\n\nAddedBlock\n\n${SYSTEM_CONTEXT_MARKER}note`);

		expect(injectBlockIntoSystemMessages(original, '   ')).toBe(original);

		const noSys: ChatMessage[] = [{ role: 'user', content: 'hi' }];
		const withSys = injectBlockIntoSystemMessages(noSys, 'Block');
		expect(noSys).toHaveLength(1);
		expect(withSys).toEqual([
			{ role: 'system', content: 'Block' },
			{ role: 'user', content: 'hi' },
		]);
	});
});
