/**
 * 크로스세션 장기메모리 수명주기, 캐시, CRUD, Undo 관리 매니저.
 */

import type { EventRef, TAbstractFile } from 'obsidian';
import type LuminaPlugin from '../../main';
import type {
	ChatMemoryEvent,
	MemoryEntry,
	MemoryScope,
	MemorySnapshot,
} from '../../shared/types/memory.types';
import { DEFAULT_PROJECT_ID } from '../../shared/types/project.types';
import { debugLogger } from '../../shared/debugLogger';
import { normalizeError } from '../../shared/utils/errorUtils';
import { generateUUID } from '../../shared/utils/uuid';
import { getActiveProject } from '../store/projectStore';
import { bumpMemorySnapshotVersion } from '../store/chatStore';
import {
	allocateNextMemoryId,
	applyMemoryTokenBudget,
	normalizeMemoryContent,
	parseMemoryMarkdown,
	serializeMemoryMarkdown,
} from './memoryParser';
import {
	resolveMemoryFilePath,
	resolveMemoryPreferences,
} from './memorySettings';
import { findMatchingMemoryEntry, scoreMemorySearchQuery } from './memorySimilarity';
import { readMemoryFile, writeMemoryFile } from './memoryStoreFile';

/** 기본 스냅샷 캐시 유효 시간 (10초) */
const DEFAULT_CACHE_TTL_MS = 10_000;

/** 단일 기억 항목 최대 길이 (프롬프트 비대화 방지) */
export const MAX_MEMORY_ENTRY_CHARS = 500;

interface CachedScopeEntries {
	filePath: string;
	entries: MemoryEntry[];
	loadedAt: number;
}

/** 내용 정제 및 최대 길이 제한 */
function sanitizeMemoryEntryContent(raw: string): string {
	const normalized = normalizeMemoryContent(raw);
	if (normalized.length <= MAX_MEMORY_ENTRY_CHARS) {
		return normalized;
	}
	return `${normalized.slice(0, MAX_MEMORY_ENTRY_CHARS - 3).trimEnd()}...`;
}

export class MemoryManager {
	private plugin: LuminaPlugin;
	private scopeCache = new Map<string, CachedScopeEntries>();
	private readonly cacheTtlMs = DEFAULT_CACHE_TTL_MS;
	private eventRefs: EventRef[] = [];
	private listeners = new Set<() => void>();
	/** 동일 메모리 파일에 대한 동시 read-modify-write 경쟁을 방지하기 위한 경로별 직렬화 락 */
	private writeLocks = new Map<string, Promise<void>>();
	private isInitialized = false;
	private isDestroyed = false;

	constructor(plugin: LuminaPlugin) {
		this.plugin = plugin;
	}

	/**
	 * 볼트 파일 변경 이벤트를 구독해 메모리 루트 경로 하위의 변경을 감지하고 캐시를 무효화합니다.
	 * (점 시작 숨김 폴더는 Obsidian vault 이벤트가 발생하지 않으므로 TTL + 쓰기 시 무효화로 보완합니다.)
	 */
	init(): void {
		if (this.isInitialized || this.isDestroyed) return;
		this.isInitialized = true;

		const { vault } = this.plugin.app;
		const handlePathChange = (file: TAbstractFile, oldPath?: string) => {
			if (this.isDestroyed) return;
			const prefs = resolveMemoryPreferences(this.plugin.settings.memory);
			const isUnderMemoryRoot = (targetPath: string | undefined): boolean => {
				if (!targetPath) return false;
				return targetPath === prefs.rootPath || targetPath.startsWith(`${prefs.rootPath}/`);
			};
			if (isUnderMemoryRoot(file?.path) || isUnderMemoryRoot(oldPath)) {
				this.invalidateCache();
			}
		};

		this.eventRefs.push(
			vault.on('create', (file) => handlePathChange(file)),
			vault.on('modify', (file) => handlePathChange(file)),
			vault.on('delete', (file) => handlePathChange(file)),
			vault.on('rename', (file, oldPath) => handlePathChange(file, oldPath)),
		);
	}

