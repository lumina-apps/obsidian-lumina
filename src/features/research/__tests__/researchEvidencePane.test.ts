/** @vitest-environment jsdom */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';
import type LuminaPlugin from '../../../main';
import {
	getResearchState,
	patchResearchState,
	resetResearchStore,
} from '../../../core/store/researchStore';
import type { ResearchController } from '../researchController';
import ResearchEvidencePane from '../ui/ResearchEvidencePane.svelte';

describe('ResearchEvidencePane', () => {
	let container: HTMLDivElement;
	let mounted: Record<string, unknown> | null = null;

	function createMockPlugin(): LuminaPlugin {
		return {
			app: {
				workspace: {
					openLinkText: vi.fn(),
				},
			},
		} as unknown as LuminaPlugin;
	}

	function createMockController(): ResearchController {
		return {
			toggleEvidenceSelection: vi.fn(),
			resynthesizeSelected: vi.fn(),
		} as unknown as ResearchController;
	}

	beforeEach(() => {
		vi.restoreAllMocks();
		resetResearchStore();
		container = document.createElement('div');
		document.body.appendChild(container);
	});

	afterEach(() => {
		vi.useRealTimers();
		if (mounted) {
			unmount(mounted);
			mounted = null;
		}
		container.remove();
		resetResearchStore();
	});

	it('all/vault/web 탭 필터링과 빈 상태 및 카드별 링크/점수/체크박스/재합성 버튼을 검증한다', () => {
		const plugin = createMockPlugin();
		const controller = createMockController();

		patchResearchState({
			phase: 'review',
			evidenceSelectionDirty: true,
			evidence: [
				{
					id: 'E1',
					sourceType: 'vault',
					title: 'Vault Note',
					path: 'Notes/Vault Note.md',
					score: 0.87,
					snippet: 'Vault snippet',
					content: 'Vault content',
					extractStatus: 'full',
					subQuestionIds: ['q1'],
					selected: true,
				},
				{
					id: 'E2',
					sourceType: 'web',
					title: 'Web With URL',
					url: 'https://example.com/article',
					domain: 'example.com',
					snippet: 'Web snippet',
					content: 'Web content',
					extractStatus: 'full',
					subQuestionIds: ['q1'],
					selected: false,
				},
				{
					id: 'E3',
					sourceType: 'web',
					title: 'Web Without URL',
					snippet: '',
					content: 'Plain content',
					extractStatus: 'snippet',
					subQuestionIds: ['q1'],
					selected: true,
				},
			],
			draft: {
				title: 'Draft',
				bodyMarkdown: 'Body',
				fullMarkdown: '# Draft',
				usedEvidenceIds: ['E1', 'E2'],
				unusedEvidenceIds: ['E3'],
				strippedHallucinatedIds: [],
				webCitationNumbers: { E2: 1 },
				conflicts: [],
				knowledgeGaps: [],
				hasTimelineSection: false,
				createdAt: Date.now(),
			},
		});

		mounted = mount(ResearchEvidencePane, {
			target: container,
			props: { plugin, controller },
		});
		flushSync();

		expect(container.querySelectorAll('.lumina-evidence-card')).toHaveLength(3);
		expect(container.querySelector('[data-evidence-id="E1"] .lumina-meta-tag')?.textContent).toBe('87%');
		expect(container.querySelector('[data-evidence-id="E2"] .lumina-evidence-id')?.textContent).toBe('[1]');
		expect(container.querySelector('[data-evidence-id="E2"]')?.classList.contains('is-unselected')).toBe(true);
		expect(container.querySelector('[data-evidence-id="E2"] a.lumina-evidence-title-link')?.getAttribute('href')).toBe(
			'https://example.com/article',
		);
		expect(container.querySelector('[data-evidence-id="E3"] .lumina-evidence-title-text')?.textContent?.trim()).toBe(
			'Web Without URL',
		);

		// 볼트 노트 버튼 클릭 → openLinkText 호출
		(container.querySelector('.lumina-evidence-title-btn') as HTMLButtonElement).click();
		expect(plugin.app.workspace.openLinkText).toHaveBeenCalledWith('Notes/Vault Note.md', '', true);

		// 체크박스 토글 → toggleEvidenceSelection 호출
		const firstCheckbox = container.querySelector(
			'[data-evidence-id="E1"] input[type="checkbox"]',
		) as HTMLInputElement;
		firstCheckbox.click();
		expect(controller.toggleEvidenceSelection).toHaveBeenCalledWith('E1');

		// 재합성 버튼 (dirty 시 mod-cta) 클릭
		const resynthBtn = container.querySelector('.lumina-evidence-resynth-btn') as HTMLButtonElement;
		expect(resynthBtn.classList.contains('mod-cta')).toBe(true);
		expect(resynthBtn.disabled).toBe(false);
		resynthBtn.click();
		expect(controller.resynthesizeSelected).toHaveBeenCalledTimes(1);

		// vault / web 세그먼트 토글 필터링 (인용 필터 스위치는 별도 컨트롤로 분리됨)
		const tabs = container.querySelectorAll('.lumina-evidence-tabs button') as NodeListOf<HTMLButtonElement>;
		expect(tabs).toHaveLength(3);
		expect(tabs[0].getAttribute('aria-pressed')).toBe('true');
		tabs[1].click();
		flushSync();
		expect(tabs[1].getAttribute('aria-pressed')).toBe('true');
		expect(container.querySelectorAll('.lumina-evidence-card')).toHaveLength(1);
		tabs[2].click();
		flushSync();
		expect(tabs[2].getAttribute('aria-pressed')).toBe('true');
		expect(container.querySelectorAll('.lumina-evidence-card')).toHaveLength(2);

		// 모든 근거 선택 해제 시 재합성 버튼 비활성화
		patchResearchState({
			evidence: getResearchState().evidence.map((e) => ({ ...e, selected: false })),
		});
		flushSync();
		expect((container.querySelector('.lumina-evidence-resynth-btn') as HTMLButtonElement).disabled).toBe(true);

		// 근거 0건 시 빈 상태 표시
		patchResearchState({ evidence: [] });
		flushSync();
		expect(container.querySelector('.lumina-evidence-empty')).not.toBeNull();
	});

	it('highlightedEvidenceId 설정 시 스크롤 후 2400ms 뒤 자동으로 하이라이트를 해제한다', async () => {
		vi.useFakeTimers();
		const scrollSpy = vi.fn();
		patchResearchState({
			phase: 'review',
			highlightedEvidenceId: null,
			evidence: [
				{
					id: 'E1',
					sourceType: 'vault',
					title: 'Target Note',
					path: 'Target.md',
					snippet: 'snippet',
					content: 'content',
					extractStatus: 'full',
					subQuestionIds: ['q1'],
					selected: true,
				},
			],
		});

		mounted = mount(ResearchEvidencePane, {
			target: container,
			props: { plugin: createMockPlugin(), controller: createMockController() },
		});
		flushSync();

		const card = container.querySelector('[data-evidence-id="E1"]') as HTMLElement;
		card.scrollIntoView = scrollSpy;

		patchResearchState({ highlightedEvidenceId: 'E1' });
		flushSync();
		await Promise.resolve();
		await Promise.resolve();

		expect(card.classList.contains('is-highlighted')).toBe(true);
		expect(scrollSpy).toHaveBeenCalledWith({ behavior: 'smooth', block: 'center' });

		vi.advanceTimersByTime(2400);
		flushSync();
		expect(getResearchState().highlightedEvidenceId).toBeNull();
		expect(card.classList.contains('is-highlighted')).toBe(false);
	});

	it('phase === error이고 수집 근거가 남아 있으면 재합성 버튼을 노출하고 클릭 시 호출한다', () => {
		const controller = createMockController();
		patchResearchState({
			phase: 'error',
			draft: null,
			evidence: [
				{
					id: 'E1',
					sourceType: 'vault',
					title: 'Kept Note',
					path: 'Kept.md',
					snippet: 's',
					content: 'c',
					extractStatus: 'full',
					subQuestionIds: ['q1'],
					selected: true,
				},
			],
		});

		mounted = mount(ResearchEvidencePane, {
			target: container,
			props: { plugin: createMockPlugin(), controller },
		});
		flushSync();

		const resynthBtn = container.querySelector('.lumina-evidence-resynth-btn') as HTMLButtonElement | null;
		expect(resynthBtn).not.toBeNull();
		expect(resynthBtn?.disabled).toBe(false);
		resynthBtn?.click();
		expect(controller.resynthesizeSelected).toHaveBeenCalledTimes(1);
	});

	it('실행 중에는 체크박스를 비활성화하고, 수동 편집(isDraftDirty) 상태에서 재합성 시 2단계 확인을 거친다', () => {
		const controller = createMockController();
		patchResearchState({
			phase: 'collecting',
			evidence: [
				{
					id: 'E1',
					sourceType: 'vault',
					title: 'Running Note',
					path: 'Running.md',
					snippet: 's',
					content: 'c',
					extractStatus: 'full',
					subQuestionIds: ['q1'],
					selected: true,
				},
			],
			draft: null,
			isDraftDirty: false,
		});

		mounted = mount(ResearchEvidencePane, {
			target: container,
			props: { plugin: createMockPlugin(), controller },
		});
		flushSync();

		const checkbox = container.querySelector(
			'[data-evidence-id="E1"] input[type="checkbox"]',
		) as HTMLInputElement;
		expect(checkbox.disabled).toBe(true);

		// 수동 편집된 검토 상태로 전환 → 재합성 1차 클릭은 확인 모드, 2차 클릭이 실제 실행
		patchResearchState({
			phase: 'review',
			isDraftDirty: true,
			draft: {
				title: 'Edited Draft',
				bodyMarkdown: 'Manually edited',
				fullMarkdown: '# Edited Draft',
				usedEvidenceIds: ['E1'],
				unusedEvidenceIds: [],
				strippedHallucinatedIds: [],
				conflicts: [],
				knowledgeGaps: [],
				hasTimelineSection: false,
				createdAt: Date.now(),
			},
		});
		flushSync();
		expect(checkbox.disabled).toBe(false);

		const resynthBtn = container.querySelector('.lumina-evidence-resynth-btn') as HTMLButtonElement;
		resynthBtn.click();
		flushSync();
		expect(resynthBtn.classList.contains('is-confirming')).toBe(true);
		expect(controller.resynthesizeSelected).not.toHaveBeenCalled();

		resynthBtn.click();
		flushSync();
		expect(controller.resynthesizeSelected).toHaveBeenCalledTimes(1);
	});

	it('draft가 있으면 인용됨/미인용 배지와 인용됨만 필터 토글을 표시하고 미인용 출처 하이라이트 시 필터를 자동 해제한다', async () => {
		const controller = createMockController();
		patchResearchState({
			phase: 'review',
			evidence: [
				{
					id: 'E1',
					sourceType: 'vault',
					title: 'Vault Note',
					path: 'Notes/Vault Note.md',
					score: 0.87,
					snippet: 'Vault snippet',
					content: 'Vault content',
					extractStatus: 'full',
					subQuestionIds: ['q1'],
					selected: true,
				},
				{
					id: 'E2',
					sourceType: 'web',
					title: 'Web With URL',
					url: 'https://example.com/article',
					domain: 'example.com',
					snippet: 'Web snippet',
					content: 'Web content',
					extractStatus: 'full',
					subQuestionIds: ['q1'],
					selected: true,
				},
				{
					id: 'E3',
					sourceType: 'web',
					title: 'Web Without URL',
					snippet: '',
					content: 'Plain content',
					extractStatus: 'snippet',
					subQuestionIds: ['q1'],
					selected: true,
				},
			],
			draft: {
				title: 'Citation Filter Report',
				bodyMarkdown: 'Used [[Vault Note]] only.',
				fullMarkdown: '# Citation Filter Report',
				usedEvidenceIds: ['E1'],
				unusedEvidenceIds: ['E2', 'E3'],
				strippedHallucinatedIds: [],
				conflicts: [],
				knowledgeGaps: [],
				hasTimelineSection: false,
				createdAt: Date.now(),
			},
		});

		mounted = mount(ResearchEvidencePane, {
			target: container,
			props: { plugin: createMockPlugin(), controller },
		});
		flushSync();

		expect(
			container
				.querySelector('[data-evidence-id="E1"] .lumina-citation-status-badge')
				?.classList.contains('is-cited'),
		).toBe(true);
		expect(
			container
				.querySelector('[data-evidence-id="E2"] .lumina-citation-status-badge')
				?.classList.contains('is-cited'),
		).toBe(false);

		const citedToggle = container.querySelector(
			'.lumina-evidence-cited-toggle',
		) as HTMLButtonElement | null;
		expect(citedToggle).not.toBeNull();
		expect(citedToggle?.getAttribute('role')).toBe('switch');
		expect(citedToggle?.getAttribute('aria-checked')).toBe('false');
		expect(citedToggle?.closest('.lumina-evidence-tabs')).toBeNull();
		citedToggle?.click();
		flushSync();
		expect(citedToggle?.getAttribute('aria-checked')).toBe('true');
		expect(container.querySelectorAll('.lumina-evidence-card')).toHaveLength(1);

		// 미인용 출처(E2)가 하이라이트되면 citedOnly가 자동 해제되어 카드가 다시 보임
		patchResearchState({ highlightedEvidenceId: 'E2' });
		flushSync();
		await vi.waitFor(() => {
			expect(container.querySelectorAll('.lumina-evidence-card')).toHaveLength(3);
			expect(citedToggle?.getAttribute('aria-checked')).toBe('false');
		});
	});
});
