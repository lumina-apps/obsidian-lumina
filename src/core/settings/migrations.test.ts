import { describe, it, expect, vi, afterEach } from 'vitest';
import {
	migrateQuickActions,
	migrateExcludedPaths,
	migrateProjects,
	migrateRemovedProviders,
	migrateMinSimilarity,
	migrateMemoryMethod,
	migrateContextWindowTurns,
	migrateWebSearch,
	migrateCanvasSettings,
	migrateGraphRibbonIcon,
	migrateBatchRibbonIcon,
	migrateAutoFrontmatterStrictTags,
	migratePromptCaching,
	migrateReasoningSettings,
	migrateRagEnhancementSettings,
	migrateLocalInferenceSettings,
	migrateDeepResearchSettings,
	runMigrations,
} from './migrations';
import { addDynamicLocale, setLanguage, getEnLocale } from '../../shared/locales/helpers';
import type LuminaPlugin from '../../main';

describe('migrateQuickActions', () => {
	afterEach(async () => {
		addDynamicLocale('en', getEnLocale());
		await setLanguage('en');
	});

	it('Spanish and French translate quick actions (case-insensitive) are correctly migrated', async () => {
		// Set up dynamic translation keys for testing
		addDynamicLocale('es', {
			settings: {
				chat: {
					quickActions: {
						defaults: {
							translate: {
								name: 'Traducir al español',
								prompt: 'Traduce el siguiente texto a un español natural:\n\n',
							},
						},
					},
				},
			},
		} as any);

		addDynamicLocale('en', {
			settings: {
				chat: {
					quickActions: {
						defaults: {
							translate: {
								name: 'Translate to English',
								prompt: 'Translate the following text into natural English:\n\n',
							},
						},
					},
				},
			},
		} as any);

		// Initialize translation system to English first
		await setLanguage('en');

		// Mock plugin instance
		const registerQuickActionsMock = vi.fn();
		const mockPlugin = {
			settings: {
				chat: {
					quickActions: [
						{
							id: 'qa-translate',
							name: 'Traducir al español', // Spanish lowercase 'español' which is what is in es.json
							prompt: 'Some prompt',
							actionType: 'replace',
						},
					],
				},
			},
			commandManager: {
				registerQuickActions: registerQuickActionsMock,
			},
		} as unknown as LuminaPlugin;

		// 1. When in English mode, check if "Traducir al español" is correctly detected and migrated to "Translate to English"
		const result = migrateQuickActions(mockPlugin);

		expect(result).toBe(true);
		expect(mockPlugin.settings.chat.quickActions[0].name).toBe('Translate to English');
		expect(mockPlugin.settings.chat.quickActions[0].prompt).toBe(
			'Translate the following text into natural English:\n\n'
		);
		expect(registerQuickActionsMock).toHaveBeenCalledTimes(1);

		// 2. Set translation system to Spanish
		await setLanguage('es');

		// If name is already 'Translate to English', changing language to 'es' should migrate it to 'Traducir al español'
		registerQuickActionsMock.mockClear();
		const result2 = migrateQuickActions(mockPlugin);
		expect(result2).toBe(true);
		expect(mockPlugin.settings.chat.quickActions[0].name).toBe('Traducir al español');
		expect(mockPlugin.settings.chat.quickActions[0].prompt).toBe(
			'Traduce el siguiente texto a un español natural:\n\n'
		);
		expect(registerQuickActionsMock).toHaveBeenCalledTimes(1);
	});
});

