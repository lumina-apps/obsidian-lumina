import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { TFile } from 'obsidian';
import { flushSync, mount, unmount } from 'svelte';
import type LuminaPlugin from '../../../main';
import {
	getResearchState,
	patchResearchState,
	resetResearchStore,
} from '../../../core/store/researchStore';
import {
	FREE_ENTITLEMENT,
	resetEntitlementState,
	setEntitlementState,
} from '../../../core/store/entitlementStore';
import type { ResearchController } from '../researchController';
import ResearchSaveBar from '../ui/ResearchSaveBar.svelte';

describe('ResearchSaveBar', () => {
	let container: HTMLDivElement;
	let mounted: Record<string, unknown> | null = null;

	beforeEach(() => {
		resetResearchStore();
		resetEntitlementState();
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
		resetEntitlementState();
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

	it('제목 편집·빈 제목/저장 중 비활성화·Free/Pro MOC 분기·MOC 칩 제거·저장 후 액션을 검증한다', () => {
		const openLinkText = vi.fn();
		const plugin = {
			app: {
				vault: {
					getAllLoadedFiles: () => [],
					getMarkdownFiles: () => [],
					on: vi.fn(() => ({})),
					offref: vi.fn(),
				},
				workspace: { openLinkText },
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
		const onPickMocNote = vi.fn();

		// Free 티어 MOC 버튼은 🔒 표시 후 addMocTarget(잠금 모달 경로) 호출
		setEntitlementState({
			...FREE_ENTITLEMENT,
			tier: 'free',
			status: 'inactive',
			enabledFeatures: new Set(),
			releasedFeatures: new Set(['deep-research']),
		});
		patchResearchState({
			phase: 'review',
			targetFolder: 'Research',
			mocTargets: [{ path: 'MOC/Hub.md', basename: 'Hub', sectionHeading: '' }],
			lastSaved: {
				filePath: 'Research/Sample Report.md',
				basename: 'Sample Report',
				savedAt: Date.now(),
			},
			lastSaveUndoKind: null,
			mocApplyStatus: 'Applied: 1, Skipped: 0',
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
			props: { plugin, controller, onPickMocNote },
		});
		flushSync();

		const titleInput = container.querySelector('#lumina-research-save-title') as HTMLInputElement;
		titleInput.value = 'Edited Title';
		titleInput.dispatchEvent(new Event('input', { bubbles: true }));
		expect(controller.updateDraft).toHaveBeenCalledWith({ title: 'Edited Title' });

		const mocBtn = container.querySelector('.lumina-save-moc-btn') as HTMLButtonElement;
		expect(mocBtn.textContent).toContain('🔒');
		mocBtn.click();
		expect(controller.addMocTarget).toHaveBeenCalledWith({
			path: '',
			basename: '',
			sectionHeading: '',
		});
		expect(onPickMocNote).not.toHaveBeenCalled();

		// 복원 세션처럼 lastSaveUndoKind === null이면 Undo 버튼은 노출되지 않음 (Free: 노트 열기, 채팅 질문 2개)
		expect(container.querySelectorAll('.lumina-saved-actions button')).toHaveLength(2);
		expect(container.querySelector('.lumina-save-undo-btn')).toBeNull();
		expect(container.querySelector('.lumina-moc-status')?.textContent).toBe('Applied: 1, Skipped: 0');

		// 직전 저장 직후(lastSaveUndoKind: 'trash')에만 Free에서 Undo 포함 3개 노출
		patchResearchState({ lastSaveUndoKind: 'trash' });
		flushSync();
		expect(container.querySelectorAll('.lumina-saved-actions button')).toHaveLength(3);

		// Pro 티어 전환 시 onPickMocNote 호출 및 MOC 백링크 적용 버튼 노출
		setEntitlementState({
			...FREE_ENTITLEMENT,
			tier: 'pro',
			status: 'active',
			enabledFeatures: new Set(['deep-research']),
			releasedFeatures: new Set(['deep-research']),
		});
		flushSync();

		expect(mocBtn.textContent).not.toContain('🔒');
		mocBtn.click();
		expect(onPickMocNote).toHaveBeenCalledTimes(1);

		// MOC 칩 제거
		(container.querySelector('.lumina-moc-chip button') as HTMLButtonElement).click();
		expect(controller.removeMocTarget).toHaveBeenCalledWith('MOC/Hub.md');

		// 저장 버튼 클릭
		(container.querySelector('.lumina-save-cta') as HTMLButtonElement).click();
		expect(controller.saveReport).toHaveBeenCalledTimes(1);

		// 저장 후 4개 버튼(노트 열기·채팅 질문·MOC 백링크 적용·저장 노트 삭제)
		const savedBtns = container.querySelectorAll(
			'.lumina-saved-actions button',
		) as NodeListOf<HTMLButtonElement>;
		expect(savedBtns).toHaveLength(4);
		savedBtns[0].click();
		expect(openLinkText).toHaveBeenCalledWith('Research/Sample Report.md', '', true);
		savedBtns[1].click();
		expect(controller.askReportInChat).toHaveBeenCalledTimes(1);
		savedBtns[2].click();
		expect(controller.applyMocBacklinks).toHaveBeenCalledTimes(1);

		// trash 경로 Undo는 2단계 확인(1차 클릭: is-confirming, 2차 클릭: undoLastSave 실행)
		savedBtns[3].click();
		flushSync();
		expect(savedBtns[3].classList.contains('is-confirming')).toBe(true);
		expect(controller.undoLastSave).not.toHaveBeenCalled();

		savedBtns[3].click();
		flushSync();
		expect(savedBtns[3].classList.contains('is-confirming')).toBe(false);
		expect(controller.undoLastSave).toHaveBeenCalledTimes(1);

		// isApplyingMoc: true 시 적용 버튼 비활성화
		patchResearchState({ isApplyingMoc: true });
		flushSync();
		expect(savedBtns[2].disabled).toBe(true);

		// 빈 제목 및 saving 상태 시 저장 버튼 및 Undo 버튼 비활성화
		patchResearchState({
			phase: 'saving',
			draft: {
				...getResearchState().draft!,
				title: '   ',
			},
		});
		flushSync();
		expect((container.querySelector('.lumina-save-cta') as HTMLButtonElement).disabled).toBe(true);
		expect(savedBtns[3].disabled).toBe(true);
		expect(titleInput.disabled).toBe(true);
	});

	it('동일 경로 저장 노트가 실존하면 업데이트/사본 저장 버튼과 미저장 변경 배지를 표시한다', () => {
		const savedFile = Object.assign(new TFile(), {
			path: 'Research/Sample Report.md',
			basename: 'Sample Report',
		});
		const plugin = {
			app: {
				vault: {
					configDir: '.obsidian',
					getAllLoadedFiles: () => [savedFile],
					getMarkdownFiles: () => [savedFile],
					getAbstractFileByPath: (p: string) => (p === savedFile.path ? savedFile : null),
					on: vi.fn(() => ({})),
					offref: vi.fn(),
				},
				workspace: { openLinkText: vi.fn() },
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
			targetFolder: 'Research',
			isDraftDirty: true,
			lastSaved: {
				filePath: 'Research/Sample Report.md',
				basename: 'Sample Report',
				savedAt: Date.now(),
			},
			draft: {
				title: 'Sample Report',
				bodyMarkdown: 'Edited body',
				fullMarkdown: '# Sample Report\n\nEdited body',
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
			props: { plugin, controller, onPickMocNote: vi.fn() },
		});
		flushSync();

		expect(container.querySelector('.lumina-unsaved-badge')).not.toBeNull();
		const copyBtn = container.querySelector('.lumina-save-copy-btn') as HTMLButtonElement | null;
		expect(copyBtn).not.toBeNull();
		expect(copyBtn?.classList.contains('lumina-pill-btn')).toBe(false);
		copyBtn?.click();
		expect(controller.saveReport).toHaveBeenCalledWith('copy');

		// 제목이 달라지면 업데이트 불가 → 사본 저장 버튼 숨김
		patchResearchState({
			draft: { ...getResearchState().draft!, title: 'Different Title' },
		});
		flushSync();
		expect(container.querySelector('.lumina-save-copy-btn')).toBeNull();
	});

	it('Undo 버튼은 trash 3초 확인 타임아웃, 상태 변경 시 확인 해제, restore 1회 클릭 실행을 처리한다', () => {
		vi.useFakeTimers();
		try {
			const plugin = {
				app: {
					vault: {
						getAllLoadedFiles: () => [],
						getMarkdownFiles: () => [],
						on: vi.fn(() => ({})),
						offref: vi.fn(),
					},
					workspace: { openLinkText: vi.fn() },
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
				targetFolder: 'Research',
				lastSaved: {
					filePath: 'Research/Sample Report.md',
					basename: 'Sample Report',
					savedAt: Date.now(),
				},
				lastSaveUndoKind: 'trash',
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
				props: { plugin, controller, onPickMocNote: vi.fn() },
			});
			flushSync();

			const undoBtn = container.querySelector('.lumina-save-undo-btn') as HTMLButtonElement | null;
			expect(undoBtn).not.toBeNull();

			// 1차 클릭 → is-confirming 진입, 3초 경과 시 자동 해제
			undoBtn?.click();
			flushSync();
			expect(undoBtn?.classList.contains('is-confirming')).toBe(true);
			vi.advanceTimersByTime(3000);
			flushSync();
			expect(undoBtn?.classList.contains('is-confirming')).toBe(false);

			// 1차 클릭 후 저장 대상 파일이 바뀌면 확인 상태가 즉시 해제됨
			undoBtn?.click();
			flushSync();
			expect(undoBtn?.classList.contains('is-confirming')).toBe(true);
			patchResearchState({
				lastSaved: {
					filePath: 'Research/Sample Report 2.md',
					basename: 'Sample Report 2',
					savedAt: Date.now(),
				},
			});
			flushSync();
			expect(undoBtn?.classList.contains('is-confirming')).toBe(false);

			// restore 유형에서는 2단계 확인 없이 1회 클릭으로 즉시 실행
			patchResearchState({ lastSaveUndoKind: 'restore' });
			flushSync();
			undoBtn?.click();
			flushSync();
			expect(undoBtn?.classList.contains('is-confirming')).toBe(false);
			expect(controller.undoLastSave).toHaveBeenCalledTimes(1);

			// isUndoingSave: true 시 Undo 버튼 비활성화
			patchResearchState({ isUndoingSave: true });
			flushSync();
			expect(undoBtn?.disabled).toBe(true);
		} finally {
			vi.useRealTimers();
		}
	});

	it('충돌 회피((2).md)로 저장된 보고서는 저장 당시 폴더·제목 스냅샷과 일치할 때 업데이트/사본 UI를 유지한다', () => {
		const suffixedFile = Object.assign(new TFile(), {
			path: 'Research/Sample Report (2).md',
			basename: 'Sample Report (2)',
		});
		const plugin = {
			app: {
				vault: {
					configDir: '.obsidian',
					getAllLoadedFiles: () => [suffixedFile],
					getMarkdownFiles: () => [suffixedFile],
					getAbstractFileByPath: (p: string) => (p === suffixedFile.path ? suffixedFile : null),
					on: vi.fn(() => ({})),
					offref: vi.fn(),
				},
				workspace: { openLinkText: vi.fn() },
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
			targetFolder: 'Research',
			lastSaved: {
				filePath: 'Research/Sample Report (2).md',
				basename: 'Sample Report (2)',
				savedAt: Date.now(),
				savedFolder: 'Research',
				savedTitle: 'Sample Report',
			},
			draft: {
				title: 'Sample Report',
				bodyMarkdown: 'Edited body',
				fullMarkdown: '# Sample Report\n\nEdited body',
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
			props: { plugin, controller, onPickMocNote: vi.fn() },
		});
		flushSync();

		expect(container.querySelector('.lumina-save-copy-btn')).not.toBeNull();

		// 제목을 변경하면 신규 저장 모드로 전환
		patchResearchState({
			draft: {
				...getResearchState().draft!,
				title: 'Renamed Report',
			},
		});
		flushSync();
		expect(container.querySelector('.lumina-save-copy-btn')).toBeNull();
	});
});
