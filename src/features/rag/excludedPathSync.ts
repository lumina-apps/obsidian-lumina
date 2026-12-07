/**
 * RagExcludedPathSyncer — 스킬·장기메모리 제외 경로 RAG 동기화 매니저
 *
 * Agent Skills 또는 장기메모리 폴더 경로·활성화 상태가 바뀔 때
 * 활성 VaultIndexer 및 프로젝트 인덱서 캐시에 제외 경로를 즉시 반영하고,
 * 자동 동기화 모드에서는 디바운스 후 증분 재인덱싱을 실행합니다.
 */

import type LuminaPlugin from '../../main';
import { getEffectiveMemoryExcludedPaths } from '../../core/memory/memorySettings';
import { getEffectiveSkillExcludedPaths } from '../../core/skills/skillSettings';
import { debugLogger } from '../../shared/debugLogger';
import { normalizeError } from '../../shared/utils/errorUtils';

type ExcludedPathDomain = 'skill' | 'memory';

const REINDEX_DEBOUNCE_MS = 1500;

/**
 * 스킬 및 장기메모리 제외 경로 동기화와 디바운스 재인덱싱을 통합 관리하는 클래스
 */
export class RagExcludedPathSyncer {
	private readonly plugin: LuminaPlugin;
	private readonly timers = new Map<ExcludedPathDomain, number>();

	constructor(plugin: LuminaPlugin) {
		this.plugin = plugin;
	}

	/**
	 * Agent Skills 폴더 경로 또는 활성화 상태 변경 시 RAG 제외 경로를 동기화합니다.
	 */
	syncSkill(): void {
		const skillPaths = getEffectiveSkillExcludedPaths(this.plugin.settings.skills);
		this.plugin.indexer?.setSkillExcludedPaths(skillPaths);

		void import('./projectIndexCache')
			.then(({ projectIndexCache }) => {
				projectIndexCache.updateSkillExcludedPaths(skillPaths);
			})
			.catch(() => {
				// RAG 모듈 미로드 상태는 무시
			});

		this.scheduleReindex('skill', '스킬 경로 변경 후 재인덱싱 실패');
	}

	/**
	 * 장기메모리 폴더 경로 또는 활성화 상태 변경 시 RAG 제외 경로를 동기화합니다.
	 */
	syncMemory(): void {
		const memoryPaths = getEffectiveMemoryExcludedPaths(this.plugin.settings.memory);
		this.plugin.indexer?.setMemoryExcludedPaths(memoryPaths);

		void import('./projectIndexCache')
			.then(({ projectIndexCache }) => {
				projectIndexCache.updateMemoryExcludedPaths(memoryPaths);
			})
			.catch(() => {
				// RAG 모듈 미로드 상태는 무시
			});

		this.scheduleReindex('memory', '메모리 경로 변경 후 재인덱싱 실패');
	}

	/**
	 * 대기 중인 모든 디바운스 재인덱싱 타이머를 취소합니다.
	 */
	destroy(): void {
		for (const timerId of this.timers.values()) {
			window.clearTimeout(timerId);
		}
		this.timers.clear();
	}

	/** 자동 동기화 조건을 만족할 때 도메인별 디바운스 증분 인덱싱을 예약합니다. */
	private scheduleReindex(domain: ExcludedPathDomain, errorPrefix: string): void {
		if (!this.plugin.settings.connections?.ragEnabled || !this.plugin.indexer) {
			return;
		}
		if (this.plugin.settings.rag?.syncMode === 'manual') {
			return;
		}

		const prevTimer = this.timers.get(domain);
		if (prevTimer !== undefined) {
			window.clearTimeout(prevTimer);
		}

		const timerId = window.setTimeout(() => {
			this.timers.delete(domain);
			if (this.plugin.isUnloaded) return;
			const indexer = this.plugin.indexer;
			if (!indexer || indexer.isDestroyed) return;
			void indexer.updateIndex().catch((err: unknown) => {
				debugLogger.logError(
					'rag',
					normalizeError(err, `${errorPrefix}: ${err}`),
				);
			});
		}, REINDEX_DEBOUNCE_MS);

		this.timers.set(domain, timerId);
	}
}