describe('migrateExcludedPaths', () => {
	it('adds backups and other missing paths to excludedPaths settings', () => {
		const mockPlugin = {
			app: {
				vault: {
					configDir: '.obsidian',
				},
			},
			settings: {
				misc: {
					hasMigratedChatHistory: false,
				},
				projects: {
					list: [{ id: 'default', name: 'Default', ragIncludedPaths: [], ragExcludedPaths: ['templates', 'Templates', '_templates'], historySubfolder: '', createdAt: 0, defaultProviderId: '', defaultModelId: '', systemPromptId: 'default' }],
					activeProjectId: 'default'
				}
			},
		} as unknown as LuminaPlugin;

		const result = migrateExcludedPaths(mockPlugin);

		expect(result).toBe(true);
		expect(mockPlugin.settings.projects.list[0].ragExcludedPaths).toContain('backups');
		expect(mockPlugin.settings.projects.list[0].ragExcludedPaths).toContain('.obsidian');
		expect(mockPlugin.settings.projects.list[0].ragExcludedPaths).toContain('chatHistory');
	});

	it('does not add backups if already present', () => {
		const mockPlugin = {
			app: {
				vault: {
					configDir: '.obsidian',
				},
			},
			settings: {
				misc: {
					hasMigratedChatHistory: true,
				},
				projects: {
					list: [{ id: 'default', name: 'Default', ragIncludedPaths: [], ragExcludedPaths: ['templates', 'Templates', '_templates', 'chatHistory', '.obsidian', 'backups'], historySubfolder: '', createdAt: 0, defaultProviderId: '', defaultModelId: '', systemPromptId: 'default' }],
					activeProjectId: 'default'
				},
			},
		} as unknown as LuminaPlugin;

		const result = migrateExcludedPaths(mockPlugin);

		expect(result).toBe(false);
	});
});

describe('migrateWebSearch', () => {
	it('initializes webSearch if missing', () => {
		const mockPlugin = { settings: {} } as any;
		expect(migrateWebSearch(mockPlugin)).toBe(true);
		expect(mockPlugin.settings.webSearch).toBeDefined();
		expect(mockPlugin.settings.webSearch.activeProviderId).toBe('tavily');
		expect(mockPlugin.settings.webSearch.providers).toHaveLength(7);
		const providerTypes = mockPlugin.settings.webSearch.providers.map((p: any) => p.type);
		expect(providerTypes).toEqual([
			'tavily',
			'brave',
			'perplexity',
			'exa',
			'serper',
			'searxng',
			'serpapi',
		]);
	});

	it('backfills missing providers for existing webSearch', () => {
		const mockPlugin = {
			settings: {
				webSearch: {
					enabled: true,
					providers: [
						{ type: 'tavily', apiKey: 'test-key' },
						{ type: 'brave', apiKey: '' },
						{ type: 'searxng', baseUrl: 'http://localhost:8080' },
					],
					activeProviderId: 'tavily',
					maxResults: 5,
					maxContentLength: 3000,
				},
			},
		} as any;
		expect(migrateWebSearch(mockPlugin)).toBe(true);
		expect(mockPlugin.settings.webSearch.providers).toHaveLength(7);
		// 기존 키 유지 확인
		expect(mockPlugin.settings.webSearch.providers.find((p: any) => p.type === 'tavily')?.apiKey).toBe('test-key');
		// 새로 추가된 프로바이더 확인
		expect(mockPlugin.settings.webSearch.providers.some((p: any) => p.type === 'perplexity')).toBe(true);
		expect(mockPlugin.settings.webSearch.providers.some((p: any) => p.type === 'exa')).toBe(true);
		expect(mockPlugin.settings.webSearch.providers.some((p: any) => p.type === 'serper')).toBe(true);
		expect(mockPlugin.settings.webSearch.providers.some((p: any) => p.type === 'serpapi')).toBe(true);
		expect(mockPlugin.settings.webSearch.providers.some((p: any) => p.type === 'google')).toBe(false);
	});

	it('removes legacy google provider and switches activeProviderId to configured fallback or tavily', () => {
		const pluginWithConfiguredFallback = {
			settings: {
				webSearch: {
					enabled: true,
					providers: [
						{ type: 'tavily', apiKey: '' },
						{ type: 'brave', apiKey: 'brave-key' },
						{ type: 'google', apiKey: 'legacy-key', googleSearchEngineId: 'legacy-cx' },
					],
					activeProviderId: 'google',
					maxResults: 5,
					maxContentLength: 3000,
				},
			},
		} as any;
		expect(migrateWebSearch(pluginWithConfiguredFallback)).toBe(true);
		expect(pluginWithConfiguredFallback.settings.webSearch.providers.some((p: any) => p.type === 'google')).toBe(false);
		expect(pluginWithConfiguredFallback.settings.webSearch.activeProviderId).toBe('brave');

		const pluginWithoutConfiguredFallback = {
			settings: {
				webSearch: {
					enabled: true,
					providers: [
						{ type: 'google', apiKey: 'legacy-key', googleSearchEngineId: 'legacy-cx' },
						{ type: 'brave', apiKey: '' },
					],
					activeProviderId: 'google',
					maxResults: 5,
					maxContentLength: 3000,
				},
			},
		} as any;
		expect(migrateWebSearch(pluginWithoutConfiguredFallback)).toBe(true);
		expect(pluginWithoutConfiguredFallback.settings.webSearch.providers.some((p: any) => p.type === 'google')).toBe(false);
		expect(pluginWithoutConfiguredFallback.settings.webSearch.activeProviderId).toBe('tavily');
	});

	it('does not modify existing webSearch when all providers exist', () => {
		const mockPlugin = {
			settings: {
				webSearch: {
					enabled: true,
					providers: [
						{ type: 'tavily', apiKey: '' },
						{ type: 'brave', apiKey: '' },
						{ type: 'perplexity', apiKey: '' },
						{ type: 'exa', apiKey: '' },
						{ type: 'serper', apiKey: '' },
						{ type: 'searxng', baseUrl: 'http://localhost:8080' },
						{ type: 'serpapi', apiKey: '' },
					],
					activeProviderId: 'tavily',
					maxResults: 5,
					maxContentLength: 3000,
				},
			},
		} as any;
		expect(migrateWebSearch(mockPlugin)).toBe(false);
	});
});

