/**
 * VaultAudioSuggestModal.ts
 *
 * 볼트 내 지원 오디오 파일(m4a, mp3, wav, webm, ogg)을 검색·선택하는 FuzzySuggestModal.
 */

import { FuzzySuggestModal, TFile, type App } from 'obsidian';
import { t } from '../../../shared/locales/helpers';
import { isSensitiveConfigPath } from '../../../shared/utils/exclusions';

/** Voice Studio 및 탐색기 우클릭에서 지원하는 오디오 확장자 목록 */
export const VOICE_AUDIO_EXTENSIONS = new Set(['m4a', 'mp3', 'wav', 'webm', 'ogg']);

/**
 * 볼트 내 오디오 파일을 민감 설정 경로 제외 후 경로순으로 검색해 선택하는 모달.
 */
export class VaultAudioSuggestModal extends FuzzySuggestModal<TFile> {
	private readonly audioFiles: TFile[];
	private readonly onPick: (file: TFile) => void;

	constructor(app: App, onPick: (file: TFile) => void) {
		super(app);
		this.onPick = onPick;
		const configDir = app.vault?.configDir;
		this.audioFiles = (app.vault?.getFiles?.() ?? [])
			.filter(
				(file) =>
					!isSensitiveConfigPath(file.path, configDir) &&
					VOICE_AUDIO_EXTENSIONS.has(file.extension.toLowerCase()),
			)
			.sort((a, b) => a.path.localeCompare(b.path));
		this.setPlaceholder(t('voiceNote.studio.pickVaultAudioPlaceholder'));
	}

	getItems(): TFile[] {
		return this.audioFiles;
	}

	getItemText(item: TFile): string {
		return item.path;
	}

	onChooseItem(item: TFile): void {
		this.onPick(item);
	}
}
