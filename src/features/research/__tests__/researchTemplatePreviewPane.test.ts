/** @vitest-environment jsdom */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { MarkdownRenderer, TFile } from 'obsidian';
import { flushSync, mount, unmount } from 'svelte';
import type LuminaPlugin from '../../../main';
import { t } from '../../../shared/locales/helpers';
import ResearchTemplatePreviewPane from '../ui/ResearchTemplatePreviewPane.svelte';

describe('ResearchTemplatePreviewPane', () => {
	let container: HTMLDivElement;
	let mounted: Record<string, unknown> | null = null;

	beforeEach(() => {
		vi.restoreAllMocks();
		container = document.createElement('div');
		document.body.appendChild(container);
	});

	afterEach(() => {
		if (mounted) {
			unmount(mounted);
			mounted = null;
		}
		container.remove();
	});

	it('내장 briefing 템플릿 미리보기(배지·프론트매터 칩·MarkdownRenderer·안내문)를 렌더링한다', async () => {
		const renderSpy = vi.mocked(MarkdownRenderer.render).mockImplementation(async (_app, md, el) => {
			const p = document.createElement('p');
			p.textContent = md;
			el.appendChild(p);
		});
		const plugin = {
			app: {
				vault: {
					getAbstractFileByPath: vi.fn(() => null),
					on: vi.fn(() => ({})),
					offref: vi.fn(),
				},
			},
		} as unknown as LuminaPlugin;

		mounted = mount(ResearchTemplatePreviewPane, {
			target: container,
			props: {
				plugin,
				templateId: 'briefing',
				scope: 'web',
				depth: 'quick',
				isPro: false,
			},
		});
		flushSync();
		await vi.waitFor(() => {
			expect(renderSpy).toHaveBeenCalled();
			expect(container.querySelector('.lumina-research-tpl-preview__rendered p')).not.toBeNull();
		});

		expect(container.querySelector('.lumina-research-tpl-preview__badge')?.textContent?.trim()).toBe(
			t('deepResearch.preview.structureBadge'),
		);
		expect(container.querySelectorAll('.lumina-research-tpl-preview__fm-chip').length).toBeGreaterThan(0);
		expect(container.querySelector('.lumina-research-tpl-preview__pro-banner')).toBeNull();
		expect(container.querySelector('.lumina-research-tpl-preview__footer-note')?.textContent?.trim()).toBe(
			t('deepResearch.preview.autoMetaNotice'),
		);
	});

	it('무료 사용자의 잠긴 Pro 템플릿 미리보기에서 배지·업그레이드·무료 복귀 버튼을 동작시킨다', () => {
		vi.mocked(MarkdownRenderer.render).mockResolvedValue(undefined);
		const onUpgradePro = vi.fn();
		const onSwitchToBriefing = vi.fn();
		const plugin = {
			app: {
				vault: {
					getAbstractFileByPath: vi.fn(() => null),
					on: vi.fn(() => ({})),
					offref: vi.fn(),
				},
			},
		} as unknown as LuminaPlugin;

		mounted = mount(ResearchTemplatePreviewPane, {
			target: container,
			props: {
				plugin,
				templateId: 'comparison',
				scope: 'web',
				depth: 'standard',
				isPro: false,
				isLockedProPreview: true,
				onUpgradePro,
				onSwitchToBriefing,
			},
		});
		flushSync();

		expect(container.querySelector('.lumina-research-tpl-preview__pill.is-pro')).not.toBeNull();
		const bannerBtns = container.querySelectorAll(
			'.lumina-research-tpl-preview__pro-actions button',
		) as NodeListOf<HTMLButtonElement>;
		expect(bannerBtns).toHaveLength(2);
		bannerBtns[0].click();
		bannerBtns[1].click();
		expect(onUpgradePro).toHaveBeenCalledTimes(1);
		expect(onSwitchToBriefing).toHaveBeenCalledTimes(1);
	});

	it('Pro custom 템플릿에 유효한 파일이 없으면 스타터 바를 노출하고 버튼 동작 및 비활성화를 처리한다', async () => {
		vi.mocked(MarkdownRenderer.render).mockResolvedValue(undefined);
		const onCreateStarterTemplate = vi.fn();
		const onPickCustomTemplate = vi.fn();
		const plugin = {
			app: {
				vault: {
					getAbstractFileByPath: vi.fn(() => null),
					on: vi.fn(() => ({})),
					offref: vi.fn(),
				},
			},
		} as unknown as LuminaPlugin;

		mounted = mount(ResearchTemplatePreviewPane, {
			target: container,
			props: {
				plugin,
				templateId: 'custom',
				scope: 'vault',
				depth: 'standard',
				isPro: true,
				customTemplatePath: '',
				isCreatingStarter: false,
				onCreateStarterTemplate,
				onPickCustomTemplate,
			},
		});
		flushSync();

		await vi.waitFor(() => {
			expect(container.querySelector('.lumina-research-tpl-preview__starter-bar')).not.toBeNull();
		});

		const starterBtns = container.querySelectorAll(
			'.lumina-research-tpl-preview__starter-actions button',
		) as NodeListOf<HTMLButtonElement>;
		expect(starterBtns).toHaveLength(2);
		expect(starterBtns[0].disabled).toBe(false);
		starterBtns[0].click();
		starterBtns[1].click();
		expect(onCreateStarterTemplate).toHaveBeenCalledTimes(1);
		expect(onPickCustomTemplate).toHaveBeenCalledTimes(1);

		unmount(mounted);
		mounted = mount(ResearchTemplatePreviewPane, {
			target: container,
			props: {
				plugin,
				templateId: 'custom',
				scope: 'vault',
				depth: 'standard',
				isPro: true,
				customTemplatePath: '',
				isCreatingStarter: true,
				onCreateStarterTemplate,
			},
		});
		flushSync();
		const disabledBtn = container.querySelector(
			'.lumina-research-tpl-preview__starter-actions button',
		) as HTMLButtonElement | null;
		expect(disabledBtn?.disabled).toBe(true);
	});

	it('Pro custom 유효 볼트 파일을 로드하고 원문/렌더링 전환·파일 열기·modify 이벤트 재로드를 수행한다', async () => {
		vi.mocked(MarkdownRenderer.render).mockImplementation(async (_app, md, el) => {
			const div = document.createElement('div');
			div.textContent = md;
			el.appendChild(div);
		});

		const tplFile = Object.assign(new TFile(), {
			path: 'Templates/MyResearch.md',
			basename: 'MyResearch',
			extension: 'md',
		});
		let fileContent = '---\ntags:\n  - custom\n---\n## Custom Summary\nInitial';
		const openFile = vi.fn().mockResolvedValue(undefined);
		const modifyListeners: Array<() => void> = [];

		const modifySpy = vi.fn(async (_f: TFile, next: string) => {
			fileContent = next;
		});
		const plugin = {
			app: {
				vault: {
					getAbstractFileByPath: vi.fn((p: string) => (p === tplFile.path ? tplFile : null)),
					read: vi.fn(async () => fileContent),
					cachedRead: vi.fn(async () => fileContent),
					modify: modifySpy,
					on: vi.fn((event: string, cb: () => void) => {
						if (event === 'modify') modifyListeners.push(cb);
						return { event, cb };
					}),
					offref: vi.fn(),
				},
				workspace: {
					getLeaf: vi.fn(() => ({ openFile })),
				},
			},
		} as unknown as LuminaPlugin;

		mounted = mount(ResearchTemplatePreviewPane, {
			target: container,
			props: {
				plugin,
				templateId: 'custom',
				scope: 'vault-web',
				depth: 'deep',
				isPro: true,
				customTemplatePath: tplFile.path,
			},
		});
		flushSync();

		await vi.waitFor(() => {
			expect(
				container.querySelector('.lumina-research-tpl-preview__file-path')?.textContent?.trim(),
			).toBe(tplFile.path);
		});
		expect(container.querySelector('.lumina-research-tpl-preview__starter-bar')).toBeNull();

		// 원문 보기 전환 -> 인라인 편집기(textarea) 표시 및 볼트 modify 이벤트 반영 확인
		const modeBtns = container.querySelectorAll(
			'.lumina-research-tpl-preview__mode-btn',
		) as NodeListOf<HTMLButtonElement>;
		expect(modeBtns).toHaveLength(2);
		modeBtns[0].click();
		flushSync();
		const editor = container.querySelector<HTMLTextAreaElement>(
			'textarea.lumina-research-tpl-preview__editor',
		);
		expect(editor).not.toBeNull();
		expect(editor?.value).toContain('## Custom Summary');

		const saveBtn = container.querySelector<HTMLButtonElement>('[data-template-action="save"]');
		expect(saveBtn).not.toBeNull();
		expect(saveBtn?.disabled).toBe(true);

		// 볼트 modify 이벤트 시 재로드 (dirty가 아닐 때 자동 동기화)
		fileContent = '## Custom Summary\nUpdated content';
		modifyListeners.forEach((cb) => cb());
		flushSync();
		await vi.waitFor(() => {
			expect(
				container.querySelector<HTMLTextAreaElement>('textarea.lumina-research-tpl-preview__editor')?.value,
			).toContain('Updated content');
		});

		// 인라인 편집 중(dirty) 외부 modify 이벤트가 발생해도 미저장 초안을 덮어쓰지 않음
		const latestEditor = container.querySelector<HTMLTextAreaElement>(
			'textarea.lumina-research-tpl-preview__editor',
		)!;
		latestEditor.value = '## Custom Summary\nEdited inline';
		latestEditor.dispatchEvent(new Event('input', { bubbles: true }));
		flushSync();
		fileContent = '## Custom Summary\nExternal overwrite attempt';
		modifyListeners.forEach((cb) => cb());
		flushSync();
		await new Promise((r) => setTimeout(r, 10));
		flushSync();
		expect(latestEditor.value).toBe('## Custom Summary\nEdited inline');

		// 저장 버튼으로 볼트 파일에 저장
		expect(saveBtn?.disabled).toBe(false);
		saveBtn?.click();
		await vi.waitFor(() => {
			expect(modifySpy).toHaveBeenCalledWith(tplFile, '## Custom Summary\nEdited inline');
		});
		flushSync();
		expect(saveBtn?.disabled).toBe(true);

		// 렌더링 보기 복귀
		modeBtns[1].click();
		flushSync();
		await vi.waitFor(() => {
			expect(container.querySelector('.lumina-research-tpl-preview__rendered')).not.toBeNull();
		});

		// 파일 열기 버튼 클릭
		const openBtn = container.querySelector(
			'[data-template-action="open"]',
		) as HTMLButtonElement | null;
		expect(openBtn).not.toBeNull();
		openBtn?.click();
		await vi.waitFor(() => {
			expect(openFile).toHaveBeenCalledWith(tplFile);
		});
	});
});
