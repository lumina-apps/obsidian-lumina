import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { TFile, type App } from 'obsidian';
import {
	VaultMarkdownSuggestModal,
	VaultPdfSuggestModal,
} from '../ui/CaptureVaultSuggestModals';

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

describe('CaptureVaultSuggestModals', () => {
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
});
