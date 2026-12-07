/**
 * 라이트/다크 테마 전환 시 WCAG 명도 대비(contrast ratio) 자동 검증 헬퍼.
 * - `getComputedStyle` 기반 전경색(color)과 조상 체인 알파 합성 배경색을 계산하여
 *   WCAG 2.1 기준(기본 4.5:1) 미달 요소를 탐지합니다.
 */

/**
 * `rgb(r, g, b)` 또는 `rgba(r, g, b, a)` CSS 색상 문자열을 파싱합니다.
 * @param {string} str
 * @returns {{ r: number, g: number, b: number, a: number } | null}
 */
export function parseCssColor(str) {
	if (!str || typeof str !== 'string') return null;
	const trimmed = str.trim().toLowerCase();
	if (trimmed === 'transparent') {
		return { r: 0, g: 0, b: 0, a: 0 };
	}
	const match = trimmed.match(
		/^rgba?\(\s*([0-9.]+)\s*,\s*([0-9.]+)\s*,\s*([0-9.]+)(?:\s*[,/]\s*([0-9.]+))?\s*\)$/,
	);
	if (!match) return null;
	const r = Math.max(0, Math.min(255, Number(match[1])));
	const g = Math.max(0, Math.min(255, Number(match[2])));
	const b = Math.max(0, Math.min(255, Number(match[3])));
	const a = match[4] !== undefined ? Math.max(0, Math.min(1, Number(match[4]))) : 1;
	if (!Number.isFinite(r) || !Number.isFinite(g) || !Number.isFinite(b) || !Number.isFinite(a)) {
		return null;
	}
	return { r, g, b, a };
}

/**
 * 반투명 전경색(`fg`)을 불투명(또는 하위) 배경색(`bg`) 위에 알파 블렌딩 합성합니다.
 * @param {{ r: number, g: number, b: number, a: number }} fg
 * @param {{ r: number, g: number, b: number, a?: number }} bg
 * @returns {{ r: number, g: number, b: number, a: number }}
 */
export function compositeOver(fg, bg) {
	const a = fg.a ?? 1;
	const bgA = bg.a ?? 1;
	const outA = a + bgA * (1 - a);
	if (outA <= 0) {
		return { r: 0, g: 0, b: 0, a: 0 };
	}
	return {
		r: (fg.r * a + bg.r * bgA * (1 - a)) / outA,
		g: (fg.g * a + bg.g * bgA * (1 - a)) / outA,
		b: (fg.b * a + bg.b * bgA * (1 - a)) / outA,
		a: outA,
	};
}

/**
 * sRGB 색상의 WCAG 상대 휘도(relative luminance, 0~1)를 계산합니다.
 * @param {{ r: number, g: number, b: number }} color
 * @returns {number}
 */
export function relativeLuminance(color) {
	const toLinear = (c8) => {
		const s = c8 / 255;
		return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
	};
	return 0.2126 * toLinear(color.r) + 0.7152 * toLinear(color.g) + 0.0722 * toLinear(color.b);
}

/**
 * 전경색과 배경색의 WCAG 2.1 명도 대비비(1~21)를 계산합니다.
 * @param {{ r: number, g: number, b: number, a?: number }} fg
 * @param {{ r: number, g: number, b: number, a?: number }} bg
 * @returns {number}
 */
export function contrastRatio(fg, bg) {
	const compositedFg = (fg.a ?? 1) < 1 ? compositeOver({ ...fg, a: fg.a ?? 1 }, bg) : fg;
	const l1 = relativeLuminance(compositedFg);
	const l2 = relativeLuminance(bg);
	const lighter = Math.max(l1, l2);
	const darker = Math.min(l1, l2);
	return (lighter + 0.05) / (darker + 0.05);
}

/**
 * CDP 클라이언트에서 지정된 셀렉터 목록의 실제 가시 요소들을 조회해
 * 전경색과 유효 배경색의 WCAG 명도 대비비를 평가합니다.
 * @param {{ evaluate: Function }} client
 * @param {string[]} selectors
 * @param {number} [minRatio=4.5]
 * @returns {Promise<{ checked: Array<{ selector: string, ratio: number, fg: string, bg: string, text: string }>, failures: Array<{ selector: string, ratio: number, fg: string, bg: string, text: string }> }>}
 */
export async function evaluateElementsContrast(client, selectors, minRatio = 4.5) {
	const samples = await client.evaluate(`(() => {
		const isLightTheme = document.body.classList.contains('theme-light');
		const fallbackBg = isLightTheme ? 'rgb(255, 255, 255)' : 'rgb(30, 30, 30)';

		const parseRgba = (str) => {
			if (!str) return null;
			const t = str.trim().toLowerCase();
			if (t === 'transparent') return { r: 0, g: 0, b: 0, a: 0 };
			const m = t.match(/^rgba?\\(\\s*([0-9.]+)\\s*,\\s*([0-9.]+)\\s*,\\s*([0-9.]+)(?:\\s*[,/]\\s*([0-9.]+))?\\s*\\)$/);
			if (!m) return null;
			return {
				r: Number(m[1]),
				g: Number(m[2]),
				b: Number(m[3]),
				a: m[4] !== undefined ? Number(m[4]) : 1,
			};
		};

		const blend = (fg, bg) => {
			const a = fg.a;
			return {
				r: fg.r * a + bg.r * (1 - a),
				g: fg.g * a + bg.g * (1 - a),
				b: fg.b * a + bg.b * (1 - a),
				a: 1,
			};
		};

		const results = [];
		for (const selector of ${JSON.stringify(selectors)}) {
			const candidates = Array.from(document.querySelectorAll(selector));
			const el = candidates.find((node) => {
				const r = node.getBoundingClientRect();
				const cs = getComputedStyle(node);
				return r.width > 0 && r.height > 0 && cs.visibility !== 'hidden' && cs.display !== 'none';
			});
			if (!el) continue;

			const cs = getComputedStyle(el);
			const layers = [];
			let cur = el;
			while (cur) {
				const bgStr = getComputedStyle(cur).backgroundColor;
				const parsed = parseRgba(bgStr);
				if (parsed && parsed.a > 0) {
					layers.push(parsed);
					if (parsed.a >= 0.999) break;
				}
				cur = cur.parentElement;
			}
			let bg = parseRgba(fallbackBg);
			for (let i = layers.length - 1; i >= 0; i--) {
				bg = blend(layers[i], bg);
			}
			const effBg = 'rgb(' + Math.round(bg.r) + ', ' + Math.round(bg.g) + ', ' + Math.round(bg.b) + ')';
			results.push({
				selector,
				fg: cs.color,
				bg: effBg,
				text: (el.textContent || el.getAttribute('placeholder') || '').trim().slice(0, 40),
			});
		}
		return results;
	})()`);

	const checked = [];
	const failures = [];
	for (const item of samples || []) {
		const fg = parseCssColor(item.fg);
		const bg = parseCssColor(item.bg);
		if (!fg || !bg) continue;
		const ratio = Number(contrastRatio(fg, bg).toFixed(2));
		const entry = {
			selector: item.selector,
			ratio,
			fg: item.fg,
			bg: item.bg,
			text: item.text || '',
		};
		checked.push(entry);
		if (ratio < minRatio) {
			failures.push(entry);
		}
	}

	return { checked, failures };
}