describe('migrateCanvasSettings', () => {
	it('initializes canvas if missing', () => {
		const mockPlugin = { settings: {} } as any;
		expect(migrateCanvasSettings(mockPlugin)).toBe(true);
		expect(mockPlugin.settings.canvas).toBeDefined();
		expect(mockPlugin.settings.canvas.layout).toBe('radial');
	});
	it('does not modify existing canvas settings', () => {
		const mockPlugin = { settings: { canvas: { layout: 'tree' } } } as any;
		expect(migrateCanvasSettings(mockPlugin)).toBe(false);
	});
});

describe('migrateMinSimilarity', () => {
	it('migrates 0.65 to 0.0 and returns true', () => {
		const mockPlugin = { settings: { rag: { minSimilarity: 0.65 } } } as any;
		expect(migrateMinSimilarity(mockPlugin)).toBe(true);
		expect(mockPlugin.settings.rag.minSimilarity).toBe(0.0);
	});

	it('returns false if not 0.65', () => {
		const mockPlugin = { settings: { rag: { minSimilarity: 0.5 } } } as any;
		expect(migrateMinSimilarity(mockPlugin)).toBe(false);
		expect(mockPlugin.settings.rag.minSimilarity).toBe(0.5);
	});
});

describe('migrateMemoryMethod', () => {
	it('migrates useTokenLimit = true to memoryMethod = "tokens"', () => {
		const mockPlugin = { settings: { chat: { useTokenLimit: true } } } as any;
		expect(migrateMemoryMethod(mockPlugin)).toBe(true);
		expect(mockPlugin.settings.chat.memoryMethod).toBe('tokens');
	});

	it('migrates useTokenLimit = false to memoryMethod = "auto_summary"', () => {
		const mockPlugin = { settings: { chat: { useTokenLimit: false } } } as any;
		expect(migrateMemoryMethod(mockPlugin)).toBe(true);
		expect(mockPlugin.settings.chat.memoryMethod).toBe('auto_summary');
	});

	it('does nothing if memoryMethod is already defined and useTokenLimit is absent', () => {
		const mockPlugin = { settings: { chat: { memoryMethod: 'tokens' } } } as any;
		expect(migrateMemoryMethod(mockPlugin)).toBe(false);
		expect(mockPlugin.settings.chat.memoryMethod).toBe('tokens');
	});

	it('cleans up legacy useTokenLimit field if still present when memoryMethod is defined', () => {
		const mockPlugin = { settings: { chat: { memoryMethod: 'tokens', useTokenLimit: false } } } as any;
		expect(migrateMemoryMethod(mockPlugin)).toBe(true);
		expect(mockPlugin.settings.chat.memoryMethod).toBe('tokens');
		expect('useTokenLimit' in mockPlugin.settings.chat).toBe(false);
	});
});

