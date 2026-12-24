import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';
import type LuminaPlugin from '../../../main';
import {
	getResearchState,
	patchResearchState,
	resetResearchStore,
} from '../../../core/store/researchStore';
import type { ResearchController } from '../researchController';
import ResearchSaveBar from '../ui/ResearchSaveBar.svelte';

describe('ResearchSaveBar', () => {
	let container: HTMLDivElement;
	let mounted: Record<string, unknown> | null = null;

	beforeEach(() => {
		resetResearchStore();
		container = document.createElement('div');
		document.body.appendChild(container);
	});

	afterEach(() => {
		if (mounted) {
			unmount(mounted);
			mounted = null;
		}
		container.remove();
		document.querySelectorAll('.lumina-folder-select__menu').forEach((el) => el.remove());
	});

	it('볼트 폴더 목록 드롭다운에서 저장 폴더를 선택하고 직접 입력 및 폴더 변경 갱신을 반영한다', () => {
		const loadedFolders: Array<{ path: string; children: unknown[] }> = [
			{ path: 'Research', children: [] },
			{ path: 'Projects/AI', children: [] },
		];
		const listeners = new Map<string, Array<() => void>>();

		const plugin = {
			app: {
				vault: {
					getAllLoadedFiles: () => loadedFolders,
					getMarkdownFiles: () => [],
					on: vi.fn((event: string, cb: () => void) => {
						const arr = listeners.get(event) ?? [];
						arr.push(cb);
						listeners.set(event, arr);
						return { event, cb };
					}),
					offref: vi.fn(),
				},
				workspace: {
					openLinkText: vi.fn(),
				},
			},
		} as unknown as LuminaPlugin;

		const controller = {
			updateDraft: vi.fn(),
			addMocTarget: vi.fn(),
			removeMocTarget: vi.fn(),
			saveReport: vi.fn(),
			askReportInChat: vi.fn(),
			applyMocBacklinks: vi.fn(),
			undoLastSave: vi.fn(),
		} as unknown as ResearchController;

		patchResearchState({
			phase: 'review',
			targetFolder: '',
			draft: {
				title: 'Sample Report',
				bodyMarkdown: 'Body',
				fullMarkdown: '# Sample Report\n\nBody',
				usedEvidenceIds: [],
				unusedEvidenceIds: [],
				strippedHallucinatedIds: [],
				conflicts: [],
				knowledgeGaps: [],
				hasTimelineSection: false,
				createdAt: Date.now(),
			},
		});

		mounted = mount(ResearchSaveBar, {
			target: container,
			props: {
				plugin,
				controller,
				onPickMocNote: vi.fn(),
			},
		});
		flushSync();

		const folderInput = container.querySelector('.lumina-save-folder input') as HTMLInputElement | null;
		expect(folderInput).not.toBeNull();

		// 노트 제목(.md 접미사 포함) 및 저장 폴더 라벨 표시 확인
		const labels = Array.from(container.querySelectorAll('.lumina-save-label')).map((el) =>
			el.textContent?.trim(),
		);
		expect(labels).toHaveLength(2);
		expect(container.querySelector('.lumina-save-ext')?.textContent?.trim()).toBe('.md');

		// 포커스 시 볼트 폴더 목록 드롭다운 노출
		folderInput?.dispatchEvent(new FocusEvent('focus'));
		flushSync();

		const options = Array.from(
			document.querySelectorAll('.lumina-folder-select__option'),
		) as HTMLButtonElement[];
		expect(options.map((el) => el.textContent?.trim())).toEqual(['Projects/AI', 'Research']);

		// 목록 항목 클릭 시 researchStore.targetFolder에 반영
		options[1].click();
		flushSync();
		expect(getResearchState().targetFolder).toBe('Research');

		// 직접 입력(새 폴더 경로)도 동일하게 반영
		if (folderInput) {
			folderInput.value = 'Archive/2026';
			folderInput.dispatchEvent(new Event('input', { bubbles: true }));
			flushSync();
		}
		expect(getResearchState().targetFolder).toBe('Archive/2026');

		// 볼트에 새 폴더가 생성되면 드롭다운 목록이 즉시 갱신됨
		loadedFolders.push({ path: 'Zettels', children: [] });
		for (const cb of listeners.get('create') ?? []) {
			cb();
		}
		flushSync();

		const toggleBtn = container.querySelector(
			'.lumina-folder-select__icon-btn[aria-label="Toggle folders"]',
		) as HTMLButtonElement | null;
		toggleBtn?.click();
		flushSync();
		// 열려있으면 닫고 다시 열어 전체 목록 확인
		if (!document.querySelector('.lumina-folder-select__menu')) {
			toggleBtn?.click();
			flushSync();
		}
		const refreshedOptions = Array.from(
			document.querySelectorAll('.lumina-folder-select__option'),
		) as HTMLButtonElement[];
		expect(refreshedOptions.map((el) => el.textContent?.trim())).toEqual([
			'Projects/AI',
			'Research',
			'Zettels',
		]);
	});
});
