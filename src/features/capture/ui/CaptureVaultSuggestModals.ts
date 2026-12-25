/**
 * CaptureVaultSuggestModals.ts
 *
 * Source-to-Note에서 볼트 내 지원 문서(PDF/DOCX/EPUB/PPTX) 및 마크다운 파일(커스텀 템플릿/MOC 대상)을
 * 검색·선택하는 FuzzySuggestModal 모음.
 */

import { FuzzySuggestModal, TFile, type App } from 'obsidian';
import { t } from '../../../shared/locales/helpers';
import { ALL_CAPTURE_DOCUMENT_EXTENSIONS } from '../extractors/documentExtractor';

/**
 * 볼트 내 지원 문서 파일을 검색해 선택하는 모달.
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
