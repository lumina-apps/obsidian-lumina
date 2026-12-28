import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { TFile } from 'obsidian';
import { DEFAULT_SETTINGS } from '../../../core/settings/defaultSettings';
import * as llmProviders from '../../../core/llm-providers';
import { sessionModelId, sessionProviderId } from '../../../core/store/chatStore';
import type LuminaPlugin from '../../../main';
import type { LLMProviderConfig } from '../../../shared/types/settings.types';
import {
	assembleVoiceNoteMarkdown,
	buildVoiceFormattingMessages,
	extractUserMemoDiff,
} from '../llm/voicePrompts';
import {
	collectVaultNoteTitles,
	countPotentialVaultWikiLinks,
	processTranscriptToNote,
	resolveVoiceLlmProviderAndModel,
} from '../llm/voiceNoteProcessor';
import { DEFAULT_VOICE_PREFERENCES } from '../voicePreferences';

function makeNoteFile(path: string, basename: string): TFile {
	const f = new TFile();
	f.path = path;
	f.name = `${basename}.md`;
	f.basename = basename;
	f.extension = 'md';
	return f;
}

describe('voicePrompts & voiceNoteProcessor', () => {
	beforeEach(() => {
		sessionProviderId.set(null);
		sessionModelId.set(null);
	});

	afterEach(() => {
		vi.restoreAllMocks();
	});

	it('extractUserMemoDiff는 녹음 도중 추가된 사용자 메모 라인만 추출한다', () => {
		const before = '# 주간 회의\n기존 메모\n';
		const after = '# 주간 회의\n기존 메모\n- 일정 금요일 연기\n- 디자인 시안 확인';
		const diff = extractUserMemoDiff(before, after);
		expect(diff).toBe('- 일정 금요일 연기\n- 디자인 시안 확인');
		expect(extractUserMemoDiff(before, before)).toBe('');
	});

	it('buildVoiceFormattingMessages는 3종 템플릿·사용자 메모·고유명사 사전을 프롬프트에 주입한다', () => {
		const msgsMeeting = buildVoiceFormattingMessages({
			templateId: 'meeting',
			rawTranscript: '회의 내용',
			segments: [{ startSec: 12, endSec: 20, text: '일정을 금요일로 옮깁니다' }],
			userMemoDiff: '- 금요일 연기',
			activeNoteTitle: '프로젝트 A',
			customVocabulary: ['Lumina', 'Obsidian'],
			vaultNoteTitles: ['프로젝트 A', '디자인 가이드'],
		});

		expect(msgsMeeting[0].content).toContain('Meeting / Lecture Notes');
		expect(msgsMeeting[0].content).toContain('Key Decisions');
		expect(msgsMeeting[0].content).toContain('Action Items');
		expect(msgsMeeting[0].content).toContain('Open Issues');
		expect(msgsMeeting[0].content).toContain('Localize all ## section headings');
		expect(msgsMeeting[0].content).toContain('<user_notes>');
		expect(msgsMeeting[1].content).toContain('<active_note_title>프로젝트 A</active_note_title>');
		expect(msgsMeeting[1].content).toContain('Lumina, Obsidian');
		expect(msgsMeeting[1].content).toContain('[00:12] 일정을 금요일로 옮깁니다');

		const msgsClean = buildVoiceFormattingMessages({
			templateId: 'clean',
			rawTranscript: '생각 스케치',
			segments: [],
		});
		expect(msgsClean[0].content).toContain('Clean Smart Note');

		const msgsVerbatim = buildVoiceFormattingMessages({
			templateId: 'verbatim',
			rawTranscript: '받아쓰기 원문',
			segments: [],
		});
		expect(msgsVerbatim[0].content).toContain('Verbatim Cleanup');
	});

	it('assembleVoiceNoteMarkdown은 오디오 임베드, <think> 제거, 타임스탬프 접기 콜아웃을 조립한다', () => {
		const md = assembleVoiceNoteMarkdown({
			formattedBody: '<think>내부 추론</think>\n```markdown\n> [!summary] 요약\n> - 핵심 내용\n```',
			segments: [
				{ startSec: 0, endSec: 5, text: '첫 문장' },
				{ startSec: 75, endSec: 82, text: '둘째 문장' },
			],
			rawTranscript: '첫 문장 둘째 문장',
			audioVaultPath: 'Attachments/Voice/rec.webm',
			includeRawTranscript: true,
		});

		expect(md).toContain('![[Attachments/Voice/rec.webm]]');
		expect(md).not.toContain('내부 추론');
		expect(md).not.toContain('```markdown');
		expect(md).toContain('> [!summary] 요약');
		expect(md).toContain('> [!note]- ');
		expect(md).toContain('**[00:00](#lumina-ts=0)** 첫 문장');
		expect(md).toContain('**[01:15](#lumina-ts=75)** 둘째 문장');
	});

	it('processTranscriptToNote는 연결된 LLM을 사용해 정리하고 자동 위키링크([[...]])를 적용한다', async () => {
		const targetFile = makeNoteFile('Notes/Daily.md', 'Daily');
		const projectFile = makeNoteFile('Projects/Lumina.md', 'Lumina');
		const chatSpy = vi.fn().mockResolvedValue({
			content: '## 회의 정리\n오늘 Lumina 프로젝트 일정을 논의했습니다.',
		});
		vi.spyOn(llmProviders, 'createProvider').mockReturnValue({
			providerId: 'p1',
			listModels: vi.fn(),
			chat: chatSpy,
			stream: vi.fn(),
			embed: vi.fn(),
		});

		const settings = JSON.parse(JSON.stringify(DEFAULT_SETTINGS)) as LuminaPlugin['settings'];
		const providerCfg: LLMProviderConfig = {
			id: 'p1',
			type: 'anthropic',
			credential: 'sk-ant',
			availableModels: ['claude-sonnet-4'],
			isVerified: true,
		};
		settings.connections.providers = [providerCfg];

		const plugin = {
			settings,
			app: {
				vault: {
					getMarkdownFiles: () => [targetFile, projectFile],
				},
				metadataCache: {
					getFileCache: () => null,
				},
			},
		} as unknown as LuminaPlugin;

		const out = await processTranscriptToNote({
			plugin,
			prefs: { ...DEFAULT_VOICE_PREFERENCES, autoWikiLink: true },
			templateId: 'clean',
			rawTranscript: '오늘 루미나 프로젝트 일정을 논의했습니다.',
			segments: [{ startSec: 0, endSec: 4, text: '오늘 루미나 프로젝트 일정을 논의했습니다.' }],
			targetFile,
		});

		expect(out.usedLlm).toBe(true);
		expect(chatSpy).toHaveBeenCalledTimes(1);
		expect(out.formattedBody).toContain('[[Lumina]]');
	});

	it('연결된 LLM이 없으면 원문 폴백(usedLlm: false)으로 안전 처리한다', async () => {
		const settings = JSON.parse(JSON.stringify(DEFAULT_SETTINGS)) as LuminaPlugin['settings'];
		settings.connections.providers = [];

		const plugin = {
			settings,
			app: {
				vault: { getMarkdownFiles: () => [] },
				metadataCache: { getFileCache: () => null },
			},
		} as unknown as LuminaPlugin;

		expect(resolveVoiceLlmProviderAndModel(plugin, DEFAULT_VOICE_PREFERENCES)).toBeNull();

		const out = await processTranscriptToNote({
			plugin,
			prefs: { ...DEFAULT_VOICE_PREFERENCES, autoWikiLink: false },
			templateId: 'clean',
			rawTranscript: '연결된 모델 없이 녹음된 텍스트',
			segments: [],
			targetFile: null,
		});

		expect(out.usedLlm).toBe(false);
		expect(out.formattedBody).toBe('연결된 모델 없이 녹음된 텍스트');
	});

	it('템플릿별 하이브리드 라우팅: verbatim은 Task 모델을 우선하고, clean/meeting은 주력 모델을 쓰되 느린 추론 모델은 Task 모델로 우회한다', () => {
		const settings = JSON.parse(JSON.stringify(DEFAULT_SETTINGS)) as LuminaPlugin['settings'];
		settings.connections.providers = [
			{
				id: 'main-prov',
				type: 'anthropic',
				credential: 'sk-ant',
				availableModels: ['claude-sonnet-4'],
				isVerified: true,
			},
			{
				id: 'task-prov',
				type: 'openai',
				credential: 'sk-oai',
				availableModels: ['gpt-4o-mini', 'o3-mini'],
				isVerified: true,
			},
		];
		settings.connections.taskProviderId = 'task-prov';
		settings.connections.taskModelId = 'gpt-4o-mini';

		const plugin = { settings } as unknown as LuminaPlugin;

		// 현재 채팅 세션이 claude-sonnet-4일 때:
		sessionProviderId.set('main-prov');
		sessionModelId.set('claude-sonnet-4');

		// 1) verbatim(받아쓰기)은 빠른 Task 모델(gpt-4o-mini)을 선택
		const verbatimChoice = resolveVoiceLlmProviderAndModel(plugin, DEFAULT_VOICE_PREFERENCES, 'verbatim');
		expect(verbatimChoice?.modelId).toBe('gpt-4o-mini');

		// 2) clean / meeting은 고품질 주력 채팅 모델(claude-sonnet-4)을 선택
		const cleanChoice = resolveVoiceLlmProviderAndModel(plugin, DEFAULT_VOICE_PREFERENCES, 'clean');
		expect(cleanChoice?.modelId).toBe('claude-sonnet-4');

		// 3) 만약 현재 채팅 세션이 느린 추론 모델(o3-mini)이면 자동으로 빠른 Task 모델(gpt-4o-mini)로 우회
		sessionProviderId.set('task-prov');
		sessionModelId.set('o3-mini');
		const bypassedChoice = resolveVoiceLlmProviderAndModel(plugin, DEFAULT_VOICE_PREFERENCES, 'meeting');
		expect(bypassedChoice?.modelId).toBe('gpt-4o-mini');

		// 4) 채팅 세션이 아직 열리지 않았고 프로젝트 기본 채팅 모델이 설정돼 있으면 Task 모델보다 우선
		sessionProviderId.set(null);
		sessionModelId.set(null);
		settings.projects.list[0].defaultProviderId = 'main-prov';
		settings.projects.list[0].defaultModelId = 'claude-sonnet-4';
		const projectDefaultChoice = resolveVoiceLlmProviderAndModel(plugin, DEFAULT_VOICE_PREFERENCES, 'clean');
		expect(projectDefaultChoice?.modelId).toBe('claude-sonnet-4');
	});

	it('새 노트(targetFile=null)에서도 aliases 프론트매터를 포함한 자동 위키링크를 적용하고 CLI 프로바이더를 우회한다', async () => {
		const luminaFile = makeNoteFile('Projects/Lumina.md', 'Lumina');
		const settings = JSON.parse(JSON.stringify(DEFAULT_SETTINGS)) as LuminaPlugin['settings'];
		settings.connections.providers = [
			{
				id: 'cli-prov',
				type: 'cli-claude-code',
				credential: '',
				availableModels: ['claude-sonnet'],
				isVerified: true,
			},
			{
				id: 'api-prov',
				type: 'openai',
				credential: 'sk-1',
				availableModels: ['gpt-4o-mini'],
				isVerified: true,
			},
		];

		// 1) CLI 프로바이더가 활성 세션이어도 일반 API 프로바이더를 우선 선택
		sessionProviderId.set('cli-prov');
		sessionModelId.set('claude-sonnet');
		const picked = resolveVoiceLlmProviderAndModel({ settings } as unknown as LuminaPlugin, DEFAULT_VOICE_PREFERENCES, 'clean');
		expect(picked?.providerConfig.id).toBe('api-prov');

		// 2) targetFile=null + aliases 자동 위키링크 (LLM 연결 및 빈 응답 원문 폴백 포함)
		const chatSpy = vi.fn().mockResolvedValue({ content: '   ' });
		vi.spyOn(llmProviders, 'createProvider').mockReturnValue({
			providerId: 'api-prov',
			chat: chatSpy,
		} as unknown as ReturnType<typeof llmProviders.createProvider>);

		const plugin = {
			settings,
			app: {
				vault: { getMarkdownFiles: () => [luminaFile] },
				metadataCache: {
					getFileCache: () => ({ frontmatter: { aliases: ['루미나', 'Lumina App'] } }),
				},
			},
		} as unknown as LuminaPlugin;

		const out = await processTranscriptToNote({
			plugin,
			prefs: { ...DEFAULT_VOICE_PREFERENCES, autoWikiLink: true },
			templateId: 'clean',
			rawTranscript: '새 음성 노트에서 루미나 앱 기능을 테스트했습니다.',
			segments: [],
			targetFile: null,
		});

		expect(out.usedLlm).toBe(true);
		expect(out.formattedBody).toContain('[[Lumina|루미나]]');

		// 3) LLM 호출 자체가 실패하면 에러를 호출자에게 전파
		chatSpy.mockRejectedValueOnce(new Error('LLM 503 Unavailable'));
		await expect(
			processTranscriptToNote({
				plugin,
				prefs: DEFAULT_VOICE_PREFERENCES,
				templateId: 'clean',
				rawTranscript: '실패 테스트',
				segments: [],
				targetFile: null,
			}),
		).rejects.toThrow('LLM 503 Unavailable');
	});

	it('collectVaultNoteTitles는 앞 40개 단순 슬라이스 대신 전사문 언급 > 연결/동일 폴더 > 최신 수정순으로 문맥 힌트를 선별한다', () => {
		const activeFile = makeNoteFile('Projects/CurrentNote.md', 'CurrentNote');
		const linkedFile = makeNoteFile('Archive/LinkedSpec.md', 'LinkedSpec');
		linkedFile.stat = { ctime: 0, mtime: 100, size: 10 };
		const sameFolderFile = makeNoteFile('Projects/SprintPlan.md', 'SprintPlan');
		sameFolderFile.stat = { ctime: 0, mtime: 200, size: 10 };
		const mentionedFile = makeNoteFile('Refs/ObsidianSync.md', 'ObsidianSync');
		mentionedFile.stat = { ctime: 0, mtime: 50, size: 10 };
		const newestGeneral = makeNoteFile('Notes/LatestMeeting.md', 'LatestMeeting');
		newestGeneral.stat = { ctime: 0, mtime: 999_999, size: 10 };

		const fillerFiles: TFile[] = [];
		for (let i = 0; i < 60; i++) {
			const f = makeNoteFile(`Old/OldNote_${i}.md`, `OldNote_${i}`);
			f.stat = { ctime: 0, mtime: i + 1, size: 10 };
			fillerFiles.push(f);
		}

		// 뒤쪽에 배치된 관련/최신 노트들이 앞쪽 60개 더미 노트를 제치고 우선 포함되어야 함
		const allFiles = [...fillerFiles, newestGeneral, sameFolderFile, linkedFile, mentionedFile, activeFile];
		const mockApp = {
			vault: { getMarkdownFiles: () => allFiles },
			metadataCache: {
				resolvedLinks: {
					[activeFile.path]: { [linkedFile.path]: 1 },
				},
			},
		} as unknown as LuminaPlugin['app'];

		const titles = collectVaultNoteTitles(mockApp, activeFile, 5, {
			transcript: '오늘 회의에서는 ObsidianSync 이슈를 중점적으로 논의했습니다.',
		});

		expect(titles).toHaveLength(5);
		expect(titles[0]).toBe('ObsidianSync'); // 1순위: 전사문 언급
		expect(titles[1]).toBe('LinkedSpec');   // 2순위: 활성 노트 연결
		expect(titles[2]).toBe('SprintPlan');   // 3순위: 동일 폴더
		expect(titles[3]).toBe('LatestMeeting'); // 4순위: 최신 수정순
		expect(titles).not.toContain('CurrentNote');
	});

	it('countPotentialVaultWikiLinks는 기존 파일·새 노트·예외 상황에서 잠재 위키링크 수를 안전하게 계산한다', () => {
		const current = makeNoteFile('Notes/Current.md', 'Current');
		const targetA = makeNoteFile('Projects/Lumina.md', 'Lumina');
		const targetB = makeNoteFile('Topics/Obsidian.md', 'Obsidian');

		const mockApp = {
			vault: { getMarkdownFiles: () => [current, targetA, targetB] },
			metadataCache: {
				getFileCache: () => undefined,
			},
		} as unknown as LuminaPlugin['app'];

		expect(
			countPotentialVaultWikiLinks(
				mockApp,
				current,
				'오늘 Lumina와 Obsidian 연동 작업을 논의했습니다.',
			),
		).toBe(2);

		expect(
			countPotentialVaultWikiLinks(mockApp, null, 'Lumina 단독 언급'),
		).toBe(1);

		expect(countPotentialVaultWikiLinks(mockApp, null, '   ')).toBe(0);

		const brokenApp = {
			vault: {
				getMarkdownFiles: () => {
					throw new Error('vault error');
				},
			},
		} as unknown as LuminaPlugin['app'];
		expect(countPotentialVaultWikiLinks(brokenApp, null, 'Lumina')).toBe(0);
	});

	it('processTranscriptToNote는 custom 템플릿의 새 노트 프론트매터·기존 노트 스트립·미존재 clean 폴백을 처리한다', async () => {
		const tplFile = makeNoteFile('Templates/VoiceMeeting.md', 'VoiceMeeting');
		const activeFile = makeNoteFile('Notes/Existing.md', 'Existing');
		const tplContent = [
			'---',
			'category: voice-meeting',
			'recorded: {{date}}',
			'---',
			'# {{title}}',
			'{{audio}}',
			'## Summary',
			'{{summary}}',
		].join('\n');

		const chatSpy = vi.fn().mockResolvedValue({
			content: '# Meeting\n![[Attachments/Voice/a.m4a]]\n## Summary\n- 결정 완료',
		});
		vi.spyOn(llmProviders, 'createProvider').mockReturnValue({
			providerId: 'p1',
			chat: chatSpy,
		} as unknown as ReturnType<typeof llmProviders.createProvider>);

		const settings = JSON.parse(JSON.stringify(DEFAULT_SETTINGS)) as LuminaPlugin['settings'];
		settings.connections.providers = [
			{
				id: 'p1',
				type: 'openai',
				credential: 'sk-1',
				availableModels: ['gpt-4o-mini'],
				isVerified: true,
			},
		];

		const plugin = {
			settings,
			app: {
				vault: {
					getAbstractFileByPath: vi.fn((p: string) =>
						p === 'Templates/VoiceMeeting.md' ? tplFile : null,
					),
					read: vi.fn().mockResolvedValue(tplContent),
					getMarkdownFiles: () => [activeFile],
				},
				metadataCache: {},
			},
		} as unknown as LuminaPlugin;

		// 1) 새 노트(targetFile=null): 프론트매터 추출 + {{audio}} 중복 억제
		const newNoteOut = await processTranscriptToNote({
			plugin,
			prefs: {
				...DEFAULT_VOICE_PREFERENCES,
				autoWikiLink: false,
				customTemplatePath: 'Templates/VoiceMeeting.md',
			},
			templateId: 'custom',
			rawTranscript: '결정 완료',
			segments: [],
			targetFile: null,
			audioVaultPath: 'Attachments/Voice/a.m4a',
			allowFrontmatter: true,
		});

		expect(newNoteOut.effectiveTemplateId).toBe('custom');
		expect(newNoteOut.suppressAudioEmbed).toBe(true);
		expect(newNoteOut.frontmatter).toMatchObject({ category: 'voice-meeting' });
		expect(chatSpy).toHaveBeenCalledWith(
			expect.arrayContaining([
				expect.objectContaining({
					role: 'system',
					content: expect.stringContaining('Custom Vault Markdown Template'),
				}),
			]),
			expect.any(Object),
		);

		// 2) 기존 노트 삽입(targetFile!=null, allowFrontmatter=false): 프론트매터는 null
		const existingOut = await processTranscriptToNote({
			plugin,
			prefs: {
				...DEFAULT_VOICE_PREFERENCES,
				autoWikiLink: false,
				customTemplatePath: 'Templates/VoiceMeeting.md',
			},
			templateId: 'custom',
			rawTranscript: '기존 노트 삽입',
			segments: [],
			targetFile: activeFile,
			audioVaultPath: 'Attachments/Voice/a.m4a',
			allowFrontmatter: false,
		});
		expect(existingOut.effectiveTemplateId).toBe('custom');
		expect(existingOut.frontmatter).toBeNull();

		// 3) 커스텀 템플릿 미존재 시 clean 템플릿으로 안전 폴백
		const fallbackOut = await processTranscriptToNote({
			plugin,
			prefs: {
				...DEFAULT_VOICE_PREFERENCES,
				autoWikiLink: false,
				customTemplatePath: 'Templates/Missing.md',
			},
			templateId: 'custom',
			rawTranscript: '폴백 테스트',
			segments: [],
			targetFile: null,
		});
		expect(fallbackOut.effectiveTemplateId).toBe('clean');
		const lastCall = chatSpy.mock.calls[chatSpy.mock.calls.length - 1];
		const lastSystemMsg = lastCall?.[0]?.[0]?.content as string;
		expect(lastSystemMsg).toContain('Clean Smart Note');
	});

	it('verbatim 1차 reasoning: off, 최소 8192 토큰 보장, MAX_TOKENS 잘림 재시도 및 비표준 추론 태그 정제를 수행한다', async () => {
		const chatSpy = vi
			.fn()
			.mockResolvedValueOnce({
				content: '<|channel>thought hidden<channel|>Verbatim cleaned text.',
				finishReason: 'stop',
			})
			.mockResolvedValueOnce({
				content: '## Half meeting',
				finishReason: 'MAX_TOKENS',
			})
			.mockResolvedValueOnce({
				content: '&lt;think&gt;brief&lt;/think&gt;\n## Full meeting note',
				finishReason: 'stop',
			});
		vi.spyOn(llmProviders, 'createProvider').mockReturnValue({
			providerId: 'p1',
			chat: chatSpy,
		} as unknown as ReturnType<typeof llmProviders.createProvider>);

		const settings = JSON.parse(JSON.stringify(DEFAULT_SETTINGS)) as LuminaPlugin['settings'];
		settings.connections.providers = [
			{
				id: 'p1',
				type: 'google',
				credential: 'gk-1',
				availableModels: ['gemini-2.5-flash'],
				isVerified: true,
			},
		];
		settings.chat.maxOutputTokens = 2000;

		const plugin = {
			settings,
			app: {
				vault: { getMarkdownFiles: () => [] },
				metadataCache: {},
			},
		} as unknown as LuminaPlugin;

		const verbatimOut = await processTranscriptToNote({
			plugin,
			prefs: { ...DEFAULT_VOICE_PREFERENCES, autoWikiLink: false },
			templateId: 'verbatim',
			rawTranscript: '음 그대로 받아쓰기 테스트',
			segments: [],
			targetFile: null,
		});
		expect(chatSpy.mock.calls[0][1]).toMatchObject({
			maxOutputTokens: 8192,
			reasoning: { effort: 'off' },
		});
		expect(verbatimOut.formattedBody).toBe('Verbatim cleaned text.');

		const meetingOut = await processTranscriptToNote({
			plugin,
			prefs: { ...DEFAULT_VOICE_PREFERENCES, autoWikiLink: false },
			templateId: 'meeting',
			rawTranscript: '긴 회의록 테스트',
			segments: [],
			targetFile: null,
		});
		expect(chatSpy).toHaveBeenCalledTimes(3);
		expect(chatSpy.mock.calls[1][1].maxOutputTokens).toBe(8192);
		expect(chatSpy.mock.calls[1][1].reasoning).toBeUndefined();
		expect(chatSpy.mock.calls[2][1]).toMatchObject({
			maxOutputTokens: 8192,
			reasoning: { effort: 'off' },
		});
		expect(meetingOut.formattedBody).toBe('## Full meeting note');
		expect(meetingOut.usedLlm).toBe(true);
	});

	it('로컬 프로바이더(ollama) 사용 시 clean/meeting 템플릿도 1차 호출부터 reasoning: off를 적용한다', async () => {
		const chatSpy = vi.fn().mockResolvedValue({
			content: '## Clean local note',
			finishReason: 'stop',
		});
		vi.spyOn(llmProviders, 'createProvider').mockReturnValue({
			providerId: 'ollama-1',
			chat: chatSpy,
		} as unknown as ReturnType<typeof llmProviders.createProvider>);

		const settings = JSON.parse(JSON.stringify(DEFAULT_SETTINGS)) as LuminaPlugin['settings'];
		settings.connections.providers = [
			{
				id: 'ollama-1',
				type: 'ollama',
				baseUrl: 'http://localhost:11434',
				credential: '',
				availableModels: ['qwen4:35b-a3b'],
				isVerified: true,
			},
		];
		const plugin = {
			settings,
			app: {
				vault: { getMarkdownFiles: () => [] },
				metadataCache: {},
			},
		} as unknown as LuminaPlugin;

		const cleanOut = await processTranscriptToNote({
			plugin,
			prefs: { ...DEFAULT_VOICE_PREFERENCES, autoWikiLink: false },
			templateId: 'clean',
			rawTranscript: '깔끔 정리 테스트',
			segments: [],
			targetFile: null,
		});
		expect(chatSpy.mock.calls[0][1]).toMatchObject({
			reasoning: { effort: 'off' },
		});
		expect(cleanOut.formattedBody).toBe('## Clean local note');

		await processTranscriptToNote({
			plugin,
			prefs: { ...DEFAULT_VOICE_PREFERENCES, autoWikiLink: false },
			templateId: 'meeting',
			rawTranscript: '회의록 정리 테스트',
			segments: [],
			targetFile: null,
		});
		expect(chatSpy.mock.calls[1][1]).toMatchObject({
			reasoning: { effort: 'off' },
		});
	});

	it('titleOverride가 전달되면 targetFile이 null이어도 커스텀 템플릿 {{title}}과 <active_note_title>에 반영한다', async () => {
		const tplFile = makeNoteFile('Templates/TitleTest.md', 'TitleTest');
		const tplContent = [
			'---',
			'title: "{{title}}"',
			'---',
			'# {{title}}',
			'{{summary}}',
		].join('\n');

		const chatSpy = vi.fn().mockResolvedValue({
			content: '# 스튜디오 지정 제목\n- 내용',
		});
		vi.spyOn(llmProviders, 'createProvider').mockReturnValue({
			providerId: 'p1',
			chat: chatSpy,
		} as unknown as ReturnType<typeof llmProviders.createProvider>);

		const settings = JSON.parse(JSON.stringify(DEFAULT_SETTINGS)) as LuminaPlugin['settings'];
		settings.connections.providers = [
			{
				id: 'p1',
				type: 'openai',
				credential: 'sk-test',
				availableModels: ['gpt-4o-mini'],
				isVerified: true,
			},
		];

		const plugin = {
			settings,
			app: {
				vault: {
					configDir: '.obsidian',
					getMarkdownFiles: () => [tplFile],
					getAbstractFileByPath: vi.fn((p: string) => (p === tplFile.path ? tplFile : null)),
					read: vi.fn().mockResolvedValue(tplContent),
				},
				metadataCache: {},
			},
		} as unknown as LuminaPlugin;

		const out = await processTranscriptToNote({
			plugin,
			prefs: {
				...DEFAULT_VOICE_PREFERENCES,
				customTemplatePath: tplFile.path,
				autoWikiLink: false,
			},
			templateId: 'custom',
			rawTranscript: '제목 테스트 원문',
			segments: [],
			targetFile: null,
			titleOverride: '스튜디오 지정 제목',
			allowFrontmatter: true,
		});

		expect(out.frontmatter).toEqual({ title: '스튜디오 지정 제목' });
		const sentMessages = chatSpy.mock.calls[0][0] as Array<{ role: string; content: string }>;
		expect(sentMessages[0].content).toContain('# 스튜디오 지정 제목');
		expect(sentMessages[1].content).toContain('<active_note_title>스튜디오 지정 제목</active_note_title>');
	});
});
