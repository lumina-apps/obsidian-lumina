/**
 * VaultFolderPickModal.ts
 *
 * Deep Research Studio에서 검색 범위 폴더를 선택하기 위한 FuzzySuggestModal.
 */

import { FuzzySuggestModal, TFolder, type App } from 'obsidian';
import { t } from '../../../shared/locales/helpers';

/** 볼트 폴더 선택용 간이 FuzzySuggestModal */
export class VaultFolderPickModal extends FuzzySuggestModal<TFolder> {
	private readonly onChoose: (folder: TFolder) => void;

	constructor(app: App, onChoose: (folder: TFolder) => void) {
		super(app);
		this.onChoose = onChoose;
		this.setPlaceholder(t('deepResearch.start.folderPlaceholder'));
	}

	getItems(): TFolder[] {
		return this.app.vault
			.getAllLoadedFiles()
			.filter((f): f is TFolder => f instanceof TFolder && f.path !== '/');
	}

	getItemText(item: TFolder): string {
		return item.path;
	}

	onChooseItem(item: TFolder): void {
		this.onChoose(item);
	}
}
