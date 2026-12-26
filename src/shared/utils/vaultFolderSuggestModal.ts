/**
 * vaultFolderSuggestModal.ts
 *
 * 볼트 내 폴더 목록(루트 `/` 포함)을 검색·선택하는 공용 FuzzySuggestModal 컴포넌트입니다.
 */

import { FuzzySuggestModal, type App } from 'obsidian';
import { listVaultFolders } from './vaultQueryUtils';

/**
 * 볼트 내 폴더를 검색해 선택하는 공용 모달. (볼트 루트 선택 시 빈 문자열 반환)
 */
export class VaultFolderSuggestModal extends FuzzySuggestModal<string> {
	private readonly folders: string[];
	private readonly onPick: (folder: string) => void;

	constructor(app: App, placeholder: string, onPick: (folder: string) => void) {
		super(app);
		this.onPick = onPick;
		this.folders = ['', ...listVaultFolders(app)];
		this.setPlaceholder(placeholder);
	}

	getItems(): string[] {
		return this.folders;
	}

	getItemText(item: string): string {
		return item === '' ? '/' : item;
	}

	onChooseItem(item: string): void {
		this.onPick(item);
	}
}
