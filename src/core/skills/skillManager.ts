/**
 * Agent Skills 수명주기, 캐시, 온디맨드 로드 및 리소스 접근 매니저.
 */

import type { EventRef, TAbstractFile } from 'obsidian';
import type LuminaPlugin from '../../main';
import type {
	SkillDocument,
	SkillMetadata,
	SkillScanResult,
} from '../../shared/types/skill.types';
import { debugLogger } from '../../shared/debugLogger';
import { normalizeError } from '../../shared/utils/errorUtils';
import { parseSkillMarkdown } from './skillParser';
import {
	MAX_SKILL_FILE_BYTES,
	listSkillResources,
	readSkillFileSafely,
	scanSkillsFromVault,
} from './skillScanner';
import { resolveAgentSkillsPreferences } from './skillSettings';

/** 기본 메타데이터 캐시 유효 시간 (10초) */
const DEFAULT_CACHE_TTL_MS = 10_000;

export class SkillManager {
	private plugin: LuminaPlugin;
	private scanCache: SkillScanResult | null = null;
	private readonly cacheTtlMs = DEFAULT_CACHE_TTL_MS;
	private eventRefs: EventRef[] = [];
	private listeners = new Set<() => void>();
	private inFlightScan: Promise<SkillScanResult> | null = null;
	private isInitialized = false;
	private isDestroyed = false;

	constructor(plugin: LuminaPlugin) {
		this.plugin = plugin;
	}

	/**
	 * 볼트 파일 변경 이벤트를 구독해 스킬 루트 경로 하위의 변경을 감지하고 캐시를 무효화합니다.
	 * (점 시작 숨김 폴더는 Obsidian vault 이벤트가 발생하지 않으므로 TTL + 수동 새로고침으로 보완합니다.)
	 */
	init(): void {
		if (this.isInitialized || this.isDestroyed) return;
		this.isInitialized = true;

		const { vault } = this.plugin.app;
		const handlePathChange = (file: TAbstractFile, oldPath?: string) => {
			if (this.isDestroyed) return;
			const prefs = resolveAgentSkillsPreferences(this.plugin.settings.skills);
			const isUnderSkillRoot = (targetPath: string | undefined): boolean => {
				if (!targetPath) return false;
				return prefs.paths.some(
					(root) => targetPath === root || targetPath.startsWith(`${root}/`),
				);
			};
			if (isUnderSkillRoot(file?.path) || isUnderSkillRoot(oldPath)) {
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
		this.scanCache = null;
		this.inFlightScan = null;
		this.listeners.clear();
	}

	/** 스킬 목록 변경 알림 구독 */
	subscribe(listener: () => void): () => void {
		this.listeners.add(listener);
		return () => {
			this.listeners.delete(listener);
		};
	}

	/** 캐시를 비우고 구독자에게 변경을 알립니다. */
	invalidateCache(): void {
		this.scanCache = null;
		this.notifyListeners();
	}

	private notifyListeners(): void {
		for (const listener of this.listeners) {
			try {
				listener();
			} catch (err: unknown) {
				debugLogger.logWarn('skills', `Skill listener error: ${normalizeError(err).message}`);
			}
		}
	}

	/** 강제 재스캔을 수행하고 구독자에게 최신 상태를 알립니다. */
	async refresh(): Promise<SkillScanResult> {
		this.scanCache = null;
		const result = await this.getScanResult(true);
		this.notifyListeners();
		return result;
	}

	/** 설정된 경로에서 스킬 메타데이터를 조회합니다 (TTL 캐시 사용). */
	async getScanResult(forceRefresh = false): Promise<SkillScanResult> {
		if (this.isDestroyed) {
			return { skills: [], skipped: [], scannedAt: Date.now() };
		}

		const now = Date.now();
		if (
			!forceRefresh &&
			this.scanCache &&
			now - this.scanCache.scannedAt < this.cacheTtlMs
		) {
			return this.scanCache;
		}

		if (this.inFlightScan && !forceRefresh) {
			return this.inFlightScan;
		}

		const prefs = resolveAgentSkillsPreferences(this.plugin.settings.skills);
		const scanPromise = scanSkillsFromVault(this.plugin.app, prefs.paths)
			.then((res) => {
				if (!this.isDestroyed) {
					this.scanCache = res;
				}
				return res;
			})
			.finally(() => {
				if (this.inFlightScan === scanPromise) {
					this.inFlightScan = null;
				}
			});

		this.inFlightScan = scanPromise;
		return scanPromise;
	}

	/**
	 * 현재 활성화된(enabled=true && disabledSkills 미포함) 스킬 목록만 반환합니다.
	 */
	async getActiveSkills(forceRefresh = false): Promise<SkillMetadata[]> {
		const prefs = resolveAgentSkillsPreferences(this.plugin.settings.skills);
		if (!prefs.enabled) return [];

		const scan = await this.getScanResult(forceRefresh);
		const disabledSet = new Set(prefs.disabledSkills);
		return scan.skills.filter((s) => !disabledSet.has(s.name));
	}

	/**
	 * 특정 활성 스킬의 전체 SKILL.md 본문과 번들 리소스 경로 목록을 로드합니다.
	 */
	async loadSkill(name: string): Promise<SkillDocument | null> {
		const targetName = name.trim();
		if (!targetName) return null;

		const activeSkills = await this.getActiveSkills();
		const meta = activeSkills.find((s) => s.name === targetName);
		if (!meta) return null;

		const adapter = this.plugin.app.vault.adapter;
		const stat = await adapter.stat(meta.skillFilePath);
		if (stat && stat.size > MAX_SKILL_FILE_BYTES) {
			throw new Error(
				`Skill "${meta.name}" exceeds maximum size (${MAX_SKILL_FILE_BYTES} bytes).`,
			);
		}

		const rawContent = await adapter.read(meta.skillFilePath);
		const parsed = parseSkillMarkdown(rawContent, meta.skillFilePath, meta.sourceRootPath);
		if ('error' in parsed) {
			throw new Error(parsed.error);
		}

		const resources = await listSkillResources(this.plugin.app, meta.skillDirPath);
		return {
			meta: parsed.meta,
			body: parsed.body,
			resources,
		};
	}

	/**
	 * 활성 스킬 폴더 내 번들 리소스 파일을 안전하게 읽습니다.
	 */
	async readSkillResource(name: string, relativePath: string): Promise<string> {
		const targetName = name.trim();
		if (!targetName) {
			throw new Error('Skill name is required.');
		}

		const activeSkills = await this.getActiveSkills();
		const meta = activeSkills.find((s) => s.name === targetName);
		if (!meta) {
			throw new Error(`Active skill "${targetName}" not found.`);
		}

		return readSkillFileSafely(this.plugin.app, meta.skillDirPath, relativePath);
	}
}
