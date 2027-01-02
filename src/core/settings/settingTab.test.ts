import { describe, it, expect, vi, beforeEach } from 'vitest';
import { Setting } from 'obsidian';
import { LuminaSettingTab } from './settingTab';
import { t } from '../../shared/locales/helpers';
import { DEFAULT_SETTINGS } from './defaultSettings';
import { initProjectStore } from '../store/projectStore';
import { indexingState, setIndexingStatus } from '../store/ragStore';
import { resetEntitlementState, setEntitlementState, setReleasedFeatures } from '../store/entitlementStore';
import type LuminaPlugin from '../../main';
import type { App } from 'obsidian';

describe('LuminaSettingTab scroll preservation', () => {
	let mockApp: App;
	let mockPlugin: LuminaPlugin;
	let tab: LuminaSettingTab;
	let container: HTMLElement;

	beforeEach(() => {
		mockApp = {
			vault: {},
			workspace: {},
			plugins: {
				manifests: {
					lumina: { version: '1.4.7' },
				},
			},
		} as unknown as App;
		mockPlugin = {
			app: mockApp,
			settings: JSON.parse(JSON.stringify(DEFAULT_SETTINGS)),
			saveSettings: vi.fn().mockResolvedValue(undefined),
			refreshLocales: vi.fn(),
			commandManager: {},
		} as unknown as LuminaPlugin;
		initProjectStore(mockPlugin.settings.projects.list, mockPlugin.settings.projects.activeProjectId);
		tab = new LuminaSettingTab(mockApp, mockPlugin);
		container = document.createElement('div');
		tab.containerEl = container;
	});

	it('preserves scrollTop when refreshDisplay is called with preserveScroll = true', () => {
		tab.display();

		// Simulate user scrolling down
		container.scrollTop = 350;

		// Re-render with default preserveScroll (true)
		tab.refreshDisplay();

		// ScrollTop should be restored
		expect(container.scrollTop).toBe(350);
	});

	it('resets scrollTop when refreshDisplay is called with preserveScroll = false', () => {
		tab.display();

		// Simulate user scrolling down
		container.scrollTop = 350;

		// Re-render with preserveScroll = false (e.g. tab switch)
		tab.refreshDisplay(false);

		expect(container.scrollTop).toBe(0);
	});

	it('renders 6 navigation tabs without global advanced toggle button', () => {
		tab.display();

		const navBtns = container.querySelectorAll<HTMLButtonElement>('.lumina-settings__nav-btn');
		expect(navBtns).toHaveLength(6);
		expect(container.querySelector('.lumina-settings__nav-btn--advanced')).toBeNull();
	});

	it('preserves accordion and advanced details openSections state across refreshDisplay', () => {
		tab.activeTab = 'chat';
		tab.display();
		container.scrollTop = 200;

		const advDetails = container.querySelector<HTMLDetailsElement>('[data-accordion-id="chat-advanced-params"]');
		expect(advDetails).not.toBeNull();
		expect(advDetails?.open).toBe(false);

		if (advDetails) {
			advDetails.open = true;
			advDetails.dispatchEvent(new Event('toggle'));
		}

		tab.refreshDisplay(true);

		const rerendered = container.querySelector<HTMLDetailsElement>('[data-accordion-id="chat-advanced-params"]');
		expect(rerendered?.open).toBe(true);
		expect(tab.openSections.get('chat-advanced-params')).toBe(true);
		expect(container.scrollTop).toBe(200);
	});

	it('resets scroll position when switching tabs', () => {
		tab.display();
		container.scrollTop = 400;

		// Find a different tab button in nav (e.g. Chat)
		const navBtns = container.querySelectorAll<HTMLButtonElement>('.lumina-settings__nav-btn');
		const chatBtn = Array.from(navBtns).find(btn => !btn.classList.contains('is-active'));
		expect(chatBtn).toBeDefined();

		chatBtn?.click();

		expect(container.scrollTop).toBe(0);
	});

	it('preserves scroll position when saveAndSync(true) triggers delayed refresh', async () => {
		vi.useFakeTimers();
		try {
			tab.display();
			container.scrollTop = 500;

			await tab.saveAndSync(true);

			vi.advanceTimersByTime(300);

			expect(container.scrollTop).toBe(500);
		} finally {
			vi.useRealTimers();
		}
	});

	describe('Settings search', () => {
		it('renders search bar with input and icon', () => {
			tab.display();

			const searchBar = container.querySelector('.lumina-settings__search');
			expect(searchBar).not.toBeNull();

			const input = searchBar?.querySelector<HTMLInputElement>('input.lumina-settings__search-input');
			expect(input).not.toBeNull();
			expect(input?.placeholder).toBeTruthy();

			const icon = searchBar?.querySelector('.lumina-settings__search-icon');
			expect(icon).not.toBeNull();
		});

		it('filters settings across all tabs when searchQuery is set', () => {
			tab.display();
			tab.searchQuery = 'debug';
			tab.refreshDisplay();

			const searchSections = container.querySelectorAll('.lumina-settings__search-section');
			expect(searchSections.length).toBeGreaterThan(0);

			const nav = container.querySelector('.lumina-settings__nav');
			expect(nav?.classList.contains('lumina-settings__nav--search-active')).toBe(true);

			const visibleItems = Array.from(
				container.querySelectorAll<HTMLElement>('.setting-item')
			).filter(el => el.style.display !== 'none');

			const visibleNonHeadingItems = visibleItems.filter(
				el => !el.classList.contains('setting-item-heading') &&
					!el.classList.contains('lumina-settings__section-heading')
			);

			expect(visibleNonHeadingItems.length).toBeGreaterThan(0);
			for (const item of visibleNonHeadingItems) {
				const text = (item.textContent ?? '').toLowerCase();
				expect(text).toContain('debug');
			}
		});

		it('matches model settings when searching with "model" or "모델"', () => {
			tab.display();

			// 1. Search with English "model"
			tab.searchQuery = 'model';
			tab.refreshDisplay();

			const visibleItemsEn = Array.from(
				container.querySelectorAll<HTMLElement>('.setting-item')
			).filter(el => el.style.display !== 'none');
			expect(visibleItemsEn.length).toBeGreaterThan(0);

			// 2. Search with Korean "모델"
			tab.searchQuery = '모델';
			tab.refreshDisplay();

			const visibleItemsKo = Array.from(
				container.querySelectorAll<HTMLElement>('.setting-item')
			).filter(el => el.style.display !== 'none');
			expect(visibleItemsKo.length).toBeGreaterThan(0);
		});

		it('matches system prompt cards by prompt name or content and hides them on unrelated queries', () => {
			mockPlugin.settings.chat.systemPrompts = [
				{ id: 'sp-1', name: 'UniquePersonaAlpha', content: 'Specialized prompt instructions' },
			];
			tab.display();

			// 1. Search matching the system prompt name
			tab.searchQuery = 'uniquepersonaalpha';
			tab.refreshDisplay();

			const visibleCardsMatch = Array.from(
				container.querySelectorAll<HTMLElement>('.lumina-prompt-card')
			).filter(el => el.style.display !== 'none');
			expect(visibleCardsMatch.length).toBe(1);

			// 2. Search unrelated term ("debug") -> prompt card should be hidden
			tab.searchQuery = 'debug';
			tab.refreshDisplay();

			const visibleCardsUnrelated = Array.from(
				container.querySelectorAll<HTMLElement>('.lumina-prompt-card')
			).filter(el => el.style.display !== 'none');
			expect(visibleCardsUnrelated.length).toBe(0);
		});

		it('shows no results message for unmatched query', () => {
			tab.display();
			tab.searchQuery = 'xyznonexistentquery999';
			tab.refreshDisplay();

			const emptyMsg = container.querySelector('.lumina-settings__search-empty');
			expect(emptyMsg).not.toBeNull();
			expect(emptyMsg?.textContent).toContain('xyznonexistentquery999');

			const visibleSections = Array.from(
				container.querySelectorAll<HTMLElement>('.lumina-settings__search-section')
			).filter(el => el.style.display !== 'none');
			expect(visibleSections.length).toBe(0);
		});

		it('restores normal tab view when search is cleared', () => {
			tab.display();
			tab.searchQuery = 'debug';
			tab.refreshDisplay();

			expect(container.querySelectorAll('.lumina-settings__search-section').length).toBeGreaterThan(0);

			tab.searchQuery = '';
			tab.refreshDisplay();

			expect(container.querySelector('.lumina-settings__search-section')).toBeNull();
			expect(container.querySelector('.lumina-settings__body')).not.toBeNull();

			const nav = container.querySelector('.lumina-settings__nav');
			expect(nav?.classList.contains('lumina-settings__nav--search-active')).toBe(false);
		});

		it('performs debounced search on input event', () => {
			vi.useFakeTimers();
			try {
				tab.display();
				const input = container.querySelector<HTMLInputElement>('.lumina-settings__search-input')!;
				expect(input).not.toBeNull();

				input.value = 'debug';
				input.dispatchEvent(new Event('input'));

				// Before debounce fires
				expect(tab.searchQuery).toBe('');

				// Advance debounce timer (150ms)
				vi.advanceTimersByTime(200);

				expect(tab.searchQuery).toBe('debug');
				const visibleItems = Array.from(
					container.querySelectorAll<HTMLElement>('.setting-item')
				).filter(el => el.style.display !== 'none');
				expect(visibleItems.length).toBeGreaterThan(0);
			} finally {
				vi.useRealTimers();
			}
		});

		it('clears search when Escape key is pressed in search input', () => {
			tab.display();
			tab.searchQuery = 'debug';
			tab.refreshDisplay();

			const input = container.querySelector<HTMLInputElement>('.lumina-settings__search-input')!;
			expect(input.value).toBe('debug');

			input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));

			expect(tab.searchQuery).toBe('');
			expect(input.value).toBe('');
			expect(container.querySelector('.lumina-settings__search-section')).toBeNull();
		});

		it('clears search when clear button is clicked', () => {
			tab.display();
			tab.searchQuery = 'debug';
			tab.refreshDisplay();

			const clearBtn = container.querySelector<HTMLButtonElement>('.lumina-settings__search-clear')!;
			expect(clearBtn.classList.contains('is-hidden')).toBe(false);

			clearBtn.click();

			expect(tab.searchQuery).toBe('');
			expect(container.querySelector('.lumina-settings__search-section')).toBeNull();
		});

		describe('control element text matching (cross-window safe instanceOf)', () => {
			const invokeIsSettingItemMatch = (item: HTMLElement, query: string) => {
				const helper = tab as unknown as {
					isSettingItemMatch: (
						item: HTMLElement,
						queryTerms: string[],
						translationMap: Map<string, string>
					) => boolean;
				};
				return helper.isSettingItemMatch(item, [query.toLowerCase()], new Map());
			};

			it('matches select element selected option text', () => {
				const item = document.createElement('div');
				item.className = 'setting-item';
				const select = document.createElement('select');
				const opt1 = document.createElement('option');
				opt1.text = 'GPT-4o';
				const opt2 = document.createElement('option');
				opt2.text = 'Claude 3.5 Sonnet';
				select.appendChild(opt1);
				select.appendChild(opt2);
				select.selectedIndex = 1;
				item.appendChild(select);

				expect(invokeIsSettingItemMatch(item, 'claude')).toBe(true);
				expect(invokeIsSettingItemMatch(item, 'gpt')).toBe(false);
			});

			it('matches input element value and ignores password/hidden types', () => {
				const item = document.createElement('div');
				item.className = 'setting-item';
				const textInput = document.createElement('input');
				textInput.type = 'text';
				textInput.value = 'localhost:11434';
				item.appendChild(textInput);

				expect(invokeIsSettingItemMatch(item, '11434')).toBe(true);

				const pwItem = document.createElement('div');
				pwItem.className = 'setting-item';
				const pwInput = document.createElement('input');
				pwInput.type = 'password';
				pwInput.value = 'sk-secret-token';
				pwItem.appendChild(pwInput);

				expect(invokeIsSettingItemMatch(pwItem, 'secret')).toBe(false);
			});

			it('matches textarea element value', () => {
				const item = document.createElement('div');
				item.className = 'setting-item';
				const textarea = document.createElement('textarea');
				textarea.value = 'custom instructions prompt';
				item.appendChild(textarea);

				expect(invokeIsSettingItemMatch(item, 'instructions')).toBe(true);
			});

			it('matches button text', () => {
				const item = document.createElement('div');
				item.className = 'setting-item';
				const btn = document.createElement('button');
				btn.textContent = 'gemini-1.5-pro';
				item.appendChild(btn);

				expect(invokeIsSettingItemMatch(item, 'gemini')).toBe(true);
			});
		});

		describe('WebSearchTab warning banner live sync', () => {
			it('hides and restores the notConfigured warning immediately when typing the API key', async () => {
				const { Setting } = await import('obsidian');
				let capturedOnChange: ((val: string) => unknown) | undefined;
				const addTextSpy = vi.spyOn(Setting.prototype, 'addText').mockImplementation(function (this: InstanceType<typeof Setting>, cb) {
					const inputEl = document.createElement('input');
					const text = {
						inputEl,
						setValue: vi.fn().mockReturnThis(),
						onChange: vi.fn((fn: (val: string) => unknown) => {
							if (inputEl.type === 'password' && !capturedOnChange) capturedOnChange = fn;
							return text;
						}),
						setPlaceholder: vi.fn().mockReturnThis(),
						setDisabled: vi.fn().mockReturnThis(),
					};
					cb(text as never);
					return this;
				});

				try {
					mockPlugin.settings.webSearch.enabled = true;
					mockPlugin.settings.webSearch.activeProviderId = 'tavily';
					const tavily = mockPlugin.settings.webSearch.providers.find(p => p.type === 'tavily')!;
					tavily.apiKey = '';

					tab.activeTab = 'mcp';
					tab.display();

					// Initially 2 warning boxes: privacyWarning + notConfigured
					expect(container.querySelectorAll('.lumina-settings__info-box--warning')).toHaveLength(2);
					expect(capturedOnChange).toBeDefined();

					// Simulate typing a valid API key
					await capturedOnChange?.('tvly-key');
					expect(container.querySelectorAll('.lumina-settings__info-box--warning')).toHaveLength(1);

					// Simulate clearing the API key
					await capturedOnChange?.('   ');
					expect(container.querySelectorAll('.lumina-settings__info-box--warning')).toHaveLength(2);
				} finally {
					addTextSpy.mockRestore();
				}
			});

			it('maps legacy navigateTo("webSearch") to mcp tab and opens the Web Search accordion', () => {
				document.body.appendChild(container);
				try {
					tab.navigateTo('webSearch');
					expect(tab.activeTab).toBe('mcp');
					tab.display();

					const webSearchAccordion = container.querySelector<HTMLDetailsElement>('.lumina-web-search-accordion');
					expect(webSearchAccordion).not.toBeNull();
					expect(webSearchAccordion?.open).toBe(true);
				} finally {
					container.remove();
				}
			});

			it('hides Test Connection button for non-SearXNG providers and does not auto-ping on render', async () => {
				const { Setting } = await import('obsidian');
				let testButtonEl: HTMLButtonElement | undefined;
				const testConnectionSpy = vi.fn().mockResolvedValue({ ok: true, resultCount: 1, durationMs: 12 });
				(mockPlugin as unknown as { testWebSearchConnection?: typeof testConnectionSpy }).testWebSearchConnection = testConnectionSpy;

				const addButtonSpy = vi.spyOn(Setting.prototype, 'addButton').mockImplementation(function (this: InstanceType<typeof Setting>, cb) {
					const buttonEl = document.createElement('button');
					const btn = {
						buttonEl,
						setButtonText: vi.fn().mockImplementation((txt: string) => {
							buttonEl.textContent = txt;
							return btn;
						}),
						setIcon: vi.fn().mockReturnThis(),
						setCta: vi.fn().mockReturnThis(),
						setTooltip: vi.fn().mockReturnThis(),
						setDisabled: vi.fn().mockImplementation((disabled: boolean) => {
							buttonEl.disabled = disabled;
							return btn;
						}),
						setWarning: vi.fn().mockReturnThis(),
						onClick: vi.fn((fn: () => unknown) => {
							buttonEl.addEventListener('click', () => { void fn(); });
							return btn;
						}),
					};
					this.controlEl.appendChild(buttonEl);
					cb(btn as never);
					if (buttonEl.textContent === 'Test Connection') {
						testButtonEl = buttonEl;
					}
					return this;
				});

				try {
					mockPlugin.settings.webSearch.enabled = true;
					mockPlugin.settings.webSearch.activeProviderId = 'tavily';
					const tavily = mockPlugin.settings.webSearch.providers.find(p => p.type === 'tavily')!;
					tavily.apiKey = 'tvly-valid-key';

					tab.activeTab = 'mcp';
					tab.display();

					expect(testConnectionSpy).not.toHaveBeenCalled();
					expect(testButtonEl).toBeUndefined();
					expect(container.querySelector('.lumina-web-search-test-status')).toBeNull();
					expect(container.querySelector('.lumina-web-search-base-url')).toBeNull();
				} finally {
					addButtonSpy.mockRestore();
					delete (mockPlugin as unknown as { testWebSearchConnection?: unknown }).testWebSearchConnection;
				}
			});

			it('renders Test Connection button inline with SearXNG URL input, enforces responsive styles, and handles click/edit lifecycle', async () => {
				const { Setting } = await import('obsidian');
				let capturedUrlOnChange: ((val: string) => unknown) | undefined;
				let urlInputEl: HTMLInputElement | undefined;
				let testButtonEl: HTMLButtonElement | undefined;
				const testConnectionSpy = vi.fn()
					.mockResolvedValueOnce({ ok: true, resultCount: 1, durationMs: 42 })
					.mockResolvedValueOnce({ ok: false, durationMs: 15, error: 'ECONNREFUSED' });
				(mockPlugin as unknown as { testWebSearchConnection?: typeof testConnectionSpy }).testWebSearchConnection = testConnectionSpy;

				const addTextSpy = vi.spyOn(Setting.prototype, 'addText').mockImplementation(function (this: InstanceType<typeof Setting>, cb) {
					const inputEl = document.createElement('input');
					let isUrlInput = false;
					const text = {
						inputEl,
						setValue: vi.fn().mockReturnThis(),
						onChange: vi.fn((fn: (val: string) => unknown) => {
							if (isUrlInput) capturedUrlOnChange = fn;
							return text;
						}),
						setPlaceholder: vi.fn((ph: string) => {
							if (ph === 'http://localhost:8080') {
								isUrlInput = true;
								urlInputEl = inputEl;
							}
							return text;
						}),
						setDisabled: vi.fn().mockReturnThis(),
					};
					this.controlEl.appendChild(inputEl);
					cb(text as never);
					return this;
				});
				const addButtonSpy = vi.spyOn(Setting.prototype, 'addButton').mockImplementation(function (this: InstanceType<typeof Setting>, cb) {
					const buttonEl = document.createElement('button');
					const btn = {
						buttonEl,
						setButtonText: vi.fn().mockImplementation((txt: string) => {
							buttonEl.textContent = txt;
							return btn;
						}),
						setIcon: vi.fn().mockReturnThis(),
						setCta: vi.fn().mockReturnThis(),
						setTooltip: vi.fn().mockReturnThis(),
						setDisabled: vi.fn().mockImplementation((disabled: boolean) => {
							buttonEl.disabled = disabled;
							return btn;
						}),
						setWarning: vi.fn().mockReturnThis(),
						onClick: vi.fn((fn: () => unknown) => {
							buttonEl.addEventListener('click', () => { void fn(); });
							return btn;
						}),
					};
					this.controlEl.appendChild(buttonEl);
					cb(btn as never);
					if (buttonEl.textContent === 'Test Connection') {
						testButtonEl = buttonEl;
					}
					return this;
				});

				document.body.appendChild(container);
				try {
					mockPlugin.settings.webSearch.enabled = true;
					mockPlugin.settings.webSearch.activeProviderId = 'searxng';
					const searxng = mockPlugin.settings.webSearch.providers.find(p => p.type === 'searxng')!;
					searxng.baseUrl = 'http://localhost:8080';

					tab.activeTab = 'mcp';
					tab.display();

					const baseUrlRow = container.querySelector<HTMLElement>('.lumina-web-search-base-url');
					const statusEl = baseUrlRow?.querySelector<HTMLElement>('.lumina-web-search-test-status');
					const controlEl = baseUrlRow?.querySelector<HTMLElement>('.setting-item-control');
					expect(baseUrlRow).not.toBeNull();
					expect(statusEl).not.toBeNull();
					expect(urlInputEl).toBeDefined();
					expect(testButtonEl).toBeDefined();
					expect(controlEl?.contains(urlInputEl!)).toBe(true);
					expect(controlEl?.contains(testButtonEl!)).toBe(true);
					expect(controlEl?.style.flexWrap).toBe('wrap');
					expect(urlInputEl?.style.minWidth).toBe('0px');
					expect(testButtonEl?.style.flexShrink).toBe('0');
					expect(testButtonEl?.style.whiteSpace).toBe('nowrap');
					expect(testButtonEl?.disabled).toBe(false);
					expect(testConnectionSpy).not.toHaveBeenCalled();

					testButtonEl?.click();
					await vi.waitFor(() => {
						expect(statusEl?.textContent).toContain('42ms');
					});
					expect(testConnectionSpy).toHaveBeenCalledWith(
						expect.objectContaining({ type: 'searxng', baseUrl: 'http://localhost:8080' }),
					);

					testButtonEl?.click();
					await vi.waitFor(() => {
						expect(statusEl?.textContent).toContain('ECONNREFUSED');
					});

					await capturedUrlOnChange?.('ftp://localhost:8080');
					expect(statusEl?.textContent).toBe('');
					expect(testButtonEl?.disabled).toBe(true);

					await capturedUrlOnChange?.('http://localhost:9090');
					expect(testButtonEl?.disabled).toBe(false);
				} finally {
					container.remove();
					addTextSpy.mockRestore();
					addButtonSpy.mockRestore();
					delete (mockPlugin as unknown as { testWebSearchConnection?: unknown }).testWebSearchConnection;
				}
			});
		});

		describe('ChatTab inline autocomplete sub-settings visibility', () => {
			it('shows prompt, context length, and wait time settings only when enableAutocomplete is true', () => {
				mockPlugin.settings.connections.taskProviderId = 'prov-1';
				mockPlugin.settings.connections.taskModelId = 'gpt-4o-mini';

				tab.activeTab = 'chat';
				mockPlugin.settings.chat.enableAutocomplete = false;
				tab.display();
				expect(container.textContent).not.toContain('Autocomplete Prompt');
				expect(container.textContent).not.toContain('Autocomplete Context Length (chars)');
				expect(container.textContent).not.toContain('Autocomplete Wait Time (ms)');

				mockPlugin.settings.chat.enableAutocomplete = true;
				tab.display();
				expect(container.textContent).toContain('Autocomplete Prompt');
				expect(container.textContent).toContain('Autocomplete Context Length (chars)');
				expect(container.textContent).toContain('Autocomplete Wait Time (ms)');
			});
		});

		describe('MiscTab factoryReset full cleanup', () => {
			it('cleans up worker, indexers, storage, locales, secrets, MCP, frontmatter, and runtime stores on factory reset', async () => {
				const { ConfirmModal } = await import('../../shared/utils/modal');
				const { sessionProviderId, sessionModelId } = await import('../store/chatStore');
				const { discoveryState, addToStaging } = await import('../store/discoveryStore');
				const { getBatchState, patchBatchState } = await import('../store/batchStore');
				const { getBatchWatchState, patchBatchWatchState } = await import('../store/batchWatchStore');
				const { getHealthState, setHealthActiveTab, setHealthError } = await import('../store/healthStore');
				const { get } = await import('svelte/store');

				let confirmPromise: Promise<void> | undefined;
				const modalOpenSpy = vi.spyOn(ConfirmModal.prototype, 'open').mockImplementation(function (this: InstanceType<typeof ConfirmModal>) {
					const cb = (this as unknown as { onConfirm: () => Promise<void> }).onConfirm;
					confirmPromise = Promise.resolve(cb());
				});

				const rmdirMock = vi.fn().mockResolvedValue(undefined);
				const existsMock = vi.fn().mockResolvedValue(true);
				(mockApp as unknown as { vault: unknown }).vault = {
					configDir: '.obsidian',
					adapter: {
						exists: existsMock,
						rmdir: rmdirMock,
					},
				};
				(mockApp as unknown as { workspace: unknown }).workspace = {
					getLeavesOfType: vi.fn().mockReturnValue([]),
				};

				const indexerDestroy = vi.fn();
				const workerTerminate = vi.fn();
				const clearWatchEvents = vi.fn();
				const abortActiveBatchRun = vi.fn();
				const folderWatchDestroy = vi.fn();
				const ensureFolderWatchManager = vi.fn().mockResolvedValue(null);
				const clearFrontmatterEvents = vi.fn();
				const cleanupCliMcp = vi.fn().mockResolvedValue(undefined);
				const mcpDestroy = vi.fn().mockResolvedValue(undefined);
				const clearAllSecrets = vi.fn();
				const registerQuickActions = vi.fn();
				const updateRibbonIcon = vi.fn();

				mockPlugin.indexer = { destroy: indexerDestroy } as never;
				mockPlugin.embeddingWorker = { terminate: workerTerminate } as never;
				mockPlugin.watchManager = { clearWatchEvents } as never;
				mockPlugin.abortActiveBatchRun = abortActiveBatchRun;
				mockPlugin.folderWatchManager = { destroy: folderWatchDestroy } as never;
				mockPlugin.ensureFolderWatchManager = ensureFolderWatchManager;
				mockPlugin.frontmatterManager = { clearEvents: clearFrontmatterEvents } as never;
				mockPlugin.mcpManager = { cleanupCliMcp, destroy: mcpDestroy } as never;
				mockPlugin.settingsManager = { clearAllSecrets } as never;
				mockPlugin.commandManager = { registerQuickActions } as never;
				mockPlugin.updateRibbonIcon = updateRibbonIcon;
				mockPlugin.saveData = vi.fn().mockResolvedValue(undefined);
				mockPlugin.loadSettings = vi.fn().mockImplementation(async () => {
					mockPlugin.settings = JSON.parse(JSON.stringify(DEFAULT_SETTINGS));
					// Disable ragEnabled in mock reload so background worker init doesn't run in unit test
					mockPlugin.settings.connections.ragEnabled = false;
				});

				sessionProviderId.set('prov-old');
				sessionModelId.set('model-old');
				addToStaging({ path: 'note.md', name: 'note', tokens: 50 });
				patchBatchState({ runState: 'completed', selectedPath: 'old.md' });
				patchBatchWatchState({ dailyProcessedCount: 5, activeJobPath: 'watch.md' });
				setHealthActiveTab('tags');
				setHealthError('old-err');
				setEntitlementState({
					tier: 'pro',
					status: 'active',
					enabledFeatures: new Set(['batch-studio']),
				});

				try {
					tab.activeTab = 'misc';
					tab.display();

					const buttons = Array.from(container.querySelectorAll<HTMLButtonElement>('button'));
					const resetBtn = buttons.find((b) => b.textContent?.includes('Reset') || b.textContent?.includes('초기화'));
					expect(resetBtn).toBeDefined();

					resetBtn?.click();
					await confirmPromise;
					// Allow any nested microtasks in wrapAsync to settle
					await new Promise((r) => setTimeout(r, 20));

					expect(clearWatchEvents).toHaveBeenCalled();
					expect(abortActiveBatchRun).toHaveBeenCalled();
					expect(folderWatchDestroy).toHaveBeenCalled();
					expect(mockPlugin.folderWatchManager).toBeNull();
					expect(ensureFolderWatchManager).toHaveBeenCalledTimes(1);
					expect(indexerDestroy).toHaveBeenCalled();
					expect(mockPlugin.indexer).toBeNull();
					expect(workerTerminate).toHaveBeenCalledWith(false);
					expect(mockPlugin.embeddingWorker).toBeNull();
					expect(rmdirMock).toHaveBeenCalledWith('.obsidian/plugins/lumina/storage', true);
					expect(rmdirMock).toHaveBeenCalledWith('.obsidian/plugins/lumina/locales', true);
					expect(clearFrontmatterEvents).toHaveBeenCalled();
					expect(cleanupCliMcp).toHaveBeenCalled();
					expect(mcpDestroy).toHaveBeenCalled();
					expect(clearAllSecrets).toHaveBeenCalled();
					expect(mockPlugin.saveData).toHaveBeenCalledWith({});
					expect(mockPlugin.loadSettings).toHaveBeenCalled();
					expect(registerQuickActions).toHaveBeenCalled();
					expect(updateRibbonIcon).toHaveBeenCalled();
					expect(get(sessionProviderId)).toBeNull();
					expect(get(sessionModelId)).toBeNull();
					expect(get(discoveryState).stagedItems).toEqual([]);
					expect(getBatchState().runState).toBe('idle');
					expect(getBatchState().selectedPath).toBeNull();
					expect(getBatchWatchState().dailyProcessedCount).toBe(0);
					expect(getBatchWatchState().activeJobPath).toBeNull();
					expect(getHealthState().activeTab).toBe('overview');
					expect(getHealthState().lastError).toBeNull();
				} finally {
					resetEntitlementState();
					modalOpenSpy.mockRestore();
				}
			});
		});

		describe('Mobile compatibility rendering', () => {
			it('모바일 환경에서 RAG가 꺼져 있어도 고급 설정 활성화 시 클라우드 임베딩 모델 선택기를 표시한다', async () => {
				const { Platform } = await import('obsidian');
				const origIsMobile = Platform.isMobile;
				const origIsDesktop = Platform.isDesktop;

				try {
					(Platform as { isMobile: boolean }).isMobile = true;
					(Platform as { isDesktop: boolean }).isDesktop = false;

					mockPlugin.settings.connections.ragEnabled = false;
					mockPlugin.settings.connections.embedding = { mode: 'auto', providerId: '', modelId: '' };

					tab.activeTab = 'connections';
					tab.display();

					// 고급 설정에서 임베딩 모델 선택 드롭다운/버튼 및 모바일 경고가 렌더링되어야 함
					const warnings = container.querySelectorAll('.lumina-settings__info-box--warning');
					expect(warnings.length).toBeGreaterThanOrEqual(3); // localWarning + ragEngine mobileWarning + customEmbedding mobileWarn
				} finally {
					(Platform as { isMobile: boolean }).isMobile = origIsMobile;
					(Platform as { isDesktop: boolean }).isDesktop = origIsDesktop;
				}
			});

			it('모바일 환경에서 MCP 탭은 내장 에이전트·스킬·웹 검색을 표시하고 로컬 HTTP/외부 서버 섹션을 숨긴다', async () => {
				const { Platform } = await import('obsidian');
				const origIsMobile = Platform.isMobile;
				const origIsDesktop = Platform.isDesktop;

				try {
					(Platform as { isMobile: boolean }).isMobile = true;
					(Platform as { isDesktop: boolean }).isDesktop = false;

					tab.activeTab = 'mcp';
					tab.display();

					// 내장 에이전트 및 에이전트 스킬 섹션 헤딩(2개)과 웹 검색 아코디언은 렌더링되고 로컬/외부 서버 CTA는 없어야 함
					const headings = container.querySelectorAll('.lumina-settings__section-heading');
					expect(headings.length).toBe(2);
					expect(container.querySelector('.lumina-web-search-accordion')).not.toBeNull();
					expect(container.querySelector('.lumina-setting-cta')).toBeNull();
				} finally {
					(Platform as { isMobile: boolean }).isMobile = origIsMobile;
					(Platform as { isDesktop: boolean }).isDesktop = origIsDesktop;
				}
			});

			it('모바일에서 동기화된 데스크탑 ragEnabled=true(auto), 로컬/CLI 프로바이더, 빈 SecretStorage 키를 훼손 없이 안전하게 렌더링한다', async () => {
				const { Platform } = await import('obsidian');
				const origIsMobile = Platform.isMobile;
				const origIsDesktop = Platform.isDesktop;

				try {
					(Platform as { isMobile: boolean }).isMobile = true;
					(Platform as { isDesktop: boolean }).isDesktop = false;

					mockPlugin.settings.connections.ragEnabled = true;
					mockPlugin.settings.connections.embedding = { mode: 'auto', providerId: '', modelId: '' };
					mockPlugin.settings.connections.providers = [
						{ id: 'ol', type: 'ollama', credential: '', availableModels: ['llama3'], isVerified: true },
						{ id: 'oai', type: 'openai', credential: '', availableModels: ['gpt-4o'], isVerified: true },
					];

					tab.activeTab = 'connections';
					tab.display();

					// 1) 데스크탑 RAG 설정(ragEnabled=true)과 saveSettings가 덮어써지지 않아야 함
					expect(mockPlugin.settings.connections.ragEnabled).toBe(true);
					expect(mockPlugin.saveSettings).not.toHaveBeenCalled();

					// 2) 데스크탑 전용(ollama) 카드는 읽기 전용 안내 카드로 렌더링되고 원본 타입 유지
					const readonlyCards = container.querySelectorAll('.lumina-provider-card.is-desktop-only-mobile');
					expect(readonlyCards).toHaveLength(1);
					expect(mockPlugin.settings.connections.providers[0].type).toBe('ollama');

					// 3) SecretStorage 미동기화(credential='') 클라우드 카드는 isVerified를 훼손하지 않고 키 입력 경고를 표시
					expect(mockPlugin.settings.connections.providers[1].isVerified).toBe(true);
					const oaiCard = container.querySelectorAll('.lumina-provider-card')[1];
					expect(oaiCard.classList.contains('is-verified')).toBe(false);
					expect(oaiCard.textContent).toContain('⚠️');
				} finally {
					(Platform as { isMobile: boolean }).isMobile = origIsMobile;
					(Platform as { isDesktop: boolean }).isDesktop = origIsDesktop;
				}
			});

			it('모바일에서 Factory Reset 실행 시 동기화된 CLI MCP 설정(cleanupCliMcp)을 건드리지 않는다', async () => {
				const { Platform } = await import('obsidian');
				const { ConfirmModal } = await import('../../shared/utils/modal');
				const origIsMobile = Platform.isMobile;
				const origIsDesktop = Platform.isDesktop;

				let confirmPromise: Promise<void> | undefined;
				const modalOpenSpy = vi.spyOn(ConfirmModal.prototype, 'open').mockImplementation(function (this: InstanceType<typeof ConfirmModal>) {
					const cb = (this as unknown as { onConfirm: () => Promise<void> }).onConfirm;
					confirmPromise = Promise.resolve(cb());
				});

				(mockApp as unknown as { vault: unknown }).vault = {
					configDir: '.obsidian',
					adapter: {
						exists: vi.fn().mockResolvedValue(false),
						rmdir: vi.fn().mockResolvedValue(undefined),
					},
				};
				(mockApp as unknown as { workspace: unknown }).workspace = {
					getLeavesOfType: vi.fn().mockReturnValue([]),
				};

				const cleanupCliMcp = vi.fn().mockResolvedValue(undefined);
				const mcpDestroy = vi.fn().mockResolvedValue(undefined);
				mockPlugin.mcpManager = { cleanupCliMcp, destroy: mcpDestroy } as never;
				mockPlugin.settingsManager = { clearAllSecrets: vi.fn() } as never;
				mockPlugin.commandManager = { registerQuickActions: vi.fn() } as never;
				mockPlugin.saveData = vi.fn().mockResolvedValue(undefined);
				mockPlugin.loadSettings = vi.fn().mockImplementation(async () => {
					mockPlugin.settings = JSON.parse(JSON.stringify(DEFAULT_SETTINGS));
					mockPlugin.settings.connections.ragEnabled = false;
				});

				try {
					(Platform as { isMobile: boolean }).isMobile = true;
					(Platform as { isDesktop: boolean }).isDesktop = false;

					tab.activeTab = 'misc';
					tab.display();

					const resetBtn = Array.from(container.querySelectorAll<HTMLButtonElement>('button'))
						.find((b) => b.textContent?.includes('Reset') || b.textContent?.includes('초기화'));
					resetBtn?.click();
					await confirmPromise;
					await new Promise((r) => setTimeout(r, 20));

					expect(cleanupCliMcp).not.toHaveBeenCalled();
					expect(mcpDestroy).toHaveBeenCalled();
				} finally {
					modalOpenSpy.mockRestore();
					(Platform as { isMobile: boolean }).isMobile = origIsMobile;
					(Platform as { isDesktop: boolean }).isDesktop = origIsDesktop;
				}
			});

			it('모바일에서 custom 로컬 임베딩(ollama) 잠금 및 custom→auto 전환 시 실행 중인 인덱서를 정리한다', async () => {
				const { Platform } = await import('obsidian');
				const { get } = await import('svelte/store');
				const origIsMobile = Platform.isMobile;
				const origIsDesktop = Platform.isDesktop;

				const indexerDestroy = vi.fn();
				const workerTerminate = vi.fn();
				const clearWatchEvents = vi.fn();
				mockPlugin.indexer = { destroy: indexerDestroy } as never;
				mockPlugin.embeddingWorker = { terminate: workerTerminate } as never;
				mockPlugin.watchManager = { clearWatchEvents } as never;
				setIndexingStatus('ready');

				let capturedEmbeddingOnChange: ((val: string) => Promise<void>) | undefined;
				const modelSelSpy = vi.spyOn(tab, 'addModelSelector').mockImplementation(
					(_setting, options, _curVal, _curLabel, onChange) => {
						// customEmbedding 선택기는 항상 'auto' 옵션을 포함함
						if (options.some((o) => o.value === 'auto')) {
							capturedEmbeddingOnChange = onChange;
						}
					},
				);

				try {
					(Platform as { isMobile: boolean }).isMobile = true;
					(Platform as { isDesktop: boolean }).isDesktop = false;

					mockPlugin.settings.connections.ragEnabled = true;
					mockPlugin.settings.connections.providers = [
						{ id: 'ol', type: 'ollama', credential: '', baseUrl: 'http://localhost:11434', availableModels: ['nomic-embed'], isVerified: true },
						{ id: 'oai', type: 'openai', credential: 'sk', availableModels: ['text-embedding-3-small'], isVerified: true },
					];
					mockPlugin.settings.connections.embedding = {
						mode: 'custom',
						providerId: 'ol',
						modelId: 'nomic-embed',
					};

					tab.activeTab = 'connections';
					tab.display();

					// 1) custom 대상이 동기화된 로컬(ollama)이면 RAG 카드가 비활성 잠금 처리
					const activeCards = container.querySelectorAll('.lumina-feature-card.is-active');
					expect(activeCards).toHaveLength(0);

					// 2) custom → auto 전환 시 인덱서·워커·감시기가 정리되고 ragEnabled 원본은 보존됨
					await capturedEmbeddingOnChange?.('auto');
					expect(clearWatchEvents).toHaveBeenCalled();
					expect(indexerDestroy).toHaveBeenCalled();
					expect(workerTerminate).toHaveBeenCalled();
					expect(mockPlugin.indexer).toBeNull();
					expect(mockPlugin.embeddingWorker).toBeNull();
					expect(get(indexingState).status).toBe('idle');
					expect(mockPlugin.settings.connections.ragEnabled).toBe(true);
				} finally {
					modelSelSpy.mockRestore();
					setIndexingStatus('idle');
					(Platform as { isMobile: boolean }).isMobile = origIsMobile;
					(Platform as { isDesktop: boolean }).isDesktop = origIsDesktop;
				}
			});

			it('모바일에서 RagTab 모바일 경고, Agent 데스크탑 프로바이더 필터, Chat/QuickAction/SendMode/Voice 경고를 렌더링한다', async () => {
				const { Platform } = await import('obsidian');
				const origIsMobile = Platform.isMobile;
				const origIsDesktop = Platform.isDesktop;

				const capturedToggles: Array<{ setValue: ReturnType<typeof vi.fn>; setDisabled: ReturnType<typeof vi.fn>; onChangeCb?: (v: boolean) => Promise<void> }> = [];
				const addToggleSpy = vi.spyOn(Setting.prototype, 'addToggle').mockImplementation(function (this: Setting, cb) {
					const toggleObj: {
						setValue: ReturnType<typeof vi.fn>;
						setDisabled: ReturnType<typeof vi.fn>;
						onChange: ReturnType<typeof vi.fn>;
						onChangeCb?: (v: boolean) => Promise<void>;
					} = {
						setValue: vi.fn().mockReturnThis(),
						setDisabled: vi.fn().mockReturnThis(),
						onChange: vi.fn().mockImplementation((fn: (v: boolean) => Promise<void>) => {
							toggleObj.onChangeCb = fn;
							return toggleObj;
						}),
					};
					capturedToggles.push(toggleObj);
					cb(toggleObj as never);
					return this;
				});

				try {
					(Platform as { isMobile: boolean }).isMobile = true;
					(Platform as { isDesktop: boolean }).isDesktop = false;

					// 1) RagTab: ragEnabled=true & auto 모드일 때 모바일 경고 표시
					mockPlugin.settings.connections.ragEnabled = true;
					mockPlugin.settings.connections.embedding = { mode: 'auto', providerId: '', modelId: '' };
					tab.activeTab = 'rag';
					tab.display();
					expect(container.querySelectorAll('.lumina-settings__info-box--warning').length).toBeGreaterThanOrEqual(1);

					// 2) AgentSection: 프로바이더 유무와 무관하게 에이전트 선호 설정 토글이 정상 동작
					mockPlugin.settings.connections.providers = [
						{ id: 'ol', type: 'ollama', credential: '', availableModels: ['llama3'], isVerified: true },
					];
					mockPlugin.settings.chat.agentEnabled = false;
					capturedToggles.length = 0;
					tab.activeTab = 'mcp';
					tab.display();
					await capturedToggles[0]?.onChangeCb?.(true);
					expect(mockPlugin.settings.chat.agentEnabled).toBe(true);

					// 3) ChatTab: SendMode 모바일 안내 및 자동완성 토글 잠금 + 원본 enableAutocomplete 보존 + 하위 설정 숨김
					mockPlugin.settings.connections.providers = [
						{ id: 'oai', type: 'openai', credential: 'sk', availableModels: ['gpt-4o-mini'], isVerified: true },
					];
					mockPlugin.settings.connections.taskProviderId = 'oai';
					mockPlugin.settings.connections.taskModelId = 'gpt-4o-mini';
					mockPlugin.settings.chat.enableAutocomplete = true;
					tab.activeTab = 'chat';
					tab.display();
					expect(mockPlugin.settings.chat.enableAutocomplete).toBe(true);
					expect(container.textContent).not.toContain('Autocomplete Prompt');
					expect(container.textContent).toContain('tap the send button');

					// 4) VoiceSettingsSection: 동기화된 sttMode='local-whisper' 시 라벨 옵션 유지 및 경고 박스 표시
					setEntitlementState({
						tier: 'pro',
						status: 'active',
						enabledFeatures: new Set(['voice-note']),
					});
					mockPlugin.settings.voiceNote = { sttMode: 'local-whisper' };
					tab.activeTab = 'workflows';
					tab.display();
					const sttSelect = Array.from(container.querySelectorAll('select')).find((sel) =>
						Array.from(sel.options).some((opt) => opt.value === 'provider'),
					);
					expect(sttSelect).toBeDefined();
					expect(sttSelect?.value).toBe('local-whisper');
					expect(container.querySelectorAll('.lumina-settings__info-box--warning').length).toBeGreaterThanOrEqual(1);
				} finally {
					addToggleSpy.mockRestore();
					resetEntitlementState();
					(Platform as { isMobile: boolean }).isMobile = origIsMobile;
					(Platform as { isDesktop: boolean }).isDesktop = origIsDesktop;
				}
			});
		});

		describe('Voice-to-Note Pro 설정 완전 은닉 게이트', () => {
			it('voice-note 권한이 비활성(기본)이면 Workflows 탭과 설정 검색에서 관련 항목이 전혀 노출되지 않는다', () => {
				resetEntitlementState();
				setReleasedFeatures([]);
				try {
					tab.activeTab = 'workflows';
					tab.display();
					expect(container.textContent).not.toContain('Voice to Note');

					// 설정 검색에서도 노출되지 않아야 함
					tab.searchQuery = 'voice';
					tab.refreshDisplay();
					expect(container.textContent).not.toContain('Voice to Note');

					tab.searchQuery = 'whisper';
					tab.refreshDisplay();
					const visibleWhisperItems = Array.from(
						container.querySelectorAll<HTMLElement>('.setting-item'),
					).filter(
						(el) =>
							el.style.display !== 'none' &&
							(el.textContent ?? '').toLowerCase().includes('speech-to-text'),
					);
					expect(visibleWhisperItems).toHaveLength(0);

					// 권한 활성화 시 Workflows 탭에 Voice 설정이 렌더링되고, 해제 시 다시 숨겨짐
					setEntitlementState({
						tier: 'pro',
						status: 'active',
						enabledFeatures: new Set(['voice-note']),
						releasedFeatures: new Set(),
					});
					tab.searchQuery = '';
					tab.activeTab = 'workflows';
					tab.display();
					expect(container.textContent).toContain('Voice to Note');

					resetEntitlementState();
					setReleasedFeatures([]);
					tab.display();
					expect(container.textContent).not.toContain('Voice to Note');
					expect(container.textContent).not.toContain('WebGPU Acceleration for Local Whisper');
				} finally {
					resetEntitlementState();
				}
			});

			it('데스크톱 환경에서만 로컬 임베딩 및 로컬 Whisper WebGPU 가속 옵션을 노출한다', async () => {
				const { Platform } = await import('obsidian');
				const origIsMobile = Platform.isMobile;
				const origIsDesktop = Platform.isDesktop;

				try {
					(Platform as { isMobile: boolean }).isMobile = false;
					(Platform as { isDesktop: boolean }).isDesktop = true;

					// 1) Connections 탭 인라인 고급 접기 + auto 모드에서 임베딩 WebGPU 토글 노출
					mockPlugin.settings.connections.ragEnabled = true;
					mockPlugin.settings.connections.embedding = { mode: 'auto', providerId: '', modelId: '' };
					tab.activeTab = 'connections';
					tab.display();
					expect(container.textContent).toContain('WebGPU Acceleration for Local Embeddings');

					// 모바일에서는 숨겨짐
					(Platform as { isMobile: boolean }).isMobile = true;
					(Platform as { isDesktop: boolean }).isDesktop = false;
					tab.display();
					expect(container.textContent).not.toContain('WebGPU Acceleration for Local Embeddings');

					// 2) 데스크톱 + voice-note Pro 활성 시 Workflows 탭에서 로컬 Whisper WebGPU 토글 노출
					(Platform as { isMobile: boolean }).isMobile = false;
					(Platform as { isDesktop: boolean }).isDesktop = true;
					setEntitlementState({
						tier: 'pro',
						status: 'active',
						enabledFeatures: new Set(['voice-note']),
					});
					mockPlugin.settings.voiceNote = { sttMode: 'local-whisper' };
					tab.activeTab = 'workflows';
					tab.display();
					expect(container.textContent).toContain('WebGPU Acceleration for Local Whisper');
				} finally {
					resetEntitlementState();
					(Platform as { isMobile: boolean }).isMobile = origIsMobile;
					(Platform as { isDesktop: boolean }).isDesktop = origIsDesktop;
				}
			});
		});

		describe('navigateTo 섹션 스크롤 및 open()+openTabById() 연속 호출 방어', () => {
			it('navigateTo 직후 display() → hide() → display()가 동기 연속 호출되어도 이전 하단 scrollTop을 복원하지 않고 대상 섹션으로 스크롤한다', () => {
				vi.useFakeTimers();
				const rafCallbacks = new Map<number, FrameRequestCallback>();
				let nextRafId = 1;
				const rafSpy = vi
					.spyOn(window, 'requestAnimationFrame')
					.mockImplementation((cb: FrameRequestCallback) => {
						const id = nextRafId++;
						rafCallbacks.set(id, cb);
						return id;
					});
				const cafSpy = vi
					.spyOn(window, 'cancelAnimationFrame')
					.mockImplementation((id: number) => {
						rafCallbacks.delete(id);
					});

				document.body.appendChild(container);
				const scrollToSpy = vi.fn((opts: ScrollToOptions | number, y?: number) => {
					if (typeof opts === 'number') {
						container.scrollTop = y ?? 0;
					} else if (typeof opts.top === 'number') {
						container.scrollTop = opts.top;
					}
				});
				Object.defineProperty(container, 'scrollTo', {
					value: scrollToSpy,
					configurable: true,
				});
				Object.defineProperty(container, 'scrollHeight', { value: 2400, configurable: true });
				Object.defineProperty(container, 'clientHeight', { value: 600, configurable: true });
				container.getBoundingClientRect = () =>
					({ top: 100, height: 600, bottom: 700, left: 0, right: 800, width: 800, x: 0, y: 100, toJSON: () => ({}) }) as DOMRect;

				try {
					// 직전에 Lumina 설정 탭이 맨 아래까지 스크롤되어 있던 상태 시뮬레이션
					container.scrollTop = 1800;

					// 채팅뷰에서 메모리 설정 열기: navigateTo → open()(=display) → openTabById()(=hide + display)
					tab.navigateTo('chat', '.lumina-memory-settings-card');
					tab.display();
					tab.hide();
					tab.display();

					// 새로 렌더된 메모리 카드의 직전 섹션 제목 위치 모킹
					const card = container.querySelector<HTMLElement>('.lumina-memory-settings-card');
					expect(card).not.toBeNull();
					const anchor = card?.previousElementSibling as HTMLElement;
					expect(anchor?.classList.contains('lumina-settings__section-heading')).toBe(true);
					anchor.getBoundingClientRect = () => {
						const top = 700 - container.scrollTop;
						return { top, height: 28, bottom: top + 28, left: 0, right: 780, width: 780, x: 0, y: top, toJSON: () => ({}) } as DOMRect;
					};
					const nav = container.querySelector<HTMLElement>('.lumina-settings__nav');
					if (nav) {
						nav.getBoundingClientRect = () =>
							({ top: 100, height: 44, bottom: 144, left: 0, right: 780, width: 780, x: 0, y: 100, toJSON: () => ({}) }) as DOMRect;
					}

					// 첫 번째 display()의 rAF는 hide()에서 취소되었으므로 활성 rAF는 1개만 남아야 함
					expect(cafSpy).toHaveBeenCalled();
					expect(rafCallbacks.size).toBe(1);

					// rAF 실행 → nextTop = 1800 + (-1100 - 100) - 44 - 16 = 540
					for (const cb of Array.from(rafCallbacks.values())) {
						cb(16);
					}
					expect(scrollToSpy).toHaveBeenCalledWith({ top: 540, behavior: 'smooth' });
					expect(container.scrollTop).toBe(540);
					expect(card?.classList.contains('is-nav-highlighted')).toBe(true);

					// 80ms 재보정 타이머 완료
					vi.advanceTimersByTime(80);
					expect(container.scrollTop).toBe(540);
				} finally {
					rafSpy.mockRestore();
					cafSpy.mockRestore();
					container.remove();
					vi.useRealTimers();
				}
			});

			it('동기 턴 종료 후 사용자가 설정을 닫아 hide()가 호출되면 예약 스크롤을 정상적으로 정리한다', async () => {
				vi.useFakeTimers();
				document.body.appendChild(container);
				const scrollToSpy = vi.fn();
				Object.defineProperty(container, 'scrollTo', { value: scrollToSpy, configurable: true });
				Object.defineProperty(container, 'scrollHeight', { value: 2400, configurable: true });
				Object.defineProperty(container, 'clientHeight', { value: 600, configurable: true });

				try {
					tab.navigateTo('chat', '.lumina-memory-settings-card');
					// 마이크로태스크 턴 경과 (openSettingsTab 호출 완료 이후 시점)
					await Promise.resolve();

					tab.hide();
					tab.display();
					vi.advanceTimersByTime(100);

					expect(scrollToSpy).not.toHaveBeenCalled();
				} finally {
					container.remove();
					vi.useRealTimers();
				}
			});

			it('selector 없는 navigateTo 직후 display() → hide() → display() 호출 시 이전 스크롤 위치를 상단(0)으로 초기화한다', () => {
				document.body.appendChild(container);
				try {
					container.scrollTop = 1500;
					tab.navigateTo('connections');
					tab.display();
					tab.hide();
					tab.display();

					expect(container.scrollTop).toBe(0);
				} finally {
					container.remove();
				}
			});

			it('selector 없는 navigateTo로 열린 뒤 스크롤을 내리고 첫 refreshDisplay(예: LLM 연결 추가)를 호출해도 최상단으로 튀지 않고 스크롤을 유지한다', async () => {
				document.body.appendChild(container);
				try {
					container.scrollTop = 1500;
					tab.navigateTo('connections');
					tab.display();
					tab.hide();
					tab.display();
					expect(container.scrollTop).toBe(0);

					// 마이크로태스크 턴 경과 (openSettingsTab 호출 완료 이후 시점)
					await Promise.resolve();

					// 사용자가 아래로 스크롤한 뒤 새 LLM 연결 추가 등으로 refreshDisplay() 호출
					container.scrollTop = 480;
					tab.refreshDisplay();

					expect(container.scrollTop).toBe(480);
				} finally {
					container.remove();
				}
			});
		});

		describe('Misc 탭 Lumina Pro 라이선스 섹션', () => {
			it('미인증/인증됨/오프라인 유예 상태를 Misc 탭 최상단에 렌더링하고 설정 검색에서 찾을 수 있다', () => {
				resetEntitlementState();
				const activateSpy = vi.fn().mockResolvedValue({ ok: true });
				const revalidateSpy = vi.fn().mockResolvedValue({ ok: true });
				const deactivateSpy = vi.fn().mockResolvedValue({ ok: true });
				(mockPlugin as unknown as { licenseManager?: unknown }).licenseManager = {
					activate: activateSpy,
					revalidate: revalidateSpy,
					deactivate: deactivateSpy,
					getCheckoutUrl: () => 'https://polar.sh/lumina/buy',
					getPortalUrl: () => 'https://polar.sh/lumina/portal',
					isSandboxMode: () => false,
				};

				try {
					tab.activeTab = 'misc';
					tab.display();

					const licenseSection = container.querySelector('.lumina-license-section');
					expect(licenseSection).not.toBeNull();
					expect(licenseSection?.textContent).toContain('License Key');
					expect(licenseSection?.textContent).toContain('Activate Key');
					expect(licenseSection?.textContent).toContain('Purchase Pro');
					expect(licenseSection?.textContent).toContain('Manage Key (Polar)');

					// 설정 검색에서 license 검색 시 매칭됨
					tab.searchQuery = 'license';
					tab.refreshDisplay();
					expect(container.querySelector('.lumina-license-section')).not.toBeNull();
					expect(container.textContent).toContain('Lumina Pro License');

					// 인증 활성(오프라인 유예) 상태 렌더링 확인
					setEntitlementState({
						tier: 'pro',
						status: 'active',
						enabledFeatures: new Set(['split-chat', 'batch-studio', 'voice-note']),
						maskedKey: 'LUMI••••9999',
						activationsCount: 1,
						limitActivations: 3,
						verifiedAt: 1_700_000_000_000,
						isOfflineGrace: true,
						graceDaysRemaining: 19,
					});
					tab.searchQuery = '';
					tab.activeTab = 'misc';
					tab.display();

					const activeSection = container.querySelector('.lumina-license-section');
					expect(activeSection?.textContent).toContain('PRO ACTIVE (Offline)');
					expect(activeSection?.textContent).toContain('LUMI••••9999');
					expect(activeSection?.textContent).toContain('1 / 3');
					expect(activeSection?.textContent).toContain('Refresh Status');
					expect(activeSection?.textContent).toContain('Deactivate Device');
					expect(activeSection?.textContent).toContain('Manage Key (Polar)');
				} finally {
					resetEntitlementState();
				}
			});

			it('Misc 탭이 열린 상태에서 entitlementStore 변경 시 즉시 재렌더링되고 hide 후에는 구독을 해제한다', () => {
				resetEntitlementState();
				document.body.appendChild(container);
				try {
					tab.activeTab = 'misc';
					tab.display(false);

					expect(container.querySelector('.lumina-license-badge.is-active')).toBeNull();

					// 모달·백그라운드 검증 등에서 스토어 상태가 바뀌면 Misc 탭 DOM이 즉시 갱신되어야 함
					setEntitlementState({
						tier: 'pro',
						status: 'active',
						enabledFeatures: new Set(['split-chat', 'batch-studio', 'voice-note']),
						maskedKey: 'LUMI••••AUTO',
						limitActivations: 3,
						verifiedAt: 1_700_000_000_000,
					});

					const activeSection = container.querySelector('.lumina-license-section');
					expect(activeSection?.querySelector('.lumina-license-badge.is-active')).not.toBeNull();
					expect(activeSection?.textContent).toContain('LUMI••••AUTO');

					// hide() 이후에는 스토어 변경 시 다시 렌더링하지 않아야 함
					tab.hide();
					const refreshSpy = vi.spyOn(tab, 'refreshDisplay');
					resetEntitlementState();
					expect(refreshSpy).not.toHaveBeenCalled();
				} finally {
					container.remove();
					resetEntitlementState();
				}
			});

			it('검색 모드에서 entitlementStore 변경 시 검색 입력창 DOM·포커스를 유지한 채 본문만 즉시 갱신한다', () => {
				vi.useFakeTimers();
				resetEntitlementState();
				document.body.appendChild(container);
				try {
					tab.activeTab = 'connections';
					tab.display(false);

					const searchInput = container.querySelector<HTMLInputElement>('.lumina-settings__search-input');
					expect(searchInput).not.toBeNull();
					searchInput!.focus();
					searchInput!.value = 'Lumina Pro';
					searchInput!.dispatchEvent(new Event('input', { bubbles: true }));
					vi.advanceTimersByTime(160);

					expect(tab.searchQuery).toBe('Lumina Pro');
					expect(container.querySelector('.lumina-license-badge.is-active')).toBeNull();

					setEntitlementState({
						tier: 'pro',
						status: 'active',
						enabledFeatures: new Set(['split-chat', 'batch-studio', 'voice-note']),
						maskedKey: 'LUMI••••SRCH',
						limitActivations: 3,
						verifiedAt: 1_700_000_000_000,
					});

					// 검색 입력창 엘리먼트가 교체되지 않고 유지되어야 함
					const afterInput = container.querySelector<HTMLInputElement>('.lumina-settings__search-input');
					expect(afterInput).toBe(searchInput);
					expect(document.activeElement).toBe(searchInput);

					const activeSection = container.querySelector('.lumina-license-section');
					expect(activeSection?.querySelector('.lumina-license-badge.is-active')).not.toBeNull();
					expect(activeSection?.textContent).toContain('LUMI••••SRCH');
				} finally {
					tab.hide();
					container.remove();
					resetEntitlementState();
					vi.useRealTimers();
				}
			});
		});

		describe('아코디언·고급 접기 검색/네비게이션 및 통합 리본 칩·RAG 기본 상태', () => {
			it('검색 시 매칭되는 아코디언만 자동 펼치고 비매칭 아코디언은 숨기며 openSections를 오염시키지 않는다', () => {
				tab.display();
				tab.searchQuery = 'whisper';
				tab.refreshDisplay();

				const voiceAccordion = container.querySelector<HTMLDetailsElement>('.lumina-voice-accordion');
				const canvasAccordion = container.querySelector<HTMLDetailsElement>('.lumina-canvas-accordion');
				expect(voiceAccordion).not.toBeNull();
				expect(voiceAccordion?.open).toBe(true);
				expect(voiceAccordion?.style.display).not.toBe('none');
				expect(canvasAccordion?.style.display).toBe('none');

				// 검색 중 자동 펼침이 openSections 상태를 덮어쓰지 않아야 함
				voiceAccordion?.dispatchEvent(new Event('toggle'));
				expect(tab.openSections.get('workflow-voice')).toBeUndefined();

				// 검색 초기화 후 workflows 탭에서 기본 접힘 상태 유지
				tab.searchQuery = '';
				tab.activeTab = 'workflows';
				tab.refreshDisplay();
				const normalVoice = container.querySelector<HTMLDetailsElement>('.lumina-voice-accordion');
				expect(normalVoice?.open).toBe(false);
			});

			it('navigateTo가 인라인 고급 접기 내부 요소를 대상으로 호출되면 조상 <details>를 자동으로 펼치고 하이라이트한다', () => {
				vi.useFakeTimers();
				document.body.appendChild(container);
				try {
					tab.navigateTo('chat', '.lumina-reasoning-effort-setting', { requireAdvanced: true });
					tab.display();

					const advDetails = container.querySelector<HTMLDetailsElement>('[data-accordion-id="chat-advanced-params"]');
					const targetEl = container.querySelector<HTMLElement>('.lumina-reasoning-effort-setting');
					expect(advDetails).not.toBeNull();
					expect(advDetails?.open).toBe(true);
					expect(tab.openSections.get('chat-advanced-params')).toBe(true);

					vi.advanceTimersByTime(100);
					expect(targetEl?.classList.contains('is-nav-highlighted')).toBe(true);
				} finally {
					container.remove();
					vi.useRealTimers();
				}
			});

			it('workflows 탭이 열린 상태에서 entitlementStore 변경 시 즉시 재렌더링된다', () => {
				resetEntitlementState();
				document.body.appendChild(container);
				try {
					tab.activeTab = 'workflows';
					tab.display(false);

					expect(container.querySelectorAll('.lumina-pro-badge-inline').length).toBeGreaterThan(0);

					setEntitlementState({
						tier: 'pro',
						status: 'active',
						enabledFeatures: new Set(['voice-note', 'source-capture', 'deep-research', 'daily-note']),
					});

					expect(container.querySelectorAll('.lumina-pro-badge-inline')).toHaveLength(0);
				} finally {
					tab.hide();
					container.remove();
					resetEntitlementState();
				}
			});

			it('misc 탭의 통합 리본 칩 7종 클릭 시 각 설정이 저장되고 updateRibbonIcon이 호출된다', async () => {
				const updateRibbonIcon = vi.fn();
				mockPlugin.updateRibbonIcon = updateRibbonIcon;

				tab.activeTab = 'misc';
				tab.display();

				const chips = Array.from(container.querySelectorAll<HTMLButtonElement>('.lumina-ribbon-chip'));
				expect(chips).toHaveLength(7);

				const prevChat = mockPlugin.settings.misc.showRibbonIcon;
				const prevGraph = mockPlugin.settings.misc.showGraphRibbonIcon;
				const prevBatch = Boolean(mockPlugin.settings.misc.showBatchRibbonIcon);
				const prevVoice = mockPlugin.settings.voiceNote?.showRibbonIcon ?? false;
				const prevCapture = mockPlugin.settings.sourceCapture?.showRibbonIcon ?? false;
				const prevResearch = mockPlugin.settings.deepResearch?.showRibbonIcon ?? false;
				const prevDaily = mockPlugin.settings.dailyNote?.showRibbonIcon ?? false;

				for (const chip of chips) {
					chip.click();
				}
				await new Promise((r) => setTimeout(r, 20));

				expect(mockPlugin.settings.misc.showRibbonIcon).toBe(!prevChat);
				expect(mockPlugin.settings.misc.showGraphRibbonIcon).toBe(!prevGraph);
				expect(Boolean(mockPlugin.settings.misc.showBatchRibbonIcon)).toBe(!prevBatch);
				expect(mockPlugin.settings.voiceNote?.showRibbonIcon).toBe(!prevVoice);
				expect(mockPlugin.settings.sourceCapture?.showRibbonIcon).toBe(!prevCapture);
				expect(mockPlugin.settings.deepResearch?.showRibbonIcon).toBe(!prevResearch);
				expect(mockPlugin.settings.dailyNote?.showRibbonIcon).toBe(!prevDaily);
				expect(updateRibbonIcon).toHaveBeenCalledTimes(7);
			});

			it('rag 탭 기본 화면에 인덱싱 상태와 재인덱싱·초기화 버튼이 노출되고 청킹·필터는 아코디언에 배치된다', () => {
				tab.activeTab = 'rag';
				tab.display();

				expect(container.querySelector('.lumina-rag-status')).not.toBeNull();
				expect(container.querySelector('.lumina-setting-cta')).not.toBeNull();
				const chunkAccordion = container.querySelector<HTMLDetailsElement>('.lumina-rag-chunking-accordion');
				const filterAccordion = container.querySelector<HTMLDetailsElement>('.lumina-rag-filter-accordion');
				expect(chunkAccordion).not.toBeNull();
				expect(filterAccordion).not.toBeNull();
				expect(chunkAccordion?.open).toBe(false);
				expect(filterAccordion?.open).toBe(false);
			});

			it('데스크톱에서 ragEnabled가 false면 임베딩 고급 접기를 렌더링하지 않고 embedding 검색 시 빈 details를 노출하지 않는다', () => {
				mockPlugin.settings.connections.ragEnabled = false;
				tab.activeTab = 'connections';
				tab.display();

				expect(container.querySelector('[data-accordion-id="connections-rag-embedding"]')).toBeNull();

				tab.searchQuery = 'embedding';
				tab.refreshDisplay();

				expect(container.querySelector('[data-accordion-id="connections-rag-embedding"]')).toBeNull();
				const visibleDetails = Array.from(container.querySelectorAll<HTMLDetailsElement>('details'))
					.filter((d) => d.style.display !== 'none');
				for (const d of visibleDetails) {
					const hasVisibleItem = Array.from(d.querySelectorAll<HTMLElement>('.setting-item'))
						.some((item) => item.style.display !== 'none');
					expect(hasVisibleItem).toBe(true);
				}
			});

			it('비활성 기능(장기메모리·스킬·로컬 MCP)도 검색 시 하위 옵션을 노출하되 매니저 초기화 부작용을 일으키지 않는다', () => {
				mockPlugin.settings.memory = {
					enabled: false,
					writeMode: 'auto',
					rootPath: 'Lumina/Memory',
					maxTotalTokens: 2000,
				};
				mockPlugin.settings.skills = {
					enabled: false,
					paths: ['Lumina/Skills'],
					disabledSkills: [],
				};
				mockPlugin.settings.mcp.serverEnabled = false;
				const ensureMemoryManager = vi.fn();
				const ensureSkillManager = vi.fn();
				(mockPlugin as unknown as Record<string, unknown>).ensureMemoryManager = ensureMemoryManager;
				(mockPlugin as unknown as Record<string, unknown>).ensureSkillManager = ensureSkillManager;

				// 1) 장기메모리 하위 옵션 검색
				tab.searchQuery = 'Max Token Budget';
				tab.display();
				expect(ensureMemoryManager).not.toHaveBeenCalled();
				expect(container.querySelector<HTMLElement>('.lumina-memory-settings-card')).not.toBeNull();
				expect(container.querySelector<HTMLElement>('.lumina-memory-settings-card')?.style.display).not.toBe('none');

				// 2) Agent Skills 하위 옵션 검색
				tab.searchQuery = 'Skill Folders';
				tab.refreshDisplay();
				expect(ensureSkillManager).not.toHaveBeenCalled();
				const visibleSkillNames = Array.from(container.querySelectorAll<HTMLElement>('.setting-item'))
					.filter((el) => el.style.display !== 'none')
					.map((el) => el.querySelector('.setting-item-name')?.textContent ?? '');
				expect(visibleSkillNames.some((n) => n.includes('Skill Folders'))).toBe(true);

				// 3) 로컬 MCP 서버 포트 검색
				tab.searchQuery = 'Server Port';
				tab.refreshDisplay();
				const visibleNames = Array.from(container.querySelectorAll<HTMLElement>('.setting-item'))
					.filter((el) => el.style.display !== 'none')
					.map((el) => el.querySelector('.setting-item-name')?.textContent ?? '');
				expect(visibleNames.some((n) => n.includes('Server Port'))).toBe(true);
			});

			it('고급 설정 승격 및 소그룹/중복 정리(Canvas·Chat·RAG·Frontmatter)가 올바르게 배치된다', () => {
				// 1) Workflows: Canvas 기본 4개(layout/depth 포함) vs 고급 4개, Frontmatter 중복 헤딩 제거
				tab.activeTab = 'workflows';
				tab.display();

				const canvasCard = container.querySelector('.lumina-canvas-accordion');
				const canvasAdv = container.querySelector('[data-accordion-id="workflow-canvas-advanced"]');
				expect(canvasCard).not.toBeNull();
				expect(canvasAdv).not.toBeNull();
				const directCanvasItems = Array.from(canvasCard!.querySelectorAll('.lumina-accordion-card__body > .setting-item'));
				expect(directCanvasItems).toHaveLength(4);
				expect(canvasAdv!.querySelectorAll('.setting-item')).toHaveLength(4);

				const headings = Array.from(container.querySelectorAll('.lumina-settings__section-heading'))
					.map((el) => el.textContent ?? '');
				expect(headings.some((h) => h.includes('Auto-generate Frontmatter'))).toBe(false);

				// 2) Chat: responseLanguage는 고급 접기 바깥 기본 영역에 배치
				tab.activeTab = 'chat';
				tab.refreshDisplay();
				const respLangEl = container.querySelector('.lumina-response-language-setting');
				const chatAdv = container.querySelector('[data-accordion-id="chat-advanced-params"]');
				expect(respLangEl).not.toBeNull();
				expect(chatAdv?.contains(respLangEl)).toBe(false);

				// 3) RAG: syncMode는 기본 영역에, 청킹 아코디언은 2개 소그룹 타이틀을 가지며 검색 시 숨겨짐
				tab.activeTab = 'rag';
				tab.refreshDisplay();
				const chunkAccordion = container.querySelector('.lumina-rag-chunking-accordion');
				expect(chunkAccordion).not.toBeNull();
				expect(chunkAccordion?.textContent).not.toContain('Indexing Sync');
				expect(chunkAccordion?.querySelectorAll('.lumina-accordion-card__group-title')).toHaveLength(2);

				tab.searchQuery = 'Top-K';
				tab.refreshDisplay();
				const groupTitles = Array.from(container.querySelectorAll<HTMLElement>('.lumina-accordion-card__group-title'));
				expect(groupTitles.length).toBeGreaterThan(0);
				for (const gt of groupTitles) {
					expect(gt.style.display).toBe('none');
				}
			});

			it('Canvas·RAG·WebSearch 아코디언 내부 값 변경 시 refreshDisplay 없이 헤더 요약을 즉시 갱신한다', async () => {
				const textCallbacks = new Map<string, (val: string) => void | Promise<void>>();
				const dropdownCallbacks = new Map<string, (val: string) => void | Promise<void>>();
				const sliderCallbacks = new Map<string, (val: number) => void | Promise<void>>();
				const toggleCallbacks = new Map<string, (val: boolean) => void | Promise<void>>();

				const origAddText = Setting.prototype.addText;
				const origAddDropdown = Setting.prototype.addDropdown;
				const origAddSlider = Setting.prototype.addSlider;
				const origAddToggle = Setting.prototype.addToggle;

				try {
					vi.spyOn(Setting.prototype, 'addText').mockImplementation(function (this: Setting, cb) {
						const name = this.nameEl.textContent ?? '';
						return origAddText.call(this, (text) => {
							const origOnChange = text.onChange.bind(text);
							text.onChange = ((fn: (val: string) => void | Promise<void>) => {
								textCallbacks.set(name, fn);
								return origOnChange(fn);
							}) as typeof text.onChange;
							cb(text);
						});
					});
					vi.spyOn(Setting.prototype, 'addDropdown').mockImplementation(function (this: Setting, cb) {
						const name = this.nameEl.textContent ?? '';
						return origAddDropdown.call(this, (dd) => {
							const origOnChange = dd.onChange.bind(dd);
							dd.onChange = ((fn: (val: string) => void | Promise<void>) => {
								dropdownCallbacks.set(name, fn);
								return origOnChange(fn);
							}) as typeof dd.onChange;
							cb(dd);
						});
					});
					vi.spyOn(Setting.prototype, 'addSlider').mockImplementation(function (this: Setting, cb) {
						const name = this.nameEl.textContent ?? '';
						return origAddSlider.call(this, (slider) => {
							const origOnChange = slider.onChange.bind(slider);
							slider.onChange = ((fn: (val: number) => void | Promise<void>) => {
								sliderCallbacks.set(name, fn);
								return origOnChange(fn);
							}) as typeof slider.onChange;
							cb(slider);
						});
					});
					vi.spyOn(Setting.prototype, 'addToggle').mockImplementation(function (this: Setting, cb) {
						const name = this.nameEl.textContent ?? '';
						return origAddToggle.call(this, (toggle) => {
							const origOnChange = toggle.onChange.bind(toggle);
							toggle.onChange = ((fn: (val: boolean) => void | Promise<void>) => {
								toggleCallbacks.set(name, fn);
								return origOnChange(fn);
							}) as typeof toggle.onChange;
							cb(toggle);
						});
					});

					// 1) Workflows -> Canvas
					tab.activeTab = 'workflows';
					tab.display();
					const refreshSpy = vi.spyOn(tab, 'refreshDisplay');

					const canvasSummary = container.querySelector('.lumina-canvas-accordion .lumina-accordion-card__summary');
					const outputCb = textCallbacks.get(t('canvas.settings.outputPath.name'));
					const layoutCb = dropdownCallbacks.get(t('canvas.settings.layout.name'));
					const depthCb = sliderCallbacks.get(t('canvas.settings.depth.name'));
					expect(outputCb).toBeDefined();
					expect(layoutCb).toBeDefined();
					expect(depthCb).toBeDefined();
					await outputCb?.('Graphs/Out');
					await layoutCb?.('tree');
					await depthCb?.(4);
					expect(canvasSummary?.textContent).toBe(`${t('canvas.settings.layout.tree')} · depth 4 · Graphs/Out`);

					// 2) RAG -> Top-K & Content Filter
					tab.activeTab = 'rag';
					tab.display();
					refreshSpy.mockClear();

					const chunkSummary = container.querySelector('.lumina-rag-chunking-accordion .lumina-accordion-card__summary');
					const filterSummary = container.querySelector('.lumina-rag-filter-accordion .lumina-accordion-card__summary');
					const topKCb = sliderCallbacks.get(t('settings.rag.topK.name'));
					const codeBlockCb = toggleCallbacks.get(t('settings.rag.contentFilter.excludeCodeBlocksName'));
					expect(topKCb).toBeDefined();
					expect(codeBlockCb).toBeDefined();
					await topKCb?.(12);
					await codeBlockCb?.(true);
					expect(chunkSummary?.textContent).toContain('Top-K 12');
					expect(filterSummary?.textContent).toContain('1/3');

					// 3) MCP -> Web Search
					mockPlugin.settings.webSearch.enabled = true;
					tab.activeTab = 'mcp';
					tab.display();
					refreshSpy.mockClear();

					const webSummary = container.querySelector('.lumina-web-search-accordion .lumina-accordion-card__summary');
					const maxResultsCb = sliderCallbacks.get(t('settings.webSearch.maxResults.name'));
					expect(maxResultsCb).toBeDefined();
					await maxResultsCb?.(8);
					expect(webSummary?.textContent).toContain('max 8');
					expect(refreshSpy).not.toHaveBeenCalled();
				} finally {
					vi.restoreAllMocks();
				}
			});
		});
	});
});
