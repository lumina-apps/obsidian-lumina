import { describe, it, expect, vi } from 'vitest';
import { TFile, type App } from 'obsidian';
import { connectGraphNotesWithWikilink } from './graphLinkConnector';

function makeFile(path: string): TFile {
	const name = path.split('/').pop() ?? path;
	const basename = name.replace(/\.md$/i, '');
	return Object.assign(new TFile(), { path, name, basename, extension: 'md' });
}

function makeVaultHarness(initial: Record<string, string>) {
	const contents = { ...initial };
	const files = new Map<string, TFile>();
	for (const path of Object.keys(initial)) {
		files.set(path, makeFile(path));
	}

	const app = {
		vault: {
			getAbstractFileByPath: vi.fn((p: string) => files.get(p) ?? null),
			read: vi.fn(async (f: TFile) => contents[f.path] ?? ''),
			modify: vi.fn(async (f: TFile, next: string) => {
				contents[f.path] = next;
			}),
		},
	} as unknown as App;

	return { app, contents };
}

describe('graphLinkConnector - connectGraphNotesWithWikilink', () => {
	it('source-to-target 단방향 연결 시 source 파일에만 위키링크를 추가한다', async () => {
		const { app, contents } = makeVaultHarness({
			'Notes/A.md': 'Note A body\n',
			'Notes/B.md': 'Note B body\n',
		});

		const res = await connectGraphNotesWithWikilink(app, 'Notes/A.md', 'Notes/B.md', 'source-to-target');
		expect(res).toEqual({
			updatedPaths: ['Notes/A.md'],
			alreadyLinkedPaths: [],
			missingPaths: [],
		});
		expect(contents['Notes/A.md']).toBe('Note A body\n- [[B]]\n');
		expect(contents['Notes/B.md']).toBe('Note B body\n');
	});

	it('bidirectional 양방향 연결 시 이미 링크가 있는 쪽은 건너뛰고 CRLF를 보존한다', async () => {
		const { app, contents } = makeVaultHarness({
			'Notes/A.md': 'Already links [[B]] here.\r\n',
			'Notes/B.md': 'Line 1\r\nLine 2\r\n',
		});

		const res = await connectGraphNotesWithWikilink(app, 'Notes/A.md', 'Notes/B.md', 'bidirectional');
		expect(res).toEqual({
			updatedPaths: ['Notes/B.md'],
			alreadyLinkedPaths: ['Notes/A.md'],
			missingPaths: [],
		});
		expect(contents['Notes/B.md']).toBe('Line 1\r\nLine 2\r\n- [[A]]\r\n');
	});

	it('대상 파일이 없으면 missingPaths에 기록한다', async () => {
		const { app } = makeVaultHarness({});
		const res = await connectGraphNotesWithWikilink(app, 'MissingA.md', 'MissingB.md', 'target-to-source');
		expect(res).toEqual({
			updatedPaths: [],
			alreadyLinkedPaths: [],
			missingPaths: ['MissingB.md'],
		});
	});
});