describe('migrateContextWindowTurns', () => {
	it('migrates values less than 5 to 10', () => {
		const mockPlugin = { settings: { chat: { contextWindowTurns: 3 } } } as any;
		expect(migrateContextWindowTurns(mockPlugin)).toBe(true);
		expect(mockPlugin.settings.chat.contextWindowTurns).toBe(10);
	});

	it('does nothing if value is 5 or greater', () => {
		const mockPlugin = { settings: { chat: { contextWindowTurns: 5 } } } as any;
		expect(migrateContextWindowTurns(mockPlugin)).toBe(false);
		expect(mockPlugin.settings.chat.contextWindowTurns).toBe(5);
	});
});

describe('runMigrations', () => {
	it('returns true if any migration returns true', () => {
		const mockPlugin = {
			settings: {
				misc: { hasMigratedChatHistory: false },
				rag: { minSimilarity: 0.65 },
				chat: { quickActions: [], memoryMethod: undefined, useTokenLimit: true, contextWindowTurns: 3 },
				webSearch: undefined,
				projects: { list: [{ id: 'default', name: 'Default', ragIncludedPaths: [], ragExcludedPaths: [], historySubfolder: '', createdAt: 0, defaultProviderId: '', defaultModelId: '', systemPromptId: 'default' }], activeProjectId: 'default' },
			},
			app: { vault: { configDir: '.obsidian' } },
			commandManager: { registerQuickActions: vi.fn() }
		} as any;
		
		expect(runMigrations(mockPlugin)).toBe(true);
		expect(mockPlugin.settings.rag.minSimilarity).toBe(0.0);
		expect(mockPlugin.settings.chat.memoryMethod).toBe('tokens');
		expect(mockPlugin.settings.chat.contextWindowTurns).toBe(10);
	});

	it('returns false if no migration returns true', () => {
		const mockPlugin = {
			settings: {
				misc: { hasMigratedChatHistory: true, showGraphRibbonIcon: false, showBatchRibbonIcon: false, autoFrontmatterStrictTags: false },
				rag: {
					minSimilarity: 0.5,
					hybridAlpha: 0.5,
					enableLinkExpansion: true,
					enableQueryOptimization: false,
					enableCragFallback: false,
				},
				chat: { quickActions: [], memoryMethod: 'tokens', contextWindowTurns: 10, enablePromptCaching: true, geminiExplicitCaching: false, reasoningEffort: 'auto', reasoningBudgetTokens: 0 },
				webSearch: {
					enabled: false,
					providers: [
						{ type: 'tavily', apiKey: '' },
						{ type: 'brave', apiKey: '' },
						{ type: 'perplexity', apiKey: '' },
						{ type: 'exa', apiKey: '' },
						{ type: 'serper', apiKey: '' },
						{ type: 'searxng', baseUrl: 'http://localhost:8080' },
						{ type: 'serpapi', apiKey: '' },
					],
					activeProviderId: 'tavily',
					maxResults: 5,
					maxContentLength: 3000,
				},
				canvas: { depth: 1, layout: 'radial', bidirectional: true, includeAttachments: false, maxNodes: 200, folderDepth: 0, outputPath: 'canvasVisualize', showFolderGroups: false },
				projects: { list: [{ id: 'default', name: 'Default', ragIncludedPaths: [], ragExcludedPaths: ['.obsidian', 'chatHistory', 'backups'], historySubfolder: '', createdAt: 0, defaultProviderId: '', defaultModelId: '', systemPromptId: 'default' }], activeProjectId: 'default' },
			},
			app: { vault: { configDir: '.obsidian' } },
			commandManager: { registerQuickActions: vi.fn() }
		} as any;
		
		expect(runMigrations(mockPlugin)).toBe(false);
	});
});

