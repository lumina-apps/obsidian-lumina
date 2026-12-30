import { App, FuzzySuggestModal, Notice, TFile, TFolder, normalizePath } from 'obsidian';
import { debugLogger } from '../../shared/debugLogger';
import { normalizeError } from '../../shared/utils/errorUtils';
import {
	formatFilenameTimestamp,
	resolveUniqueVaultPath,
	sanitizeGeneratedFilename,
	truncateByUtf8Bytes,
} from '../../shared/utils/fileUtils';
import { hashString } from '../../shared/utils/hash';
import { t } from '../../shared/locales/helpers';

export const BACKUP_FOLDER = 'backups';
const MAX_BACKUPS_PER_FILE = 10;
const MAX_BACKUP_KEY_BYTES = 140;
const utf8Encoder = new TextEncoder();

/**
 * 레거시 백업 파일명 호환을 위한 평탄화 문자열을 생성합니다.
 * 허용되지 않는 문자: < > : " / \ | ? *
 */
function sanitizeLegacyFlatPath(name: string): string {
	return name.replace(/[<>:"/\\|?*]/g, '_');
}

/**
 * 원본 경로에 대응하는 신규 백업 식별 키와 레거시 평탄화 키를 함께 생성합니다.
 * - 신규 키가 140바이트를 초과하면 경로 해시(8자리 16진수) + 축약 파일명으로 줄여 `ENAMETOOLONG`을 방지합니다.
 */
function buildBackupTargetKeys(targetPath: string): { newKey: string; legacyFlat: string } {
	const normTarget = normalizePath(targetPath);
	const legacyFlat = sanitizeLegacyFlatPath(normTarget);
	const rawFlat = sanitizeGeneratedFilename(normTarget.replace(/\//g, '_'), {
		fallback: 'note',
		maxBytes: 256,
	});

	if (utf8Encoder.encode(rawFlat).length <= MAX_BACKUP_KEY_BYTES) {
		return { newKey: rawFlat, legacyFlat };
	}

	const lastSlash = normTarget.lastIndexOf('/');
	const baseName = lastSlash >= 0 ? normTarget.slice(lastSlash + 1) : normTarget;
	const safeBase = sanitizeGeneratedFilename(baseName, {
		fallback: 'note',
		maxBytes: 120,
	});
	const hashHex = hashString(normTarget).toString(16).padStart(8, '0');
	const truncatedBase = truncateByUtf8Bytes(safeBase, 80) || 'note';
	return {
		newKey: `${hashHex}_${truncatedBase}`,
		legacyFlat,
	};
}

/** 정규식 특수문자 이스케이프 헬퍼 */
function escapeRegExp(raw: string): string {
	return raw.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * 백업 파일이 지정된 원본 경로(신규 해시/정제 키 및 레거시 평탄화 키)에 해당하는지 판별합니다.
 * - 타임스탬프 접두사(`^\d{8}_\d{6}(?:\d{3})?_`)로 앵커링해 루트 `Note.md`가 `My_Note.md`·`folder_Note.md`에 오매칭되지 않도록 차단합니다.
 * - `.bak` 파일 자체 백업(`newKey`가 `.bak`으로 종료), 충돌 접미사(`_2.bak`), 레거시(`.md`, 공백 포함) 형식을 모두 호환 지원합니다.
 */
function isBackupForTarget(fileName: string, keys: { newKey: string; legacyFlat: string }): boolean {
	const newKeyBase = keys.newKey.endsWith('.bak') ? keys.newKey.slice(0, -4) : keys.newKey;
	const escapedNewKeyBase = escapeRegExp(newKeyBase);
	const newKeyPattern = new RegExp(`^\\d{8}_\\d{6}(?:\\d{3})?_${escapedNewKeyBase}(?:_\\d+)?\\.bak$`);
	if (newKeyPattern.test(fileName)) {
		return true;
	}

	const escapedLegacyFlat = escapeRegExp(keys.legacyFlat);
	const legacyPattern = new RegExp(`^\\d{8}_\\d{6}(?:\\d{3})?_${escapedLegacyFlat}(?:\\.bak|\\.md)?$`);
	return legacyPattern.test(fileName);
}

/**
 * 백업 파일명 앞의 타임스탬프(YYYYMMDD_HHMMSS, 레거시 밀리초 포함)를 읽기 쉬운 형식으로 포맷팅합니다.
 */
export function formatBackupTimestamp(fileName: string): string {
	const match = fileName.match(/^(\d{4})(\d{2})(\d{2})_(\d{2})(\d{2})(\d{2})(?:\d{3})?_/);
	if (!match) return fileName;
	const [, y, m, d, hh, mm, ss] = match;
	return `${y}-${m}-${d} ${hh}:${mm}:${ss}`;
}

/**
 * 지정된 원본 문자열 내용을 기반으로 백업 파일을 생성합니다.
 * Obsidian 코어 인덱서(백링크, 태그, 그래프 뷰) 오염을 막기 위해 .bak 확장자로 저장하며,
 * 파일당 최근 MAX_BACKUPS_PER_FILE(10개)만 유지합니다.
 */
export async function createBackupFromContent(app: App, targetPath: string, content: string): Promise<void> {
	try {
		const vault = app.vault;

		// 1. 백업 폴더 확인/생성
		let backupFolder = vault.getAbstractFileByPath(BACKUP_FOLDER);
		if (!backupFolder) {
			backupFolder = await vault.createFolder(BACKUP_FOLDER);
		} else if (!(backupFolder instanceof TFolder)) {
			debugLogger.logError('backup', `Path '${BACKUP_FOLDER}' exists but is not a folder.`);
			return;
		}

		// 2. 백업 파일명 생성 (YYYYMMDD_HHMMSS_<newKey>.bak, 140B 초과 시 해시 축약)
		const now = new Date();
		const timestamp = formatFilenameTimestamp(now, 'compact-sec');
		const targetKeys = buildBackupTargetKeys(targetPath);
		const backupFileName = targetKeys.newKey.endsWith('.bak')
			? `${timestamp}_${targetKeys.newKey}`
			: `${timestamp}_${targetKeys.newKey}.bak`;
		const desiredPath = normalizePath(`${BACKUP_FOLDER}/${backupFileName}`);

		// 같은 초에 연속 수정 시 타임스탬프 파싱이 유지되도록 _2, _3 접미사로 충돌 회피
		const backupFilePath = resolveUniqueVaultPath(app, desiredPath);

		// 3. 백업 저장
		await vault.create(backupFilePath, content);

		// 4. 보존 정책 적용
		const prunedCount = await enforceRetentionPolicy(app, targetKeys);

		debugLogger.logSystem(
			'backup',
			`createBackup completed (target=${targetPath}, backup=${backupFilePath}${prunedCount > 0 ? `, pruned=${prunedCount}` : ''})`,
		);
	} catch (error) {
		debugLogger.logError('backup', normalizeError(error, `Failed to create backup for ${targetPath}: ${error}`));
		new Notice(`${t('common.error')}: Failed to create backup for ${targetPath}`);
	}
}

/**
 * 대상 파일이 존재하면 백업을 생성합니다.
 * Obsidian 코어 인덱서(백링크, 태그, 그래프 뷰) 오염을 막기 위해 .bak 확장자로 저장하며,
 * 파일당 최근 MAX_BACKUPS_PER_FILE(10개)만 유지합니다.
 */
export async function createBackup(app: App, targetPath: string): Promise<void> {
	let content: string;
	try {
		const vault = app.vault;

		// 1. 대상 파일 존재 여부 확인
		const file = vault.getAbstractFileByPath(normalizePath(targetPath));
		if (!(file instanceof TFile)) {
			debugLogger.logSystem('backup', `createBackup: file not found (${targetPath}), skipping.`);
			return;
		}

		// 2. 원본 내용 읽기
		content = await vault.read(file);
	} catch (error) {
		debugLogger.logError('backup', normalizeError(error, `Failed to create backup for ${targetPath}: ${error}`));
		new Notice(`${t('common.error')}: Failed to create backup for ${targetPath}`);
		return;
	}

	await createBackupFromContent(app, targetPath, content);
}

async function enforceRetentionPolicy(
	app: App,
	targetKeys: { newKey: string; legacyFlat: string },
): Promise<number> {
	const vault = app.vault;
	const backupFolder = vault.getAbstractFileByPath(BACKUP_FOLDER);
	if (!(backupFolder instanceof TFolder)) return 0;

	const backupFiles = backupFolder.children.filter((child): child is TFile => {
		return child instanceof TFile && isBackupForTarget(child.name, targetKeys);
	});

	if (backupFiles.length <= MAX_BACKUPS_PER_FILE) {
		return 0;
	}

	// 타임스탬프 오름차순 정렬 (가장 오래된 것부터 삭제)
	backupFiles.sort((a, b) => a.name.localeCompare(b.name));

	const numToDelete = backupFiles.length - MAX_BACKUPS_PER_FILE;
	const filesToDelete = backupFiles.slice(0, numToDelete);
	let deletedCount = 0;

	for (const file of filesToDelete) {
		try {
			await app.fileManager.trashFile(file);
			deletedCount++;
		} catch (e) {
			debugLogger.logError('backup', normalizeError(e, `Failed to delete old backup ${file.path}`));
		}
	}
	return deletedCount;
}

/**
 * 특정 노트에 대한 백업 파일 목록을 최신순으로 반환합니다.
 */
export function listBackupsForFile(app: App, targetPath: string): TFile[] {
	const backupFolder = app.vault.getAbstractFileByPath(BACKUP_FOLDER);
	if (!(backupFolder instanceof TFolder)) return [];

	const targetKeys = buildBackupTargetKeys(targetPath);
	return backupFolder.children
		.filter((child): child is TFile => child instanceof TFile && isBackupForTarget(child.name, targetKeys))
		.sort((a, b) => b.name.localeCompare(a.name));
}

/**
 * 선택한 백업 파일의 내용으로 원본 노트를 복원합니다.
 * 복원 전 현재 상태도 안전하게 백업합니다.
 */
export async function restoreBackup(app: App, targetPath: string, backupFile: TFile): Promise<boolean> {
	try {
		const normTarget = normalizePath(targetPath);
		const targetFile = app.vault.getAbstractFileByPath(normTarget);
		if (!(targetFile instanceof TFile)) {
			new Notice(t('uiMessages.fileNotFound'));
			return false;
		}

		const backupContent = await app.vault.read(backupFile);
		const currentContent = await app.vault.read(targetFile);

		if (currentContent !== backupContent) {
			await createBackup(app, normTarget);
			await app.vault.modify(targetFile, backupContent);
		}

		const formattedTime = formatBackupTimestamp(backupFile.name);
		debugLogger.logSystem('backup', `restoreBackup completed (target=${normTarget}, backup=${backupFile.path})`);
		new Notice(t('uiMessages.backupRestoreDone', { time: formattedTime }), 4000);
		return true;
	} catch (error) {
		debugLogger.logError('backup', normalizeError(error, `Failed to restore backup for ${targetPath}: ${error}`));
		new Notice(t('uiMessages.backupRestoreFailed'));
		return false;
	}
}

/**
 * 노트의 백업 시점을 선택하여 복원할 수 있는 모달.
 */
export class RestoreBackupModal extends FuzzySuggestModal<TFile> {
	private targetPath: string;
	private backups: TFile[];

	constructor(app: App, targetPath: string, backups: TFile[]) {
		super(app);
		this.targetPath = targetPath;
		this.backups = backups;
		this.setPlaceholder(t('uiMessages.backupRestorePlaceholder'));
	}

	getItems(): TFile[] {
		return this.backups;
	}

	getItemText(item: TFile): string {
		const timeLabel = formatBackupTimestamp(item.name);
		return `${timeLabel} (${item.name})`;
	}

	onChooseItem(item: TFile): void {
		void restoreBackup(this.app, this.targetPath, item);
	}
}

/**
 * 특정 노트에 대한 백업 복원 모달을 엽니다. 백업이 없으면 알림을 표시합니다.
 */
export function openRestoreBackupModal(app: App, targetFile: TFile): void {
	const backups = listBackupsForFile(app, targetFile.path);
	if (backups.length === 0) {
		new Notice(t('uiMessages.backupRestoreNone'));
		return;
	}
	new RestoreBackupModal(app, targetFile.path, backups).open();
}
