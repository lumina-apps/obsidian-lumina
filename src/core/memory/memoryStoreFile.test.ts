import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { TFile, type App } from 'obsidian';
import {
	MAX_MEMORY_FILE_BYTES,
	MemoryFileModal,
	readMemoryFile,
	writeMemoryFile,
	openOrEditMemoryFile,
} from './memoryStoreFile';

function createMockApp() {
	const files = new Map<string, string>();
	const folders = new Set<string>();
	const tfiles = new Map<string, TFile>();

	const adapter = {
		exists: vi.fn(async (p: string) => files.has(p) || folders.has(p)),
		stat: vi.fn(async (p: string) => {
			const c = files.get(p);
			return c !== undefined ? { size: Buffer.byteLength(c, 'utf8'), ctime: 0, mtime: 0 } : null;
		}),
		read: vi.fn(async (p: string) => {
			const c = files.get(p);
			if (c === undefined) throw new Error(`ENOENT: ${p}`);
			return c;
		}),
		write: vi.fn(async (p: string, content: string) => {
			files.set(p, content);
		}),
		mkdir: vi.fn(async (p: string) => {
			folders.add(p);
		}),
	};

	const openFile = vi.fn().mockResolvedValue(undefined);
	const closeSettings = vi.fn();

	const vault = {
		adapter,
		getAbstractFileByPath: vi.fn((p: string) => tfiles.get(p) ?? null),
		createFolder: vi.fn(async (p: string) => {
			folders.add(p);
		}),
		create: vi.fn(async (p: string, content: string) => {
			files.set(p, content);
			const tf = Object.assign(new TFile(), { path: p, name: p.split('/').pop() ?? p });
			tfiles.set(p, tf);
			return tf;
		}),
		modify: vi.fn(async (file: TFile, content: string) => {
			files.set(file.path, content);
		}),
	};

	const app = {
		vault,
		workspace: {
			getLeaf: vi.fn(() => ({ openFile })),
		},
		setting: {
			close: closeSettings,
		},
	} as unknown as App;

	return { app, files, folders, tfiles, adapter, vault, openFile, closeSettings };
}

