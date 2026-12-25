/**
 * vaultMarkdownSuggestModal.ts
 *
 * 볼트 내 마크다운(`.md`) 파일을 민감 설정 경로 제외 후 경로순으로 검색·선택하는
 * 공용 FuzzySuggestModal 컴포넌트입니다.
 */

import { FuzzySuggestModal, TFile, type App } from 'obsidian';
import { isSensitiveConfigPath } from './exclusions';

/**
 * 볼트 내 `.md` 파일을 검색해 선택하는 공용 모달.
 */
export class VaultMarkdownSuggestModal extends FuzzySuggestModal<TFile> {
	private readonly mdFiles: TFile[];
	private readonly onPick: (file: TFile) => void;

	constructor(app: App, placeholder: string, onPick: (file: TFile) => void) {
		super(app);
		this.onPick = onPick;
		const configDir = app.vault?.configDir;
		this.mdFiles = (app.vault?.getMarkdownFiles?.() ?? [])
			.filter((file) => !isSensitiveConfigPath(file.path, configDir))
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
