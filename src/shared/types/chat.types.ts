export interface ContextAttachment {
	type: 'file' | 'folder' | 'selection' | 'active_note' | 'canvas' | 'tag' | 'url' | 'external_file';
	path: string;
	name: string;
	content?: string;
}

export interface ChatRagSource {
	filePath: string;
	chunkText?: string;
}

export interface ChatUsedSkill {
	/** 사용된 Agent Skill 이름 */
	name: string;
	/** 볼트 내 SKILL.md 상대 경로 (클릭 시 열기용, 선택) */
	path?: string;
}

export type RagPipelineStep = 'rewriting' | 'searching' | 'reranking' | 'generating' | null;

import type { TokenUsage } from './llm.types';
import type { CliToolCallLog, CliFileEditLog, CliUsage, CliAgentType } from './cliAgent.types';
import type { ChatMemoryEvent } from './memory.types';
export type { ChatMemoryEvent };

export interface UIChatMessage {
	id: string;
	role: 'user' | 'assistant' | 'system';
	content: string;
	attachments?: ContextAttachment[];
	/** 이 메시지에 직접 지정되거나 에이전트가 자동 로드한 Agent Skills 목록 */
	usedSkills?: ChatUsedSkill[];
	/** 이 턴에서 실행된 장기메모리 변경 이벤트 목록 */
	memoryEvents?: ChatMemoryEvent[];
	/** RAG 참조 문서 출처 */
	ragSources?: ChatRagSource[];
	/** RAG 파이프라인 진행 상태 (스트리밍 중 인디케이터 표시용) */
	ragPipelineStep?: RagPipelineStep;
	/** 현재 백그라운드에서 실행 중인 도구 목록 */
	executingTools?: { id: string; name: string }[];
	/** 수동 컨텍스트 압축으로 생성된 합성 요약 메시지 여부 */
	isContextSummary?: boolean;
	/** 압축 통계 (배너/Notice 표시용) */
	contextSummaryMeta?: { messages: number; tokens: number };
	isStreaming: boolean;
	timestamp: number;
	model?: string;
	/** 토큰 사용량 */
	tokenUsage?: TokenUsage;
	/** Gemini 3/4 비-함수호출 응답의 thoughtSignature (멀티턴 추론 상태 보존용) */
	thoughtSignature?: string;
	/** DeepSeek Thinking Mode 원문 reasoning_content (도구 포함 후속 턴 재전송용) */
	reasoningContent?: string;
	/** CLI 에이전트의 사고 과정 (별도의 thinking 스트림) */
	thinking?: string;
	/** CLI 에이전트 실시간 활동 상태 */
	activityStatus?: string;
	/** CLI 에이전트 원시 로그 */
	rawLogs?: string[];
	/** CLI 에이전트 도구 호출 내역 */
	cliToolCalls?: CliToolCallLog[];
	/** CLI 에이전트 파일 수정 내역 */
	cliFileEdits?: CliFileEditLog[];
	/** CLI 에이전트 토큰 사용량 */
	cliUsage?: CliUsage;
	/** CLI 에이전트 타입 (UI 표시용) */
	cliAgentType?: CliAgentType;
}

export interface ChatSession {
	id: string;
	/** 첫 사용자 메시지에서 자동 생성 */
	title: string;
	messages: UIChatMessage[];
	createdAt: number;
	updatedAt: number;
	providerId: string;
	modelId: string;
	/** 대화 요약본 (auto_summary 모드에서 사용) */
	sessionSummary?: string;
	/** 요약이 완료된 마지막 메시지 ID (이후 메시지부터 컨텍스트에 포함) */
	summaryUpToMessageId?: string;
}
