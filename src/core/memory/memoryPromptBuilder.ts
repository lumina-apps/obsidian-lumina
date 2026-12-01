/**
 * 크로스세션 장기메모리 프롬프트 조립 및 시스템 메시지 주입 헬퍼.
 * 프롬프트 캐시 적중률 유지를 위해 `<context>` / `[이전 대화 요약]` 직전에 결정적 형식으로 삽입합니다.
 */

import type { ChatMessage } from '../../shared/types/llm.types';
import type { MemoryEntry, MemorySnapshot } from '../../shared/types/memory.types';

/** XML 속성 이스케이프 */
function escapeXmlAttr(value: string): string {
	return value
		.replace(/&/g, '&amp;')
		.replace(/"/g, '&quot;')
		.replace(/</g, '&lt;')
		.replace(/>/g, '&gt;');
}

/** 항목 목록을 마크다운 리스트 문자열로 포맷 */
function formatEntries(entries: readonly MemoryEntry[]): string {
	if (entries.length === 0) return '(none)';
	return entries.map((e) => `- [${e.id}] ${e.content}`).join('\n');
}

/**
 * 스냅샷과 쓰기 가능 여부에 따라 `<long_term_memory>` 프롬프트 블록을 생성합니다.
 * 저장된 항목이 없고 쓰기 도구도 비활성(canWrite=false)이면 빈 문자열('')을 반환해 불필요한 주입을 막습니다.
 */
export function buildLongTermMemoryPrompt(
	snapshot: MemorySnapshot,
	opts: { canWrite: boolean },
): string {
	const hasEntries = snapshot.totalCount > 0;
	if (!hasEntries && !opts.canWrite) {
		return '';
	}

	const sections: string[] = [];
	if (hasEntries) {
		const projectName =
			snapshot.projectScope.projectName || snapshot.projectScope.projectId || 'default';
		sections.push(
			'<long_term_memory>',
			'<global_memory>',
			formatEntries(snapshot.globalScope.entries),
			'</global_memory>',
			`<project_memory name="${escapeXmlAttr(projectName)}">`,
			formatEntries(snapshot.projectScope.entries),
			'</project_memory>',
			'</long_term_memory>',
		);
	}

	if (opts.canWrite) {
		sections.push(
			'[Long-Term Memory Instruction]',
			'You have persistent cross-session memory tools: `lumina_save_memory`, `lumina_update_memory`, and `lumina_delete_memory`.',
			'- Save ONLY durable, cross-session facts that remain useful in future conversations: user preferences (language, tone, formatting), user role/background, persistent workflow rules, or long-term project decisions.',
			'- Do NOT save one-off questions, transient debugging errors, temporary task details, or sensitive secrets/credentials.',
			'- Choose `scope: "global"` for user-wide preferences/rules across all projects, and `scope: "project"` for context specific to the current project.',
			'- If new information updates or contradicts an existing entry `[id]`, call `lumina_update_memory` with that `id` instead of creating a duplicate. If a memory is no longer valid, call `lumina_delete_memory`.',
		);
	}

	return sections.join('\n');
}

/**
 * 조립된 장기메모리 블록을 system 메시지의 동적 섹션(`<context>` / `[이전 대화 요약]`) 직전에 삽입합니다.
 */
export function injectMemoryIntoSystemMessages(
	llmMessages: ChatMessage[],
	memoryBlock: string,
): ChatMessage[] {
	const trimmedBlock = memoryBlock.trim();
	if (!trimmedBlock) return llmMessages;

	if (llmMessages.length === 0 || llmMessages[0].role !== 'system') {
		return [{ role: 'system', content: trimmedBlock }, ...llmMessages];
	}

	const systemContent =
		typeof llmMessages[0].content === 'string'
			? llmMessages[0].content
			: JSON.stringify(llmMessages[0].content);

	const contextIdx = systemContent.indexOf('<context>\n');
	const summaryIdx = systemContent.indexOf('[이전 대화 요약]\n');
	const candidates = [contextIdx, summaryIdx].filter((idx) => idx >= 0);

	let nextSystemContent: string;
	if (candidates.length === 0) {
		nextSystemContent = systemContent
			? `${systemContent.replace(/\n+$/, '')}\n\n${trimmedBlock}`
			: trimmedBlock;
	} else {
		const insertIdx = Math.min(...candidates);
		const before = systemContent.slice(0, insertIdx).replace(/\n+$/, '');
		const after = systemContent.slice(insertIdx);
		nextSystemContent = before
			? `${before}\n\n${trimmedBlock}\n\n${after}`
			: `${trimmedBlock}\n\n${after}`;
	}

	const updated = [...llmMessages];
	updated[0] = { ...updated[0], content: nextSystemContent };
	return updated;
}
