/**
 * repetitionGuard.ts
 *
 * 로컬/추론 LLM 응답에서 동일 단어·구절이 끊김 없이 연속 반복되는
 * 퇴화 루프(Repetition Degeneration Loop)를 결정론적으로 감지하는 가드 유틸리티입니다.
 * 정상 마크다운(구분선·표·들여쓰기·숫자열 등)에서의 오탐을 막기 위해
 * 유니코드 문자(`\p{L}`)를 포함한 보수적 임계치만 적용합니다.
 */

import { t } from '../../shared/locales/helpers';

/** 검사 대상 꼬리 문자열 최대 길이 */
const TAIL_WINDOW_CHARS = 800;

/** 검사할 반복 단위 최소/최대 길이 */
const MIN_UNIT_LEN = 2;
const MAX_UNIT_LEN = 120;

/** 감지를 시작할 최소 누적 문자열 길이 */
const MIN_TAIL_CHARS = 126;

/** 유니코드 문자(영문·한글·한자·일어 등) 포함 여부 판별 */
const HAS_LETTER_RE = /\p{L}/u;

/** 반복 루프 감지 결과 */
export interface RepetitionLoopMatch {
	/** 감지된 반복 단위 문자열 */
	unit: string;
	/** 연속 반복 횟수 */
	repeatCount: number;
	/** 연속 반복된 총 문자 수 */
	totalChars: number;
}

/**
 * 반복 단위 길이에 따른 보수적 최소 반복 횟수와 최소 총 문자 수를 반환합니다.
 * - 짧은 단어/토큰(2~12자): 14회 이상 & 총 126자 이상 (예: `formation` × 14 = 126자)
 * - 중간 구절(13~40자): 8회 이상 & 총 160자 이상
 * - 긴 문장(41~120자): 5회 이상 & 총 220자 이상
 */
function getThresholds(unitLen: number): { minCount: number; minTotalChars: number } {
	if (unitLen <= 12) {
		return { minCount: 14, minTotalChars: 126 };
	}
	if (unitLen <= 40) {
		return { minCount: 8, minTotalChars: 160 };
	}
	return { minCount: 5, minTotalChars: 220 };
}

/**
 * 누적 출력 텍스트의 말미에서 비정상적인 연속 반복 루프를 감지합니다.
 * 정상 텍스트나 기호·공백·숫자만의 반복에서는 `null`을 반환합니다.
 */
export function detectRepetitionLoop(text: string): RepetitionLoopMatch | null {
	if (text.length < MIN_TAIL_CHARS) return null;

	const tail = text.length > TAIL_WINDOW_CHARS ? text.slice(-TAIL_WINDOW_CHARS) : text;
	const len = tail.length;
	const lastChar = tail.charCodeAt(len - 1);

	for (let p = MIN_UNIT_LEN; p <= MAX_UNIT_LEN; p++) {
		const { minCount, minTotalChars } = getThresholds(p);
		const requiredChars = Math.max(minTotalChars, p * minCount);
		if (len < requiredChars) continue;

		// O(1) 빠른 스킵: 직전 주기의 마지막 문자가 다르면 주기 p 반복 불가
		if (tail.charCodeAt(len - 1 - p) !== lastChar) continue;

		let matchedChars = p;
		let idx = len - 1 - p;
		while (idx >= 0 && tail.charCodeAt(idx) === tail.charCodeAt(idx + p)) {
			matchedChars++;
			idx--;
		}

		if (matchedChars < requiredChars) continue;

		const unit = tail.slice(len - p);
		if (!HAS_LETTER_RE.test(unit)) continue;

		const repeatCount = Math.floor(matchedChars / p);
		if (repeatCount >= minCount) {
			return {
				unit,
				repeatCount,
				totalChars: repeatCount * p,
			};
		}
	}

	return null;
}

/**
 * 모델 출력에서 비정상적인 반복 루프가 감지되어 생성을 조기 중단했을 때 발생하는 오류입니다.
 */
export class RepetitionLoopError extends Error {
	readonly unit: string;
	readonly repeatCount: number;
	readonly totalChars: number;

	constructor(match: RepetitionLoopMatch, message?: string) {
		super(message ?? t('errors.llm.repetitionLoop'));
		this.name = 'RepetitionLoopError';
		this.unit = match.unit;
		this.repeatCount = match.repeatCount;
		this.totalChars = match.totalChars;
	}
}

/** 주어진 예외가 `RepetitionLoopError`인지 판별합니다. */
export function isRepetitionLoopError(err: unknown): err is RepetitionLoopError {
	return (
		err instanceof RepetitionLoopError ||
		(err instanceof Error && err.name === 'RepetitionLoopError')
	);
}
