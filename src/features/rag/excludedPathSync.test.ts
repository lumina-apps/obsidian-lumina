import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type LuminaPlugin from '../../main';
import { DEFAULT_SETTINGS } from '../../core/settings/defaultSettings';
import { debugLogger } from '../../shared/debugLogger';
import { projectIndexCache } from './projectIndexCache';
import { RagExcludedPathSyncer } from './excludedPathSync';

describe('RagExcludedPathSyncer', () => {
	let mockIndexer: {
		isDestroyed: boolean;
		setSkillExcludedPaths: ReturnType<typeof vi.fn>;
		setMemoryExcludedPaths: ReturnType<typeof vi.fn>;
		updateIndex: ReturnType<typeof vi.fn>;
	};
	let mockPlugin: LuminaPlugin;
	let syncer: RagExcludedPathSyncer;
	let skillCacheSpy: ReturnType<typeof vi.spyOn>;
	let memoryCacheSpy: ReturnType<typeof vi.spyOn>;

	beforeEach(() => {
		vi.useFakeTimers();
		vi.clearAllMocks();
		skillCacheSpy = vi.spyOn(projectIndexCache, 'updateSkillExcludedPaths');
		memoryCacheSpy = vi.spyOn(projectIndexCache, 'updateMemoryExcludedPaths');

		mockIndexer = {
			isDestroyed: false,
			setSkillExcludedPaths: vi.fn(),
			setMemoryExcludedPaths: vi.fn(),
			updateIndex: vi.fn().mockResolvedValue(undefined),
		};

		const settingsCopy = JSON.parse(JSON.stringify(DEFAULT_SETTINGS));
		settingsCopy.connections.ragEnabled = true;
		settingsCopy.rag.syncMode = 'watch';
		settingsCopy.skills = { enabled: true, folderPath: 'Lumina/Skills' };
		settingsCopy.memory = { enabled: true, folderPath: 'Lumina/Memory' };

		mockPlugin = {
			settings: settingsCopy,
			indexer: mockIndexer,
			isUnloaded: false,
		} as unknown as LuminaPlugin;

		syncer = new RagExcludedPathSyncer(mockPlugin);
	});

	afterEach(() => {
		syncer.destroy();
		vi.useRealTimers();
		vi.restoreAllMocks();
	});

	it('syncSkill()과 syncMemory()가 인덱서와 projectIndexCache에 제외 경로를 반영한다', async () => {
		vi.useRealTimers();
		syncer.syncSkill();
		syncer.syncMemory();

		expect(mockIndexer.setSkillExcludedPaths).toHaveBeenCalledTimes(1);
		expect(mockIndexer.setMemoryExcludedPaths).toHaveBeenCalledTimes(1);

		await vi.waitFor(() => {
			expect(skillCacheSpy).toHaveBeenCalledTimes(1);
			expect(memoryCacheSpy).toHaveBeenCalledTimes(1);
		});
	});

	it('자동 동기화 모드에서 1500ms 디바운스 후 재인덱싱하며 연속 호출 시 타이머를 리셋한다', async () => {
		syncer.syncSkill();
		syncer.syncSkill(); // 연속 호출 시 이전 타이머 취소

		expect(mockIndexer.setSkillExcludedPaths).toHaveBeenCalledTimes(2);
		expect(mockIndexer.updateIndex).not.toHaveBeenCalled();

		await vi.advanceTimersByTimeAsync(1499);
		expect(mockIndexer.updateIndex).not.toHaveBeenCalled();

		await vi.advanceTimersByTimeAsync(1);
		expect(mockIndexer.updateIndex).toHaveBeenCalledTimes(1);

		syncer.syncMemory();
		expect(mockIndexer.setMemoryExcludedPaths).toHaveBeenCalledTimes(1);

		await vi.advanceTimersByTimeAsync(1500);
		expect(mockIndexer.updateIndex).toHaveBeenCalledTimes(2);
	});

	it('ragEnabled가 false이거나 syncMode가 manual이면 재인덱싱을 예약하지 않는다', () => {
		mockPlugin.settings.connections.ragEnabled = false;
		syncer.syncSkill();
		vi.advanceTimersByTime(2000);
		expect(mockIndexer.updateIndex).not.toHaveBeenCalled();

		mockPlugin.settings.connections.ragEnabled = true;
		mockPlugin.settings.rag.syncMode = 'manual';
		syncer.syncMemory();
		vi.advanceTimersByTime(2000);
		expect(mockIndexer.updateIndex).not.toHaveBeenCalled();
	});

	it('타이머 발화 시 플러그인이 언로드되었거나 인덱서가 파괴되었으면 updateIndex()를 호출하지 않는다', () => {
		syncer.syncSkill();
		(mockPlugin as unknown as { isUnloaded: boolean }).isUnloaded = true;
		vi.advanceTimersByTime(1500);
		expect(mockIndexer.updateIndex).not.toHaveBeenCalled();

		(mockPlugin as unknown as { isUnloaded: boolean }).isUnloaded = false;
		mockIndexer.isDestroyed = true;
		syncer.syncMemory();
		vi.advanceTimersByTime(1500);
		expect(mockIndexer.updateIndex).not.toHaveBeenCalled();
	});

	it('destroy() 호출 시 예약된 디바운스 타이머가 모두 취소된다', () => {
		syncer.syncSkill();
		syncer.syncMemory();
		syncer.destroy();

		vi.advanceTimersByTime(2000);
		expect(mockIndexer.updateIndex).not.toHaveBeenCalled();
	});

	it('updateIndex() 실패 시 debugLogger.logError로 오류를 기록한다', async () => {
		const logErrorSpy = vi.spyOn(debugLogger, 'logError').mockImplementation(() => {});
		mockIndexer.updateIndex.mockRejectedValueOnce(new Error('reindex fail'));

		syncer.syncSkill();
		await vi.advanceTimersByTimeAsync(1500);

		expect(logErrorSpy).toHaveBeenCalledWith('rag', expect.any(Error));
	});
});
