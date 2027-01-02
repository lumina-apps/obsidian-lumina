import { describe, it, expect, vi } from 'vitest';
import {
	DEFAULT_MEMORY_MAX_TOKENS,
	DEFAULT_MEMORY_ROOT_PATH,
	MAX_MEMORY_MAX_TOKENS,
	MIN_MEMORY_MAX_TOKENS,
	clampMemoryMaxTokens,
	getEffectiveMemoryExcludedPaths,
	isHiddenVaultPath,
	normalizeMemoryRootPath,
	resolveMemoryFilePath,
	resolveMemoryPreferences,
	setLongTermMemoryEnabled,
	toggleLongTermMemoryEnabled,
	type MemoryTogglePluginLike,
} from './memorySettings';

describe('memorySettings', () => {
	describe('normalizeMemoryRootPath', () => {
		it('일반 상대 경로와 백슬래시를 정규화한다', () => {
			expect(normalizeMemoryRootPath('Lumina/Memory')).toBe('Lumina/Memory');
			expect(normalizeMemoryRootPath('  /Lumina\\Memory/  ')).toBe('Lumina/Memory');
		});

		it('점(.)으로 시작하는 숨김 폴더 경로를 허용한다', () => {
			expect(normalizeMemoryRootPath('.lumina/memory')).toBe('.lumina/memory');
			expect(normalizeMemoryRootPath('/.agents/memory/')).toBe('.agents/memory');
		});

		it('볼트 루트, 상위 이동(..), 드라이브 경로, 금지 문자를 차단한다', () => {
			expect(normalizeMemoryRootPath('')).toBe('');
			expect(normalizeMemoryRootPath('   ')).toBe('');
			expect(normalizeMemoryRootPath('/')).toBe('');
			expect(normalizeMemoryRootPath('.')).toBe('');
			expect(normalizeMemoryRootPath('../outside')).toBe('');
			expect(normalizeMemoryRootPath('Lumina/../Secret')).toBe('');
			expect(normalizeMemoryRootPath('C:\\Memory')).toBe('');
			expect(normalizeMemoryRootPath('Lumina/Memory*')).toBe('');
		});
	});

	describe('isHiddenVaultPath', () => {
		it('숨김 폴더 세그먼트 포함 여부를 정확히 판별한다', () => {
			expect(isHiddenVaultPath('.lumina/memory/global.md')).toBe(true);
			expect(isHiddenVaultPath('Lumina/.hidden/global.md')).toBe(true);
			expect(isHiddenVaultPath('Lumina/Memory/global.md')).toBe(false);
		});
	});

	describe('clampMemoryMaxTokens', () => {
		it('허용 범위로 토큰 예산을 클램프한다', () => {
			expect(clampMemoryMaxTokens(undefined)).toBe(DEFAULT_MEMORY_MAX_TOKENS);
			expect(clampMemoryMaxTokens(50)).toBe(MIN_MEMORY_MAX_TOKENS);
			expect(clampMemoryMaxTokens(99999)).toBe(MAX_MEMORY_MAX_TOKENS);
			expect(clampMemoryMaxTokens(2400)).toBe(2400);
		});
	});

	describe('resolveMemoryPreferences', () => {
		it('미정의 입력 시 기본값을 반환한다', () => {
			expect(resolveMemoryPreferences(undefined)).toEqual({
				enabled: false,
				rootPath: DEFAULT_MEMORY_ROOT_PATH,
				writeMode: 'auto',
				maxTotalTokens: DEFAULT_MEMORY_MAX_TOKENS,
			});
		});

		it('무효 경로는 기본 경로로 폴백하고 옵션을 정규화한다', () => {
			expect(
				resolveMemoryPreferences({
					enabled: true,
					rootPath: '../bad',
					writeMode: 'approval',
					maxTotalTokens: 3000,
				}),
			).toEqual({
				enabled: true,
				rootPath: DEFAULT_MEMORY_ROOT_PATH,
				writeMode: 'approval',
				maxTotalTokens: 3000,
			});
		});
	});

	describe('getEffectiveMemoryExcludedPaths', () => {
		it('비활성 상태에서는 빈 배열을 반환한다', () => {
			expect(getEffectiveMemoryExcludedPaths(undefined)).toEqual([]);
			expect(
				getEffectiveMemoryExcludedPaths({
					enabled: false,
					rootPath: 'Lumina/Memory',
				}),
			).toEqual([]);
		});

		it('활성 상태에서는 정규화된 메모리 폴더 경로를 반환한다', () => {
			expect(
				getEffectiveMemoryExcludedPaths({
					enabled: true,
					rootPath: '  .lumina/memory/ ',
				}),
			).toEqual(['.lumina/memory']);
		});
	});

	describe('resolveMemoryFilePath', () => {
		it('전역/프로젝트별 파일 경로를 안전하게 생성한다', () => {
			expect(resolveMemoryFilePath('Lumina/Memory', 'global')).toBe('Lumina/Memory/global.md');
			expect(resolveMemoryFilePath('.lumina/memory', 'project', 'proj-123')).toBe(
				'.lumina/memory/projects/proj-123.md',
			);
			expect(resolveMemoryFilePath('Lumina/Memory', 'project', '../evil')).toBe(
				'Lumina/Memory/projects/_evil.md',
			);
		});
	});

	describe('setLongTermMemoryEnabled / toggleLongTermMemoryEnabled', () => {
		it('활성화 시 설정 저장, 매니저 초기화, RAG 제외 경로 동기화를 순서대로 수행한다', async () => {
			const plugin: MemoryTogglePluginLike = {
				settings: { memory: undefined },
				memoryManager: null,
				saveSettings: vi.fn().mockResolvedValue(undefined),
				ensureMemoryManager: vi.fn().mockResolvedValue({}),
				syncMemoryExcludedPathsToRag: vi.fn(),
			};

			const result = await setLongTermMemoryEnabled(plugin, true);
			expect(result).toBe(true);
			expect(plugin.settings.memory?.enabled).toBe(true);
			expect(plugin.saveSettings).toHaveBeenCalledTimes(1);
			expect(plugin.ensureMemoryManager).toHaveBeenCalledTimes(1);
			expect(plugin.syncMemoryExcludedPathsToRag).toHaveBeenCalledTimes(1);
		});

		it('비활성화 시 기존 매니저를 정리하고 null로 초기화한다', async () => {
			const destroyMock = vi.fn();
			const customSave = vi.fn().mockResolvedValue(undefined);
			const plugin: MemoryTogglePluginLike = {
				settings: {
					memory: {
						enabled: true,
						rootPath: DEFAULT_MEMORY_ROOT_PATH,
						writeMode: 'auto',
						maxTotalTokens: DEFAULT_MEMORY_MAX_TOKENS,
					},
				},
				memoryManager: { destroy: destroyMock },
				saveSettings: vi.fn().mockResolvedValue(undefined),
				ensureMemoryManager: vi.fn().mockResolvedValue({}),
				syncMemoryExcludedPathsToRag: vi.fn(),
			};

			const result = await toggleLongTermMemoryEnabled(plugin, customSave);
			expect(result).toBe(false);
			expect(plugin.settings.memory?.enabled).toBe(false);
			expect(customSave).toHaveBeenCalledTimes(1);
			expect(plugin.saveSettings).not.toHaveBeenCalled();
			expect(destroyMock).toHaveBeenCalledTimes(1);
			expect(plugin.memoryManager).toBeNull();
			expect(plugin.syncMemoryExcludedPathsToRag).toHaveBeenCalledTimes(1);
		});
	});
});
