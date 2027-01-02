import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';
import type LuminaPlugin from '../../../main';
import { DEFAULT_SETTINGS } from '../../../core/settings/defaultSettings';
import { settingsStore, syncSettingsStore } from '../../../core/store/settingsStore';
import { tStore } from '../../../shared/locales/index';
import type { ContextAttachment } from '../../../shared/types/chat.types';
import type { LLMProviderConfig } from '../../../shared/types/settings.types';
import ChatInputArea from './ChatInputArea.svelte';

function createMockPlugin() {
	const settings = JSON.parse(JSON.stringify(DEFAULT_SETTINGS)) as LuminaPlugin['settings'];
	syncSettingsStore(settings);

	const plugin = {
		app: {
			vault: {
				getFiles: () => [],
				getMarkdownFiles: () => [],
				getAllLoadedFiles: () => [],
				getAbstractFileByPath: () => null,
				on: vi.fn(() => ({})),
				offref: vi.fn(),
			},
			metadataCache: {
				getTags: () => ({}),
				getFileCache: () => null,
				on: vi.fn(() => ({})),
				offref: vi.fn(),
			},
			workspace: {
				getActiveFile: () => null,
				getActiveViewOfType: () => null,
				on: vi.fn(() => ({})),
				offref: vi.fn(),
			},
		},
		settings,
		saveSettings: vi.fn().mockResolvedValue(undefined),
		mcpManager: {
			getServerStatuses: () => [],
			syncServers: vi.fn().mockResolvedValue(undefined),
		},
		skillManager: null,
	} as unknown as LuminaPlugin;

	return { plugin, settings };
}

const REASONING_PROVIDER: LLMProviderConfig = {
	id: 'prov-openai',
	type: 'openai',
	credential: 'sk-test',
	availableModels: ['o3-mini'],
	isVerified: true,
};