	/** 이벤트 리스너, 캐시, 구독자를 모두 정리합니다. */
	destroy(): void {
		this.isDestroyed = true;
		this.isInitialized = false;
		const { vault } = this.plugin.app;
		for (const ref of this.eventRefs) {
			vault.offref(ref);
		}
		this.eventRefs = [];
		this.scopeCache.clear();
		this.listeners.clear();
		this.writeLocks.clear();
	}

	/**
	 * 동일 파일 경로에 대한 비동기 쓰기 작업을 직렬화해 변경 유실을 방지합니다.
	 */
	private async withFileLock<T>(filePath: string, task: () => Promise<T>): Promise<T> {
		const previous = this.writeLocks.get(filePath) ?? Promise.resolve();
		let release!: () => void;
		const current = new Promise<void>((resolve) => {
			release = resolve;
		});
		const tail = previous.then(() => current, () => current);
		this.writeLocks.set(filePath, tail);

		await previous.catch(() => {});
		try {
			return await task();
		} finally {
			release();
			if (this.writeLocks.get(filePath) === tail) {
				this.writeLocks.delete(filePath);
			}
		}
	}

	/** 메모리 변경 알림 구독 */
	subscribe(listener: () => void): () => void {
		this.listeners.add(listener);
		return () => {
			this.listeners.delete(listener);
		};
	}

	/** 캐시를 비우고 구독자 및 UI 버전을 갱신합니다. */
	invalidateCache(): void {
		this.scopeCache.clear();
		bumpMemorySnapshotVersion();
		this.notifyListeners();
	}

	private notifyListeners(): void {
		for (const listener of this.listeners) {
			try {
				listener();
			} catch (err: unknown) {
				debugLogger.logWarn('memory', `Memory listener error: ${normalizeError(err).message}`);
			}
		}
	}

	/** 현재 활성 프로젝트 ID/이름 결정 */
	private resolveProjectContext(
		projectId?: string,
		projectName?: string,
	): { projectId: string; projectName: string } {
		if (projectId && projectId.trim()) {
			const list = this.plugin.settings.projects?.list ?? [];
			const matched = list.find((p) => p.id === projectId);
			return {
				projectId: projectId.trim(),
				projectName: projectName?.trim() || matched?.name || projectId.trim(),
			};
		}

		const active = getActiveProject();
		const fallbackId = active?.id || DEFAULT_PROJECT_ID;
		const fallbackName = projectName?.trim() || active?.name || fallbackId;
		return {
			projectId: fallbackId,
			projectName: fallbackName,
		};
	}

	/** 단일 스코프 파일의 전체 항목 목록 로드 (TTL 캐시 적용) */
	async getScopeEntries(
		scope: MemoryScope,
		projectId?: string,
		forceRefresh = false,
	): Promise<{ filePath: string; entries: MemoryEntry[] }> {
		const prefs = resolveMemoryPreferences(this.plugin.settings.memory);
		const resolvedProject = scope === 'project' ? this.resolveProjectContext(projectId) : null;
		const filePath = resolveMemoryFilePath(
			prefs.rootPath,
			scope,
			resolvedProject?.projectId,
		);

		const now = Date.now();
		const cached = this.scopeCache.get(filePath);
		if (!forceRefresh && cached && now - cached.loadedAt < this.cacheTtlMs) {
			return { filePath, entries: cached.entries };
		}

		const raw = await readMemoryFile(this.plugin.app, filePath);
		const entries = raw ? parseMemoryMarkdown(raw, scope) : [];

		if (!this.isDestroyed) {
			this.scopeCache.set(filePath, {
				filePath,
				entries,
				loadedAt: now,
			});
		}

		return { filePath, entries };
	}

