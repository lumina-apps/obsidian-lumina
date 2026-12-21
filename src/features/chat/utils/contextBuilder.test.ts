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
});
