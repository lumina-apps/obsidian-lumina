/**
 * lineDiff.ts
 *
 * 마크다운 텍스트를 줄 단위로 비교해 Diff 라인 배열을 생성하는 공용 유틸리티.
 */

import { diffLines } from 'diff';
import type { BatchDiffLine } from '../types/batch.types';

/**
 * 변경 전/후 마크다운 텍스트를 줄 단위로 비교해 Diff 라인 배열을 생성합니다.
 */
export function computeLineDiff(beforeText: string, afterText: string): BatchDiffLine[] {
	const changes = diffLines(beforeText, afterText);
	const result: BatchDiffLine[] = [];

	for (const part of changes) {
		const normalized = part.value.replace(/\r\n/g, '\n');
		const lines = normalized.split('\n');
		// diffLines가 끝에 붙이는 마지막 빈 요소 제거
		if (lines.length > 0 && lines[lines.length - 1] === '') {
			lines.pop();
		}
		const type: BatchDiffLine['type'] = part.added
			? 'added'
			: part.removed
				? 'removed'
				: 'same';

		for (const line of lines) {
			result.push({ type, text: line });
		}
	}

	return result;
}
