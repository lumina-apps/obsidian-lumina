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
	'no-console': ['error', { allow: ['warn', 'error'] }],
	'@typescript-eslint/explicit-function-return-type': 'off',
	'@typescript-eslint/no-explicit-any': 'error',
	'@typescript-eslint/no-non-null-assertion': 'warn',

	// Obsidian 가이드라인 금지 API 차단
	'no-eval': 'error',
	'no-new-func': 'error',
	'no-restricted-properties': [
		'error',
		{
			property: 'innerHTML',
			message: 'Obsidian 가이드라인에 따라 innerHTML 대신 createEl/createDiv/setIcon을 사용하세요.',
		},
		{
			property: 'outerHTML',
			message: 'Obsidian 가이드라인에 따라 outerHTML 대신 createEl/createDiv/setIcon을 사용하세요.',
		},
	],

	// ESLint 10 신규 recommended 규칙 조정 (기존 프로덕션 동작 유지)
	'preserve-caught-error': 'off',
	'no-useless-assignment': 'warn',
};

// Svelte 5에서 금지되는 구문 관련 import 규칙 (flat config 덮어쓰기 방지용 재사용 상수)
const svelteRestrictedImportPaths = [
	{
		name: 'svelte',
		importNames: ['createEventDispatcher'],
		message: 'Svelte 5에서는 createEventDispatcher 대신 콜백 props를 사용하세요.',
	},
];

// shared 레이어에서 상위 레이어(core, features)로의 역방향 import 차단 패턴
const sharedLayerImportPatterns = [
	{
		group: [
			'../core', '../core/*',
			'../../core', '../../core/*',
			'../../../core', '../../../core/*',
			'../../../../core', '../../../../core/*',
			'../features', '../features/*',
			'../../features', '../../features/*',
			'../../../features', '../../../features/*',
			'../../../../features', '../../../../features/*',
		],
		message: 'shared 레이어에서는 core/ 또는 features/ 레이어를 import할 수 없습니다.',
	},
];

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
			'src/core/worker/workerCode.ts',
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
			// 정적 SVG 상수 외 임의 HTML 렌더링 차단 (신뢰할 수 있는 상수는 인라인 예외 주석으로 명시)
			'svelte/no-at-html-tags': 'error',
			'no-restricted-imports': ['error', { paths: svelteRestrictedImportPaths }],
			'no-restricted-syntax': [
				'error',
				{
					selector: 'ExportNamedDeclaration > VariableDeclaration[kind="let"]',
					message: 'Svelte 5에서는 export let 대신 $props()를 사용하세요.',
				},
				{
					selector: 'SvelteReactiveStatement',
					message: 'Svelte 5에서는 $: 대신 $derived() 또는 $effect()를 사용하세요.',
				},
				{
					selector: 'SvelteDirective[kind="EventHandler"]',
					message: 'Svelte 5에서는 on:event 대신 onevent 속성을 사용하세요.',
				},
			],
		},
	},
	// shared 레이어 역방향 import 차단
	{
		files: ['src/shared/**/*.ts'],
		rules: {
			'no-restricted-imports': ['error', { patterns: sharedLayerImportPatterns }],
		},
	},
	{
		files: ['src/shared/**/*.svelte'],
		rules: {
			'no-restricted-imports': [
				'error',
				{
					paths: svelteRestrictedImportPaths,
					patterns: sharedLayerImportPatterns,
				},
			],
		},
	},
	// 테스트 파일 완화 규칙
	{
		files: ['src/**/*.test.ts', 'src/**/__tests__/**/*.ts'],
		rules: {
			'@typescript-eslint/no-explicit-any': 'off',
			'@typescript-eslint/no-non-null-assertion': 'off',
			'@typescript-eslint/no-this-alias': 'off',
			'no-restricted-properties': 'off',
		},
	},
];
