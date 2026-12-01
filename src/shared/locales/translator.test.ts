import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { App } from 'obsidian';
import type { LLMProviderConfig } from '../types/settings.types';
import {
	loadSystemLocaleCache,
	deleteSystemLocaleCache,
	translatePluginLocales,
} from './translator';
import * as helpers from './helpers';

function createMockApp(initialFiles: Record<string, string> = {}) {
	const files = new Map<string, string>(Object.entries(initialFiles));
	const dirs = new Set<string>();

	const adapter = {
		exists: vi.fn(async (p: string) => files.has(p) || dirs.has(p)),
		read: vi.fn(async (p: string) => {
			const v = files.get(p);
			if (v === undefined) throw new Error('ENOENT');
			return v;
		}),
		write: vi.fn(async (p: string, data: string) => {
			files.set(p, data);
		}),
		mkdir: vi.fn(async (p: string) => {
			dirs.add(p);
		}),
		remove: vi.fn(async (p: string) => {
			files.delete(p);
		}),
	};

	const app = {
		vault: {
			configDir: '.obsidian',
			adapter,
		},
	} as unknown as App;

	return { app, adapter, files };
}

describe('translator', () => {
	beforeEach(() => {
		vi.clearAllMocks();
	});

	afterEach(() => {
		vi.restoreAllMocks();
	});

	describe('loadSystemLocaleCache', () => {
		it('캐시 파일이 존재하면 파싱해 동적 로케일로 등록하고 true를 반환한다', async () => {
			const addSpy = vi.spyOn(helpers, 'addDynamicLocale');
			const { app } = createMockApp({
				'.obsidian/plugins/lumina/locales/system.json': JSON.stringify({ common: { save: '저장됨' } }),
			});

			const loaded = await loadSystemLocaleCache(app);
			expect(loaded).toBe(true);
			expect(addSpy).toHaveBeenCalledWith('system', { common: { save: '저장됨' } });
		});

		it('캐시 파일이 없거나 JSON이 손상된 경우 false를 반환한다', async () => {
			const { app: emptyApp } = createMockApp();
			expect(await loadSystemLocaleCache(emptyApp)).toBe(false);

			const { app: brokenApp } = createMockApp({
				'.obsidian/plugins/lumina/locales/system.json': '{invalid json',
			});
			expect(await loadSystemLocaleCache(brokenApp)).toBe(false);
		});
	});

	describe('deleteSystemLocaleCache', () => {
		it('캐시 파일이 존재하면 삭제하고 동적 로케일을 제거한다', async () => {
			const removeSpy = vi.spyOn(helpers, 'removeDynamicLocale');
			const { app, adapter, files } = createMockApp({
				'.obsidian/plugins/lumina/locales/system.json': '{}',
			});

			const deleted = await deleteSystemLocaleCache(app);
			expect(deleted).toBe(true);
			expect(adapter.remove).toHaveBeenCalledWith('.obsidian/plugins/lumina/locales/system.json');
			expect(removeSpy).toHaveBeenCalledWith('system');
			expect(files.has('.obsidian/plugins/lumina/locales/system.json')).toBe(false);
		});

		it('캐시 파일이 없으면 false를 반환한다', async () => {
			const { app, adapter } = createMockApp();
			expect(await deleteSystemLocaleCache(app)).toBe(false);
			expect(adapter.remove).not.toHaveBeenCalled();
		});

		it('삭제 중 예외가 발생하면 false를 반환한다', async () => {
			const { app, adapter } = createMockApp({
				'.obsidian/plugins/lumina/locales/system.json': '{}',
			});
			adapter.remove.mockRejectedValueOnce(new Error('permission denied'));
			expect(await deleteSystemLocaleCache(app)).toBe(false);
		});
	});

	describe('translatePluginLocales', () => {
		it('유효한 프로바이더/모델이 없으면 모달을 열지 않고 즉시 반환한다', async () => {
			const { app } = createMockApp();
			const createProvider = vi.fn();
			await translatePluginLocales(app, { providers: [], createProvider });
			expect(createProvider).not.toHaveBeenCalled();
		});

		it('확인 모달 승인 시 LLM 응답(코드펜스 포함 JSON)을 파싱해 캐시 저장 및 system 언어 적용한다', async () => {
			const { app, files } = createMockApp();
			const addSpy = vi.spyOn(helpers, 'addDynamicLocale');
			const setLangSpy = vi.spyOn(helpers, 'setLanguage').mockResolvedValue(undefined);

			const providerConfig: LLMProviderConfig = {
				id: 'openai-1',
				type: 'openai',
				credential: 'sk-1',
				availableModels: ['gpt-4o-mini'],
				isVerified: true,
			};

			const chatMock = vi.fn().mockResolvedValue({
				content: '```json\n{"common":{"save":"Guardar"}}\n```',
				usage: { inputTokens: 10, outputTokens: 10, totalTokens: 20 },
			});

			// ConfirmModal의 확인 버튼 클릭을 시뮬레이션하기 위해 open 직후 DOM에서 CTA 버튼을 클릭
			const modalProto = (await import('../utils/modal')).ConfirmModal.prototype;
			const origOnOpen = modalProto.onOpen;
			vi.spyOn(modalProto, 'onOpen').mockImplementation(function (this: InstanceType<typeof import('../utils/modal').ConfirmModal>) {
				origOnOpen.call(this);
				const confirmBtn = this.contentEl.querySelector('button.mod-cta, button.mod-warning') as HTMLButtonElement | null;
				const buttons = this.contentEl.querySelectorAll('button');
				(confirmBtn ?? buttons[buttons.length - 1])?.click();
			});

			await translatePluginLocales(app, {
				providers: [providerConfig],
				createProvider: () => ({ providerId: 'openai-1', chat: chatMock }) as never,
			});

			expect(chatMock).toHaveBeenCalledTimes(1);
			const saved = files.get('.obsidian/plugins/lumina/locales/system.json');
			expect(saved).toBeDefined();
			expect(JSON.parse(saved!)).toEqual({ common: { save: 'Guardar' } });
			expect(addSpy).toHaveBeenCalledWith('system', { common: { save: 'Guardar' } });
			expect(setLangSpy).toHaveBeenCalledWith('system');
		});

		it('LLM이 잘못된 JSON을 반환하면 캐시를 저장하지 않고 정상 종료한다', async () => {
			const { app, files } = createMockApp();
			const providerConfig: LLMProviderConfig = {
				id: 'openai-1',
				type: 'openai',
				credential: 'sk-1',
				availableModels: ['gpt-4o-mini'],
				isVerified: true,
			};

			const modalProto = (await import('../utils/modal')).ConfirmModal.prototype;
			const origOnOpen = modalProto.onOpen;
			vi.spyOn(modalProto, 'onOpen').mockImplementation(function (this: InstanceType<typeof import('../utils/modal').ConfirmModal>) {
				origOnOpen.call(this);
				const confirmBtn = this.contentEl.querySelector('button.mod-cta, button.mod-warning') as HTMLButtonElement | null;
				const buttons = this.contentEl.querySelectorAll('button');
				(confirmBtn ?? buttons[buttons.length - 1])?.click();
			});

			await translatePluginLocales(app, {
				providers: [providerConfig],
				createProvider: () => ({
					providerId: 'openai-1',
					chat: vi.fn().mockResolvedValue({ content: 'not valid json at all' }),
				}) as never,
			});

			expect(files.has('.obsidian/plugins/lumina/locales/system.json')).toBe(false);
		});
	});
});
