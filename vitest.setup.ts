import '@testing-library/jest-dom/vitest';
import { vi } from 'vitest';
import path from 'path';

// ── Obsidian API Global Mock ──
// Node/jsdom 환경에는 obsidian 모듈이 존재하지 않으므로,
// import { App, Plugin, Notice, ... } from 'obsidian' 호출 시
// 에러가 발생하지 않도록 전체 모듈을 스텁으로 교체한다.

vi.mock('obsidian', () => {
	const mockNotice = {
		setMessage: vi.fn(),
		hide: vi.fn(),
		noticeEl: document.createElement('div'),
	};

	const mockVault = {
		read: vi.fn(),
		readRaw: vi.fn(),
		create: vi.fn(),
		modify: vi.fn(),
		delete: vi.fn(),
		rename: vi.fn(),
		getAbstractFileByPath: vi.fn(),
		getMarkdownFiles: vi.fn(),
		adapter: {
			getBasePath: vi.fn(() => ''),
		},
		on: vi.fn(),
		offref: vi.fn(),
	};

	const mockWorkspace = {
		getActiveViewOfType: vi.fn(),
		getActiveFile: vi.fn(),
		getLeaf: vi.fn(),
		openLinkText: vi.fn(),
		trigger: vi.fn(),
		revealLeaf: vi.fn(),
		getLeavesOfType: vi.fn(() => []),
		onLayoutReady: vi.fn((cb: () => void) => cb()),
		on: vi.fn(),
		offref: vi.fn(),
	};

	const mockScope = {
		register: vi.fn(),
	};

	const mockSecretStorage = {
		getSecret: vi.fn((_id: string) => null as string | null),
		setSecret: vi.fn(),
		listSecrets: vi.fn(() => [] as string[]),
	};

	const mockApp = {
		vault: mockVault,
		workspace: mockWorkspace,
		keymap: {
			pushScope: vi.fn(() => mockScope),
			popScope: vi.fn(),
		},
		secretStorage: mockSecretStorage,
	};



	return {
		Platform: {
			isDesktop: true,
			isMobile: false,
			isPhone: false,
			isTablet: false,
			isDesktopApp: true,
			isWin: false,
			isMacOS: false,
			isLinux: false,
			isIosApp: false,
			isAndroidApp: false,
		},
		App: class App {
			vault = mockVault;
			workspace = mockWorkspace;
			keymap = { pushScope: vi.fn(() => mockScope), popScope: vi.fn() };
			secretStorage = mockSecretStorage;
		},
		Plugin: class {
			app = mockApp;
			// eslint-disable-next-line @typescript-eslint/no-explicit-any
			addCommand(_command: any) {}
			// eslint-disable-next-line @typescript-eslint/no-explicit-any
			addSettingTab(_tab: any) {}
			// eslint-disable-next-line @typescript-eslint/no-explicit-any
			registerView(_type: string, _viewCreator: any) {}
			// eslint-disable-next-line @typescript-eslint/no-explicit-any
			registerExtensions(_extensions: any[], _viewType: string) {}
			// eslint-disable-next-line @typescript-eslint/no-explicit-any
			registerMarkdownPostProcessor(_processor: any, _sortOrder?: number) {}
			// eslint-disable-next-line @typescript-eslint/no-explicit-any
			registerObsidianProtocolHandler(_action: string, _handler: any) {}
			// eslint-disable-next-line @typescript-eslint/no-explicit-any
			registerEvent(_eventRef: any) {}
			// eslint-disable-next-line @typescript-eslint/no-explicit-any
			addRibbonIcon(_icon: string, _title: string, _callback: any) { return document.createElement('div'); }
			loadData() { return Promise.resolve({}); }
			saveData(_data: unknown) { return Promise.resolve(); }
			onUserEnable() {}
			onUserDisable() {}
		},
		PluginSettingTab: class {
			// eslint-disable-next-line @typescript-eslint/no-explicit-any
			app: any;
			// eslint-disable-next-line @typescript-eslint/no-explicit-any
			plugin: any;
			// eslint-disable-next-line @typescript-eslint/no-explicit-any
			constructor(app: any, plugin: any) {
				this.app = app;
				this.plugin = plugin;
			}
			display() {}
			hide() {}
		},
		Modal: class {
			modalEl = document.createElement('div');
			titleEl = document.createElement('div');
			contentEl = document.createElement('div');
			containerEl = document.createElement('div');
			// eslint-disable-next-line @typescript-eslint/no-explicit-any
			constructor(_app: any) {
				this.modalEl.appendChild(this.titleEl);
				this.modalEl.appendChild(this.contentEl);
				this.containerEl.appendChild(this.modalEl);
			}
			// eslint-disable-next-line @typescript-eslint/no-explicit-any
			open() { (this as any).onOpen?.(); }
			// eslint-disable-next-line @typescript-eslint/no-explicit-any
			close() { (this as any).onClose?.(); }
			setTitle(title: string) {
				this.titleEl.textContent = title;
				return this;
			}
			onOpen() {}
			onClose() {}
		},
		FuzzySuggestModal: class {
			modalEl = document.createElement('div');
			titleEl = document.createElement('div');
			contentEl = document.createElement('div');
			containerEl = document.createElement('div');
			inputEl = document.createElement('input');
			// eslint-disable-next-line @typescript-eslint/no-explicit-any
			constructor(_app: any) {
				this.modalEl.appendChild(this.titleEl);
				this.modalEl.appendChild(this.contentEl);
				this.containerEl.appendChild(this.modalEl);
			}
			setPlaceholder(_placeholder: string) { return this; }
			// eslint-disable-next-line @typescript-eslint/no-explicit-any
			open() { (this as any).onOpen?.(); }
			// eslint-disable-next-line @typescript-eslint/no-explicit-any
			close() { (this as any).onClose?.(); }
			onOpen() {}
			onClose() {}
		},
		setTooltip: vi.fn(),
		setIcon: vi.fn(),
		Vault: vi.fn(() => mockVault),
		Workspace: vi.fn(() => mockWorkspace),
		Notice: class {
			setMessage = mockNotice.setMessage;
			hide = mockNotice.hide;
			noticeEl = mockNotice.noticeEl;
			messageEl = document.createElement('div');
			constructor(_message?: string, _timeout?: number) {}
		},
		Keymap: {
			isModEvent: vi.fn((e: MouseEvent | KeyboardEvent) => Boolean(e?.ctrlKey || e?.metaKey)),
		},
		MarkdownRenderer: {
			render: vi.fn(),
		},
		MarkdownView: vi.fn(),
		editorInfoField: undefined,
		Scope: class {
			// eslint-disable-next-line @typescript-eslint/no-explicit-any
			constructor(_parent?: any) {}
			// eslint-disable-next-line @typescript-eslint/no-explicit-any
			register(_modifiers: any[], _key: string, _func: any) {}
		},
		TFile: class TFile {
			path = '';
			name = '';
			basename = '';
			extension = 'md';
			stat = { ctime: 0, mtime: 0, size: 0 };
		},
		TFolder: class TFolder {
			path = '';
			name = '';
			children: unknown[] = [];
		},
		FileSystemAdapter: class FileSystemAdapter {
			getBasePath(): string {
				return '';
			}
		},
		// eslint-disable-next-line @typescript-eslint/no-explicit-any
		getAllTags: vi.fn((cache: any) => cache?.tags?.map((t: any) => t.tag) || []),
		// normalizePath: Windows 역슬래시 및 중복 슬래시 정규화
		normalizePath: (p: string) => {
			if (!p) return p;
			let norm = p.replace(/\\/g, '/').replace(/\/+/g, '/');
			if (norm.startsWith('/') && norm.length > 1) norm = norm.slice(1);
			if (norm.endsWith('/') && norm.length > 1) norm = norm.slice(0, -1);
			return norm;
		},
		// parseLinktext: 위키링크 텍스트를 path와 subpath(#heading / #^id)로 분리
		parseLinktext: (linktext: string) => {
			const idx = linktext.indexOf('#');
			if (idx >= 0) {
				return { path: linktext.slice(0, idx), subpath: linktext.slice(idx) };
			}
			return { path: linktext, subpath: '' };
		},
		// parseYaml / stringifyYaml: 테스트용 경량 YAML 파서·직렬화 스텁
		parseYaml: (yaml: string) => {
			const result: Record<string, unknown> = {};
			if (!yaml || !yaml.trim()) return result;
			const parseScalar = (raw: string): unknown => {
				const t = raw.trim();
				if (t === '' || t === 'null' || t === '~') return null;
				if (t === 'true') return true;
				if (t === 'false') return false;
				if (/^-?\d+(?:\.\d+)?$/.test(t)) return Number(t);
				if ((t.startsWith('"') && t.endsWith('"')) || (t.startsWith("'") && t.endsWith("'"))) {
					const inner = t.slice(1, -1);
					return t.startsWith('"') ? inner.replace(/\\"/g, '"').replace(/\\\\/g, '\\') : inner.replace(/''/g, "'");
				}
				if (t.startsWith('[') && t.endsWith(']')) {
					const inner = t.slice(1, -1).trim();
					if (!inner) return [];
					const items: unknown[] = [];
					let cur = '';
					let quote: string | null = null;
					for (let i = 0; i < inner.length; i++) {
						const ch = inner[i];
						if (quote) {
							cur += ch;
							if (ch === quote && inner[i - 1] !== '\\') quote = null;
						} else if (ch === '"' || ch === "'") {
							quote = ch;
							cur += ch;
						} else if (ch === ',') {
							if (cur.trim()) items.push(parseScalar(cur));
							cur = '';
						} else {
							cur += ch;
						}
					}
					if (cur.trim()) items.push(parseScalar(cur));
					return items;
				}
				if (t.startsWith('[') || t.startsWith('{')) {
					throw new Error(`Invalid inline YAML value: ${t}`);
				}
				return t;
			};

			const lines = yaml.replace(/\r\n/g, '\n').split('\n');
			let currentArrayKey: string | null = null;
			for (const line of lines) {
				if (!line.trim() || /^\s*#/.test(line)) continue;
				const itemMatch = line.match(/^\s+-\s+(.*)$/);
				if (itemMatch) {
					if (!currentArrayKey) {
						throw new Error(`Unexpected YAML list item: ${line}`);
					}
					const arr = result[currentArrayKey];
					if (Array.isArray(arr)) {
						arr.push(parseScalar(itemMatch[1]));
					}
					continue;
				}
				const kvMatch = line.match(/^([A-Za-z0-9_.-]+)\s*:\s*(.*)$/);
				if (!kvMatch) {
					throw new Error(`Invalid YAML line: ${line}`);
				}
				const key = kvMatch[1];
				const rest = kvMatch[2].trim();
				if (rest === '') {
					result[key] = [];
					currentArrayKey = key;
				} else {
					currentArrayKey = null;
					result[key] = parseScalar(rest);
				}
			}
			return result;
		},
		stringifyYaml: (obj: Record<string, unknown>) => {
			const formatScalar = (val: unknown): string => {
				if (val === null || val === undefined) return 'null';
				if (typeof val === 'number' || typeof val === 'boolean') return String(val);
				const str = String(val);
				if (
					str === '' ||
					/[:#\[\]{}&*!|>'"%@`]/.test(str) ||
					/^\s|\s$/.test(str) ||
					/^(true|false|null|~|-?\d+(?:\.\d+)?)$/i.test(str)
				) {
					return `"${str.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
				}
				return str;
			};
			const lines: string[] = [];
			for (const [k, v] of Object.entries(obj)) {
				if (v === undefined) continue;
				if (Array.isArray(v)) {
					if (v.length === 0) {
						lines.push(`${k}: []`);
					} else {
						lines.push(`${k}:`);
						for (const item of v) {
							lines.push(`  - ${formatScalar(item)}`);
						}
					}
				} else {
					lines.push(`${k}: ${formatScalar(v)}`);
				}
			}
			return lines.join('\n') + (lines.length > 0 ? '\n' : '');
		},
		// requestUrl: 네트워크 요청 (테스트에서 필요하면 개별적으로 spy/mock)
		requestUrl: vi.fn(),
		request: vi.fn(),
		getLanguage: vi.fn(() => 'en'),
		moment: Object.assign(vi.fn(), { locale: vi.fn(() => 'en') }),
		sanitizeHTMLToDom: (html: string) => {
			const div = document.createElement('div');
			div.innerHTML = html;
			const frag = document.createDocumentFragment();
			while (div.firstChild) frag.appendChild(div.firstChild);
			return frag;
		},
		htmlToMarkdown: vi.fn((input: unknown) => {
			if (typeof input === 'string') {
				return input.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
			}
			if (input && typeof input === 'object' && 'textContent' in input) {
				const text = (input as { textContent?: string | null }).textContent ?? '';
				return text.replace(/\s+/g, ' ').trim();
			}
			return '';
		}),
		// Settings 관련
		Setting: class {
			settingEl = document.createElement('div');
			infoEl = document.createElement('div');
			controlEl = document.createElement('div');
			nameEl = document.createElement('div');
			descEl = document.createElement('div');
			// eslint-disable-next-line @typescript-eslint/no-explicit-any
			constructor(containerEl?: any) {
				this.settingEl.className = 'setting-item';
				this.infoEl.className = 'setting-item-info';
				this.controlEl.className = 'setting-item-control';
				this.nameEl.className = 'setting-item-name';
				this.descEl.className = 'setting-item-description';
				this.infoEl.appendChild(this.nameEl);
				this.infoEl.appendChild(this.descEl);
				this.settingEl.appendChild(this.infoEl);
				this.settingEl.appendChild(this.controlEl);
				if (containerEl?.appendChild) {
					containerEl.appendChild(this.settingEl);
				}
			}
			setName(name: string) {
				this.nameEl.textContent = name;
				return this;
			}
			setDesc(desc: string | DocumentFragment) {
				if (desc instanceof Node) {
					this.descEl.textContent = '';
					this.descEl.appendChild(desc);
				} else {
					this.descEl.textContent = desc;
				}
				return this;
			}
			setClass(cls: string) {
				this.settingEl.classList.add(cls);
				return this;
			}
			setHeading() {
				this.settingEl.classList.add('setting-item-heading');
				return this;
			}
			setDisabled(_disabled?: boolean) { return this; }
			setTooltip(_tooltip: string) { return this; }
			clear() { return this; }
			// eslint-disable-next-line @typescript-eslint/no-explicit-any
			addText(cb: any) {
				const inputEl = document.createElement('input');
				const text = {
					inputEl,
					setValue: vi.fn().mockImplementation((val: string) => { inputEl.value = val; return text; }),
					onChange: vi.fn().mockReturnThis(),
					setPlaceholder: vi.fn().mockReturnThis(),
					setDisabled: vi.fn().mockReturnThis(),
				};
				this.controlEl.appendChild(inputEl);
				cb(text);
				return this;
			}
			// eslint-disable-next-line @typescript-eslint/no-explicit-any
			addTextArea(cb: any) {
				const inputEl = document.createElement('textarea');
				const text = {
					inputEl,
					setValue: vi.fn().mockImplementation((val: string) => { inputEl.value = val; return text; }),
					onChange: vi.fn().mockReturnThis(),
					setPlaceholder: vi.fn().mockReturnThis(),
					setDisabled: vi.fn().mockReturnThis(),
				};
				this.controlEl.appendChild(inputEl);
				cb(text);
				return this;
			}
			// eslint-disable-next-line @typescript-eslint/no-explicit-any
			addToggle(cb: any) {
				const toggleEl = document.createElement('div');
				const toggle = {
					toggleEl,
					setValue: vi.fn().mockReturnThis(),
					onChange: vi.fn().mockReturnThis(),
					setTooltip: vi.fn().mockReturnThis(),
					setDisabled: vi.fn().mockReturnThis(),
				};
				this.controlEl.appendChild(toggleEl);
				cb(toggle);
				return this;
			}
			// eslint-disable-next-line @typescript-eslint/no-explicit-any
			addDropdown(cb: any) {
				const selectEl = document.createElement('select');
				const drop = {
					selectEl,
					addOption: vi.fn().mockImplementation((val: string, display: string) => {
						const opt = document.createElement('option');
						opt.value = val;
						opt.textContent = display;
						selectEl.appendChild(opt);
						return drop;
					}),
					addOptions: vi.fn().mockImplementation((options: Record<string, string>) => {
						for (const [val, display] of Object.entries(options)) {
							const opt = document.createElement('option');
							opt.value = val;
							opt.textContent = display;
							selectEl.appendChild(opt);
						}
						return drop;
					}),
					setValue: vi.fn().mockImplementation((val: string) => { selectEl.value = val; return drop; }),
					onChange: vi.fn().mockReturnThis(),
					setDisabled: vi.fn().mockReturnThis(),
				};
				this.controlEl.appendChild(selectEl);
				cb(drop);
				return this;
			}
			// eslint-disable-next-line @typescript-eslint/no-explicit-any
			addSlider(cb: any) {
				const sliderEl = document.createElement('input');
				sliderEl.type = 'range';
				const slider = {
					sliderEl,
					setLimits: vi.fn().mockReturnThis(),
					setValue: vi.fn().mockImplementation((val: number) => { sliderEl.value = String(val); return slider; }),
					setDynamicTooltip: vi.fn().mockReturnThis(),
					onChange: vi.fn().mockReturnThis(),
					setDisabled: vi.fn().mockReturnThis(),
				};
				this.controlEl.appendChild(sliderEl);
				if (typeof cb === 'function') cb(slider);
				return this;
			}
			// eslint-disable-next-line @typescript-eslint/no-explicit-any
			addButton(cb: any) {
				const buttonEl = document.createElement('button');
				const btn = {
					buttonEl,
					setButtonText: vi.fn().mockImplementation((txt: string) => { buttonEl.textContent = txt; return btn; }),
					setIcon: vi.fn().mockReturnThis(),
					setCta: vi.fn().mockReturnThis(),
					setTooltip: vi.fn().mockReturnThis(),
					setDisabled: vi.fn().mockReturnThis(),
					setWarning: vi.fn().mockReturnThis(),
					onClick: vi.fn((fn: any) => { buttonEl.addEventListener('click', fn); return btn; }),
				};
				this.controlEl.appendChild(buttonEl);
				cb(btn);
				return this;
			}
			// eslint-disable-next-line @typescript-eslint/no-explicit-any
			addExtraButton(cb: any) {
				const extraSettingsEl = document.createElement('div');
				const btn = {
					extraSettingsEl,
					setIcon: vi.fn().mockReturnThis(),
					setTooltip: vi.fn().mockReturnThis(),
					setDisabled: vi.fn().mockReturnThis(),
					onClick: vi.fn((fn: any) => { extraSettingsEl.addEventListener('click', fn); return btn; }),
				};
				this.controlEl.appendChild(extraSettingsEl);
				cb(btn);
				return this;
			}
		},
		// ItemView 등 기타 필요한 클래스
		ItemView: class {
			// eslint-disable-next-line @typescript-eslint/no-explicit-any
			constructor(_leaf: any) {}
			getViewType() { return 'default'; }
			getDisplayText() { return ''; }
		},
		Component: class {
			load() { return false; }
			unload() {}
			// eslint-disable-next-line @typescript-eslint/no-explicit-any
			addChild(_component: any) {}
			// eslint-disable-next-line @typescript-eslint/no-explicit-any
			register(_cb: any) {}
			// eslint-disable-next-line @typescript-eslint/no-explicit-any
			registerEvent(_eventRef: any) {}
		},
		Events: class {
			// eslint-disable-next-line @typescript-eslint/no-explicit-any
			on(_name: string, _callback: any, _ctx?: any) {}
			// eslint-disable-next-line @typescript-eslint/no-explicit-any
			off(_name: string, _callback: any) {}
			// eslint-disable-next-line @typescript-eslint/no-explicit-any
			trigger(_name: string, ..._data: any[]) {}
		},
	};
});

// ── Crypto Stub ──
// Node 18 이하 or jsdom에서 crypto.randomUUID()가 없을 수 있음
if (typeof globalThis.crypto === 'undefined') {
	(globalThis as Record<string, unknown>).crypto = {
		randomUUID: () => 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
			const r = (Math.random() * 16) | 0;
			const v = c === 'x' ? r : (r & 0x3) | 0x8;
			return v.toString(16);
		}),
	};
}

// ── Obsidian createFragment global ──
// eslint-disable-next-line @typescript-eslint/no-explicit-any
if (typeof (globalThis as any).createFragment === 'undefined') {
	// eslint-disable-next-line @typescript-eslint/no-explicit-any
	(globalThis as any).createFragment = (callback?: (frag: DocumentFragment) => void) => {
		const frag = document.createDocumentFragment();
		if (callback) callback(frag);
		return frag;
	};
}

// ── Obsidian createEl global ──
// eslint-disable-next-line @typescript-eslint/no-explicit-any
if (typeof (globalThis as any).createEl === 'undefined') {
	// eslint-disable-next-line @typescript-eslint/no-explicit-any
	(globalThis as any).createEl = (tag: string, o?: any) => {
		const el = document.createElement(tag);
		if (o?.cls) el.className = o.cls;
		if (o?.text) el.textContent = o.text;
		if (o?.attr) {
			for (const [k, v] of Object.entries(o.attr)) {
				el.setAttribute(k, String(v));
			}
		}
		return el;
	};
}

// ── Obsidian createDiv / createSpan global ──
// eslint-disable-next-line @typescript-eslint/no-explicit-any
if (typeof (globalThis as any).createDiv === 'undefined') {
	// eslint-disable-next-line @typescript-eslint/no-explicit-any
	(globalThis as any).createDiv = (o?: any) => {
		// eslint-disable-next-line @typescript-eslint/no-explicit-any
		return (globalThis as any).createEl('div', o);
	};
}
// eslint-disable-next-line @typescript-eslint/no-explicit-any
if (typeof (globalThis as any).createSpan === 'undefined') {
	// eslint-disable-next-line @typescript-eslint/no-explicit-any
	(globalThis as any).createSpan = (o?: any) => {
		// eslint-disable-next-line @typescript-eslint/no-explicit-any
		return (globalThis as any).createEl('span', o);
	};
}

if (typeof DocumentFragment !== 'undefined') {
	// eslint-disable-next-line @typescript-eslint/no-explicit-any
	const fragProto = DocumentFragment.prototype as any;
	if (!fragProto.createEl) {
		fragProto.createEl = function (tag: string, o?: any) {
			const el = document.createElement(tag);
			if (o?.cls) el.className = o.cls;
			if (o?.text) el.textContent = o.text;
			if (o?.attr) {
				for (const [k, v] of Object.entries(o.attr)) {
					el.setAttribute(k, String(v));
				}
			}
			this.appendChild(el);
			return el;
		};
	}
	if (!fragProto.createDiv) {
		fragProto.createDiv = function (o?: any) {
			return this.createEl('div', o);
		};
	}
	if (!fragProto.createSpan) {
		fragProto.createSpan = function (o?: any) {
			return this.createEl('span', o);
		};
	}
	if (!fragProto.appendText) {
		fragProto.appendText = function (text: string) {
			this.appendChild(document.createTextNode(text));
		};
	}
}

// ── Window require Stub ──
if (typeof window !== 'undefined' && typeof (window as unknown as { require?: unknown }).require === 'undefined') {
	(window as unknown as { require: (mod: string) => unknown }).require = (mod: string) => {
		if (mod === 'path') return path;
		throw new Error(`Module ${mod} not found in window.require stub`);
	};
}

// ── Obsidian DOM prototype extensions ──
if (typeof Node !== 'undefined') {
	// eslint-disable-next-line @typescript-eslint/no-explicit-any
	const nodeProto = Node.prototype as any;
	if (!nodeProto.instanceOf) {
		// eslint-disable-next-line @typescript-eslint/no-explicit-any
		nodeProto.instanceOf = function (type: any): boolean {
			return this instanceof type;
		};
	}
}
if (typeof HTMLElement !== 'undefined') {
	// eslint-disable-next-line @typescript-eslint/no-explicit-any
	const proto = HTMLElement.prototype as any;
	if (!proto.empty) {
		proto.empty = function () {
			while (this.firstChild) {
				this.removeChild(this.firstChild);
			}
		};
	}
	if (!proto.addClass) {
		proto.addClass = function (...classes: string[]) {
			for (const cls of classes) {
				if (cls) {
					for (const c of cls.split(/\s+/)) {
						if (c) this.classList.add(c);
					}
				}
			}
		};
	}
	if (!proto.removeClass) {
		proto.removeClass = function (...classes: string[]) {
			for (const cls of classes) {
				if (cls) {
					for (const c of cls.split(/\s+/)) {
						if (c) this.classList.remove(c);
					}
				}
			}
		};
	}
	if (!proto.hasClass) {
		proto.hasClass = function (cls: string) {
			return this.classList.contains(cls);
		};
	}
	if (!proto.createEl) {
		proto.createEl = function (tag: string, o?: any) {
			const el = document.createElement(tag);
			if (o?.cls) el.className = o.cls;
			if (o?.text) el.textContent = o.text;
			if (o?.attr) {
				for (const [k, v] of Object.entries(o.attr)) {
					el.setAttribute(k, String(v));
				}
			}
			this.appendChild(el);
			return el;
		};
	}
	if (!proto.createDiv) {
		proto.createDiv = function (o?: any) {
			return this.createEl('div', o);
		};
	}
	if (!proto.createSpan) {
		proto.createSpan = function (o?: any) {
			return this.createEl('span', o);
		};
	}
	if (!proto.setCssStyles) {
		proto.setCssStyles = function (styles: Partial<CSSStyleDeclaration>) {
			Object.assign(this.style, styles);
		};
	}
	if (!proto.setText) {
		proto.setText = function (text: string) {
			this.textContent = text;
		};
	}
	if (!proto.appendText) {
		proto.appendText = function (text: string) {
			this.appendChild(document.createTextNode(text));
		};
	}
	if (!proto.instanceOf) {
		// eslint-disable-next-line @typescript-eslint/no-explicit-any
		proto.instanceOf = function (type: any): boolean {
			return this instanceof type;
		};
	}
}

// ── Obsidian global activeDocument stub ──
// eslint-disable-next-line @typescript-eslint/no-explicit-any
if (typeof (globalThis as any).activeDocument === 'undefined') {
	// eslint-disable-next-line @typescript-eslint/no-explicit-any
	(globalThis as any).activeDocument = typeof document !== 'undefined' ? document : null;
}

// ── Obsidian global sleep stub ──
// eslint-disable-next-line @typescript-eslint/no-explicit-any
if (typeof (globalThis as any).sleep === 'undefined') {
	// eslint-disable-next-line @typescript-eslint/no-explicit-any
	(globalThis as any).sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
}
