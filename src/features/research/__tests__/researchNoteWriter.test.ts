import { describe, it, expect, vi } from 'vitest';
import { TFile, type App } from 'obsidian';
import { setLanguage } from '../../../shared/locales/helpers';
import {
	assembleResearchNoteMarkdown,
	buildInsightCalloutsMarkdown,
	canUpdateResearchSavedRecord,
	checkResearchNoteUnmodified,
	checkResearchNoteUnmodifiedByHash,
	cleanReportTitle,
	computeResearchContentHash,
	computeResearchNotePath,
	extractLeadingMarkdownTitle,
	mergeResearchFrontmatter,
	restoreResearchNoteContent,
	saveResearchNote,
	undoSavedResearchNote,
	updateExistingResearchNote,
} from '../writer/researchNoteWriter';
import {
	extractLegacyReferencesMarkdown,
	hasExistingReferencesHeading,
} from '../writer/researchHeadingLabels';
import {
	capSessionEvidenceSize,
	deleteResearchSession,
	loadResearchSessions,
	saveResearchSession,
	toSessionSummaries,
} from '../researchSessionPersistence';
import type { ResearchPersistedSession } from '../../../shared/types/research.types';

describe('researchNoteWriter & sessionPersistence', () => {
	it('assembles frontmatter, insight callouts, and references', () => {
		const md = assembleResearchNoteMarkdown({
			title: 'My Report',
			topic: 'AI Agents',
			scope: 'vault-web',
			depth: 'deep',
			templateId: 'literature-review',
			bodyMarkdown: 'Body text [[NoteA]] [1].',
			conflicts: [{ claimA: 'A', sourceA: 'NoteA', claimB: 'B', sourceB: 'Web1', summary: 'Disagreement' }],
			knowledgeGaps: ['Missing benchmark data'],
			referencesMarkdown: '## References\n- [[NoteA]]',
			usedVaultCount: 1,
			usedWebCount: 1,
			createdAt: Date.UTC(2026, 11, 24),
		});

		expect(md).not.toContain('research_topic:');
		expect(md).toContain('# My Report');
		expect(md).toContain('sources_count: 2');
		expect(md).toContain('created: 2026-12-24');
		expect(md).toContain('> [!warning] Potential Conflicts');
		expect(md).toContain('> [!info] Knowledge Gaps & Unverified Items');
		expect(md).toContain('## References');
	});

	it('긴 제목 정제와 본문 첫 줄 중복 H1 추출·제거를 수행한다', () => {
		expect(cleanReportTitle('  "# **로컬 LLM 비교**"  ')).toBe('로컬 LLM 비교');
		const longTitle = cleanReportTitle(
			'로컬 LLM 모델 중에서 35B급 Qwen4랑 Llama4 비교해서 옵시디언 플러그인에서 쓸 때 장단점 정리해줘',
			40,
		);
		expect(longTitle.length).toBeLessThanOrEqual(40);

		const extracted = extractLeadingMarkdownTitle('# Qwen4 vs Llama4 비교\n\n## 요약\n본문 내용');
		expect(extracted.title).toBe('Qwen4 vs Llama4 비교');
		expect(extracted.bodyWithoutTitle).toBe('## 요약\n본문 내용');

		const noH1 = extractLeadingMarkdownTitle('## 요약\n본문 내용');
		expect(noH1.title).toBeUndefined();
		expect(noH1.bodyWithoutTitle).toBe('## 요약\n본문 내용');
	});

	it('avoids filename collisions and supports undo trash', async () => {
		const existing = new Map<string, unknown>([['Research/My_Report.md', new TFile()]]);
		const createMock = vi.fn().mockImplementation(async (p: string) => {
			const f = new TFile();
			f.path = p;
			f.basename = p.split('/').pop()?.replace(/\.md$/, '') ?? '';
			existing.set(p, f);
			return f;
		});
		const trashFileMock = vi.fn().mockResolvedValue(undefined);
		const app = {
			vault: {
				getAbstractFileByPath: (p: string) => existing.get(p) ?? null,
				createFolder: vi.fn().mockResolvedValue(undefined),
				create: createMock,
			},
			fileManager: {
				trashFile: trashFileMock,
			},
			workspace: { getLeaf: () => ({ openFile: vi.fn() }) },
		} as unknown as App;

		const saved = await saveResearchNote(app, {
			title: 'My Report',
			fullMarkdown: '# Test',
			targetFolder: 'Research',
		});
		expect(saved.filePath).toBe('Research/My_Report_2.md');

		const undone = await undoSavedResearchNote(app, saved);
		expect(undone).toBe(true);
		expect(trashFileMock).toHaveBeenCalledTimes(1);
		expect(trashFileMock).toHaveBeenCalledWith(existing.get('Research/My_Report_2.md'));
	});

	it('keeps at most 10 persisted sessions and caps evidence size', async () => {
		let stored = '';
		const app = {
			vault: {
				adapter: {
					exists: vi.fn().mockImplementation(async () => stored.length > 0),
					read: vi.fn().mockImplementation(async () => stored),
					write: vi.fn().mockImplementation(async (_p: string, data: string) => {
						stored = data;
					}),
				},
			},
		} as unknown as App;

		for (let i = 0; i < 12; i++) {
			const s: ResearchPersistedSession = {
				id: `s${i}`,
				topic: `Topic ${i}`,
				scope: 'vault',
				depth: 'quick',
				templateId: 'briefing',
				plan: null,
				evidence: [
					{
						id: 'E1',
						sourceType: 'vault',
						title: 'N',
						path: 'N.md',
						content: 'a'.repeat(1000),
						snippet: 'a',
						extractStatus: 'full',
						subQuestionIds: ['q1'],
						selected: true,
					},
				],
				draft: null,
				savedRecord: null,
				createdAt: i,
				updatedAt: i,
			};
			await saveResearchSession(app, s, '.obsidian/plugins/lumina');
		}

		const loaded = await loadResearchSessions(app, '.obsidian/plugins/lumina');
		expect(loaded).toHaveLength(10);
		expect(loaded[0].id).toBe('s11');

		const capped = capSessionEvidenceSize(
			[
				{ id: 'E1', sourceType: 'web', title: '1', content: 'x'.repeat(2000), snippet: '', extractStatus: 'full', subQuestionIds: ['q1'], selected: true },
				{ id: 'E2', sourceType: 'web', title: '2', content: 'y'.repeat(2000), snippet: '', extractStatus: 'full', subQuestionIds: ['q1'], selected: true },
			],
			1500,
		);
		expect(capped[0].content.length).toBeLessThanOrEqual(751);

		const summaries = toSessionSummaries(loaded);
		expect(summaries[0]).toMatchObject({ id: 's11', topic: 'Topic 11', evidenceCount: 1 });

		const afterDelete = await deleteResearchSession(app, 's11', '.obsidian/plugins/lumina');
		expect(afterDelete).toHaveLength(9);
		expect(afterDelete.some((s) => s.id === 's11')).toBe(false);

		// 손상된 JSON 복구 및 undo 대상 파일 없음 처리
		const corruptApp = {
			vault: {
				adapter: {
					exists: vi.fn().mockResolvedValue(true),
					read: vi.fn().mockResolvedValue('{not-valid-json'),
				},
				getAbstractFileByPath: vi.fn().mockReturnValue(null),
			},
		} as unknown as App;
		expect(await loadResearchSessions(corruptApp, '.obsidian/plugins/lumina')).toEqual([]);
		expect(await undoSavedResearchNote(corruptApp, { filePath: 'missing.md', basename: 'missing', savedAt: 1 })).toBe(false);
	});

	it('언어 설정에 따라 인사이트 콜아웃·레거시 참고문헌 추출·참고자료 헤딩 감지를 처리한다', async () => {
		const koCallouts = buildInsightCalloutsMarkdown(
			[{ claimA: 'A', sourceA: '노트1', claimB: 'B', sourceB: '노트2', summary: '차이' }],
			['근거 부족'],
			{ responseLanguage: 'ko' },
		);
		expect(koCallouts).toContain('> [!warning] 상충 가능성');
		expect(koCallouts).toContain('> [!info] 지식 빈틈 및 미검증 항목');

		try {
			await setLanguage('ko');
			const autoCallouts = buildInsightCalloutsMarkdown([], ['미검증'], {
				responseLanguage: 'auto',
			});
			expect(autoCallouts).toContain('> [!info] 지식 빈틈 및 미검증 항목');
		} finally {
			await setLanguage('en');
		}

		expect(hasExistingReferencesHeading('---\ntitle: Test\n---\n\n## 참고 자료\n- item')).toBe(true);
		expect(hasExistingReferencesHeading('## References\n- item')).toBe(true);
		expect(hasExistingReferencesHeading('## Summary\nBody')).toBe(false);

		expect(extractLegacyReferencesMarkdown('Body\n\n## 참고 자료\n- [[A]]')).toBe('## 참고 자료\n- [[A]]');
		expect(extractLegacyReferencesMarkdown('Body\n\n## 参考文献\n- [[B]]')).toBe('## 参考文献\n- [[B]]');
		expect(extractLegacyReferencesMarkdown('Body without references')).toBe('');
	});

	it('custom 템플릿 YAML 프론트매터를 변수 치환·태그 병합·null 제거 및 오염 방어로 병합한다', () => {
		const merged = mergeResearchFrontmatter(
			{ research_scope: 'vault', tags: ['deep-research'] },
			JSON.parse('{"tags":["#custom","deep-research"],"category":"study","research_scope":null,"empty":"","__proto__":{"bad":1}}'),
		);
		expect(merged.tags).toEqual(['deep-research', 'custom']);
		expect(merged.category).toBe('study');
		expect(Object.prototype.hasOwnProperty.call(merged, 'research_scope')).toBe(false);
		expect(Object.prototype.hasOwnProperty.call(merged, '__proto__')).toBe(false);

		const md = assembleResearchNoteMarkdown({
			title: 'Custom Study',
			topic: 'Local LLM',
			scope: 'vault-web',
			depth: 'standard',
			templateId: 'custom',
			bodyMarkdown: 'Body text.',
			conflicts: [],
			knowledgeGaps: [],
			referencesMarkdown: '## 참고 자료\n- [[NoteA]]',
			usedVaultCount: 1,
			usedWebCount: 0,
			createdAt: Date.UTC(2026, 11, 24),
			responseLanguage: 'ko',
			customTemplateContent: [
				'---',
				'custom_topic: "{{topic}}"',
				'custom_date: "{{date}}"',
				'tags:',
				'  - my-research',
				'---',
				'',
				'## 요약',
			].join('\n'),
		});

		expect(md).toContain('custom_topic: Local LLM');
		expect(md).toContain('custom_date: 2026-12-24');
		expect(md).toContain('deep-research');
		expect(md).toContain('my-research');
		expect(md).toContain('## 참고 자료');
	});

	it('캐시에 미반영된 기존 폴더나 동시 폴더 생성 경합 시에도 공용 ensureFolderExists로 안전하게 저장한다', async () => {
		const createdFile = new TFile();
		createdFile.path = 'Research/Sub/Report.md';
		createdFile.basename = 'Report';

		// 1. adapter.exists가 true면 createFolder를 호출하지 않음
		const createFolderSkip = vi.fn().mockResolvedValue(undefined);
		const appExisting = {
			vault: {
				getAbstractFileByPath: vi.fn(() => null),
				adapter: { exists: vi.fn(async (p: string) => p === 'Research/Sub') },
				createFolder: createFolderSkip,
				create: vi.fn().mockResolvedValue(createdFile),
			},
			workspace: { getLeaf: () => ({ openFile: vi.fn() }) },
		} as unknown as App;
		const savedExisting = await saveResearchNote(appExisting, {
			title: 'Report',
			fullMarkdown: '# Test',
			targetFolder: 'Research/Sub',
			openAfterSave: false,
		});
		expect(savedExisting.filePath).toBe('Research/Sub/Report.md');
		expect(createFolderSkip).not.toHaveBeenCalled();

		// 2. createFolder가 동시 생성 예외를 던져도 adapter.exists 재확인 후 저장 진행
		const createdConcurrently = new Set<string>();
		const appRace = {
			vault: {
				getAbstractFileByPath: vi.fn(() => null),
				adapter: { exists: vi.fn(async (p: string) => createdConcurrently.has(p)) },
				createFolder: vi.fn(async (p: string) => {
					createdConcurrently.add(p);
					throw new Error('Folder already exists.');
				}),
				create: vi.fn().mockResolvedValue(createdFile),
			},
			workspace: { getLeaf: () => ({ openFile: vi.fn() }) },
		} as unknown as App;
		const savedRace = await saveResearchNote(appRace, {
			title: 'Report',
			fullMarkdown: '# Test',
			targetFolder: 'Research/Sub',
			openAfterSave: false,
		});
		expect(savedRace.filePath).toBe('Research/Sub/Report.md');
	});

	it('대소문자 무시 경로 충돌을 회피하고 상위 순회(..) 및 보호된 설정 폴더(.obsidian)를 차단한다', async () => {
		const existingFile = Object.assign(new TFile(), { path: 'Research/My_Report.md', basename: 'My_Report' });
		const createMock = vi.fn().mockImplementation(async (p: string) =>
			Object.assign(new TFile(), { path: p, basename: p.split('/').pop()?.replace(/\.md$/, '') ?? '' }),
		);
		const app = {
			vault: {
				configDir: '.obsidian',
				getAbstractFileByPath: (p: string) => (p === existingFile.path ? existingFile : null),
				getAllLoadedFiles: () => [existingFile],
				getFiles: () => [existingFile],
				createFolder: vi.fn().mockResolvedValue(undefined),
				create: createMock,
			},
			workspace: { getLeaf: () => ({ openFile: vi.fn() }) },
		} as unknown as App;

		const saved = await saveResearchNote(app, {
			title: 'my report',
			fullMarkdown: '# Case collision test',
			targetFolder: 'Research',
			openAfterSave: false,
		});
		expect(saved.filePath).toBe('Research/my_report_2.md');

		await expect(
			saveResearchNote(app, {
				title: 'Escape',
				fullMarkdown: '# Bad',
				targetFolder: '../outside',
				openAfterSave: false,
			}),
		).rejects.toThrow();

		await expect(
			saveResearchNote(app, {
				title: 'Secret',
				fullMarkdown: '# Bad',
				targetFolder: '.obsidian/plugins',
				openAfterSave: false,
			}),
		).rejects.toThrow();
	});

	it('computeResearchNotePath, updateExistingResearchNote 및 restoreResearchNoteContent가 안전하게 동작한다', async () => {
		let content = '# Initial\n\nOld body';
		const file = Object.assign(new TFile(), { path: 'Research/Study.md', basename: 'Study' });
		const app = {
			vault: {
				configDir: '.obsidian',
				getAbstractFileByPath: (p: string) => (p === file.path ? file : null),
				read: vi.fn(async () => content),
				modify: vi.fn(async (_f: TFile, next: string) => {
					content = next;
				}),
			},
			workspace: { getLeaf: () => ({ openFile: vi.fn() }) },
		} as unknown as App;

		expect(computeResearchNotePath(app, 'Research', 'Study')).toBe('Research/Study.md');
		expect(computeResearchNotePath(app, '', 'Root Note')).toBe('Root_Note.md');

		const updated = await updateExistingResearchNote(app, {
			filePath: 'Research/Study.md',
			fullMarkdown: '# Initial\n\nUpdated body',
			openAfterSave: false,
		});
		expect(updated).not.toBeNull();
		expect(updated?.previousContent).toBe('# Initial\n\nOld body');
		expect(content).toBe('# Initial\n\nUpdated body');

		const restored = await restoreResearchNoteContent(
			app,
			'Research/Study.md',
			updated!.previousContent,
		);
		expect(restored).toBe(true);
		expect(content).toBe('# Initial\n\nOld body');

		expect(
			await updateExistingResearchNote(app, {
				filePath: 'Research/Missing.md',
				fullMarkdown: '# X',
				openAfterSave: false,
			}),
		).toBeNull();
		expect(await restoreResearchNoteContent(app, 'Research/Missing.md', 'x')).toBe(false);

		// 충돌 회피 `_2` 파일 및 레거시 공백 경로(`My Report.md`)도 업데이트 대상으로 판정
		const legacySpaceFile = Object.assign(new TFile(), {
			path: 'Research/My Report.md',
			basename: 'My Report',
		});
		const legacyApp = {
			vault: {
				configDir: '.obsidian',
				getAbstractFileByPath: (p: string) => (p === legacySpaceFile.path ? legacySpaceFile : null),
			},
		} as unknown as App;
		expect(
			canUpdateResearchSavedRecord(
				legacyApp,
				{ filePath: 'Research/My Report.md', basename: 'My Report', savedAt: Date.now() },
				'Research',
				'My Report',
			),
		).toBe(true);

		const suffixed = Object.assign(new TFile(), {
			path: 'Research/Study_2.md',
			basename: 'Study_2',
		});
		const collisionApp = {
			vault: {
				configDir: '.obsidian',
				getAbstractFileByPath: (p: string) => (p === suffixed.path ? suffixed : null),
			},
		} as unknown as App;
		const savedSuffixed = {
			filePath: 'Research/Study_2.md',
			basename: 'Study_2',
			savedAt: Date.now(),
			savedFolder: 'Research',
			savedTitle: 'Study',
		};
		expect(canUpdateResearchSavedRecord(collisionApp, savedSuffixed, 'Research', 'Study')).toBe(true);
		expect(canUpdateResearchSavedRecord(collisionApp, savedSuffixed, 'Research', 'Other Title')).toBe(false);
		expect(canUpdateResearchSavedRecord(collisionApp, savedSuffixed, 'Archive', 'Study')).toBe(false);
		expect(
			canUpdateResearchSavedRecord(
				{ vault: { configDir: '.obsidian', getAbstractFileByPath: () => null } } as unknown as App,
				savedSuffixed,
				'Research',
				'Study',
			),
		).toBe(false);
	});

	it('saveResearchNote/updateExistingResearchNote는 이미 열린 동일 파일 탭을 재사용하고 없을 때만 새 탭을 연다', async () => {
		const targetFile = Object.assign(new TFile(), {
			path: 'Research/Study.md',
			basename: 'Study',
			extension: 'md',
		});
		const existingLeaf = {
			view: { file: targetFile, getViewType: () => 'markdown' },
		};
		const setActiveLeaf = vi.fn();
		const newLeafOpenFile = vi.fn().mockResolvedValue(undefined);
		const getLeaf = vi.fn(() => ({ openFile: newLeafOpenFile }));

		const appWithOpenTab = {
			vault: {
				configDir: '.obsidian',
				getAbstractFileByPath: (p: string) => (p === targetFile.path ? targetFile : null),
				read: vi.fn().mockResolvedValue('# Old'),
				modify: vi.fn().mockResolvedValue(undefined),
				create: vi.fn().mockResolvedValue(targetFile),
				createFolder: vi.fn().mockResolvedValue(undefined),
			},
			workspace: {
				getLeavesOfType: vi.fn(() => [existingLeaf]),
				setActiveLeaf,
				getLeaf,
			},
		} as unknown as App;

		await updateExistingResearchNote(appWithOpenTab, {
			filePath: targetFile.path,
			fullMarkdown: '# Updated',
			openAfterSave: true,
		});
		expect(setActiveLeaf).toHaveBeenCalledWith(existingLeaf, { focus: true });
		expect(getLeaf).not.toHaveBeenCalled();

		await saveResearchNote(appWithOpenTab, {
			title: 'Study',
			fullMarkdown: '# Created',
			targetFolder: 'Research',
			openAfterSave: true,
		});
		expect(setActiveLeaf).toHaveBeenCalledTimes(2);
		expect(getLeaf).not.toHaveBeenCalled();

		// 열린 탭이 없으면 새 탭으로 오픈
		const appWithoutOpenTab = {
			vault: {
				configDir: '.obsidian',
				getAbstractFileByPath: (p: string) => (p === targetFile.path ? targetFile : null),
				read: vi.fn().mockResolvedValue('# Old'),
				modify: vi.fn().mockResolvedValue(undefined),
			},
			workspace: {
				getLeavesOfType: vi.fn(() => []),
				setActiveLeaf: vi.fn(),
				getLeaf,
			},
		} as unknown as App;

		await updateExistingResearchNote(appWithoutOpenTab, {
			filePath: targetFile.path,
			fullMarkdown: '# Updated 2',
			openAfterSave: true,
		});
		expect(getLeaf).toHaveBeenCalledWith('tab');
		expect(newLeafOpenFile).toHaveBeenCalledWith(targetFile);
	});

	it('checkResearchNoteUnmodified는 디스크·열린 에디터 버퍼 수정 및 CRLF 줄바꿈을 정확히 판정한다', async () => {
		const targetFile = Object.assign(new TFile(), {
			path: 'Research/Study.md',
			basename: 'Study',
			extension: 'md',
		});
		let diskContent = '# Title\n\nSaved body';
		let editorContent: string | null = null;

		const app = {
			vault: {
				getAbstractFileByPath: (p: string) => (p === targetFile.path ? targetFile : null),
				read: vi.fn(async () => diskContent),
			},
			workspace: {
				getActiveViewOfType: vi.fn(() => null),
				getLeavesOfType: vi.fn(() =>
					editorContent === null
						? []
						: [
								{
									view: {
										file: targetFile,
										editor: { getValue: () => editorContent as string },
									},
								},
							],
				),
			},
		} as unknown as App;

		// 1) 동일 본문 → unmodified
		expect(await checkResearchNoteUnmodified(app, targetFile.path, '# Title\n\nSaved body')).toBe(
			'unmodified',
		);

		// 2) Windows CRLF 줄바꿈 차이만 있는 경우 → unmodified
		diskContent = '# Title\r\n\r\nSaved body';
		expect(await checkResearchNoteUnmodified(app, targetFile.path, '# Title\n\nSaved body')).toBe(
			'unmodified',
		);

		// 3) 디스크 본문은 그대로지만 열린 에디터 버퍼에 미저장 편집이 있는 경우 → modified
		editorContent = '# Title\n\nSaved body\n\nUser added note';
		expect(await checkResearchNoteUnmodified(app, targetFile.path, '# Title\n\nSaved body')).toBe(
			'modified',
		);

		// 4) 에디터가 닫힌 상태에서 디스크 본문이 변경된 경우 → modified
		editorContent = null;
		diskContent = '# Title\n\nExternally edited';
		expect(await checkResearchNoteUnmodified(app, targetFile.path, '# Title\n\nSaved body')).toBe(
			'modified',
		);

		// 5) 파일이 볼트에 존재하지 않는 경우 → missing
		expect(await checkResearchNoteUnmodified(app, 'Research/Missing.md', '# Title')).toBe('missing');
	});

	it('computeResearchContentHash 및 checkResearchNoteUnmodifiedByHash는 CRLF를 정규화하고 수정·삭제를 감지한다', async () => {
		const hLf = computeResearchContentHash('# Title\n\nBody');
		const hCrlf = computeResearchContentHash('# Title\r\n\r\nBody');
		const hChanged = computeResearchContentHash('# Title\n\nBody edited');
		expect(hLf).toBe(hCrlf);
		expect(hLf).not.toBe(hChanged);

		const createdFile = Object.assign(new TFile(), {
			path: 'Research/HashCheck.md',
			basename: 'HashCheck',
			extension: 'md',
		});
		let diskContent = '';
		let editorContent: string | null = null;
		const app = {
			vault: {
				configDir: '.obsidian',
				getAbstractFileByPath: (p: string) => (p === createdFile.path ? createdFile : null),
				create: vi.fn(async (_p: string, content: string) => {
					diskContent = content;
					return createdFile;
				}),
				read: vi.fn(async () => diskContent),
				modify: vi.fn(async (_f: TFile, content: string) => {
					diskContent = content;
				}),
				createFolder: vi.fn(async () => undefined),
				adapter: { exists: vi.fn(async () => true) },
			},
			workspace: {
				getActiveViewOfType: vi.fn(() => null),
				getLeavesOfType: vi.fn(() =>
					editorContent === null
						? []
						: [
								{
									view: {
										file: createdFile,
										editor: { getValue: () => editorContent as string },
									},
								},
							],
				),
				getLeaf: vi.fn(() => ({ openFile: vi.fn() })),
			},
		} as unknown as App;

		const saved = await saveResearchNote(app, {
			title: 'HashCheck',
			fullMarkdown: '# Title\n\nInitial',
			targetFolder: 'Research',
			openAfterSave: false,
		});
		expect(saved.contentHash).toBe(computeResearchContentHash('# Title\n\nInitial'));

		const updated = await updateExistingResearchNote(app, {
			filePath: createdFile.path,
			fullMarkdown: '# Title\n\nUpdated',
			openAfterSave: false,
		});
		expect(updated?.record.contentHash).toBe(computeResearchContentHash('# Title\n\nUpdated'));

		const expectedHash = updated?.record.contentHash ?? '';
		// CRLF 차이만 있으면 unmodified
		diskContent = '# Title\r\n\r\nUpdated';
		expect(await checkResearchNoteUnmodifiedByHash(app, createdFile.path, expectedHash)).toBe(
			'unmodified',
		);

		// 열린 에디터 미저장 버퍼가 다르면 modified
		editorContent = '# Title\n\nUnsaved editor edit';
		expect(await checkResearchNoteUnmodifiedByHash(app, createdFile.path, expectedHash)).toBe(
			'modified',
		);

		// 디스크 본문이 다르면 modified
		editorContent = null;
		diskContent = '# Title\n\nDisk external edit';
		expect(await checkResearchNoteUnmodifiedByHash(app, createdFile.path, expectedHash)).toBe(
			'modified',
		);

		// 미존재 파일이면 missing
		expect(await checkResearchNoteUnmodifiedByHash(app, 'Research/None.md', expectedHash)).toBe(
			'missing',
		);
	});
});