describe('migrateProjects', () => {
	it('initializes projects when missing', () => {
		const mockPlugin = {
			settings: {} as any,
		} as any;
		const result = migrateProjects(mockPlugin);
		expect(result).toBe(true);
		expect(mockPlugin.settings.projects.list).toHaveLength(1);
		expect(mockPlugin.settings.projects.list[0].id).toBe('default');
		expect(mockPlugin.settings.projects.activeProjectId).toBe('default');
	});

	it('recovers empty list with Default project', () => {
		const mockPlugin = {
			settings: { projects: { list: [], activeProjectId: 'default' } } as any,
		} as any;
		const result = migrateProjects(mockPlugin);
		expect(result).toBe(true);
		expect(mockPlugin.settings.projects.list).toHaveLength(1);
	});

	it('does not modify existing projects if complete', () => {
		const mockPlugin = {
			settings: {
				projects: {
					list: [{ id: 'default', name: 'Default', ragIncludedPaths: [], ragExcludedPaths: [], historySubfolder: '', createdAt: 0, defaultProviderId: '', defaultModelId: '', systemPromptId: 'default' }],
					activeProjectId: 'default',
				},
			} as any,
		} as any;
		const result = migrateProjects(mockPlugin);
		expect(result).toBe(false);
	});

	it('migrates legacy global settings to the default project', () => {
		const mockPlugin = {
			settings: {
				projects: {
					list: [{ id: 'default', name: 'Default', ragIncludedPaths: [], ragExcludedPaths: [], historySubfolder: '', createdAt: 0 }],
					activeProjectId: 'default',
				},
				rag: { includedPaths: ['path1'], excludedPaths: ['path2'], dataScope: 'all' },
				connections: { defaultProviderId: 'ollama', defaultModelId: 'llama3' },
				chat: { activeSystemPromptId: 'sys1' }
			} as any,
		} as any;
		
		const result = migrateProjects(mockPlugin);
		
		expect(result).toBe(true);
		
		// Legacy RAG
		expect(mockPlugin.settings.projects.list[0].ragIncludedPaths).toEqual(['path1']);
		expect(mockPlugin.settings.projects.list[0].ragExcludedPaths).toEqual(['path2']);
		expect(mockPlugin.settings.rag.includedPaths).toBeUndefined();
		expect(mockPlugin.settings.rag.excludedPaths).toBeUndefined();
		expect(mockPlugin.settings.rag.dataScope).toBeUndefined();
		
		// Legacy Connections
		expect(mockPlugin.settings.projects.list[0].defaultProviderId).toBe('ollama');
		expect(mockPlugin.settings.projects.list[0].defaultModelId).toBe('llama3');
		expect(mockPlugin.settings.connections.defaultProviderId).toBeUndefined();
		expect(mockPlugin.settings.connections.defaultModelId).toBeUndefined();

		// Legacy Chat
		expect(mockPlugin.settings.projects.list[0].systemPromptId).toBe('sys1');
		expect(mockPlugin.settings.chat.activeSystemPromptId).toBeUndefined();
	});
});

