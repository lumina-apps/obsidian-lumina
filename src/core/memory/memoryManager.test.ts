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

	it('표현만 약간 다른 유사 중복은 저장하지 않고, 숫자 등 핵심 사실이 다르면 별도 저장한다', async () => {
		const { plugin } = createInMemoryVaultPlugin();
		const manager = new MemoryManager(plugin);

		const first = await manager.saveMemory('global', 'User prefers dark mode in Obsidian workspace');
		const similar = await manager.saveMemory('global', 'User prefers dark mode inside Obsidian workspace.');
		expect(similar.deduplicated).toBe(true);
		expect(similar.matchType).toBe('similar');
		expect(similar.entry.id).toBe(first.entry.id);

		const port3000 = await manager.saveMemory('project', '로컬 개발 서버는 포트 3000번을 사용한다');
		const port8080 = await manager.saveMemory('project', '로컬 개발 서버는 포트 8080번을 사용한다');
		expect(port3000.deduplicated).toBe(false);
		expect(port8080.deduplicated).toBe(false);
		expect(port8080.entry.id).not.toBe(port3000.entry.id);
	});

	it('동일 스코프 파일에 동시 save/update 요청이 들어와도 쓰기 락으로 직렬화되어 유실 없이 모두 반영된다', async () => {
		const { plugin, adapter, vault } = createInMemoryVaultPlugin();
		const origRead = adapter.read;
		const origWrite = adapter.write;
		const origCreate = vault.create;

		adapter.read = vi.fn(async (p: string) => {
			await new Promise((r) => setTimeout(r, 10));
			return origRead(p);
		});
		adapter.write = vi.fn(async (p: string, content: string) => {
			await new Promise((r) => setTimeout(r, 10));
			return origWrite(p, content);
		});
		vault.create = vi.fn(async (p: string, content: string) => {
			await new Promise((r) => setTimeout(r, 10));
			return origCreate(p, content);
		});

		const manager = new MemoryManager(plugin);
		const results = await Promise.all([
			manager.saveMemory('global', '한국어 주석과 JSDoc을 선호한다'),
			manager.saveMemory('global', '코드 리뷰 시 any 타입 사용을 엄격히 금지한다'),
			manager.saveMemory('global', '응답은 항상 핵심 결론부터 간결하게 작성한다'),
		]);

		expect(results.map((r) => r.entry.id)).toEqual(['m1', 'm2', 'm3']);
		const loaded = await manager.getScopeEntries('global', undefined, true);
		expect(loaded.entries).toHaveLength(3);
		expect(loaded.entries.map((e) => e.content)).toEqual([
			'한국어 주석과 JSDoc을 선호한다',
			'코드 리뷰 시 any 타입 사용을 엄격히 금지한다',
			'응답은 항상 핵심 결론부터 간결하게 작성한다',
		]);

		// 저장 직후 동시 update + save도 유실 없이 반영되는지 검증
		await Promise.all([
			manager.updateMemory('global', 'm2', 'TypeScript strict 모드와 unknown 타입 내로잉을 사용한다'),
			manager.saveMemory('global', '테스트 코드는 대상 파일 옆에 colocated로 배치한다'),
		]);
		const afterMixed = await manager.getScopeEntries('global', undefined, true);
		expect(afterMixed.entries).toHaveLength(4);
		expect(afterMixed.entries.find((e) => e.id === 'm2')?.content).toBe(
			'TypeScript strict 모드와 unknown 타입 내로잉을 사용한다',
		);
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

	it('searchMemories는 토큰 예산 초과로 잘린 오래된 기억도 검색하고 snapshot은 omittedCount를 반환한다', async () => {
		const { plugin } = createInMemoryVaultPlugin();
		if (plugin.settings.memory) {
			plugin.settings.memory.maxTotalTokens = 200;
		}
		const manager = new MemoryManager(plugin);

		await manager.saveMemory('global', '아주 오래된 핵심 선호: 타입스크립트 strict 모드 사용');
		for (let i = 0; i < 30; i++) {
			await manager.saveMemory('global', `최근 추가된 일반 메모 항목 번호 ${i} — 충분한 길이를 가진 테스트 문장입니다`);
		}

		const snapshot = await manager.getSnapshot();
		expect(snapshot.truncated).toBe(true);
		expect(snapshot.omittedCount).toBeGreaterThan(0);

		const results = await manager.searchMemories('strict 타입스크립트', { scope: 'global' });
		expect(results.length).toBeGreaterThan(0);
		expect(results[0].entry.content).toContain('strict');
	});
});
