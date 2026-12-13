import { describe, expect, it, vi } from 'vitest';
import { TFile, type App } from 'obsidian';
import {
	buildVoiceCustomTemplateVars,
	resolveVoiceCustomTemplate,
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
});
