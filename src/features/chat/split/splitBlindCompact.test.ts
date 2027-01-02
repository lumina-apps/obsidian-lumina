/**
 * splitBlindCompact.test.ts
 *
 * 컴팩트/모바일 화면의 Split Chat 블라인드 아레나에서
 * 턴별 익명 전환 탭(Model A/B...) 렌더링, 익명성 유지, 카드 전환,
 * 그리고 혼합 상태(공개된 이전 턴 + 미공개 후속 턴)의 인라인 슬롯 탭을 검증합니다.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';
import type { App } from 'obsidian';
import { tStore } from '../../../shared/locales/index';
import type { SplitSlotConfig, SplitTurn } from '../../../shared/types/splitChat.types';
import SplitTurnRow from './ui/SplitTurnRow.svelte';

vi.mock('../../../shared/utils/markdownRendererHelper', () => ({
	renderMessageContent: vi.fn((el: HTMLElement, _comp: unknown, _app: unknown, content: string) => {
		el.textContent = content;
	}),
}));

describe('SplitTurnRow - 컴팩트 블라인드 전환 탭', () => {
	let container: HTMLDivElement;
	let mounted: Record<string, unknown> | null = null;

	const slots: SplitSlotConfig[] = [
		{ slotId: 'slot-1', label: 'A', providerId: 'openai', modelId: 'gpt-secret-one' },
		{ slotId: 'slot-2', label: 'B', providerId: 'anthropic', modelId: 'claude-secret-two' },
	];

	function createTurn(overrides?: Partial<SplitTurn>): SplitTurn {
		return {
			id: 'turn-1',
			userMessage: {
				id: 'msg-1',
				role: 'user',
				content: '두 모델을 비교해 주세요',
				timestamp: Date.now(),
				isStreaming: false,
			},
			ragStep: null,
			isRevealed: false,
			blindOrder: ['slot-2', 'slot-1'],
			responses: {
				'slot-1': {
					slotId: 'slot-1',
					providerId: 'openai',
					modelId: 'gpt-secret-one',
					status: 'done',
					content: '첫 번째 슬롯 응답 본문',
					metrics: { startedAt: 1000, finishedAt: 2000, durationMs: 1000 },
				},
				'slot-2': {
					slotId: 'slot-2',
					providerId: 'anthropic',
					modelId: 'claude-secret-two',
					status: 'done',
					content: '두 번째 슬롯 응답 본문',
					metrics: { startedAt: 1000, finishedAt: 1800, durationMs: 800 },
				},
			},
			...overrides,
		};
	}

	beforeEach(() => {
		container = document.createElement('div');
		document.body.appendChild(container);
	});

	afterEach(() => {
		if (mounted) {
			void unmount(mounted);
			mounted = null;
		}
		container.remove();
		vi.clearAllMocks();
	});

	it('미공개 블라인드 턴은 전역 activeMobileSlotId와 무관하게 blindOrder[0]을 Model A로 먼저 표시하고 탭 클릭으로 전환한다', () => {
		const turn = createTurn({ isRevealed: false, blindOrder: ['slot-2', 'slot-1'] });
		mounted = mount(SplitTurnRow, {
			target: container,
			props: {
				turn,
				slots,
				mode: 'blind',
				isPro: true,
				isCompact: true,
				activeMobileSlotId: 'slot-1',
				showInlineSlotTabs: true,
				app: {} as App,
				tStore,
				onEditTurn: vi.fn(),
				onStopSlot: vi.fn(),
				onRetrySlot: vi.fn(),
				onVoteWinner: vi.fn(),
				onRevealTurn: vi.fn(),
				onContinueInChat: vi.fn(),
				onExpandResponse: vi.fn(),
			},
		});
		flushSync();

		const tabs = container.querySelectorAll<HTMLButtonElement>('.lumina-split-turn__blind-tab');
		expect(tabs.length).toBe(2);
		expect(tabs[0].textContent).toContain('A');
		expect(tabs[1].textContent).toContain('B');
		expect(tabs[0].getAttribute('aria-selected')).toBe('true');

		// 실제 모델명이 탭이나 카드에 노출되면 안 됨
		expect(container.textContent).not.toContain('gpt-secret-one');
		expect(container.textContent).not.toContain('claude-secret-two');

		// blindOrder[0]인 slot-2의 본문이 먼저 표시됨
		expect(container.textContent).toContain('두 번째 슬롯 응답 본문');
		expect(container.textContent).not.toContain('첫 번째 슬롯 응답 본문');

		// 두 번째 탭(Model B) 클릭 시 slot-1 본문으로 전환됨
		tabs[1].click();
		flushSync();

		expect(tabs[1].getAttribute('aria-selected')).toBe('true');
		expect(container.textContent).toContain('첫 번째 슬롯 응답 본문');
		expect(container.textContent).not.toContain('두 번째 슬롯 응답 본문');
	});

	it('혼합 상태(showInlineSlotTabs=true)에서 이미 공개된 턴은 실제 모델명 탭을 표시하고 onSelectMobileSlot을 호출한다', () => {
		const onSelectMobileSlot = vi.fn();
		const turn = createTurn({ isRevealed: true });
		mounted = mount(SplitTurnRow, {
			target: container,
			props: {
				turn,
				slots,
				mode: 'blind',
				isPro: true,
				isCompact: true,
				activeMobileSlotId: 'slot-1',
				showInlineSlotTabs: true,
				app: {} as App,
				tStore,
				onEditTurn: vi.fn(),
				onStopSlot: vi.fn(),
				onRetrySlot: vi.fn(),
				onVoteWinner: vi.fn(),
				onRevealTurn: vi.fn(),
				onContinueInChat: vi.fn(),
				onExpandResponse: vi.fn(),
				onSelectMobileSlot,
			},
		});
		flushSync();

		const tabs = container.querySelectorAll<HTMLButtonElement>('.lumina-split-turn__blind-tab');
		expect(tabs.length).toBe(2);
		expect(tabs[0].textContent).toContain('gpt-secret-one');
		expect(tabs[1].textContent).toContain('claude-secret-two');

		tabs[1].click();
		flushSync();

		expect(onSelectMobileSlot).toHaveBeenCalledTimes(1);
		expect(onSelectMobileSlot).toHaveBeenCalledWith('slot-2');
	});
});