describe('migrateGraphRibbonIcon', () => {
	it('showGraphRibbonIcon이 없을 때 false로 초기화하고 true를 반환한다', () => {
		const mockPlugin = {
			settings: {
				misc: {} as unknown as LuminaPlugin['settings']['misc'],
			},
		} as unknown as LuminaPlugin;

		const result = migrateGraphRibbonIcon(mockPlugin);
		expect(result).toBe(true);
		expect(mockPlugin.settings.misc.showGraphRibbonIcon).toBe(false);
	});

	it('showGraphRibbonIcon이 이미 있으면 변경하지 않고 false를 반환한다', () => {
		const mockPlugin = {
			settings: {
				misc: {
					showGraphRibbonIcon: true,
				} as unknown as LuminaPlugin['settings']['misc'],
			},
		} as unknown as LuminaPlugin;

		const result = migrateGraphRibbonIcon(mockPlugin);
		expect(result).toBe(false);
		expect(mockPlugin.settings.misc.showGraphRibbonIcon).toBe(true);
	});
});

describe('migrateBatchRibbonIcon', () => {
	it('showBatchRibbonIcon이 없을 때 false로 초기화하고 true를 반환한다', () => {
		const mockPlugin = {
			settings: {
				misc: {} as unknown as LuminaPlugin['settings']['misc'],
			},
		} as unknown as LuminaPlugin;

		const result = migrateBatchRibbonIcon(mockPlugin);
		expect(result).toBe(true);
		expect(mockPlugin.settings.misc.showBatchRibbonIcon).toBe(false);
	});

	it('showBatchRibbonIcon이 이미 있으면 변경하지 않고 false를 반환한다', () => {
		const mockPlugin = {
			settings: {
				misc: {
					showBatchRibbonIcon: true,
				} as unknown as LuminaPlugin['settings']['misc'],
			},
		} as unknown as LuminaPlugin;

		const result = migrateBatchRibbonIcon(mockPlugin);
		expect(result).toBe(false);
		expect(mockPlugin.settings.misc.showBatchRibbonIcon).toBe(true);
	});
});

describe('migrateRemovedProviders', () => {
	it('제거된 클라우드/로컬 프로바이더를 기본 URL이 채워진 custom 타입으로 마이그레이션한다', () => {
		const mockPlugin = {
			settings: {
				connections: {
					providers: [
						{ id: 'p1', type: 'togetherai', credential: 'key1', availableModels: ['m1'], isVerified: true },
						{ id: 'p2', type: 'kimi', credential: 'key2', availableModels: [], isVerified: false },
						{ id: 'p3', type: 'mistral', credential: 'key3', availableModels: [], isVerified: true },
						{ id: 'p4', type: 'vllm', credential: '', baseUrl: 'http://192.168.0.10:8000', availableModels: [], isVerified: true },
						{ id: 'p5', type: 'llamacpp', credential: '', availableModels: [], isVerified: false },
						{ id: 'p6', type: 'openai', credential: 'key6', availableModels: ['gpt-4o'], isVerified: true },
					],
				},
			},
		} as unknown as LuminaPlugin;

		const result = migrateRemovedProviders(mockPlugin);
		expect(result).toBe(true);

		const providers = mockPlugin.settings.connections.providers;
		expect(providers[0]).toMatchObject({ id: 'p1', type: 'custom', baseUrl: 'https://api.together.xyz', credential: 'key1', isVerified: true });
		expect(providers[1]).toMatchObject({ id: 'p2', type: 'custom', baseUrl: 'https://api.moonshot.ai', credential: 'key2' });
		expect(providers[2]).toMatchObject({ id: 'p3', type: 'custom', baseUrl: 'https://api.mistral.ai', credential: 'key3' });
		expect(providers[3]).toMatchObject({ id: 'p4', type: 'custom', baseUrl: 'http://192.168.0.10:8000' });
		expect(providers[4]).toMatchObject({ id: 'p5', type: 'custom', baseUrl: 'http://localhost:8080' });
		expect(providers[5]).toMatchObject({ id: 'p6', type: 'openai', credential: 'key6' });
	});

	it('제거 대상 프로바이더가 없으면 false를 반환한다', () => {
		const mockPlugin = {
			settings: {
				connections: {
					providers: [
						{ id: 'p1', type: 'openai', credential: 'key1', availableModels: [], isVerified: true },
						{ id: 'p2', type: 'ollama', credential: '', baseUrl: 'http://localhost:11434', availableModels: [], isVerified: true },
					],
				},
			},
		} as unknown as LuminaPlugin;

		expect(migrateRemovedProviders(mockPlugin)).toBe(false);
	});
});

