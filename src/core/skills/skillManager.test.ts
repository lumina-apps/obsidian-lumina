import { describe, it, expect, vi } from 'vitest';
import type LuminaPlugin from '../../main';
import { SkillManager } from './skillManager';

function createMockPlugin(options?: { enabled?: boolean; disabledSkills?: string[] }) {
	const handlers: Record<string, Array<(file: { path: string }, oldPath?: string) => void>> = {};
	const files: Record<string, string> = {
		'Lumina/Skills/alpha/SKILL.md': '---\nname: alpha\ndescription: Alpha skill\n---\nAlpha body',
		'Lumina/Skills/alpha/references/guide.md': 'Alpha guide content',
		'Lumina/Skills/beta/SKILL.md': '---\nname: beta\ndescription: Beta skill\n---\nBeta body',
	};

	const adapter = {
		exists: vi.fn(async (p: string) => {
			if (files[p]) return true;
			return Object.keys(files).some((k) => k.startsWith(`${p}/`));
		}),
		list: vi.fn(async (dir: string) => {
			const prefix = `${dir}/`;
			const listedFiles: string[] = [];
			const folderSet = new Set<string>();
			for (const k of Object.keys(files)) {
				if (!k.startsWith(prefix)) continue;
				const rest = k.slice(prefix.length);
				const idx = rest.indexOf('/');
				if (idx === -1) listedFiles.push(k);
				else folderSet.add(`${prefix}${rest.slice(0, idx)}`);
			}
			return { files: listedFiles.sort(), folders: Array.from(folderSet).sort() };
		}),
		stat: vi.fn(async (p: string) => (files[p] ? { size: files[p].length, ctime: 0, mtime: 0 } : null)),
		read: vi.fn(async (p: string) => {
			if (!files[p]) throw new Error(`Missing ${p}`);
			return files[p];
		}),
	};

	const plugin = {
		settings: {
			skills: {
				enabled: options?.enabled ?? true,
				paths: ['Lumina/Skills'],
				disabledSkills: options?.disabledSkills ?? [],
			},
		},
		app: {
			vault: {
				adapter,
				on: vi.fn((evt: string, cb: (file: { path: string }, oldPath?: string) => void) => {
					handlers[evt] = handlers[evt] ?? [];
					handlers[evt].push(cb);
					return { evt, cb };
				}),
				offref: vi.fn(),
			},
		},
	} as unknown as LuminaPlugin;

	return { plugin, adapter, handlers, files };
}

describe('SkillManager', () => {
	it('비활성 상태에서는 빈 활성 목록을 반환하고 스캔하지 않는다', async () => {
		const { plugin, adapter } = createMockPlugin({ enabled: false });
		const manager = new SkillManager(plugin);
		expect(await manager.getActiveSkills()).toEqual([]);
		expect(adapter.list).not.toHaveBeenCalled();
	});

	it('활성 스킬을 조회할 때 disabledSkills를 제외하고 TTL 캐시를 재사용한다', async () => {
		const { plugin, adapter } = createMockPlugin({ enabled: true, disabledSkills: ['beta'] });
		const manager = new SkillManager(plugin);
		manager.init();

		const first = await manager.getActiveSkills();
		const second = await manager.getActiveSkills();

		expect(first.map((s) => s.name)).toEqual(['alpha']);
		expect(second).toHaveLength(1);
		expect(adapter.read).toHaveBeenCalledTimes(2); // alpha, beta 1회씩만 스캔
	});

	it('스킬 본문과 번들 리소스를 로드하고 안전하게 읽는다', async () => {
		const { plugin } = createMockPlugin({ enabled: true });
		const manager = new SkillManager(plugin);

		const doc = await manager.loadSkill('alpha');
		expect(doc).not.toBeNull();
		expect(doc?.body).toBe('Alpha body');
		expect(doc?.resources).toEqual(['references/guide.md']);

		const resText = await manager.readSkillResource('alpha', 'references/guide.md');
		expect(resText).toBe('Alpha guide content');
	});

	it('스킬 루트 하위 파일 변경 시 캐시를 무효화하고 구독자에게 알리며 destroy 시 리스너를 해제한다', async () => {
		const { plugin, handlers } = createMockPlugin({ enabled: true });
		const manager = new SkillManager(plugin);
		manager.init();

		const listener = vi.fn();
		const unsub = manager.subscribe(listener);

		await manager.getActiveSkills();
		handlers.modify?.[0]?.({ path: 'Lumina/Skills/alpha/SKILL.md' });
		expect(listener).toHaveBeenCalledTimes(1);

		// 무관한 노트 변경은 캐시 무효화 안 함
		handlers.modify?.[0]?.({ path: 'Notes/daily.md' });
		expect(listener).toHaveBeenCalledTimes(1);

		unsub();
		manager.destroy();
		expect(plugin.app.vault.offref).toHaveBeenCalledTimes(4);
	});
});
