import { describe, it, expect } from 'vitest';
import { isExcluded, isIncluded, isSensitiveConfigPath } from './exclusions';

describe('exclusions', () => {
	it('should exclude default excluded paths like templates, chatHistory, backups', () => {
		expect(isExcluded('templates/daily.md', [])).toBe(true);
		expect(isExcluded('Templates/weekly.md', [])).toBe(true);
		expect(isExcluded('_templates/note.md', [])).toBe(true);
		expect(isExcluded('chatHistory/session.json', [])).toBe(true);
		expect(isExcluded('backups/2026-01-01.zip', [])).toBe(true);
	});

	it('should not exclude normal notes by default', () => {
		expect(isExcluded('Notes/daily.md', [])).toBe(false);
		expect(isExcluded('Work/ProjectA/readme.md', [])).toBe(false);
	});

	it('should exclude user-specified paths', () => {
		expect(isExcluded('private/secret.md', ['private'])).toBe(true);
		expect(isExcluded('archive/2024/doc.md', ['archive/2024'])).toBe(true);
		expect(isExcluded('other/doc.md', ['archive/2024'])).toBe(false);
	});

	it('should NOT exclude everything when user paths contain empty string or slash', () => {
		expect(isExcluded('Notes/important.md', [''])).toBe(false);
		expect(isExcluded('Notes/important.md', ['   '])).toBe(false);
		expect(isExcluded('Notes/important.md', ['/'])).toBe(false);
		expect(isExcluded('Notes/important.md', ['\\'])).toBe(false);
		expect(isExcluded('Notes/important.md', ['', 'private'])).toBe(false);
		expect(isExcluded('private/secret.md', ['', 'private'])).toBe(true);
	});

	it('isIncluded should return true when includePaths is empty or contains slash', () => {
		expect(isIncluded('Notes/any.md', [])).toBe(true);
		expect(isIncluded('Notes/any.md', ['/'])).toBe(true);
		expect(isIncluded('Notes/any.md', [''])).toBe(true);
	});

	it('isIncluded should only return true for matching paths when includePaths is set', () => {
		expect(isIncluded('ProjectA/note.md', ['ProjectA'])).toBe(true);
		expect(isIncluded('ProjectB/note.md', ['ProjectA'])).toBe(false);
	});

	it('should correctly handle leading slashes, trailing slashes, and Windows backslashes in user paths', () => {
		expect(isExcluded('templates/daily.md', ['/templates'])).toBe(true);
		expect(isExcluded('templates/daily.md', ['templates/'])).toBe(true);
		expect(isExcluded('templates\\daily.md', ['templates'])).toBe(true);
		expect(isExcluded('templates/daily.md', ['templates\\'])).toBe(true);
		expect(isIncluded('ProjectA/note.md', ['/ProjectA'])).toBe(true);
		expect(isIncluded('ProjectA/note.md', ['ProjectA/'])).toBe(true);
		expect(isIncluded('ProjectA\\note.md', ['ProjectA'])).toBe(true);
	});

	it('should support wildcard glob patterns in excluded and included paths', () => {
		expect(isExcluded('drawings/sketch.excalidraw.md', ['*.excalidraw.md'])).toBe(true);
		expect(isExcluded('sketch.excalidraw.md', ['*.excalidraw.md'])).toBe(true);
		expect(isExcluded('notes/regular.md', ['*.excalidraw.md'])).toBe(false);
		expect(isExcluded('2026/archive/old.md', ['**/archive/**'])).toBe(true);
		expect(isExcluded('archive/old.md', ['**/archive/**'])).toBe(true);
		expect(isExcluded('notes/active.md', ['**/archive/**'])).toBe(false);
	});

	it('opencode.json을 기본 제외 경로에 포함하고 isSensitiveConfigPath로 민감 설정·숨김 경로를 판별한다', () => {
		expect(isExcluded('opencode.json', [])).toBe(true);
		expect(isSensitiveConfigPath('opencode.json')).toBe(true);
		expect(isSensitiveConfigPath('OpenCode.json')).toBe(true);
		expect(isSensitiveConfigPath('codex.json')).toBe(true);
		expect(isSensitiveConfigPath('.claude/mcp.json')).toBe(true);
		expect(isSensitiveConfigPath('.cursor/mcp.json')).toBe(true);
		expect(isSensitiveConfigPath('.codex/config.toml')).toBe(true);
		expect(isSensitiveConfigPath('.obsidian/plugins/lumina/data.json', '.obsidian')).toBe(true);
		expect(isSensitiveConfigPath('custom-cfg/daily-notes.json', 'custom-cfg')).toBe(true);
		expect(isSensitiveConfigPath('Notes/daily.md', '.obsidian')).toBe(false);
		expect(isSensitiveConfigPath('notes/opencode.json', '.obsidian')).toBe(false);
	});
});
