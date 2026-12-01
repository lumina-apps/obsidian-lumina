import { describe, it, expect, vi, beforeEach } from 'vitest';
import { MemoryManager } from './memoryManager';
import type LuminaPlugin from '../../main';

function createInMemoryVaultPlugin() {
	const files = new Map<string, string>();
	const folders = new Set<string>();
	const listeners = new Map<string, Set<(...args: unknown[]) => void>>();

	const adapter = {
		exists: vi.fn(async (p: string) => files.has(p) || folders.has(p)),
		stat: vi.fn(async (p: string) => {
			const content = files.get(p);
			return content !== undefined ? { size: content.length } : null;
		}),
		read: vi.fn(async (p: string) => {
			const content = files.get(p);
			if (content === undefined) throw new Error(`File not found: ${p}`);
			return content;
		}),
		write: vi.fn(async (p: string, content: string) => {
			files.set(p, content);
		}),
		mkdir: vi.fn(async (p: string) => {
			folders.add(p);
		}),
	};

	const vault = {
		adapter,
		getAbstractFileByPath: vi.fn(() => null),
		createFolder: vi.fn(async (p: string) => {
			folders.add(p);
		}),
		create: vi.fn(async (p: string, content: string) => {
			files.set(p, content);
			return { path: p };
		}),
		modify: vi.fn(async (file: { path: string }, content: string) => {
			files.set(file.path, content);
		}),
		on: vi.fn((event: string, cb: (...args: unknown[]) => void) => {
			if (!listeners.has(event)) listeners.set(event, new Set());
			listeners.get(event)?.add(cb);
			return { event, cb };
		}),
		offref: vi.fn((ref: { event?: string; cb?: (...args: unknown[]) => void }) => {
			if (ref.event && ref.cb) {
				listeners.get(ref.event)?.delete(ref.cb);
			}
		}),
	};

	const plugin = {
		app: { vault },
		settings: {
			memory: {
				enabled: true,
				rootPath: 'Lumina/Memory',
				writeMode: 'auto',
				maxTotalTokens: 1500,
			},
			projects: {
				activeProjectId: 'proj-a',
				list: [
					{ id: 'default', name: 'Default' },
					{ id: 'proj-a', name: 'Novel' },
					{ id: 'proj-b', name: 'Work' },
				],
			},
		},
	} as unknown as LuminaPlugin;

	return { plugin, files, adapter, vault };
}

describe('MemoryManager', () => {
	beforeEach(() => {
		vi.clearAllMocks();
	});

	it('전역과 프로젝트별 메모리를 분리해 저장하고 조회한다', async () => {
		const { plugin, files } = createInMemoryVaultPlugin();
		const manager = new MemoryManager(plugin);
		manager.init();

		await manager.saveMemory('global', '한국어 주석 선호');
		await manager.saveMemory('project', '주인공 이름은 서진', 'proj-a', 'Novel');
		await manager.saveMemory('project', 'TypeScript strict 사용', 'proj-b', 'Work');

		const snapA = await manager.getSnapshot('proj-a', 'Novel', true);
		expect(snapA.globalScope.entries.map((e) => e.content)).toEqual(['한국어 주석 선호']);
		expect(snapA.projectScope.entries.map((e) => e.content)).toEqual(['주인공 이름은 서진']);
		expect(snapA.totalCount).toBe(2);

		const snapB = await manager.getSnapshot('proj-b', 'Work', true);
		expect(snapB.projectScope.entries.map((e) => e.content)).toEqual(['TypeScript strict 사용']);
		expect(files.has('Lumina/Memory/global.md')).toBe(true);
		expect(files.has('Lumina/Memory/projects/proj-a.md')).toBe(true);
		expect(files.has('Lumina/Memory/projects/proj-b.md')).toBe(true);

		manager.destroy();
	});

	it('숨김 폴더(.lumina/memory) 설정 시 adapter로 정상 읽고 쓴다', async () => {
		const { plugin, files, adapter } = createInMemoryVaultPlugin();
		plugin.settings.memory = {
			enabled: true,
			rootPath: '.lumina/memory',
			writeMode: 'auto',
			maxTotalTokens: 1500,
		};

		const manager = new MemoryManager(plugin);
		await manager.saveMemory('global', '숨김 폴더 테스트');
		expect(files.has('.lumina/memory/global.md')).toBe(true);
		expect(adapter.write).toHaveBeenCalled();

		const snap = await manager.getSnapshot('proj-a', 'Novel', true);
		expect(snap.globalScope.entries[0]?.content).toBe('숨김 폴더 테스트');
	});

	it('동일한 내용은 중복 저장하지 않고 기존 항목을 반환한다', async () => {
		const { plugin } = createInMemoryVaultPlugin();
		const manager = new MemoryManager(plugin);

		const first = await manager.saveMemory('global', 'Always reply concisely');
		const second = await manager.saveMemory('global', '  always reply concisely  ');

		expect(first.deduplicated).toBe(false);
		expect(second.deduplicated).toBe(true);
		expect(second.entry.id).toBe(first.entry.id);
	});

	it('save, update, delete 이벤트를 undoEvent로 정확히 되돌린다', async () => {
		const { plugin } = createInMemoryVaultPlugin();
		const manager = new MemoryManager(plugin);

		const saved = await manager.saveMemory('global', '초기 기억');
		const updated = await manager.updateMemory('global', saved.entry.id, '수정된 기억');
		expect((await manager.getScopeEntries('global', undefined, true)).entries[0]?.content).toBe(
			'수정된 기억',
		);

		// update 되돌리기 → 초기 기억 복원
		expect(await manager.undoEvent(updated.event)).toBe(true);
		expect((await manager.getScopeEntries('global', undefined, true)).entries[0]?.content).toBe(
			'초기 기억',
		);

		// delete 되돌리기 → 원문 복원
		const deleted = await manager.deleteMemory('global', saved.entry.id);
		expect((await manager.getScopeEntries('global', undefined, true)).entries).toHaveLength(0);
		expect(await manager.undoEvent(deleted.event)).toBe(true);
		expect((await manager.getScopeEntries('global', undefined, true)).entries[0]?.content).toBe(
			'초기 기억',
		);

		// save 되돌리기 → 항목 제거
		expect(await manager.undoEvent(saved.event)).toBe(true);
		expect((await manager.getScopeEntries('global', undefined, true)).entries).toHaveLength(0);
	});

	it('destroy() 호출 시 등록된 vault 이벤트 리스너를 모두 해제한다', () => {
		const { plugin, vault } = createInMemoryVaultPlugin();
		const manager = new MemoryManager(plugin);
		manager.init();
		expect(vault.on).toHaveBeenCalledTimes(4);

		manager.destroy();
		expect(vault.offref).toHaveBeenCalledTimes(4);
	});
});
