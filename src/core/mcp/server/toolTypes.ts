import type LuminaPlugin from '../../../main';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';

/**
 * luminaMcpServer 모듈 내부 타입 정의.
 * any 사용을 배제하고 모든 입력값에 명시적 타입을 부여합니다.
 */

/** 등록된 툴 이름 (string literal union) */
export type ToolName =
	| 'read_active_note'
	| 'read_note'
	| 'create_note'
	| 'search_notes'
	| 'append_to_note'
	| 'read_daily_note'
	| 'read_daily_notes_range'
	| 'append_to_daily_note'
	| 'list_notes'
	| 'rag_search'
	| 'replace_note'
	| 'patch_note'
	| 'delete_note'
	| 'move_note'
	| 'get_backlinks'
	| 'update_frontmatter'
	| 'get_note_metadata'
	| 'list_attachments'
	| 'save_attachment'
	| 'list_tags'
	| 'create_canvas'
	| 'generate_moc'
	| 'auto_link_note'
	| 'run_shell_command'
	| 'query_metadata'
	| 'show_notice'
	| 'open_note'
	| 'grep_search'
	| 'glob_files'
	| 'list_folders'
	| 'get_outgoing_links'
	| 'list_tasks'
	| 'insert_under_heading'
	| 'toggle_task'
	| 'get_editor_context'
	| 'get_vault_health_summary'
	| 'query_vault_health_issues'
	| 'get_broken_link_candidates'
	| 'get_orphan_link_suggestions'
	| 'queue_batch_job'
	| 'list_batch_history'
	| 'rollback_batch_run'
	| 'extract_source_content'
	| 'capture_sources_to_note'
	| 'transcribe_audio_to_note'
	| 'list_pending_voice_notes'
	| 'get_semantic_neighbors'
	| 'export_semantic_graph_canvas'
	| 'normalize_tag_group'
	| 'fix_broken_links'
	| 'merge_duplicate_notes'
	| 'collect_research_evidence'
	| 'finalize_research_report'
	| 'run_deep_research'
	| 'list_research_sessions'
	| 'get_research_session'
	| 'plan_deep_research'
	| 'run_daily_briefing'
	| 'run_periodic_rollup';

export interface RunShellCommandArguments extends ToolArguments {
	command: string;
	cwd?: string;
}

/** CallTool 요청에서 전달되는 원시 인자 */
export type ToolArguments = Record<string, unknown>;

/** MCP 툴 실행 결과 (MCP SDK CallToolResult 타입 재노출) */
export type ToolResult = CallToolResult;

/** 툴 핸들러가 공통으로 필요로 하는 의존성 컨텍스트 */
export interface ToolHandlerContext {
	plugin: LuminaPlugin;
	/** 읽기 제한 글자 수 */
	limitRead: number;
	/** 추가 제한 글자 수 */
	limitAppend: number;
	/** 검색 스니펫 길이 */
	snippetLen: number;
	/** 검색 최대 결과 수 */
	maxResults: number;
	/** 클라이언트 요청 취소 시그널 */
	signal?: AbortSignal;
	/** 호출 경로 구분 (내장 채팅 = 'local', 외부 HTTP/SSE 클라이언트 = 'remote') */
	origin?: 'local' | 'remote';
}

/** 설정에서 추출한 제한 값 모음 */
export interface McpLimits {
	limitRead: number;
	limitAppend: number;
	snippetLen: number;
	maxResults: number;
}
