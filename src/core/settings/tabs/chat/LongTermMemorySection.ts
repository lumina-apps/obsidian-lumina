/**
 * 설정 → 채팅 탭 내 크로스세션 장기메모리(Long-Term Memory) 관리 섹션 렌더러.
 */

import { Modal, Notice, Setting, type App } from 'obsidian';
import type { LuminaSettingTab } from '../../settingTab';
import { t } from '../../../../shared/locales/helpers';
import { createFeatureCard, createMultilineDesc } from '../../../../shared/utils/settingHelpers';
import { debugLogger } from '../../../../shared/debugLogger';
import { normalizeError } from '../../../../shared/utils/errorUtils';
import type {
	LongTermMemoryPreferences,
	MemoryScope,
} from '../../../../shared/types/memory.types';
import {
	DEFAULT_MEMORY_MAX_TOKENS,
	DEFAULT_MEMORY_ROOT_PATH,
	MAX_MEMORY_MAX_TOKENS,
	MIN_MEMORY_MAX_TOKENS,
	clampMemoryMaxTokens,
	normalizeMemoryRootPath,
	resolveMemoryPreferences,
} from '../../../memory/memorySettings';
import { openOrEditMemoryFile } from '../../../memory/memoryStoreFile';
import { getActiveProject } from '../../../store/projectStore';

/** 초기화 확인용 경량 모달 (Obsidian 표준 DOM API만 사용) */
class ConfirmClearMemoryModal extends Modal {
	private readonly message: string;
	private readonly onConfirm: () => Promise<void>;

	constructor(app: App, message: string, onConfirm: () => Promise<void>) {
		super(app);
		this.message = message;
		this.onConfirm = onConfirm;
	}

	onOpen(): void {
		const { contentEl } = this;
		contentEl.empty();
		contentEl.addClass('lumina-memory-confirm-modal');

		this.setTitle(t('settings.chat.longTermMemory.clearConfirmTitle'));
		contentEl.createEl('p', { text: this.message });

		const actionsEl = contentEl.createDiv({ cls: 'lumina-memory-file-modal__actions' });
		const cancelBtn = actionsEl.createEl('button', {
			text: t('common.cancel'),
			attr: { type: 'button' },
		});
		cancelBtn.addEventListener('click', () => this.close());

		const confirmBtn = actionsEl.createEl('button', {
			text: t('settings.chat.longTermMemory.clearConfirmBtn'),
			cls: 'mod-warning',
			attr: { type: 'button' },
		});
		confirmBtn.addEventListener('click', () => {
			void (async () => {
				try {
					await this.onConfirm();
				} finally {
					this.close();
				}
			})();
		});
	}

	onClose(): void {
		this.contentEl.empty();
	}
}

/** 설정 객체에서 정규화된 LongTermMemoryPreferences를 읽고 필요 시 반영 */
function getMutablePrefs(tab: LuminaSettingTab): LongTermMemoryPreferences {
	const resolved = resolveMemoryPreferences(tab.plugin.settings.memory);
	tab.plugin.settings.memory = resolved;
	return resolved;
}

