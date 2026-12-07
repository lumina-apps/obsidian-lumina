import test from 'node:test';
import assert from 'node:assert/strict';
import { physicalClick, physicalClickByFinder } from './click-helpers.mjs';

function createMockInput() {
	const clicks = [];
	return {
		clicks,
		async clickCoords(x, y) {
			clicks.push({ x, y });
		},
	};
}

test('physicalClick clicks coordinates when element is visible, enabled, in viewport, and not occluded', async () => {
	const input = createMockInput();
	const client = {
		async evaluate() {
			return {
				found: true,
				visible: true,
				inViewport: true,
				disabled: false,
				occluded: false,
				occludedBy: null,
				x: 120,
				y: 240,
			};
		},
	};

	await physicalClick(client, input, '.lumina-chat__send-btn');
	assert.deepEqual(input.clicks, [{ x: 120, y: 240 }]);
});

test('physicalClick throws descriptive errors for missing, hidden, out-of-viewport, and disabled elements', async () => {
	const input = createMockInput();

	await assert.rejects(
		() => physicalClick({ evaluate: async () => ({ found: false }) }, input, '.missing'),
		/찾을 수 없습니다/,
	);
	await assert.rejects(
		() =>
			physicalClick(
				{ evaluate: async () => ({ found: true, visible: false, inViewport: true, disabled: false }) },
				input,
				'.hidden',
			),
		/보이지 않습니다/,
	);
	await assert.rejects(
		() =>
			physicalClick(
				{ evaluate: async () => ({ found: true, visible: true, inViewport: false, disabled: false }) },
				input,
				'.offscreen',
			),
		/뷰포트 밖에/,
	);
	await assert.rejects(
		() =>
			physicalClick(
				{ evaluate: async () => ({ found: true, visible: true, inViewport: true, disabled: true }) },
				input,
				'.disabled',
			),
		/비활성화/,
	);
	assert.equal(input.clicks.length, 0);
});

test('physicalClick throws occlusion details when covered by another element and allows checkOcclusion: false', async () => {
	const input = createMockInput();
	const occludedClient = {
		async evaluate(expr) {
			const checkOcclusion = expr.includes('if (true && visible && inViewport)');
			return {
				found: true,
				visible: true,
				inViewport: true,
				disabled: false,
				occluded: checkOcclusion,
				occludedBy: checkOcclusion
					? { tag: 'div', id: '', className: 'tooltip-overlay active', zIndex: '9999' }
					: null,
				x: 50,
				y: 60,
			};
		},
	};

	await assert.rejects(
		() => physicalClick(occludedClient, input, '.btn-under-tooltip'),
		/가려져 있습니다: \.btn-under-tooltip \(occluded by div\.tooltip-overlay\.active \[z-index=9999\]\)/,
	);
	assert.equal(input.clicks.length, 0);

	await physicalClick(occludedClient, input, '.btn-under-tooltip', { checkOcclusion: false });
	assert.deepEqual(input.clicks, [{ x: 50, y: 60 }]);
});

test('physicalClickByFinder resolves dynamic element and verifies occlusion before clicking', async () => {
	const input = createMockInput();
	let capturedExpr = '';
	const client = {
		async evaluate(expr) {
			capturedExpr = expr;
			return {
				found: true,
				visible: true,
				inViewport: true,
				disabled: false,
				occluded: false,
				occludedBy: null,
				x: 300,
				y: 410,
			};
		},
	};

	await physicalClickByFinder(
		client,
		input,
		`document.querySelector('.item')`,
		'동적 메뉴 항목',
	);
	assert.match(capturedExpr, /document\.elementFromPoint/);
	assert.deepEqual(input.clicks, [{ x: 300, y: 410 }]);
});
