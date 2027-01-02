import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { Platform, TFile, type App } from 'obsidian';
import { DEFAULT_SETTINGS } from '../../../core/settings/defaultSettings';
import type { LuminaSettings } from '../../../core/settings/settings.types';
import type LuminaPlugin from '../../../main';
import type { LLMProviderConfig } from '../../../shared/types/settings.types';
import {
	DEFAULT_VOICE_PREFERENCES,
	formatCustomVocabulary,
	getResolvedVoiceSttInfo,
	getSttCapableProviders,
	getVoiceEligibleLlmProviders,
	getVoicePreferences,
	getVoiceTemplateLabelKey,
	getVoiceTemplateOptions,
	isFreeVoiceTemplate,
	isVoiceCustomTemplatePath,
	LOCAL_WHISPER_LANGUAGE_PRESETS,
	normalizeWhisperLanguageCode,
	parseCustomVocabulary,
	resolveEffectiveLocalWhisperLanguage,
	resolveEffectiveVoicePreferences,
	resolveEffectiveVoiceTemplate,
	resolveSttLanguageForEngine,
	resolveVoiceStudioDraftTitle,
	resolveVoiceStudioExistingTargetPath,
	updateVoicePreferences,
} from '../voicePreferences';

function cloneSettings(): LuminaSettings {
	return JSON.parse(JSON.stringify(DEFAULT_SETTINGS)) as LuminaSettings;
}

