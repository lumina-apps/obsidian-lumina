/** 프로바이더가 거부한 선택적 요청 파라미터를 감지하고 모델별로 캐시합니다. */

/** 거부 시 페이로드에서 제거해도 요청 의미가 크게 달라지지 않는 파라미터 */
const DROPPABLE_PARAMS: ReadonlySet<string> = new Set(['temperature', 'reasoning_effort', 'stop', 'top_p']);

/** 에러 메시지에서 거부된 파라미터 이름을 추출합니다. (OpenAI/Anthropic 400 형식 지원) */
export function extractRejectedParam(err: unknown): string | undefined {
	const message = err instanceof Error ? err.message : String(err);
	if (!/\b400\b|invalid_request|unsupported|not supported|unknown\s+field|unrecognized\s+(?:request\s+)?(?:argument|parameter|field)/i.test(message)) return undefined;

	// OpenAI JSON 오류의 "param": "x" 필드를 우선 추출 (Unsupported value: 'none' ... "param": "reasoning_effort" 오추출 방지)
	const paramField = message.match(/"param"\s*:\s*"([a-z_]+)"/i);
	if (paramField && /unsupported|invalid|not supported/i.test(message)) {
		return paramField[1].toLowerCase();
	}

	// OpenAI: "Unsupported parameter: 'x'"
	const openaiParam = message.match(/unsupported parameter:?\s*['"`]?([a-z_]+)['"`]?/i);
	if (openaiParam) return openaiParam[1].toLowerCase();

	// OpenAI: "Unsupported value: 'temperature' does not support ..." (단, 'none' 같은 값 토큰 오인 방지)
	const openaiValue = message.match(/unsupported value:?\s*['"`]?([a-z_]+)['"`]?/i);
	if (openaiValue) {
		const candidate = openaiValue[1].toLowerCase();
		if (DROPPABLE_PARAMS.has(candidate) || candidate === 'max_tokens' || candidate === 'max_completion_tokens') {
			return candidate;
		}
	}

	// Anthropic: "`temperature` is deprecated for this model" / "temperature may only be set to 1 ..."
	const anthropic = message.match(/`?(temperature|top_p)`?[^.]{0,80}(?:deprecated|not supported|unsupported|may only be)/i);
	if (anthropic) return anthropic[1].toLowerCase();

	// 로컬 OpenAI 호환 서버(Ollama/LM Studio/llama.cpp 등): "unknown field \"reasoning_effort\"" / "invalid parameter: reasoning_effort"
	const localParam = message.match(
		/(?:unknown|unrecognized|invalid)\s+(?:request\s+)?(?:field|parameter|argument)(?:\s+supplied)?:?\s*['"`]?([a-z_]+)['"`]?/i,
	);
	if (localParam) {
		const candidate = localParam[1].toLowerCase();
		if (DROPPABLE_PARAMS.has(candidate) || candidate === 'max_tokens' || candidate === 'max_completion_tokens') {
			return candidate;
		}
	}

	return undefined;
}

/** 제거 가능한 파라미터인지 판별합니다. */
export function isDroppableParam(param: string): boolean {
	return DROPPABLE_PARAMS.has(param);
}

/** 프로바이더·모델별로 거부된 파라미터 목록을 보관합니다. */
export class RejectedParamCache {
	private readonly map = new Map<string, Set<string>>();

	private key(providerId: string, model: string): string {
		return `${providerId}::${model}`;
	}

	/** 거부된 파라미터를 기록하고, 새로 추가됐으면 true를 반환합니다. */
	add(providerId: string, model: string, param: string): boolean {
		const k = this.key(providerId, model);
		const set = this.map.get(k) ?? new Set<string>();
		if (set.has(param)) return false;
		set.add(param);
		this.map.set(k, set);
		return true;
	}

	has(providerId: string, model: string, param: string): boolean {
		return this.map.get(this.key(providerId, model))?.has(param) ?? false;
	}

	/** 기록된 파라미터를 페이로드에서 제거합니다. */
	strip(providerId: string, model: string, payload: Record<string, unknown>): void {
		const set = this.map.get(this.key(providerId, model));
		if (!set) return;
		for (const p of set) delete payload[p];
	}

	clear(): void {
		this.map.clear();
	}
}

export const rejectedParamCache = new RejectedParamCache();
