/**
 * voiceNoteWriter.test.ts
 *
 * voiceNoteWriter 순수 유틸리티 및 볼트 I/O 헬퍼 단위 테스트.
 */

import { describe, it, expect, vi } from 'vitest';
import { TFile, type App } from 'obsidian';
import { DEFERRED_AUDIO_EMBED_PLACEHOLDER } from '../llm/voicePrompts';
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

	it('buildVoiceDraftPreviewMarkdown은 지연 오디오 플레이스홀더 치환, 누락 시 상단 폴백, 미리보기/미보관 제거를 처리한다', () => {
		const withPlaceholder = {
			rawTranscript: 'hello',
			segments: [],
			formattedBody: `## Intro\n\n${DEFERRED_AUDIO_EMBED_PLACEHOLDER}\n\n## Summary\n- hello`,
			frontmatter: null,
			suppressAudioEmbed: true,
			suppressRawTranscript: false,
			templateId: 'custom' as const,
			userMemoSnapshot: '',
			pendingAudioBlob: null,
			pendingAudioFilename: null,
			existingAudioVaultPath: null,
			potentialWikiLinkCount: 0,
		};

		// 1) 저장 시 실제 경로가 확정되면 플레이스홀더 위치에 제자리 치환 (상단 중복 삽입 없음)
		const savedInPlace = buildVoiceDraftPreviewMarkdown(
			withPlaceholder,
			'new-note',
			false,
			'Attachments/Voice/saved.webm',
		);
		expect(savedInPlace).toContain('## Intro\n\n![[Attachments/Voice/saved.webm]]\n\n## Summary');
		expect(savedInPlace).not.toContain(DEFERRED_AUDIO_EMBED_PLACEHOLDER);
		expect(savedInPlace.match(/!\[\[Attachments\/Voice\/saved\.webm\]\]/g)).toHaveLength(1);

		// 2) 저장 전 미리보기 / discard 모드(audioVaultPath=null)에서는 플레이스홀더를 깔끔히 제거
		const previewOnly = buildVoiceDraftPreviewMarkdown(withPlaceholder, 'new-note', false, null);
		expect(previewOnly).not.toContain(DEFERRED_AUDIO_EMBED_PLACEHOLDER);
		expect(previewOnly).not.toContain('\n\n\n');

		// 3) LLM이 플레이스홀더를 누락했더라도 suppressAudioEmbed=true + 오디오 경로 확정 시 상단 임베드 폴백
		const droppedPlaceholder = {
			...withPlaceholder,
			formattedBody: '## Summary\n- hello',
		};
		const fallbackSaved = buildVoiceDraftPreviewMarkdown(
			droppedPlaceholder,
			'new-note',
			false,
			'Attachments/Voice/fallback.webm',
		);
		expect(fallbackSaved.startsWith('![[Attachments/Voice/fallback.webm]]')).toBe(true);
	});

	it('writeVoiceResultToNote는 targetEditor가 null일 때 fallbackReplaceRange가 정확히 일치하면 해당 구간만 치환하고, 불일치하면 파일 끝에 추가한다', async () => {
		const targetFile = new TFile();
		targetFile.path = 'Notes/NoteA.md';
		targetFile.extension = 'md';

		let fileContent = '# Note A\r\n임시 전사 조각\r\n하단 메모';
		const modify = vi.fn(async (_f: TFile, next: string) => {
			fileContent = next;
		});
		const app = {
			vault: {
				read: vi.fn(async () => fileContent),
				modify,
			},
		} as unknown as App;

		// 1) 좌표와 expectedText가 정확히 일치하면 해당 구간만 CRLF 보존하며 치환
		await writeVoiceResultToNote({
			app,
			markdown: '## 정리\n- 최종 본문',
			targetEditor: null,
			targetFile,
			liveInsertStart: null,
			liveInsertEnd: null,
			fallbackReplaceRange: {
				from: { line: 1, ch: 0 },
				to: { line: 1, ch: 8 },
				expectedText: '임시 전사 조각',
			},
		});

		expect(fileContent).toBe('# Note A\r\n## 정리\r\n- 최종 본문\r\n하단 메모');

		// 2) expectedText가 불일치하면 기존 본문을 덮어쓰지 않고 파일 끝에 안전 추가
		fileContent = '# Note A\n수정된 다른 내용';
		await writeVoiceResultToNote({
			app,
			markdown: '## 추가 정리',
			targetEditor: null,
			targetFile,
			liveInsertStart: null,
			liveInsertEnd: null,
			fallbackReplaceRange: {
				from: { line: 1, ch: 0 },
				to: { line: 1, ch: 8 },
				expectedText: '존재하지 않는 원문',
			},
		});

		expect(fileContent).toBe('# Note A\n수정된 다른 내용\n\n## 추가 정리\n');
	});
});
