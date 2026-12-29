/** @vitest-environment jsdom */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { App } from 'obsidian';
import { flushSync, mount, tick, unmount } from 'svelte';
import { t } from '../../../shared/locales/helpers';
import type LuminaPlugin from '../../../main';
import { DEFAULT_SETTINGS } from '../../../core/settings/defaultSettings';
import { sessionModelId, sessionProviderId } from '../../../core/store/chatStore';
import { patchResearchState, resetResearchStore } from '../../../core/store/researchStore';
import { settingsStore } from '../../../core/store/settingsStore';
import type { ResearchController } from '../researchController';
import ResearchErrorPane from '../ui/ResearchErrorPane.svelte';
import ResearchPlanPane from '../ui/ResearchPlanPane.svelte';
import ResearchStartPane from '../ui/ResearchStartPane.svelte';
import * as fallbackModalModule from '../ui/VaultWebFallbackModal';
import { VaultWebFallbackModal, confirmVaultWebFallback } from '../ui/VaultWebFallbackModal';

describe('VaultWebFallbackModal & 볼트+웹 미연결 안전장치', () => {
	describe('VaultWebFallbackModal', () => {
		it('취소·볼트만으로 계속·웹 검색 설정 열기 및 외부 닫기 결과를 정확히 반환한다', async () => {
			const app = new App();
			let modalInstance: VaultWebFallbackModal | null = null;
			const origOpen = VaultWebFallbackModal.prototype.open;
			VaultWebFallbackModal.prototype.open = function (this: VaultWebFallbackModal) {
				modalInstance = this;
				origOpen.call(this);
			};

			try {
				// 1. 취소 버튼
				const cancelPromise = confirmVaultWebFallback(app);
				const cancelButtons = Array.from(modalInstance!.contentEl.querySelectorAll('button'));
				expect(cancelButtons).toHaveLength(3);
				cancelButtons[0].click();
				await expect(cancelPromise).resolves.toBe('cancel');

				// 2. 볼트만으로 계속 버튼
				const continuePromise = confirmVaultWebFallback(app);
				const continueButtons = Array.from(modalInstance!.contentEl.querySelectorAll('button'));
				continueButtons[1].click();
				await expect(continuePromise).resolves.toBe('continue-vault');

				// 3. 웹 검색 설정 열기 버튼
				const settingsPromise = confirmVaultWebFallback(app);
				const settingsButtons = Array.from(modalInstance!.contentEl.querySelectorAll('button'));
				expect(settingsButtons[2].textContent).toBe(t('deepResearch.webStatus.openWebSettingsBtn'));
				settingsButtons[2].click();
				await expect(settingsPromise).resolves.toBe('open-web-settings');

				// 4. Esc/외부 클릭으로 닫힘 → cancel
				const closePromise = confirmVaultWebFallback(app);
				modalInstance!.close();
				await expect(closePromise).resolves.toBe('cancel');
			} finally {
				VaultWebFallbackModal.prototype.open = origOpen;
			}
		});
	});

	describe('ResearchStartPane / ResearchPlanPane 연동', () => {
		let container: HTMLDivElement;
		let mounted: Record<string, unknown> | null = null;

		function createMockPlugin(options?: { ragEnabled?: boolean }): LuminaPlugin {
			const settings = JSON.parse(JSON.stringify(DEFAULT_SETTINGS)) as LuminaPlugin['settings'];
			settings.connections.ragEnabled = options?.ragEnabled ?? true;
			settings.connections.providers = [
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
				activeProviderId: 'tavily',
				providers: [],
				maxResults: 5,
				maxContentLength: 3000,
			};
			return {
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
				settings,
				indexer: {
					oramaDb: {},
					indexedParentChunks: [{ id: 'c1', path: 'Note.md', content: 'body' }],
				},
			} as unknown as LuminaPlugin;
		}

		function createMockController(): ResearchController {
			return {
				setScope: vi.fn((scope) => patchResearchState({ scope })),
				setDepth: vi.fn(),
				setTemplate: vi.fn(),
				setCustomTemplatePath: vi.fn(),
				setCustomInstructions: vi.fn(),
				setVaultFilter: vi.fn(),
				startPlanning: vi.fn(),
				startExecution: vi.fn(),
				cancelActiveRun: vi.fn(),
				syncPlanEstimates: vi.fn(),
				updateSubQuestion: vi.fn(),
				addSubQuestion: vi.fn(),
				removeSubQuestion: vi.fn(),
				reorderSubQuestion: vi.fn(),
				resynthesizeSelected: vi.fn(),
				loadPersistedSession: vi.fn(),
				deletePersistedSession: vi.fn(),
			} as unknown as ResearchController;
		}

		beforeEach(() => {
			vi.restoreAllMocks();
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

		it('시작 화면에서 웹만 미연결은 버튼을 차단하고, 볼트+웹 미연결은 확인 모달 선택에 따라 분기한다', async () => {
			const plugin = createMockPlugin();
			const controller = createMockController();
			const onOpenWebSettings = vi.fn();

			patchResearchState({
				phase: 'idle',
				topic: '테스트 리서치 주제',
				scope: 'web',
			});

			mounted = mount(ResearchStartPane, {
				target: container,
				props: {
					plugin,
					controller,
					onPickFolder: vi.fn(),
					onOpenWebSettings,
				},
			});
			flushSync();

			// 웹만 + 웹 미연결 → CTA 버튼 자체 비활성화
			const startCta = container.querySelector<HTMLButtonElement>('.lumina-start-cta');
			expect(startCta?.disabled).toBe(true);
			// 배너가 입력 박스 안쪽에 렌더링되어야 함
			expect(container.querySelector('.lumina-research-input-box .lumina-web-status-bar.is-blocked')).not.toBeNull();

			// 볼트+웹 + 웹 미연결 → 경고 배너 표시 + 클릭 시 확인 모달
			patchResearchState({ scope: 'vault-web' });
			flushSync();
			expect(startCta?.disabled).toBe(false);
			expect(container.querySelector('.lumina-research-input-box .lumina-web-status-bar.is-warning')).not.toBeNull();

			const modalSpy = vi.spyOn(fallbackModalModule, 'confirmVaultWebFallback');

			// 1) 취소 → 아무 작업도 시작하지 않음
			modalSpy.mockResolvedValueOnce('cancel');
			startCta?.click();
			await vi.waitFor(() => expect(modalSpy).toHaveBeenCalledTimes(1));
			await tick();
			expect(controller.startPlanning).not.toHaveBeenCalled();
			expect(onOpenWebSettings).not.toHaveBeenCalled();

			// 2) 웹 검색 설정 열기 → 설정 콜백 호출, 플랜 생성 안 함
			modalSpy.mockResolvedValueOnce('open-web-settings');
			startCta?.click();
			await vi.waitFor(() => expect(onOpenWebSettings).toHaveBeenCalledTimes(1));
			await tick();
			expect(controller.startPlanning).not.toHaveBeenCalled();

			// 3) 볼트만으로 계속 → 범위를 vault로 전환 후 플랜 생성 시작
			modalSpy.mockResolvedValueOnce('continue-vault');
			startCta?.click();
			await vi.waitFor(() => expect(controller.startPlanning).toHaveBeenCalledTimes(1));
			expect(controller.setScope).toHaveBeenCalledWith('vault');
		});

		it('볼트+웹 미연결이면서 RAG도 비활성화되어 있으면 시작 버튼을 아예 차단한다', () => {
			const plugin = createMockPlugin({ ragEnabled: false });
			const controller = createMockController();

			patchResearchState({
				phase: 'idle',
				topic: '출처 없음 테스트',
				scope: 'vault-web',
			});

			mounted = mount(ResearchStartPane, {
				target: container,
				props: {
					plugin,
					controller,
					onPickFolder: vi.fn(),
					onOpenWebSettings: vi.fn(),
				},
			});
			flushSync();

			const startCta = container.querySelector<HTMLButtonElement>('.lumina-start-cta');
			expect(startCta?.disabled).toBe(true);
		});

		it('플랜 검토 화면에서도 볼트+웹 미연결 시 리서치 시작 클릭에서 확인 모달을 띄운다', async () => {
			const plugin = createMockPlugin();
			const controller = createMockController();
			const onOpenWebSettings = vi.fn();

			patchResearchState({
				phase: 'plan-review',
				topic: '플랜 검토 안전장치',
				scope: 'vault-web',
				plan: {
					topic: '플랜 검토 안전장치',
					rationale: '',
					subQuestions: [
						{ id: 'q1', question: 'Q1', vaultQuery: 'q1', webQuery: '', enabled: true },
					],
					estimatedLlmCalls: 2,
					estimatedWebCalls: 0,
					totalPreflightVaultHits: 2,
				},
			});

			mounted = mount(ResearchPlanPane, {
				target: container,
				props: {
					plugin,
					controller,
					onBack: vi.fn(),
					onOpenWebSettings,
				},
			});
			flushSync();

			const runBtn = container.querySelector<HTMLButtonElement>('.lumina-plan-cta-group button.mod-cta');
			expect(runBtn?.disabled).toBe(false);

			const modalSpy = vi.spyOn(fallbackModalModule, 'confirmVaultWebFallback');
			modalSpy.mockResolvedValueOnce('open-web-settings');
			runBtn?.click();
			await vi.waitFor(() => expect(onOpenWebSettings).toHaveBeenCalledTimes(1));
			await tick();
			expect(controller.startExecution).not.toHaveBeenCalled();

			modalSpy.mockResolvedValueOnce('continue-vault');
			runBtn?.click();
			await vi.waitFor(() => expect(controller.startExecution).toHaveBeenCalledTimes(1));
			expect(controller.setScope).toHaveBeenCalledWith('vault');
		});

		it('복구 화면(ResearchErrorPane)은 웹 포함 범위 오류 시 웹 검색 설정 열기 버튼과 수집 근거 작성 버튼을 함께 노출한다', () => {
			const controller = createMockController();
			const onOpenWebSettings = vi.fn();

			patchResearchState({
				phase: 'error',
				scope: 'vault-web',
				errorMessage: 'Failed to connect to the web search provider: HTTP 401',
				evidence: [
					{
						id: 'E1',
						sourceType: 'vault',
						title: 'Vault Note',
						path: 'Vault Note.md',
						content: 'content',
						snippet: 'content',
						extractStatus: 'full',
						subQuestionIds: ['q1'],
						selected: true,
					},
				],
			});

			mounted = mount(ResearchErrorPane, {
				target: container,
				props: {
					controller,
					onOpenWebSettings,
				},
			});
			flushSync();

			const buttons = Array.from(container.querySelectorAll<HTMLButtonElement>('.lumina-error-recovery-actions button'));
			const webSettingsBtn = buttons.find((b) =>
				b.textContent?.includes(t('deepResearch.webStatus.openWebSettingsBtn')),
			);
			expect(webSettingsBtn).toBeDefined();
			webSettingsBtn?.click();
			expect(onOpenWebSettings).toHaveBeenCalledTimes(1);

			// 첫 버튼은 수집된 근거로 지금 작성(볼트만 진행) CTA
			buttons[0].click();
			expect(controller.resynthesizeSelected).toHaveBeenCalledTimes(1);

			// 볼트/웹 출처 구성 칩과 웹 0건 강조가 표시되어야 함
			const chips = container.querySelectorAll('.lumina-evidence-breakdown-chip');
			expect(chips).toHaveLength(2);
			expect(chips[0].textContent?.trim()).toBe(t('deepResearch.evidence.tabVault', { count: 1 }));
			expect(chips[1].textContent?.trim()).toBe(t('deepResearch.evidence.tabWeb', { count: 0 }));
			expect(chips[1].classList.contains('is-zero-web')).toBe(true);
		});

		it('플랜 검토 화면의 기존 수집 자료 배너도 볼트/웹 출처 구성과 웹 0건 강조를 표시한다', () => {
			const plugin = createMockPlugin();
			const controller = createMockController();

			patchResearchState({
				phase: 'plan-review',
				scope: 'vault-web',
				topic: '기존 자료 내역 표시',
				plan: {
					topic: '기존 자료 내역 표시',
					rationale: '',
					subQuestions: [{ id: 'q1', question: 'Q1', vaultQuery: 'q1', webQuery: 'q1', enabled: true }],
					estimatedLlmCalls: 2,
					estimatedWebCalls: 0,
					totalPreflightVaultHits: 2,
				},
				evidence: [
					{
						id: 'E1',
						sourceType: 'vault',
						title: 'Note 1',
						path: 'Note 1.md',
						content: 'body',
						snippet: 'body',
						extractStatus: 'full',
						subQuestionIds: ['q1'],
						selected: true,
					},
					{
						id: 'E2',
						sourceType: 'vault',
						title: 'Note 2',
						path: 'Note 2.md',
						content: 'body2',
						snippet: 'body2',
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

			const chips = container.querySelectorAll('.lumina-saved-evidence-banner .lumina-evidence-breakdown-chip');
			expect(chips).toHaveLength(2);
			expect(chips[0].textContent?.trim()).toBe(t('deepResearch.evidence.tabVault', { count: 2 }));
			expect(chips[1].textContent?.trim()).toBe(t('deepResearch.evidence.tabWeb', { count: 0 }));
			expect(chips[1].classList.contains('is-zero-web')).toBe(true);
		});

		it('주제 미입력 시 플랜 만들기 버튼은 aria-disabled로 표시되고, 클릭 시 입력칸 포커스·인라인 안내를 노출한 뒤 입력 시 해제한다', () => {
			const plugin = createMockPlugin();
			const controller = createMockController();

			patchResearchState({
				phase: 'idle',
				topic: '   ',
				scope: 'vault',
			});

			mounted = mount(ResearchStartPane, {
				target: container,
				props: {
					plugin,
					controller,
					onPickFolder: vi.fn(),
					onOpenWebSettings: vi.fn(),
				},
			});
			flushSync();

			const startCta = container.querySelector<HTMLButtonElement>('.lumina-start-cta');
			const textarea = container.querySelector<HTMLTextAreaElement>('.lumina-research-topic-input');
			expect(startCta).not.toBeNull();
			expect(textarea).not.toBeNull();
			expect(startCta?.disabled).toBe(false);
			expect(startCta?.getAttribute('aria-disabled')).toBe('true');
			expect(startCta?.getAttribute('title')).toBe(t('deepResearch.start.topicRequiredHint'));
			expect(container.querySelector('.lumina-topic-required-hint')).toBeNull();

			// 미입력 상태에서 클릭 시 플랜 생성 대신 입력칸 포커스 + 인라인 안내 노출
			startCta?.click();
			flushSync();
			expect(controller.startPlanning).not.toHaveBeenCalled();
			expect(document.activeElement).toBe(textarea);
			expect(textarea?.classList.contains('is-required-error')).toBe(true);
			expect(container.querySelector('.lumina-topic-required-hint[role="alert"]')?.textContent?.trim()).toBe(
				t('deepResearch.start.topicRequiredHint'),
			);

			// 주제를 입력하면 인라인 안내와 aria-disabled가 자동 해제됨
			patchResearchState({ topic: 'RAG 아키텍처 정리' });
			flushSync();
			expect(container.querySelector('.lumina-topic-required-hint')).toBeNull();
			expect(textarea?.classList.contains('is-required-error')).toBe(false);
			expect(startCta?.getAttribute('aria-disabled')).toBeNull();
		});
	});
});