	/**
	 * 전역 + 현재 프로젝트 통합 스냅샷을 반환합니다.
	 * 설정된 maxTotalTokens 예산에 맞춰 최신 기억 우선으로 트림합니다.
	 */
	async getSnapshot(
		projectId?: string,
		projectName?: string,
		forceRefresh = false,
	): Promise<MemorySnapshot> {
		const prefs = resolveMemoryPreferences(this.plugin.settings.memory);
		const projCtx = this.resolveProjectContext(projectId, projectName);

		const [globalData, projectData] = await Promise.all([
			this.getScopeEntries('global', undefined, forceRefresh),
			this.getScopeEntries('project', projCtx.projectId, forceRefresh),
		]);

		const budgeted = applyMemoryTokenBudget(
			globalData.entries,
			projectData.entries,
			prefs.maxTotalTokens,
		);

		const totalCount = budgeted.globalEntries.length + budgeted.projectEntries.length;
		const fullCount = globalData.entries.length + projectData.entries.length;
		const omittedCount = Math.max(0, fullCount - totalCount);

		return {
			globalScope: {
				scope: 'global',
				filePath: globalData.filePath,
				entries: budgeted.globalEntries,
				estimatedTokens: budgeted.globalTokens,
			},
			projectScope: {
				scope: 'project',
				filePath: projectData.filePath,
				projectId: projCtx.projectId,
				projectName: projCtx.projectName,
				entries: budgeted.projectEntries,
				estimatedTokens: budgeted.projectTokens,
			},
			totalCount,
			totalEstimatedTokens: budgeted.globalTokens + budgeted.projectTokens,
			truncated: budgeted.truncated,
			...(omittedCount > 0 ? { omittedCount } : {}),
		};
	}

	/**
	 * 토큰 예산 트림 전 전체 장기메모리 항목을 대상으로 경량 키워드/2-gram 검색을 수행합니다.
	 */
	async searchMemories(
		query: string,
		options?: { scope?: 'all' | MemoryScope; projectId?: string; limit?: number },
	): Promise<Array<{ entry: MemoryEntry; score: number }>> {
		const trimmedQuery = query.trim();
		if (!trimmedQuery) return [];

		const scopeOption = options?.scope ?? 'all';
		const limit = Math.max(1, Math.min(20, Math.floor(options?.limit ?? 10)));

		const candidates: MemoryEntry[] = [];
		if (scopeOption === 'all' || scopeOption === 'global') {
			const globalData = await this.getScopeEntries('global');
			candidates.push(...globalData.entries);
		}
		if (scopeOption === 'all' || scopeOption === 'project') {
			const projCtx = this.resolveProjectContext(options?.projectId);
			const projectData = await this.getScopeEntries('project', projCtx.projectId);
			candidates.push(...projectData.entries);
		}

		const scored: Array<{ entry: MemoryEntry; score: number }> = [];
		for (const entry of candidates) {
			const score = scoreMemorySearchQuery(entry.content, trimmedQuery);
			if (score > 0) {
				scored.push({ entry, score });
			}
		}

		scored.sort((a, b) => b.score - a.score || a.entry.id.localeCompare(b.entry.id));
		return scored.slice(0, limit);
	}

	/** 스코프 파일이 없으면 기본 템플릿을 생성하고 경로를 반환합니다. */
	async ensureFileExists(
		scope: MemoryScope,
		projectId?: string,
		projectName?: string,
	): Promise<string> {
		const prefs = resolveMemoryPreferences(this.plugin.settings.memory);
		const projCtx = scope === 'project' ? this.resolveProjectContext(projectId, projectName) : null;
		const filePath = resolveMemoryFilePath(prefs.rootPath, scope, projCtx?.projectId);

		return this.withFileLock(filePath, async () => {
			const existing = await readMemoryFile(this.plugin.app, filePath);
			if (existing === null) {
				const template = serializeMemoryMarkdown([], {
					scope,
					projectId: projCtx?.projectId,
					projectName: projCtx?.projectName,
				});
				await writeMemoryFile(this.plugin.app, filePath, template);
				this.invalidateCache();
			}
			return filePath;
		});
	}