describe('voicePreferences', () => {
	const origIsMobile = Platform.isMobile;

	beforeEach(() => {
		(Platform as { isMobile: boolean }).isMobile = false;
	});

	afterEach(() => {
		(Platform as { isMobile: boolean }).isMobile = origIsMobile;
		vi.restoreAllMocks();
	});

	it('settings.voiceNote가 미정의일 때 기본값을 반환하고 원본 settings를 오염시키지 않는다', () => {
		const settings = cloneSettings();
		expect(settings.voiceNote).toBeUndefined();

		const prefs = getVoicePreferences(settings);
		expect(prefs).toEqual(DEFAULT_VOICE_PREFERENCES);
		expect(prefs.localWhisperModel).toBe('Xenova/whisper-small');
		expect(prefs.localWhisperDevice).toBe('auto');
		expect(settings.voiceNote).toBeUndefined();

		// 이전 설정에 tiny/base가 저장되어 있어도 whisper-small 단일 모델, 미정의 장치는 auto로 정규화됨
		const legacySettings = cloneSettings();
		legacySettings.voiceNote = { localWhisperModel: 'Xenova/whisper-tiny' };
		expect(getVoicePreferences(legacySettings).localWhisperModel).toBe('Xenova/whisper-small');
		expect(getVoicePreferences(legacySettings).localWhisperDevice).toBe('auto');

		// localWhisperDevice='webgpu' 및 'wasm'은 보존
		const gpuSettings = cloneSettings();
		gpuSettings.voiceNote = { localWhisperDevice: 'webgpu' };
		expect(getVoicePreferences(gpuSettings).localWhisperDevice).toBe('webgpu');

		const wasmSettings = cloneSettings();
		wasmSettings.voiceNote = { localWhisperDevice: 'wasm' };
		expect(getVoicePreferences(wasmSettings).localWhisperDevice).toBe('wasm');

		prefs.customVocabulary.push('Lumina');
		expect(DEFAULT_VOICE_PREFERENCES.customVocabulary).toEqual([]);
	});

	it('updateVoicePreferences는 변경 시에만 settings.voiceNote를 생성해 저장한다', async () => {
		const settings = cloneSettings();
		const saveSettings = vi.fn().mockResolvedValue(undefined);
		const plugin = { settings, saveSettings } as unknown as LuminaPlugin;

		await updateVoicePreferences(plugin, {
			recordMode: 'live-insert',
			customVocabulary: ['Obsidian', 'Lumina'],
		});

		expect(settings.voiceNote).toEqual({
			recordMode: 'live-insert',
			customVocabulary: ['Obsidian', 'Lumina'],
		});
		expect(saveSettings).toHaveBeenCalledTimes(1);
	});

	it('parseCustomVocabulary와 formatCustomVocabulary는 중복과 공백을 정리한다', () => {
		const parsed = parseCustomVocabulary(' Lumina, obsidian\nLUMINA , , RAG ');
		expect(parsed).toEqual(['Lumina', 'obsidian', 'RAG']);
		expect(formatCustomVocabulary(parsed)).toBe('Lumina, obsidian, RAG');
	});

	it('getSttCapableProviders는 검증된 Groq/OpenAI/Google/Custom만 필터링한다', () => {
		const providers: LLMProviderConfig[] = [
			{ id: '1', type: 'anthropic', credential: 'sk-ant', availableModels: ['claude'], isVerified: true },
			{ id: '2', type: 'openai', credential: 'sk-oai', availableModels: ['gpt-4o'], isVerified: true },
			{ id: '3', type: 'groq', credential: 'gsk', availableModels: ['llama'], isVerified: true },
			{ id: '4', type: 'google', credential: '', availableModels: ['gemini'], isVerified: true },
			{ id: '5', type: 'custom', credential: '', baseUrl: 'http://localhost:8000', availableModels: ['whisper'], isVerified: true },
			{ id: '6', type: 'openai', credential: 'sk-unverified', availableModels: ['gpt-4o'], isVerified: false },
		];

		const capable = getSttCapableProviders(providers);
		expect(capable.map((p) => p.id)).toEqual(['2', '3', '5']);
	});

	it('getVoiceEligibleLlmProviders는 임베딩 전용 모델을 제외하고 모바일에서 CLI를 제외한다', () => {
		const providers: LLMProviderConfig[] = [
			{
				id: 'oai',
				type: 'openai',
				credential: 'sk',
				availableModels: ['text-embedding-3-small', 'gpt-4o-mini'],
				isVerified: true,
			},
			{
				id: 'cli',
				type: 'cli-claude-code',
				credential: '',
				availableModels: ['claude-sonnet'],
				isVerified: true,
			},
		];

		const desktop = getVoiceEligibleLlmProviders(providers);
		expect(desktop).toHaveLength(2);
		expect(desktop[0].availableModels).toEqual(['gpt-4o-mini']);

		(Platform as { isMobile: boolean }).isMobile = true;
		const mobile = getVoiceEligibleLlmProviders(providers);
		expect(mobile.map((p) => p.id)).toEqual(['oai']);
	});

	it('custom 템플릿과 customTemplatePath는 Pro 전용으로 게이트되고 무료 티어에서는 clean과 빈 문자열로 정제된다', () => {
		expect(isFreeVoiceTemplate('verbatim')).toBe(true);
		expect(isFreeVoiceTemplate('clean')).toBe(true);
		expect(isFreeVoiceTemplate('meeting')).toBe(false);
		expect(isFreeVoiceTemplate('custom')).toBe(false);

		expect(resolveEffectiveVoiceTemplate('custom', false)).toBe('clean');
		expect(resolveEffectiveVoiceTemplate('custom', true)).toBe('custom');

		const rawPrefs = {
			...DEFAULT_VOICE_PREFERENCES,
			defaultTemplate: 'custom' as const,
			customTemplatePath: 'Templates/Voice.md',
			autoWikiLink: true,
			customVocabulary: ['Lumina'],
		};
		expect(resolveEffectiveVoicePreferences(rawPrefs, false)).toMatchObject({
			defaultTemplate: 'clean',
			customTemplatePath: '',
			autoWikiLink: false,
			customVocabulary: [],
		});
		expect(resolveEffectiveVoicePreferences(rawPrefs, true)).toEqual(rawPrefs);
	});

	it('showRibbonIcon 기본값은 false이며 noteFolder 기본값과 병합을 지원한다', () => {
		expect(DEFAULT_VOICE_PREFERENCES.showRibbonIcon).toBe(false);
		expect(DEFAULT_VOICE_PREFERENCES.noteFolder).toBe('');
		const s = cloneSettings();
		s.voiceNote = { noteFolder: 'Inbox/Voice', showRibbonIcon: true };
		const prefs = getVoicePreferences(s);
		expect(prefs.noteFolder).toBe('Inbox/Voice');
		expect(prefs.showRibbonIcon).toBe(true);
	});

	it('getResolvedVoiceSttInfo는 예외나 인스턴스 생성 없이 현재 유효 STT 엔진을 반환한다', () => {
		const providers: LLMProviderConfig[] = [
			{ id: 'groq1', type: 'groq', credential: 'gsk', availableModels: ['llama'], isVerified: true },
		];
		expect(getResolvedVoiceSttInfo(providers, DEFAULT_VOICE_PREFERENCES)).toEqual({
			mode: 'provider',
			providerLabel: 'Groq',
			modelLabel: 'whisper-large-v3-turbo',
			isLocal: false,
		});

		const openaiProviders: LLMProviderConfig[] = [
			{ id: 'oai1', type: 'openai', credential: 'sk', availableModels: ['gpt-4o-mini'], isVerified: true },
		];
		expect(getResolvedVoiceSttInfo(openaiProviders, DEFAULT_VOICE_PREFERENCES)).toEqual({
			mode: 'provider',
			providerLabel: 'OpenAI',
			modelLabel: 'gpt-transcribe',
			isLocal: false,
		});

		// 클라우드 STT가 없을 때 데스크톱은 Local Whisper, 모바일은 null 반환
		expect(getResolvedVoiceSttInfo([], DEFAULT_VOICE_PREFERENCES)).toEqual({
			mode: 'local-whisper',
			providerLabel: 'Local Whisper',
			modelLabel: 'whisper-small',
			isLocal: true,
		});

		// Google 프로바이더에 TTS·이미지 모델이 앞서 있어도 일반 Flash 모델을 선택
		const googleOnly: LLMProviderConfig[] = [
			{
				id: 'g1',
				type: 'google',
				credential: 'AIza',
				availableModels: [
					'gemini-2.5-flash-preview-tts',
					'gemini-2.5-flash-image-preview',
					'gemini-2.5-flash',
				],
				isVerified: true,
			},
		];
		expect(getResolvedVoiceSttInfo(googleOnly, DEFAULT_VOICE_PREFERENCES)).toEqual({
			mode: 'provider',
			providerLabel: 'Google',
			modelLabel: 'gemini-2.5-flash',
			isLocal: false,
		});
		expect(getVoiceEligibleLlmProviders(googleOnly)[0].availableModels).toEqual([
			'gemini-2.5-flash',
		]);

		(Platform as { isMobile: boolean }).isMobile = true;
		expect(getResolvedVoiceSttInfo([], DEFAULT_VOICE_PREFERENCES)).toBeNull();
	});

	it('로컬 Whisper 전용 언어는 클라우드 STT(auto)와 분리되어 동작하고 유럽권 프리셋·ISO 코드 정규화를 지원한다', () => {
		expect(normalizeWhisperLanguageCode('KO-kr')).toBe('ko');
		expect(normalizeWhisperLanguageCode('auto')).toBe('');
		expect(normalizeWhisperLanguageCode('invalid!123')).toBe('');

		const presetCodes = LOCAL_WHISPER_LANGUAGE_PRESETS.map((p) => p.code);
		expect(presetCodes).toContain('nl');
		expect(presetCodes).toContain('pl');
		expect(presetCodes).toContain('sv');
		expect(presetCodes).toContain('ko');

		const localOnlyPrefs = {
			...DEFAULT_VOICE_PREFERENCES,
			language: 'ko',
			localWhisperLanguage: 'nl',
		};
		expect(resolveSttLanguageForEngine('stt-local-whisper', localOnlyPrefs, 'en')).toBe('nl');
		// 클라우드 STT는 레거시 language나 localWhisperLanguage와 무관하게 항상 auto 사용
		expect(resolveSttLanguageForEngine('stt-groq-g1', localOnlyPrefs, 'en')).toBe('auto');
		expect(resolveSttLanguageForEngine('stt-openai-o1', localOnlyPrefs, 'en')).toBe('auto');
		expect(resolveSttLanguageForEngine('stt-google-g1', localOnlyPrefs, 'en')).toBe('auto');

		// localWhisperLanguage 미지정 시 기존 수동 language > UI 언어 순으로 폴백
		expect(
			resolveEffectiveLocalWhisperLanguage(
				{ language: 'auto', localWhisperLanguage: '' },
				'ko',
			),
		).toBe('ko');
		expect(
			resolveEffectiveLocalWhisperLanguage(
				{ language: 'ja', localWhisperLanguage: '' },
				'en',
			),
		).toBe('ja');
	});

	it('getVoiceTemplateOptions와 getVoiceTemplateLabelKey는 등급별 잠금·라벨 스타일·순서를 일관되게 생성한다', () => {
		const freeShort = getVoiceTemplateOptions(false, { labelStyle: 'short' });
		expect(freeShort.map((opt) => opt.id)).toEqual([
			'verbatim',
			'clean',
			'daily-journal',
			'meeting',
			'custom',
		]);
		expect(freeShort.map((opt) => opt.locked)).toEqual([false, false, false, true, true]);
		expect(freeShort.find((opt) => opt.id === 'meeting')?.dropdownLabel).toMatch(/🔒 PRO$/);
		expect(freeShort.find((opt) => opt.id === 'custom')?.dropdownLabel).toMatch(/🔒 PRO$/);
		expect(freeShort.find((opt) => opt.id === 'clean')?.dropdownLabel).not.toContain('PRO');

		const proLong = getVoiceTemplateOptions(true, { labelStyle: 'long' });
		expect(proLong.every((opt) => !opt.locked)).toBe(true);
		expect(proLong.find((opt) => opt.id === 'meeting')?.dropdownLabel).not.toContain('PRO');
		expect(getVoiceTemplateLabelKey('meeting', 'short')).toBe('voiceNote.templates.meeting');
		expect(getVoiceTemplateLabelKey('meeting', 'long')).toBe(
			'voiceNote.settings.defaultTemplate.meeting',
		);
		expect(getVoiceTemplateLabelKey('daily-journal', 'long')).toBe(
			'voiceNote.settings.defaultTemplate.dailyJournal',
		);
		expect(getVoiceTemplateOptions(true, { translate: (key) => `[${key}]` })[0].label).toBe(
			'[voiceNote.templates.verbatim]',
		);
	});

	it('isVoiceCustomTemplatePath·resolveVoiceStudioExistingTargetPath·resolveVoiceStudioDraftTitle는 커스텀 템플릿 제외와 제목 계산을 일관되게 처리한다', () => {
		const tplPath = 'Templates/Voice.md';
		expect(isVoiceCustomTemplatePath('Templates//Voice.md', tplPath)).toBe(true);
		expect(isVoiceCustomTemplatePath('Notes/Other.md', tplPath)).toBe(false);
		expect(isVoiceCustomTemplatePath('', tplPath)).toBe(false);

		const stateWithTplTarget = {
			studioSaveMode: 'existing-note' as const,
			studioNoteTitle: 'My Title',
			studioTargetNotePath: tplPath,
			lastActiveMarkdownPath: 'Notes/Work.md',
		};
		// 기본 동작: 명시적 studioTargetNotePath 유지
		expect(resolveVoiceStudioExistingTargetPath(stateWithTplTarget, tplPath)).toBe(tplPath);
		// excludeCustomTemplateTarget: 커스텀 템플릿이면 안전한 lastActiveMarkdownPath로 폴백
		expect(
			resolveVoiceStudioExistingTargetPath(stateWithTplTarget, tplPath, {
				excludeCustomTemplateTarget: true,
			}),
		).toBe('Notes/Work.md');
		// studioTargetNotePath 미지정 시 커스텀 템플릿인 lastActiveMarkdownPath는 제외
		expect(
			resolveVoiceStudioExistingTargetPath(
				{
					studioTargetNotePath: null,
					lastActiveMarkdownPath: tplPath,
				},
				tplPath,
			),
		).toBeNull();

		const workFile = new TFile();
		workFile.path = 'Notes/Work.md';
		workFile.basename = 'Work';
		workFile.extension = 'md';
		const mockApp = {
			vault: {
				getAbstractFileByPath: (path: string) => (path === workFile.path ? workFile : null),
			},
		} as unknown as App;

		expect(
			resolveVoiceStudioDraftTitle(
				mockApp,
				{
					studioSaveMode: 'new-note',
					studioNoteTitle: '  Custom Note  ',
					studioTargetNotePath: null,
					lastActiveMarkdownPath: null,
				},
				tplPath,
			),
		).toBe('Custom Note');
		expect(
			resolveVoiceStudioDraftTitle(
				mockApp,
				{
					studioSaveMode: 'existing-note',
					studioNoteTitle: '',
					studioTargetNotePath: null,
					lastActiveMarkdownPath: workFile.path,
				},
				tplPath,
			),
		).toBe('Work');
		expect(
			resolveVoiceStudioDraftTitle(
				mockApp,
				{
					studioSaveMode: 'daily-note',
					studioNoteTitle: 'Ignored',
					studioTargetNotePath: workFile.path,
					lastActiveMarkdownPath: workFile.path,
				},
				tplPath,
			),
		).toBeUndefined();
	});
});
