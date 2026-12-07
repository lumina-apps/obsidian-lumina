import { describe, it, expect } from 'vitest';
import { buildSlotHistory, shuffleSlotIds } from './splitTurnProjection';
import type { SplitTurn } from '../../../shared/types/splitChat.types';

function makeTurn(
	id: string,
	userText: string,
	responses: SplitTurn['responses'],
	winnerSlotId?: SplitTurn['winnerSlotId'],
): SplitTurn {
	return {
		id,
		userMessage: {
			id: `u-${id}`,
			role: 'user',
			content: userText,
			isStreaming: false,
			timestamp: 1000,
		},
		ragStep: null,
		responses,
		isRevealed: true,
		...(winnerSlotId ? { winnerSlotId } : {}),
	};
}

describe('splitTurnProjection', () => {
	it('shuffleSlotIds()는 원본 배열을 변경하지 않고 동일한 원소 집합을 반환한다', () => {
		const original = ['s1', 's2', 's3', 's4'];
		const shuffled = shuffleSlotIds(original);

		expect(original).toEqual(['s1', 's2', 's3', 's4']);
		expect(shuffled).not.toBe(original);
		expect([...shuffled].sort()).toEqual([...original].sort());
	});

	it('buildSlotHistory()는 independent 모드에서 지정 슬롯의 유효 응답만 포함한다', () => {
		const turns: SplitTurn[] = [
			makeTurn('t1', 'Q1', {
				s1: {
					slotId: 's1',
					providerId: 'p1',
					modelId: 'm1',
					status: 'done',
					content: 'A1-s1',
					metrics: { startedAt: 1000, finishedAt: 1100 },
				},
				s2: {
					slotId: 's2',
					providerId: 'p2',
					modelId: 'm2',
					status: 'done',
					content: 'A1-s2',
					metrics: { startedAt: 1000, finishedAt: 1200 },
				},
			}, 's2'),
			makeTurn('t2', 'Q2', {
				s1: {
					slotId: 's1',
					providerId: 'p1',
					modelId: 'm1',
					status: 'error',
					content: 'fail',
					metrics: { startedAt: 2000 },
				},
			}),
		];

		const history = buildSlotHistory(turns, 's1', 'independent');
		expect(history.map((m) => m.content)).toEqual(['Q1', 'A1-s1', 'Q2']);
	});

	it('buildSlotHistory()는 winner 모드에서 tie/both_bad 또는 에러/공백 우승 응답 시 해당 슬롯 응답으로 폴백한다', () => {
		const turns: SplitTurn[] = [
			makeTurn('t1', 'Q1', {
				s1: {
					slotId: 's1',
					providerId: 'p1',
					modelId: 'm1',
					status: 'done',
					content: 's1-resp-1',
					metrics: { startedAt: 1000 },
				},
				s2: {
					slotId: 's2',
					providerId: 'p2',
					modelId: 'm2',
					status: 'done',
					content: 's2-winner-1',
					metrics: { startedAt: 1000 },
				},
			}, 's2'),
			makeTurn('t2', 'Q2', {
				s1: {
					slotId: 's1',
					providerId: 'p1',
					modelId: 'm1',
					status: 'done',
					content: 's1-tie-fallback',
					metrics: { startedAt: 2000 },
				},
				s2: {
					slotId: 's2',
					providerId: 'p2',
					modelId: 'm2',
					status: 'done',
					content: 's2-tie',
					metrics: { startedAt: 2000 },
				},
			}, 'tie'),
			makeTurn('t3', 'Q3', {
				s1: {
					slotId: 's1',
					providerId: 'p1',
					modelId: 'm1',
					status: 'done',
					content: 's1-error-fallback',
					metrics: { startedAt: 3000 },
				},
				s2: {
					slotId: 's2',
					providerId: 'p2',
					modelId: 'm2',
					status: 'done',
					content: '   ',
					metrics: { startedAt: 3000 },
				},
			}, 's2'),
			makeTurn('t4', 'Q4', {
				s1: {
					slotId: 's1',
					providerId: 'p1',
					modelId: 'm1',
					status: 'done',
					content: 's1-both-bad-fallback',
					metrics: { startedAt: 4000 },
				},
			}, 'both_bad'),
		];

		const history = buildSlotHistory(turns, 's1', 'winner');
		expect(history.map((m) => m.content)).toEqual([
			'Q1',
			's2-winner-1',
			'Q2',
			's1-tie-fallback',
			'Q3',
			's1-error-fallback',
			'Q4',
			's1-both-bad-fallback',
		]);
	});

	it('forceSlotIdOnLastTurn이 true면 마지막 턴은 우승 슬롯과 무관하게 지정 슬롯 응답을 사용한다', () => {
		const turns: SplitTurn[] = [
			makeTurn('t1', 'Q1', {
				s1: {
					slotId: 's1',
					providerId: 'p1',
					modelId: 'm1',
					status: 'done',
					content: 's1-first',
					metrics: { startedAt: 1000 },
				},
				s2: {
					slotId: 's2',
					providerId: 'p2',
					modelId: 'm2',
					status: 'done',
					content: 's2-first-win',
					metrics: { startedAt: 1000 },
				},
			}, 's2'),
			makeTurn('t2', 'Q2', {
				s1: {
					slotId: 's1',
					providerId: 'p1',
					modelId: 'm1',
					status: 'done',
					content: 's1-last',
					metrics: { startedAt: 2000 },
				},
				s2: {
					slotId: 's2',
					providerId: 'p2',
					modelId: 'm2',
					status: 'done',
					content: 's2-last-win',
					metrics: { startedAt: 2000 },
				},
			}, 's2'),
		];

		const history = buildSlotHistory(turns, 's1', 'winner', true);
		expect(history.map((m) => m.content)).toEqual(['Q1', 's2-first-win', 'Q2', 's1-last']);
	});
});
