import { describe, it, expect } from 'vitest';
import {
	cleanMatchedUrl,
	extractFirstHttpUrl,
	extractUrlFromLineAtCursor,
	validateCaptureUriUrl,
	buildCaptureUriTemplate,
	buildCaptureBookmarklet,
} from './captureUriUtils';

describe('captureUriUtils', () => {
	describe('cleanMatchedUrl', () => {
		it('URL 끝의 구두점을 제거한다', () => {
			expect(cleanMatchedUrl('https://example.com/article.')).toBe('https://example.com/article');
			expect(cleanMatchedUrl('https://youtu.be/abc123,')).toBe('https://youtu.be/abc123');
			expect(cleanMatchedUrl('https://example.com/?a=1&b=2!?')).toBe('https://example.com/?a=1&b=2');
		});
	});

	describe('extractFirstHttpUrl / extractUrlFromLineAtCursor', () => {
		it('텍스트에서 첫 HTTP(S) URL을 추출한다', () => {
			expect(extractFirstHttpUrl('Watch https://youtu.be/dQw4w9WgXcQ. thanks')).toBe(
				'https://youtu.be/dQw4w9WgXcQ',
			);
			expect(extractFirstHttpUrl('No links here')).toBeNull();
			expect(extractFirstHttpUrl('')).toBeNull();
		});

		it('커서가 위치한 URL을 우선 반환하고 없으면 첫 URL을 반환한다', () => {
			const line = 'First https://one.example/a and second https://two.example/b.';
			expect(extractUrlFromLineAtCursor(line, 45)).toBe('https://two.example/b');
			expect(extractUrlFromLineAtCursor(line, 2)).toBe('https://one.example/a');
			expect(extractUrlFromLineAtCursor('Plain markdown text', 5)).toBeNull();
		});
	});

	describe('validateCaptureUriUrl', () => {
		it('http 및 https URL만 허용하고 정규화된 문자열을 반환한다', () => {
			expect(validateCaptureUriUrl('  https://www.youtube.com/watch?v=123  ')).toBe(
				'https://www.youtube.com/watch?v=123',
			);
			expect(validateCaptureUriUrl('http://example.com/post')).toBe('http://example.com/post');
		});

		it('위험하거나 지원되지 않는 스킴과 빈 입력은 null로 차단한다', () => {
			expect(validateCaptureUriUrl('javascript:alert(1)')).toBeNull();
			expect(validateCaptureUriUrl('file:///etc/passwd')).toBeNull();
			expect(validateCaptureUriUrl('obsidian://open?vault=test')).toBeNull();
			expect(validateCaptureUriUrl('data:text/html,<script>1</script>')).toBeNull();
			expect(validateCaptureUriUrl('not a url')).toBeNull();
			expect(validateCaptureUriUrl('')).toBeNull();
			expect(validateCaptureUriUrl(null)).toBeNull();
		});
	});

	describe('buildCaptureUriTemplate / buildCaptureBookmarklet', () => {
		it('볼트명이 있으면 URL 인코딩된 vault 쿼리를 포함한다', () => {
			expect(buildCaptureUriTemplate('My Vault')).toBe(
				'obsidian://lumina-capture?vault=My%20Vault&url=',
			);
			expect(buildCaptureUriTemplate('')).toBe('obsidian://lumina-capture?url=');
			expect(buildCaptureUriTemplate(undefined)).toBe('obsidian://lumina-capture?url=');
		});

		it('북마클릿 코드에 볼트 기반 URI 접두사와 encodeURIComponent가 포함된다', () => {
			const code = buildCaptureBookmarklet('Research Vault');
			expect(code.startsWith('javascript:')).toBe(true);
			expect(code).toContain('obsidian://lumina-capture?vault=Research%20Vault&url=');
			expect(code).toContain('encodeURIComponent(u)');
		});
	});
});
