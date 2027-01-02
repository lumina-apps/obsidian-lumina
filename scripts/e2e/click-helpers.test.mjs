import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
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

test('physicalClick evaluates occlusion accurately against self, descendant, ancestor, and unrelated overlay', async () => {
	function makeDomClient(resolveTopEl) {
		const ancestor = {
			tagName: 'DIV',
			id: 'clip-wrapper',
			className: 'overflow-clip',
			contains(node) {
				return node === ancestor || node === target || node === child;
			},
			closest: () => null,
		};
		const child = {
			tagName: 'SVG',
			id: '',
			className: 'lucide-icon',
			contains(node) {
				return node === child;
			},
			closest: () => null,
		};
		const overlay = {
			tagName: 'DIV',
			id: '',
			className: 'backdrop-overlay',
			contains(node) {
				return node === overlay;
			},
			closest: () => null,
		};
		const target = {
			tagName: 'BUTTON',
			id: 'target-btn',
			className: 'mod-cta',
			disabled: false,
			scrollIntoView() {},
			getBoundingClientRect() {
				return { left: 100, top: 200, width: 80, height: 32 };
			},
			getAttribute() {
				return null;
			},
			contains(node) {
				return node === target || node === child;
			},
			closest: () => null,
		};

		const nodes = { target, child, ancestor, overlay };
		return {
			async evaluate(expr) {
				const sandbox = {
					window: { innerWidth: 1280, innerHeight: 800 },
					document: {
						querySelector: () => target,
						elementFromPoint: () => resolveTopEl(nodes),
					},
					getComputedStyle: () => ({
						visibility: 'visible',
						display: 'block',
						pointerEvents: 'auto',
						zIndex: '10',
					}),
				};
				return vm.runInNewContext(expr, sandbox);
			},
		};
	}

	// 1. 자기 자신(topEl === el) -> 성공
	const inputSelf = createMockInput();
	await physicalClick(makeDomClient((n) => n.target), inputSelf, '#target-btn');
	assert.deepEqual(inputSelf.clicks, [{ x: 140, y: 216 }]);

	// 2. 자식 요소(el.contains(topEl)) -> 성공
	const inputChild = createMockInput();
	await physicalClick(makeDomClient((n) => n.child), inputChild, '#target-btn');
	assert.deepEqual(inputChild.clicks, [{ x: 140, y: 216 }]);

	// 3. 조상 요소(topEl.contains(el), 예: overflow: hidden 클리핑/오버레이) -> 가림 에러
	const inputAncestor = createMockInput();
	await assert.rejects(
		() => physicalClick(makeDomClient((n) => n.ancestor), inputAncestor, '#target-btn'),
		/가려져 있습니다: #target-btn \(occluded by div#clip-wrapper\.overflow-clip \[z-index=10\]\)/,
	);
	assert.equal(inputAncestor.clicks.length, 0);

	// 4. 무관한 형제/오버레이 요소 -> 가림 에러
	const inputOverlay = createMockInput();
	await assert.rejects(
		() => physicalClick(makeDomClient((n) => n.overlay), inputOverlay, '#target-btn'),
		/가려져 있습니다: #target-btn \(occluded by div\.backdrop-overlay \[z-index=10\]\)/,
	);
	assert.equal(inputOverlay.clicks.length, 0);
});
