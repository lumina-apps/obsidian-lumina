/** @vitest-environment jsdom */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { MarkdownRenderer, TFile } from 'obsidian';
import { flushSync, mount, unmount } from 'svelte';
import { DEFAULT_SETTINGS } from '../../../core/settings/defaultSettings';
import { settingsStore } from '../../../core/store/settingsStore';
import type LuminaPlugin from '../../../main';
import { t } from '../../../shared/locales/helpers';
import * as clipboardUtils from '../../../shared/utils/clipboardUtils';
import CaptureTemplatePreviewPane from '../ui/CaptureTemplatePreviewPane.svelte';

describe('CaptureTemplatePreviewPane', () => {
	let container: HTMLDivElement;
	let mounted: Record<string, unknown> | null = null;

	beforeEach(() => {
		vi.restoreAllMocks();
		settingsStore.set(JSON.parse(JSON.stringify(DEFAULT_SETTINGS)) as LuminaPlugin['settings']);
		container = document.createElement('div');
		document.body.appendChild(container);
	});

	afterEach(() => {
		if (mounted) {
			void unmount(mounted);
			mounted = null;
		}
		container.remove();
	});

	it('Pro 커스텀 볼트 템플릿에서 렌더링 모드 변수 클릭 시 클립보드 복사하고, 원문 인라인 편집 모드에서는 커서 삽입·실시간 미리보기·저장 버튼을 동작시킨다', async () => {
		const copySpy = vi.spyOn(clipboardUtils, 'copyToClipboard').mockResolvedValue(undefined);
		const renderSpy = vi.mocked(MarkdownRenderer.render).mockImplementation(async (_app, md, el) => {
			const div = document.createElement('div');
			div.textContent = md;
			el.appendChild(div);
		});

		const tplPath = 'Templates/SourceCapture/MyCapture.md';
		const tplFile = new TFile();
		tplFile.path = tplPath;
		tplFile.extension = 'md';
		let diskContent = '---\ntitle: "{{title}}"\n---\n## Summary\n';

		const modifySpy = vi.fn(async (_f: TFile, next: string) => {
			diskContent = next;
		});

		const plugin = {
			settings: JSON.parse(JSON.stringify(DEFAULT_SETTINGS)),
			app: {
				vault: {
					configDir: '.obsidian',
					getAbstractFileByPath: vi.fn((p: string) => (p === tplPath ? tplFile : null)),
					read: vi.fn(async () => diskContent),
					modify: modifySpy,
					on: vi.fn(() => ({})),
					offref: vi.fn(),
				},
			},
		} as unknown as LuminaPlugin;

		mounted = mount(CaptureTemplatePreviewPane, {
			target: container,
			props: {
				plugin,
				templateId: 'custom',
				isPro: true,
				customTemplatePath: tplPath,
			},
		});
		flushSync();

		// 볼트 파일 로드 후 기본은 렌더링 탭, 비활성 저장 버튼 노출 확인
		await vi.waitFor(() => {
			flushSync();
			const saveBtn = container.querySelector<HTMLButtonElement>('[data-template-action="save"]');
			expect(saveBtn).not.toBeNull();
			expect(saveBtn?.disabled).toBe(true);
		});

		const saveBtn = container.querySelector<HTMLButtonElement>('[data-template-action="save"]');

		// 지원 변수 토글 후 렌더링 상태에서 {{summary}} 클릭 -> 원문 전환 없이 클립보드 복사만 수행
		container.querySelector<HTMLButtonElement>('.lumina-capture-tpl-preview__vars-toggle')?.click();
		flushSync();

		const summaryChip = Array.from(
			container.querySelectorAll<HTMLButtonElement>('.lumina-capture-tpl-preview__var-chip'),
		).find((btn) => btn.textContent?.trim() === '{{summary}}');
		expect(summaryChip).toBeDefined();
		expect(summaryChip?.title).toContain(t('sourceCapture.preview.copyVarTooltip'));

		summaryChip?.click();
		await Promise.resolve();
		flushSync();

		expect(copySpy).toHaveBeenCalledWith(
			'{{summary}}',
			t('sourceCapture.preview.varCopied', { token: '{{summary}}' }),
		);
		expect(container.querySelector('.lumina-capture-tpl-preview__editor')).toBeNull();
		expect(saveBtn?.disabled).toBe(true);

		// 원문 탭으로 전환 후 툴팁이 삽입 안내로 바뀌며 클릭 시 편집기에 삽입
		const sourceBtn = Array.from(
			container.querySelectorAll<HTMLButtonElement>('.lumina-capture-tpl-preview__mode-btn'),
		).find((btn) => btn.textContent?.trim() === t('sourceCapture.preview.sourceViewBtn'));
		sourceBtn?.click();
		flushSync();

		expect(summaryChip?.title).toContain(t('common.insertVarTooltip'));

		summaryChip?.click();
		await Promise.resolve();
		flushSync();

		const editor = container.querySelector<HTMLTextAreaElement>(
			'.lumina-capture-tpl-preview__editor',
		)!;
		expect(editor).not.toBeNull();
		expect(editor.value).toBe('---\ntitle: "{{title}}"\n---\n## Summary\n{{summary}}');
		expect(saveBtn?.disabled).toBe(false);

		// 렌더링 탭으로 전환하면 저장 전 초안 변경분도 즉시 미리보기에 반영
		const renderedBtn = Array.from(
			container.querySelectorAll<HTMLButtonElement>('.lumina-capture-tpl-preview__mode-btn'),
		).find((btn) => btn.textContent?.trim() === t('sourceCapture.preview.renderedViewBtn'));
		renderedBtn?.click();
		flushSync();

		await vi.waitFor(() => {
			expect(renderSpy).toHaveBeenCalled();
			expect(
				container.querySelector('.lumina-capture-tpl-preview__rendered')?.textContent,
			).toContain('{{summary}}');
		});

		// 렌더링 상태에서 {{quotes}} 칩 클릭 시 원문 전환 없이 클립보드 복사만 수행
		const quotesChip = Array.from(
			container.querySelectorAll<HTMLButtonElement>('.lumina-capture-tpl-preview__var-chip'),
		).find((btn) => btn.textContent?.trim() === '{{quotes}}');
		quotesChip?.click();
		await Promise.resolve();
		flushSync();

		expect(copySpy).toHaveBeenCalledWith(
			'{{quotes}}',
			t('sourceCapture.preview.varCopied', { token: '{{quotes}}' }),
		);
		expect(container.querySelector('.lumina-capture-tpl-preview__editor')).toBeNull();

		// 다시 원문 탭으로 전환 후 {{quotes}} 칩 클릭 시 기존 저장 커서 위치에 이어 삽입됨
		sourceBtn?.click();
		flushSync();
		quotesChip?.click();
		await Promise.resolve();
		flushSync();

		const reopenedEditor = container.querySelector<HTMLTextAreaElement>(
			'.lumina-capture-tpl-preview__editor',
		);
		expect(reopenedEditor?.value).toBe('---\ntitle: "{{title}}"\n---\n## Summary\n{{summary}}{{quotes}}');

		// 저장 버튼 클릭 시 vault.modify 호출 후 다시 비활성화
		saveBtn?.click();
		await vi.waitFor(() => {
			expect(modifySpy).toHaveBeenCalledWith(
				tplFile,
				'---\ntitle: "{{title}}"\n---\n## Summary\n{{summary}}{{quotes}}',
			);
		});
		flushSync();
		expect(saveBtn?.disabled).toBe(true);
	});

	it('무료 미리보기에서는 편집기와 저장 버튼을 숨기고 읽기 전용 원문을 유지한다', () => {
		const plugin = {
			settings: JSON.parse(JSON.stringify(DEFAULT_SETTINGS)),
			app: {
				vault: {
					configDir: '.obsidian',
					getAbstractFileByPath: vi.fn(() => null),
					on: vi.fn(() => ({})),
					offref: vi.fn(),
				},
			},
		} as unknown as LuminaPlugin;

		mounted = mount(CaptureTemplatePreviewPane, {
			target: container,
			props: {
				plugin,
				templateId: 'custom',
				isPro: false,
				isLockedProPreview: true,
			},
		});
		flushSync();

		expect(container.querySelector('[data-template-action="save"]')).toBeNull();
		expect(container.querySelector('.lumina-capture-tpl-preview__editor')).toBeNull();
		// 기본 렌더링 탭에서 원문 탭으로 전환 시 읽기 전용 <pre> 표시
		const sourceBtn = Array.from(
			container.querySelectorAll<HTMLButtonElement>('.lumina-capture-tpl-preview__mode-btn'),
		).find((btn) => btn.textContent?.trim() === t('sourceCapture.preview.sourceViewBtn'));
		sourceBtn?.click();
		flushSync();
		expect(container.querySelector('.lumina-capture-tpl-preview__source')).not.toBeNull();
	});
});
