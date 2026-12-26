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

	const coords = await physicalClick(client, input, '.lumina-chat__send-btn');
	assert.deepEqual(coords, { x: 120, y: 240 });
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

	const coords = await physicalClickByFinder(
		client,
		input,
		`document.querySelector('.item')`,
		'동적 메뉴 항목',
	);
	assert.deepEqual(coords, { x: 300, y: 410 });
	assert.match(capturedExpr, /document\.elementFromPoint/);
	assert.deepEqual(input.clicks, [{ x: 300, y: 410 }]);
});

test('physicalClick dismisses Obsidian notice and retries once when occluded by notice', async () => {
	const input = createMockInput();
	const evaluated = [];
	let noticeDismissed = false;
	const client = {
		async evaluate(expr) {
			evaluated.push(expr);
			if (expr.includes('.notice-container .notice')) {
				noticeDismissed = true;
				return undefined;
			}
			return {
				found: true,
				visible: true,
				inViewport: true,
				disabled: false,
				occluded: !noticeDismissed,
				occludedBy: noticeDismissed
					? null
					: { tag: 'div', id: '', className: 'notice-message', zIndex: 'auto' },
				occludedByNotice: !noticeDismissed,
				x: 180,
				y: 42,
			};
		},
	};

	await physicalClick(client, input, '.lumina-chat__icon-btn');
	assert.equal(noticeDismissed, true);
	assert.equal(evaluated.length, 3);
	assert.deepEqual(input.clicks, [{ x: 180, y: 42 }]);
});

test('physicalClick skips notice dismissal when dismissNotices is false', async () => {
	const input = createMockInput();
	const evaluated = [];
	const client = {
		async evaluate(expr) {
			evaluated.push(expr);
			return {
				found: true,
				visible: true,
				inViewport: true,
				disabled: false,
				occluded: true,
				occludedBy: { tag: 'div', id: '', className: 'notice-message', zIndex: 'auto' },
				occludedByNotice: true,
				x: 180,
				y: 42,
			};
		},
	};

	await assert.rejects(
		() => physicalClick(client, input, '.lumina-chat__icon-btn', { dismissNotices: false }),
		/occluded by div\.notice-message/,
	);
	assert.equal(evaluated.length, 1);
	assert.equal(input.clicks.length, 0);
});

test('physicalClick still throws if occluded by non-notice element after notice dismissal', async () => {
	const input = createMockInput();
	const evaluated = [];
	let rectCalls = 0;
	const client = {
		async evaluate(expr) {
			evaluated.push(expr);
			if (expr.includes('.notice-container .notice')) {
				return undefined;
			}
			rectCalls += 1;
			if (rectCalls === 1) {
				return {
					found: true,
					visible: true,
					inViewport: true,
					disabled: false,
					occluded: true,
					occludedBy: { tag: 'div', id: '', className: 'notice-message', zIndex: 'auto' },
					occludedByNotice: true,
					x: 180,
					y: 42,
				};
			}
			return {
				found: true,
				visible: true,
				inViewport: true,
				disabled: false,
				occluded: true,
				occludedBy: { tag: 'div', id: '', className: 'modal-bg', zIndex: '50' },
				occludedByNotice: false,
				x: 180,
				y: 42,
			};
		},
	};

	await assert.rejects(
		() => physicalClick(client, input, '.lumina-chat__icon-btn'),
		/occluded by div\.modal-bg \[z-index=50\]/,
	);
	assert.equal(rectCalls, 2);
	assert.equal(evaluated.length, 3);
	assert.equal(input.clicks.length, 0);
});

test('physicalClickByFinder dismisses Obsidian notice and retries once when occluded by notice', async () => {
	const input = createMockInput();
	const evaluated = [];
	let noticeDismissed = false;
	const client = {
		async evaluate(expr) {
			evaluated.push(expr);
			if (expr.includes('.notice-container .notice')) {
				noticeDismissed = true;
				return undefined;
			}
			return {
				found: true,
				visible: true,
				inViewport: true,
				disabled: false,
				occluded: !noticeDismissed,
				occludedBy: noticeDismissed
					? null
					: { tag: 'div', id: '', className: 'notice-message', zIndex: 'auto' },
				occludedByNotice: !noticeDismissed,
				x: 220,
				y: 55,
			};
		},
	};

	await physicalClickByFinder(
		client,
		input,
		`document.querySelector('.item')`,
		'동적 메뉴 항목',
	);
	assert.equal(noticeDismissed, true);
	assert.equal(evaluated.length, 3);
	assert.deepEqual(input.clicks, [{ x: 220, y: 55 }]);
});
