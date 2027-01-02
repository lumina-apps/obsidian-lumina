import { defineConfig } from 'vitest/config';
import { svelte } from '@sveltejs/vite-plugin-svelte';
import { resolve } from 'path';

export default defineConfig({
	plugins: [svelte()],
	define: {
		__LUMINA_POLAR_SANDBOX__: false,
		__LUMINA_POLAR_SANDBOX_ORG_ID__: JSON.stringify(''),
		__LUMINA_POLAR_SANDBOX_CHECKOUT_URL__: JSON.stringify(''),
		__LUMINA_POLAR_SANDBOX_PORTAL_URL__: JSON.stringify(''),
	},
	resolve: {
		conditions: ['browser', 'development', 'import'],
		alias: {
			ajv: resolve(__dirname, 'src/core/mocks/ajv.js'),
			'ajv-formats': resolve(__dirname, 'src/core/mocks/ajv-formats.js'),
			underscore: resolve(__dirname, 'src/core/mocks/underscore.js'),
			obsidian: resolve(__dirname, 'src/core/mocks/obsidian.js'),
		},
		extensions: ['.svelte.ts', '.ts', '.js', '.svelte'],
	},
	test: {
		environment: 'jsdom',
		setupFiles: ['./vitest.setup.ts'],
		include: ['src/**/*.test.ts', 'src/**/*.spec.ts'],
		restoreMocks: true,
		coverage: {
			provider: 'v8',
			include: ['src/**/*.{ts,svelte}'],
			exclude: [
				'src/**/*.test.ts',
				'src/**/*.spec.ts',
				'src/core/mocks/**',
				'src/core/worker/workerCode.ts',
				'src/**/*.d.ts',
			],
			thresholds: {
				lines: 76,
				statements: 73.5,
				functions: 68,
				branches: 65.5,
			},
		},
	},
});