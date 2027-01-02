import { describe, it, expect, vi, beforeEach } from 'vitest';
import { TFile, type App } from 'obsidian';
import {
	buildLlmContext,
	clearTurnAttachmentSnapshotCache,
	prepareSharedTurnContext,
	resolveAttachmentsWithActiveNote,
	resolveUseTextTools,
} from './contextBuilder';
import { ChatAttachmentHandler } from './ChatAttachmentHandler';
import * as ragSearchHelper from './ragSearchHelper';
import { indexingState } from '../../../core/store/ragStore';
import type LuminaPlugin from '../../../main';
import type { LLMProviderConfig } from '../../../shared/types/settings.types';
import { initProjectStore } from '../../../core/store/projectStore';
import { createDefaultProject } from '../../../shared/types/project.types';
import { settingsStore } from '../../../core/store/settingsStore';
import { DEFAULT_SETTINGS } from '../../../core/settings/defaultSettings';

vi.mock('../../../shared/locales/helpers', () => ({
	t: (key: string, vars?: Record<string, string | number>) =>
		vars?.name ? `${key}:${vars.name}` : key,
}));

describe('contextBuilder - resolveAttachmentsWithActiveNote', () => {
	beforeEach(() => {
		const defaultProj = createDefaultProject();
		initProjectStore([defaultProj], defaultProj.id);
		settingsStore.set(null);
	});

	it('사용자 지정 chat.historyPath 하위의 활성 노트는 자동 첨부에서 제외한다', async () => {
		const historyFile = new TFile();
		historyFile.path = 'CustomChats/261122_0800 - Chat.md';
		historyFile.basename = '261122_0800 - Chat';

		const mockApp = {
			workspace: {
				getActiveFile: vi.fn().mockReturnValue(historyFile),
			},
		} as unknown as App;

		const result = await resolveAttachmentsWithActiveNote(
			mockApp,
			[],
			true,
			'/CustomChats/',
		);

		expect(result).toEqual([]);
	});

	it('Lumina Exports 등 일반 노트는 활성 노트로 자동 첨부한다', async () => {
		const exportedFile = new TFile();
		exportedFile.path = 'Lumina Exports/261122_0800 - Summary.md';
		exportedFile.basename = '261122_0800 - Summary';

		const mockApp = {
			workspace: {
				getActiveFile: vi.fn().mockReturnValue(exportedFile),
			},
		} as unknown as App;

		const result = await resolveAttachmentsWithActiveNote(
			mockApp,
			[],
			true,
			'CustomChats',
		);

		expect(result).toHaveLength(1);
		expect(result[0]).toMatchObject({
			type: 'active_note',
			path: 'Lumina Exports/261122_0800 - Summary.md',
		});
	});
});

describe('contextBuilder - resolveUseTextTools', () => {
	const make = (overrides: Partial<LLMProviderConfig>): LLMProviderConfig => ({
		id: 'p1',
		type: 'ollama',
		credential: '',
		availableModels: [],
		isVerified: true,
		...overrides,
	});

	it('로컬 프로바이더는 기본값(useNativeTools 미설정)에서 텍스트 툴 방식을 사용한다', () => {
		expect(resolveUseTextTools(make({ type: 'ollama' }), 'qwen3.6:35b-mlx')).toBe(true);
		expect(resolveUseTextTools(make({ type: 'lmstudio' }), 'qwen2.5')).toBe(true);
	});

	it('로컬 프로바이더에서 useNativeTools를 켜면 네이티브 방식을 사용한다', () => {
		expect(resolveUseTextTools(make({ type: 'ollama', useNativeTools: true }), 'qwen3.6:35b-mlx')).toBe(false);
	});

	it('클라우드 프로바이더는 useNativeTools 값과 무관하게 네이티브 방식을 사용한다', () => {
		expect(resolveUseTextTools(make({ type: 'openai' }), 'gpt-4o')).toBe(false);
		expect(resolveUseTextTools(make({ type: 'openai', useNativeTools: true }), 'gpt-4o')).toBe(false);
	});

	it('원격 custom 엔드포인트는 네이티브 방식을 사용한다', () => {
		expect(resolveUseTextTools(make({ type: 'custom', baseUrl: 'https://api.together.xyz/v1' }), 'llama')).toBe(false);
	});

	it('reasoner/r1 모델은 useNativeTools와 무관하게 텍스트 툴 방식을 유지한다', () => {
		expect(resolveUseTextTools(make({ type: 'deepseek' }), 'deepseek-reasoner')).toBe(true);
		expect(resolveUseTextTools(make({ type: 'ollama', useNativeTools: true }), 'deepseek-r1:14b')).toBe(true);
	});
});

