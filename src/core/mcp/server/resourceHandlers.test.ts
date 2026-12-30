import { beforeEach, describe, expect, it, vi } from 'vitest';
import { TFile } from 'obsidian';
import {
	RECENT_RESOURCE_LIMIT,
	handleListResources,
	handleListResourceTemplates,
	handleReadResource,
} from './resourceHandlers';
import { PathGuard } from './pathGuard';
import type { ToolHandlerContext } from './toolTypes';

vi.mock('./handlerHelpers', async (importOriginal) => {
	const actual = await importOriginal<typeof import('./handlerHelpers')>();
	return {
		...actual,
		getDailyNotePath: vi.fn(async (_app: unknown, targetDate?: string) => {
			if (targetDate && !/^\d{4}-\d{2}-\d{2}$/.test(targetDate)) {
				throw new Error(`Invalid date format: "${targetDate}"`);
			}
			return targetDate ? `Daily/${targetDate}.md` : 'Daily/2026-12-30.md';
		}),
	};
});

function createFile(path: string, mtime = 1000): TFile {
	const file = new TFile();
	file.path = path;
	file.basename = path.replace(/^.*[\\/]/, '').replace(/\.[^/.]+$/, '');
	file.extension = path.split('.').pop() ?? '';
	file.stat = { size: 100, ctime: mtime, mtime };
	return file;
}

describe('resourceHandlers', () => {
	let files: Map<string, { file: TFile; content: string }>;
	let activeFile: TFile | null;
	let ctx: ToolHandlerContext;
	let pathGuard: PathGuard;

	beforeEach(() => {
		files = new Map();
		activeFile = null;
		pathGuard = new PathGuard();

		const addFile = (path: string, content: string, mtime = 1000) => {
			files.set(path, { file: createFile(path, mtime), content });
		};

		addFile('Notes/Hello.md', 'Hello World', 5000);
		addFile('Daily/2026-12-30.md', 'Today diary', 4000);
		addFile('Private/secret.md', 'Top secret', 6000);
		addFile('.obsidian/app.json', '{}', 7000);
		addFile('Images/pic.png', 'binary', 3000);
		activeFile = files.get('Notes/Hello.md')?.file ?? null;

		ctx = {
			plugin: {
				app: {
					vault: {
						configDir: '.obsidian',
						getAbstractFileByPath: (path: string) => files.get(path)?.file ?? null,
						getMarkdownFiles: () =>
							Array.from(files.values())
								.map((e) => e.file)
								.filter((f) => f.extension === 'md'),
						read: vi.fn(async (file: TFile) => files.get(file.path)?.content ?? ''),
					},
					workspace: {
						getActiveFile: () => activeFile,
					},
				},
				settings: {
					mcp: { agentRespectRagExclusions: true },
					chat: { historyPath: 'Lumina/ChatHistory' },
				},
			} as unknown as ToolHandlerContext['plugin'],
			origin: 'remote',
			limitRead: 20000,
			limitAppend: 10000,
			snippetLen: 300,
			maxResults: 10,
		};

		vi.spyOn(pathGuard, 'isAgentPathAllowed').mockImplementation((p: string) => {
			if (p.startsWith('Private/') || p.startsWith('.obsidian/')) return false;
			return true;
		});
	});

	it('handleListResourceTemplates는 노트 및 데일리 노트 템플릿을 반환한다', () => {
		const result = handleListResourceTemplates();
		expect(result.resourceTemplates.map((t) => t.uriTemplate)).toEqual([
			'obsidian://note/{path}',
			'obsidian://daily/{date}',
		]);
	});

	it('handleListResources는 제외 경로를 거르고 최근 수정순 최대 RECENT_RESOURCE_LIMIT개만 반환한다', () => {
		for (let i = 0; i < RECENT_RESOURCE_LIMIT + 5; i++) {
			const p = `Notes/n${i}.md`;
			files.set(p, { file: createFile(p, 10000 + i), content: `content ${i}` });
		}

		const result = handleListResources(ctx, pathGuard);
		const uris = result.resources.map((r) => r.uri);

		expect(uris[0]).toBe('obsidian://active');
		expect(uris[1]).toBe('obsidian://daily/today');
		expect(uris.some((u) => u.includes('Private'))).toBe(false);
		expect(uris.some((u) => u.includes('.obsidian'))).toBe(false);
		// 고정 2개 + 최근 노트 상한
		expect(result.resources.length).toBe(2 + RECENT_RESOURCE_LIMIT);
		expect(uris[2]).toBe(`obsidian://note/${encodeURIComponent(`Notes/n${RECENT_RESOURCE_LIMIT + 4}.md`)}`);
	});

	it('obsidian://active와 obsidian://daily/today를 정상적으로 읽는다', async () => {
		const activeRes = await handleReadResource('obsidian://active', ctx, pathGuard);
		expect(activeRes.contents[0]).toMatchObject({
			uri: 'obsidian://active',
			mimeType: 'text/markdown',
			text: 'Hello World',
		});

		const dailyRes = await handleReadResource('obsidian://daily/today', ctx, pathGuard);
		expect(dailyRes.contents[0]).toMatchObject({
			uri: 'obsidian://daily/today',
			mimeType: 'text/markdown',
			text: 'Today diary',
		});
	});

	it('obsidian://daily/{invalid}는 InvalidParams 에러를 던진다', async () => {
		await expect(
			handleReadResource('obsidian://daily/not-a-date', ctx, pathGuard),
		).rejects.toThrow();
	});

	it('obsidian://note/{path}는 .md 생략 폴백과 limitRead 절단을 지원한다', async () => {
		const shortRes = await handleReadResource(
			`obsidian://note/${encodeURIComponent('Notes/Hello')}`,
			ctx,
			pathGuard,
		);
		expect(shortRes.contents[0]).toMatchObject({ text: 'Hello World' });

		files.set('Notes/Long.md', { file: createFile('Notes/Long.md'), content: 'A'.repeat(50) });
		ctx.limitRead = 10;
		const longRes = await handleReadResource(
			`obsidian://note/${encodeURIComponent('Notes/Long.md')}`,
			ctx,
			pathGuard,
		);
		const longText = 'text' in longRes.contents[0] ? longRes.contents[0].text : '';
		expect(longText.startsWith('AAAAAAAAAA')).toBe(true);
		expect(longText.length).toBeGreaterThan(10);
	});

	it('경로 탈출, 이중 인코딩, 민감/제외 경로, 바이너리 파일 읽기를 차단한다', async () => {
		await expect(
			handleReadResource('obsidian://note/..%2FPrivate%2Fsecret.md', ctx, pathGuard),
		).rejects.toThrow();
		await expect(
			handleReadResource('obsidian://note/%252e%252e%2Fsecret.md', ctx, pathGuard),
		).rejects.toThrow();
		await expect(
			handleReadResource(`obsidian://note/${encodeURIComponent('.obsidian/app.json')}`, ctx, pathGuard),
		).rejects.toThrow();
		await expect(
			handleReadResource(`obsidian://note/${encodeURIComponent('Private/secret.md')}`, ctx, pathGuard),
		).rejects.toThrow();
		await expect(
			handleReadResource(`obsidian://note/${encodeURIComponent('Images/pic.png')}`, ctx, pathGuard),
		).rejects.toThrow();

		activeFile = files.get('.obsidian/app.json')?.file ?? null;
		await expect(handleReadResource('obsidian://active', ctx, pathGuard)).rejects.toThrow();
	});
});
