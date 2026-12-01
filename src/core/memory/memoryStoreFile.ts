/**
 * vault.adapter 및 Vault API 기반 장기메모리 파일 안전 I/O 및 열기/편집 헬퍼.
 * 일반 볼트 폴더와 점(.)으로 시작하는 숨김 폴더 모두 데스크탑/모바일 동일하게 처리합니다.
 */

import { Modal, Notice, TFile, normalizePath, type App } from 'obsidian';
import { t } from '../../shared/locales/helpers';
import { debugLogger } from '../../shared/debugLogger';
import { normalizeError } from '../../shared/utils/errorUtils';
import { isHiddenVaultPath } from './memorySettings';

/** 단일 메모리 파일 최대 읽기 크기 (256 KB) */
export const MAX_MEMORY_FILE_BYTES = 256 * 1024;

/** 파일 경로별 비동기 쓰기 직렬화 큐 (동시 툴 호출 시 경합 방지) */
const writeQueues = new Map<string, Promise<void>>();

/** 경로의 부모 폴더 경로를 반환합니다. */
function getParentFolderPath(filePath: string): string {
	const norm = normalizePath(filePath);
	const idx = norm.lastIndexOf('/');
	return idx > 0 ? norm.slice(0, idx) : '';
}

/** 일반 경로에 대해 중첩 폴더를 재귀 생성 (Obsidian Vault API 우선) */
async function ensureVaultFolder(app: App, folderPath: string): Promise<void> {
	if (!folderPath) return;
	const norm = normalizePath(folderPath);
	const parts = norm.split('/').filter(Boolean);
	let current = '';
	for (const part of parts) {
		current = current ? `${current}/${part}` : part;
		const existing = app.vault.getAbstractFileByPath(current);
		if (!existing && !(await app.vault.adapter.exists(current))) {
			await app.vault.createFolder(current);
		}
	}
}

/** 숨김 경로에 대해 adapter.mkdir로 중첩 폴더 재귀 생성 */
async function ensureAdapterFolder(app: App, folderPath: string): Promise<void> {
	if (!folderPath) return;
	const norm = normalizePath(folderPath);
	const parts = norm.split('/').filter(Boolean);
	let current = '';
	for (const part of parts) {
		current = current ? `${current}/${part}` : part;
		if (!(await app.vault.adapter.exists(current))) {
			await app.vault.adapter.mkdir(current);
		}
	}
}

/**
 * 볼트 내 메모리 파일을 안전하게 읽습니다.
 * 존재하지 않으면 null을 반환하고, 크기 상한 초과 시 예외를 던집니다.
 */
export async function readMemoryFile(app: App, filePath: string): Promise<string | null> {
	const normPath = normalizePath(filePath);
	const adapter = app.vault.adapter;
	if (!(await adapter.exists(normPath))) {
		return null;
	}

	const stat = await adapter.stat(normPath);
	if (stat && stat.size > MAX_MEMORY_FILE_BYTES) {
		throw new Error(
			`Memory file "${normPath}" exceeds maximum size (${MAX_MEMORY_FILE_BYTES} bytes).`,
		);
	}

	return adapter.read(normPath);
}

/**
 * 동일 경로에 대한 쓰기 작업을 직렬화하여 메모리 파일에 안전하게 기록합니다.
 * - 일반 경로: Vault API를 우선 사용해 Obsidian 탐색기 및 캐시에 즉시 반영합니다.
 * - 숨김 경로: adapter API를 사용해 점(.) 시작 폴더에서도 동일하게 기록합니다.
 */
export function writeMemoryFile(app: App, filePath: string, content: string): Promise<void> {
	const normPath = normalizePath(filePath);
	const prev = writeQueues.get(normPath) ?? Promise.resolve();

	const next = prev
		.catch(() => {
			// 이전 쓰기 실패가 후속 큐를 막지 않도록 격리
		})
		.then(async () => {
			const parentFolder = getParentFolderPath(normPath);
			if (isHiddenVaultPath(normPath)) {
				await ensureAdapterFolder(app, parentFolder);
				await app.vault.adapter.write(normPath, content);
				return;
			}

			try {
				await ensureVaultFolder(app, parentFolder);
				const existing = app.vault.getAbstractFileByPath(normPath);
				if (existing instanceof TFile) {
					await app.vault.modify(existing, content);
				} else if (await app.vault.adapter.exists(normPath)) {
					await app.vault.adapter.write(normPath, content);
				} else {
					await app.vault.create(normPath, content);
				}
			} catch (err: unknown) {
				debugLogger.logWarn(
					'memory',
					`Vault API write fallback to adapter for "${normPath}": ${normalizeError(err).message}`,
				);
				await ensureAdapterFolder(app, parentFolder);
				await app.vault.adapter.write(normPath, content);
			}
		});

	writeQueues.set(normPath, next);
	return next.finally(() => {
		if (writeQueues.get(normPath) === next) {
			writeQueues.delete(normPath);
		}
	});
}

