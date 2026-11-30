/** 프로바이더가 거부한 선택적 요청 파라미터를 감지하고 모델별로 캐시합니다. */

/** 거부 시 페이로드에서 제거해도 요청 의미가 크게 달라지지 않는 파라미터 */
const DROPPABLE_PARAMS: ReadonlySet<string> = new Set(['temperature', 'reasoning_effort', 'stop', 'top_p']);

/** 에러 메시지에서 거부된 파라미터 이름을 추출합니다. (OpenAI/Anthropic 400 형식 지원) */
export function extractRejectedParam(err: unknown): string | undefined {
	const message = err instanceof Error ? err.message : String(err);
	if (!/\b400\b|invalid_request|unsupported/i.test(message)) return undefined;

	// OpenAI: "Unsupported parameter: 'x'" / "Unsupported value: 'x' does not support ..."
	const openai = message.match(/unsupported (?:parameter|value):?\s*['"`]?([a-z_]+)['"`]?/i);
	if (openai) return openai[1].toLowerCase();

	// OpenAI: "param": "x" + unsupported 계열 code
	const paramField = message.match(/"param"\s*:\s*"([a-z_]+)"/i);
	if (paramField && /unsupported/i.test(message)) return paramField[1].toLowerCase();

	// Anthropic: "`temperature` is deprecated for this model" / "temperature may only be set to 1 ..."
	const anthropic = message.match(/`?(temperature|top_p)`?[^.]{0,80}(?:deprecated|not supported|unsupported|may only be)/i);
	if (anthropic) return anthropic[1].toLowerCase();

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