/** 장기메모리 설정 섹션 렌더링 */
export function renderLongTermMemorySection(tab: LuminaSettingTab, el: HTMLElement): void {
	const prefs = resolveMemoryPreferences(tab.plugin.settings.memory);

	tab.sectionHeading(el, t('settings.chat.longTermMemory.heading'));

	const card = createFeatureCard(el, prefs.enabled);
	card.addClass('lumina-memory-settings-card');

	new Setting(card)
		.setName(t('settings.chat.longTermMemory.enableName'))
		.setDesc(createMultilineDesc(t('settings.chat.longTermMemory.enableDesc')))
		.addToggle((toggle) => {
			toggle.setValue(prefs.enabled).onChange(async (val) => {
				const current = getMutablePrefs(tab);
				current.enabled = val;
				await tab.saveAndSync();
				if (val) {
					await tab.plugin.ensureMemoryManager();
				} else {
					tab.plugin.memoryManager?.destroy();
					tab.plugin.memoryManager = null;
				}
				tab.plugin.syncMemoryExcludedPathsToRag();
				tab.refreshDisplay();
			});
		});

	// 비활성 상태라도 검색 모드에서는 하위 옵션을 DOM에 렌더링해 검색 가능하게 유지
	if (!prefs.enabled && !tab.searchQuery) {
		return;
	}

	// ── 1. 저장 방식 (자동 저장 vs 승인 후 저장) ───────────────────────────────
	new Setting(card)
		.setName(t('settings.chat.longTermMemory.writeModeName'))
		.setDesc(createMultilineDesc(t('settings.chat.longTermMemory.writeModeDesc')))
		.addDropdown((dropdown) => {
			dropdown
				.addOption('auto', t('settings.chat.longTermMemory.writeModeAuto'))
				.addOption('approval', t('settings.chat.longTermMemory.writeModeApproval'))
				.setValue(prefs.writeMode)
				.onChange(async (val) => {
					const current = getMutablePrefs(tab);
					current.writeMode = val === 'approval' ? 'approval' : 'auto';
					await tab.saveAndSync();
				});
		});

	// ── 2. 저장 폴더 경로 (보이는 폴더 기본 + 숨김 폴더 지원) ───────────────────
	new Setting(card)
		.setName(t('settings.chat.longTermMemory.rootPathName'))
		.setDesc(createMultilineDesc(t('settings.chat.longTermMemory.rootPathDesc')))
		.addText((text) => {
			let composing = false;
			const inputEl = text.inputEl;
			inputEl.spellcheck = false;
			text.setPlaceholder(DEFAULT_MEMORY_ROOT_PATH).setValue(prefs.rootPath);

			const commitPath = async () => {
				const raw = inputEl.value;
				if (raw.trim() === prefs.rootPath) {
					inputEl.value = prefs.rootPath;
					return;
				}
				const normalized = normalizeMemoryRootPath(raw);
				if (!normalized) {
					new Notice(t('settings.chat.longTermMemory.invalidPathNotice'));
					inputEl.value = prefs.rootPath;
					return;
				}
				const current = getMutablePrefs(tab);
				current.rootPath = normalized;
				await tab.saveAndSync();
				tab.plugin.memoryManager?.invalidateCache();
				tab.plugin.syncMemoryExcludedPathsToRag();
				tab.refreshDisplay();
			};

			inputEl.addEventListener('compositionstart', () => {
				composing = true;
			});
			inputEl.addEventListener('compositionend', () => {
				composing = false;
			});
			inputEl.addEventListener('blur', () => {
				if (!composing) {
					void commitPath();
				}
			});
			inputEl.addEventListener('keydown', (e: KeyboardEvent) => {
				if (e.key === 'Enter' && !e.isComposing) {
					e.preventDefault();
					inputEl.blur();
				} else if (e.key === 'Escape') {
					inputEl.value = prefs.rootPath;
					inputEl.blur();
				}
			});
		});

	card.createDiv({
		text: t('settings.chat.longTermMemory.ragExcludedHint'),
		cls: 'lumina-memory-settings-hint',
	});

	// ── 3. 최대 토큰 예산 ─────────────────────────────────────────────────────
	new Setting(card)
		.setName(t('settings.chat.longTermMemory.maxTokensName'))
		.setDesc(
			t('settings.chat.longTermMemory.maxTokensDesc', {
				min: MIN_MEMORY_MAX_TOKENS,
				max: MAX_MEMORY_MAX_TOKENS,
			}),
		)
		.addText((text) => {
			const inputEl = text.inputEl;
			inputEl.type = 'number';
			inputEl.min = String(MIN_MEMORY_MAX_TOKENS);
			inputEl.max = String(MAX_MEMORY_MAX_TOKENS);
			inputEl.step = '100';
			text.setPlaceholder(String(DEFAULT_MEMORY_MAX_TOKENS)).setValue(String(prefs.maxTotalTokens));

			const commitTokens = async () => {
				const parsed = Number.parseInt(inputEl.value, 10);
				const clamped = clampMemoryMaxTokens(
					Number.isFinite(parsed) ? parsed : DEFAULT_MEMORY_MAX_TOKENS,
				);
				inputEl.value = String(clamped);
				const current = getMutablePrefs(tab);
				if (current.maxTotalTokens === clamped) return;
				current.maxTotalTokens = clamped;
				await tab.saveAndSync();
				tab.plugin.memoryManager?.invalidateCache();
				tab.refreshDisplay();
			};

			inputEl.addEventListener('blur', () => {
				void commitTokens();
			});
			inputEl.addEventListener('keydown', (e: KeyboardEvent) => {
				if (e.key === 'Enter') {
					e.preventDefault();
					inputEl.blur();
				}
			});
		});

	// ── 4. 현재 상태 & 파일 열기 / 초기화 ─────────────────────────────────────
	// 비활성 상태의 검색 렌더링 중에는 메모리 매니저를 강제 초기화하지 않는다
	let refreshStatus: (() => Promise<void>) | undefined;
	if (prefs.enabled) {
		const statusEl = card.createDiv({
			text: t('settings.chat.longTermMemory.statusLoading'),
			cls: 'lumina-memory-settings-status',
		});

		refreshStatus = async () => {
			const mgr = await tab.plugin.ensureMemoryManager();
			if (!mgr || !statusEl.isConnected) return;
			const activeProject = getActiveProject();
			const snap = await mgr.getSnapshot(activeProject?.id, activeProject?.name);
			if (!statusEl.isConnected) return;
			statusEl.textContent = t('settings.chat.longTermMemory.statusSummary', {
				global: snap.globalScope.entries.length,
				project: snap.projectScope.entries.length,
				projectName: snap.projectScope.projectName || snap.projectScope.projectId || 'default',
				tokens: snap.totalEstimatedTokens.toLocaleString(),
			});
		};
		void refreshStatus();
	}

	const openScopeFile = async (scope: MemoryScope) => {
		const mgr = await tab.plugin.ensureMemoryManager();
		if (!mgr) return;
		const activeProject = getActiveProject();
		const snap = await mgr.getSnapshot(activeProject?.id, activeProject?.name);
		const target = scope === 'global' ? snap.globalScope : snap.projectScope;
		await openOrEditMemoryFile(
			tab.app,
			target.filePath,
			async () => {
				await mgr.ensureFileExists(scope, target.projectId, target.projectName);
			},
			() => {
				mgr.invalidateCache();
				if (refreshStatus) {
					void refreshStatus();
				}
			},
			{ closeSettingsModal: true },
		);
	};

	const clearScopeWithConfirm = (scope: MemoryScope) => {
		const activeProject = getActiveProject();
		const msg =
			scope === 'global'
				? t('settings.chat.longTermMemory.clearGlobalConfirm')
				: t('settings.chat.longTermMemory.clearProjectConfirm', {
					name: activeProject?.name || activeProject?.id || 'default',
				});
		new ConfirmClearMemoryModal(tab.app, msg, async () => {
			try {
				const mgr = await tab.plugin.ensureMemoryManager();
				if (!mgr) return;
				await mgr.clearScope(scope, activeProject?.id, activeProject?.name);
				new Notice(t('settings.chat.longTermMemory.clearSuccess'));
				await refreshStatus?.();
			} catch (err: unknown) {
				debugLogger.logError('memory', normalizeError(err));
			}
		}).open();
	};

	new Setting(card)
		.setClass('lumina-memory-manage-setting')
		.setName(t('settings.chat.longTermMemory.manageTitle'))
		.setDesc(t('settings.chat.longTermMemory.manageDesc'))
		.addButton((btn) => {
			btn.setButtonText(t('settings.chat.longTermMemory.openGlobalBtn')).onClick(() => {
				void openScopeFile('global');
			});
		})
		.addButton((btn) => {
			btn.setButtonText(t('settings.chat.longTermMemory.openProjectBtn')).onClick(() => {
				void openScopeFile('project');
			});
		})
		.addButton((btn) => {
			btn.setButtonText(t('settings.chat.longTermMemory.clearProjectBtn')).onClick(() => {
				clearScopeWithConfirm('project');
			});
		})
		.addButton((btn) => {
			btn.setButtonText(t('settings.chat.longTermMemory.clearGlobalBtn'));
			// minAppVersion(1.11.4) 호환: setDestructive(@since 1.13.0) 미지원 환경에서는 setWarning으로 폴백
			const btnCompat = btn as unknown as { setDestructive?: () => void; setWarning?: () => void };
			if (typeof btnCompat.setDestructive === 'function') {
				btnCompat.setDestructive();
			} else if (typeof btnCompat.setWarning === 'function') {
				btnCompat.setWarning();
			}
			btn.onClick(() => {
				clearScopeWithConfirm('global');
			});
		});
}
