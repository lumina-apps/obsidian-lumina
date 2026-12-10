/**
 * SourceCaptureModal.ts
 *
 * Source-to-Note 빠른 캡처 모달 및 볼트 내 PDF / 마크다운 파일 선택 FuzzySuggestModal.
 */

import { FuzzySuggestModal, Modal, TFile, type App } from 'obsidian';
import { mount, unmount } from 'svelte';
import type LuminaPlugin from '../../../main';
import { t } from '../../../shared/locales/helpers';
import { SOURCE_CAPTURE_VIEW_TYPE } from '../../../shared/constants/viewTypes';
import { ALL_CAPTURE_DOCUMENT_EXTENSIONS } from '../extractors/documentExtractor';
import type { CaptureController } from '../captureController';
import SourceCapturePanel from './SourceCapturePanel.svelte';

/**
 * 볼트 내 `.pdf` 파일을 검색해 선택하는 모달.
 */
export class VaultPdfSuggestModal extends FuzzySuggestModal<TFile> {
	private readonly pdfFiles: TFile[];
	private readonly onPick: (file: TFile) => void;

	constructor(app: App, onPick: (file: TFile) => void) {
		super(app);
		this.onPick = onPick;
		this.pdfFiles = app.vault
			.getFiles()
			.filter((f) => ALL_CAPTURE_DOCUMENT_EXTENSIONS.has(f.extension.toLowerCase()))
			.sort((a, b) => a.path.localeCompare(b.path));
		this.setPlaceholder(t('sourceCapture.pickVaultDocPlaceholder'));
	}

	getItems(): TFile[] {
		return this.pdfFiles;
	}

	getItemText(item: TFile): string {
		return item.path;
	}

	onChooseItem(item: TFile): void {
		this.onPick(item);
	}
}

/**
 * 볼트 내 `.md` 파일(커스텀 템플릿 또는 MOC 역링크 대상)을 검색해 선택하는 모달.
 */
export class VaultMarkdownSuggestModal extends FuzzySuggestModal<TFile> {
	private readonly mdFiles: TFile[];
	private readonly onPick: (file: TFile) => void;

	constructor(app: App, placeholder: string, onPick: (file: TFile) => void) {
		super(app);
		this.onPick = onPick;
		this.mdFiles = app.vault
			.getMarkdownFiles()
			.sort((a, b) => a.path.localeCompare(b.path));
		this.setPlaceholder(placeholder);
	}

	getItems(): TFile[] {
		return this.mdFiles;
	}

	getItemText(item: TFile): string {
		return item.path;
	}

	onChooseItem(item: TFile): void {
		this.onPick(item);
	}
}

/**
 * Source-to-Note Quick Capture Modal.
 */
export class SourceCaptureModal extends Modal {
	private readonly plugin: LuminaPlugin;
	private readonly controller: CaptureController;
	private readonly onClosedCallback?: () => void;
	private readonly onExpandToStudioCallback?: () => void;
	private expandingToTab = false;
	private component: Record<string, unknown> | null = null;

	constructor(
		plugin: LuminaPlugin,
		controller: CaptureController,
		onClosedCallback?: () => void,
		onExpandToStudioCallback?: () => void,
	) {
		super(plugin.app);
		this.plugin = plugin;
		this.controller = controller;
		this.onClosedCallback = onClosedCallback;
		this.onExpandToStudioCallback = onExpandToStudioCallback;
	}

	onOpen(): void {
		const { contentEl } = this;
		contentEl.empty();
		this.modalEl.addClass('lumina-source-capture-modal');

		this.component = mount(SourceCapturePanel, {
			target: contentEl,
			props: {
				plugin: this.plugin,
				controller: this.controller,
				mode: 'modal',
				onOpenVaultPdfPicker: () => {
					new VaultPdfSuggestModal(this.app, (file) => {
						void this.controller.addVaultFile(file);
					}).open();
				},
				onPickCustomTemplate: () => {
					new VaultMarkdownSuggestModal(
						this.app,
						t('sourceCapture.pickTemplatePlaceholder'),
						(file) => {
							this.controller.setCustomTemplatePath(file.path);
						},
					).open();
				},
				onPickMocNote: () => {
					new VaultMarkdownSuggestModal(
						this.app,
						t('sourceCapture.pickMocPlaceholder'),
						(file) => {
							this.controller.addMocTarget(file);
						},
					).open();
				},
				onExpandToStudio: () => {
					this.expandingToTab = true;
					this.close();
					this.onExpandToStudioCallback?.();
				},
				onClose: () => this.close(),
			},
		});
	}

	onClose(): void {
		const workspace = (this.app ?? this.plugin.app)?.workspace;
		const hasStudioLeaf =
			(workspace?.getLeavesOfType?.(SOURCE_CAPTURE_VIEW_TYPE)?.length ?? 0) > 0;
		if (!this.expandingToTab && !hasStudioLeaf) {
			this.controller.cancelActiveRun();
		}
		this.expandingToTab = false;
		if (this.component) {
			void unmount(this.component);
			this.component = null;
		}
		this.contentEl.empty();
		this.onClosedCallback?.();
	}
}
