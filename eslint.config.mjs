import js from '@eslint/js';
import globals from 'globals';
import tsPlugin from '@typescript-eslint/eslint-plugin';
import tsParser from '@typescript-eslint/parser';
import svelte from 'eslint-plugin-svelte';
import svelteConfig from './svelte.config.js';

// TypeScript / Svelte 공통 기본 린트 규칙 (타입체크 기반 규칙 제외)
const sharedTsRules = {
	...js.configs.recommended.rules,
	...tsPlugin.configs['eslint-recommended'].overrides[0].rules,
	...tsPlugin.configs.recommended.rules,

	// 기존 .eslintrc 규칙 유지
	'no-unused-vars': 'off',
	'@typescript-eslint/no-unused-vars': ['error', { args: 'none', ignoreRestSiblings: true, varsIgnorePattern: '^_' }],
	'@typescript-eslint/ban-ts-comment': 'off',
	'no-prototype-builtins': 'off',
	'@typescript-eslint/no-empty-function': 'off',
	'curly': ['error', 'multi-line'],
	'prefer-const': ['error', { destructuring: 'all' }],
	'no-var': 'error',
	'eqeqeq': ['error', 'always', { null: 'ignore' }],
	'no-console': ['warn', { allow: ['warn', 'error'] }],
	'@typescript-eslint/explicit-function-return-type': 'off',
	'@typescript-eslint/no-explicit-any': 'warn',
	'@typescript-eslint/no-non-null-assertion': 'warn',

	// ESLint 10 신규 recommended 규칙 조정 (기존 프로덕션 동작 유지)
	'preserve-caught-error': 'off',
	'no-useless-assignment': 'warn',
};

export default [
	// 빌드 산출물, 의존성, 테스트 목 디렉토리 제외
	{
		ignores: [
			'node_modules/**',
			'coverage/**',
			'build/**',
			'main.js',
			'embedding.worker.js',
			'ort-wasm-*.mjs',
			'src/core/mocks/**',
		],
	},
	// Svelte 파서 및 플러그인 기본 설정
	...svelte.configs['flat/base'],
	// TypeScript 소스 파일 기본 린트 규칙 (타입체크 기반 규칙 제외)
	{
		files: ['src/**/*.ts'],
		languageOptions: {
			parser: tsParser,
			parserOptions: {
				sourceType: 'module',
			},
			globals: {
				...globals.browser,
				...globals.node,
			},
		},
		plugins: {
			'@typescript-eslint': tsPlugin,
		},
		rules: sharedTsRules,
	},
	// Svelte 컴포넌트 린트 규칙 (TypeScript 스크립트 블록 포함)
	{
		files: ['src/**/*.svelte'],
		languageOptions: {
			parserOptions: {
				parser: tsParser,
				extraFileExtensions: ['.svelte'],
				svelteConfig,
			},
			globals: {
				...globals.browser,
				...globals.node,
			},
		},
		plugins: {
			'@typescript-eslint': tsPlugin,
		},
		rules: {
			...sharedTsRules,
			// Svelte 5 $props() / $derived()는 let 선언이 필요하므로 prefer-const 오탐 비활성화
			'prefer-const': 'off',
		},
	},
	// 테스트 파일 완화 규칙
	{
		files: ['src/**/*.test.ts', 'src/**/__tests__/**/*.ts'],
		rules: {
			'@typescript-eslint/no-explicit-any': 'off',
			'@typescript-eslint/no-non-null-assertion': 'off',
			'@typescript-eslint/no-this-alias': 'off',
		},
	},
];
