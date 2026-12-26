/**
 * E2E 런타임 전역 예외 감시 모듈.
 * - CDP `Runtime.exceptionThrown` 이벤트 및 브라우저 `unhandledrejection`을 수집합니다.
 * - Lumina 플러그인 스택과 외부/Obsidian 코어 노이즈를 분리하여 사일런트 런타임 오류를 탐지합니다.
 */

const LUMINA_STACK_PATTERNS = [
	/plugin:lumina/i,
	/obsidian-lumina/i,
	/plugins\/lumina/i,
	/lumina-/i,
];

const EXTERNAL_PLUGIN_PATTERN = /plugin:(?!lumina\b)[a-z0-9_-]+/i;

/**
 * 예외 레코드가 Lumina 플러그인에서 기인한 런타임 에러인지 판별합니다.
 * @param {{ source?: string, message?: string, url?: string, stackFrames?: Array<{ url?: string, functionName?: string }>, stack?: string }} record
 * @returns {boolean}
 */
export function isLuminaRuntimeError(record) {
	if (!record || typeof record !== 'object') return false;
	const message = String(record.message || '');
	if (message.startsWith('Evaluation Exception:')) {
		return false;
	}

	const candidates = [
		String(record.url || ''),
		String(record.stack || ''),
		...(Array.isArray(record.stackFrames)
			? record.stackFrames.flatMap((f) => [String(f?.url || ''), String(f?.functionName || '')])
			: []),
	].filter(Boolean);

	const hasLuminaHit = candidates.some((text) =>
		LUMINA_STACK_PATTERNS.some((pattern) => pattern.test(text)),
	);
	if (hasLuminaHit) {
		return true;
	}

	// Lumina 스택/URL 없이 타 서드파티 플러그인만 포함된 경우 외부 노이즈로 분류
	const hasExternalPluginOnly = candidates.some((text) => EXTERNAL_PLUGIN_PATTERN.test(text));
	if (hasExternalPluginOnly) {
		return false;
	}

	return false;
}

/**
 * 스택·URL 귀속 정보가 없는 비동기 예외/비-Error rejection인지 판별합니다.
 * @param {{ source?: string, message?: string, url?: string, stackFrames?: Array<{ url?: string, functionName?: string }>, stack?: string }} record
 * @returns {boolean}
 */
