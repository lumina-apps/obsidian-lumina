import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';
import type LuminaPlugin from '../../../main';
import { DEFAULT_SETTINGS } from '../../../core/settings/defaultSettings';
import { getCaptureState, patchCaptureState, resetCaptureStore } from '../../../core/store/captureStore';
import { syncSettingsStore } from '../../../core/store/settingsStore';
import type { LLMProviderConfig } from '../../../shared/types/settings.types';
import { toProviderModelValue } from '../../../shared/utils/modelUtils';
import { CaptureController } from '../captureController';
import CaptureOptionsBar from '../ui/CaptureOptionsBar.svelte';

function createMockPlugin(options?: {
	providers?: LLMProviderConfig[];
	sourceCapture?: LuminaPlugin['settings']['sourceCapture'];
}): { plugin: LuminaPlugin; saveSettings: ReturnType<typeof vi.fn> } {
	const settings = JSON.parse(JSON.stringify(DEFAULT_SETTINGS)) as LuminaPlugin['settings'];
	if (options?.providers) {
		settings.connections.providers = options.providers;
	}
	if (options?.sourceCapture) {
		settings.sourceCapture = { ...options.sourceCapture };
	}
	const saveSettings = vi.fn().mockResolvedValue(undefined);
	const plugin = {
		app: {
			vault: {
				getAllLoadedFiles: () => [{ path: 'Inbox', children: [] }, { path: 'Notes', children: [] }],
				getMarkdownFiles: () => [],
			},
			workspace: {
				getLeavesOfType: () => [],
			},
		},
		settings,
		settingsManager: {
			saveSettings,
		},
	} as unknown as LuminaPlugin;
	syncSettingsStore(settings);
	return { plugin, saveSettings };
}

const SAMPLE_PROVIDERS: LLMProviderConfig[] = [
	{
		id: 'prov-openai',
		type: 'openai',
		credential: 'sk-test',
		availableModels: ['gpt-4o-mini', 'gpt-4o', 'text-embedding-3-small'],
		isVerified: true,
	},
	{
		id: 'prov-anthropic',
		type: 'anthropic',
		credential: 'sk-ant-test',
		availableModels: ['claude-sonnet-4-5'],
		isVerified: true,
	},
	{
		id: 'prov-unverified',
		type: 'google',
		credential: 'key',
		availableModels: ['gemini-2.5-flash'],
		isVerified: false,
	},
];

