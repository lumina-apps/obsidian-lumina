import { describe, expect, it, vi } from 'vitest';
import { TFile, type App } from 'obsidian';
import {
	buildStarterVoiceTemplateMarkdown,
	buildVoiceCustomTemplateVars,
	createStarterVoiceTemplateFile,
	DEFERRED_AUDIO_EMBED_PLACEHOLDER,
	resolveVoiceCustomTemplate,
	resolveVoiceTemplatePreviewModel,
	validateVoiceCustomTemplatePath,
	VOICE_CUSTOM_TEMPLATE_VARIABLE_SPECS,
} from '../llm/voiceCustomTemplate';

function makeAppWithTemplate(path: string, content: string): App {
	const tplFile = new TFile();
	tplFile.path = path;
	tplFile.extension = 'md';
	return {
		vault: {
			getAbstractFileByPath: vi.fn((p: string) => (p === path ? tplFile : null)),
			read: vi.fn().mockResolvedValue(content),
		},
	} as unknown as App;
}

describe('voiceCustomTemplate', () => {
	it('buildVoiceCustomTemplateVars는 날짜·시간·길이·오디오·타임라인·사용자 메모 변수를 정확히 조립한다', () => {
		const vars = buildVoiceCustomTemplateVars({
			title: '주간 스프린트',
			rawTranscript: '첫 번째 문장 둘째 문장',
			segments: [
				{ startSec: 0, endSec: 4, text: '첫 번째 문장' },
				{ startSec: 65, endSec: 72, text: '둘째 문장' },
			],
			audioVaultPath: 'Attachments/Voice/sprint.m4a',
			userMemoDiff: '- 일정 확인 필요',
			now: new Date(2026, 11, 13, 9, 5),
		});

		expect(vars.title).toBe('주간 스프린트');
		expect(vars.date).toBe('2026-12-13');
		expect(vars.time).toBe('09:05');
		expect(vars.duration).toBe('01:12');
		expect(vars.audio).toBe('![[Attachments/Voice/sprint.m4a]]');
		expect(vars.timeline).toContain('- **[00:00](#lumina-ts=0)** 첫 번째 문장');
		expect(vars.timeline).toContain('- **[01:05](#lumina-ts=65)** 둘째 문장');
		expect(vars.user_notes).toBe('- 일정 확인 필요');
	});

	it('resolveVoiceCustomTemplate는 {{summary}}를 보존하고 {{audio}}/{{transcript}} 중복 억제 플래그를 계산한다', async () => {
		const tpl = [
			'---',
			'date: {{date}}',
			'duration: {{duration}}',
			'---',
			'# {{title}}',
			'{{audio}}',
			'## Summary',
			'{{summary}}',
			'## Transcript',
			'{{transcript}}',
		].join('\n');

		const app = makeAppWithTemplate('Templates/Voice.md', tpl);

		// 1) 새 노트 생성(includeFrontmatter: true): 프론트매터 포함 + 오디오/원문 중복 억제
		const forNewNote = await resolveVoiceCustomTemplate({
			app,
			templatePath: 'Templates/Voice.md',
			title: '디자인 리뷰',
			rawTranscript: '버튼 간격 조정 필요',
			segments: [{ startSec: 0, endSec: 30, text: '버튼 간격 조정 필요' }],
			audioVaultPath: 'Attachments/Voice/review.m4a',
			includeFrontmatter: true,
			now: new Date(2026, 11, 13, 14, 20),
		});

		expect(forNewNote.found).toBe(true);
		if (forNewNote.found) {
			expect(forNewNote.suppressAudioEmbed).toBe(true);
			expect(forNewNote.suppressRawTranscript).toBe(true);
			expect(forNewNote.frontmatter).toEqual({
				date: '2026-12-13',
				duration: '00:30',
			});
			expect(forNewNote.promptInstruction).toContain('![[Attachments/Voice/review.m4a]]');
			expect(forNewNote.promptInstruction).toContain('{{summary}}');
			expect(forNewNote.promptInstruction).toContain('버튼 간격 조정 필요');
			expect(forNewNote.promptInstruction).not.toContain('duration: 00:30');
		}

		// 2) 기존 노트 삽입(includeFrontmatter: false): 프론트매터는 null
		const forExistingNote = await resolveVoiceCustomTemplate({
			app,
			templatePath: 'Templates/Voice.md',
			title: '기존 노트',
			rawTranscript: '원문',
			segments: [],
			audioVaultPath: null,
			includeFrontmatter: false,
		});
		expect(forExistingNote.found).toBe(true);
		if (forExistingNote.found) {
			expect(forExistingNote.frontmatter).toBeNull();
		}

		// 3) 미설정 또는 파일 미존재 시 found: false
		expect(
			await resolveVoiceCustomTemplate({
				app,
				templatePath: '',
				title: '',
				rawTranscript: 'x',
				segments: [],
				audioVaultPath: null,
				includeFrontmatter: true,
			}),
		).toEqual({ found: false });

		expect(
			await resolveVoiceCustomTemplate({
				app,
				templatePath: 'Templates/NotFound.md',
				title: '',
				rawTranscript: 'x',
				segments: [],
				audioVaultPath: null,
				includeFrontmatter: true,
			}),
		).toEqual({ found: false });
	});

	it('validateVoiceCustomTemplatePath는 빈 경로·비마크다운·상위이동·민감경로·미존재·정상 파일을 구분한다', () => {
		const validFile = new TFile();
		validFile.path = 'Templates/VoiceNote/Custom.md';
		validFile.extension = 'md';
		const app = {
			vault: {
				configDir: '.obsidian',
				getAbstractFileByPath: vi.fn((p: string) =>
					p === 'Templates/VoiceNote/Custom.md' ? validFile : null,
				),
			},
		} as unknown as App;

		expect(validateVoiceCustomTemplatePath(app, '   ')).toEqual({
			ok: false,
			reason: 'empty-path',
			normalizedPath: '',
		});
		expect(validateVoiceCustomTemplatePath(app, 'Templates/Voice.txt').ok).toBe(false);
		expect(validateVoiceCustomTemplatePath(app, '../secret.md')).toMatchObject({
			ok: false,
			reason: 'invalid-path',
		});
		expect(validateVoiceCustomTemplatePath(app, '.obsidian/plugins/lumina/a.md')).toMatchObject({
			ok: false,
			reason: 'invalid-path',
		});
		expect(validateVoiceCustomTemplatePath(app, 'Templates/Missing.md')).toEqual({
			ok: false,
			reason: 'not-found',
			normalizedPath: 'Templates/Missing.md',
		});
		expect(validateVoiceCustomTemplatePath(app, 'Templates/VoiceNote/Custom.md')).toEqual({
			ok: true,
			normalizedPath: 'Templates/VoiceNote/Custom.md',
		});
	});

	it('createStarterVoiceTemplateFile은 경로 충돌 시 _2 접미사로 안전하게 스타터 파일을 생성한다', async () => {
		const existing = new TFile();
		existing.path = 'Templates/VoiceNote/Lumina Voice Template.md';
		existing.extension = 'md';

		const createdFiles = new Map<string, string>();
		const createMock = vi.fn(async (filePath: string, content: string) => {
			createdFiles.set(filePath, content);
			const f = new TFile();
			f.path = filePath;
			f.extension = 'md';
			return f;
		});
		const createFolderMock = vi.fn().mockResolvedValue(undefined);
		const app = {
			vault: {
				configDir: '.obsidian',
				getAbstractFileByPath: vi.fn((p: string) =>
					p === existing.path ? existing : null,
				),
				create: createMock,
				createFolder: createFolderMock,
			},
		} as unknown as App;

		const file = await createStarterVoiceTemplateFile(app);
		expect(file.path).toBe('Templates/VoiceNote/Lumina Voice Template_2.md');
		expect(createMock).toHaveBeenCalledTimes(1);
		const written = createdFiles.get(file.path) ?? '';
		expect(written).toContain('{{audio}}');
		expect(written).toContain('{{summary}}');
		expect(written).toContain('{{timeline}}');
		expect(VOICE_CUSTOM_TEMPLATE_VARIABLE_SPECS).toHaveLength(9);
		expect(buildStarterVoiceTemplateMarkdown()).toContain('tags:');
	});

	it('resolveVoiceTemplatePreviewModel은 Pro에서 실제 파일을 로드·파싱하고 무료 티어에서는 볼트 파일을 읽지 않는다', async () => {
		const tpl = [
			'---',
			'title: "{{title}}"',
			'tags:',
			'  - voice-custom',
			'---',
			'{{audio}}',
			'## Summary',
			'{{summary}}',
			'## Raw',
			'{{timeline}}',
		].join('\n');
		const app = makeAppWithTemplate('Templates/VoiceNote/My.md', tpl);

		// Pro: 실제 볼트 파일 로드 + 프론트매터 칩 + 중복 억제 플래그 계산
		const proModel = await resolveVoiceTemplatePreviewModel(app, {
			templateId: 'custom',
			isPro: true,
			customTemplatePath: 'Templates/VoiceNote/My.md',
		});
		expect(proModel.isCustomVaultFile).toBe(true);
		expect(proModel.customFilePath).toBe('Templates/VoiceNote/My.md');
		expect(proModel.rawTemplateText).toBe(tpl);
		expect(proModel.suppressAudioEmbed).toBe(true);
		expect(proModel.suppressRawTranscript).toBe(true);
		expect(proModel.frontmatterChips).toContain('tags: #voice-custom');
		// 미리보기 본문에는 존재하지 않는 가상 오디오 임베드(![[...]]) 대신 안전한 인라인 코드 자리표시자가 들어가야 한다
		expect(proModel.markdownBody).not.toContain('![[Attachments/Voice/recording_sample.m4a]]');
		expect(proModel.markdownBody).not.toMatch(/!\[\[[^\]]+\.m4a\]\]/);
		expect(proModel.markdownBody).toContain('`🎙️ ');

		// Free: 볼트 파일 읽기 없이 스타터 예시 반환
		const readSpy = app.vault.read as ReturnType<typeof vi.fn>;
		readSpy.mockClear();
		const freeModel = await resolveVoiceTemplatePreviewModel(app, {
			templateId: 'custom',
			isPro: false,
			customTemplatePath: 'Templates/VoiceNote/My.md',
		});
		expect(freeModel.isCustomVaultFile).toBe(false);
		expect(freeModel.rawTemplateText).toContain('{{summary}}');
		expect(readSpy).not.toHaveBeenCalled();
	});

	it('deferAudioEmbed=true이고 audioVaultPath=null이면 본문에만 플레이스홀더를 주입하고 프론트매터는 오염시키지 않는다', async () => {
		const tpl = [
			'---',
			'title: "{{title}}"',
			'audio: "{{audio}}"',
			'---',
			'{{audio}}',
			'## Summary',
			'{{summary}}',
		].join('\n');
		const app = makeAppWithTemplate('Templates/Deferred.md', tpl);

		const deferred = await resolveVoiceCustomTemplate({
			app,
			templatePath: 'Templates/Deferred.md',
			title: '지연 오디오 테스트',
			rawTranscript: '본문 테스트',
			segments: [],
			audioVaultPath: null,
			includeFrontmatter: true,
			deferAudioEmbed: true,
		});
		expect(deferred.found).toBe(true);
		if (deferred.found) {
			expect(deferred.suppressAudioEmbed).toBe(true);
			expect(deferred.frontmatter).toEqual({
				title: '지연 오디오 테스트',
				audio: '',
			});
			expect(deferred.promptInstruction).toContain(DEFERRED_AUDIO_EMBED_PLACEHOLDER);
			expect(deferred.promptInstruction).toContain('keep that token verbatim');
		}

		// 기본값(deferAudioEmbed 미지정)은 기존 동작 유지: 플레이스홀더 미주입
		const normal = await resolveVoiceCustomTemplate({
			app,
			templatePath: 'Templates/Deferred.md',
			title: '기본 테스트',
			rawTranscript: '본문 테스트',
			segments: [],
			audioVaultPath: null,
			includeFrontmatter: true,
		});
		expect(normal.found).toBe(true);
		if (normal.found) {
			const templateBodyPart = normal.promptInstruction.split('--- USER TEMPLATE START ---')[1] ?? '';
			expect(templateBodyPart).not.toContain(DEFERRED_AUDIO_EMBED_PLACEHOLDER);
		}
	});
});