describe('contextBuilder - prepareSharedTurnContext', () => {
	beforeEach(() => {
		clearTurnAttachmentSnapshotCache();
		indexingState.set({ status: 'idle', totalFiles: 0, processedFiles: 0 });
		const defaultProj = createDefaultProject();
		initProjectStore([defaultProj], defaultProj.id);
	});

	it('현재 턴의 selection 및 external_file은 과거 턴의 동일 키 첨부를 대체하여 최신 내용을 유지한다', async () => {
		const buildSpy = vi.spyOn(ChatAttachmentHandler, 'buildAttachmentContext').mockImplementation(
			async (_app, atts) => ({
				attachmentContext: atts.map((a) => `[${a.type}:${a.content ?? a.path}]`).join('\n'),
				multimodalImages: [],
				failedAttachments: [],
			}),
		);

		const mockPlugin = {
			app: {
				vault: { configDir: '.obsidian' },
				workspace: { getActiveFile: () => null },
			},
			settings: {
				chat: {
					includeActiveNote: false,
					historyPath: 'Lumina Exports',
					customPrompts: [],
				},
				connections: { providers: [] },
			},
			indexer: null,
		} as unknown as LuminaPlugin;

		const res = await prepareSharedTurnContext({
			plugin: mockPlugin,
			userText: '질문',
			updatedAttachments: [
				{ type: 'selection', name: 'Selection', path: 'selection', content: 'NEW SELECTION' },
				{ type: 'external_file', name: 'ext.txt', path: '/tmp/ext.txt', content: 'NEW EXT' },
			],
			history: [
				{
					id: 'u1',
					role: 'user',
					content: '이전 질문',
					timestamp: 1,
					isStreaming: false,
					attachments: [
						{ type: 'selection', name: 'Selection', path: 'selection', content: 'OLD SELECTION' },
						{ type: 'external_file', name: 'ext.txt', path: '/tmp/ext.txt', content: 'OLD EXT' },
						{ type: 'file', name: 'ref.md', path: 'notes/ref.md' },
					],
				},
			],
			ragSettings: {
				...DEFAULT_SETTINGS.rag,
			},
			ragEnabled: false,
			useRagContext: false,
			assistantId: 'a1',
			summaryUpToMessageId: undefined,
		});

		expect(res.attachmentContext).toContain('NEW SELECTION');
		expect(res.attachmentContext).toContain('NEW EXT');
		expect(res.attachmentContext).toContain('notes/ref.md');
		expect(res.attachmentContext).not.toContain('OLD SELECTION');
		expect(res.attachmentContext).not.toContain('OLD EXT');
		expect(res.historyTurnAttachmentContexts?.u1).toContain('notes/ref.md');
		expect(res.currentTurnAttachmentContext).toContain('NEW SELECTION');
		expect(res.currentTurnAttachmentContext).toContain('NEW EXT');
		buildSpy.mockRestore();
	});

	it('동일 세션의 과거 턴 첨부는 스냅샷 캐시를 재사용해 디스크 재읽기를 생략한다', async () => {
		const buildSpy = vi.spyOn(ChatAttachmentHandler, 'buildAttachmentContext').mockImplementation(
			async (_app, atts) => ({
				attachmentContext: atts.map((a) => `SNAP:${a.path}`).join('\n'),
				multimodalImages: [],
				failedAttachments: [],
			}),
		);

		const mockPlugin = {
			app: {
				vault: { configDir: '.obsidian' },
				workspace: { getActiveFile: () => null },
			},
			settings: {
				chat: { includeActiveNote: false, historyPath: 'Lumina Exports', customPrompts: [] },
				connections: { providers: [] },
			},
			indexer: null,
		} as unknown as LuminaPlugin;

		const history = [
			{
				id: 'u1',
				role: 'user' as const,
				content: '질문 1',
				timestamp: 1,
				isStreaming: false,
				attachments: [{ type: 'file' as const, name: 'ref.md', path: 'notes/ref.md' }],
			},
		];

		const r1 = await prepareSharedTurnContext({
			plugin: mockPlugin,
			userText: '후속 1',
			updatedAttachments: [],
			history,
			ragSettings: { ...DEFAULT_SETTINGS.rag },
			ragEnabled: false,
			useRagContext: false,
			cacheSessionKey: 'sess-cache-test',
		});
		const r2 = await prepareSharedTurnContext({
			plugin: mockPlugin,
			userText: '후속 2',
			updatedAttachments: [],
			history,
			ragSettings: { ...DEFAULT_SETTINGS.rag },
			ragEnabled: false,
			useRagContext: false,
			cacheSessionKey: 'sess-cache-test',
		});

		expect(r1.historyTurnAttachmentContexts?.u1).toBe('SNAP:notes/ref.md');
		expect(r2.historyTurnAttachmentContexts?.u1).toBe('SNAP:notes/ref.md');
		// 첫 호출에서만 u1(1회) + 현재(빈 배열 1회), 두 번째 호출에서는 현재(빈 배열 1회)만 호출 -> 총 3회
		expect(buildSpy).toHaveBeenCalledTimes(3);
		buildSpy.mockRestore();
	});

	it('대량 #tag 첨부가 인덱싱되어 있으면 RAG filterPaths로 위임하고, 소량 #tag는 직접 읽기를 유지한다', async () => {
		indexingState.set({ status: 'ready', totalFiles: 0, processedFiles: 0 });
		const manyFiles = Array.from({ length: 6 }, (_, i) => {
			const f = new TFile();
			f.path = `Tags/doc-${i}.md`;
			f.basename = `doc-${i}`;
			f.stat = { size: 500, ctime: 0, mtime: 0 };
			return f;
		});
		const fewFiles = manyFiles.slice(0, 2);

		const collectSpy = vi.spyOn(ChatAttachmentHandler, 'collectTagMatchedFiles');
		const buildSpy = vi.spyOn(ChatAttachmentHandler, 'buildAttachmentContext').mockResolvedValue({
			attachmentContext: 'DIRECT_READ',
			multimodalImages: [],
			failedAttachments: [],
		});
		const ragSpy = vi.spyOn(ragSearchHelper, 'performRagSearch').mockResolvedValue({
			ragContext: 'RAG_TAG_RESULT',
			ragChunksForLog: undefined,
		});

		const mockPlugin = {
			app: {
				vault: { configDir: '.obsidian' },
				workspace: { getActiveFile: () => null },
			},
			settings: {
				chat: { includeActiveNote: false, historyPath: 'Lumina Exports' },
				connections: { providers: [] },
			},
			indexer: {
				indexedParentChunks: manyFiles.map((f) => ({ path: f.path, text: 'chunk' })),
			},
		} as unknown as LuminaPlugin;

		// 1. 대량 태그 (6개 > 5) -> RAG 위임
		collectSpy.mockReturnValueOnce(manyFiles);
		const largeRes = await prepareSharedTurnContext({
			plugin: mockPlugin,
			userText: '정리해줘',
			updatedAttachments: [{ type: 'tag', path: '#big', name: '#big' }],
			history: [],
			ragSettings: { ...DEFAULT_SETTINGS.rag },
			ragEnabled: true,
			useRagContext: true,
		});
		expect(ragSpy).toHaveBeenCalledWith(
			expect.objectContaining({
				filterPaths: manyFiles.map((f) => f.path),
			}),
		);
		expect(buildSpy).toHaveBeenCalledWith(mockPlugin.app, [], mockPlugin, { skipFolders: false });
		expect(largeRes.ragContext).toBe('RAG_TAG_RESULT');

		// 2. 소량 태그 (2개 <= 5, 1KB <= 20KB) -> 직접 읽기 유지
		collectSpy.mockReturnValueOnce(fewFiles);
		ragSpy.mockClear();
		buildSpy.mockClear();
		await prepareSharedTurnContext({
			plugin: mockPlugin,
			userText: '비교해줘',
			updatedAttachments: [{ type: 'tag', path: '#small', name: '#small' }],
			history: [],
			ragSettings: { ...DEFAULT_SETTINGS.rag },
			ragEnabled: true,
			useRagContext: true,
		});
		expect(buildSpy).toHaveBeenCalledWith(
			mockPlugin.app,
			[{ type: 'tag', path: '#small', name: '#small' }],
			mockPlugin,
			{ skipFolders: false },
		);

		collectSpy.mockRestore();
		buildSpy.mockRestore();
		ragSpy.mockRestore();
	});

	it('buildLlmContext는 일회성 /skill 본문(<active_skills>)을 시스템이 아닌 마지막 user 메시지로 분리 주입한다', async () => {
		const mockPlugin = {
			app: {
				vault: { configDir: '.obsidian' },
				workspace: { getActiveFile: () => null },
			},
			settings: {
				...DEFAULT_SETTINGS,
				skills: { enabled: true },
				memory: { enabled: false },
			},
			indexer: null,
			mcpManager: null,
			ensureSkillManager: vi.fn().mockResolvedValue({
				getActiveSkills: vi.fn().mockResolvedValue([
					{
						name: 'writer',
						description: 'Writing helper',
						skillFilePath: 'Skills/writer/SKILL.md',
						skillDirPath: 'Skills/writer',
						sourceRootPath: 'Skills',
						isHiddenPath: false,
						warnings: [],
					},
				]),
				loadSkill: vi.fn().mockResolvedValue({
					meta: {
						name: 'writer',
						description: 'Writing helper',
						skillFilePath: 'Skills/writer/SKILL.md',
						skillDirPath: 'Skills/writer',
						sourceRootPath: 'Skills',
						isHiddenPath: false,
						warnings: [],
					},
					body: 'ONE_OFF_SKILL_BODY',
					resources: [],
				}),
			}),
		} as unknown as LuminaPlugin;

		const resolved = await buildLlmContext(
			mockPlugin,
			'초안 작성해줘',
			[],
			[],
			{
				id: 'p-anth',
				type: 'anthropic',
				credential: 'sk-ant',
				availableModels: ['claude-3-5-sonnet'],
				isVerified: true,
			},
			'claude-3-5-sonnet',
			{ ...DEFAULT_SETTINGS.chat, agentEnabled: true },
			DEFAULT_SETTINGS.rag,
			false,
			false,
			'a1',
			undefined,
			['writer'],
		);

		const sysMsg = String(resolved.llmMessages[0].content);
		const userMsg = String(resolved.llmMessages[resolved.llmMessages.length - 1].content);
		expect(sysMsg).toContain('<available_skills>');
		expect(sysMsg).not.toContain('ONE_OFF_SKILL_BODY');
		expect(userMsg).toContain('<active_skills>');
		expect(userMsg).toContain('ONE_OFF_SKILL_BODY');
	});

	it('Turn 1 선캐싱 후 mtime이 바뀌어 재첨부하면 과거 턴은 v1을 유지하고 현재/후속 턴에 v2가 반영된다', async () => {
		const mtimes = new Map<string, number>([['notes/doc.md', 100]]);
		const contents = new Map<string, string>([['notes/doc.md', 'DOC_V1']]);
		const buildSpy = vi.spyOn(ChatAttachmentHandler, 'buildAttachmentContext').mockImplementation(
			async (_app, atts) => ({
				attachmentContext: atts.map((a) => contents.get(a.path) ?? a.path).join('\n'),
				multimodalImages: [],
				failedAttachments: [],
			}),
		);

		const mockPlugin = {
			app: {
				vault: {
					configDir: '.obsidian',
					getAbstractFileByPath: (path: string) => ({ path, stat: { mtime: mtimes.get(path) ?? 0 } }),
				},
				workspace: { getActiveFile: () => null },
			},
			settings: {
				chat: { includeActiveNote: false, historyPath: 'Lumina Exports', customPrompts: [] },
				connections: { providers: [] },
			},
			indexer: null,
		} as unknown as LuminaPlugin;

		const att = { type: 'file' as const, name: 'doc.md', path: 'notes/doc.md' };

		// Turn 1: v1 읽기 및 선캐싱
		const t1 = await prepareSharedTurnContext({
			plugin: mockPlugin,
			userText: '요약',
			updatedAttachments: [att],
			history: [],
			ragSettings: { ...DEFAULT_SETTINGS.rag },
			ragEnabled: false,
			useRagContext: false,
			cacheSessionKey: 'sess-mtime',
			currentUserMessageId: 'u1',
		});
		expect(t1.currentTurnAttachmentContext).toBe('DOC_V1');

		const historyAfterT1 = [
			{ id: 'u1', role: 'user' as const, content: '요약', timestamp: 1, isStreaming: false, attachments: [att] },
			{ id: 'a1', role: 'assistant' as const, content: '완료', timestamp: 2, isStreaming: false },
		];

		// Turn 2: 선캐싱 히트 (buildSpy는 현재 턴 빈 배열 1회만 추가 호출)
		buildSpy.mockClear();
		const t2 = await prepareSharedTurnContext({
			plugin: mockPlugin,
			userText: '후속',
			updatedAttachments: [],
			history: historyAfterT1,
			ragSettings: { ...DEFAULT_SETTINGS.rag },
			ragEnabled: false,
			useRagContext: false,
			cacheSessionKey: 'sess-mtime',
			currentUserMessageId: 'u2',
		});
		expect(t2.historyTurnAttachmentContexts?.u1).toBe('DOC_V1');
		expect(buildSpy).toHaveBeenCalledTimes(1);
		expect(buildSpy).toHaveBeenCalledWith(mockPlugin.app, [], mockPlugin, { skipFolders: false });

		// Turn 3: 디스크에서 v2로 수정 후 재첨부 -> u1은 v1 유지, 현재 턴에 v2 읽기
		mtimes.set('notes/doc.md', 200);
		contents.set('notes/doc.md', 'DOC_V2');
		const t3 = await prepareSharedTurnContext({
			plugin: mockPlugin,
			userText: '수정본 비교',
			updatedAttachments: [att],
			history: [
				...historyAfterT1,
				{ id: 'u2', role: 'user' as const, content: '후속', timestamp: 3, isStreaming: false },
				{ id: 'a2', role: 'assistant' as const, content: '답변', timestamp: 4, isStreaming: false },
			],
			ragSettings: { ...DEFAULT_SETTINGS.rag },
			ragEnabled: false,
			useRagContext: false,
			cacheSessionKey: 'sess-mtime',
			currentUserMessageId: 'u3',
		});
		expect(t3.historyTurnAttachmentContexts?.u1).toBe('DOC_V1');
		expect(t3.currentTurnAttachmentContext).toBe('DOC_V2');

		// Turn 4: u1=v1, u3=v2 모두 캐시에서 보존
		buildSpy.mockClear();
		const t4 = await prepareSharedTurnContext({
			plugin: mockPlugin,
			userText: '정리',
			updatedAttachments: [],
			history: [
				...historyAfterT1,
				{ id: 'u2', role: 'user' as const, content: '후속', timestamp: 3, isStreaming: false },
				{ id: 'a2', role: 'assistant' as const, content: '답변', timestamp: 4, isStreaming: false },
				{ id: 'u3', role: 'user' as const, content: '수정본 비교', timestamp: 5, isStreaming: false, attachments: [att] },
				{ id: 'a3', role: 'assistant' as const, content: '비교 완료', timestamp: 6, isStreaming: false },
			],
			ragSettings: { ...DEFAULT_SETTINGS.rag },
			ragEnabled: false,
			useRagContext: false,
			cacheSessionKey: 'sess-mtime',
			currentUserMessageId: 'u4',
		});
		expect(t4.historyTurnAttachmentContexts?.u1).toBe('DOC_V1');
		expect(t4.historyTurnAttachmentContexts?.u3).toBe('DOC_V2');
		expect(buildSpy).toHaveBeenCalledTimes(1);
		expect(buildSpy).toHaveBeenCalledWith(mockPlugin.app, [], mockPlugin, { skipFolders: false });

		buildSpy.mockRestore();
	});

	it('active_note는 동일 mtime일 때 히스토리에 고정되어 중복 재주입을 피하고, mtime 변경 시 최신본을 읽는다', async () => {
		const mtimes = new Map<string, number>([['Active.md', 50]]);
		const contents = new Map<string, string>([['Active.md', 'ACTIVE_V1']]);
		const buildSpy = vi.spyOn(ChatAttachmentHandler, 'buildAttachmentContext').mockImplementation(
			async (_app, atts) => ({
				attachmentContext: atts.map((a) => contents.get(a.path) ?? a.path).join('\n'),
				multimodalImages: [],
				failedAttachments: [],
			}),
		);

		const mockPlugin = {
			app: {
				vault: {
					configDir: '.obsidian',
					getAbstractFileByPath: (path: string) => ({ path, stat: { mtime: mtimes.get(path) ?? 0 } }),
				},
				workspace: { getActiveFile: () => null },
			},
			settings: {
				chat: { includeActiveNote: true, historyPath: 'Lumina Exports', customPrompts: [] },
				connections: { providers: [] },
			},
			indexer: null,
		} as unknown as LuminaPlugin;

		const activeAtt = { type: 'active_note' as const, name: 'Active Note', path: 'Active.md' };
		const history = [
			{ id: 'u1', role: 'user' as const, content: '질문 1', timestamp: 1, isStreaming: false, attachments: [activeAtt] },
		];

		// 동일 mtime: u1에 고정, 현재 턴은 중복 제외
		const sameRes = await prepareSharedTurnContext({
			plugin: mockPlugin,
			userText: '질문 2',
			updatedAttachments: [activeAtt],
			history,
			ragSettings: { ...DEFAULT_SETTINGS.rag },
			ragEnabled: false,
			useRagContext: false,
			cacheSessionKey: 'sess-active-note',
		});
		expect(sameRes.historyTurnAttachmentContexts?.u1).toBe('ACTIVE_V1');
		expect(sameRes.currentTurnAttachmentContext).toBe('');

		// mtime 변경: u1은 v1 유지, 현재 턴에서 v2 읽기
		mtimes.set('Active.md', 99);
		contents.set('Active.md', 'ACTIVE_V2');
		const changedRes = await prepareSharedTurnContext({
			plugin: mockPlugin,
			userText: '질문 3',
			updatedAttachments: [activeAtt],
			history,
			ragSettings: { ...DEFAULT_SETTINGS.rag },
			ragEnabled: false,
			useRagContext: false,
			cacheSessionKey: 'sess-active-note',
		});
		expect(changedRes.historyTurnAttachmentContexts?.u1).toBe('ACTIVE_V1');
		expect(changedRes.currentTurnAttachmentContext).toBe('ACTIVE_V2');

		buildSpy.mockRestore();
	});

	it('과거 턴 첨부 누적 길이가 30K 상한에 도달하면 다음 턴은 읽지 않고 RAG excludePaths에서도 제외한다', async () => {
		indexingState.set({ status: 'ready', totalFiles: 0, processedFiles: 0 });
		const buildSpy = vi.spyOn(ChatAttachmentHandler, 'buildAttachmentContext').mockImplementation(
			async (_app, atts) => ({
				attachmentContext: atts.map((a) => (a.path === 'big.md' ? 'B'.repeat(30_500) : 'SECOND')).join('\n'),
				multimodalImages: [],
				failedAttachments: [],
			}),
		);
		const ragSpy = vi.spyOn(ragSearchHelper, 'performRagSearch').mockResolvedValue({
			ragContext: undefined,
			ragChunksForLog: undefined,
		});

		const mockPlugin = {
			app: {
				vault: { configDir: '.obsidian' },
				workspace: { getActiveFile: () => null },
			},
			settings: {
				chat: { includeActiveNote: false, historyPath: 'Lumina Exports', customPrompts: [] },
				connections: { providers: [] },
			},
			indexer: { indexedParentChunks: [] },
		} as unknown as LuminaPlugin;

		const res = await prepareSharedTurnContext({
			plugin: mockPlugin,
			userText: '질문',
			updatedAttachments: [],
			history: [
				{
					id: 'u1',
					role: 'user',
					content: '첫째',
					timestamp: 1,
					isStreaming: false,
					attachments: [{ type: 'file', name: 'big.md', path: 'big.md' }],
				},
				{
					id: 'u2',
					role: 'user',
					content: '둘째',
					timestamp: 2,
					isStreaming: false,
					attachments: [{ type: 'file', name: 'skipped.md', path: 'skipped.md' }],
				},
			],
			ragSettings: { ...DEFAULT_SETTINGS.rag },
			ragEnabled: true,
			useRagContext: true,
			cacheSessionKey: 'sess-limit-30k',
		});

		expect(res.historyAttachmentsRestored).toBe(0);
		expect(res.historyTurnAttachmentContexts?.u1).toContain('이전 턴 첨부 컨텍스트 일부 생략됨');
		expect(res.historyTurnAttachmentContexts?.u2).toBeUndefined();
		expect(buildSpy).not.toHaveBeenCalledWith(
			mockPlugin.app,
			[{ type: 'file', name: 'skipped.md', path: 'skipped.md' }],
			mockPlugin,
			{ skipFolders: true },
		);
		// 상한 초과로 잘린 과거 첨부는 RAG excludePaths에서 제외되어 검색 누락을 방지해야 함
		expect(ragSpy).toHaveBeenCalledWith(
			expect.objectContaining({
				excludePaths: undefined,
			}),
		);

		buildSpy.mockRestore();
		ragSpy.mockRestore();
	});

	it('turns 모드에서 chatMemoryWindow 밖 과거 턴의 동일 파일 첨부는 중복 제외하지 않고 현재 턴에 다시 읽는다', async () => {
		const buildSpy = vi.spyOn(ChatAttachmentHandler, 'buildAttachmentContext').mockImplementation(
			async (_app, atts) => ({
				attachmentContext: atts.map((a) => `CONTENT:${a.path}`).join('\n'),
				multimodalImages: [],
				failedAttachments: [],
			}),
		);

		const mockPlugin = {
			app: {
				vault: {
					configDir: '.obsidian',
					getAbstractFileByPath: (path: string) => ({ path, stat: { mtime: 100 } }),
				},
				workspace: { getActiveFile: () => null },
			},
			settings: {
				chat: { includeActiveNote: false, historyPath: 'Lumina Exports', customPrompts: [] },
				connections: { providers: [] },
			},
			indexer: null,
		} as unknown as LuminaPlugin;

		const specAtt = { type: 'file' as const, name: 'spec.md', path: 'notes/spec.md' };
		const history = [
			{ id: 'u1', role: 'user' as const, content: 'spec 첨부', timestamp: 1, isStreaming: false, attachments: [specAtt] },
			{ id: 'a1', role: 'assistant' as const, content: '확인', timestamp: 2, isStreaming: false },
			{ id: 'u2', role: 'user' as const, content: '질문2', timestamp: 3, isStreaming: false },
			{ id: 'a2', role: 'assistant' as const, content: '답변2', timestamp: 4, isStreaming: false },
			{ id: 'u3', role: 'user' as const, content: '질문3', timestamp: 5, isStreaming: false },
			{ id: 'a3', role: 'assistant' as const, content: '답변3', timestamp: 6, isStreaming: false },
		];

		const res = await prepareSharedTurnContext({
			plugin: mockPlugin,
			userText: '다시 확인',
			updatedAttachments: [specAtt],
			history,
			ragSettings: { ...DEFAULT_SETTINGS.rag },
			ragEnabled: false,
			useRagContext: false,
			cacheSessionKey: 'sess-turns-window',
			chatMemoryWindow: { memoryMethod: 'turns', contextWindowTurns: 1 },
		});

		expect(res.historyTurnAttachmentContexts?.u1).toBeUndefined();
		expect(res.currentTurnAttachmentContext).toBe('CONTENT:notes/spec.md');
		expect(res.dedupedCurrentAttachmentFallbacks).toBeUndefined();

		buildSpy.mockRestore();
	});

	it('단일 파일 과거 턴과 중복 제외 시 추가 디스크 읽기 없이 dedupedCurrentAttachmentFallbacks를 기록한다', async () => {
		const buildSpy = vi.spyOn(ChatAttachmentHandler, 'buildAttachmentContext').mockImplementation(
			async (_app, atts) => ({
				attachmentContext: atts.map((a) => `SNAP:${a.path}`).join('\n'),
				multimodalImages: [],
				failedAttachments: [],
			}),
		);

		const mockPlugin = {
			app: {
				vault: {
					configDir: '.obsidian',
					getAbstractFileByPath: (path: string) => ({ path, stat: { mtime: 50 } }),
				},
				workspace: { getActiveFile: () => null },
			},
			settings: {
				chat: { includeActiveNote: false, historyPath: 'Lumina Exports', customPrompts: [] },
				connections: { providers: [] },
			},
			indexer: null,
		} as unknown as LuminaPlugin;

		const att = { type: 'file' as const, name: 'spec.md', path: 'notes/spec.md' };
		const res = await prepareSharedTurnContext({
			plugin: mockPlugin,
			userText: '재첨부',
			updatedAttachments: [att],
			history: [
				{ id: 'u1', role: 'user', content: '첫 질문', timestamp: 1, isStreaming: false, attachments: [att] },
				{ id: 'a1', role: 'assistant', content: '첫 답변', timestamp: 2, isStreaming: false },
			],
			ragSettings: { ...DEFAULT_SETTINGS.rag },
			ragEnabled: false,
			useRagContext: false,
			cacheSessionKey: 'sess-dedup-fallback',
		});

		expect(res.currentTurnAttachmentContext).toBe('');
		expect(res.dedupedCurrentAttachmentFallbacks).toEqual([
			{ sourceTurnId: 'u1', text: 'SNAP:notes/spec.md' },
		]);
		// 과거 턴 1회 + 현재 턴(빈 배열) 1회만 호출되어 추가 읽기 없음
		expect(buildSpy).toHaveBeenCalledTimes(2);
		expect(buildSpy).toHaveBeenLastCalledWith(mockPlugin.app, [], mockPlugin, { skipFolders: false });

		buildSpy.mockRestore();
	});

	it('세션 복원 후 content가 제거된 과거 selection 및 external_file은 파싱에서 제외되어 에디터 오염과 캐시 무력화를 방지한다', async () => {
		const getSelectionSpy = vi.fn().mockReturnValue('CURRENT_EDITOR_SELECTION');
		const buildSpy = vi.spyOn(ChatAttachmentHandler, 'buildAttachmentContext').mockImplementation(
			async (_app, atts) => ({
				attachmentContext: atts.map((a) => `SNAP:${a.path}`).join('\n'),
				multimodalImages: [],
				failedAttachments: [],
			}),
		);

		const mockPlugin = {
			app: {
				vault: {
					configDir: '.obsidian',
					getAbstractFileByPath: (path: string) => ({ path, stat: { mtime: 100 } }),
				},
				workspace: {
					getActiveFile: () => null,
					activeEditor: { editor: { getSelection: getSelectionSpy } },
				},
			},
			settings: {
				chat: { includeActiveNote: false, historyPath: 'Lumina Exports', customPrompts: [] },
				connections: { providers: [] },
			},
			indexer: null,
		} as unknown as LuminaPlugin;

		const history = [
			{
				id: 'u-restored',
				role: 'user' as const,
				content: '복원된 질문',
				timestamp: 1,
				isStreaming: false,
				attachments: [
					{ type: 'selection' as const, name: 'Selected text', path: 'selection' },
					{ type: 'external_file' as const, name: 'upload.txt', path: '' },
					{ type: 'file' as const, name: 'note.md', path: 'notes/note.md' },
				],
			},
			{
				id: 'a-restored',
				role: 'assistant' as const,
				content: '복원된 답변',
				timestamp: 2,
				isStreaming: false,
			},
		];

		const r1 = await prepareSharedTurnContext({
			plugin: mockPlugin,
			userText: '후속 1',
			updatedAttachments: [],
			history,
			ragSettings: { ...DEFAULT_SETTINGS.rag },
			ragEnabled: false,
			useRagContext: false,
			cacheSessionKey: 'sess-restored-guard',
		});

		expect(r1.historyTurnAttachmentContexts?.['u-restored']).toBe('SNAP:notes/note.md');
		expect(r1.attachmentContext).not.toContain('CURRENT_EDITOR_SELECTION');
		expect(getSelectionSpy).not.toHaveBeenCalled();
		// 과거 턴 파싱 시 정상 볼트 파일만 전달되어야 함
		expect(buildSpy).toHaveBeenNthCalledWith(
			1,
			mockPlugin.app,
			[{ type: 'file', name: 'note.md', path: 'notes/note.md' }],
			mockPlugin,
			{ skipFolders: true },
		);

		// 2번째 호출에서는 스냅샷 캐시가 정상 적중되어 과거 턴 디스크 재읽기가 생략되어야 함
		const r2 = await prepareSharedTurnContext({
			plugin: mockPlugin,
			userText: '후속 2',
			updatedAttachments: [],
			history,
			ragSettings: { ...DEFAULT_SETTINGS.rag },
			ragEnabled: false,
			useRagContext: false,
			cacheSessionKey: 'sess-restored-guard',
		});
		expect(r2.historyTurnAttachmentContexts?.['u-restored']).toBe('SNAP:notes/note.md');
		// 1회차(과거 1 + 현재 빈 배열 1) + 2회차(현재 빈 배열 1) = 총 3회
		expect(buildSpy).toHaveBeenCalledTimes(3);

		buildSpy.mockRestore();
	});

	it('과거 2번째 턴 첨부만 30K 초과로 절단되면 잘린 2번째 턴은 excludePaths·중복 제외에서 빠지고 온전한 1번째 턴은 유지된다', async () => {
		indexingState.set({ status: 'ready', totalFiles: 0, processedFiles: 0 });
		const mtimes = new Map<string, number>([
			['t1.md', 100],
			['t2.md', 200],
		]);
		const contents = new Map<string, string>([
			['t1.md', 'FULL_T1'],
			['t2.md', 'X'.repeat(30_500)],
		]);
		const buildSpy = vi.spyOn(ChatAttachmentHandler, 'buildAttachmentContext').mockImplementation(
			async (_app, atts) => ({
				attachmentContext: atts.map((a) => contents.get(a.path) ?? '').join('\n'),
				multimodalImages: [],
				failedAttachments: [],
			}),
		);
		const ragSpy = vi.spyOn(ragSearchHelper, 'performRagSearch').mockResolvedValue({
			ragContext: undefined,
			ragChunksForLog: undefined,
		});

		const mockPlugin = {
			app: {
				vault: {
					configDir: '.obsidian',
					getAbstractFileByPath: (path: string) => ({ path, stat: { mtime: mtimes.get(path) ?? 0 } }),
				},
				workspace: { getActiveFile: () => null },
			},
			settings: {
				chat: { includeActiveNote: false, historyPath: 'Lumina Exports', customPrompts: [] },
				connections: { providers: [] },
			},
			indexer: { indexedParentChunks: [] },
		} as unknown as LuminaPlugin;

		const att1 = { type: 'file' as const, name: 't1.md', path: 't1.md' };
		const att2 = { type: 'file' as const, name: 't2.md', path: 't2.md' };
		const res = await prepareSharedTurnContext({
			plugin: mockPlugin,
			userText: '재질문',
			updatedAttachments: [att1, att2],
			history: [
				{ id: 'u1', role: 'user', content: '턴1', timestamp: 1, isStreaming: false, attachments: [att1] },
				{ id: 'a1', role: 'assistant', content: '답1', timestamp: 2, isStreaming: false },
				{ id: 'u2', role: 'user', content: '턴2', timestamp: 3, isStreaming: false, attachments: [att2] },
				{ id: 'a2', role: 'assistant', content: '답2', timestamp: 4, isStreaming: false },
			],
			ragSettings: { ...DEFAULT_SETTINGS.rag },
			ragEnabled: true,
			useRagContext: true,
			cacheSessionKey: 'sess-partial-truncate',
		});

		// t1은 온전히 반영되어 중복 제외되고(현재 턴 미읽기), t2는 잘렸으므로 현재 턴에서 원문 재읽기
		expect(res.historyAttachmentsRestored).toBe(1);
		expect(res.historyTurnAttachmentContexts?.u1).toBe('FULL_T1');
		expect(res.historyTurnAttachmentContexts?.u2).toContain('이전 턴 첨부 컨텍스트 일부 생략됨');
		expect(res.currentTurnAttachmentContext).toBe('X'.repeat(30_500));
		expect(buildSpy).toHaveBeenLastCalledWith(mockPlugin.app, [att2], mockPlugin, { skipFolders: false });
		// 잘린 과거 턴 t2는 historyTextAttachments에서 빠지지만 현재 턴 재첨부(updatedAttachments)로 직접 읽혔으므로 excludePaths에 t1·t2 모두 포함됨
		expect(ragSpy).toHaveBeenCalledWith(
			expect.objectContaining({
				excludePaths: expect.arrayContaining(['t1.md', 't2.md']),
			}),
		);

		// 현재 턴에 아무것도 재첨부하지 않으면 잘린 t2만 RAG excludePaths에서 빠지고 t1만 유지되어야 함
		ragSpy.mockClear();
		await prepareSharedTurnContext({
			plugin: mockPlugin,
			userText: '질문',
			updatedAttachments: [],
			history: [
				{ id: 'u1', role: 'user', content: '턴1', timestamp: 1, isStreaming: false, attachments: [att1] },
				{ id: 'a1', role: 'assistant', content: '답1', timestamp: 2, isStreaming: false },
				{ id: 'u2', role: 'user', content: '턴2', timestamp: 3, isStreaming: false, attachments: [att2] },
				{ id: 'a2', role: 'assistant', content: '답2', timestamp: 4, isStreaming: false },
			],
			ragSettings: { ...DEFAULT_SETTINGS.rag },
			ragEnabled: true,
			useRagContext: true,
			cacheSessionKey: 'sess-partial-truncate',
		});
		expect(ragSpy).toHaveBeenCalledWith(
			expect.objectContaining({
				excludePaths: ['t1.md'],
			}),
		);

		buildSpy.mockRestore();
		ragSpy.mockRestore();
	});
});
