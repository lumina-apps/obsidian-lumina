/** @vitest-environment jsdom */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { MarkdownRenderer } from 'obsidian';
import { flushSync, mount, unmount } from 'svelte';
import type LuminaPlugin from '../../../main';
import {
	getResearchState,
	patchResearchState,
	resetResearchStore,
} from '../../../core/store/researchStore';
import type { ResearchController } from '../researchController';
import ResearchReportPane from '../ui/ResearchReportPane.svelte';

describe('ResearchReportPane', () => {
	let container: HTMLDivElement;
	let mounted: Record<string, unknown> | null = null;

	function createPlugin(): LuminaPlugin {
		return {
			app: {
				workspace: {
					openLinkText: vi.fn(),
				},
			},
		} as unknown as LuminaPlugin;
	}

	function createController(): ResearchController {
		return {
			updateDraft: vi.fn(),
		} as unknown as ResearchController;
	}

	beforeEach(() => {
		vi.restoreAllMocks();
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
		resetResearchStore();
	});

	it('draft가 null이면 패널을 렌더링하지 않는다', () => {
		mounted = mount(ResearchReportPane, {
			target: container,
			props: { plugin: createPlugin(), controller: createController() },
		});
		flushSync();
		expect(container.querySelector('.lumina-report-pane')).toBeNull();
	});

	it('웹 인용 [1]/[2]만 클릭 가능한 버튼으로 변환하고 code 내부·미등록 번호는 제외한다', async () => {
		vi.mocked(MarkdownRenderer.render).mockImplementation(async (_app, _md, el) => {
			const p = document.createElement('p');
			p.appendChild(document.createTextNode('Claim [1] and [2] plus unknown [99] '));
			const code = document.createElement('code');
			code.textContent = '[1]';
			p.appendChild(code);
			el.appendChild(p);
		});

		patchResearchState({
			phase: 'review',
			evidence: [
				{
					id: 'E1',
					sourceType: 'web',
					title: 'Web One',
					url: 'https://example.com/1',
					snippet: 's1',
					content: 'c1',
					extractStatus: 'snippet',
					subQuestionIds: ['q1'],
					selected: true,
				},
				{
					id: 'E2',
					sourceType: 'web',
					title: 'Web Two',
					url: 'https://example.com/2',
					snippet: 's2',
					content: 'c2',
					extractStatus: 'snippet',
					subQuestionIds: ['q1'],
					selected: true,
				},
			],
			draft: {
				title: 'Report',
				bodyMarkdown: 'Claim [1] and [2] plus unknown [99] `[1]`',
				fullMarkdown: '# Report',
				usedEvidenceIds: ['E1', 'E2'],
				unusedEvidenceIds: [],
				strippedHallucinatedIds: ['E99'],
				webCitationNumbers: { E1: 1, E2: 2 },
				conflicts: [
					{
						claimA: 'A',
						sourceA: 'Web One',
						claimB: 'B',
						sourceB: 'Web Two',
						summary: 'Conflicting figures',
					},
				],
				knowledgeGaps: ['Missing longitudinal data'],
				hasTimelineSection: false,
				createdAt: Date.now(),
			},
		});

		mounted = mount(ResearchReportPane, {
			target: container,
			props: { plugin: createPlugin(), controller: createController() },
		});
		flushSync();

		await vi.waitFor(() => {
			expect(container.querySelectorAll('button.lumina-web-citation-ref')).toHaveLength(2);
		});

		const citeBtns = container.querySelectorAll(
			'button.lumina-web-citation-ref',
		) as NodeListOf<HTMLButtonElement>;
		expect(citeBtns[0].dataset.webCitationNum).toBe('1');
		expect(citeBtns[1].dataset.webCitationNum).toBe('2');
		expect(container.querySelector('code')?.querySelector('button')).toBeNull();
		expect(container.querySelector('.lumina-report-preview')?.textContent).toContain('[99]');

		// [2] 버튼 클릭 → E2 하이라이트
		citeBtns[1].click();
		flushSync();
		expect(getResearchState().highlightedEvidenceId).toBe('E2');

		// 환각 제거 배지 및 인사이트 박스 노출 확인
		expect(container.querySelector('.lumina-warn-pill')).not.toBeNull();
		const insightsText = container.querySelector('.lumina-insights-box')?.textContent ?? '';
		expect(insightsText).toContain('Conflicting figures');
		expect(insightsText).toContain('Missing longitudinal data');
	});

	it('볼트 위키링크 클릭 시 제목·루트 경로·하위 경로를 매칭하고 Edit 탭에서 updateDraft를 호출한다', async () => {
		vi.mocked(MarkdownRenderer.render).mockImplementation(async (_app, _md, el) => {
			const rootLink = document.createElement('a');
			rootLink.className = 'internal-link';
			rootLink.setAttribute('data-href', 'RootNote');
			rootLink.textContent = 'RootNote';
			const subLink = document.createElement('a');
			subLink.className = 'internal-link';
			subLink.setAttribute('data-href', 'SubNote');
			subLink.textContent = 'SubNote';
			const missingLink = document.createElement('a');
			missingLink.className = 'internal-link';
			missingLink.setAttribute('data-href', 'ExternalNote');
			missingLink.textContent = 'ExternalNote';
			el.appendChild(rootLink);
			el.appendChild(subLink);
			el.appendChild(missingLink);
		});

		const plugin = createPlugin();
		const controller = createController();

		patchResearchState({
			phase: 'review',
			evidence: [
				{
					id: 'E1',
					sourceType: 'vault',
					title: 'Display Title Different From File',
					path: 'RootNote.md',
					snippet: 's1',
					content: 'c1',
					extractStatus: 'full',
					subQuestionIds: ['q1'],
					selected: true,
				},
				{
					id: 'E2',
					sourceType: 'vault',
					title: 'Another Display Title',
					path: 'Folder/SubNote.md',
					snippet: 's2',
					content: 'c2',
					extractStatus: 'full',
					subQuestionIds: ['q1'],
					selected: true,
				},
			],
			draft: {
				title: 'Vault Report',
				bodyMarkdown: '[[RootNote]] [[SubNote]] [[ExternalNote]]',
				fullMarkdown: '# Vault Report',
				usedEvidenceIds: ['E1', 'E2'],
				unusedEvidenceIds: [],
				strippedHallucinatedIds: [],
				conflicts: [],
				knowledgeGaps: [],
				hasTimelineSection: false,
				createdAt: Date.now(),
			},
		});

		mounted = mount(ResearchReportPane, {
			target: container,
			props: { plugin, controller },
		});
		flushSync();

		await vi.waitFor(() => {
			expect(container.querySelectorAll('a.internal-link')).toHaveLength(3);
		});

		const links = container.querySelectorAll('a.internal-link') as NodeListOf<HTMLAnchorElement>;
		const evt1 = new MouseEvent('click', { bubbles: true, cancelable: true });
		links[0].dispatchEvent(evt1);
		expect(evt1.defaultPrevented).toBe(true);
		expect(getResearchState().highlightedEvidenceId).toBe('E1');

		links[1].click();
		expect(getResearchState().highlightedEvidenceId).toBe('E2');

		links[2].click();
		expect(plugin.app.workspace.openLinkText).toHaveBeenCalledWith('ExternalNote', '', true);

		// Edit 탭 전환 및 수동 편집
		const modeBtns = container.querySelectorAll('.lumina-report-mode-tabs button') as NodeListOf<HTMLButtonElement>;
		expect(modeBtns[0].getAttribute('aria-pressed')).toBe('true');
		expect(modeBtns[1].getAttribute('aria-pressed')).toBe('false');
		modeBtns[1].click();
		flushSync();
		expect(modeBtns[0].getAttribute('aria-pressed')).toBe('false');
		expect(modeBtns[1].getAttribute('aria-pressed')).toBe('true');
		const editor = container.querySelector('.lumina-report-editor') as HTMLTextAreaElement;
		expect(editor).not.toBeNull();
		editor.value = 'Updated body markdown';
		editor.dispatchEvent(new Event('input', { bubbles: true }));
		expect(controller.updateDraft).toHaveBeenCalledWith({ bodyMarkdown: 'Updated body markdown' });
		expect(container.querySelector('.lumina-truncation-banner')).toBeNull();
	});

	it('draft.truncated가 true이면 잘림 경고 배너를 렌더링한다', () => {
		patchResearchState({
			phase: 'review',
			evidence: [],
			draft: {
				title: 'Truncated Report',
				bodyMarkdown: 'Partial text…',
				fullMarkdown: '# Truncated Report',
				usedEvidenceIds: [],
				unusedEvidenceIds: [],
				strippedHallucinatedIds: [],
				conflicts: [],
				knowledgeGaps: [],
				hasTimelineSection: false,
				truncated: true,
				createdAt: Date.now(),
			},
		});

		mounted = mount(ResearchReportPane, {
			target: container,
			props: { plugin: createPlugin(), controller: createController() },
		});
		flushSync();

		const banner = container.querySelector('.lumina-truncation-banner');
		expect(banner).not.toBeNull();
		expect(banner?.getAttribute('role')).toBe('alert');
		expect(banner?.textContent?.trim().length).toBeGreaterThan(0);
	});

	it('동명 볼트 노트의 경로 포함 위키링크 클릭 시 정확한 경로의 근거 카드를 하이라이트한다', async () => {
		vi.mocked(MarkdownRenderer.render).mockImplementation(async (_app, _md, el) => {
			const link = document.createElement('a');
			link.className = 'internal-link';
			link.setAttribute('data-href', 'FolderB/Summary');
			link.textContent = 'Summary';
			el.appendChild(link);
		});

		patchResearchState({
			phase: 'review',
			evidence: [
				{
					id: 'E1',
					sourceType: 'vault',
					title: 'Summary',
					path: 'FolderA/Summary.md',
					snippet: 'a',
					content: 'a',
					extractStatus: 'full',
					subQuestionIds: ['q1'],
					selected: true,
				},
				{
					id: 'E2',
					sourceType: 'vault',
					title: 'Summary',
					path: 'FolderB/Summary.md',
					snippet: 'b',
					content: 'b',
					extractStatus: 'full',
					subQuestionIds: ['q1'],
					selected: true,
				},
			],
			draft: {
				title: 'Dup Report',
				bodyMarkdown: '[[FolderB/Summary|Summary]]',
				fullMarkdown: '# Dup Report',
				usedEvidenceIds: ['E1', 'E2'],
				unusedEvidenceIds: [],
				strippedHallucinatedIds: [],
				conflicts: [],
				knowledgeGaps: [],
				hasTimelineSection: false,
				createdAt: Date.now(),
			},
		});

		mounted = mount(ResearchReportPane, {
			target: container,
			props: { plugin: createPlugin(), controller: createController() },
		});
		flushSync();

		await vi.waitFor(() => {
			expect(container.querySelector('a.internal-link')).not.toBeNull();
		});

		(container.querySelector('a.internal-link') as HTMLAnchorElement).click();
		expect(getResearchState().highlightedEvidenceId).toBe('E2');
	});

	it('제목 및 fullMarkdown 변경 시 마크다운 재렌더링 없이 기존 DOM을 유지하고 본문 변경 시에만 재렌더링한다', async () => {
		const renderSpy = vi.mocked(MarkdownRenderer.render);
		renderSpy.mockClear();
		renderSpy.mockImplementation(async (_app, md, el) => {
			const p = document.createElement('p');
			p.className = 'rendered-body-marker';
			p.textContent = md;
			el.appendChild(p);
		});

		const baseCitationMap = { E1: 1 };
		const baseDraft = {
			title: 'Initial Title',
			bodyMarkdown: 'Stable Body [1]',
			fullMarkdown: '# Initial Title\n\nStable Body [1]',
			usedEvidenceIds: ['E1'],
			unusedEvidenceIds: [],
			strippedHallucinatedIds: [],
			webCitationNumbers: baseCitationMap,
			conflicts: [],
			knowledgeGaps: [],
			hasTimelineSection: false,
			createdAt: Date.now(),
		};

		patchResearchState({
			phase: 'review',
			evidence: [],
			draft: baseDraft,
		});

		mounted = mount(ResearchReportPane, {
			target: container,
			props: { plugin: createPlugin(), controller: createController() },
		});
		flushSync();

		await vi.waitFor(() => {
			expect(renderSpy).toHaveBeenCalledTimes(1);
			expect(container.querySelector('.rendered-body-marker')?.textContent).toBe('Stable Body [1]');
		});
		const initialNode = container.querySelector('.rendered-body-marker');

		// 제목만 변경 (얕은 복사, bodyMarkdown·webCitationNumbers 동일)
		patchResearchState({ draft: { ...baseDraft, title: 'Renamed Title' } });
		flushSync();
		expect(container.querySelector('.lumina-report-heading')?.textContent?.trim()).toBe('Renamed Title');
		expect(renderSpy).toHaveBeenCalledTimes(1);
		expect(container.querySelector('.rendered-body-marker')).toBe(initialNode);

		// fullMarkdown만 변경 (saveReport 완료 시나리오)
		patchResearchState({
			draft: { ...baseDraft, title: 'Renamed Title', fullMarkdown: '# Renamed Title\n\nSaved Copy' },
		});
		flushSync();
		expect(renderSpy).toHaveBeenCalledTimes(1);
		expect(container.querySelector('.rendered-body-marker')).toBe(initialNode);

		// bodyMarkdown 변경 시에는 정상 재렌더링
		patchResearchState({
			draft: { ...baseDraft, title: 'Renamed Title', bodyMarkdown: 'Updated Body [1]' },
		});
		flushSync();
		await vi.waitFor(() => {
			expect(renderSpy).toHaveBeenCalledTimes(2);
			expect(container.querySelector('.rendered-body-marker')?.textContent).toBe('Updated Body [1]');
		});
	});

	it('conflict summary가 비어 있으면 claimA ↔ claimB 폴백 문구를 표시한다', () => {
		patchResearchState({
			phase: 'review',
			evidence: [],
			draft: {
				title: 'Conflict Fallback Report',
				bodyMarkdown: 'Body',
				fullMarkdown: '# Conflict Fallback Report\n\nBody',
				usedEvidenceIds: [],
				unusedEvidenceIds: [],
				strippedHallucinatedIds: [],
				conflicts: [
					{
						claimA: 'Claim Alpha',
						sourceA: 'Source A',
						claimB: 'Claim Beta',
						sourceB: 'Source B',
						summary: '',
					},
				],
				knowledgeGaps: [],
				hasTimelineSection: false,
				createdAt: Date.now(),
			},
		});

		mounted = mount(ResearchReportPane, {
			target: container,
			props: { plugin: createPlugin(), controller: createController() },
		});
		flushSync();

		const conflictItem = container.querySelector('.lumina-insight-group li');
		expect(conflictItem?.textContent).toContain('Source A vs Source B: Claim Alpha ↔ Claim Beta');
	});

	it('draft.referencesMarkdown이 있으면 읽기 전용 참고 자료 섹션을 표시하고 위키링크 클릭 시 출처 카드를 하이라이트한다', async () => {
		const renderSpy = vi.mocked(MarkdownRenderer.render);
		renderSpy.mockClear();
		renderSpy.mockImplementation(async (_app, md, el) => {
			if (md.includes('[[Note A]]')) {
				const a = document.createElement('a');
				a.className = 'internal-link';
				a.setAttribute('data-href', 'Note A');
				a.textContent = 'Note A';
				el.appendChild(a);
			} else {
				const p = document.createElement('p');
				p.textContent = md;
				el.appendChild(p);
			}
		});

		patchResearchState({
			phase: 'review',
			evidence: [
				{
					id: 'E1',
					sourceType: 'vault',
					title: 'Note A',
					path: 'Notes/Note A.md',
					content: 'Vault fact',
					snippet: 'Vault fact',
					extractStatus: 'full',
					subQuestionIds: ['q1'],
					selected: true,
				},
			],
			draft: {
				title: 'Refs Preview Report',
				bodyMarkdown: 'Body text',
				fullMarkdown: '# Refs Preview Report\n\nBody text',
				referencesMarkdown: '## References\n### Vault Notes\n- [[Note A]]',
				usedEvidenceIds: ['E1'],
				unusedEvidenceIds: [],
				strippedHallucinatedIds: [],
				conflicts: [],
				knowledgeGaps: [],
				hasTimelineSection: false,
				createdAt: Date.now(),
			},
		});

		mounted = mount(ResearchReportPane, {
			target: container,
			props: { plugin: createPlugin(), controller: createController() },
		});
		flushSync();

		const refSection = container.querySelector('.lumina-report-references-section');
		expect(refSection).not.toBeNull();

		await vi.waitFor(() => {
			expect(refSection?.querySelector('a.internal-link')).not.toBeNull();
		});

		(refSection?.querySelector('a.internal-link') as HTMLAnchorElement).click();
		expect(getResearchState().highlightedEvidenceId).toBe('E1');

		// referencesMarkdown과 레거시 ## References가 모두 없으면 섹션을 숨김
		patchResearchState({
			draft: {
				...getResearchState().draft!,
				referencesMarkdown: '',
				fullMarkdown: '# Refs Preview Report\n\nBody text',
			},
		});
		flushSync();
		expect(container.querySelector('.lumina-report-references-section')).toBeNull();
	});

	it('컴팩트 모드 편집 탭에서 제목 입력창을 노출하고 입력 시 updateDraft({ title })를 호출한다', () => {
		const controller = createController();
		patchResearchState({
			phase: 'review',
			evidence: [],
			draft: {
				title: 'Compact Title',
				bodyMarkdown: 'Body text',
				fullMarkdown: '# Compact Title\n\nBody text',
				usedEvidenceIds: [],
				unusedEvidenceIds: [],
				strippedHallucinatedIds: [],
				conflicts: [],
				knowledgeGaps: [],
				hasTimelineSection: false,
				createdAt: Date.now(),
			},
		});

		mounted = mount(ResearchReportPane, {
			target: container,
			props: { plugin: createPlugin(), controller, isCompact: true },
		});
		flushSync();

		// 편집 탭 전환
		const editTab = container.querySelectorAll('.lumina-report-mode-tabs button')[1] as HTMLButtonElement;
		editTab.click();
		flushSync();

		const titleInput = container.querySelector(
			'input.lumina-report-compact-title-input',
		) as HTMLInputElement | null;
		expect(titleInput).not.toBeNull();
		expect(titleInput?.value).toBe('Compact Title');
		if (titleInput) {
			titleInput.value = 'Edited Compact Title';
			titleInput.dispatchEvent(new Event('input', { bubbles: true }));
		}
		expect(controller.updateDraft).toHaveBeenCalledWith({ title: 'Edited Compact Title' });
	});
});