describe('ChatInputArea', () => {
	let container: HTMLDivElement;
	let instance: Record<string, unknown> | null = null;

	beforeEach(() => {
		container = document.createElement('div');
		document.body.appendChild(container);
	});

	afterEach(() => {
		if (instance) {
			void unmount(instance);
			instance = null;
		}
		container.remove();
		settingsStore.set(null);
	});

	function mountInputArea(overrides: Record<string, unknown> = {}) {
		const { plugin } = createMockPlugin();
		const callbacks = {
			onToggleActiveNote: vi.fn(),
			onToggleAgentExecutionMode: vi.fn(),
			onSelectModel: vi.fn(),
			onToggleFavorite: vi.fn(),
			onSendMessage: vi.fn(),
			onCancelStream: vi.fn(),
			onClearChat: vi.fn(),
			onToggleRagMode: vi.fn(),
			onOpenSettings: vi.fn(),
			onToggleWebSearch: vi.fn(),
			onExportChat: vi.fn(),
			onRegenerateLast: vi.fn(),
			onCompressContext: vi.fn(),
		};
		instance = mount(ChatInputArea, {
			target: container,
			props: {
				plugin,
				isLoading: false,
				hasProvider: true,
				sendHint: 'Enter',
				sessionTokenStats: { totalTokens: 0 },
				includeActiveNote: false,
				agentEnabled: false,
				agentExecutionMode: 'read',
				providers: [REASONING_PROVIDER],
				selectedProviderId: 'prov-openai',
				selectedModelId: 'o3-mini',
				tStore,
				inputText: '',
				attachments: [],
				textareaEl: null,
				...callbacks,
				...overrides,
			},
		});
		flushSync();
		return { plugin, ...callbacks };
	}

	it('입력값 및 프로바이더 유무에 따라 전송 버튼을 활성/비활성하고 클릭 시 onSendMessage를 호출한다', () => {
		const { onSendMessage } = mountInputArea({ inputText: '   ', hasProvider: true });
		const sendBtn = container.querySelector<HTMLButtonElement>('.lumina-chat__send-btn');
		expect(sendBtn?.disabled).toBe(true);

		const textarea = container.querySelector<HTMLTextAreaElement>('.lumina-chat__textarea');
		expect(textarea).not.toBeNull();
		if (textarea) {
			textarea.value = '안녕하세요';
			textarea.dispatchEvent(new Event('input', { bubbles: true }));
		}
		flushSync();

		expect(sendBtn?.disabled).toBe(false);
		sendBtn?.click();
		expect(onSendMessage).toHaveBeenCalledTimes(1);

		// 프로바이더 미연결 시 텍스트가 있어도 비활성화
		void unmount(instance!);
		instance = null;
		mountInputArea({ inputText: '테스트', hasProvider: false });
		const disabledBtn = container.querySelector<HTMLButtonElement>('.lumina-chat__send-btn');
		expect(disabledBtn?.disabled).toBe(true);
		expect(container.querySelector<HTMLTextAreaElement>('.lumina-chat__textarea')?.disabled).toBe(true);
	});

	it('isLoading=true일 때 중단 버튼을 표시하고 클릭 시 onCancelStream을 호출한다', () => {
		const { onCancelStream } = mountInputArea({ isLoading: true, inputText: '질문' });
		const cancelBtn = container.querySelector<HTMLButtonElement>('.lumina-chat__send-btn--cancel');
		expect(cancelBtn).not.toBeNull();
		cancelBtn?.click();
		expect(onCancelStream).toHaveBeenCalledTimes(1);
	});

	it('@ 입력 시 ContextSelector를 열고, / 입력 시 SlashCommandSelector를 열며 hideAgentControls=true일 때 제외 명령어를 숨긴다', () => {
		mountInputArea({ hideAgentControls: true });
		const textarea = container.querySelector<HTMLTextAreaElement>('.lumina-chat__textarea')!;

		// @ 입력 -> ContextSelector 오픈
		textarea.value = '@';
		textarea.selectionStart = 1;
		textarea.selectionEnd = 1;
		textarea.dispatchEvent(new Event('input', { bubbles: true }));
		flushSync();
		expect(container.querySelector('.lumina-popup-selector')).not.toBeNull();

		// / 입력 -> SlashCommandSelector 오픈 및 Split 제외 명령어 숨김 확인
		textarea.value = '/';
		textarea.selectionStart = 1;
		textarea.selectionEnd = 1;
		textarea.dispatchEvent(new Event('input', { bubbles: true }));
		flushSync();

		const slashPopup = container.querySelector('.lumina-popup-selector [role="listbox"]');
		expect(slashPopup).not.toBeNull();
		const slashText = slashPopup?.textContent ?? '';
		expect(slashText).not.toMatch(/\/mcp\b/i);
		expect(slashText).not.toMatch(/\/compress\b/i);
		expect(slashText).not.toMatch(/\/skills\b/i);
	});

	it('첨부파일 칩을 렌더링하고 제거 버튼 클릭 시 목록에서 삭제한다', () => {
		const initialAttachments: ContextAttachment[] = [
			{ type: 'file', path: 'Notes/A.md', name: 'A.md' },
			{ type: 'file', path: 'Notes/B.md', name: 'B.md' },
		];
		mountInputArea({ attachments: initialAttachments });

		expect(container.querySelectorAll('.lumina-chat__attachment-chip')).toHaveLength(2);

		const removeBtn = container.querySelector<HTMLButtonElement>('.lumina-chat__attachment-remove');
		expect(removeBtn).not.toBeNull();
		removeBtn?.click();
		flushSync();

		expect(container.querySelectorAll('.lumina-chat__attachment-chip')).toHaveLength(1);
		expect(container.textContent).toContain('B.md');
		expect(container.textContent).not.toContain('A.md');
	});

	it('MCP 팝업과 Reasoning 팝업은 상호 배타적으로 열리고 닫힌다', () => {
		mountInputArea();

		const toolbarBtns = Array.from(
			container.querySelectorAll<HTMLButtonElement>('.lumina-chat__toolbar-group button'),
		);
		const mcpBtn =
			container.querySelector<HTMLButtonElement>('button[aria-label="Agent & MCP Tools"]') ??
			toolbarBtns.find((b) => b.getAttribute('aria-label')?.includes('MCP'));
		const reasoningBtn = container.querySelector<HTMLButtonElement>('.lumina-chat__reasoning-btn');
		expect(mcpBtn).toBeTruthy();
		expect(reasoningBtn).not.toBeNull();

		// MCP 열기
		mcpBtn?.click();
		flushSync();
		expect(container.querySelector('.lumina-mcp-popup')).not.toBeNull();
		expect(reasoningBtn?.getAttribute('aria-expanded')).toBe('false');

		// Reasoning 열기 -> MCP 자동 닫힘
		reasoningBtn?.click();
		flushSync();
		expect(container.querySelector('.lumina-mcp-popup')).toBeNull();
		expect(reasoningBtn?.getAttribute('aria-expanded')).toBe('true');

		// 다시 MCP 열기 -> Reasoning 자동 닫힘
		mcpBtn?.click();
		flushSync();
		expect(container.querySelector('.lumina-mcp-popup')).not.toBeNull();
		expect(reasoningBtn?.getAttribute('aria-expanded')).toBe('false');
	});
});