describe('memoryStoreFile', () => {
	beforeEach(() => {
		vi.clearAllMocks();
	});

	afterEach(() => {
		vi.useRealTimers();
		vi.restoreAllMocks();
	});

	describe('readMemoryFile', () => {
		it('존재하지 않는 파일은 null을 반환한다', async () => {
			const { app } = createMockApp();
			expect(await readMemoryFile(app, 'Lumina/MEMORY.md')).toBeNull();
		});

		it('존재하는 파일 내용을 정상적으로 읽는다', async () => {
			const { app, files } = createMockApp();
			files.set('Lumina/MEMORY.md', '# Memory\n- likes TypeScript');
			expect(await readMemoryFile(app, '/Lumina//MEMORY.md')).toBe('# Memory\n- likes TypeScript');
		});

		it('크기가 MAX_MEMORY_FILE_BYTES를 초과하면 예외를 던진다', async () => {
			const { app, files, adapter } = createMockApp();
			files.set('Lumina/MEMORY.md', 'x');
			adapter.stat.mockResolvedValueOnce({ size: MAX_MEMORY_FILE_BYTES + 1, ctime: 0, mtime: 0 });
			await expect(readMemoryFile(app, 'Lumina/MEMORY.md')).rejects.toThrow(/exceeds maximum size/);
		});
	});

	describe('writeMemoryFile', () => {
		it('숨김 경로는 adapter.mkdir과 adapter.write로 기록한다', async () => {
			const { app, adapter, vault, files } = createMockApp();
			await writeMemoryFile(app, '.lumina/memory/MEMORY.md', 'hidden-content');

			expect(adapter.mkdir).toHaveBeenCalledWith('.lumina');
			expect(adapter.mkdir).toHaveBeenCalledWith('.lumina/memory');
			expect(adapter.write).toHaveBeenCalledWith('.lumina/memory/MEMORY.md', 'hidden-content');
			expect(vault.create).not.toHaveBeenCalled();
			expect(files.get('.lumina/memory/MEMORY.md')).toBe('hidden-content');
		});

		it('일반 경로에서 새 파일은 Vault API(createFolder + create)로 생성하고 기존 TFile은 modify로 수정한다', async () => {
			const { app, vault, files } = createMockApp();
			await writeMemoryFile(app, 'Lumina/Sub/MEMORY.md', 'v1');
			expect(vault.createFolder).toHaveBeenCalledWith('Lumina');
			expect(vault.createFolder).toHaveBeenCalledWith('Lumina/Sub');
			expect(vault.create).toHaveBeenCalledWith('Lumina/Sub/MEMORY.md', 'v1');

			await writeMemoryFile(app, 'Lumina/Sub/MEMORY.md', 'v2');
			expect(vault.modify).toHaveBeenCalledTimes(1);
			expect(files.get('Lumina/Sub/MEMORY.md')).toBe('v2');
		});

		it('일반 경로에서 Vault API가 실패하면 adapter.write로 폴백한다', async () => {
			const { app, vault, adapter, files } = createMockApp();
			vault.create.mockRejectedValueOnce(new Error('vault cache error'));

			await writeMemoryFile(app, 'Lumina/MEMORY.md', 'fallback-data');
			expect(adapter.write).toHaveBeenCalledWith('Lumina/MEMORY.md', 'fallback-data');
			expect(files.get('Lumina/MEMORY.md')).toBe('fallback-data');
		});

		it('동일 경로에 대한 동시 쓰기 호출은 직렬화되고 이전 실패가 다음 쓰기를 막지 않는다', async () => {
			const { app, adapter } = createMockApp();
			const order: string[] = [];

			adapter.write
				.mockImplementationOnce(async () => {
					order.push('start-1');
					await new Promise((r) => setTimeout(r, 15));
					order.push('fail-1');
					throw new Error('disk busy');
				})
				.mockImplementationOnce(async (_p, content) => {
					order.push(`write-2:${content}`);
				});

			const p1 = writeMemoryFile(app, '.lumina/MEMORY.md', 'first');
			const p2 = writeMemoryFile(app, '.lumina/MEMORY.md', 'second');

			await expect(p1).rejects.toThrow('disk busy');
			await expect(p2).resolves.toBeUndefined();
			expect(order).toEqual(['start-1', 'fail-1', 'write-2:second']);
		});
	});

	describe('openOrEditMemoryFile & MemoryFileModal', () => {
		it('파일이 없으면 ensureTemplate을 호출하고 일반 TFile은 에디터 탭으로 연다', async () => {
			const { app, files, tfiles, openFile, closeSettings } = createMockApp();
			const ensureTemplate = vi.fn(async () => {
				files.set('Lumina/MEMORY.md', '# Template');
				const tf = Object.assign(new TFile(), { path: 'Lumina/MEMORY.md', name: 'MEMORY.md' });
				tfiles.set('Lumina/MEMORY.md', tf);
			});

			await openOrEditMemoryFile(app, 'Lumina/MEMORY.md', ensureTemplate, undefined, {
				closeSettingsModal: true,
			});

			expect(ensureTemplate).toHaveBeenCalledTimes(1);
			expect(openFile).toHaveBeenCalledTimes(1);
			expect(closeSettings).toHaveBeenCalledTimes(1);
		});

		it('숨김 경로는 MemoryFileModal을 열어 편집 내용을 저장할 수 있다', async () => {
			const { app, files } = createMockApp();
			files.set('.lumina/MEMORY.md', 'initial');
			const onSave = vi.fn().mockResolvedValue(undefined);

			const modal = new MemoryFileModal(app, '.lumina/MEMORY.md', 'initial', onSave);
			modal.open();

			const textarea = modal.contentEl.querySelector('textarea') as HTMLTextAreaElement;
			expect(textarea).not.toBeNull();
			expect(textarea.value).toBe('initial');

			textarea.value = 'updated content';
			textarea.dispatchEvent(new Event('input'));

			const saveBtn = modal.contentEl.querySelector('button.mod-cta') as HTMLButtonElement;
			saveBtn.click();
			await Promise.resolve();

			expect(onSave).toHaveBeenCalledWith('updated content');
		});

		it('MemoryFileModal 저장 실패 시 모달을 닫지 않고 에러를 로깅한다', async () => {
			const { debugLogger } = await import('../../shared/debugLogger');
			const logErrorSpy = vi.spyOn(debugLogger, 'logError');
			const { app } = createMockApp();
			const onSave = vi.fn().mockRejectedValue(new Error('save failed'));

			const modal = new MemoryFileModal(app, '.lumina/MEMORY.md', 'init', onSave);
			const closeSpy = vi.spyOn(modal, 'close');
			modal.open();

			const saveBtn = modal.contentEl.querySelector('button.mod-cta') as HTMLButtonElement;
			saveBtn.click();
			await vi.waitFor(() => {
				expect(logErrorSpy).toHaveBeenCalledTimes(1);
			});

			expect(onSave).toHaveBeenCalledTimes(1);
			expect(closeSpy).not.toHaveBeenCalled();

			modal.close();
			expect(modal.contentEl.childElementCount).toBe(0);
		});

		it('openOrEditMemoryFile은 숨김 경로일 때 MemoryFileModal을 열어 저장 후 onSaved를 호출한다', async () => {
			const { app, files } = createMockApp();
			files.set('.lumina/MEMORY.md', 'hidden-init');
			const onSaved = vi.fn();

			const origOnOpen = MemoryFileModal.prototype.onOpen;
			vi.spyOn(MemoryFileModal.prototype, 'onOpen').mockImplementation(function (this: MemoryFileModal) {
				origOnOpen.call(this);
				const textarea = this.contentEl.querySelector('textarea') as HTMLTextAreaElement;
				textarea.value = 'hidden-updated';
				textarea.dispatchEvent(new Event('input'));
				const saveBtn = this.contentEl.querySelector('button.mod-cta') as HTMLButtonElement;
				saveBtn.click();
			});

			await openOrEditMemoryFile(app, '.lumina/MEMORY.md', vi.fn(), onSaved);
			await vi.waitFor(() => {
				expect(onSaved).toHaveBeenCalledTimes(1);
			});
			expect(files.get('.lumina/MEMORY.md')).toBe('hidden-updated');
		});
	});
});
