import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { App } from 'obsidian';
import { flushSync, mount, unmount } from 'svelte';
import type LuminaPlugin from '../../../main';
import { DEFAULT_SETTINGS } from '../../../core/settings/defaultSettings';
import { sessionModelId, sessionProviderId } from '../../../core/store/chatStore';
import * as entitlementStore from '../../../core/store/entitlementStore';
import { getResearchState, patchResearchState, resetResearchStore } from '../../../core/store/researchStore';
import { settingsStore } from '../../../core/store/settingsStore';
import type { LLMProviderConfig } from '../../../shared/types/settings.types';
import * as proUpgradeModal from '../../../shared/utils/proUpgradeModal';
import { ResearchController } from '../researchController';
import ResearchPlanPane from '../ui/ResearchPlanPane.svelte';

describe('ResearchPlanPane', () => {
	let container: HTMLDivElement;
	let mounted: Record<string, unknown> | null = null;
	let controller: ResearchController | null = null;

	function createMockPlugin(providers?: LLMProviderConfig[]): {
		plugin: LuminaPlugin;
		openLinkText: ReturnType<typeof vi.fn>;
	} {
		const settings = JSON.parse(JSON.stringify(DEFAULT_SETTINGS)) as LuminaPlugin['settings'];
		settings.connections.providers = providers ?? [
			{
				id: 'prov-default',
				type: 'openai',
				credential: 'sk-test',
				availableModels: ['gpt-4o-mini'],
				isVerified: true,
			},
		];
		settings.webSearch = {
			enabled: false,
			activeProviderId: 'searxng',
			providers: [],
			maxResults: 5,
			maxContentLength: 2000,
		};
		const openLinkText = vi.fn();
		const app = {
			vault: {
				adapter: {
					exists: vi.fn().mockResolvedValue(false),
					read: vi.fn().mockResolvedValue(''),
					write: vi.fn().mockResolvedValue(undefined),
				},
				getAbstractFileByPath: vi.fn(() => null),
				getFiles: vi.fn(() => []),
			},
			workspace: {
				openLinkText,
			},
		} as unknown as App;

		const plugin = {
			app,
			settings,
			indexer: null,
			manifest: { dir: '.obsidian/plugins/lumina' },
		} as unknown as LuminaPlugin;

		return { plugin, openLinkText };
	}

	beforeEach(() => {
		vi.restoreAllMocks();
		resetResearchStore();
		sessionProviderId.set(null);
		sessionModelId.set(null);
		settingsStore.set(null);
		vi.spyOn(proUpgradeModal, 'requestProUpgrade').mockImplementation(() => undefined);
		container = document.createElement('div');
		document.body.appendChild(container);
	});

	afterEach(() => {
		if (mounted) {
			unmount(mounted);
			mounted = null;
		}
		if (controller) {
			controller.destroy();
			controller = null;
		}
		container.remove();
	});

	it('매칭 노트 배지 클릭 시 노트 목록을 펼치고 노트 클릭 시 옵시디언에서 연다', () => {
		const { plugin, openLinkText } = createMockPlugin();
		controller = new ResearchController(plugin);
		patchResearchState({
			topic: 'PKM',
			scope: 'vault',
			phase: 'plan-review',
			plan: {
				topic: 'PKM',
				rationale: '',
				subQuestions: [
					{
						id: 'q1',
						question: 'Q1',
						vaultQuery: 'v1',
						webQuery: '',
						enabled: true,
						preflightVaultHits: 2,
						preflightVaultPaths: ['Notes/Alpha Note.md', 'Archive/Beta.md'],
					},
					{
						id: 'q2',
						question: 'Q2',
						vaultQuery: 'v2',
						webQuery: '',
						enabled: true,
						// preflightVaultPaths가 없는 레거시 세션 데이터
						preflightVaultHits: 3,
					},
					{
						id: 'q3',
						question: 'Q3',
						vaultQuery: 'v3',
						webQuery: '',
						enabled: true,
						preflightVaultHits: 0,
						preflightVaultPaths: [],
					},
				],
				estimatedLlmCalls: 1,
				estimatedWebCalls: 0,
				totalPreflightVaultHits: 5,
			},
		});

		mounted = mount(ResearchPlanPane, {
			target: container,
			props: {
				plugin,
				controller,
				onBack: vi.fn(),
				onOpenWebSettings: vi.fn(),
			},
		});
		flushSync();

		// 경로가 있는 q1만 클릭 가능한 버튼 배지, 레거시(q2) 및 0건(q3)은 정적 span 배지
		const clickableBadges = container.querySelectorAll('button.lumina-hit-badge.is-clickable');
		const staticBadges = container.querySelectorAll('span.lumina-hit-badge');
		expect(clickableBadges).toHaveLength(1);
		expect(staticBadges).toHaveLength(2);
		expect(container.querySelector('.lumina-preflight-notes')).toBeNull();
		expect(container.querySelector('.lumina-plan-queries')).toBeNull();

		// 배지 클릭 시 인라인 노트 목록 펼침
		(clickableBadges[0] as HTMLButtonElement).click();
		flushSync();

		const noteButtons = container.querySelectorAll<HTMLButtonElement>('.lumina-preflight-note-btn');
		expect(noteButtons).toHaveLength(2);
		expect(noteButtons[0].textContent?.trim()).toBe('Alpha Note');
		expect(noteButtons[0].getAttribute('title')).toBe('Notes/Alpha Note.md');
		expect(noteButtons[1].textContent?.trim()).toBe('Beta');

		// 노트 클릭 시 openLinkText 호출
		noteButtons[0].click();
		expect(openLinkText).toHaveBeenCalledWith('Notes/Alpha Note.md', '', true);

		// 다시 배지 클릭 시 접힘
		(clickableBadges[0] as HTMLButtonElement).click();
		flushSync();
		expect(container.querySelector('.lumina-preflight-notes')).toBeNull();
	});

	it('체크 해제 시 활성 질문 기준 카운터가 줄어들고 한도 도달 상태에서 비활성 체크박스 클릭 시 DOM 체크가 원복된다', () => {
		vi.spyOn(entitlementStore, 'canUseProFeature').mockReturnValue(false);
		const { plugin } = createMockPlugin();
		controller = new ResearchController(plugin);
		patchResearchState({
			topic: 'Limit UI',
			scope: 'vault',
			depth: 'quick',
			phase: 'plan-review',
			plan: {
				topic: 'Limit UI',
				rationale: '',
				subQuestions: [
					{ id: 'q1', question: 'Q1', vaultQuery: 'v1', webQuery: '', enabled: true },
					{ id: 'q2', question: 'Q2', vaultQuery: 'v2', webQuery: '', enabled: true },
					{ id: 'q3', question: 'Q3', vaultQuery: 'v3', webQuery: '', enabled: true },
				],
				estimatedLlmCalls: 1,
				estimatedWebCalls: 0,
				totalPreflightVaultHits: 0,
			},
		});

		mounted = mount(ResearchPlanPane, {
			target: container,
			props: {
				plugin,
				controller,
				onBack: vi.fn(),
				onOpenWebSettings: vi.fn(),
			},
		});
		flushSync();

		const getAddBtn = () =>
			container.querySelector<HTMLButtonElement>('.lumina-plan-footer > .lumina-pill-btn');
		expect(getAddBtn()?.textContent).toContain('(3/3)');

		// 첫 번째 질문 체크 해제 → 카운터 (2/3)로 갱신
		const checkboxesBefore = container.querySelectorAll<HTMLInputElement>(
			'.lumina-plan-card-top input[type="checkbox"]',
		);
		checkboxesBefore[0].checked = false;
		checkboxesBefore[0].dispatchEvent(new Event('change', { bubbles: true }));
		flushSync();

		expect(getResearchState().plan?.subQuestions[0].enabled).toBe(false);
		expect(getAddBtn()?.textContent).toContain('(2/3)');

		// 새 하위 질문 추가 → 전체 4개, 활성 3개 (3/3)
		getAddBtn()?.click();
		flushSync();
		expect(getResearchState().plan?.subQuestions).toHaveLength(4);
		expect(getAddBtn()?.textContent).toContain('(3/3)');

		// 한도 도달 상태에서 꺼둔 첫 번째 체크박스를 다시 켜려 하면 차단되고 DOM checked가 false로 복원됨
		const checkboxesAfter = container.querySelectorAll<HTMLInputElement>(
			'.lumina-plan-card-top input[type="checkbox"]',
		);
		checkboxesAfter[0].checked = true;
		checkboxesAfter[0].dispatchEvent(new Event('change', { bubbles: true }));
		flushSync();

		expect(getResearchState().plan?.subQuestions[0].enabled).toBe(false);
		expect(checkboxesAfter[0].checked).toBe(false);
		expect(proUpgradeModal.requestProUpgrade).toHaveBeenCalledTimes(1);
	});

	it('볼트 검색 범위에 리랭커가 설정된 경우 플랜 헤더에 리랭커 배지를 표시하고 웹 전용에서는 숨긴다', () => {
		const { plugin } = createMockPlugin();
		plugin.settings.connections.providers = [
			{
				id: 'prov-rerank',
				type: 'openai',
				credential: 'sk-test',
				availableModels: ['gpt-4o-mini'],
				isVerified: true,
			},
		];
		plugin.settings.connections.rerankerProviderId = 'prov-rerank';
		plugin.settings.connections.rerankerModelId = 'gpt-4o-mini';

		controller = new ResearchController(plugin);
		patchResearchState({
			topic: 'Reranker Badge',
			scope: 'vault',
			phase: 'plan-review',
			plan: {
				topic: 'Reranker Badge',
				rationale: '',
				subQuestions: [{ id: 'q1', question: 'Q1', vaultQuery: 'v1', webQuery: '', enabled: true }],
				estimatedLlmCalls: 2,
				estimatedWebCalls: 0,
				totalPreflightVaultHits: 3,
			},
		});

		mounted = mount(ResearchPlanPane, {
			target: container,
			props: {
				plugin,
				controller,
				onBack: vi.fn(),
				onOpenWebSettings: vi.fn(),
			},
		});
		flushSync();

		const badge = container.querySelector('.lumina-plan-reranker-badge');
		expect(badge?.textContent).toContain('gpt-4o-mini');

		// 웹 전용 범위로 전환하면 볼트 리랭커 배지는 숨겨져야 함
		patchResearchState({ scope: 'web' });
		flushSync();
		expect(container.querySelector('.lumina-plan-reranker-badge')).toBeNull();
	});

	it('web 범위에서 웹 검색이 꺼져 있으면 차단 배너를 표시하고 시작 버튼을 비활성화하며, 기수집 근거 복원 배너로 바로 합성을 호출한다', () => {
		const { plugin } = createMockPlugin();
		controller = new ResearchController(plugin);
		const resynthSpy = vi.spyOn(controller, 'resynthesizeSelected').mockResolvedValue(undefined);

		patchResearchState({
			topic: 'Web Blocked & Evidence Reuse',
			scope: 'web',
			phase: 'plan-review',
			draft: null,
			plan: {
				topic: 'Web Blocked & Evidence Reuse',
				rationale: '',
				subQuestions: [{ id: 'q1', question: 'Q1', vaultQuery: 'v1', webQuery: 'w1', enabled: true }],
				estimatedLlmCalls: 1,
				estimatedWebCalls: 1,
				totalPreflightVaultHits: 0,
			},
			evidence: [
				{
					id: 'E1',
					sourceType: 'vault',
					title: 'Restored Note',
					path: 'Restored.md',
					snippet: 's',
					content: 'c',
					extractStatus: 'full',
					subQuestionIds: ['q1'],
					selected: true,
				},
			],
		});

		mounted = mount(ResearchPlanPane, {
			target: container,
			props: {
				plugin,
				controller,
				onBack: vi.fn(),
				onOpenWebSettings: vi.fn(),
			},
		});
		flushSync();

		expect(container.querySelector('.lumina-web-blocked-banner')).not.toBeNull();
		const startBtn = container.querySelector('.lumina-plan-cta-group button.mod-cta') as HTMLButtonElement;
		expect(startBtn.disabled).toBe(true);

		const reuseBtn = container.querySelector('.lumina-saved-evidence-banner button') as HTMLButtonElement | null;
		expect(reuseBtn).not.toBeNull();
		reuseBtn?.click();
		expect(resynthSpy).toHaveBeenCalledTimes(1);
	});

	it('plan.usedFallback가 true이면 폴백 안내 배너를 렌더링한다', () => {
		const { plugin } = createMockPlugin();
		controller = new ResearchController(plugin);
		patchResearchState({
			topic: 'Fallback Banner',
			scope: 'vault',
			phase: 'plan-review',
			draft: null,
			plan: {
				topic: 'Fallback Banner',
				rationale: '',
				subQuestions: [{ id: 'q1', question: 'Q1', vaultQuery: 'v1', webQuery: '', enabled: true }],
				estimatedLlmCalls: 1,
				estimatedWebCalls: 0,
				totalPreflightVaultHits: 0,
				usedFallback: true,
			},
		});

		mounted = mount(ResearchPlanPane, {
			target: container,
			props: {
				plugin,
				controller,
				onBack: vi.fn(),
				onOpenWebSettings: vi.fn(),
			},
		});
		flushSync();

		expect(container.querySelector('.lumina-plan-fallback-banner')).not.toBeNull();
	});

	it('연결된 LLM 모델이 없으면 경고 배너를 노출하고 실행·재합성 버튼을 비활성화한다', () => {
		const { plugin } = createMockPlugin([]);
		controller = new ResearchController(plugin);
		const onOpenResearchSettings = vi.fn();
		const onOpenConnectionsSettings = vi.fn();

		patchResearchState({
			topic: 'No Model Plan',
			scope: 'vault',
			phase: 'plan-review',
			draft: null,
			plan: {
				topic: 'No Model Plan',
				rationale: '',
				subQuestions: [{ id: 'q1', question: 'Q1', vaultQuery: 'v1', webQuery: '', enabled: true }],
				estimatedLlmCalls: 1,
				estimatedWebCalls: 0,
				totalPreflightVaultHits: 0,
			},
			evidence: [
				{
					id: 'E1',
					sourceType: 'vault',
					title: 'Saved Note',
					path: 'Saved.md',
					snippet: 's',
					content: 'c',
					extractStatus: 'full',
					subQuestionIds: ['q1'],
					selected: true,
				},
			],
		});

		mounted = mount(ResearchPlanPane, {
			target: container,
			props: {
				plugin,
				controller,
				onBack: vi.fn(),
				onOpenWebSettings: vi.fn(),
				onOpenResearchSettings,
				onOpenConnectionsSettings,
			},
		});
		flushSync();

		expect(container.querySelector('.lumina-research-model-chip')).toBeNull();
		const settingsBtn = container.querySelector('.lumina-research-settings-btn') as HTMLButtonElement | null;
		settingsBtn?.click();
		expect(onOpenResearchSettings).toHaveBeenCalledTimes(1);

		const warningBtn = container.querySelector('.lumina-research-model-warning__btn') as HTMLButtonElement | null;
		expect(warningBtn).not.toBeNull();
		warningBtn?.click();
		expect(onOpenConnectionsSettings).toHaveBeenCalledTimes(1);

		const startBtn = container.querySelector('.lumina-plan-cta-group button.mod-cta') as HTMLButtonElement;
		expect(startBtn.disabled).toBe(true);

		const reuseBtn = container.querySelector('.lumina-saved-evidence-banner button') as HTMLButtonElement;
		expect(reuseBtn.disabled).toBe(true);
	});

	it('볼트 전용 모드에서 RAG가 비활성화되었거나 인덱스가 비어 있으면 실행 버튼을 차단하고 RAG 설정 버튼을 연결한다', () => {
		const { plugin } = createMockPlugin();
		plugin.settings.connections.ragEnabled = false;
		(plugin as unknown as { indexer: unknown }).indexer = null;
		controller = new ResearchController(plugin);
		const onOpenRagSettings = vi.fn();

		patchResearchState({
			phase: 'plan-review',
			scope: 'vault',
			topic: 'RAG 차단 테스트',
			plan: {
				topic: 'RAG 차단 테스트',
				rationale: '',
				subQuestions: [
					{ id: 'q1', question: 'Q1', vaultQuery: 'q1', webQuery: '', enabled: true },
				],
				estimatedLlmCalls: 2,
				estimatedWebCalls: 0,
				totalPreflightVaultHits: 0,
			},
		});

		mounted = mount(ResearchPlanPane, {
			target: container,
			props: {
				plugin,
				controller,
				onBack: vi.fn(),
				onOpenWebSettings: vi.fn(),
				onOpenRagSettings,
			},
		});
		flushSync();

		const startBtn = container.querySelector('.lumina-plan-cta-group button.mod-cta') as HTMLButtonElement;
		expect(startBtn.disabled).toBe(true);
		const alertBanner = container.querySelector('.lumina-web-blocked-banner[role="alert"]');
		expect(alertBanner).not.toBeNull();
		(alertBanner?.querySelector('button') as HTMLButtonElement | null)?.click();
		expect(onOpenRagSettings).toHaveBeenCalledTimes(1);
	});

	it('검색어 편집 토글 클릭 시 볼트/웹 쿼리 입력창을 펼치고 입력 시 updateSubQuestion을 호출하며 web 범위에서는 볼트 입력창을 숨긴다', () => {
		const { plugin } = createMockPlugin();
		plugin.settings.webSearch.enabled = true;
		plugin.settings.webSearch.activeProviderId = 'tavily';
		plugin.settings.webSearch.providers = [
			{
				type: 'tavily',
				enabled: true,
				apiKey: 'tvly-test',
			} as unknown as LuminaPlugin['settings']['webSearch']['providers'][number],
		];
		settingsStore.set(plugin.settings);
		controller = new ResearchController(plugin);
		const updateSpy = vi.spyOn(controller, 'updateSubQuestion');

		patchResearchState({
			phase: 'plan-review',
			scope: 'vault-web',
			topic: '쿼리 편집 테스트',
			plan: {
				topic: '쿼리 편집 테스트',
				rationale: '',
				subQuestions: [
					{ id: 'q1', question: 'Q1', vaultQuery: 'vault kw', webQuery: 'web kw', enabled: true },
				],
				estimatedLlmCalls: 2,
				estimatedWebCalls: 1,
				totalPreflightVaultHits: 2,
			},
		});

		mounted = mount(ResearchPlanPane, {
			target: container,
			props: {
				plugin,
				controller,
				onBack: vi.fn(),
				onOpenWebSettings: vi.fn(),
			},
		});
		flushSync();

		expect(container.querySelector('.lumina-plan-queries')).toBeNull();
		const toggleBtn = container.querySelector(
			'.lumina-plan-card-actions button[aria-expanded]',
		) as HTMLButtonElement | null;
		expect(toggleBtn).not.toBeNull();
		toggleBtn?.click();
		flushSync();

		const vaultInput = container.querySelector(
			'input[data-query-type="vault"]',
		) as HTMLInputElement | null;
		const webInput = container.querySelector(
			'input[data-query-type="web"]',
		) as HTMLInputElement | null;
		expect(vaultInput?.value).toBe('vault kw');
		expect(webInput?.value).toBe('web kw');

		if (vaultInput) {
			vaultInput.value = 'updated vault kw';
			vaultInput.dispatchEvent(new Event('input', { bubbles: true }));
		}
		expect(updateSpy).toHaveBeenCalledWith('q1', { vaultQuery: 'updated vault kw' });

		// web 범위에서는 볼트 검색어 입력창을 숨기고 웹 검색어 입력창만 표시
		patchResearchState({ scope: 'web' });
		flushSync();
		expect(container.querySelector('input[data-query-type="vault"]')).toBeNull();
		expect(container.querySelector('input[data-query-type="web"]')).not.toBeNull();
	});

	it('preflightChecked: false이면 0건 경고를 숨기고, title/rationale 표시·편집 시 뒤로 확인·질문 추가 자동 포커스를 처리한다', async () => {
		const { plugin } = createMockPlugin();
		controller = new ResearchController(plugin);
		const onBack = vi.fn();

		patchResearchState({
			phase: 'plan-review',
			scope: 'vault',
			topic: '원본 긴 주제 문장',
			evidence: [],
			draft: null,
			plan: {
				topic: '원본 긴 주제 문장',
				title: '간결한 제목 초안',
				rationale: '핵심 축을 2개로 분해했습니다.',
				subQuestions: [
					{ id: 'q1', question: 'Q1', vaultQuery: 'q1', webQuery: '', enabled: true },
				],
				estimatedLlmCalls: 2,
				estimatedWebCalls: 0,
				totalPreflightVaultHits: 0,
				preflightChecked: false,
			},
		});

		mounted = mount(ResearchPlanPane, {
			target: container,
			props: {
				plugin,
				controller,
				onBack,
				onOpenWebSettings: vi.fn(),
			},
		});
		flushSync();

		// preflightChecked: false → 볼트 근거 0건 오경고 숨김
		expect(container.querySelector('.lumina-low-evidence-banner')).toBeNull();
		// 보고서 제목 초안 및 분해 근거 표시
		expect(container.querySelector('.lumina-plan-draft-title')?.textContent).toContain('간결한 제목 초안');
		expect(container.querySelector('.lumina-plan-rationale')?.textContent).toBe(
			'핵심 축을 2개로 분해했습니다.',
		);

		// + 하위 질문 추가 → 새 입력창에 자동 포커스 + 편집 상태 활성화
		const addBtn = container.querySelector('.lumina-plan-footer > button') as HTMLButtonElement;
		addBtn.click();
		await vi.waitFor(() => {
			const inputs = container.querySelectorAll('input.lumina-plan-q-input');
			expect(inputs).toHaveLength(2);
			expect(document.activeElement).toBe(inputs[1]);
		});

		// 편집 후 뒤로 클릭 → 1차 클릭은 확인 모드, 2차 클릭 시 onBack 호출
		const backBtn = container.querySelector(
			'.lumina-plan-cta-group button:not(.mod-cta)',
		) as HTMLButtonElement;
		backBtn.click();
		flushSync();
		expect(backBtn.classList.contains('is-confirming')).toBe(true);
		expect(onBack).not.toHaveBeenCalled();

		backBtn.click();
		flushSync();
		expect(onBack).toHaveBeenCalledTimes(1);
	});
});