	/** 새 기억 항목을 저장합니다 (동일/유사 내용 중복 저장 방지 및 파일 쓰기 락 적용). */
	async saveMemory(
		scope: MemoryScope,
		rawContent: string,
		projectId?: string,
		projectName?: string,
	): Promise<{
		entry: MemoryEntry;
		event: ChatMemoryEvent;
		deduplicated: boolean;
		matchType?: 'exact' | 'similar';
	}> {
		const content = sanitizeMemoryEntryContent(rawContent);
		if (!content) {
			throw new Error('Memory content cannot be empty.');
		}

		const prefs = resolveMemoryPreferences(this.plugin.settings.memory);
		const projCtx = scope === 'project' ? this.resolveProjectContext(projectId, projectName) : null;
		const targetPath = resolveMemoryFilePath(prefs.rootPath, scope, projCtx?.projectId);

		return this.withFileLock(targetPath, async () => {
			const { filePath, entries } = await this.getScopeEntries(scope, projCtx?.projectId, true);

			const matched = findMatchingMemoryEntry(entries, content);
			if (matched) {
				return {
					entry: matched.entry,
					deduplicated: true,
					matchType: matched.matchType,
					event: {
						id: generateUUID(),
						action: 'save',
						scope,
						entryId: matched.entry.id,
						content: matched.entry.content,
						filePath,
						...(projCtx ? { projectId: projCtx.projectId, projectName: projCtx.projectName } : {}),
					},
				};
			}

			const newEntry: MemoryEntry = {
				id: allocateNextMemoryId(entries),
				content,
				scope,
			};
			const nextEntries = [...entries, newEntry];
			const markdown = serializeMemoryMarkdown(nextEntries, {
				scope,
				projectId: projCtx?.projectId,
				projectName: projCtx?.projectName,
			});
			await writeMemoryFile(this.plugin.app, filePath, markdown);
			this.invalidateCache();

			return {
				entry: newEntry,
				deduplicated: false,
				event: {
					id: generateUUID(),
					action: 'save',
					scope,
					entryId: newEntry.id,
					content: newEntry.content,
					filePath,
					...(projCtx ? { projectId: projCtx.projectId, projectName: projCtx.projectName } : {}),
				},
			};
		});
	}

	/** 기존 기억 항목을 ID 기준으로 수정합니다. */
	async updateMemory(
		scope: MemoryScope,
		entryId: string,
		rawContent: string,
		projectId?: string,
		projectName?: string,
	): Promise<{ entry: MemoryEntry; event: ChatMemoryEvent }> {
		const targetId = entryId.trim();
		if (!targetId) {
			throw new Error('Memory entry id is required.');
		}
		const content = sanitizeMemoryEntryContent(rawContent);
		if (!content) {
			throw new Error('Memory content cannot be empty.');
		}

		const prefs = resolveMemoryPreferences(this.plugin.settings.memory);
		const projCtx = scope === 'project' ? this.resolveProjectContext(projectId, projectName) : null;
		const targetPath = resolveMemoryFilePath(prefs.rootPath, scope, projCtx?.projectId);

		return this.withFileLock(targetPath, async () => {
			const { filePath, entries } = await this.getScopeEntries(scope, projCtx?.projectId, true);
			const targetIdx = entries.findIndex((e) => e.id === targetId);
			if (targetIdx === -1) {
				throw new Error(`Memory entry "${targetId}" not found in ${scope} scope.`);
			}

			const previousContent = entries[targetIdx].content;
			const updatedEntry: MemoryEntry = {
				...entries[targetIdx],
				content,
			};
			const nextEntries = entries.map((e, idx) => (idx === targetIdx ? updatedEntry : e));
			const markdown = serializeMemoryMarkdown(nextEntries, {
				scope,
				projectId: projCtx?.projectId,
				projectName: projCtx?.projectName,
			});
			await writeMemoryFile(this.plugin.app, filePath, markdown);
			this.invalidateCache();

			return {
				entry: updatedEntry,
				event: {
					id: generateUUID(),
					action: 'update',
					scope,
					entryId: updatedEntry.id,
					content: updatedEntry.content,
					previousContent,
					filePath,
					...(projCtx ? { projectId: projCtx.projectId, projectName: projCtx.projectName } : {}),
				},
			};
		});
	}