describe('CaptureOptionsBar', () => {
	let container: HTMLDivElement | null = null;
	let instance: Record<string, unknown> | null = null;

	beforeEach(() => {
		resetCaptureStore();
	});

	afterEach(() => {
		if (instance) {
			void unmount(instance);
			instance = null;
		}
		container?.remove();
		container = null;
		vi.clearAllMocks();
	});

	it('템플릿, 저장 폴더(BatchFolderSelect), 저장 방식이 동일한 옵션 필드 구조로 렌더링되고 폴더 선택이 스토어에 반영된다', () => {
		container = document.createElement('div');
		document.body.appendChild(container);

		const { plugin } = createMockPlugin();
		const controller = new CaptureController(plugin);

		instance = mount(CaptureOptionsBar, {
			target: container,
			props: {
				plugin,
				controller,
				mode: 'studio',
				isMobile: false,
				showOptions: true,
				showRunBar: true,
				isGenerating: false,
				isBusy: false,
			},
		});

		const optionsGrid = container.querySelector('.lumina-capture-options');
		expect(optionsGrid).not.toBeNull();

		const fields = Array.from(
			optionsGrid?.querySelectorAll(':scope > .lumina-capture-option-field') ?? [],
		);
		expect(fields.length).toBe(3);

		// 각 옵션 필드는 label 바로 아래에 컨트롤이 위치해야 함
		expect(fields[0]?.querySelector('label[for="capture-template-select"]')).not.toBeNull();
		expect(fields[0]?.querySelector('select#capture-template-select')).not.toBeNull();

		const folderField = fields[1];
		expect(folderField?.querySelector('label[for="capture-folder-input"]')).not.toBeNull();
		const folderSelectRoot = folderField?.querySelector('.lumina-folder-select');
		expect(folderSelectRoot).not.toBeNull();
		const folderInput = folderSelectRoot?.querySelector(
			'input#capture-folder-input.lumina-folder-select__input',
		) as HTMLInputElement | null;
		expect(folderInput).not.toBeNull();

		expect(fields[2]?.querySelector('label[for="capture-output-mode"]')).not.toBeNull();
		expect(fields[2]?.querySelector('select#capture-output-mode')).not.toBeNull();

		// 폴더 입력 및 드롭다운 선택 시 captureStore.targetFolder가 갱신되어야 함
		folderInput?.click();
		flushSync();
		const optionButtons = Array.from(
			document.body.querySelectorAll('.lumina-folder-select__option'),
		) as HTMLButtonElement[];
		const notesOption = optionButtons.find((btn) => btn.textContent?.trim() === 'Notes');
		expect(notesOption).toBeDefined();
		notesOption?.click();
		flushSync();

		expect(getCaptureState().targetFolder).toBe('Notes');
	});

	it('모바일 모드에서도 options-wrap에 is-mobile 클래스가 적용되고 저장 폴더 입력이 정상 마운트된다', () => {
		container = document.createElement('div');
		document.body.appendChild(container);

		const { plugin } = createMockPlugin();
		const controller = new CaptureController(plugin);

		instance = mount(CaptureOptionsBar, {
			target: container,
			props: {
				plugin,
				controller,
				mode: 'studio',
				isMobile: true,
				showOptions: true,
				showRunBar: false,
				isGenerating: false,
				isBusy: false,
			},
		});

		const wrap = container.querySelector('.lumina-capture-options-wrap');
		expect(wrap?.classList.contains('is-mobile')).toBe(true);
		expect(container.querySelector('#capture-folder-input')).not.toBeNull();
	});

	it('사용 가능한 LLM 프로바이더가 없으면 is-missing 상태와 안내 문구를 표시하고 드롭다운을 렌더링하지 않는다', () => {
		container = document.createElement('div');
		document.body.appendChild(container);

		const { plugin } = createMockPlugin({ providers: [] });
		const controller = new CaptureController(plugin);

		instance = mount(CaptureOptionsBar, {
			target: container,
			props: {
				plugin,
				controller,
				mode: 'studio',
				isMobile: false,
				showOptions: true,
				showRunBar: true,
				isGenerating: false,
				isBusy: false,
			},
		});

		const chip = container.querySelector('.lumina-capture-model-chip');
		expect(chip?.classList.contains('is-missing')).toBe(true);
		expect(container.querySelector('#capture-model-select')).toBeNull();
	});

	it('사용 가능한 프로바이더가 있으면 자동 옵션과 비-임베딩 모델 목록이 렌더링된다', () => {
		container = document.createElement('div');
		document.body.appendChild(container);

		const { plugin } = createMockPlugin({ providers: SAMPLE_PROVIDERS });
		const controller = new CaptureController(plugin);

		instance = mount(CaptureOptionsBar, {
			target: container,
			props: {
				plugin,
				controller,
				mode: 'studio',
				isMobile: false,
				showOptions: true,
				showRunBar: true,
				isGenerating: false,
				isBusy: false,
			},
		});

		const select = container.querySelector('#capture-model-select') as HTMLSelectElement | null;
		expect(select).not.toBeNull();
		const options = Array.from(select?.options ?? []);
		const values = options.map((opt) => opt.value);

		// 자동 옵션 + 검증 완료된 비-임베딩 모델 3개만 포함되어야 함
		expect(values).toEqual([
			'',
			toProviderModelValue('prov-openai', 'gpt-4o-mini'),
			toProviderModelValue('prov-openai', 'gpt-4o'),
			toProviderModelValue('prov-anthropic', 'claude-sonnet-4-5'),
		]);
		expect(options[0]?.textContent).toContain('gpt-4o-mini');
		expect(select?.value).toBe('');
	});

	it('화면에서 특정 모델을 선택하면 설정과 동기화되어 저장되고, 자동 선택 시 초기화된다', async () => {
		container = document.createElement('div');
		document.body.appendChild(container);

		const { plugin, saveSettings } = createMockPlugin({ providers: SAMPLE_PROVIDERS });
		const controller = new CaptureController(plugin);

		instance = mount(CaptureOptionsBar, {
			target: container,
			props: {
				plugin,
				controller,
				mode: 'studio',
				isMobile: false,
				showOptions: true,
				showRunBar: true,
				isGenerating: false,
				isBusy: false,
			},
		});

		const select = container.querySelector('#capture-model-select') as HTMLSelectElement;
		select.value = toProviderModelValue('prov-anthropic', 'claude-sonnet-4-5');
		select.dispatchEvent(new Event('change', { bubbles: true }));
		await Promise.resolve();
		flushSync();

		expect(plugin.settings.sourceCapture?.llmProviderId).toBe('prov-anthropic');
		expect(plugin.settings.sourceCapture?.llmModelId).toBe('claude-sonnet-4-5');
		expect(saveSettings).toHaveBeenCalledTimes(1);
		expect(select.value).toBe(toProviderModelValue('prov-anthropic', 'claude-sonnet-4-5'));

		// 자동('') 선택 시 전용 모델 설정 초기화
		select.value = '';
		select.dispatchEvent(new Event('change', { bubbles: true }));
		await Promise.resolve();
		flushSync();

		expect(plugin.settings.sourceCapture?.llmProviderId).toBe('');
		expect(plugin.settings.sourceCapture?.llmModelId).toBe('');
		expect(saveSettings).toHaveBeenCalledTimes(2);
		expect(select.value).toBe('');
	});

	it('LLM을 사용하지 않는 템플릿(clipping) 선택 시 모델 드롭다운 대신 읽기 전용 안내를 표시한다', () => {
		container = document.createElement('div');
		document.body.appendChild(container);

		const { plugin } = createMockPlugin({ providers: SAMPLE_PROVIDERS });
		const controller = new CaptureController(plugin);
		patchCaptureState({ templateId: 'clipping' });

		instance = mount(CaptureOptionsBar, {
			target: container,
			props: {
				plugin,
				controller,
				mode: 'studio',
				isMobile: false,
				showOptions: true,
				showRunBar: true,
				isGenerating: false,
				isBusy: false,
			},
		});

		const chip = container.querySelector('.lumina-capture-model-chip');
		expect(chip?.classList.contains('is-missing')).toBe(false);
		expect(container.querySelector('#capture-model-select')).toBeNull();
		expect(container.querySelector('.lumina-capture-model-chip__value')).not.toBeNull();
	});

	it('isBusy가 true일 때 모델 드롭다운이 비활성화된다', () => {
		container = document.createElement('div');
		document.body.appendChild(container);

		const { plugin } = createMockPlugin({ providers: SAMPLE_PROVIDERS });
		const controller = new CaptureController(plugin);

		instance = mount(CaptureOptionsBar, {
			target: container,
			props: {
				plugin,
				controller,
				mode: 'studio',
				isMobile: false,
				showOptions: true,
				showRunBar: true,
				isGenerating: true,
				isBusy: true,
			},
		});

		const select = container.querySelector('#capture-model-select') as HTMLSelectElement | null;
		expect(select?.disabled).toBe(true);
	});
});
