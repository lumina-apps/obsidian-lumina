/**
 * repetitionGuard.test.ts
 * 반복 퇴화 루프 감지기(`detectRepetitionLoop`) 및 `RepetitionLoopError` 검증
 */
import { describe, it, expect } from 'vitest';
import {
	RepetitionLoopError,
	detectRepetitionLoop,
	isRepetitionLoopError,
} from './repetitionGuard';

describe('repetitionGuard', () => {
	describe('detectRepetitionLoop', () => {
		it('단일 영단어가 끊김 없이 반복되는 퇴화 루프(formationformation...)를 감지한다', () => {
			const text = `요약 본문이 정상적으로 시작하다가 끊기고 ${'formation'.repeat(14)}`;
			const match = detectRepetitionLoop(text);

			expect(match).not.toBeNull();
			expect(match?.unit).toBe('formation');
			expect(match?.repeatCount).toBeGreaterThanOrEqual(14);
			expect(match?.totalChars).toBeGreaterThanOrEqual(126);
		});

		it('마지막 토큰이 단어 중간에 잘린 상태(위상 이동)에서도 반복 루프를 감지한다', () => {
			const text = `보고서 서두\n${'formation'.repeat(14)}form`;
			const match = detectRepetitionLoop(text);

			expect(match).not.toBeNull();
			expect(match?.unit.length).toBe(9);
			expect(match?.repeatCount).toBeGreaterThanOrEqual(14);
		});

		it('공백이 섞인 영문/한국어 단어 및 구절·문장 반복 루프를 감지한다', () => {
			const koreanWordLoop = `정상 내용 이후 ${'반복테스트 '.repeat(22)}`;
			expect(detectRepetitionLoop(koreanWordLoop)).not.toBeNull();

			const phraseLoop = `머리말\n${'이 내용은 계속 반복됩니다. '.repeat(10)}`;
			expect(detectRepetitionLoop(phraseLoop)).not.toBeNull();

			const sentence = 'This exact sentence keeps repeating without stopping anywhere. ';
			expect(detectRepetitionLoop(`Intro.\n${sentence.repeat(5)}`)).not.toBeNull();
		});

		it('<think> 추론 블록 내부에서 발생한 반복 루프도 감지한다', () => {
			const raw = `<think>Let me analyze this carefully... ${'analysis '.repeat(18)}`;
			expect(detectRepetitionLoop(raw)).not.toBeNull();
		});

		it('정상적인 마크다운 기호·구분선·숫자열·공백·표에서는 오탐하지 않는다', () => {
			expect(detectRepetitionLoop('-'.repeat(300))).toBeNull();
			expect(detectRepetitionLoop('='.repeat(300))).toBeNull();
			expect(detectRepetitionLoop(' '.repeat(300))).toBeNull();
			expect(detectRepetitionLoop('0'.repeat(300))).toBeNull();
			expect(detectRepetitionLoop('| --- '.repeat(40))).toBeNull();
			expect(detectRepetitionLoop('... '.repeat(60))).toBeNull();
			expect(detectRepetitionLoop('}}}}}'.repeat(60))).toBeNull();
		});

		it('정상적인 리서치 보고서 마크다운 본문 및 비교 표에서는 오탐하지 않는다', () => {
			const report = [
				'## 핵심 요약',
				'- 항목 A는 첫 번째 근거에 기반한다 [E1].',
				'- 항목 B는 두 번째 근거와 연결된다 [E2].',
				'',
				'## 비교 표',
				'| 기준 | 옵션 A | 옵션 B |',
				'| --- | --- | --- |',
				'| 비용 | 낮음 [E1] | 미확인 |',
				'| 성능 | 높음 [E2] | 미확인 |',
				'| 확장성 | 보통 [E1] | 미확인 |',
				'| 유지보수 | 쉬움 [E3] | 미확인 |',
			].join('\n');
			expect(detectRepetitionLoop(report)).toBeNull();
		});

		it('임계치 미만의 짧은 반복은 오탐하지 않는다', () => {
			expect(detectRepetitionLoop('formation'.repeat(10))).toBeNull();
			expect(detectRepetitionLoop('이 문장은 세 번만 나옵니다. '.repeat(3))).toBeNull();
		});
	});

	describe('RepetitionLoopError', () => {
		it('메타데이터와 기본 다국어 오류 메시지를 보존한다', () => {
			const err = new RepetitionLoopError({
				unit: 'formation',
				repeatCount: 14,
				totalChars: 126,
			});

			expect(err).toBeInstanceOf(Error);
			expect(err.name).toBe('RepetitionLoopError');
			expect(err.unit).toBe('formation');
			expect(err.repeatCount).toBe(14);
			expect(err.totalChars).toBe(126);
			expect(err.message).toContain('repetition loop');
			expect(isRepetitionLoopError(err)).toBe(true);
			expect(isRepetitionLoopError(new Error('other'))).toBe(false);
		});
	});
});
