import { describe, it, expect } from 'vitest';
import type { App } from 'obsidian';
import {
	MAX_SKILL_FILE_BYTES,
	listSkillResources,
	readSkillFileSafely,
	resolveSkillSubpath,
	scanSkillsFromVault,
} from './skillScanner';

interface MockFsEntry {
	content: string;
	size?: number;
}

function createMockApp(filesMap: Record<string, MockFsEntry>): App {
	const normalizedFiles = new Map<string, MockFsEntry>(
		Object.entries(filesMap).map(([k, v]) => [k.replace(/^\/+|\/+$/g, ''), v]),
	);

	const getFolderListing = (dir: string) => {
		const prefix = dir ? `${dir}/` : '';
		const files: string[] = [];
		const folderSet = new Set<string>();

		for (const filePath of normalizedFiles.keys()) {
			if (!filePath.startsWith(prefix)) continue;
			const rest = filePath.slice(prefix.length);
			if (!rest) continue;
			const slashIdx = rest.indexOf('/');
			if (slashIdx === -1) {
				files.push(filePath);
			} else {
				folderSet.add(`${prefix}${rest.slice(0, slashIdx)}`);
			}
		}

		return { files: files.sort(), folders: Array.from(folderSet).sort() };
	};

	const existsDirOrFile = (p: string): boolean => {
		if (normalizedFiles.has(p)) return true;
		const prefix = `${p}/`;
		for (const k of normalizedFiles.keys()) {
			if (k.startsWith(prefix)) return true;
		}
		return false;
	};

	return {
		vault: {
			adapter: {
				exists: async (p: string) => existsDirOrFile(p),
				list: async (dir: string) => getFolderListing(dir),
				stat: async (p: string) => {
					const entry = normalizedFiles.get(p);
					if (!entry) return null;
					return { size: entry.size ?? entry.content.length, ctime: 0, mtime: 0, type: 'file' };
				},
				read: async (p: string) => {
					const entry = normalizedFiles.get(p);
					if (!entry) throw new Error(`ENOENT: ${p}`);
					return entry.content;
				},
			},
		},
	} as unknown as App;
}

describe('skillScanner', () => {
	describe('resolveSkillSubpath', () => {
		it('정상 상대 경로를 해석하고 경로 탈출/절대경로를 차단한다', () => {
			expect(resolveSkillSubpath('Lumina/Skills/demo', 'references/guide.md')).toBe(
				'Lumina/Skills/demo/references/guide.md',
			);
			expect(resolveSkillSubpath('Lumina/Skills/demo', '../secret.md')).toBeNull();
			expect(resolveSkillSubpath('Lumina/Skills/demo', 'references/../../secret.md')).toBeNull();
			expect(resolveSkillSubpath('Lumina/Skills/demo', '/etc/passwd')).toBeNull();
			expect(resolveSkillSubpath('Lumina/Skills/demo', 'C:\\secret.txt')).toBeNull();
			expect(resolveSkillSubpath('Lumina/Skills/demo', 'a\0b')).toBeNull();
		});
	});

	describe('scanSkillsFromVault', () => {
		it('일반 폴더와 숨김 폴더에서 SKILL.md를 스캔하고 중복 이름은 앞선 경로를 우선한다', async () => {
			const app = createMockApp({
				'Lumina/Skills/alpha/SKILL.md': {
					content: '---\nname: alpha\ndescription: First alpha\n---\nBody A',
				},
				'Lumina/Skills/alpha/references/guide.md': {
					content: '# Guide',
				},
				'.agents/skills/alpha/SKILL.md': {
					content: '---\nname: alpha\ndescription: Duplicate alpha\n---\nBody Dup',
				},
				'.agents/skills/beta/SKILL.md': {
					content: '---\nname: beta\ndescription: Beta skill\n---\nBody B',
				},
				'Lumina/Skills/oversized/SKILL.md': {
					content: '---\nname: oversized\ndescription: Big\n---\n',
					size: MAX_SKILL_FILE_BYTES + 1,
				},
			});

			const result = await scanSkillsFromVault(app, ['Lumina/Skills', '.agents/skills']);

			expect(result.skills.map((s) => s.name)).toEqual(['alpha', 'beta']);
			expect(result.skills[0].description).toBe('First alpha');
			expect(result.skills[0].warnings.some((w) => w.code === 'duplicate_name')).toBe(true);
			expect(result.skills[1].isHiddenPath).toBe(true);
			expect(result.skipped).toHaveLength(2);
		});
	});

	describe('listSkillResources & readSkillFileSafely', () => {
		it('번들 리소스 목록을 반환하고 안전하게 읽는다', async () => {
			const app = createMockApp({
				'Lumina/Skills/demo/SKILL.md': { content: '---\nname: demo\ndescription: Demo\n---' },
				'Lumina/Skills/demo/references/checklist.md': { content: '- [ ] item 1' },
				'Lumina/Skills/demo/assets/diagram.png': { content: 'PNG' },
			});

			const resources = await listSkillResources(app, 'Lumina/Skills/demo');
			expect(resources).toEqual(['assets/diagram.png', 'references/checklist.md']);

			const text = await readSkillFileSafely(
				app,
				'Lumina/Skills/demo',
				'references/checklist.md',
			);
			expect(text).toBe('- [ ] item 1');

			await expect(
				readSkillFileSafely(app, 'Lumina/Skills/demo', '../other/secret.md'),
			).rejects.toThrow();

			await expect(
				readSkillFileSafely(app, 'Lumina/Skills/demo', 'assets/diagram.png'),
			).rejects.toThrow(/Binary/);
		});
	});
});
