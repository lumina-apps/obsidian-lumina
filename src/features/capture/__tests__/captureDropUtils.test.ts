import { describe, it, expect, vi } from 'vitest';
import { TFile, type App } from 'obsidian';
import {
	extractDraggedVaultFiles,
	parseCaptureDropPayload,
	resolveVaultFileFromDroppedLine,
} from '../ui/captureDropUtils';

function makeVaultFile(path: string): TFile {
	const name = path.split('/').pop() ?? path;
	const dot = name.lastIndexOf('.');
	const ext = dot > 0 ? name.slice(dot + 1) : '';
	const basename = dot > 0 ? name.slice(0, dot) : name;
	return Object.assign(new TFile(), { path, name, basename, extension: ext });
}

describe('captureDropUtils', () => {
	it('extractDraggedVaultFiles는 dragManager.draggable의 단일 및 다중 TFile을 추출한다', () => {
		const f1 = makeVaultFile('Docs/a.pdf');
		const f2 = makeVaultFile('Docs/b.docx');

		const singleApp = {
			dragManager: { draggable: { type: 'file', file: f1 } },
		} as unknown as App;
		expect(extractDraggedVaultFiles(singleApp)).toEqual([f1]);

		const multiApp = {
			dragManager: { draggable: { type: 'files', files: [f1, 'not-a-file', f2] } },
		} as unknown as App;
		expect(extractDraggedVaultFiles(multiApp)).toEqual([f1, f2]);

		const emptyApp = {} as unknown as App;
		expect(extractDraggedVaultFiles(emptyApp)).toEqual([]);
	});

	it('resolveVaultFileFromDroppedLine은 obsidian:// URL, 위키링크(별칭/헤딩 포함), 메타데이터 링크 폴백을 해석한다', () => {
		const docx = makeVaultFile('Attachments/sample.docx');
		const linked = makeVaultFile('Folder/guide.pdf');
		const byPathMap = new Map<string, TFile>([[docx.path, docx]]);

		const app = {
			vault: {
				getAbstractFileByPath: vi.fn((p: string) => byPathMap.get(p) ?? null),
			},
			metadataCache: {
				getFirstLinkpathDest: vi.fn((linkpath: string) =>
					linkpath === 'guide.pdf' ? linked : null,
				),
			},
		} as unknown as App;

		expect(
			resolveVaultFileFromDroppedLine(
				app,
				'obsidian://open?vault=MyVault&file=Attachments%2Fsample.docx',
			),
		).toBe(docx);
		expect(
			resolveVaultFileFromDroppedLine(app, '![[guide.pdf#page=2|Alias]]'),
		).toBe(linked);
		expect(resolveVaultFileFromDroppedLine(app, '   ')).toBeNull();
	});

	it('parseCaptureDropPayload는 외부 파일을 최우선 처리하고 텍스트 드롭에서는 URL·중복 제거된 볼트 파일을 분리한다', () => {
		const pdf = makeVaultFile('Docs/paper.pdf');
		const mockFile = { name: 'external.pdf' } as File;

		const app = {
			vault: {
				getAbstractFileByPath: vi.fn((p: string) => (p === pdf.path ? pdf : null)),
			},
			metadataCache: {
				getFirstLinkpathDest: vi.fn(() => null),
			},
		} as unknown as App;

		// 1) OS 외부 파일 우선순위
		const extRes = parseCaptureDropPayload(app, {
			files: [mockFile],
			getData: () => 'https://example.com',
		} as unknown as DataTransfer);
		expect(extRes.externalFiles).toEqual([mockFile]);
		expect(extRes.vaultFiles).toEqual([]);
		expect(extRes.urlLines).toEqual([]);

		// 2) 텍스트 드롭: URL + 중복 볼트 파일 경로
		const textRes = parseCaptureDropPayload(app, {
			files: [],
			getData: (type: string) =>
				type === 'text/plain'
					? [
							'https://example.com/1',
							'[[Docs/paper.pdf]]',
							'obsidian://open?vault=V&file=Docs%2Fpaper.pdf',
							'https://youtube.com/watch?v=abc',
						].join('\n')
					: '',
		} as unknown as DataTransfer);
		expect(textRes.externalFiles).toEqual([]);
		expect(textRes.vaultFiles).toEqual([pdf]);
		expect(textRes.urlLines).toEqual([
			'https://example.com/1',
			'https://youtube.com/watch?v=abc',
		]);
	});
});
