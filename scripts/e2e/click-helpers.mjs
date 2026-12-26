/**
 * E2E 물리 클릭 및 z-index 가림(`elementFromPoint`) 검증 헬퍼.
 * - `el.click()` 대신 실제 사용자가 클릭할 수 있는 좌표인지(가시성, 뷰포트, disabled, 상단 가림 요소) 검증 후
 *   CDP `Input.dispatchMouseEvent` 좌표를 클릭합니다.
 */

/**
 * 가림 요소 메타데이터를 사람이 읽기 쉬운 설명 문자열로 변환합니다.
 */
function formatOccludedBy(occludedBy) {
	if (!occludedBy) return 'unknown element';
	const tag = occludedBy.tag || 'element';
	const id = occludedBy.id ? `#${occludedBy.id}` : '';
	const classes = occludedBy.className
		? '.' + String(occludedBy.className).trim().split(/\s+/).filter(Boolean).slice(0, 3).join('.')
		: '';
	const zIndex = occludedBy.zIndex ? ` [z-index=${occludedBy.zIndex}]` : '';
	return `${tag}${id}${classes}${zIndex}`;
}

/**
 * 브라우저가 반환한 클릭 대상 직사각형/가림 상태를 검증합니다.
 */
function assertClickableRect(rect, label) {
	if (!rect || !rect.found) {
		throw new Error(`물리 클릭 대상 요소를 찾을 수 없습니다: ${label}`);
	}
	if (!rect.visible) {
		throw new Error(`물리 클릭 대상 요소가 화면에 보이지 않습니다: ${label}`);
	}
	if (!rect.inViewport) {
		throw new Error(`물리 클릭 대상 요소가 뷰포트 밖에 있습니다: ${label}`);
	}
	if (rect.disabled) {
		throw new Error(`물리 클릭 대상 요소가 비활성화(disabled) 상태입니다: ${label}`);
	}
	if (rect.occluded) {
		throw new Error(
			`물리 클릭 대상 요소가 다른 요소에 가려져 있습니다: ${label} (occluded by ${formatOccludedBy(rect.occludedBy)})`,
		);
	}
}

/**
 * Obsidian 우측 상단 토스트 알림(.notice-container .notice)이 사이드바 헤더 버튼 등을
 * 일시적으로 가리는 경우를 방지하기 위해 토스트를 닫고 제거합니다.
 * @param {{ evaluate: Function }} client
 */
export async function dismissObsidianNotices(client) {
	await client.evaluate(`(() => {
		document.querySelectorAll('.notice-container .notice, .notice').forEach((n) => {
			try { n.click(); } catch {}
			n.remove();
		});
	})()`).catch(() => {});
}

/**
 * 대상 DOM 표현식(`elExpr`)의 클릭 가능 여부와 가림 상태를 검사하고,
 * 토스트 알림에 가려진 경우 1회 닫고 재검사한 뒤 CDP 물리 클릭을 수행합니다.
 * @param {{ evaluate: Function }} client
 * @param {{ clickCoords: Function }} input
 * @param {string} elExpr
 * @param {string} label
 * @param {{ checkOcclusion?: boolean, dismissNotices?: boolean }} [options]
 */
async function performPhysicalClick(client, input, elExpr, label, options = {}) {
	const { checkOcclusion = true, dismissNotices = true } = options;
	const evaluateRect = () =>
		client.evaluate(`(() => {
			const el = ${elExpr};
			if (!el) return { found: false };
			el.scrollIntoView({ block: 'center', inline: 'center' });
			const r = el.getBoundingClientRect();
			const cs = getComputedStyle(el);
			const x = r.left + r.width / 2;
			const y = r.top + r.height / 2;
			const visible = r.width > 0 && r.height > 0 && cs.visibility !== 'hidden' && cs.display !== 'none' && cs.pointerEvents !== 'none';
			const inViewport = x >= 0 && y >= 0 && x <= window.innerWidth && y <= window.innerHeight;
			const disabled = Boolean(el.disabled) || el.getAttribute('aria-disabled') === 'true';
			let occluded = false;
			let occludedBy = null;
			let occludedByNotice = false;
			if (${Boolean(checkOcclusion)} && visible && inViewport) {
				const topEl = document.elementFromPoint(x, y);
				occluded = !topEl || (topEl !== el && !el.contains(topEl) && !topEl.contains(el));
				if (occluded && topEl) {
					occludedBy = {
						tag: topEl.tagName.toLowerCase(),
						id: topEl.id || '',
						className: typeof topEl.className === 'string' ? topEl.className : '',
						zIndex: getComputedStyle(topEl).zIndex,
					};
					occludedByNotice = Boolean(
						topEl.closest?.('.notice-container, .notice, .notice-message') &&
							!el.closest?.('.notice-container, .notice, .notice-message'),
					);
				}
			}
			return {
				found: true,
				visible,
				inViewport,
				disabled,
				occluded,
				occludedBy,
				occludedByNotice,
				x,
				y,
			};
		})()`);

	let rect = await evaluateRect();
	if (dismissNotices && rect?.occluded && rect.occludedByNotice) {
		await dismissObsidianNotices(client);
		rect = await evaluateRect();
	}

	assertClickableRect(rect, label);
	await input.clickCoords(rect.x, rect.y);
	return { x: rect.x, y: rect.y };
}

/**
 * CSS 셀렉터로 찾은 요소가 가려지지 않았는지 검사한 뒤 CDP 물리 클릭을 수행합니다.
 * @param {{ evaluate: Function }} client
 * @param {{ clickCoords: Function }} input
 * @param {string} selector
 * @param {{ checkOcclusion?: boolean, dismissNotices?: boolean }} [options]
 */
export async function physicalClick(client, input, selector, options = {}) {
	return performPhysicalClick(
		client,
		input,
		`document.querySelector(${JSON.stringify(selector)})`,
		selector,
		options,
	);
}

/**
 * 동적 탐색 표현식(`evalFinderExpr`, 요소 또는 null 반환)으로 찾은 요소에
 * 가림 검사를 적용한 뒤 CDP 물리 클릭을 수행합니다.
 * @param {{ evaluate: Function }} client
 * @param {{ clickCoords: Function }} input
 * @param {string} evalFinderExpr - 브라우저 컨텍스트에서 HTMLElement | null 을 반환하는 표현식
 * @param {string} description - 에러 메시지용 요소 설명
 * @param {{ checkOcclusion?: boolean, dismissNotices?: boolean }} [options]
 */
export async function physicalClickByFinder(client, input, evalFinderExpr, description, options = {}) {
	return performPhysicalClick(client, input, `(${evalFinderExpr})`, description, options);
}
