import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { MarkdownRenderer, Platform } from 'obsidian';
import { flushSync, mount, tick, unmount } from 'svelte';
import type LuminaPlugin from '../../../main';
import { DEFAULT_SETTINGS } from '../../../core/settings/defaultSettings';
import { sessionModelId, sessionProviderId } from '../../../core/store/chatStore';
import { initProjectStore } from '../../../core/store/projectStore';
import { indexingState } from '../../../core/store/ragStore';
import { patchResearchState, resetResearchStore } from '../../../core/store/researchStore';
import { settingsStore, syncSettingsStore } from '../../../core/store/settingsStore';
import { DEFAULT_PROJECT_ID } from '../../../shared/types/project.types';
import type { ResearchDraftResult, ResearchPhase } from '../../../shared/types/research.types';
import { PROVIDER_LABELS, type LLMProviderConfig } from '../../../shared/types/settings.types';
import type { ResearchController } from '../researchController';
import DeepResearchPanel from '../ui/DeepResearchPanel.svelte';

function createMockDraft(): ResearchDraftResult {
	return {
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
	};
}

describe('DeepResearchPanel', () => {
	let container: HTMLDivElement;
	let mounted: Record<string, unknown> | null = null;

	function createMockPlugin(providers?: LLMProviderConfig[]): LuminaPlugin {
		const resolvedProviders: LLMProviderConfig[] = providers ?? [
			{
				id: 'prov-default',
				type: 'openai',
				credential: 'sk-test',
				availableModels: ['gpt-4o-mini'],
				isVerified: true,
			},
		];
		return {
			settings: {
				connections: {
					providers: resolvedProviders,
				},
				webSearch: {
					enabled: false,
					activeProviderId: 'tavily',
					providers: [],
				},
				deepResearch: {},
				sourceCapture: {},
				voiceNote: {},
			},
			app: {
				vault: {
					getAllLoadedFiles: () => [],
					getMarkdownFiles: () => [],
					getAbstractFileByPath: () => null,
					on: vi.fn(() => ({})),
					offref: vi.fn(),
				},
				workspace: {
					openLinkText: vi.fn(),
				},
			},
		} as unknown as LuminaPlugin;
	}

	function createMockController(): ResearchController {
		return {
			setScope: vi.fn(),
			setDepth: vi.fn(),
			setTemplate: vi.fn(),
			setCustomTemplatePath: vi.fn(),
			setCustomInstructions: vi.fn(),
			setVaultFilter: vi.fn(),
			startPlanning: vi.fn(),
			startExecution: vi.fn(),
			cancelActiveRun: vi.fn(),
			returnToStart: vi.fn(),
			stopAndSynthesizeNow: vi.fn(),
			syncPlanEstimates: vi.fn(),
			updateSubQuestion: vi.fn(),
			addSubQuestion: vi.fn(),
			removeSubQuestion: vi.fn(),
			reorderSubQuestion: vi.fn(),
			toggleEvidenceSelection: vi.fn(),
			resynthesizeSelected: vi.fn(),
			updateDraft: vi.fn(),
			saveReport: vi.fn(),
			addMocTarget: vi.fn(),
			removeMocTarget: vi.fn(),
			applyMocBacklinks: vi.fn(),
			askReportInChat: vi.fn(),
			undoLastSave: vi.fn(),
			loadPersistedSession: vi.fn(),
			deletePersistedSession: vi.fn(),
			resetSession: vi.fn(),
		} as unknown as ResearchController;
	}

	beforeEach(() => {
		resetResearchStore();
		sessionProviderId.set(null);
		sessionModelId.set(null);
		settingsStore.set(null);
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

	it('review·saving·error 단계에서만 새 리서치 버튼을 노출한다', () => {
		const plugin = createMockPlugin();
		const controller = createMockController();

		mounted = mount(DeepResearchPanel, {
			target: container,
			props: {
				plugin,
				controller,
				onPickFolder: vi.fn(),
				onPickMocNote: vi.fn(),
				onOpenWebSettings: vi.fn(),
			},
		});
		flushSync();

		const hiddenPhases: ResearchPhase[] = [
			'idle',
			'planning',
			'plan-review',
			'collecting',
			'gap-analyzing',
			'synthesizing',
			'verifying',
		];
		for (const phase of hiddenPhases) {
			patchResearchState({ phase });
			flushSync();
			expect(container.querySelector('.lumina-research-header')).toBeNull();
			expect(container.querySelector('.lumina-new-research-btn')).toBeNull();
		}

		const visiblePhases: ResearchPhase[] = ['review', 'saving', 'error'];
		for (const phase of visiblePhases) {
			patchResearchState({ phase, draft: phase === 'error' ? null : createMockDraft() });
			flushSync();
			expect(container.querySelector('.lumina-research-header')).not.toBeNull();
			expect(container.querySelector('.lumina-new-research-btn')).not.toBeNull();
		}
	});

	it('미저장 초안이 있을 때 2단계 확인 후 초기화하고 저장 완료 시 확인 상태를 해제한다', () => {
		const plugin = createMockPlugin();
		const controller = createMockController();

		patchResearchState({
			phase: 'review',
			draft: createMockDraft(),
			lastSaved: null,
		});

		mounted = mount(DeepResearchPanel, {
			target: container,
			props: {
				plugin,
				controller,
				onPickFolder: vi.fn(),
				onPickMocNote: vi.fn(),
				onOpenWebSettings: vi.fn(),
			},
		});
		flushSync();

		const btn = container.querySelector('.lumina-new-research-btn') as HTMLButtonElement | null;
		expect(btn).not.toBeNull();

		// 1차 클릭: 확인 모드로 전환되며 즉시 초기화하지 않음
		btn?.click();
		flushSync();
		expect(btn?.classList.contains('is-confirming')).toBe(true);
		expect(controller.resetSession).not.toHaveBeenCalled();

		// 볼트에 저장 완료되면 확인 모드가 해제됨
		patchResearchState({
			lastSaved: {
				filePath: 'Research/Sample Report.md',
				basename: 'Sample Report',
				savedAt: Date.now(),
			},
		});
		flushSync();
		expect(btn?.classList.contains('is-confirming')).toBe(false);

		// 저장 완료 후 클릭하면 1회 클릭으로 바로 초기화됨
		btn?.click();
		flushSync();
		expect(controller.resetSession).toHaveBeenCalledTimes(1);
	});

	it('리서치 주제 입력칸에서 Cmd+Enter 및 Ctrl+Enter로 플랜을 생성하고 상위로 전파를 차단한다', () => {
		const plugin = createMockPlugin();
		const controller = createMockController();

		patchResearchState({
			phase: 'idle',
			topic: 'macOS Obsidian 단축키 테스트',
		});

		mounted = mount(DeepResearchPanel, {
			target: container,
			props: {
				plugin,
				controller,
				onPickFolder: vi.fn(),
				onPickMocNote: vi.fn(),
				onOpenWebSettings: vi.fn(),
			},
		});
		flushSync();

		const textarea = container.querySelector('.lumina-research-topic-input') as HTMLTextAreaElement | null;
		expect(textarea).not.toBeNull();

		const docBubbleListener = vi.fn();
		document.addEventListener('keydown', docBubbleListener);
		try {
			// Cmd+Enter (macOS Mod+Enter)
			const cmdEnter = new KeyboardEvent('keydown', {
				key: 'Enter',
				code: 'Enter',
				metaKey: true,
				bubbles: true,
				cancelable: true,
			});
			textarea?.dispatchEvent(cmdEnter);
			expect(cmdEnter.defaultPrevented).toBe(true);
			expect(docBubbleListener).not.toHaveBeenCalled();
			expect(controller.startPlanning).toHaveBeenCalledTimes(1);

			// Ctrl+Enter
			const ctrlEnter = new KeyboardEvent('keydown', {
				key: 'Enter',
				code: 'Enter',
				ctrlKey: true,
				bubbles: true,
				cancelable: true,
			});
			textarea?.dispatchEvent(ctrlEnter);
			expect(ctrlEnter.defaultPrevented).toBe(true);
			expect(docBubbleListener).not.toHaveBeenCalled();
			expect(controller.startPlanning).toHaveBeenCalledTimes(2);

			// View Scope에서 먼저 preventDefault + 커스텀 이벤트를 발행한 경우 중복 실행되지 않음
			textarea?.dispatchEvent(new CustomEvent('lumina-research-submit'));
			expect(controller.startPlanning).toHaveBeenCalledTimes(3);

			const alreadyHandled = new KeyboardEvent('keydown', {
				key: 'Enter',
				code: 'Enter',
				metaKey: true,
				bubbles: true,
				cancelable: true,
			});
			alreadyHandled.preventDefault();
			textarea?.dispatchEvent(alreadyHandled);
			expect(controller.startPlanning).toHaveBeenCalledTimes(3);
		} finally {
			document.removeEventListener('keydown', docBubbleListener);
		}
	});

	it('합성 스트리밍 시작 시 진행 로그가 자동 접히고, 사용자가 열면 후속 스트리밍 청크에도 열린 상태를 유지한다', () => {
		const plugin = createMockPlugin();
		const controller = createMockController();

		patchResearchState({
			phase: 'collecting',
			streamingMarkdown: '',
			progressLog: [
				{ id: 'log_1', step: 'collecting', message: '자료 수집 중', timestamp: Date.now() },
			],
		});

		mounted = mount(DeepResearchPanel, {
			target: container,
			props: {
				plugin,
				controller,
				onPickFolder: vi.fn(),
				onPickMocNote: vi.fn(),
				onOpenWebSettings: vi.fn(),
			},
		});
		flushSync();

		const details = container.querySelector('.lumina-progress-log') as HTMLDetailsElement | null;
		expect(details).not.toBeNull();
		expect(details?.open).toBe(true);

		// 스트리밍 시작 시 자동으로 접힘
		patchResearchState({
			phase: 'synthesizing',
			streamingMarkdown: '# 초안',
		});
		flushSync();
		expect(details?.open).toBe(false);

		// 사용자가 진행 로그를 열면 이후 스트리밍 청크가 들어와도 닫히지 않음
		if (details) {
			details.open = true;
			details.dispatchEvent(new Event('toggle'));
		}
		flushSync();
		expect(details?.open).toBe(true);

		patchResearchState({
			streamingMarkdown: '# 초안\n\n본문 스트리밍 청크 1',
		});
		flushSync();
		expect(details?.open).toBe(true);

		patchResearchState({
			streamingMarkdown: '# 초안\n\n본문 스트리밍 청크 1\n본문 스트리밍 청크 2',
		});
		flushSync();
		expect(details?.open).toBe(true);
		expect(details?.classList.contains('is-compact-log')).toBe(true);

		// 진행 로그가 20건을 초과해도 자르지 않고 전체 항목을 렌더링함
		const manyLogs = Array.from({ length: 35 }, (_, idx) => ({
			id: `log_${idx + 1}`,
			step: 'collecting' as const,
			message: `로그 ${idx + 1}`,
			round: 1,
			timestamp: Date.now() + idx,
		}));
		patchResearchState({ progressLog: manyLogs });
		flushSync();
		expect(container.querySelectorAll('.lumina-progress-log li')).toHaveLength(35);
	});

	it('무료 상태에서 잠긴 Pro 깊이(standard/deep)가 선택되어 있으면 플랜 생성 버튼에도 자물쇠를 표시한다', () => {
		const plugin = createMockPlugin();
		const controller = createMockController();

		patchResearchState({
			phase: 'idle',
			topic: '테스트 주제',
			depth: 'deep',
			templateId: 'briefing',
		});

		mounted = mount(DeepResearchPanel, {
			target: container,
			props: {
				plugin,
				controller,
				onPickFolder: vi.fn(),
				onPickMocNote: vi.fn(),
				onOpenWebSettings: vi.fn(),
			},
		});
		flushSync();

		const ctaBtn = container.querySelector('.lumina-start-cta') as HTMLButtonElement | null;
		expect(ctaBtn).not.toBeNull();
		expect(ctaBtn?.textContent).toContain('🔒');

		// Quick으로 전환하면 자물쇠가 제거됨
		patchResearchState({ depth: 'quick' });
		flushSync();
		expect(ctaBtn?.textContent).not.toContain('🔒');
	});

	it('최근 리서치 이력을 최대 10개까지 모두 표시하고 개수와 저장 한도 안내를 노출한다', () => {
		const plugin = createMockPlugin();
		const controller = createMockController();

		const sessions = Array.from({ length: 10 }, (_, idx) => ({
			id: `rs_${idx + 1}`,
			topic: `리서치 주제 ${idx + 1}`,
			scope: 'vault' as const,
			depth: 'quick' as const,
			createdAt: Date.now() - idx * 1000,
			updatedAt: Date.now() - idx * 1000,
			evidenceCount: idx + 1,
		}));

		patchResearchState({
			phase: 'idle',
			recentSessions: sessions,
		});

		mounted = mount(DeepResearchPanel, {
			target: container,
			props: {
				plugin,
				controller,
				onPickFolder: vi.fn(),
				onPickMocNote: vi.fn(),
				onOpenWebSettings: vi.fn(),
			},
		});
		flushSync();

		const chips = container.querySelectorAll('.lumina-recent-chip');
		expect(chips).toHaveLength(10);
		expect(container.querySelector('.lumina-recent-count')?.textContent).toBe('(10/10)');
		expect(container.querySelector('.lumina-recent-limit-hint')?.textContent).toContain('10');

		// 삭제 버튼은 2단계 확인을 거쳐 실행됨
		const firstDel = container.querySelector('.lumina-recent-del') as HTMLButtonElement | null;
		expect(firstDel).not.toBeNull();
		firstDel?.click();
		flushSync();
		expect(firstDel?.classList.contains('is-confirming')).toBe(true);
		expect(controller.deletePersistedSession).not.toHaveBeenCalled();

		firstDel?.click();
		flushSync();
		expect(firstDel?.classList.contains('is-confirming')).toBe(false);
		expect(controller.deletePersistedSession).toHaveBeenCalledTimes(1);
		expect(controller.deletePersistedSession).toHaveBeenCalledWith('rs_1');
	});

	it('추가 지시 토글 버튼은 펼침/접힘 및 입력 여부에 따라 라벨과 상태를 전환한다', () => {
		const plugin = createMockPlugin();
		const controller = createMockController();

		patchResearchState({
			phase: 'idle',
			customInstructions: '',
		});

		mounted = mount(DeepResearchPanel, {
			target: container,
			props: {
				plugin,
				controller,
				onPickFolder: vi.fn(),
				onPickMocNote: vi.fn(),
				onOpenWebSettings: vi.fn(),
			},
		});
		flushSync();

		const actionBtns = container.querySelectorAll('.lumina-template-hint-actions button');
		const toggleBtn = actionBtns[0] as HTMLButtonElement | undefined;
		expect(toggleBtn).toBeDefined();
		expect(toggleBtn?.getAttribute('aria-expanded')).toBe('false');
		expect(toggleBtn?.textContent?.trim().startsWith('+')).toBe(true);
		expect(container.querySelector('.lumina-custom-instructions-input')).toBeNull();

		// 클릭해 펼치면 입력칸이 나타나고 + 대신 접기(▴) 라벨로 전환됨
		toggleBtn?.click();
		flushSync();
		expect(toggleBtn?.getAttribute('aria-expanded')).toBe('true');
		expect(toggleBtn?.textContent?.trim().startsWith('+')).toBe(false);
		expect(toggleBtn?.textContent).toContain('▴');
		expect(container.querySelector('.lumina-custom-instructions-input')).not.toBeNull();

		// 값이 입력된 상태에서 접으면 활성 표시(• ▾)로 유지됨
		patchResearchState({ customInstructions: '2025년 이후 자료 중심' });
		flushSync();
		toggleBtn?.click();
		flushSync();
		expect(toggleBtn?.getAttribute('aria-expanded')).toBe('false');
		expect(toggleBtn?.classList.contains('is-active')).toBe(true);
		expect(toggleBtn?.textContent?.trim().startsWith('+')).toBe(false);
		expect(toggleBtn?.textContent).toContain('• ▾');
		expect(container.querySelector('.lumina-custom-instructions-input')).toBeNull();

		// 값을 비우면 다시 기본 + 라벨로 복귀함
		patchResearchState({ customInstructions: '' });
		flushSync();
		expect(toggleBtn?.classList.contains('is-active')).toBe(false);
		expect(toggleBtn?.textContent?.trim().startsWith('+')).toBe(true);
	});

	it('컴팩트 모드에서 리포트 위키링크·웹 [1] 인용 클릭 시 sources 탭으로 전환하고 필터를 all로 복원하며 세션 전환 시 report로 초기화한다', async () => {
		const origIsPhone = Platform.isPhone;
		(Platform as { isPhone: boolean }).isPhone = true;
		try {
			const renderSpy = vi.spyOn(MarkdownRenderer, 'render').mockImplementation(
				async (_app, _markdown, el) => {
					const p = document.createElement('p');
					const link = document.createElement('a');
					link.className = 'internal-link';
					link.setAttribute('data-href', 'Note A');
					link.textContent = 'Note A';
					p.appendChild(link);
					p.appendChild(document.createTextNode(' and web claim [1].'));
					el.appendChild(p);
				},
			);

			const plugin = createMockPlugin();
			const controller = createMockController();

			patchResearchState({
				sessionId: 'rs_1',
				phase: 'review',
				highlightedEvidenceId: null,
				evidence: [
					{
						id: 'E1',
						sourceType: 'vault',
						title: 'Note A',
						path: 'Notes/Note A.md',
						content: 'Vault text',
						snippet: 'Vault text',
						extractStatus: 'full',
						subQuestionIds: ['q1'],
						selected: true,
					},
					{
						id: 'E2',
						sourceType: 'web',
						title: 'Web B',
						url: 'https://example.org/b',
						domain: 'example.org',
						content: 'Web text',
						snippet: 'Web text',
						extractStatus: 'snippet',
						subQuestionIds: ['q1'],
						selected: true,
					},
				],
				draft: {
					...createMockDraft(),
					bodyMarkdown: '[[Note A]] and web claim [1].',
					webCitationNumbers: { E2: 1 },
				},
			});

			mounted = mount(DeepResearchPanel, {
				target: container,
				props: {
					plugin,
					controller,
					onPickFolder: vi.fn(),
					onPickMocNote: vi.fn(),
					onOpenWebSettings: vi.fn(),
				},
			});
			flushSync();
			await Promise.resolve();
			flushSync();

			expect(renderSpy).toHaveBeenCalled();
			const mobileTabBtns = () =>
				Array.from(container.querySelectorAll('.lumina-mobile-tabs button')) as HTMLButtonElement[];

			// 1) 리포트 위키링크 클릭 → sources 탭으로 자동 전환
			const wikiLink = container.querySelector('.lumina-report-preview a.internal-link');
			expect(wikiLink).not.toBeNull();
			wikiLink?.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
			flushSync();
			await Promise.resolve();
			flushSync();
			expect(mobileTabBtns()[1]?.classList.contains('is-active')).toBe(true);

			// 2) sources 탭에서 'vault' 필터 선택 후 웹 인용 [1] 강조 시 'all'로 자동 복원
			const filterBtns = Array.from(
				container.querySelectorAll('.lumina-evidence-tabs button'),
			) as HTMLButtonElement[];
			filterBtns[1]?.click(); // vault
			flushSync();
			expect(container.querySelectorAll('.lumina-evidence-card')).toHaveLength(1);

			// report 탭 복귀 후 웹 [1] 버튼 클릭 → sources 탭 전환 & filterTab 'all' 복원(카드 2개)
			mobileTabBtns()[0]?.click();
			flushSync();
			await Promise.resolve();
			flushSync();
			const webRefBtn = container.querySelector(
				'button.lumina-web-citation-ref[data-web-citation-num="1"]',
			) as HTMLButtonElement | null;
			expect(webRefBtn).not.toBeNull();
			webRefBtn?.click();
			flushSync();
			await Promise.resolve();
			flushSync();
			expect(mobileTabBtns()[1]?.classList.contains('is-active')).toBe(true);
			expect(container.querySelectorAll('.lumina-evidence-card')).toHaveLength(2);

			// 3) 멀티라운드 collecting ↔ gap-analyzing 중에는 사용자가 연 sources 탭 유지
			patchResearchState({ highlightedEvidenceId: null, phase: 'collecting' });
			flushSync();
			patchResearchState({ phase: 'gap-analyzing' });
			flushSync();
			expect(mobileTabBtns()[1]?.classList.contains('is-active')).toBe(true);

			// 4) 새 세션 ID로 전환 시 report 탭으로 초기화
			patchResearchState({ sessionId: 'rs_2', phase: 'review', draft: createMockDraft() });
			flushSync();
			expect(mobileTabBtns()[0]?.classList.contains('is-active')).toBe(true);
		} finally {
			(Platform as { isPhone: boolean }).isPhone = origIsPhone;
		}
	});

	it('synthesizing 실시간 초안 스트리밍 중 바닥 자동 스크롤과 사용자 상향 스크롤 일시 중지가 동작한다', async () => {
		const plugin = createMockPlugin();
		const controller = createMockController();
		const rafQueue: FrameRequestCallback[] = [];
		const rafSpy = vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => {
			rafQueue.push(cb);
			return rafQueue.length;
		});
		const cafSpy = vi.spyOn(window, 'cancelAnimationFrame').mockImplementation(() => {});

		try {
			patchResearchState({
				phase: 'synthesizing',
				streamingMarkdown: '# 리서치 초안 1',
			});

			mounted = mount(DeepResearchPanel, {
				target: container,
				props: {
					plugin,
					controller,
					onPickFolder: vi.fn(),
					onPickMocNote: vi.fn(),
					onOpenWebSettings: vi.fn(),
				},
			});
			flushSync();

			const box = container.querySelector('.lumina-streaming-box') as HTMLDivElement | null;
			expect(box).not.toBeNull();
			if (!box) return;

			let scrollHeight = 700;
			const clientHeight = 300;
			let scrollTop = 0;
			Object.defineProperty(box, 'scrollHeight', { get: () => scrollHeight, configurable: true });
			Object.defineProperty(box, 'clientHeight', { get: () => clientHeight, configurable: true });
			Object.defineProperty(box, 'scrollTop', {
				get: () => scrollTop,
				set: (v: number) => {
					scrollTop = Math.max(0, Math.min(v, scrollHeight - clientHeight));
				},
				configurable: true,
			});
			box.scrollTo = vi.fn((opts?: ScrollToOptions) => {
				if (opts && typeof opts.top === 'number') {
					scrollTop = Math.max(0, Math.min(opts.top, scrollHeight - clientHeight));
				}
			}) as unknown as HTMLElement['scrollTo'];

			const flushAutoScroll = async (): Promise<void> => {
				await tick();
				await Promise.resolve();
				await Promise.resolve();
			};

			// 스트리밍 증가 시 하단(400)으로 자동 이동
			patchResearchState({ streamingMarkdown: '# 리서치 초안 1\n\n본문 추가' });
			flushSync();
			await flushAutoScroll();
			expect(scrollTop).toBe(400);

			// 사용자가 위로 올리면 자동 스크롤 정지
			scrollTop = 120;
			box.dispatchEvent(new Event('scroll'));
			while (rafQueue.length > 0) {
				rafQueue.shift()?.(performance.now());
			}

			scrollHeight = 1000;
			patchResearchState({ streamingMarkdown: '# 리서치 초안 1\n\n본문 추가\n\n결론 작성 중' });
			flushSync();
			await flushAutoScroll();
			expect(scrollTop).toBe(120);
		} finally {
			rafSpy.mockRestore();
			cafSpy.mockRestore();
		}
	});

	it('phase === error이고 draft가 없으면 데스크톱·컴팩트 모두 복구 카드를 렌더링하고 배너 닫기 후에도 유지한다', () => {
		const plugin = createMockPlugin();
		const controller = createMockController();

		patchResearchState({
			phase: 'error',
			draft: null,
			errorMessage: 'Synthesis timeout',
			plan: {
				topic: 'Recovery Topic',
				rationale: 'r',
				subQuestions: [{ id: 'q1', question: 'Q1', vaultQuery: 'v1', webQuery: 'w1', enabled: true }],
				estimatedLlmCalls: 1,
				estimatedWebCalls: 0,
				totalPreflightVaultHits: 0,
			},
			evidence: [
				{
					id: 'E1',
					sourceType: 'vault',
					title: 'Saved Note',
					path: 'Notes/Saved Note.md',
					snippet: 's',
					content: 'c',
					extractStatus: 'full',
					subQuestionIds: ['q1'],
					selected: true,
				},
			],
		});

		mounted = mount(DeepResearchPanel, {
			target: container,
			props: {
				plugin,
				controller,
				onPickFolder: vi.fn(),
				onPickMocNote: vi.fn(),
				onOpenWebSettings: vi.fn(),
			},
		});
		flushSync();

		const card = container.querySelector('.lumina-error-recovery-card');
		expect(card).not.toBeNull();
		expect(card?.textContent).toContain('Synthesis timeout');

		// 복구 카드가 노출 중일 때는 상단 중복 오류 배너를 숨겨 원인 유실을 방지함
		expect(container.querySelector('.lumina-research-error')).toBeNull();

		// idle 등 복구 카드가 없는 단계의 상단 오류 배너는 닫기(×)로 제거 가능
		patchResearchState({ phase: 'idle', errorMessage: 'Transient error' });
		flushSync();
		const dismissBtn = container.querySelector('.lumina-research-error button') as HTMLButtonElement | null;
		expect(dismissBtn).not.toBeNull();
		dismissBtn?.click();
		flushSync();
		expect(container.querySelector('.lumina-research-error')).toBeNull();

		// error 복구 카드로 복귀해 수집 근거 합성·재실행·플랜 복귀 버튼 검증
		patchResearchState({ phase: 'error', draft: null, errorMessage: 'Synthesis timeout' });
		flushSync();
		const btns = Array.from(
			container.querySelectorAll('.lumina-error-recovery-actions button'),
		) as HTMLButtonElement[];
		btns[0]?.click();
		expect(controller.resynthesizeSelected).toHaveBeenCalledTimes(1);
		btns[1]?.click();
		expect(controller.startExecution).toHaveBeenCalledTimes(1);
		btns[2]?.click();
		flushSync();
		expect(container.querySelector('.lumina-plan-pane')).not.toBeNull();

		// 컴팩트(모바일) 모드에서도 복구 카드 노출 확인 (isPhone은 마운트 시 평가되므로 재마운트)
		const origIsPhone = Platform.isPhone;
		(Platform as { isPhone: boolean }).isPhone = true;
		try {
			unmount(mounted);
			patchResearchState({ phase: 'error', draft: null, errorMessage: 'Mobile error' });
			mounted = mount(DeepResearchPanel, {
				target: container,
				props: {
					plugin,
					controller,
					onPickFolder: vi.fn(),
					onPickMocNote: vi.fn(),
					onOpenWebSettings: vi.fn(),
				},
			});
			flushSync();
			expect(container.querySelector('.lumina-compact-body .lumina-error-recovery-card')).not.toBeNull();
		} finally {
			(Platform as { isPhone: boolean }).isPhone = origIsPhone;
		}
	});

	it('볼트 범위 드롭다운은 중복 project 옵션을 제거하고 활성 프로젝트명 표시 및 폴더 선택 취소 시 이전 값을 유지한다', () => {
		initProjectStore(
			[
				{
					id: DEFAULT_PROJECT_ID,
					name: 'Default',
					ragIncludedPaths: [],
					ragExcludedPaths: [],
				} as never,
				{
					id: 'proj-work',
					name: 'Work Vault',
					ragIncludedPaths: ['Work'],
					ragExcludedPaths: [],
				} as never,
			],
			'proj-work',
		);

		const onPickFolder = vi.fn();
		const plugin = createMockPlugin();
		const controller = createMockController();

		patchResearchState({
			phase: 'idle',
			scope: 'vault',
			vaultFilter: 'all',
			vaultFolderPath: '',
		});

		mounted = mount(DeepResearchPanel, {
			target: container,
			props: {
				plugin,
				controller,
				onPickFolder,
				onPickMocNote: vi.fn(),
				onOpenWebSettings: vi.fn(),
			},
		});
		flushSync();

		const select = container.querySelector('select.lumina-vault-filter-select') as HTMLSelectElement;
		expect(select).not.toBeNull();
		const optionValues = Array.from(select.options).map((o) => o.value);
		expect(optionValues).not.toContain('project');
		expect(select.options[0].textContent?.trim()).toContain('Work Vault');

		// folder 선택 → 모달만 열고 스토어 필터는 변경하지 않으며 select DOM 값은 'all'로 복원
		select.value = 'folder';
		select.dispatchEvent(new Event('change', { bubbles: true }));
		flushSync();
		expect(onPickFolder).toHaveBeenCalledTimes(1);
		expect(controller.setVaultFilter).not.toHaveBeenCalled();
		expect(select.value).toBe('all');

		// 폴더 확정 시 변경 옵션(__change_folder__)이 노출되고 재선택 시 모달을 다시 연다
		patchResearchState({ vaultFilter: 'folder', vaultFolderPath: 'Notes/Sub' });
		flushSync();
		expect(Array.from(select.options).map((o) => o.value)).toContain('__change_folder__');
		select.value = '__change_folder__';
		select.dispatchEvent(new Event('change', { bubbles: true }));
		flushSync();
		expect(onPickFolder).toHaveBeenCalledTimes(2);
		expect(controller.setVaultFilter).not.toHaveBeenCalled();
		expect(select.value).toBe('folder');

		initProjectStore([], DEFAULT_PROJECT_ID);
	});

	it('isDraftDirty 시 새 리서치 2단계 확인, 뒤로 이동 시 returnToStart, 컴팩트 보고서 제목/저장 CTA, 볼트 인덱스 배너, Pro 미리보기 접힘 퀵 복귀를 검증한다', () => {
		const plugin = createMockPlugin();
		(plugin as unknown as { indexer: null }).indexer = null;
		const controller = createMockController();
		const onOpenRagSettings = vi.fn();

		// 1) 저장 완료 후에도 isDraftDirty=true면 새 리서치 2단계 확인
		patchResearchState({
			phase: 'review',
			draft: createMockDraft(),
			lastSaved: {
				filePath: 'Research/Sample Report.md',
				basename: 'Sample Report',
				savedAt: Date.now(),
			},
			isDraftDirty: true,
		});

		mounted = mount(DeepResearchPanel, {
			target: container,
			props: {
				plugin,
				controller,
				onPickFolder: vi.fn(),
				onPickMocNote: vi.fn(),
				onOpenWebSettings: vi.fn(),
				onOpenRagSettings,
			},
		});
		flushSync();

		const newBtn = container.querySelector('.lumina-new-research-btn') as HTMLButtonElement;
		newBtn.click();
		flushSync();
		expect(newBtn.classList.contains('is-confirming')).toBe(true);
		expect(controller.resetSession).not.toHaveBeenCalled();

		// 2) plan-review에서 뒤로 클릭 시 controller.returnToStart 호출
		patchResearchState({
			phase: 'plan-review',
			plan: {
				topic: 'Back Test',
				rationale: '',
				subQuestions: [{ id: 'q1', question: 'Q1', vaultQuery: 'v1', webQuery: '', enabled: true }],
				estimatedLlmCalls: 1,
				estimatedWebCalls: 0,
				totalPreflightVaultHits: 0,
			},
		});
		flushSync();
		const backBtn = container.querySelector('.lumina-plan-cta-group button:not(.mod-cta)') as HTMLButtonElement;
		backBtn.click();
		expect(controller.returnToStart).toHaveBeenCalledTimes(1);

		// 3) idle + vault 범위에서 인덱스 비어 있음 배너 노출 및 RAG 설정 열기 콜백 호출
		patchResearchState({ phase: 'idle', scope: 'vault', plan: null, draft: null, templateId: 'briefing' });
		flushSync();
		const vaultBanner = container.querySelector('.lumina-vault-status-banner');
		expect(vaultBanner).not.toBeNull();
		(vaultBanner?.querySelector('button') as HTMLButtonElement).click();
		expect(onOpenRagSettings).toHaveBeenCalledTimes(1);

		// web 범위 전환 시 볼트 배너 숨김
		patchResearchState({ scope: 'web' });
		flushSync();
		expect(container.querySelector('.lumina-vault-status-banner')).toBeNull();

		// 4) 무료 사용자가 Pro 템플릿 선택 후 미리보기를 접어도 힌트 바 끝에 퀵 복귀 버튼이 노출됨
		const tplSelect = container.querySelector('select.lumina-template-select') as HTMLSelectElement;
		tplSelect.value = 'comparison';
		tplSelect.dispatchEvent(new Event('change', { bubbles: true }));
		flushSync();
		const previewToggle = container.querySelectorAll('.lumina-template-hint-actions button')[1] as HTMLButtonElement;
		previewToggle.click(); // 미리보기 접기
		flushSync();
		const quickBackBtn = container.querySelector('.lumina-template-back-free-btn') as HTMLButtonElement | null;
		expect(quickBackBtn).not.toBeNull();
		quickBackBtn?.click();
		flushSync();
		expect(controller.setTemplate).toHaveBeenCalledWith('briefing');
		expect(container.querySelector('.lumina-template-back-free-btn')).toBeNull();

		// 5) 컴팩트 모드 보고서 상단 제목 및 저장 탭 이동 CTA 노출
		const origIsPhone = Platform.isPhone;
		(Platform as { isPhone: boolean }).isPhone = true;
		try {
			unmount(mounted);
			patchResearchState({
				phase: 'review',
				draft: { ...createMockDraft(), title: 'Compact Title' },
				lastSaved: null,
				isDraftDirty: false,
			});
			mounted = mount(DeepResearchPanel, {
				target: container,
				props: {
					plugin,
					controller,
					onPickFolder: vi.fn(),
					onPickMocNote: vi.fn(),
					onOpenWebSettings: vi.fn(),
				},
			});
			flushSync();
			expect(container.querySelector('.lumina-report-heading')?.textContent?.trim()).toBe('Compact Title');
			expect(container.querySelector('.lumina-tab-unsaved-dot')).not.toBeNull();
			const compactSaveBtn = container.querySelector('.lumina-report-compact-save-btn') as HTMLButtonElement | null;
			expect(compactSaveBtn).not.toBeNull();
			compactSaveBtn?.click();
			flushSync();
			expect(container.querySelector('.lumina-save-bar')).not.toBeNull();
		} finally {
			(Platform as { isPhone: boolean }).isPhone = origIsPhone;
		}
	});

	it('planning 단계에서는 범위·폴더·깊이·깊이비교 항목·최근 세션 버튼을 비활성화하고 취소 버튼은 활성 유지한다', () => {
		const plugin = createMockPlugin();
		const controller = createMockController();

		patchResearchState({
			phase: 'idle',
			scope: 'vault',
			depth: 'quick',
			topic: 'Planning Lock Test',
			recentSessions: [
				{
					id: 'rs_prev_1',
					topic: 'Previous Topic',
					scope: 'vault',
					depth: 'quick',
					createdAt: 1,
					updatedAt: 2,
					evidenceCount: 3,
				},
			],
		});

		mounted = mount(DeepResearchPanel, {
			target: container,
			props: {
				plugin,
				controller,
				onPickFolder: vi.fn(),
				onPickMocNote: vi.fn(),
				onOpenWebSettings: vi.fn(),
			},
		});
		flushSync();

		// 깊이 비교 목록을 펼친 상태에서 planning으로 전환
		const compareToggle = container.querySelector('.lumina-depth-compare-toggle') as HTMLButtonElement;
		compareToggle.click();
		flushSync();

		patchResearchState({ phase: 'planning' });
		flushSync();

		const optionButtons = Array.from(
			container.querySelectorAll('.lumina-option-group button'),
		) as HTMLButtonElement[];
		expect(optionButtons.length).toBeGreaterThanOrEqual(6);
		expect(optionButtons.every((btn) => btn.disabled)).toBe(true);

		const folderSelect = container.querySelector('.lumina-vault-filter-select') as HTMLSelectElement;
		expect(folderSelect.disabled).toBe(true);

		const compareItems = Array.from(
			container.querySelectorAll('.lumina-depth-compare-item'),
		) as HTMLButtonElement[];
		expect(compareItems.length).toBe(3);
		expect(compareItems.every((btn) => btn.disabled)).toBe(true);

		const recentLoadBtn = container.querySelector('.lumina-recent-chip-btn') as HTMLButtonElement;
		const recentDelBtn = container.querySelector('.lumina-recent-del') as HTMLButtonElement;
		expect(recentLoadBtn.disabled).toBe(true);
		expect(recentDelBtn.disabled).toBe(true);

		// 취소 버튼은 클릭 가능한 활성 상태 유지
		const cancelBtn = container.querySelector('.lumina-start-cancel-btn') as HTMLButtonElement;
		expect(cancelBtn).not.toBeNull();
		expect(cancelBtn.disabled).toBe(false);
		cancelBtn.click();
		expect(controller.cancelActiveRun).toHaveBeenCalledTimes(1);
	});

	it('시작·계획·검토 단계에서 현재 LLM 모델 칩과 딥리서치 설정 버튼을 표시하고 세션/설정 변경에 즉시 반응한다', () => {
		const plugin = createMockPlugin([
			{
				id: 'prov-openai',
				type: 'openai',
				credential: 'sk-test',
				availableModels: ['gpt-4o-mini'],
				isVerified: true,
			},
			{
				id: 'prov-anthropic',
				type: 'anthropic',
				credential: 'sk-ant',
				availableModels: ['claude-sonnet-4'],
				isVerified: true,
			},
		]);
		const controller = createMockController();
		const onOpenResearchSettings = vi.fn();

		patchResearchState({ phase: 'idle' });
		mounted = mount(DeepResearchPanel, {
			target: container,
			props: {
				plugin,
				controller,
				onPickFolder: vi.fn(),
				onPickMocNote: vi.fn(),
				onOpenWebSettings: vi.fn(),
				onOpenResearchSettings,
			},
		});
		flushSync();

		// 시작 화면: 모델 칩 표시 + 툴팁에 프로바이더/모델명 포함 + 경고 배너 없음
		expect(container.querySelector('.lumina-research-model-warning')).toBeNull();
		const startChip = container.querySelector('.lumina-research-model-chip');
		expect(startChip?.querySelector('.lumina-research-model-chip__text')?.textContent?.trim()).toBe('gpt-4o-mini');
		expect(startChip?.getAttribute('title')).toContain(`${PROVIDER_LABELS.openai} · gpt-4o-mini`);

		const startSettingsBtn = container.querySelector('.lumina-research-settings-btn') as HTMLButtonElement | null;
		expect(startSettingsBtn).not.toBeNull();
		startSettingsBtn?.click();
		expect(onOpenResearchSettings).toHaveBeenCalledTimes(1);

		// 채팅 세션 모델 변경 시 칩 즉시 반영
		sessionProviderId.set('prov-anthropic');
		sessionModelId.set('claude-sonnet-4');
		flushSync();
		expect(
			container.querySelector('.lumina-research-model-chip__text')?.textContent?.trim(),
		).toBe('claude-sonnet-4');

		// 전용 딥리서치 모델 설정 변경 시 세션 모델보다 우선 반영
		const fullSettings = JSON.parse(JSON.stringify(DEFAULT_SETTINGS)) as LuminaPlugin['settings'];
		fullSettings.connections.providers = plugin.settings.connections.providers;
		fullSettings.deepResearch = {
			llmProviderId: 'prov-openai',
			llmModelId: 'gpt-4o-mini',
		};
		plugin.settings = fullSettings;
		syncSettingsStore(fullSettings);
		flushSync();
		expect(
			container.querySelector('.lumina-research-model-chip__text')?.textContent?.trim(),
		).toBe('gpt-4o-mini');

		// plan-review 단계에서도 모델 칩 + 설정 버튼 노출
		patchResearchState({
			phase: 'plan-review',
			plan: {
				topic: 'Model Chip Test',
				rationale: '',
				subQuestions: [{ id: 'q1', question: 'Q1', vaultQuery: 'v1', webQuery: '', enabled: true }],
				estimatedLlmCalls: 2,
				estimatedWebCalls: 0,
				totalPreflightVaultHits: 0,
			},
		});
		flushSync();
		expect(
			container.querySelector('.lumina-plan-header-meta .lumina-research-model-chip__text')?.textContent?.trim(),
		).toBe('gpt-4o-mini');
		(container.querySelector('.lumina-plan-header-meta .lumina-research-settings-btn') as HTMLButtonElement | null)?.click();
		expect(onOpenResearchSettings).toHaveBeenCalledTimes(2);

		// review 단계 상단 바에서도 + 새 리서치와 나란히 모델 칩 + 설정 버튼 노출
		patchResearchState({ phase: 'review', draft: createMockDraft() });
		flushSync();
		expect(
			container.querySelector('.lumina-research-header .lumina-research-model-chip__text')?.textContent?.trim(),
		).toBe('gpt-4o-mini');
		(container.querySelector('.lumina-research-header .lumina-research-settings-btn') as HTMLButtonElement | null)?.click();
		expect(onOpenResearchSettings).toHaveBeenCalledTimes(3);
	});

	it('연결된 LLM 모델이 없으면 경고 배너를 표시하고 연결 설정으로 이동하며 시작 CTA와 단축키를 비활성화한다', () => {
		const plugin = createMockPlugin([]);
		const controller = createMockController();
		const onOpenConnectionsSettings = vi.fn();

		patchResearchState({
			phase: 'idle',
			topic: '모델 미설정 테스트',
			depth: 'quick',
			templateId: 'briefing',
		});

		mounted = mount(DeepResearchPanel, {
			target: container,
			props: {
				plugin,
				controller,
				onPickFolder: vi.fn(),
				onPickMocNote: vi.fn(),
				onOpenWebSettings: vi.fn(),
				onOpenConnectionsSettings,
			},
		});
		flushSync();

		expect(container.querySelector('.lumina-research-model-chip')).toBeNull();
		const warningBanner = container.querySelector('.lumina-research-model-warning');
		expect(warningBanner).not.toBeNull();

		const warningBtn = warningBanner?.querySelector('.lumina-research-model-warning__btn') as HTMLButtonElement | null;
		warningBtn?.click();
		expect(onOpenConnectionsSettings).toHaveBeenCalledTimes(1);

		const ctaBtn = container.querySelector('.lumina-start-cta') as HTMLButtonElement | null;
		expect(ctaBtn?.disabled).toBe(true);

		const textarea = container.querySelector('.lumina-research-topic-input') as HTMLTextAreaElement | null;
		const cmdEnter = new KeyboardEvent('keydown', {
			key: 'Enter',
			code: 'Enter',
			metaKey: true,
			bubbles: true,
			cancelable: true,
		});
		textarea?.dispatchEvent(cmdEnter);
		expect(controller.startPlanning).not.toHaveBeenCalled();
	});

	it('볼트 전용 모드에서 connections.ragEnabled가 꺼져 있거나 인덱스가 비어 있으면 차단 배너와 CTA 비활성화를 적용하고 인덱싱 중에는 허용한다', () => {
		const plugin = createMockPlugin();
		plugin.settings.connections.ragEnabled = false;
		(plugin as unknown as { indexer: unknown }).indexer = null;
		const controller = createMockController();

		patchResearchState({
			phase: 'idle',
			scope: 'vault',
			topic: '볼트 RAG 차단 테스트',
			depth: 'quick',
			templateId: 'briefing',
		});
		indexingState.set({ status: 'idle', totalFiles: 0, processedFiles: 0, failedFilesCount: 0, needsReindexReason: null });

		mounted = mount(DeepResearchPanel, {
			target: container,
			props: {
				plugin,
				controller,
				onPickFolder: vi.fn(),
				onPickMocNote: vi.fn(),
				onOpenWebSettings: vi.fn(),
			},
		});
		flushSync();

		const banner = container.querySelector('.lumina-vault-status-banner');
		expect(banner).not.toBeNull();
		expect(banner?.getAttribute('role')).toBe('alert');
		expect(banner?.classList.contains('is-blocked')).toBe(true);
		const ctaBtn = container.querySelector('.lumina-start-cta') as HTMLButtonElement | null;
		expect(ctaBtn?.disabled).toBe(true);

		// RAG 활성화 + 빈 인덱스 상태에서도 차단
		const nextSettings = JSON.parse(JSON.stringify(DEFAULT_SETTINGS)) as LuminaPlugin['settings'];
		nextSettings.connections.providers = plugin.settings.connections.providers;
		nextSettings.connections.ragEnabled = true;
		plugin.settings = nextSettings;
		syncSettingsStore(nextSettings);
		flushSync();
		expect(ctaBtn?.disabled).toBe(true);

		// 인덱싱 진행 중에는 경고만 유지하고 CTA 허용
		indexingState.set({ status: 'indexing', totalFiles: 10, processedFiles: 1, failedFilesCount: 0, needsReindexReason: null });
		flushSync();
		expect(ctaBtn?.disabled).toBe(false);
		expect(banner?.classList.contains('is-blocked')).toBe(false);
		indexingState.set({ status: 'idle', totalFiles: 0, processedFiles: 0, failedFilesCount: 0, needsReindexReason: null });
	});
});
