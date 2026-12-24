import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import path from 'path';

const ROOT = path.resolve(__dirname, '../..');

/**
 * 다크 배경 전용 고명도 텍스트 색상이 라이트 모드(theme-light) 오버라이드 없이
 * 단독으로 노출되어 가독성을 해치는 회귀를 방지하는 정적 가드 테스트.
 */
describe('Light/Dark theme contrast regression guard', () => {
	const DARK_ONLY_LIGHT_HEXES = ['#facc15', '#4ade80', '#818cf8', '#f87171', '#c084fc'];

	it('DebugLogEntry.svelte의 다크 전용 배지/에러 색상에 theme-light 고대비 오버라이드가 모두 존재한다', () => {
		const content = readFileSync(
			path.join(ROOT, 'src/features/debug/ui/DebugLogEntry.svelte'),
			'utf8',
		);

		for (const hex of DARK_ONLY_LIGHT_HEXES) {
			expect(content).toContain(hex);
		}

		expect(content).toContain(':global(body.theme-light) .lumina-debug__entry-type--llm-request');
		expect(content).toContain(':global(body.theme-light) .lumina-debug__entry-type--llm-response');
		expect(content).toContain(':global(body.theme-light) .lumina-debug__entry-type--rag');
		expect(content).toContain(':global(body.theme-light) .lumina-debug__entry-type--error');
		expect(content).toContain(':global(body.theme-light) .lumina-debug__entry-type--mcp');
		expect(content).toContain(':global(body.theme-light) .lumina-debug__entry-summary--error');
	});

	it('styles.css의 배지 및 디버그 텍스트 색상에 body.theme-light 고대비 오버라이드가 정의되어 있다', () => {
		const css = readFileSync(path.join(ROOT, 'src/styles/base.css'), 'utf8');

		expect(css).toContain('body.theme-light .lumina-settings__nav-badge');
		expect(css).toContain('body.theme-light .lumina-debug__pre--error');
		expect(css).toContain('body.theme-light .lumina-debug__message-role--user');
		expect(css).toContain('body.theme-light .lumina-debug__message-role--assistant');
		expect(css).toContain('body.theme-light .lumina-debug__rag-score');
		expect(css).toContain('body.theme-light .lumina-debug__error-text');
	});
});
