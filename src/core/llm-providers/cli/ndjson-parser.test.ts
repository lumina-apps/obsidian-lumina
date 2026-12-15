import { describe, it, expect } from 'vitest';
import {
	stripAnsiCodes,
	extractTextFromUnknown,
	isDuplicateCliSnapshotText,
	parseRawCliLine,
	NdjsonParser,
	extractPatchFileActions,
	extractCandidateFilePaths,
	inferFileEditEventsFromToolCall,
	mergeCliTokenUsage,
} from './ndjson-parser';

describe('ndjson-parser', () => {
	it('stripAnsiCodes는 ANSI CSI/OSC 시퀀스와 캐리지 리턴을 제거한다', () => {
		const input = '\u001b[32mHello\u001b[0m \u001b]8;;https://example.com\u001b\\link\u001b]8;;\u001b\\\r\n';
		expect(stripAnsiCodes(input)).toBe('Hello link\n');
	});

	it('extractTextFromUnknown은 중첩 구조, part/item/delta 및 배열에서 텍스트를 추출한다', () => {
		expect(extractTextFromUnknown(null)).toBe('');
		expect(extractTextFromUnknown(42)).toBe('42');
		expect(extractTextFromUnknown({ part: { text: '\u001b[31mpart\u001b[0m' } })).toBe('part');
		expect(extractTextFromUnknown({ item: { message: 'codex msg' } })).toBe('codex msg');
		expect(extractTextFromUnknown({ delta: { content: 'delta chunk' } })).toBe('delta chunk');
		expect(extractTextFromUnknown([{ text: 'first' }, { content: [{ text: 'second' }] }])).toBe('first\nsecond');
	});

	it('isDuplicateCliSnapshotText는 스트리밍 후 스냅샷 중복 여부만 true로 판별한다', () => {
		expect(isDuplicateCliSnapshotText('Hello world', { type: 'text', content: 'Hello world', raw: { type: 'result' } })).toBe(true);
		expect(isDuplicateCliSnapshotText('Hello world', { type: 'text', content: 'Hello world', raw: { type: 'delta' } })).toBe(false);
		expect(isDuplicateCliSnapshotText('Hello', { type: 'text', content: '   ', raw: { type: 'assistant' } })).toBe(true);
		expect(isDuplicateCliSnapshotText('', { type: 'text', content: 'Hello', raw: { type: 'result' } })).toBe(false);
	});

	it('parseRawCliLine은 thinking, read, edit, bash, search 및 일반 텍스트를 구분한다', () => {
		expect(parseRawCliLine('   ', {})).toBeNull();
		expect(parseRawCliLine('Thinking: checking config', {})).toEqual({
			type: 'thinking',
			content: 'checking config\n',
			raw: {},
		});
		expect(parseRawCliLine('Reading file src/main.ts', {})?.toolCall).toEqual({
			name: 'Read',
			arguments: { path: 'src/main.ts' },
		});
		expect(parseRawCliLine('Updating src/app.ts', {})?.toolCall).toEqual({
			name: 'Edit',
			arguments: { path: 'src/app.ts' },
		});
		expect(parseRawCliLine('Running $ npm test', {})?.toolCall).toEqual({
			name: 'Bash',
			arguments: { command: 'npm test' },
		});
		expect(parseRawCliLine('Searching for TODO', {})?.toolCall).toEqual({
			name: 'Search',
			arguments: { query: 'TODO' },
		});
		expect(parseRawCliLine('Plain line', {})).toEqual({
			type: 'text',
			content: 'Plain line\n',
			raw: {},
		});
	});

	it('NdjsonParser는 분할된 청크, ANSI JSON, 임베디드 다중 JSON, flush/reset을 처리한다', () => {
		const parser = new NdjsonParser();

		expect(parser.parseChunk('{"type":"start"}\n{"partial":')).toEqual([{ type: 'start' }]);
		expect(parser.parseChunk('true}\n\u001b[33m{"ansi":1}\u001b[0m\n')).toEqual([
			{ partial: true },
			{ ansi: 1 },
		]);
		expect(parser.parseChunk('INFO {"a":1} trailing {"b":"{\\"escaped\\"}"}\nplain text\n')).toEqual([
			{ a: 1 },
			{ b: '{"escaped"}' },
			{ rawText: 'plain text' },
		]);

		expect(parser.parseChunk('{"unterminated":123}')).toEqual([]);
		expect(parser.flush()).toEqual([{ unterminated: 123 }]);

		parser.parseChunk('dangling');
		parser.reset();
		expect(parser.flush()).toEqual([]);
	});

	it('extractPatchFileActions, extractCandidateFilePaths, inferFileEditEventsFromToolCall이 경로와 작업을 추론한다', () => {
		const patch = [
			'*** Add File: a.md',
			'*** Update File: b.md',
			'*** Delete File: c.md',
			'*** Update File: b.md',
		].join('\n');

		expect(extractPatchFileActions(patch)).toEqual([
			{ path: 'a.md', action: 'create' },
			{ path: 'b.md', action: 'modify' },
			{ path: 'c.md', action: 'delete' },
		]);
		expect(extractCandidateFilePaths('apply_patch', { file_path: 'root.md', patchText: patch })).toEqual([
			'root.md',
			'a.md',
			'b.md',
			'c.md',
		]);

		expect(inferFileEditEventsFromToolCall('apply_patch', { patchText: patch }, 'raw')).toHaveLength(3);
		expect(inferFileEditEventsFromToolCall('bash', { path: 'a.md' }, 'raw')).toEqual([]);
		expect(inferFileEditEventsFromToolCall('delete_file', { path: 'old.md' }, 'raw')).toEqual([
			{ type: 'file_edit', fileEdit: { path: 'old.md', action: 'delete' }, raw: 'raw' },
		]);
		expect(inferFileEditEventsFromToolCall('write_file', { filePath: 'new.md' }, 'raw')).toEqual([
			{ type: 'file_edit', fileEdit: { path: 'new.md', action: 'modify' }, raw: 'raw' },
		]);
	});

	it('mergeCliTokenUsage는 0으로 덮어쓰지 않고 캐시 포함 총합 불변식을 유지한다', () => {
		const first = mergeCliTokenUsage(undefined, {
			inputTokens: 100,
			outputTokens: 20,
			cacheReadTokens: 80,
		});
		expect(first).toEqual({
			inputTokens: 100,
			outputTokens: 20,
			totalTokens: 120,
			cacheReadTokens: 80,
		});

		const second = mergeCliTokenUsage(first, {
			inputTokens: 50,
			outputTokens: 40,
			cacheCreationTokens: 30,
		});
		expect(second).toEqual({
			inputTokens: 110,
			outputTokens: 40,
			totalTokens: 150,
			cacheReadTokens: 80,
			cacheCreationTokens: 30,
		});
	});
});
