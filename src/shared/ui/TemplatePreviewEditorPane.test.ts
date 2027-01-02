/** @vitest-environment jsdom */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { MarkdownRenderer, TFile, type App } from 'obsidian';
import { flushSync, mount, unmount } from 'svelte';
import { t } from '../locales/helpers';
import { copyToClipboard } from '../utils/clipboardUtils';
import TemplatePreviewEditorPane from './TemplatePreviewEditorPane.svelte';

vi.mock('../utils/clipboardUtils', () => ({
	copyToClipboard: vi.fn().mockResolvedValue(true),
}));

describe('TemplatePreviewEditorPane', () => {
	let container: HTMLDivElement;
	let mounted: Record<string, unknown> | null = null;

	beforeEach(() => {
		vi.clearAllMocks();
		container = document.createElement('div');
		document.body.appendChild(container);
		vi.mocked(MarkdownRenderer.render).mockImplementation(async (_app, md, el) => {
			const div = document.createElement('div');
			div.textContent = md;
			el.appendChild(div);
		});
	});

	afterEach(() => {
		if (mounted) {
			void unmount(mounted);
			mounted = null;
		}
		container.remove();
	});

	function makeApp(tplFile: TFile, onModify: (file: TFile, content: string) => Promise<void>): App {
		return {
			vault: {
				getAbstractFileByPath: vi.fn((p: string) => (p === tplFile.path ? tplFile : null)),
				modify: vi.fn(onModify),
			},
			workspace: {
				getLeaf: vi.fn(() => ({ openFile: vi.fn().mockResolvedValue(undefined) })),
			},
		} as unknown as App;
	}

	it('렌더링 모드에서 변수 클릭 시 클립보드 복사만 하고, 원문 편집 모드에서는 커서 삽입·실시간 미리보기·저장·Cmd+S가 동작한다', async () => {
		const tplFile = new TFile();
		tplFile.path = 'Templates/SharedTest.md';
		tplFile.extension = 'md';
		const saved: string[] = [];
		const app = makeApp(tplFile, async (_f, content) => {
			saved.push(content);
		});

		mounted = mount(TemplatePreviewEditorPane, {
			target: container,
			props: {
				app,
				logDomain: 'voice',
				hoverSource: 'test-hover',
				badgeText: 'Preview',
				templateTitle: 'Custom',
				isPro: true,
				isProTemplate: true,
				isCustomTemplate: true,
				isCustomVaultFile: true,
				customFilePath: tplFile.path,
				rawTemplateText: '## Intro\n',
				markdownBody: '## Intro\n',
				chips: [{ text: 'initial: true', variant: 'mono' }],
				buildLiveDraftPreview: (draft: string) => ({
					markdownBody: `LIVE:${draft}`,
					chips: [{ text: 'dirty: true', variant: 'accent' }],
				}),
				openFileLabel: 'Open',
				sourceViewLabel: 'Source',
				renderedViewLabel: 'Rendered',
				variableSpecs: [
					{ key: 'summary', token: '{{summary}}', descKey: 'voiceNote.customTemplate.vars.summary' },
				],
				supportedVarsLabel: 'Variables',
				copyVarTooltip: 'Copy',
				formatVarCopied: (token: string) => `Copied ${token}`,
			},
		});
		flushSync();

		// 기본값은 렌더링 탭
		const modeBtns = container.querySelectorAll<HTMLButtonElement>('.lumina-tpl-preview__mode-btn');
		expect(modeBtns[0]?.getAttribute('aria-pressed')).toBe('false');
		expect(modeBtns[1]?.getAttribute('aria-pressed')).toBe('true');

		const saveBtn = container.querySelector<HTMLButtonElement>('[data-template-action="save"]');
		expect(saveBtn?.disabled).toBe(true);

		// 렌더링 모드에서 변수 칩 토글 후 클릭 -> 원문 전환 없이 클립보드 복사만 수행
		container.querySelector<HTMLButtonElement>('.lumina-tpl-preview__vars-toggle')?.click();
		flushSync();
		const chip = container.querySelector<HTMLButtonElement>('.lumina-tpl-preview__var-chip');
		expect(chip?.title).toContain('Copy');
		expect(chip?.title).not.toContain(t('common.insertVarTooltip'));
		chip?.click();
		await Promise.resolve();
		flushSync();

		expect(copyToClipboard).toHaveBeenCalledTimes(1);
		expect(copyToClipboard).toHaveBeenCalledWith('{{summary}}', 'Copied {{summary}}');
		expect(container.querySelector('.lumina-tpl-preview__editor')).toBeNull();
		expect(modeBtns[1]?.getAttribute('aria-pressed')).toBe('true');
		expect(saveBtn?.disabled).toBe(true);

		// 원문 탭으로 전환하면 편집기가 열리고 툴팁이 삽입 안내로 바뀜
		modeBtns[0]?.click();
		flushSync();
		const editor = container.querySelector<HTMLTextAreaElement>('.lumina-tpl-preview__editor');
		expect(editor).not.toBeNull();
		expect(chip?.title).toContain(t('common.insertVarTooltip'));

		// 원문 모드에서 클릭 -> 클립보드 복사 없이 편집기에 삽입
		chip?.click();
		await Promise.resolve();
		flushSync();

		expect(copyToClipboard).toHaveBeenCalledTimes(1);
		expect(editor?.value).toBe('## Intro\n{{summary}}');
		expect(saveBtn?.disabled).toBe(false);

		// 렌더링 탭으로 전환 시 저장 전 실시간 미리보기와 칩 반영, 칩 클릭 시 복사만 수행
		modeBtns[1]?.click();
		flushSync();
		await vi.waitFor(() => {
			expect(container.querySelector('.lumina-tpl-preview__rendered')?.textContent).toContain(
				'LIVE:## Intro\n{{summary}}',
			);
		});
		expect(container.querySelector('.lumina-tpl-preview__chip')?.textContent?.trim()).toBe('dirty: true');

		chip?.click();
		await Promise.resolve();
		flushSync();
		expect(copyToClipboard).toHaveBeenCalledTimes(2);
		expect(container.querySelector('.lumina-tpl-preview__editor')).toBeNull();
		expect(modeBtns[1]?.getAttribute('aria-pressed')).toBe('true');

		// Cmd+S 저장
		modeBtns[0]?.click();
		flushSync();
		const reopenedEditor = container.querySelector<HTMLTextAreaElement>('.lumina-tpl-preview__editor');
		reopenedEditor?.dispatchEvent(
			new KeyboardEvent('keydown', { key: 's', metaKey: true, bubbles: true, cancelable: true }),
		);
		await vi.waitFor(() => {
			expect(saved).toEqual(['## Intro\n{{summary}}']);
		});
		flushSync();
		expect(saveBtn?.disabled).toBe(true);
	});

	it('파일 열기 버튼 클릭 시 새 탭(tab)으로 템플릿 파일을 연다', async () => {
		const tplFile = new TFile();
		tplFile.path = 'Templates/OpenTest.md';
		tplFile.extension = 'md';
		const openFile = vi.fn().mockResolvedValue(undefined);
		const getLeaf = vi.fn(() => ({ openFile }));
		const app = {
			vault: {
				getAbstractFileByPath: vi.fn((p: string) => (p === tplFile.path ? tplFile : null)),
				modify: vi.fn(),
			},
			workspace: { getLeaf },
		} as unknown as App;

		mounted = mount(TemplatePreviewEditorPane, {
			target: container,
			props: {
				app,
				logDomain: 'capture',
				hoverSource: 'test-hover',
				badgeText: 'Preview',
				templateTitle: 'Custom',
				isPro: true,
				isProTemplate: true,
				isCustomTemplate: true,
				isCustomVaultFile: true,
				customFilePath: tplFile.path,
				rawTemplateText: 'v1',
				markdownBody: 'v1',
				openFileLabel: 'Open',
				sourceViewLabel: 'Source',
				renderedViewLabel: 'Rendered',
			},
		});
		flushSync();

		const openBtn = container.querySelector<HTMLButtonElement>('[data-template-action="open"]');
		expect(openBtn).not.toBeNull();
		openBtn?.click();
		await vi.waitFor(() => {
			expect(getLeaf).toHaveBeenCalledWith('tab');
			expect(openFile).toHaveBeenCalledWith(tplFile);
		});
	});

	it('무료·미연결 미리보기에서는 읽기 전용 원문과 클립보드 복사로 동작한다', async () => {
		const tplFile = new TFile();
		tplFile.path = 'Templates/Free.md';
		tplFile.extension = 'md';
		const app = makeApp(tplFile, async () => undefined);

		mounted = mount(TemplatePreviewEditorPane, {
			target: container,
			props: {
				app,
				logDomain: 'research',
				hoverSource: 'test-hover',
				badgeText: 'Preview',
				templateTitle: 'Custom',
				isPro: false,
				isProTemplate: true,
				isLockedProPreview: true,
				isCustomTemplate: true,
				isCustomVaultFile: false,
				rawTemplateText: '## Sample\n{{title}}',
				markdownBody: '## Sample\n{{title}}',
				defaultViewMode: 'source',
				openFileLabel: 'Open',
				sourceViewLabel: 'Source',
				renderedViewLabel: 'Rendered',
				variableSpecs: [
					{ key: 'title', token: '{{title}}', descKey: 'voiceNote.customTemplate.vars.title' },
				],
				supportedVarsLabel: 'Variables',
				copyVarTooltip: 'Copy',
				formatVarCopied: (token: string) => `Copied ${token}`,
			},
		});
		flushSync();

		expect(container.querySelector('[data-template-action="save"]')).toBeNull();
		expect(container.querySelector('.lumina-tpl-preview__editor')).toBeNull();
		expect(container.querySelector('.lumina-tpl-preview__source')?.textContent).toContain('## Sample');

		container.querySelector<HTMLButtonElement>('.lumina-tpl-preview__vars-toggle')?.click();
		flushSync();
		container.querySelector<HTMLButtonElement>('.lumina-tpl-preview__var-chip')?.click();
		await Promise.resolve();
		expect(copyToClipboard).toHaveBeenCalledWith('{{title}}', 'Copied {{title}}');
	});
});