describe('migratePromptCaching', () => {
	it('enablePromptCaching과 geminiExplicitCaching이 없을 때 기본값으로 초기화한다', () => {
		const mockPlugin = { settings: { chat: {} } } as unknown as LuminaPlugin;
		expect(migratePromptCaching(mockPlugin)).toBe(true);
		expect(mockPlugin.settings.chat.enablePromptCaching).toBe(true);
		expect(mockPlugin.settings.chat.geminiExplicitCaching).toBe(false);
	});

	it('이미 설정되어 있으면 변경하지 않고 false를 반환한다', () => {
		const mockPlugin = {
			settings: { chat: { enablePromptCaching: false, geminiExplicitCaching: true } },
		} as unknown as LuminaPlugin;
		expect(migratePromptCaching(mockPlugin)).toBe(false);
		expect(mockPlugin.settings.chat.enablePromptCaching).toBe(false);
		expect(mockPlugin.settings.chat.geminiExplicitCaching).toBe(true);
	});
});

describe('migrateReasoningSettings', () => {
	it('reasoningEffort와 reasoningBudgetTokens가 없을 때 기본값으로 초기화한다', () => {
		const mockPlugin = { settings: { chat: {} } } as unknown as LuminaPlugin;
		expect(migrateReasoningSettings(mockPlugin)).toBe(true);
		expect(mockPlugin.settings.chat.reasoningEffort).toBe('auto');
		expect(mockPlugin.settings.chat.reasoningBudgetTokens).toBe(0);
	});

	it('이미 설정되어 있으면 변경하지 않고 false를 반환한다', () => {
		const mockPlugin = {
			settings: { chat: { reasoningEffort: 'high', reasoningBudgetTokens: 8192 } },
		} as unknown as LuminaPlugin;
		expect(migrateReasoningSettings(mockPlugin)).toBe(false);
		expect(mockPlugin.settings.chat.reasoningEffort).toBe('high');
		expect(mockPlugin.settings.chat.reasoningBudgetTokens).toBe(8192);
	});
});

describe('migrateRagEnhancementSettings', () => {
	it('신규 RAG 고도화 필드가 없을 때 안전한 기본값으로 초기화한다', () => {
		const mockPlugin = { settings: { rag: {} } } as unknown as LuminaPlugin;
		expect(migrateRagEnhancementSettings(mockPlugin)).toBe(true);
		expect(mockPlugin.settings.rag.hybridAlpha).toBe(0.5);
		expect(mockPlugin.settings.rag.enableLinkExpansion).toBe(true);
		expect(mockPlugin.settings.rag.enableQueryOptimization).toBe(false);
		expect(mockPlugin.settings.rag.enableCragFallback).toBe(false);
	});

	it('이미 설정되어 있으면 기존 값을 보존하고 false를 반환한다', () => {
		const mockPlugin = {
			settings: {
				rag: {
					hybridAlpha: 0.7,
					enableLinkExpansion: false,
					enableQueryOptimization: true,
					enableCragFallback: true,
				},
			},
		} as unknown as LuminaPlugin;
		expect(migrateRagEnhancementSettings(mockPlugin)).toBe(false);
		expect(mockPlugin.settings.rag.hybridAlpha).toBe(0.7);
		expect(mockPlugin.settings.rag.enableLinkExpansion).toBe(false);
		expect(mockPlugin.settings.rag.enableQueryOptimization).toBe(true);
		expect(mockPlugin.settings.rag.enableCragFallback).toBe(true);
	});
});