export function isUnattributedRuntimeError(record) {
	if (!record || typeof record !== 'object') return false;
	const message = String(record.message || '');
	if (message.startsWith('Evaluation Exception:')) {
		return false;
	}
	if (isLuminaRuntimeError(record)) {
		return false;
	}

	const candidates = [
		String(record.url || ''),
		String(record.stack || ''),
		...(Array.isArray(record.stackFrames)
			? record.stackFrames.flatMap((f) => [String(f?.url || ''), String(f?.functionName || '')])
			: []),
	].filter(Boolean);

	if (candidates.some((text) => EXTERNAL_PLUGIN_PATTERN.test(text) || /app:\/\/obsidian\.md\//i.test(text))) {
		return false;
	}

	return candidates.length === 0;
}

/**
 * CDP Runtime.exceptionThrown 의 exceptionDetails를 표준 레코드로 정규화합니다.
 */
function normalizeExceptionDetails(details) {
	const text = String(details?.text || '');
	const description = String(details?.exception?.description || details?.exception?.value || '');
	const message = description || text || 'Unknown runtime exception';
	const stackFrames = Array.isArray(details?.stackTrace?.callFrames)
		? details.stackTrace.callFrames.map((f) => ({
				url: String(f?.url || ''),
				functionName: String(f?.functionName || ''),
				lineNumber: typeof f?.lineNumber === 'number' ? f.lineNumber : undefined,
			}))
		: [];
	const url = String(details?.url || stackFrames[0]?.url || '');

	return {
		source: 'exceptionThrown',
		message,
		url,
		stackFrames,
		stack: description,
	};
}

/**
 * 예상된 에러 매처와 일치하는지 검사합니다.
 */
function matchesExpected(matcher, record) {
	if (typeof matcher === 'function') {
		try {
			return Boolean(matcher(record));
		} catch {
			return false;
		}
	}
	if (matcher instanceof RegExp) {
		return matcher.test(record.message) || matcher.test(record.stack || '');
	}
	return false;
}

/**
 * CDP 클라이언트용 전역 런타임 예외 모니터를 생성합니다.
 * @param {{ send: Function, evaluate: Function, onEvent: Function, offEvent: Function }} client
 */
export function createRuntimeErrorMonitor(client) {
	let currentSuite = '';
	const luminaErrors = [];
	const unattributedErrors = [];
	const externalErrors = [];
	const expectedMatchers = [];
	const seenKeys = new Set();
	let started = false;

	const recordError = (rawRecord) => {
		const record = {
			source: rawRecord.source || 'exceptionThrown',
			message: String(rawRecord.message || 'Unknown error'),
			url: String(rawRecord.url || ''),
			stackFrames: Array.isArray(rawRecord.stackFrames) ? rawRecord.stackFrames : [],
			stack: String(rawRecord.stack || ''),
			suite: String(rawRecord.suite || currentSuite || ''),
			timestamp: Date.now(),
		};

		const topFrame = record.stackFrames[0]?.url || record.url || '';
		const dedupKey = `${record.message.split('\n')[0]}::${topFrame}`;
		// 의도적 에러 억제 구간에서 발생한 예외는 seenKeys에 등록하지 않아, 이후 같은 시그니처의 진짜 에러가 가려지지 않도록 합니다.
		if (expectedMatchers.some((matcher) => matchesExpected(matcher, record))) {
			return;
		}
		if (seenKeys.has(dedupKey)) {
			return;
		}
		seenKeys.add(dedupKey);

		if (isLuminaRuntimeError(record)) {
			luminaErrors.push(record);
		} else if (isUnattributedRuntimeError(record) && Boolean(record.suite)) {
			unattributedErrors.push(record);
		} else {
			externalErrors.push(record);
		}
	};

	const handleExceptionThrown = (params) => {
		const details = params?.exceptionDetails;
		if (!details) return;
		recordError(normalizeExceptionDetails(details));
	};

	return {
		/** 현재 실행 중인 E2E 스위트 이름을 기록합니다. */
		setCurrentSuite(name) {
			currentSuite = String(name || '');
			if (started) {
				void client.evaluate(`window.__luminaE2ECurrentSuite = ${JSON.stringify(currentSuite)}`).catch(() => {});
			}
		},

		/** Runtime 도메인 활성화 및 예외/unhandledrejection 리스너를 등록합니다. */
		async start() {
			if (started) return;
			started = true;
			await client.send('Runtime.enable');
			client.onEvent('Runtime.exceptionThrown', handleExceptionThrown);

			await client.evaluate(`(() => {
				if (window.__luminaE2ERejectionHandler) {
					window.removeEventListener('unhandledrejection', window.__luminaE2ERejectionHandler);
				}
				window.__luminaE2ERuntimeErrors = [];
				window.__luminaE2ECurrentSuite = ${JSON.stringify(currentSuite)};
				window.__luminaE2ERejectionHandler = (event) => {
					try {
						const reason = event?.reason;
						const message = reason instanceof Error
							? reason.message
							: typeof reason === 'string'
								? reason
								: JSON.stringify(reason ?? 'Unhandled promise rejection');
						const stack = reason instanceof Error ? String(reason.stack || '') : '';
						window.__luminaE2ERuntimeErrors.push({
							source: 'unhandledrejection',
							message: String(message || 'Unhandled promise rejection'),
							stack,
							url: '',
							suite: String(window.__luminaE2ECurrentSuite || ''),
						});
					} catch {}
				};
				window.addEventListener('unhandledrejection', window.__luminaE2ERejectionHandler);
			})()`);
		},

		/** 의도적 에러 테스트 구간에서 매칭되는 예외를 일시적으로 억제합니다. */
		async withExpectedError(matcher, fn) {
			expectedMatchers.push(matcher);
			try {
				return await fn();
			} finally {
				const idx = expectedMatchers.lastIndexOf(matcher);
				if (idx !== -1) {
					expectedMatchers.splice(idx, 1);
				}
			}
		},

		/** 브라우저 버퍼의 unhandledrejection 항목을 드레인해 합산 결과를 반환합니다. */
		async collect() {
			if (started) {
				try {
					const buffered = await client.evaluate(`(() => {
						const buf = window.__luminaE2ERuntimeErrors;
						if (!Array.isArray(buf)) return [];
						return buf.splice(0, buf.length);
					})()`);
					if (Array.isArray(buffered)) {
						for (const item of buffered) {
							recordError(item);
						}
					}
				} catch {
					// 페이지 종료 등으로 evaluate가 실패해도 기존 수집분은 유지
				}
			}
			return {
				luminaErrors: [...luminaErrors],
				unattributedErrors: [...unattributedErrors],
				externalErrors: [...externalErrors],
			};
		},

		/** 리스너와 브라우저 전역 버퍼를 정리합니다. */
		async stop() {
			if (!started) return;
			started = false;
			client.offEvent('Runtime.exceptionThrown', handleExceptionThrown);
			try {
				await client.evaluate(`(() => {
					if (window.__luminaE2ERejectionHandler) {
						window.removeEventListener('unhandledrejection', window.__luminaE2ERejectionHandler);
					}
					delete window.__luminaE2ERuntimeErrors;
					delete window.__luminaE2ECurrentSuite;
					delete window.__luminaE2ERejectionHandler;
				})()`);
			} catch {
				// 연결이 이미 닫힌 경우 무시
			}
		},
	};
}