/**
 * 숨김 폴더 등 Obsidian TFile로 열 수 없는 메모리 파일을 보고 편집하는 경량 모달.
 */
export class MemoryFileModal extends Modal {
	private readonly filePath: string;
	private readonly initialContent: string;
	private readonly onSaveContent: (nextContent: string) => Promise<void>;
	private draftContent: string;

	constructor(
		app: App,
		filePath: string,
		initialContent: string,
		onSaveContent: (nextContent: string) => Promise<void>,
	) {
		super(app);
		this.filePath = filePath;
		this.initialContent = initialContent;
		this.draftContent = initialContent;
		this.onSaveContent = onSaveContent;
	}

	onOpen(): void {
		const { contentEl } = this;
		contentEl.empty();
		contentEl.addClass('lumina-memory-file-modal');

		this.setTitle(t('chat.memory.modalTitle'));

		const pathEl = contentEl.createDiv({ cls: 'lumina-memory-file-modal__path' });
		pathEl.textContent = this.filePath;

		const hintEl = contentEl.createDiv({ cls: 'lumina-memory-file-modal__hint' });
		hintEl.textContent = t('chat.memory.modalHiddenHint');

		const textarea = contentEl.createEl('textarea', {
			cls: 'lumina-memory-file-modal__textarea',
		});
		textarea.value = this.initialContent;
		textarea.rows = 14;
		textarea.addEventListener('input', () => {
			this.draftContent = textarea.value;
		});

		const actionsEl = contentEl.createDiv({ cls: 'lumina-memory-file-modal__actions' });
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
			void this.handleSave();
		});

		window.setTimeout(() => textarea.focus(), 20);
	}

	onClose(): void {
		this.contentEl.empty();
	}

	private async handleSave(): Promise<void> {
		try {
			await this.onSaveContent(this.draftContent);
			new Notice(t('chat.memory.modalSaved'));
			this.close();
		} catch (err: unknown) {
			debugLogger.logError('memory', normalizeError(err));
			new Notice(t('chat.memory.modalSaveError'));
		}
	}
}

/** Obsidian 설정 모달 닫기 (에디터로 파일 연 직후 사용) */
function closeObsidianSettingModal(app: App): void {
	const appWithSetting = app as unknown as { setting?: { close?: () => void } };
	appWithSetting.setting?.close?.();
}

/**
 * 메모리 파일을 엽니다.
 * - 파일이 없으면 ensureTemplate()로 초기화합니다.
 * - 일반 볼트 파일(TFile)이면 Obsidian 에디터 탭으로 열고, 숨김 경로면 MemoryFileModal을 엽니다.
 */
export async function openOrEditMemoryFile(
	app: App,
	filePath: string,
	ensureTemplate: () => Promise<void>,
	onSaved?: () => void,
	options?: { closeSettingsModal?: boolean },
): Promise<void> {
	const normPath = normalizePath(filePath);
	if (!(await app.vault.adapter.exists(normPath))) {
		await ensureTemplate();
	}

	if (!isHiddenVaultPath(normPath)) {
		const abstractFile = app.vault.getAbstractFileByPath(normPath);
		if (abstractFile instanceof TFile) {
			await app.workspace.getLeaf('tab').openFile(abstractFile);
			if (options?.closeSettingsModal) {
				closeObsidianSettingModal(app);
			}
			return;
		}
	}

	const currentContent = (await readMemoryFile(app, normPath)) ?? '';
	const modal = new MemoryFileModal(app, normPath, currentContent, async (nextContent) => {
		await writeMemoryFile(app, normPath, nextContent);
		onSaved?.();
	});
	modal.open();
}
