/**
 * voiceNoteWriter.test.ts
 *
 * voiceNoteWriter 순수 유틸리티 및 볼트 I/O 헬퍼 단위 테스트.
 */

import { describe, it, expect, vi } from 'vitest';
import { TFile, type App } from 'obsidian';
import {
	computeEndPosition,
	formatDateStampForFile,
	mimeFromAudioExtension,
	replaceMarkdownBlockPreservingEol,
	saveAudioToVault,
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
});
