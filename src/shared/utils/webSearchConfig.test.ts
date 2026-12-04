import { describe, it, expect } from 'vitest';
import { isValidHttpUrl, isWebSearchProviderConfigured } from './webSearchConfig';

describe('isValidHttpUrl', () => {
	it('http:// 및 https:// URL만 허용한다', () => {
		expect(isValidHttpUrl('http://localhost:8080')).toBe(true);
		expect(isValidHttpUrl('  https://search.example.com/path  ')).toBe(true);
		expect(isValidHttpUrl('')).toBe(false);
		expect(isValidHttpUrl('   ')).toBe(false);
		expect(isValidHttpUrl('ftp://example.com')).toBe(false);
		expect(isValidHttpUrl('javascript:alert(1)')).toBe(false);
		expect(isValidHttpUrl('file:///etc/passwd')).toBe(false);
		expect(isValidHttpUrl('not-a-url')).toBe(false);
	});
});

describe('isWebSearchProviderConfigured', () => {
	it('config가 없으면 false', () => {
		expect(isWebSearchProviderConfigured(undefined)).toBe(false);
	});

	it('API 키 기반 provider는 공백이 아닌 키가 필요하다', () => {
		expect(isWebSearchProviderConfigured({ type: 'tavily', apiKey: 'k' })).toBe(true);
		expect(isWebSearchProviderConfigured({ type: 'perplexity', apiKey: 'k' })).toBe(true);
		expect(isWebSearchProviderConfigured({ type: 'serper', apiKey: 'k' })).toBe(true);
		expect(isWebSearchProviderConfigured({ type: 'brave', apiKey: '' })).toBe(false);
		expect(isWebSearchProviderConfigured({ type: 'perplexity', apiKey: '' })).toBe(false);
		expect(isWebSearchProviderConfigured({ type: 'serper', apiKey: ' ' })).toBe(false);
		expect(isWebSearchProviderConfigured({ type: 'exa', apiKey: '   ' })).toBe(false);
		expect(isWebSearchProviderConfigured({ type: 'serpapi' })).toBe(false);
	});

	it('searxng은 유효한 http(s) baseUrl이 필요하다', () => {
		expect(isWebSearchProviderConfigured({ type: 'searxng', baseUrl: 'http://localhost:8080' })).toBe(true);
		expect(isWebSearchProviderConfigured({ type: 'searxng', baseUrl: 'https://searx.example.com' })).toBe(true);
		expect(isWebSearchProviderConfigured({ type: 'searxng', baseUrl: ' ' })).toBe(false);
		expect(isWebSearchProviderConfigured({ type: 'searxng', baseUrl: 'ftp://localhost:8080' })).toBe(false);
		expect(isWebSearchProviderConfigured({ type: 'searxng', baseUrl: 'javascript:alert(1)' })).toBe(false);
		expect(isWebSearchProviderConfigured({ type: 'searxng', baseUrl: 'localhost:8080' })).toBe(false);
	});

	it('google은 API 키와 CX가 모두 필요하다', () => {
		expect(isWebSearchProviderConfigured({ type: 'google', apiKey: 'k', googleSearchEngineId: 'cx' })).toBe(true);
		expect(isWebSearchProviderConfigured({ type: 'google', apiKey: 'k', googleSearchEngineId: '' })).toBe(false);
		expect(isWebSearchProviderConfigured({ type: 'google', apiKey: '', googleSearchEngineId: 'cx' })).toBe(false);
	});
});
