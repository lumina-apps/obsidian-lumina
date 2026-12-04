/** 검색 provider 공통 에러 메시지 포맷터 */

const STATUS_PATTERN = /status\s+(\d{3})/i;
const SENSITIVE_QUERY_PARAM_PATTERN = /([?&](?:api_?key|key|cx|token|secret)=)([^&\s'"`]+)/gi;
const MIN_SECRET_REDACT_LENGTH = 8;

/** 에러 메시지에서 URL 쿼리 파라미터 및 전달된 시크릿 문자열을 마스킹합니다. */
export function redactSensitiveInfo(
	message: string,
	secrets?: readonly (string | undefined)[],
): string {
	let sanitized = message.replace(SENSITIVE_QUERY_PARAM_PATTERN, '$1[REDACTED]');
	if (!secrets || secrets.length === 0) {
		return sanitized;
	}

	const targets = Array.from(
		new Set(
			secrets
				.map((s) => s?.trim() ?? '')
				.filter((s) => s.length >= MIN_SECRET_REDACT_LENGTH),
		),
	).sort((a, b) => b.length - a.length);

	for (const secret of targets) {
		sanitized = sanitized.split(secret).join('[REDACTED]');
	}
	return sanitized;
}

/** 에러 메시지에서 HTTP 상태 코드를 추출합니다. 없으면 undefined. */
export function extractHttpStatus(message: string): number | undefined {
	const match = STATUS_PATTERN.exec(message);
	return match ? Number(match[1]) : undefined;
}

/**
 * `${prefix} failed: ${message}` 형식의 에러 메시지를 만듭니다. (예: prefix = 'Tavily search')
 * 민감한 쿼리 파라미터와 시크릿을 마스킹한 뒤, 상태 코드를 알 수 있으면 원인 힌트를 뒤에 덧붙입니다.
 */
export function formatSearchError(
	prefix: string,
	error: unknown,
	statusHints?: Partial<Record<number, string>>,
	secrets?: readonly (string | undefined)[],
): string {
	const rawMessage = error instanceof Error ? error.message : String(error);
	const message = redactSensitiveInfo(rawMessage, secrets);
	const status = extractHttpStatus(message);

	let hint: string | undefined;
	if (status !== undefined) {
		hint = statusHints?.[status];
		if (!hint) {
			if (status === 401 || status === 403) {
				hint = 'Authentication failed. Check the API key and its permissions.';
			} else if (status === 429) {
				hint = 'Rate limit or quota exceeded. Try again later.';
			}
		}
	}

	return hint
		? `${prefix} failed: ${message} (${hint})`
		: `${prefix} failed: ${message}`;
}