	/** 기존 기억 항목을 ID 기준으로 삭제합니다. */
	async deleteMemory(
		scope: MemoryScope,
		entryId: string,
		projectId?: string,
		projectName?: string,
	): Promise<{ deleted: MemoryEntry; event: ChatMemoryEvent }> {
		const targetId = entryId.trim();
		if (!targetId) {
			throw new Error('Memory entry id is required.');
		}

		const prefs = resolveMemoryPreferences(this.plugin.settings.memory);
		const projCtx = scope === 'project' ? this.resolveProjectContext(projectId, projectName) : null;
		const targetPath = resolveMemoryFilePath(prefs.rootPath, scope, projCtx?.projectId);

		return this.withFileLock(targetPath, async () => {
			const { filePath, entries } = await this.getScopeEntries(scope, projCtx?.projectId, true);
			const target = entries.find((e) => e.id === targetId);
			if (!target) {
				throw new Error(`Memory entry "${targetId}" not found in ${scope} scope.`);
			}

			const nextEntries = entries.filter((e) => e.id !== targetId);
			const markdown = serializeMemoryMarkdown(nextEntries, {
				scope,
				projectId: projCtx?.projectId,
				projectName: projCtx?.projectName,
			});
			await writeMemoryFile(this.plugin.app, filePath, markdown);
			this.invalidateCache();

			return {
				deleted: target,
				event: {
					id: generateUUID(),
					action: 'delete',
					scope,
					entryId: target.id,
					content: target.content,
					filePath,
					...(projCtx ? { projectId: projCtx.projectId, projectName: projCtx.projectName } : {}),
				},
			};
		});
	}

	/**
	 * 채팅 뱃지 Undo 요청 시 메모리 변경 이벤트를 되돌립니다.
	 * - save → 해당 ID 삭제
	 * - update → previousContent로 복원
	 * - delete → 동일 ID 및 원문 내용으로 복원
	 */
	async undoEvent(event: ChatMemoryEvent): Promise<boolean> {
		if (event.undone) return false;

		const prefs = resolveMemoryPreferences(this.plugin.settings.memory);
		const projCtx =
			event.scope === 'project'
				? this.resolveProjectContext(event.projectId, event.projectName)
				: null;
		const targetPath = resolveMemoryFilePath(prefs.rootPath, event.scope, projCtx?.projectId);

		return this.withFileLock(targetPath, async () => {
			const { filePath, entries } = await this.getScopeEntries(
				event.scope,
				projCtx?.projectId,
				true,
			);

			let nextEntries: MemoryEntry[];
			if (event.action === 'save') {
				const exists = entries.some((e) => e.id === event.entryId);
				if (!exists) return false;
				nextEntries = entries.filter((e) => e.id !== event.entryId);
			} else if (event.action === 'update') {
				const idx = entries.findIndex((e) => e.id === event.entryId);
				if (idx === -1 || !event.previousContent) return false;
				nextEntries = entries.map((e, i) =>
					i === idx ? { ...e, content: event.previousContent as string } : e,
				);
			} else {
				// delete 되돌리기: 동일 ID가 이미 없으면 재삽입
				if (entries.some((e) => e.id === event.entryId)) {
					return false;
				}
				nextEntries = [
					...entries,
					{ id: event.entryId, content: event.content, scope: event.scope },
				];
			}

			const markdown = serializeMemoryMarkdown(nextEntries, {
				scope: event.scope,
				projectId: projCtx?.projectId,
				projectName: projCtx?.projectName,
			});
			await writeMemoryFile(this.plugin.app, filePath, markdown);
			this.invalidateCache();
			return true;
		});
	}

	/** 지정 스코프의 모든 기억을 초기화합니다(파일 헤더는 유지). */
	async clearScope(
		scope: MemoryScope,
		projectId?: string,
		projectName?: string,
	): Promise<void> {
		const prefs = resolveMemoryPreferences(this.plugin.settings.memory);
		const projCtx = scope === 'project' ? this.resolveProjectContext(projectId, projectName) : null;
		const filePath = resolveMemoryFilePath(prefs.rootPath, scope, projCtx?.projectId);

		await this.withFileLock(filePath, async () => {
			const markdown = serializeMemoryMarkdown([], {
				scope,
				projectId: projCtx?.projectId,
				projectName: projCtx?.projectName,
			});
			await writeMemoryFile(this.plugin.app, filePath, markdown);
			this.invalidateCache();
		});
	}
}
