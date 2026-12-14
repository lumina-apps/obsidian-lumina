import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { TFile, type App, type WorkspaceLeaf } from 'obsidian';
import type LuminaPlugin from '../../../main';
import { DEFAULT_SETTINGS } from '../../../core/settings/defaultSettings';
import { SOURCE_CAPTURE_VIEW_TYPE } from '../../../shared/constants/viewTypes';
import { CaptureController } from '../captureController';

const mountMock = vi.fn((_comp: unknown, _opts: unknown) => ({ __mounted: true }));
const unmountMock = vi.fn(async (_instance: unknown) => {});

vi.mock('svelte', async () => {
	const actual = await vi.importActual<typeof import('svelte')>('svelte');
	return {
		...actual,
		mount: (comp: unknown, opts: unknown) => mountMock(comp, opts),
		unmount: (instance: unknown) => unmountMock(instance),
	};
});

import {
	SourceCaptureModal,
	VaultMarkdownSuggestModal,
	VaultPdfSuggestModal,
} from '../ui/SourceCaptureModal';

function makeTFile(path: string): TFile {
	const name = path.split('/').pop() ?? path;
	const dot = name.lastIndexOf('.');
	const file = new TFile();
	file.path = path;
	file.name = name;
	file.basename = dot >= 0 ? name.slice(0, dot) : name;
	file.extension = dot >= 0 ? name.slice(dot + 1) : '';
	return file;
}

function createPlugin(overrides?: {
	files?: TFile[];
	mdFiles?: TFile[];
	studioLeaves?: WorkspaceLeaf[];
}): LuminaPlugin {
	const settings = JSON.parse(JSON.stringify(DEFAULT_SETTINGS)) as LuminaPlugin['settings'];
	return {
		app: {
			vault: {
				getFiles: () => overrides?.files ?? [],
				getMarkdownFiles: () => overrides?.mdFiles ?? [],
				getAbstractFileByPath: () => null,
			},
			workspace: {
				getLeavesOfType: (type: string) =>
					type === SOURCE_CAPTURE_VIEW_TYPE ? (overrides?.studioLeaves ?? []) : [],
			},
		},
		settings,
	} as unknown as LuminaPlugin;
}

