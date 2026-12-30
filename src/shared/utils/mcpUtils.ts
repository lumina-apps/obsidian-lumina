export const MCP_CONNECT_TIMEOUT = 10000;

export const MCP_MAX_FILE_LENGTH = 100000;

/** unknown 에러를 Error로 정규화 */
export function formatMcpError(e: unknown, context?: string): Error {
	if (e instanceof Error) return e;
	const message = context ? `${context}: ${String(e)}` : String(e);
	return new Error(message);
}

/** 이름 패턴상 위험 키워드(`link` 등)를 포함하지만 순수 읽기 전용인 안전 도구 목록 */
const SAFE_READ_ONLY_TOOLS: ReadonlySet<string> = new Set([
	'get_backlinks',
	'get_outgoing_links',
	'get_vault_health_summary',
	'query_vault_health_issues',
	'get_broken_link_candidates',
	'get_orphan_link_suggestions',
	'list_batch_history',
	'extract_source_content',
	'list_pending_voice_notes',
	'get_semantic_neighbors',
	'collect_research_evidence',
	'list_research_sessions',
	'get_research_session',
	'plan_deep_research',
	'lumina_search_tools',
	'lumina_search_memory',
]);

/** 툴 이름이 위험한 작업(쓰기/수정/실행)인지 판별 */
export function isDangerousTool(toolName: string): boolean {
	const lower = toolName.toLowerCase();
	if (SAFE_READ_ONLY_TOOLS.has(lower)) {
		return false;
	}
	const dangerousPatterns = [
		/create/i,
		/write/i,
		/execute/i,
		/run/i,
		/delete/i,
		/remove/i,
		/update/i,
		/append/i,
		/replace/i,
		/move/i,
		/patch/i,
		/save/i,
		/mkdir/i,
		/(?:^|[_\W])(?:shell|cmd|bash|eval|link|moc|insert|toggle|queue|rollback|capture|transcribe|export|normalize|fix|merge|finalize)(?:$|[_\W])/i,
	];
	return dangerousPatterns.some((pattern) => pattern.test(lower));
}

/** Promise.race로 타임아웃 적용 */
export function withTimeout<T>(
	promise: Promise<T>,
	timeoutMs: number = MCP_CONNECT_TIMEOUT,
	errorMessage = 'Connection timeout',
): Promise<T> {
	let timerId: number | undefined;
	const timeout = new Promise<never>((_, reject) => {
		timerId = window.setTimeout(() => reject(new Error(errorMessage)), timeoutMs);
	});
	return Promise.race([promise, timeout]).finally(() => {
		if (timerId !== undefined) {
			window.clearTimeout(timerId);
		}
	});
}