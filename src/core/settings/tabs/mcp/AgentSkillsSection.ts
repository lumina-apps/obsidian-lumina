/**
 * 설정 → MCP 탭 내 Agent Skills (SKILL.md) 관리 섹션 렌더러.
 */

import { Modal, Notice, Setting, TFile, normalizePath, setIcon, type App } from 'obsidian';
import type { LuminaSettingTab } from '../../settingTab';
import { t } from '../../../../shared/locales/helpers';
import { createFeatureCard, createMultilineDesc } from '../../../../shared/utils/settingHelpers';
import { debugLogger } from '../../../../shared/debugLogger';
import { normalizeError } from '../../../../shared/utils/errorUtils';
import type { AgentSkillsPreferences, SkillMetadata } from '../../../../shared/types/skill.types';
import {
	DEFAULT_SKILL_ROOT_PATH,
	normalizeSkillRootPath,
	resolveAgentSkillsPreferences,
} from '../../../skills/skillSettings';
import { createAndOpenSkill, slugifySkillName } from '../../../skills/skillCreator';

/** 새 스킬 이름·설명을 입력받는 경량 모달 */
class CreateSkillModal extends Modal {
	private rawName = '';
	private description = '';
	private readonly primaryRootPath: string;
	private readonly onSubmit: (name: string, description: string) => Promise<void>;

	constructor(
		app: App,
		primaryRootPath: string,
		onSubmit: (name: string, description: string) => Promise<void>,
	) {
		super(app);
		this.primaryRootPath = primaryRootPath;
		this.onSubmit = onSubmit;
	}

	onOpen(): void {
		const { contentEl } = this;
		contentEl.empty();
		contentEl.addClass('lumina-skill-create-modal');

		this.setTitle(t('settings.mcp.agentSkills.createModalTitle'));

		const previewEl = contentEl.createDiv({ cls: 'lumina-skill-create-modal__preview' });
		const updatePreview = () => {
			const slug = slugifySkillName(this.rawName);
			previewEl.textContent = slug
				? `${this.primaryRootPath}/${slug}/SKILL.md`
				: `${this.primaryRootPath}/<skill-name>/SKILL.md`;
		};

		new Setting(contentEl)
			.setName(t('settings.mcp.agentSkills.createNameLabel'))
			.setClass('lumina-skill-create-modal__name-setting')
			.addText((text) => {
				text.setPlaceholder(t('settings.mcp.agentSkills.createNamePlaceholder'));
				text.onChange((val) => {
					this.rawName = val;
					updatePreview();
				});
				window.setTimeout(() => text.inputEl.focus(), 20);
			});

		contentEl.appendChild(previewEl);
		updatePreview();

		new Setting(contentEl)
			.setName(t('settings.mcp.agentSkills.createDescLabel'))
			.setClass('lumina-skill-create-modal__desc-setting')
			.addTextArea((textArea) => {
				textArea.setPlaceholder(t('settings.mcp.agentSkills.createDescPlaceholder'));
				textArea.inputEl.rows = 4;
				textArea.onChange((val) => {
					this.description = val;
				});
			});

		const actionsEl = contentEl.createDiv({ cls: 'lumina-skill-create-modal__actions' });
		const cancelBtn = actionsEl.createEl('button', {
			text: t('common.cancel'),
			attr: { type: 'button' },
		});
		cancelBtn.addEventListener('click', () => this.close());

		const submitBtn = actionsEl.createEl('button', {
			text: t('settings.mcp.agentSkills.createSubmitBtn'),
			cls: 'mod-cta',
			attr: { type: 'button' },
		});
		submitBtn.addEventListener('click', () => {
			void this.handleSubmit();
		});
	}

	private async handleSubmit(): Promise<void> {
		if (!slugifySkillName(this.rawName)) {
			new Notice(t('settings.mcp.agentSkills.createInvalidName'));
			return;
		}
		await this.onSubmit(this.rawName, this.description);
		this.close();
	}

	onClose(): void {
		this.contentEl.empty();
	}
}

/** 숨김 폴더 또는 볼트 미인덱스 SKILL.md 파일을 보고 편집하는 경량 모달 */
export class SkillFileModal extends Modal {
	private readonly skillName: string;
	private readonly filePath: string;
	private readonly initialContent: string;
	private readonly onSaveContent: (nextContent: string) => Promise<void>;
	private draftContent: string;
	private isSaving = false;