describe('SourceCaptureModal & SuggestModals', () => {
	beforeEach(() => {
		vi.clearAllMocks();
	});

	afterEach(() => {
		vi.restoreAllMocks();
	});

	it('VaultPdfSuggestModal은 지원 문서(pdf/docx/epub/pptx)만 필터링해 경로순으로 정렬하고 선택 시 onPick을 호출한다', () => {
		const files = [
			makeTFile('Docs/z_slide.PPTX'),
			makeTFile('Docs/image.png'),
			makeTFile('Docs/a_book.epub'),
			makeTFile('Notes/readme.md'),
			makeTFile('Papers/m_paper.pdf'),
			makeTFile('Specs/b_spec.docx'),
		];
		const app = { vault: { getFiles: () => files } } as unknown as App;
		const onPick = vi.fn();

		const modal = new VaultPdfSuggestModal(app, onPick);
		const items = modal.getItems();

		expect(items.map((f) => f.path)).toEqual([
			'Docs/a_book.epub',
			'Docs/z_slide.PPTX',
			'Papers/m_paper.pdf',
			'Specs/b_spec.docx',
		]);
		expect(modal.getItemText(items[0]!)).toBe('Docs/a_book.epub');

		modal.onChooseItem(items[2]!);
		expect(onPick).toHaveBeenCalledTimes(1);
		expect(onPick).toHaveBeenCalledWith(items[2]);
	});

	it('VaultMarkdownSuggestModal은 마크다운 파일을 경로순으로 정렬하고 선택 시 onPick을 호출한다', () => {
		const mdFiles = [
			makeTFile('Templates/Z.md'),
			makeTFile('MOC/Alpha.md'),
		];
		const app = { vault: { getMarkdownFiles: () => mdFiles } } as unknown as App;
		const onPick = vi.fn();

		const modal = new VaultMarkdownSuggestModal(app, 'Pick markdown', onPick);
		const items = modal.getItems();

		expect(items.map((f) => f.path)).toEqual(['MOC/Alpha.md', 'Templates/Z.md']);
		expect(modal.getItemText(items[0]!)).toBe('MOC/Alpha.md');

		modal.onChooseItem(items[1]!);
		expect(onPick).toHaveBeenCalledWith(items[1]);
	});

	it('onOpen 시 contentEl이 아닌 modalEl에 lumina-source-capture-modal 클래스를 추가하고 피커 콜백을 연결한다', () => {
		const pdfFile = makeTFile('Papers/a.pdf');
		const mdFile = makeTFile('Templates/custom.md');
		const plugin = createPlugin({ files: [pdfFile], mdFiles: [mdFile] });
		const controller = new CaptureController(plugin);
		const addVaultFileSpy = vi.spyOn(controller, 'addVaultFile').mockResolvedValue();
		const setCustomTplSpy = vi.spyOn(controller, 'setCustomTemplatePath').mockImplementation(() => {});
		const addMocSpy = vi.spyOn(controller, 'addMocTarget').mockImplementation(() => {});

		const modal = new SourceCaptureModal(plugin, controller);
		(modal as unknown as { app: App }).app = plugin.app;
		modal.open();

		expect(modal.modalEl.classList.contains('lumina-source-capture-modal')).toBe(true);
		expect(modal.contentEl.classList.contains('lumina-source-capture-modal')).toBe(false);
		expect(mountMock).toHaveBeenCalledTimes(1);

		const props = (mountMock.mock.calls[0]?.[1] as {
			props: {
				mode: string;
				onOpenVaultPdfPicker: () => void;
				onPickCustomTemplate: () => void;
				onPickMocNote: () => void;
				onClose: () => void;
			};
		}).props;
		expect(props.mode).toBe('modal');

		vi.spyOn(VaultPdfSuggestModal.prototype, 'open').mockImplementation(function (this: VaultPdfSuggestModal) {
			this.onChooseItem(pdfFile);
		});
		props.onOpenVaultPdfPicker();
		expect(addVaultFileSpy).toHaveBeenCalledWith(pdfFile);

		vi.spyOn(VaultMarkdownSuggestModal.prototype, 'open').mockImplementation(function (this: VaultMarkdownSuggestModal) {
			this.onChooseItem(mdFile);
		});
		props.onPickCustomTemplate();
		expect(setCustomTplSpy).toHaveBeenCalledWith('Templates/custom.md');

		props.onPickMocNote();
		expect(addMocSpy).toHaveBeenCalledWith(mdFile);

		const closeSpy = vi.spyOn(modal, 'close');
		props.onClose();
		expect(closeSpy).toHaveBeenCalledTimes(1);
	});

	it('onClose 시 열린 Studio 탭이 없으면 cancelActiveRun을 호출하고 언마운트·콜백 정리를 수행한다', () => {
		const plugin = createPlugin({ studioLeaves: [] });
		const controller = new CaptureController(plugin);
		const cancelSpy = vi.spyOn(controller, 'cancelActiveRun');
		const onClosed = vi.fn();

		const modal = new SourceCaptureModal(plugin, controller, onClosed);
		modal.open();
		modal.contentEl.appendChild(document.createElement('div'));
		modal.close();

		expect(cancelSpy).toHaveBeenCalledTimes(1);
		expect(unmountMock).toHaveBeenCalledTimes(1);
		expect(modal.contentEl.childElementCount).toBe(0);
		expect(onClosed).toHaveBeenCalledTimes(1);
	});

	it('Studio 탭이 이미 열려 있으면 모달을 닫아도 cancelActiveRun을 호출하지 않는다', () => {
		const plugin = createPlugin({ studioLeaves: [{} as WorkspaceLeaf] });
		const controller = new CaptureController(plugin);
		const cancelSpy = vi.spyOn(controller, 'cancelActiveRun');

		const modal = new SourceCaptureModal(plugin, controller);
		(modal as unknown as { app: App }).app = plugin.app;
		modal.open();
		modal.close();

		expect(cancelSpy).not.toHaveBeenCalled();
	});

	it('onExpandToStudio 호출 시 expandingToTab 플래그로 cancelActiveRun을 우회하고 확장 콜백을 실행한다', () => {
		const plugin = createPlugin({ studioLeaves: [] });
		const controller = new CaptureController(plugin);
		const cancelSpy = vi.spyOn(controller, 'cancelActiveRun');
		const onClosed = vi.fn();
		const onExpand = vi.fn();

		const modal = new SourceCaptureModal(plugin, controller, onClosed, onExpand);
		modal.open();

		const props = (mountMock.mock.calls[0]?.[1] as {
			props: { onExpandToStudio: () => void };
		}).props;
		props.onExpandToStudio();

		expect(cancelSpy).not.toHaveBeenCalled();
		expect(onClosed).toHaveBeenCalledTimes(1);
		expect(onExpand).toHaveBeenCalledTimes(1);

		// 이후 다시 열고 일반 닫기 시에는 expandingToTab이 false로 리셋되어 정상 취소됨
		modal.open();
		modal.close();
		expect(cancelSpy).toHaveBeenCalledTimes(1);
	});
});
