/** @vitest-environment jsdom */
import { describe, it, expect, vi } from 'vitest';
import { TFile, type App } from 'obsidian';
import {
	extractDraggedVaultFiles,
	isFileOrVaultDrag,
	isSupportedExternalAudioFile,
	resolveVaultFileFromDroppedLine,
	resolveVoiceDropPayload,
} from '../ui/voiceDropUtils';

function makeVaultFile(path: string): TFile {
	const file = new TFile();
	file.path = path;
	file.name = path.split('/').pop() ?? path;
	const dot = file.name.lastIndexOf('.');
	file.extension = dot >= 0 ? file.name.slice(dot + 1) : '';
	file.basename = dot >= 0 ? file.name.slice(0, dot) : file.name;
	return file;
}

function makeMockApp(files: TFile[], draggable?: unknown): App {
	const byPath = new Map(files.map((f) => [f.path, f]));
	const byName = new Map(files.map((f) => [f.name, f]));
	return {
		dragManager: draggable !== undefined ? { draggable } : undefined,
		vault: {
			getAbstractFileByPath: (p: string) => byPath.get(p) ?? null,
		},
		metadataCache: {
			getFirstLinkpathDest: (linkpath: string) => byPath.get(linkpath) ?? byName.get(linkpath) ?? null,
		},
	} as unknown as App;
}

describe('voiceDropUtils', () => {
	it('OS 외부 .webm 파일은 MIME이 video/webm이거나 비어 있어도 지원 오디오로 판별한다', () => {
		const videoWebm = new File(['data'], 'recording_2026.webm', { type: 'video/webm' });
		const emptyMimeWebm = new File(['data'], 'clip.WEBM', { type: '' });
		const audioOnly = new File(['data'], 'blob', { type: 'audio/ogg' });
		const markdown = new File(['# hi'], 'note.md', { type: 'text/markdown' });
		const noExt = new File(['abc'], 'README', { type: '' });

		expect(isSupportedExternalAudioFile(videoWebm)).toBe(true);
		expect(isSupportedExternalAudioFile(emptyMimeWebm)).toBe(true);
		expect(isSupportedExternalAudioFile(audioOnly)).toBe(true);
		expect(isSupportedExternalAudioFile(markdown)).toBe(false);
		expect(isSupportedExternalAudioFile(noExt)).toBe(false);
	});

	it('Obsidian 내부 dragManager.draggable의 단일/다중 볼트 오디오 파일을 추출한다', () => {
		const webm = makeVaultFile('Attachments/Voice/recording_1.webm');
		const md = makeVaultFile('Notes/memo.md');

		const singleApp = makeMockApp([webm], { type: 'file', file: webm });
		expect(extractDraggedVaultFiles(singleApp)).toEqual([webm]);
		expect(isFileOrVaultDrag(singleApp, null)).toBe(true);
		expect(resolveVoiceDropPayload(singleApp, null)).toEqual({
			kind: 'vault-file',
			file: webm,
		});

		const multiApp = makeMockApp([md, webm], { type: 'files', files: [md, 'invalid', webm] });
		expect(extractDraggedVaultFiles(multiApp)).toEqual([md, webm]);
		expect(resolveVoiceDropPayload(multiApp, null)).toEqual({
			kind: 'vault-file',
			file: webm,
		});
	});

	it('obsidian:// URI, ![[임베드]], [[위키링크]], 마크다운 링크에서 볼트 .webm 파일을 해석한다', () => {
		const webm = makeVaultFile('Attachments/Voice/회의 녹음+1.webm');
		const app = makeMockApp([webm]);

		const uri = 'obsidian://open?vault=Test&file=Attachments%2FVoice%2F%ED%9A%8C%EC%9D%98%20%EB%85%B9%EC%9D%8C+1.webm';
		expect(resolveVaultFileFromDroppedLine(app, uri)).toBe(webm);
		expect(resolveVaultFileFromDroppedLine(app, '![[Attachments/Voice/회의 녹음+1.webm]]')).toBe(webm);
		expect(resolveVaultFileFromDroppedLine(app, '[[회의 녹음+1.webm|녹음]]')).toBe(webm);
		expect(resolveVaultFileFromDroppedLine(app, '[녹음](Attachments/Voice/회의%20녹음+1.webm)')).toBe(webm);

		const dt = {
			files: [],
			types: ['text/plain'],
			getData: vi.fn((type: string) => (type === 'text/plain' ? uri : '')),
		} as unknown as DataTransfer;
		expect(resolveVoiceDropPayload(app, dt)).toEqual({
			kind: 'vault-file',
			file: webm,
		});
	});

	it('미지원 확장자 파일 드롭 시 unsupported 결과를 반환하고, 일반 텍스트는 none을 반환한다', () => {
		const md = makeVaultFile('Notes/daily.md');
		const appWithMdDrag = makeMockApp([md], { type: 'file', file: md });
		expect(resolveVoiceDropPayload(appWithMdDrag, null)).toEqual({
			kind: 'unsupported',
			ext: 'md',
		});

		const app = makeMockApp([md]);
		const dtExternalMd = {
			files: [new File(['# doc'], 'doc.md', { type: 'text/markdown' })],
			types: ['Files'],
			getData: () => '',
		} as unknown as DataTransfer;
		expect(resolveVoiceDropPayload(app, dtExternalMd)).toEqual({
			kind: 'unsupported',
			ext: 'md',
		});

		const dtPlainText = {
			files: [],
			types: ['text/plain'],
			getData: (type: string) => (type === 'text/plain' ? '그냥 일반 텍스트' : ''),
		} as unknown as DataTransfer;
		expect(resolveVoiceDropPayload(app, dtPlainText)).toEqual({ kind: 'none' });
	});
});