	constructor(
		app: App,
		skillName: string,
		filePath: string,
		initialContent: string,
		onSaveContent: (nextContent: string) => Promise<void>,
	) {
		super(app);
		this.skillName = skillName;
		this.filePath = filePath;
		this.initialContent = initialContent;
		this.draftContent = initialContent;
		this.onSaveContent = onSaveContent;
	}

	onOpen(): void {
		const { contentEl } = this;
		contentEl.empty();
		contentEl.addClass('lumina-skill-file-modal');

		const title = t('settings.mcp.agentSkills.editModalTitle', { name: this.skillName });
		if (typeof this.setTitle === 'function') {
			this.setTitle(title);
		} else {
			this.titleEl.textContent = title;
		}

		const pathEl = contentEl.createDiv({ cls: 'lumina-skill-file-modal__path' });
		pathEl.textContent = this.filePath;

		const hintEl = contentEl.createDiv({ cls: 'lumina-skill-file-modal__hint' });
		hintEl.textContent = t('settings.mcp.agentSkills.editModalHint');

		const textarea = contentEl.createEl('textarea', {
			cls: 'lumina-skill-file-modal__textarea',
		});
		textarea.value = this.initialContent;
		textarea.rows = 14;
		textarea.addEventListener('input', () => {
			this.draftContent = textarea.value;
		});

		const actionsEl = contentEl.createDiv({ cls: 'lumina-skill-file-modal__actions' });
		const cancelBtn = actionsEl.createEl('button', {
			text: t('common.cancel'),
			attr: { type: 'button' },
		});
		cancelBtn.addEventListener('click', () => this.close());

		const saveBtn = actionsEl.createEl('button', {
			text: t('common.save'),
			cls: 'mod-cta',
			attr: { type: 'button' },
		});
		saveBtn.addEventListener('click', () => {
			void this.handleSave(saveBtn);
		});

		window.setTimeout(() => textarea.focus(), 20);
	}

	onClose(): void {
		this.contentEl.empty();
	}

	private async handleSave(saveBtn: HTMLButtonElement): Promise<void> {
		if (this.isSaving) return;
		this.isSaving = true;
		saveBtn.disabled = true;
		try {
			await this.onSaveContent(this.draftContent);
			new Notice(t('settings.mcp.agentSkills.editModalSaved'));
			this.close();
		} catch (err: unknown) {
			debugLogger.logError('skills', normalizeError(err));
			new Notice(t('settings.mcp.agentSkills.editModalSaveError'));
		} finally {
			this.isSaving = false;
			saveBtn.disabled = false;
		}
	}
}

/** 설정 객체에서 정규화된 AgentSkillsPreferences를 읽고 필요 시 반영 */
function getMutablePrefs(tab: LuminaSettingTab): AgentSkillsPreferences {
	const resolved = resolveAgentSkillsPreferences(tab.plugin.settings.skills);
	tab.plugin.settings.skills = resolved;
	return resolved;
}

/** Obsidian 설정 모달 닫기 (에디터로 파일 연 직후 사용) */
function closeObsidianSettingModal(app: App): void {
	const appWithSetting = app as unknown as { setting?: { close?: () => void } };
	appWithSetting.setting?.close?.();
}

/** 볼트 인덱스에 등록된 TFile 탐색 (대소문자 불일치 폴백 포함) */
function findVaultSkillFile(app: App, normPath: string): TFile | null {
	const direct = app.vault.getAbstractFileByPath(normPath);
	if (direct instanceof TFile) return direct;

	const lower = normPath.toLowerCase();
	const files = typeof app.vault.getFiles === 'function' ? app.vault.getFiles() : [];
	return files.find((f) => f.path.toLowerCase() === lower) ?? null;
}

/**
 * 스킬 SKILL.md 파일을 엽니다.
 * - 일반 볼트 파일(TFile)이면 Obsidian 에디터 탭으로 열고 설정 모달을 닫습니다.
 * - 숨김 폴더·볼트 미인덱스 파일이거나 에디터 열기에 실패하면 SkillFileModal로 편집합니다.
 */
