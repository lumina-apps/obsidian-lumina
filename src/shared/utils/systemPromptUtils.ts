/**
 * 시스템 프롬프트 내 동적 섹션(`<context>`, `[이전 대화 요약]`) 직전에
 * 정적/반정적 지침 블록을 결정적 위치에 삽입하는 공용 유틸리티입니다.
 */

import type { ChatMessage } from '../types/llm.types';

/** 시스템 프롬프트 내 첨부 컨텍스트 블록 시작 마커 */
export const SYSTEM_CONTEXT_MARKER = '<context>\n';
/** 시스템 프롬프트 내 세션 요약 블록 시작 마커 */
export const SYSTEM_SUMMARY_MARKER = '[이전 대화 요약]\n';

/** 시스템 프롬프트 문자열 내 동적 섹션 시작 인덱스를 반환합니다(없으면 -1). */
export function findSystemDynamicSectionIndex(systemContent: string): number {
	const contextIdx = systemContent.indexOf(SYSTEM_CONTEXT_MARKER);
	const summaryIdx = systemContent.indexOf(SYSTEM_SUMMARY_MARKER);
	const candidates = [contextIdx, summaryIdx].filter((idx) => idx >= 0);
	return candidates.length === 0 ? -1 : Math.min(...candidates);
}

/**
 * 시스템 프롬프트 문자열 내 동적 섹션 직전에 블록을 삽입합니다.
 * - `append-paragraph` (기본): 마커가 없을 때 빈 줄(`\n\n`)로 단락을 분리해 덧붙입니다.
 * - `append-raw`: 마커가 없을 때 원본 문자열 뒤에 블록을 그대로 연결합니다.
 */
export function insertBeforeSystemDynamicSections(
	systemContent: string,
	block: string,
	mode: 'append-paragraph' | 'append-raw' = 'append-paragraph',
): string {
	const insertIdx = findSystemDynamicSectionIndex(systemContent);
	if (insertIdx === -1) {
		if (mode === 'append-raw') {
			return systemContent + block;
		}
		const trimmed = block.trim();
		return systemContent
			? `${systemContent.replace(/\n+$/, '')}\n\n${trimmed}`
			: trimmed;
	}

	const before = systemContent.slice(0, insertIdx).replace(/\n+$/, '');
	const after = systemContent.slice(insertIdx);
	const normalizedBlock = mode === 'append-raw' ? block.replace(/^\n+/, '') : block.trim();
	return before
		? `${before}\n\n${normalizedBlock}\n\n${after}`
		: `${normalizedBlock}\n\n${after}`;
}

/**
 * 조립된 프롬프트 블록을 system 메시지의 동적 섹션 직전에 불변 방식으로 삽입합니다.
 * 맨 앞 메시지가 system이 아니면 새 system 메시지를 앞에 추가합니다.
 */
export function injectBlockIntoSystemMessages(
	llmMessages: ChatMessage[],
	block: string,
): ChatMessage[] {
	const trimmedBlock = block.trim();
	if (!trimmedBlock) return llmMessages;

	if (llmMessages.length === 0 || llmMessages[0].role !== 'system') {
		return [{ role: 'system', content: trimmedBlock }, ...llmMessages];
	}

	const systemContent =
		typeof llmMessages[0].content === 'string'
			? llmMessages[0].content
			: JSON.stringify(llmMessages[0].content);
	const nextSystemContent = insertBeforeSystemDynamicSections(
		systemContent,
		trimmedBlock,
		'append-paragraph',
	);

	const updated = [...llmMessages];
	updated[0] = { ...updated[0], content: nextSystemContent };
	return updated;
}
