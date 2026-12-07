/**
 * splitTurnProjection — Split/Arena 턴 투영 및 블라인드 셔플 순수 유틸리티
 */

import type { UIChatMessage } from '../../../shared/types/chat.types';
import type {
	SplitContextMode,
	SplitSlotResponse,
	SplitTurn,
} from '../../../shared/types/splitChat.types';

/**
 * 슬롯 ID 배열을 Fisher-Yates 알고리즘으로 무작위 셔플합니다.
 */
export function shuffleSlotIds(slotIds: readonly string[]): string[] {
	const arr = [...slotIds];
	for (let i = arr.length - 1; i > 0; i--) {
		const j = Math.floor(Math.random() * (i + 1));
		[arr[i], arr[j]] = [arr[j], arr[i]];
	}
	return arr;
}

/**
 * 특정 슬롯의 멀티턴 대화 이력을 UIChatMessage 배열로 구성합니다.
 * - independent: 해당 슬롯의 이전 응답만 이어서 사용
 * - winner: 이전 라운드에서 채택된 우승 답변을 공통 맥락으로 사용 (미채택 시 해당 슬롯 응답 폴백)
 */
export function buildSlotHistory(
	turns: readonly SplitTurn[],
	slotId: string,
	contextMode: SplitContextMode,
	forceSlotIdOnLastTurn: boolean = false,
): UIChatMessage[] {
	const history: UIChatMessage[] = [];
	const lastIdx = turns.length - 1;

	turns.forEach((turn, idx) => {
		history.push(turn.userMessage);

		const useWinner =
			contextMode === 'winner' &&
			!(forceSlotIdOnLastTurn && idx === lastIdx) &&
			turn.winnerSlotId &&
			turn.winnerSlotId !== 'tie' &&
			turn.winnerSlotId !== 'both_bad';

		let chosenResp: SplitSlotResponse | undefined = useWinner
			? turn.responses[turn.winnerSlotId as string]
			: turn.responses[slotId];

		if (
			useWinner &&
			(!chosenResp || chosenResp.status === 'error' || !chosenResp.content.trim())
		) {
			chosenResp = turn.responses[slotId];
		}

		if (chosenResp && chosenResp.status !== 'error' && chosenResp.content.trim()) {
			history.push({
				id: `${turn.id}-${chosenResp.slotId}`,
				role: 'assistant',
				content: chosenResp.content,
				thinking: chosenResp.thinking,
				ragSources: turn.ragSources,
				isStreaming: false,
				timestamp: chosenResp.metrics.finishedAt ?? turn.userMessage.timestamp,
				model: chosenResp.modelId,
				tokenUsage: chosenResp.tokenUsage,
			});
		}
	});

	return history;
}
