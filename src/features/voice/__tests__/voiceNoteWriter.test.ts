/**
 * voiceNoteWriter.test.ts
 *
 * voiceNoteWriter 순수 유틸리티 및 볼트 I/O 헬퍼 단위 테스트.
 */

import { describe, it, expect, vi } from 'vitest';
import { TFile, type App } from 'obsidian';
import {
	buildVoiceDraftPreviewMarkdown,
	computeEndPosition,
	formatDateStampForFile,
	mimeFromAudioExtension,
	replaceMarkdownBlockPreservingEol,
	resolveVoiceNewNotePath,
	saveAudioToVault,
	undoVoiceReviewOutput,
	writeVoiceResultToNote,
} from '../voiceNoteWriter';

describe('voiceNoteWriter', () => {
	it('computeEndPosition은 단일 줄과 다중 줄 텍스트의 끝 좌표를 정확히 계산한다', () => {
		expect(computeEndPosition({ line: 2, ch: 5 }, 'hello')).toEqual({ line: 2, ch: 10 });
		expect(computeEndPosition({ line: 2, ch: 5 }, 'first\nsecond line')).toEqual({
			line: 3,
			ch: 11,
		});
	});

	it('mimeFromAudioExtension과 formatDateStampForFile은 올바른 포맷을 반환한다', () => {
		expect(mimeFromAudioExtension('M4A')).toBe('audio/mp4');
		expect(mimeFromAudioExtension('mp3')).toBe('audio/mpeg');
		expect(mimeFromAudioExtension('wav')).toBe('audio/wav');
		expect(mimeFromAudioExtension('ogg')).toBe('audio/ogg');
		expect(mimeFromAudioExtension('unknown')).toBe('audio/webm');

		const d = new Date(2026, 0, 5, 9, 4, 3);
		expect(formatDateStampForFile(d)).toBe('2026-01-05_090403');
	});

	it('replaceMarkdownBlockPreservingEol은 CRLF 노트의 줄바꿈 형식을 보존하면서 치환한다', () => {
		const content = '# Title\r\n\r\nLine A\r\nLine B\r\n';
		const res = replaceMarkdownBlockPreservingEol(content, 'Line A\nLine B', 'Replaced\nLine');

		expect(res.replaced).toBe(true);
		expect(res.updated).toBe('# Title\r\n\r\nReplaced\r\nLine\r\n');
	});

	it('saveAudioToVault는 기존 파일과 경로 충돌 시 타임스탬프 접미사를 붙여 저장한다', async () => {
		const existingFile = new TFile();
		existingFile.path = 'Attachments/Voice/clip.webm';
		const createBinary = vi.fn().mockResolvedValue(undefined);
		const mockApp = {
			vault: {
				getAllLoadedFiles: () => [existingFile],
				getAbstractFileByPath: (p: string) =>
					p === 'Attachments/Voice' ? { path: 'Attachments/Voice' } : null,
				createFolder: vi.fn().mockResolvedValue(undefined),
				createBinary,
			},
		} as unknown as App;

		const blob = new Blob([new Uint8Array([1, 2, 3])], { type: 'audio/webm' });
		const savedPath = await saveAudioToVault(mockApp, blob, 'clip.webm', 'Attachments/Voice');

		expect(savedPath).toMatch(/^Attachments\/Voice\/clip_\d+\.webm$/);
		expect(createBinary).toHaveBeenCalledTimes(1);
		expect(createBinary.mock.calls[0][0]).toBe(savedPath);
	});

	it('writeVoiceResultToNote는 daily-note 출력 대상일 때 오늘 데일리노트에 삽입하고 Undo 시 파일을 삭제하지 않는다', async () => {
		let dailyContent = '# Daily\n\n## 저널\n- 기존 메모';
		const dailyFile = new TFile();
		dailyFile.path = '2026-12-25.md';
		dailyFile.name = '2026-12-25.md';
		dailyFile.extension = 'md';
		const trashSpy = vi.fn().mockResolvedValue(undefined);
		const app = {
			vault: {
				configDir: '',
				getAbstractFileByPath: vi.fn((p: string) => (p === dailyFile.path ? dailyFile : null)),
				read: vi.fn(async () => dailyContent),
				modify: vi.fn(async (_f: TFile, next: string) => {
					dailyContent = next;
				}),
				create: vi.fn(async (_p: string, initial: string) => {
					dailyContent = initial;
					return dailyFile;
				}),
				createFolder: vi.fn().mockResolvedValue(undefined),
			},
			fileManager: {
				trashFile: trashSpy,
			},
		} as unknown as App;

		vi.useFakeTimers();
		vi.setSystemTime(new Date(2026, 11, 25, 19, 30, 0));
		try {
			const res = await writeVoiceResultToNote({
				app,
				markdown: '### 19:30\n- 오늘 메모',
				targetEditor: null,
				targetFile: null,
				liveInsertStart: null,
				liveInsertEnd: null,
				outputTarget: 'daily-note',
				dailyNoteHeading: '저널',
			});

			expect(res.targetFilePath).toBe('2026-12-25.md');
			expect(res.createdNewFile).toBe(false);
			expect(dailyContent).toContain('## 저널\n- 기존 메모\n### 19:30\n- 오늘 메모');

			await undoVoiceReviewOutput(app, null, {
				templateId: 'daily-journal',
				formattedMarkdown: '### 19:30\n- 오늘 메모',
				rawTranscript: '오늘 메모',
				segments: [],
				userMemoSnapshot: '',
				audioVaultPath: null,
				targetFilePath: res.targetFilePath,
				createdNewFile: res.createdNewFile,
			});

			expect(trashSpy).not.toHaveBeenCalled();
			expect(dailyContent).toContain('- 기존 메모');
			expect(dailyContent).not.toContain('### 19:30');
		} finally {
			vi.useRealTimers();
		}
	});

	it('resolveVoiceNewNotePath는 폴더·제목 지정 및 충돌 회피 번호를 부여한다', () => {
		const existing = new TFile();
		existing.path = 'Inbox/Voice/회의록.md';
		const mockApp = {
			vault: {
				getAllLoadedFiles: () => [existing],
			},
		} as unknown as App;

		expect(resolveVoiceNewNotePath(mockApp, 'Inbox/Voice', '회의록')).toBe('Inbox/Voice/회의록 2.md');
		expect(
			resolveVoiceNewNotePath(mockApp, 'Inbox/Voice', '', new Date(2026, 0, 5, 9, 4, 3)),
		).toBe('Inbox/Voice/Voice Note 2026-01-05_090403.md');
	});

	it('writeVoiceResultToNote는 openInNewTab=true일 때 새 탭으로 열고 폴더를 자동 생성한다', async () => {
		const openFile = vi.fn().mockResolvedValue(undefined);
		const getLeaf = vi.fn(() => ({ openFile }));
		const createFolder = vi.fn().mockResolvedValue(undefined);
		const created = new TFile();
		created.path = 'Inbox/Voice/My Note.md';
		const app = {
			vault: {
				getAllLoadedFiles: () => [],
				getAbstractFileByPath: vi.fn(() => null),
				createFolder,
				create: vi.fn().mockResolvedValue(created),
			},
			workspace: { getLeaf },
		} as unknown as App;

		const res = await writeVoiceResultToNote({
			app,
			markdown: '# My Note',
			targetEditor: null,
			targetFile: null,
			liveInsertStart: null,
			liveInsertEnd: null,
			noteFolder: 'Inbox/Voice',
			noteTitle: 'My Note',
			openInNewTab: true,
		});

		expect(res.targetFilePath).toBe('Inbox/Voice/My Note.md');
		expect(res.createdNewFile).toBe(true);
		expect(createFolder).toHaveBeenCalled();
		expect(getLeaf).toHaveBeenCalledWith('tab');
		expect(openFile).toHaveBeenCalledWith(created);
	});

	it('buildVoiceDraftPreviewMarkdown은 new-note 저장 모드에서만 frontmatter를 결합한다', () => {
		const draft = {
			rawTranscript: 'hello',
			segments: [],
			formattedBody: '## Summary\n- hello',
			frontmatter: { tags: ['voice'] },
			templateId: 'clean' as const,
			userMemoSnapshot: '',
			pendingAudioBlob: null,
			pendingAudioFilename: null,
			existingAudioVaultPath: null,
			potentialWikiLinkCount: 0,
		};
		expect(buildVoiceDraftPreviewMarkdown(draft, 'new-note', false)).toContain('tags:');
		expect(buildVoiceDraftPreviewMarkdown(draft, 'existing-note', false)).not.toContain('tags:');
		expect(buildVoiceDraftPreviewMarkdown(draft, 'daily-note', false)).not.toContain('tags:');
	});
});