export async function openOrEditSkillFile(
	tab: LuminaSettingTab,
	skill: SkillMetadata,
): Promise<void> {
	const { app } = tab;
	const normPath = normalizePath(skill.skillFilePath);

	if (!skill.isHiddenPath) {
		const vaultFile = findVaultSkillFile(app, normPath);
		if (vaultFile) {
			try {
				const leaf = app.workspace.getLeaf('tab');
				await leaf.openFile(vaultFile);
				closeObsidianSettingModal(app);
				return;
			} catch (err: unknown) {
				debugLogger.logWarn(
					'skills',
					`Failed to open skill file in workspace tab, falling back to modal: ${normalizeError(err).message}`,
				);
			}
		}
	}

	try {
		const adapter = app.vault.adapter;
		if (!(await adapter.exists(normPath))) {
			new Notice(t('settings.mcp.agentSkills.openSkillNotFound', { path: normPath }));
			const manager = await tab.plugin.ensureSkillManager();
			await manager?.refresh();
			tab.refreshDisplay();
			return;
		}

		const currentContent = await adapter.read(normPath);
		const modal = new SkillFileModal(app, skill.name, normPath, currentContent, async (nextContent) => {
			const vaultFile = !skill.isHiddenPath ? findVaultSkillFile(app, normPath) : null;
			if (vaultFile) {
				await app.vault.modify(vaultFile, nextContent);
			} else {
				await adapter.write(normPath, nextContent);
			}
			const manager = await tab.plugin.ensureSkillManager();
			await manager?.refresh();
			tab.refreshDisplay();
		});
		modal.open();
	} catch (err: unknown) {
		debugLogger.logError('skills', normalizeError(err));
		new Notice(t('settings.mcp.agentSkills.openSkillNotFound', { path: normPath }));
	}
}

/** 감지된 개별 스킬 카드 렌더링 */
function renderDetectedSkillRow(
	tab: LuminaSettingTab,
	listEl: HTMLElement,
	skill: SkillMetadata,
	prefs: AgentSkillsPreferences,
): void {
	const isSkillEnabled = !prefs.disabledSkills.includes(skill.name);
	const itemEl = listEl.createDiv({
		cls: `lumina-skills-list__item${isSkillEnabled ? '' : ' is-disabled'}`,
	});

	const infoEl = itemEl.createDiv({ cls: 'lumina-skills-list__info' });
	const headerEl = infoEl.createDiv({ cls: 'lumina-skills-list__header' });
	headerEl.createSpan({ text: skill.name, cls: 'lumina-skills-list__name' });
	headerEl.createSpan({ text: skill.skillFilePath, cls: 'lumina-skills-list__path' });

	if (skill.warnings.length > 0) {
		const warnEl = headerEl.createSpan({ cls: 'lumina-skills-list__warn' });
		setIcon(warnEl, 'alert-triangle');
		const warnText = skill.warnings.map((w) => w.message).join(' | ');
		warnEl.setAttr('title', t('settings.mcp.agentSkills.warningTooltip', { warnings: warnText }));
	}

	infoEl.createDiv({ text: skill.description, cls: 'lumina-skills-list__desc' });

	const controlsEl = itemEl.createDiv({ cls: 'lumina-skills-list__controls' });

	const openBtn = controlsEl.createEl('button', {
		cls: 'clickable-icon lumina-skills-list__edit-btn',
		attr: {
			type: 'button',
			'aria-label': t('settings.mcp.agentSkills.openSkillTooltip'),
			title: t('settings.mcp.agentSkills.openSkillTooltip'),
		},
	});
	setIcon(openBtn, 'file-edit');
	openBtn.addEventListener('click', (e: MouseEvent) => {
		e.stopPropagation();
		void openOrEditSkillFile(tab, skill);
	});

	const toggleSetting = new Setting(controlsEl);
	toggleSetting.settingEl.addClass('lumina-skills-list__toggle');
	toggleSetting.addToggle((toggle) => {
		toggle.setValue(isSkillEnabled).onChange(async (val) => {
			const current = getMutablePrefs(tab);
			const nextDisabled = new Set(current.disabledSkills);
			if (val) {
				nextDisabled.delete(skill.name);
			} else {
				nextDisabled.add(skill.name);
			}
			current.disabledSkills = Array.from(nextDisabled);
			await tab.saveAndSync();
			tab.plugin.skillManager?.invalidateCache();
			tab.refreshDisplay();
		});
	});
}

/**
 * MCP 탭 내 Agent Skills 관리 섹션을 렌더링합니다.
 */