describe('migrateLocalInferenceSettings', () => {
	it('localEmbeddingDevice가 없거나 유효하지 않으면 auto로 초기화한다', () => {
		const mockPlugin = { settings: { connections: {} } } as unknown as LuminaPlugin;
		expect(migrateLocalInferenceSettings(mockPlugin)).toBe(true);
		expect(mockPlugin.settings.connections.localEmbeddingDevice).toBe('auto');

		const invalidPlugin = {
			settings: { connections: { localEmbeddingDevice: 'cuda' } },
		} as unknown as LuminaPlugin;
		expect(migrateLocalInferenceSettings(invalidPlugin)).toBe(true);
		expect(invalidPlugin.settings.connections.localEmbeddingDevice).toBe('auto');
	});

	it('기존 기본값(wasm)은 1회성 마이그레이션으로 auto로 승격하고 webgpu는 보존한다', () => {
		const legacyWasmPlugin = {
			settings: {
				connections: { localEmbeddingDevice: 'wasm' },
				misc: { hasMigratedWebgpuAuto: false },
				voiceNote: { localWhisperDevice: 'wasm' },
			},
		} as unknown as LuminaPlugin;
		expect(migrateLocalInferenceSettings(legacyWasmPlugin)).toBe(true);
		expect(legacyWasmPlugin.settings.connections.localEmbeddingDevice).toBe('auto');
		expect(legacyWasmPlugin.settings.voiceNote?.localWhisperDevice).toBe('auto');
		expect(legacyWasmPlugin.settings.misc.hasMigratedWebgpuAuto).toBe(true);

		// 1회 승격 이후 사용자가 명시적으로 wasm으로 되돌린 경우에는 보존
		legacyWasmPlugin.settings.connections.localEmbeddingDevice = 'wasm';
		if (legacyWasmPlugin.settings.voiceNote) {
			legacyWasmPlugin.settings.voiceNote.localWhisperDevice = 'wasm';
		}
		expect(migrateLocalInferenceSettings(legacyWasmPlugin)).toBe(false);
		expect(legacyWasmPlugin.settings.connections.localEmbeddingDevice).toBe('wasm');
		expect(legacyWasmPlugin.settings.voiceNote?.localWhisperDevice).toBe('wasm');

		const webgpuPlugin = {
			settings: {
				connections: { localEmbeddingDevice: 'webgpu' },
				misc: { hasMigratedWebgpuAuto: true },
			},
		} as unknown as LuminaPlugin;
		expect(migrateLocalInferenceSettings(webgpuPlugin)).toBe(false);
		expect(webgpuPlugin.settings.connections.localEmbeddingDevice).toBe('webgpu');
	});

	it('normalizes invalid deepResearch enum preferences while leaving undefined untouched', () => {
		const emptyPlugin = { settings: {} } as unknown as LuminaPlugin;
		expect(migrateDeepResearchSettings(emptyPlugin)).toBe(false);
		expect(emptyPlugin.settings.deepResearch).toBeUndefined();

		const invalidPlugin = {
			settings: {
				deepResearch: {
					defaultScope: 'invalid',
					defaultDepth: 'ultra',
					defaultTemplate: 'unknown',
				},
			},
		} as unknown as LuminaPlugin;
		expect(migrateDeepResearchSettings(invalidPlugin)).toBe(true);
		expect(invalidPlugin.settings.deepResearch).toEqual({
			defaultScope: 'vault',
			defaultDepth: 'quick',
			defaultTemplate: 'briefing',
		});
	});

	it('backfills misc.autoFrontmatterStrictTags to false when undefined while preserving true', () => {
		const legacy = { settings: { misc: {} } } as unknown as LuminaPlugin;
		expect(migrateAutoFrontmatterStrictTags(legacy)).toBe(true);
		expect(legacy.settings.misc.autoFrontmatterStrictTags).toBe(false);

		const optedIn = { settings: { misc: { autoFrontmatterStrictTags: true } } } as unknown as LuminaPlugin;
		expect(migrateAutoFrontmatterStrictTags(optedIn)).toBe(false);
		expect(optedIn.settings.misc.autoFrontmatterStrictTags).toBe(true);
	});
});



