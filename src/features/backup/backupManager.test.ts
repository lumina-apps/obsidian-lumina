import { describe, it, expect, vi, beforeEach } from 'vitest';
import { TFile, TFolder, type App } from 'obsidian';
import { createBackup, createBackupFromContent, listBackupsForFile, restoreBackup, formatBackupTimestamp } from './backupManager';

describe('backupManager - createBackup & Retention Policy', () => {
	const makeFile = (path: string): TFile => {
		const f = new TFile();
		f.path = path;
		f.name = path.split('/').pop() ?? path;
		return f;
	};

	let mockApp: App;
	let mockVault: {
		getAbstractFileByPath: ReturnType<typeof vi.fn>;
		createFolder: ReturnType<typeof vi.fn>;
		read: ReturnType<typeof vi.fn>;
		create: ReturnType<typeof vi.fn>;
		modify: ReturnType<typeof vi.fn>;
	};
	let mockFileManager: {
		trashFile: ReturnType<typeof vi.fn>;
	};
	let backupFolder: TFolder;

	beforeEach(() => {
		vi.clearAllMocks();

		backupFolder = new TFolder();
		backupFolder.path = 'backups';
		backupFolder.name = 'backups';
		backupFolder.children = [];

		mockVault = {
			getAbstractFileByPath: vi.fn(),
			createFolder: vi.fn().mockResolvedValue(backupFolder),
			read: vi.fn().mockResolvedValue('# Test Note Content'),
			create: vi.fn().mockResolvedValue(new TFile()),
			modify: vi.fn().mockResolvedValue(undefined),
		};

		mockFileManager = {
			trashFile: vi.fn().mockResolvedValue(undefined),
		};

		mockApp = {
			vault: mockVault,
			fileManager: mockFileManager,
		} as unknown as App;
	});

	it('대상 파일이 존재하지 않으면 백업을 생성하지 않고 조용히 종료한다', async () => {
		mockVault.getAbstractFileByPath.mockReturnValue(null);

		await createBackup(mockApp, 'missing.md');

		expect(mockVault.create).not.toHaveBeenCalled();
		expect(mockVault.read).not.toHaveBeenCalled();
	});

	it('백업 폴더(backups)가 없으면 폴더를 자동 생성하고 .bak 확장자로 백업 파일을 저장한다', async () => {
		const targetFile = new TFile();
		targetFile.path = 'Note.md';
		targetFile.name = 'Note.md';

		mockVault.getAbstractFileByPath.mockImplementation((path: string) => {
			if (path === 'Note.md') return targetFile;
			if (path === 'backups') return null; // 아직 백업 폴더 없음
			return null;
		});

		await createBackup(mockApp, 'Note.md');

		expect(mockVault.createFolder).toHaveBeenCalledWith('backups');
		expect(mockVault.read).toHaveBeenCalledWith(targetFile);
		expect(mockVault.create).toHaveBeenCalledWith(
			expect.stringMatching(/^backups\/\d{8}_\d{6}_Note\.md\.bak$/),
			'# Test Note Content',
		);
	});

	it('백업 폴더 경로에 폴더가 아닌 일반 파일이 존재하면 백업을 중단한다', async () => {
		const targetFile = new TFile();
		targetFile.path = 'Note.md';

		const dummyFile = new TFile();
		dummyFile.path = 'backups'; // 폴더가 아니라 파일

		mockVault.getAbstractFileByPath.mockImplementation((path: string) => {
			if (path === 'Note.md') return targetFile;
			if (path === 'backups') return dummyFile;
			return null;
		});

		await createBackup(mockApp, 'Note.md');

		expect(mockVault.create).not.toHaveBeenCalled();
	});

	it('경로에 포함된 특수문자(< > : " / \\ | ? *)를 언더스코어로 안전하게 치환하고 .bak으로 저장한다', async () => {
		const targetFile = new TFile();
		targetFile.path = 'sub/folder/file:name*test.md';

		mockVault.getAbstractFileByPath.mockImplementation((path: string) => {
			if (path.includes('sub/folder')) return targetFile;
			if (path === 'backups') return backupFolder;
			return null;
		});

		await createBackup(mockApp, 'sub/folder/file:name*test.md');

		expect(mockVault.create).toHaveBeenCalledWith(
			expect.stringMatching(/^backups\/\d{8}_\d{6}_sub_folder_file_name_test\.md\.bak$/),
			'# Test Note Content',
		);
	});

	it('보존 정책(Retention Policy): 백업(.bak 및 레거시 .md 포함)이 10개를 초과할 때 가장 오래된 백업을 휴지통(trashFile)으로 삭제한다', async () => {
		const targetFile = new TFile();
		targetFile.path = 'Project.md';

		// 11개의 기존 백업 파일 목록 준비 (레거시 .md와 신규 .bak 혼합)
		const existingBackups: TFile[] = [];
		for (let i = 1; i <= 11; i++) {
			const bf = new TFile();
			const day = String(i).padStart(2, '0');
			bf.name = i <= 5 ? `202601${day}_120000_Project.md` : `202601${day}_120000_Project.md.bak`;
			bf.path = `backups/${bf.name}`;
			existingBackups.push(bf);
		}
		backupFolder.children = [...existingBackups];

		mockVault.getAbstractFileByPath.mockImplementation((path: string) => {
			if (path === 'Project.md') return targetFile;
			if (path === 'backups') return backupFolder;
			return null;
		});

		await createBackup(mockApp, 'Project.md');

		expect(mockFileManager.trashFile).toHaveBeenCalledTimes(1);
		expect(mockFileManager.trashFile).toHaveBeenCalledWith(existingBackups[0]); // 가장 오래된 20260101 백업
	});

	it('listBackupsForFile은 해당 노트의 백업(.bak, .md)을 최신순으로 반환한다', () => {
		const older = new TFile();
		older.name = '20260101_100000_docs_Guide.md';
		older.path = `backups/${older.name}`;

		const newer = new TFile();
		newer.name = '20260102_100000_docs_Guide.md.bak';
		newer.path = `backups/${newer.name}`;

		const otherNote = new TFile();
		otherNote.name = '20260103_100000_Other.md.bak';
		otherNote.path = `backups/${otherNote.name}`;

		backupFolder.children = [older, otherNote, newer];
		mockVault.getAbstractFileByPath.mockReturnValue(backupFolder);

		const list = listBackupsForFile(mockApp, 'docs/Guide.md');
		expect(list.map((f) => f.name)).toEqual([newer.name, older.name]);
	});

	it('restoreBackup은 복원 전 현재 상태를 백업한 뒤 대상 노트를 백업 내용으로 수정한다', async () => {
		const targetFile = new TFile();
		targetFile.path = 'Note.md';

		const backupFile = new TFile();
		backupFile.name = '20260101_120000_Note.md.bak';
		backupFile.path = `backups/${backupFile.name}`;

		mockVault.getAbstractFileByPath.mockImplementation((path: string) => {
			if (path === 'Note.md') return targetFile;
			if (path === 'backups') return backupFolder;
			return null;
		});
		mockVault.read.mockImplementation(async (f: TFile) => {
			if (f === backupFile) return '# Restored Content';
			return '# Modified Current Content';
		});

		const ok = await restoreBackup(mockApp, 'Note.md', backupFile);

		expect(ok).toBe(true);
		// 복원 전 현재 내용을 백업으로 저장
		expect(mockVault.create).toHaveBeenCalledWith(
			expect.stringMatching(/^backups\/\d{8}_\d{6}_Note\.md\.bak$/),
			'# Modified Current Content',
		);
		expect(mockVault.modify).toHaveBeenCalledWith(targetFile, '# Restored Content');
	});

	it('formatBackupTimestamp는 파일명의 타임스탬프(레거시 밀리초 포함)를 읽기 쉬운 형식으로 변환한다', () => {
		expect(formatBackupTimestamp('20261117_163045_Note.md.bak')).toBe('2026-11-17 16:30:45');
		expect(formatBackupTimestamp('20261117_163045123_Note.md.bak')).toBe('2026-11-17 16:30:45');
	});

	it('255바이트를 초과하는 깊은 한글 경로도 해시 축약 백업명으로 안전하게 저장·조회한다', async () => {
		const deepPath = `${'매우긴한글폴더'.repeat(8)}/${'아주긴한글노트제목'.repeat(10)}.md`;
		expect(new TextEncoder().encode(deepPath).length).toBeGreaterThan(255);

		mockVault.getAbstractFileByPath.mockImplementation((path: string) => {
			if (path === 'backups') return backupFolder;
			return null;
		});

		await createBackupFromContent(mockApp, deepPath, '# Deep Content');

		expect(mockVault.create).toHaveBeenCalledTimes(1);
		const createdPath = mockVault.create.mock.calls[0][0] as string;
		const createdFileName = createdPath.replace(/^backups\//, '');
		expect(new TextEncoder().encode(createdFileName).length).toBeLessThanOrEqual(200);
		expect(createdFileName).toMatch(/^\d{8}_\d{6}_[0-9a-f]{8}_.+\.bak$/);
		expect(createdFileName).not.toMatch(/\s/);

		const newBackup = makeFile(createdPath);
		backupFolder.children = [newBackup];
		expect(listBackupsForFile(mockApp, deepPath)).toEqual([newBackup]);
	});

	it('listBackupsForFile은 레거시 공백 백업(.md/.bak)과 신규 정제/_2 충돌 백업을 모두 인식한다', () => {
		const targetPath = 'My Folder/My Note.md';
		const legacyMd = makeFile('backups/20260101_000000_My Folder_My Note.md.md');
		const legacyBak = makeFile('backups/20260102_000000_My Folder_My Note.md.bak');
		const newBak = makeFile('backups/20260103_000000_My_Folder_My_Note.md.bak');
		const newCollision = makeFile('backups/20260103_000000_My_Folder_My_Note.md_2.bak');
		const unrelated = makeFile('backups/20260104_000000_Other_Note.md.bak');

		backupFolder.children = [legacyMd, legacyBak, newBak, newCollision, unrelated];
		mockVault.getAbstractFileByPath.mockImplementation((path: string) =>
			path === 'backups' ? backupFolder : null,
		);

		const list = listBackupsForFile(mockApp, targetPath);
		expect(list.map((f) => f.name)).toEqual([
			newBak.name,
			newCollision.name,
			legacyBak.name,
			legacyMd.name,
		]);
	});

	it('같은 초에 백업이 충돌하면 타임스탬프 뒤에 밀리초를 섞지 않고 _2.bak을 생성한다', async () => {
		const existing = makeFile('backups/20261231_080252_Note.md.bak');
		backupFolder.children = [existing];
		mockVault.getAbstractFileByPath.mockImplementation((path: string) => {
			if (path === 'backups') return backupFolder;
			if (path === existing.path) return existing;
			return null;
		});

		vi.useFakeTimers();
		vi.setSystemTime(new Date(2026, 11, 31, 8, 2, 52, 456));
		try {
			await createBackupFromContent(mockApp, 'Note.md', '# Second snapshot');
			expect(mockVault.create).toHaveBeenCalledWith(
				'backups/20261231_080252_Note.md_2.bak',
				'# Second snapshot',
			);
		} finally {
			vi.useRealTimers();
		}
	});

	it('타임스탬프 앵커링으로 루트 Note.md 백업이 My_Note.md·folder_Note.md 백업을 오매칭/오삭제하지 않는다', () => {
		const rootNoteBak = makeFile('backups/20260101_100000_Note.md.bak');
		const prefixNoteBak = makeFile('backups/20260102_100000_My_Note.md.bak');
		const nestedNoteBak = makeFile('backups/20260103_100000_folder_Note.md.bak');
		const legacyPrefixBak = makeFile('backups/20260104_100000_folder_Note.md');

		backupFolder.children = [rootNoteBak, prefixNoteBak, nestedNoteBak, legacyPrefixBak];
		mockVault.getAbstractFileByPath.mockImplementation((path: string) =>
			path === 'backups' ? backupFolder : null,
		);

		expect(listBackupsForFile(mockApp, 'Note.md').map((f) => f.name)).toEqual([rootNoteBak.name]);
		expect(listBackupsForFile(mockApp, 'My Note.md').map((f) => f.name)).toEqual([prefixNoteBak.name]);
		expect(listBackupsForFile(mockApp, 'folder/Note.md').map((f) => f.name)).toEqual([
			legacyPrefixBak.name,
			nestedNoteBak.name,
		]);
	});

	it('공백이 포함된 .bak 파일 자체를 백업할 때 중복 확장자 없이 생성·조회된다', async () => {
		mockVault.getAbstractFileByPath.mockImplementation((path: string) => {
			if (path === 'backups') return backupFolder;
			return null;
		});

		await createBackupFromContent(mockApp, 'My File.bak', 'raw bak content');
		const createdPath = mockVault.create.mock.calls[0][0] as string;
		expect(createdPath).toMatch(/^backups\/\d{8}_\d{6}_My_File\.bak$/);

		const bakEntry = makeFile(createdPath);
		const bakCollision = makeFile(createdPath.replace(/\.bak$/, '_2.bak'));
		backupFolder.children = [bakEntry, bakCollision];
		expect(listBackupsForFile(mockApp, 'My File.bak').map((f) => f.name)).toEqual([
			bakEntry.name,
			bakCollision.name,
		]);
	});

	it('createBackupFromContent는 디스크를 다시 읽지 않고 전달된 원본 문자열로 .bak 백업을 저장한다', async () => {
		mockVault.getAbstractFileByPath.mockImplementation((path: string) => {
			if (path === 'backups') return backupFolder;
			return null;
		});

		await createBackupFromContent(mockApp, 'docs/PreSnapshot.md', '# Original Snapshot Content');

		expect(mockVault.read).not.toHaveBeenCalled();
		expect(mockVault.create).toHaveBeenCalledWith(
			expect.stringMatching(/^backups\/\d{8}_\d{6}_docs_PreSnapshot\.md\.bak$/),
			'# Original Snapshot Content',
		);
	});
});
