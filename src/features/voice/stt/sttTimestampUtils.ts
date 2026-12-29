/**
 * sttTimestampUtils.ts
 *
 * STT 엔진(Local Whisper / OpenAI·Groq / Gemini)의 원시 세그먼트 타임스탬프를
 * 안전하게 파싱하고, 누락(null)·0 리셋·역행으로 마지막 타임스탬프가 00:00으로
 * 튀는 현상을 방지하도록 단조 증가 정규화합니다.
 */

import type { TranscriptSegment } from '../../../shared/types/voice.types';

/** STT 엔진이 반환하는 정규화 전 세그먼트 입력 */
export interface RawTranscriptSegmentInput {
	startSec?: number | string | null;
	endSec?: number | string | null;
	text?: string | null;
}

/**
 * 숫자 또는 시간 문자열("MM:SS", "HH:MM:SS", "12.5")을 0 이상의 초 단위 숫자로 파싱합니다.
 * 유효하지 않거나 누락된 경우 null을 반환합니다.
 */
export function parseSttTimestampSec(value: number | string | null | undefined): number | null {
	if (typeof value === 'number') {
		return Number.isFinite(value) && value >= 0 ? value : null;
	}
	if (typeof value !== 'string') {
		return null;
	}
	const trimmed = value.trim();
	if (!trimmed) {
		return null;
	}

	// "MM:SS" 또는 "HH:MM:SS(.ms)" 형식 지원 (일부 LLM/Gemini JSON 응답 대응)
	const colonMatch = trimmed.match(/^(\d+):(\d{1,2})(?::(\d{1,2}(?:\.\d+)?))?$/);
	if (colonMatch) {
		if (colonMatch[3] !== undefined) {
			const hrs = Number(colonMatch[1]);
			const mins = Number(colonMatch[2]);
			const secs = Number(colonMatch[3]);
			const total = hrs * 3600 + mins * 60 + secs;
			return Number.isFinite(total) && total >= 0 ? total : null;
		}
		const mins = Number(colonMatch[1]);
		const secs = Number(colonMatch[2]);
		const total = mins * 60 + secs;
		return Number.isFinite(total) && total >= 0 ? total : null;
	}

	const parsed = Number(trimmed);
	return Number.isFinite(parsed) && parsed >= 0 ? parsed : null;
}

/**
 * 원시 STT 세그먼트 목록에 오프셋을 적용하고 타임스탬프 누락·0 리셋·역행을 보정합니다.
 *
 * - 첫 세그먼트의 시작 시각이 누락되면 `offsetSec`을 사용합니다.
 * - 후속 세그먼트의 시작 시각이 `null`/`NaN`이거나, 이전 세그먼트 시작 시각보다 역행하거나,
 *   이미 오디오가 진행된 뒤 `0`으로 리셋된 경우 직전 세그먼트 종료 시각(`lastValidEndSec`)으로 보정합니다.
 * - 정상적인 소폭 겹침(예: `[0, 5.2]` 다음 `[5.0, 9.0]`)은 원래 타임스탬프를 보존합니다.
 */
export function normalizeTranscriptSegments(
	rawSegments: readonly RawTranscriptSegmentInput[],
	offsetSec: number = 0,
): TranscriptSegment[] {
	const safeOffset = Number.isFinite(offsetSec) && offsetSec > 0 ? offsetSec : 0;
	const segments: TranscriptSegment[] = [];

	let hasPrev = false;
	let lastValidStartSec = safeOffset;
	let lastValidEndSec = safeOffset;

	for (const raw of rawSegments) {
		const text = (raw.text ?? '').trim();
		if (!text) continue;

		const parsedStart = parseSttTimestampSec(raw.startSec);
		const parsedEnd = parseSttTimestampSec(raw.endSec);

		let startSec: number;
		if (!hasPrev) {
			startSec = parsedStart !== null ? parsedStart + safeOffset : safeOffset;
		} else if (parsedStart === null) {
			startSec = lastValidEndSec;
		} else {
			const candidateStart = parsedStart + safeOffset;
			const isResetToZeroAfterProgress = parsedStart === 0 && lastValidEndSec > safeOffset;
			if (candidateStart < lastValidStartSec || isResetToZeroAfterProgress) {
				startSec = lastValidEndSec;
			} else {
				startSec = candidateStart;
			}
		}

		const candidateEnd = parsedEnd !== null ? parsedEnd + safeOffset : startSec;
		const endSec = Math.max(startSec, candidateEnd);

		segments.push({ startSec, endSec, text });
		hasPrev = true;
		lastValidStartSec = startSec;
		lastValidEndSec = Math.max(lastValidEndSec, endSec);
	}

	return segments;
}
