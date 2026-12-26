/**
 * param-rejection.test.ts
 * 거부된 파라미터 감지 및 캐시 검증
 */
import { describe, it, expect } from 'vitest';
import { extractRejectedParam, isDroppableParam, RejectedParamCache } from './param-rejection';

describe('extractRejectedParam', () => {
	it('OpenAI Unsupported parameter/value 메시지에서 파라미터를 추출한다', () => {
		expect(extractRejectedParam(new Error("HTTP 400: Unsupported parameter: 'max_tokens' is not supported"))).toBe('max_tokens');
		expect(extractRejectedParam(new Error("HTTP 400: Unsupported value: 'temperature' does not support 0.7"))).toBe('temperature');
		expect(
			extractRejectedParam(
				new Error('HTTP 400: {"error":{"message":"Unsupported value: \'none\' is not supported with this model.","param":"reasoning_effort","code":"unsupported_value"}}'),
			),
		).toBe('reasoning_effort');
		expect(extractRejectedParam(new Error("HTTP 400: Unsupported value: 'none' is not supported"))).toBeUndefined();
	});

	it('Anthropic temperature 거부 메시지를 감지한다', () => {
		expect(extractRejectedParam(new Error('status 400: `temperature` is deprecated for this model.'))).toBe('temperature');
	});

	it('로컬 OpenAI 호환 서버의 unknown/invalid 파라미터 오류를 감지한다', () => {
		expect(extractRejectedParam(new Error('unknown field "reasoning_effort"'))).toBe('reasoning_effort');
		expect(
			extractRejectedParam(new Error('HTTP 400: unrecognized request argument supplied: reasoning_effort')),
		).toBe('reasoning_effort');
		expect(extractRejectedParam(new Error('HTTP 400: invalid parameter: reasoning_effort'))).toBe('reasoning_effort');
		expect(extractRejectedParam(new Error('unknown field "some_other_field"'))).toBeUndefined();
	});

	it('무관한 오류는 undefined를 반환한다', () => {
		expect(extractRejectedParam(new Error('HTTP 500: server error'))).toBeUndefined();
		expect(extractRejectedParam(new Error('HTTP 429: rate limited'))).toBeUndefined();
	});
});

describe('RejectedParamCache', () => {
	it('모델별로 기록하고 payload에서 제거한다', () => {
		const cache = new RejectedParamCache();
		expect(cache.add('p', 'm', 'temperature')).toBe(true);
		expect(cache.add('p', 'm', 'temperature')).toBe(false);
		const payload: Record<string, unknown> = { temperature: 1, model: 'm' };
		cache.strip('p', 'm', payload);
		expect(payload.temperature).toBeUndefined();
		const other: Record<string, unknown> = { temperature: 1 };
		cache.strip('p', 'other', other);
		expect(other.temperature).toBe(1);
		expect(isDroppableParam('max_tokens')).toBe(false);
	});
});