export function renderAgentSkillsSection(tab: LuminaSettingTab, el: HTMLElement): void {
	const prefs = resolveAgentSkillsPreferences(tab.plugin.settings.skills);
	tab.sectionHeading(el, t('settings.mcp.agentSkills.title'));

	const skillsCard = createFeatureCard(el, prefs.enabled);

	// ── 1. 전체 활성화 토글 ─────────────────────────────────────────────────
	new Setting(skillsCard)
		.setName(t('settings.mcp.agentSkills.enableName'))
		.setDesc(createMultilineDesc(t('settings.mcp.agentSkills.enableDesc')))
		.addToggle((toggle) => {
			toggle.setValue(prefs.enabled).onChange(async (val) => {
				const current = getMutablePrefs(tab);
				current.enabled = val;
				await tab.saveAndSync();

				if (val) {
					const manager = await tab.plugin.ensureSkillManager();
					await manager?.refresh();
				} else {
					tab.plugin.skillManager?.destroy();
					tab.plugin.skillManager = null;
				}
				tab.plugin.syncSkillExcludedPathsToRag();
				tab.refreshDisplay();
			});
		});

	// 비활성 상태라도 검색 모드에서는 하위 경로·관리 옵션을 DOM에 렌더링해 검색 가능하게 유지
	if (!prefs.enabled && !tab.searchQuery) return;

	// ── 2. 스킬 폴더 경로 관리 (기본 + 복수 경로) ───────────────────────────
	let pendingPathInput = '';
	const pathAddSetting = new Setting(skillsCard)
		.setName(t('settings.mcp.agentSkills.pathsName'))
		.setDesc(createMultilineDesc(t('settings.mcp.agentSkills.pathsDesc')));

	pathAddSetting.addText((text) => {
		text.setPlaceholder(t('settings.mcp.agentSkills.addPathPlaceholder'));
		text.onChange((val) => {
			pendingPathInput = val;
		});
	});

	pathAddSetting.addButton((btn) => {
		btn.setButtonText(t('settings.mcp.agentSkills.addPathBtn')).onClick(async () => {
			const normalized = normalizeSkillRootPath(pendingPathInput);
			if (!normalized) {
				new Notice(t('settings.mcp.agentSkills.invalidPathNotice'));
				return;
			}
			const current = getMutablePrefs(tab);
			if (current.paths.includes(normalized)) {
				new Notice(t('settings.mcp.agentSkills.duplicatePathNotice'));
				return;
			}
			current.paths = [...current.paths, normalized];
			await tab.saveAndSync();
			await tab.plugin.skillManager?.refresh();
			tab.plugin.syncSkillExcludedPathsToRag();
			tab.refreshDisplay();
		});
	});

	const pathsListEl = skillsCard.createDiv({ cls: 'lumina-skills-paths' });
	prefs.paths.forEach((folderPath, idx) => {
		const rowEl = pathsListEl.createDiv({ cls: 'lumina-skills-paths__row' });
		const pathInput = rowEl.createEl('input', {
			cls: 'lumina-skills-paths__input',
			attr: {
				type: 'text',
				value: folderPath,
				spellcheck: 'false',
			},
		});
		pathInput.value = folderPath;

		const commitPathEdit = async () => {
			const rawVal = pathInput.value;
			if (rawVal.trim() === folderPath) {
				pathInput.value = folderPath;
				return;
			}
			const normalized = normalizeSkillRootPath(rawVal);
			if (!normalized) {
				new Notice(t('settings.mcp.agentSkills.invalidPathNotice'));
				pathInput.value = folderPath;
				return;
			}
			const current = getMutablePrefs(tab);
			if (current.paths.some((p, pIdx) => pIdx !== idx && p === normalized)) {
				new Notice(t('settings.mcp.agentSkills.duplicatePathNotice'));
				pathInput.value = folderPath;
				return;
			}
			const nextPaths = [...current.paths];
			nextPaths[idx] = normalized;
			current.paths = nextPaths;
			await tab.saveAndSync();
			await tab.plugin.skillManager?.refresh();
			tab.plugin.syncSkillExcludedPathsToRag();
			tab.refreshDisplay();
		};

		pathInput.addEventListener('blur', () => {
			void commitPathEdit();
		});
		pathInput.addEventListener('keydown', (e: KeyboardEvent) => {
			if (e.key === 'Enter' && !e.isComposing) {
				e.preventDefault();
				pathInput.blur();
			} else if (e.key === 'Escape') {
				pathInput.value = folderPath;
				pathInput.blur();
			}
		});

		if (prefs.paths.length > 1) {
			const removeBtn = rowEl.createEl('button', {
				cls: 'clickable-icon lumina-skills-paths__remove',
				attr: {
					type: 'button',
					'aria-label': t('settings.mcp.agentSkills.removePathTooltip'),
					title: t('settings.mcp.agentSkills.removePathTooltip'),
				},
			});
			setIcon(removeBtn, 'trash-2');
			removeBtn.addEventListener('click', () => {
				void (async () => {
					const current = getMutablePrefs(tab);
					const remaining = current.paths.filter((p) => p !== folderPath);
					current.paths = remaining.length > 0 ? remaining : [DEFAULT_SKILL_ROOT_PATH];
					await tab.saveAndSync();
					await tab.plugin.skillManager?.refresh();
					tab.plugin.syncSkillExcludedPathsToRag();
					tab.refreshDisplay();
				})();
			});
		}
	});

	skillsCard.createDiv({
		text: t('settings.mcp.agentSkills.ragExcludedHint'),
		cls: 'lumina-skills-rag-hint',
	});

	// ── 3. 새 스킬 만들기 & 다시 스캔 ──────────────────────────────────────
	const actionSetting = new Setting(skillsCard).setDesc(t('settings.mcp.agentSkills.desc'));
	actionSetting.settingEl.addClass('lumina-inline-buttons-setting');
	actionSetting.addButton((btn) => {
		btn.setButtonText(t('settings.mcp.agentSkills.createSkillBtn')).setCta().onClick(() => {
			const current = getMutablePrefs(tab);
			const primaryPath = current.paths[0] || DEFAULT_SKILL_ROOT_PATH;
			new CreateSkillModal(tab.app, primaryPath, async (rawName, desc) => {
				try {
					const res = await createAndOpenSkill(tab.app, primaryPath, rawName, desc);
					const manager = await tab.plugin.ensureSkillManager();
					await manager?.refresh();
					tab.plugin.syncSkillExcludedPathsToRag();
					if (res.opened) {
						new Notice(t('settings.mcp.agentSkills.createSuccessOpened', { name: res.skillName }));
						closeObsidianSettingModal(tab.app);
					} else {
						new Notice(t('settings.mcp.agentSkills.createSuccessHidden', { path: res.filePath }));
						tab.refreshDisplay();
					}
				} catch (err: unknown) {
					const msg = err instanceof Error ? err.message : String(err);
					if (msg.startsWith('SKILL_ALREADY_EXISTS:')) {
						new Notice(
							t('settings.mcp.agentSkills.createExistsError', {
								path: msg.slice('SKILL_ALREADY_EXISTS:'.length),
							}),
						);
					} else {
						debugLogger.logError('skills', normalizeError(err));
						new Notice(t('settings.mcp.agentSkills.createInvalidName'));
					}
				}
			}).open();
		});
	});

	actionSetting.addButton((btn) => {
		btn.setButtonText(t('settings.mcp.agentSkills.rescanBtn')).onClick(async () => {
			const manager = await tab.plugin.ensureSkillManager();
			const result = await manager?.refresh();
			new Notice(
				t('settings.mcp.agentSkills.rescanNotice', {
					count: result?.skills.length ?? 0,
				}),
			);
			tab.refreshDisplay();
		});
	});

	// ── 4. 감지된 스킬 목록 (비동기 스캔 결과 주입) ──────────────────────────
	// 비활성 상태의 검색 렌더링 중에는 스킬 매니저 생성 및 볼트 스캔을 실행하지 않는다
	if (prefs.enabled) {
		const detectedContainer = skillsCard.createDiv({ cls: 'lumina-skills-detected' });
		const titleEl = detectedContainer.createDiv({
			text: t('settings.mcp.agentSkills.detectedTitle', { count: 0 }),
			cls: 'lumina-skills-detected__title',
		});
		const listEl = detectedContainer.createDiv({ cls: 'lumina-skills-list' });

		void (async () => {
			const manager = await tab.plugin.ensureSkillManager();
			if (!manager || !detectedContainer.isConnected) return;
			const scan = await manager.getScanResult();
			if (!detectedContainer.isConnected) return;

			titleEl.textContent = t('settings.mcp.agentSkills.detectedTitle', {
				count: scan.skills.length,
			});
			listEl.empty();

			if (scan.skills.length === 0) {
				listEl.createDiv({
					text: t('settings.mcp.agentSkills.emptyList'),
					cls: 'lumina-skills-list__empty',
				});
				return;
			}

			for (const skill of scan.skills) {
				renderDetectedSkillRow(tab, listEl, skill, prefs);
			}
		})();
	}
}
