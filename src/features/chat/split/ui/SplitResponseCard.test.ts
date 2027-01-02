import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';
import type { App } from 'obsidian';
import { tStore } from '../../../../shared/locales/index';
import type { SplitSlotResponse } from '../../../../shared/types/splitChat.types';
import * as clipboardUtils from '../../../../shared/utils/clipboardUtils';
import * as messageActions from '../../ui/utils/messageActions';
import SplitResponseCard from './SplitResponseCard.svelte';

vi.mock('../../../../shared/utils/markdownRendererHelper', () => ({
	renderMessageContent: vi.fn((el: HTMLElement, _comp: unknown, _app: unknown, content: string) => {
		el.textContent = content;
	}),
}));

vi.mock('../../../../shared/utils/clipboardUtils', () => ({
	copyToClipboard: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('../../ui/utils/messageActions', () => ({
	insertToNote: vi.fn(),
	openSaveAsNoteModal: vi.fn(),
}));

function createResponse(overrides?: Partial<SplitSlotResponse>): SplitSlotResponse {
	return {
		slotId: 'slot-1',
		providerId: 'openai',
		modelId: 'gpt-4o-secret',
		status: 'done',
		content: '테스트 응답 본문',
		metrics: {
			startedAt: 1000,
			finishedAt: 2500,
			durationMs: 1500,
			ttftMs: 250,
			tokensPerSecond: 42.3,
		},
		tokenUsage: {
			inputTokens: 50,
			outputTokens: 100,
			totalTokens: 150,
		},
		...overrides,
	};
}

describe('SplitResponseCard', () => {
	let container: HTMLDivElement;
	let instance: Record<string, unknown> | null = null;

	beforeEach(() => {
		vi.clearAllMocks();
		container = document.createElement('div');
		document.body.appendChild(container);
	});

	afterEach(() => {
		vi.useRealTimers();
		if (instance) {
			void unmount(instance);
			instance = null;
		}
		container.remove();
	});

	function mountCard(overrides: Partial<Parameters<typeof SplitResponseCard>[1]> = {}) {
		const callbacks = {
			onStop: vi.fn(),
			onRetry: vi.fn(),
			onPickWinner: vi.fn(),
			onContinueInChat: vi.fn(),
			onExpand: vi.fn(),
		};
		instance = mount(SplitResponseCard, {
			target: container,
			props: {
				response: createResponse(),
				slotLabel: 'A',
				maskedLabel: 'M1',
				isMasked: false,
				isPro: true,
				isRetryLocked: false,
				isWinner: false,
				isFastest: false,
				app: {} as App,
				tStore,
				...callbacks,
				...overrides,
			},
		});
		flushSync();
		return callbacks;
	}

	it('waiting 상태에서는 대기 스피너를 표시하고 푸터를 숨기며 중지 버튼으로 onStop을 호출한다', () => {
		const { onStop } = mountCard({
			response: createResponse({ status: 'waiting', content: '' }),
		});

		expect(container.querySelector('.lumina-split-card__waiting')).not.toBeNull();
		expect(container.querySelector('.lumina-split-card__footer')).toBeNull();

		const stopBtn = container.querySelector<HTMLButtonElement>('.lumina-split-card__stop-btn');
		expect(stopBtn).not.toBeNull();
		stopBtn?.click();
		expect(onStop).toHaveBeenCalledTimes(1);
	});

	it('streaming 상태에서는 실시간 경과 시간을 갱신하고 언마운트 시 타이머를 정리한다', () => {
		vi.useFakeTimers();
		vi.setSystemTime(new Date(10_000));
		const clearIntervalSpy = vi.spyOn(window, 'clearInterval');

		mountCard({
			response: createResponse({
				status: 'streaming',
				content: '스트리밍 중...',
				metrics: { startedAt: 9_500 },
			}),
		});

		expect(container.querySelector('.lumina-split-card__footer')).toBeNull();
		expect(container.querySelector('.lumina-split-card__live-time')?.textContent?.trim()).toBe('0.5s');

		vi.advanceTimersByTime(1_000);
		flushSync();
		expect(container.querySelector('.lumina-split-card__live-time')?.textContent?.trim()).toBe('1.5s');

		void unmount(instance!);
		instance = null;
		expect(clearIntervalSpy).toHaveBeenCalled();
	});

	it('done 상태에서 메트릭·최고 속도·승자 배지와 모든 액션 버튼을 정상 동작시킨다', async () => {
		const callbacks = mountCard({ isWinner: true, isFastest: true });

		const card = container.querySelector('.lumina-split-card');
		expect(card?.classList.contains('is-winner')).toBe(true);
		expect(container.querySelector('.lumina-split-card__winner-pill')).not.toBeNull();
		expect(container.querySelector('.lumina-split-card__fastest')).not.toBeNull();
		expect(container.querySelector('.lumina-split-card__metrics')?.textContent).toContain('1.50');
		expect(container.querySelector('.lumina-split-card__metrics')?.textContent).toContain('150');

		// 승자 선택 버튼
		const pickBtn = container.querySelector<HTMLButtonElement>('.lumina-split-card__pick-btn');
		pickBtn?.click();
		expect(callbacks.onPickWinner).toHaveBeenCalledTimes(1);

		// 액션 버튼들: copy, save, retry, continueInChat, expand
		const actionBtns = container.querySelectorAll<HTMLButtonElement>('.lumina-split-card__action-btn');
		expect(actionBtns).toHaveLength(5);

		actionBtns[0].click();
		expect(clipboardUtils.copyToClipboard).toHaveBeenCalledWith('테스트 응답 본문', expect.any(String));

		actionBtns[1].click();
		expect(messageActions.openSaveAsNoteModal).toHaveBeenCalledWith(expect.anything(), '테스트 응답 본문');

		actionBtns[2].click();
		expect(callbacks.onRetry).toHaveBeenCalledTimes(1);

		actionBtns[3].click();
		expect(callbacks.onContinueInChat).toHaveBeenCalledTimes(1);

		actionBtns[4].click();
		expect(callbacks.onExpand).toHaveBeenCalledTimes(1);
	});

	it('블라인드 마스킹 시 실제 모델명을 숨기고 승자 선택 및 채팅 이어하기 버튼을 숨긴다', () => {
		mountCard({ isMasked: true, maskedLabel: 'B' });

		expect(container.textContent).not.toContain('gpt-4o-secret');
		expect(container.querySelector('.lumina-split-card__badge')?.textContent?.trim()).toBe('B');
		expect(container.querySelector('.lumina-split-card__pick-btn')).toBeNull();
		// copy, save, retry, expand 4개만 노출
		expect(container.querySelectorAll('.lumina-split-card__action-btn')).toHaveLength(4);
	});

	it('Free 티어(isPro=false)에서는 승자 선택 버튼을 숨긴다', () => {
		mountCard({ isPro: false });
		expect(container.querySelector('.lumina-split-card__pick-btn')).toBeNull();
	});

	it('error 상태에서 오류 문구와 잠금 재시도 표시를 렌더링하고 onRetry를 호출한다', () => {
		const { onRetry } = mountCard({
			response: createResponse({
				status: 'error',
				content: '',
				errorMessage: 'API quota exceeded',
			}),
			isRetryLocked: true,
		});

		expect(container.querySelector('.lumina-split-card')?.classList.contains('is-error')).toBe(true);
		expect(container.querySelector('.lumina-split-card__error-text')?.textContent).toContain('API quota exceeded');

		const retryBtn = container.querySelector<HTMLButtonElement>('.lumina-split-card__retry-inline');
		expect(retryBtn?.classList.contains('is-locked')).toBe(true);
		expect(retryBtn?.textContent).toContain('🔒');
		retryBtn?.click();
		expect(onRetry).toHaveBeenCalledTimes(1);
	});

	it('aborted 상태에서 본문이 비어 있으면 중단 배지와 빈 중단 안내를 표시한다', () => {
		mountCard({ response: createResponse({ status: 'aborted', content: '' }) });

		expect(container.querySelector('.lumina-split-card__aborted-pill')).not.toBeNull();
		expect(container.querySelector('.lumina-split-card__empty-aborted')).not.toBeNull();
	});

	it('응답 본문의 <think> 블록을 분리 렌더링하고 표시 본문에서는 제거한다', () => {
		mountCard({
			response: createResponse({
				content: '<think>내부 추론 과정</think>최종 답변입니다',
			}),
		});

		expect(container.querySelector('.lumina-message__think-block')).not.toBeNull();
		expect(container.querySelector('.lumina-split-card__content')?.textContent).toBe('최종 답변입니다');
	});
});
