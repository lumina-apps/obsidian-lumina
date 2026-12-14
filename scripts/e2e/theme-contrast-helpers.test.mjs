import test from 'node:test';
import assert from 'node:assert/strict';
import {
	compositeOver,
	contrastRatio,
	evaluateElementsContrast,
	parseCssColor,
} from './theme-contrast-helpers.mjs';

test('parseCssColor parses rgb, rgba, transparent, CSS Color 4 space/srgb, and rejects invalid values', () => {
	assert.deepEqual(parseCssColor('rgb(255, 128, 0)'), { r: 255, g: 128, b: 0, a: 1 });
	assert.deepEqual(parseCssColor('rgba(10, 20, 30, 0.25)'), { r: 10, g: 20, b: 30, a: 0.25 });
	assert.deepEqual(parseCssColor('rgb(10 20 30 / 0.5)'), { r: 10, g: 20, b: 30, a: 0.5 });
	assert.deepEqual(parseCssColor('rgb(10 20 30 / 50%)'), { r: 10, g: 20, b: 30, a: 0.5 });
	assert.deepEqual(parseCssColor('color(srgb 1 0.5 0 / 0.8)'), { r: 255, g: 127.5, b: 0, a: 0.8 });
	assert.deepEqual(parseCssColor('transparent'), { r: 0, g: 0, b: 0, a: 0 });
	assert.equal(parseCssColor('not-a-color'), null);
});

test('compositeOver blends translucent foreground over opaque background', () => {
	const blended = compositeOver({ r: 0, g: 0, b: 0, a: 0.5 }, { r: 255, g: 255, b: 255, a: 1 });
	assert.equal(Math.round(blended.r), 128);
	assert.equal(Math.round(blended.g), 128);
	assert.equal(Math.round(blended.b), 128);
	assert.equal(blended.a, 1);
});

test('contrastRatio matches WCAG 2.1 benchmarks and catches light-mode yellow badge failure vs fix', () => {
	// 흑/백 최대 대비 = 21:1
	const blackWhite = contrastRatio({ r: 0, g: 0, b: 0 }, { r: 255, g: 255, b: 255 });
	assert.ok(blackWhite >= 20.99 && blackWhite <= 21.01);

	// 기존 다크 전용 #facc15 on #ffffff -> 명도 대비 2.0 미만 실패
	const badLightYellow = contrastRatio({ r: 250, g: 204, b: 21 }, { r: 255, g: 255, b: 255 });
	assert.ok(badLightYellow < 2.0, `Expected < 2.0, got ${badLightYellow}`);

	// 수정된 라이트 모드 #a16207 on #ffffff -> WCAG AA(4.5:1) 통과
	const goodLightAmber = contrastRatio({ r: 161, g: 98, b: 7 }, { r: 255, g: 255, b: 255 });
	assert.ok(goodLightAmber >= 4.5, `Expected >= 4.5, got ${goodLightAmber}`);
});

test('evaluateElementsContrast flags elements below minRatio and passes compliant ones', async () => {
	const mockClient = {
		async evaluate() {
			return [
				{
					selector: '.bad-badge',
					fg: 'rgb(250, 204, 21)',
					bg: 'rgb(255, 255, 255)',
					text: 'RAG',
				},
				{
					selector: '.good-badge',
					fg: 'rgb(161, 98, 7)',
					bg: 'rgb(255, 255, 255)',
					text: 'RAG',
				},
			];
		},
	};

	const result = await evaluateElementsContrast(mockClient, ['.bad-badge', '.good-badge'], 4.5);
	assert.equal(result.checked.length, 2);
	assert.equal(result.unparsed.length, 0);
	assert.equal(result.failures.length, 1);
	assert.equal(result.failures[0].selector, '.bad-badge');
	assert.ok(result.failures[0].ratio < 2.0);
});

test('evaluateElementsContrast treats unparseable colors as failures instead of skipping silently', async () => {
	const mockClient = {
		async evaluate() {
			return [
				{
					selector: '.unparsed-badge',
					fg: 'oklch(0.7 0.2 120)',
					bg: 'rgb(255, 255, 255)',
					text: 'Badge',
				},
			];
		},
	};

	const result = await evaluateElementsContrast(mockClient, ['.unparsed-badge'], 4.5);
	assert.equal(result.checked.length, 0);
	assert.equal(result.unparsed.length, 1);
	assert.equal(result.failures.length, 1);
	assert.equal(result.failures[0].selector, '.unparsed-badge');
	assert.equal(result.failures[0].reason, 'unparseable-color');
});
