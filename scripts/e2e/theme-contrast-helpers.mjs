/**
 * 라이트/다크 테마 전환 시 WCAG 명도 대비(contrast ratio) 자동 검증 헬퍼.
 * - `getComputedStyle` 기반 전경색(color)과 조상 체인 알파 합성 배경색을 계산하여
 *   WCAG 2.1 기준(기본 4.5:1) 미달 요소를 탐지합니다.
 */

/**
 * 알파값 문자열(소수 또는 백분율)을 0~1 범위 숫자로 변환합니다.
 * @param {string | undefined} raw
 * @returns {number}
 */
function parseAlphaValue(raw) {
	if (raw === undefined) return 1;
	const s = raw.trim();
	if (s.endsWith('%')) {
		const pct = Number(s.slice(0, -1));
		return Number.isFinite(pct) ? Math.max(0, Math.min(1, pct / 100)) : NaN;
	}
	const num = Number(s);
	return Number.isFinite(num) ? Math.max(0, Math.min(1, num)) : NaN;
}

/**
 * `rgb(...)`, `rgba(...)`, `color(srgb ...)` CSS 색상 문자열을 파싱합니다.
 * @param {string} str
 * @returns {{ r: number, g: number, b: number, a: number } | null}
 */
export function parseCssColor(str) {
	if (!str || typeof str !== 'string') return null;
	const trimmed = str.trim().toLowerCase();
	if (trimmed === 'transparent') {
		return { r: 0, g: 0, b: 0, a: 0 };
	}

	// 쉼표 구분 rgb(r, g, b) / rgba(r, g, b, a) 및 공백 구분 CSS Color 4 rgb(r g b / a) 지원
	const rgbMatch = trimmed.match(
		/^rgba?\(\s*([0-9.]+)\s*(?:,\s*|\s+)([0-9.]+)\s*(?:,\s*|\s+)([0-9.]+)(?:\s*[,/]\s*([0-9.]+%?))?\s*\)$/,
	);
	if (rgbMatch) {
		const r = Math.max(0, Math.min(255, Number(rgbMatch[1])));
		const g = Math.max(0, Math.min(255, Number(rgbMatch[2])));
		const b = Math.max(0, Math.min(255, Number(rgbMatch[3])));
		const a = parseAlphaValue(rgbMatch[4]);
		if (!Number.isFinite(r) || !Number.isFinite(g) || !Number.isFinite(b) || !Number.isFinite(a)) {
			return null;
		}
		return { r, g, b, a };
	}

	// color(srgb r g b) / color(srgb r g b / a) 지원
	const srgbMatch = trimmed.match(
		/^color\(\s*srgb\s+([0-9.]+%?)\s+([0-9.]+%?)\s+([0-9.]+%?)(?:\s*\/\s*([0-9.]+%?))?\s*\)$/,
	);
	if (srgbMatch) {
		const parseSrgbChannel = (raw) => {
			if (raw.endsWith('%')) {
				const pct = Number(raw.slice(0, -1));
				return Number.isFinite(pct) ? Math.max(0, Math.min(255, (pct / 100) * 255)) : NaN;
			}
			const unit = Number(raw);
			return Number.isFinite(unit) ? Math.max(0, Math.min(255, unit * 255)) : NaN;
		};
		const r = parseSrgbChannel(srgbMatch[1]);
		const g = parseSrgbChannel(srgbMatch[2]);
		const b = parseSrgbChannel(srgbMatch[3]);
		const a = parseAlphaValue(srgbMatch[4]);
		if (!Number.isFinite(r) || !Number.isFinite(g) || !Number.isFinite(b) || !Number.isFinite(a)) {
			return null;
		}
		return { r, g, b, a };
	}

	return null;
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
 * @returns {Promise<{ checked: Array<{ selector: string, ratio: number, fg: string, bg: string, text: string }>, failures: Array<{ selector: string, ratio: number, fg: string, bg: string, text: string, reason?: string }>, unparsed: Array<{ selector: string, ratio: number, fg: string, bg: string, text: string, reason: string }> }>}
 */
export async function evaluateElementsContrast(client, selectors, minRatio = 4.5) {
	const samples = await client.evaluate(`(() => {
		const isLightTheme = document.body.classList.contains('theme-light');
		const fallbackBg = isLightTheme ? 'rgb(255, 255, 255)' : 'rgb(30, 30, 30)';

		const parseAlpha = (raw) => {
			if (raw === undefined) return 1;
			const s = raw.trim();
			if (s.endsWith('%')) return Math.max(0, Math.min(1, Number(s.slice(0, -1)) / 100));
			return Math.max(0, Math.min(1, Number(s)));
		};

		const parseRgba = (str) => {
			if (!str) return null;
			const t = str.trim().toLowerCase();
			if (t === 'transparent') return { r: 0, g: 0, b: 0, a: 0 };
			const m = t.match(/^rgba?\\(\\s*([0-9.]+)\\s*(?:,\\s*|\\s+)([0-9.]+)\\s*(?:,\\s*|\\s+)([0-9.]+)(?:\\s*[,/]\\s*([0-9.]+%?))?\\s*\\)$/);
			if (m) {
				return {
					r: Number(m[1]),
					g: Number(m[2]),
					b: Number(m[3]),
					a: parseAlpha(m[4]),
				};
			}
			const srgb = t.match(/^color\\(\\s*srgb\\s+([0-9.]+%?)\\s+([0-9.]+%?)\\s+([0-9.]+%?)(?:\\s*\\/\\s*([0-9.]+%?))?\\s*\\)$/);
			if (srgb) {
				const ch = (raw) => raw.endsWith('%') ? (Number(raw.slice(0, -1)) / 100) * 255 : Number(raw) * 255;
				return {
					r: Math.max(0, Math.min(255, ch(srgb[1]))),
					g: Math.max(0, Math.min(255, ch(srgb[2]))),
					b: Math.max(0, Math.min(255, ch(srgb[3]))),
					a: parseAlpha(srgb[4]),
				};
			}
			return null;
		};

		let colorCtx = null;
		const getColorCtx = () => {
			if (!colorCtx) {
				const canvas = document.createElement('canvas');
				canvas.width = 1;
				canvas.height = 1;
				colorCtx = canvas.getContext('2d', { willReadFrequently: true });
			}
			return colorCtx;
		};

		// oklch/hsl/color-mix 등 비-rgb 포맷은 1x1 캔버스로 sRGB 픽셀값으로 정규화
		const resolveCssColorToRgba = (str) => {
			const direct = parseRgba(str);
			if (direct) return direct;
			if (!str || typeof str !== 'string') return null;
			const ctx = getColorCtx();
			if (!ctx) return null;
			try {
				ctx.fillStyle = '#010203';
				const sentinel1 = ctx.fillStyle;
				ctx.fillStyle = str;
				if (ctx.fillStyle === sentinel1) {
					ctx.fillStyle = '#040506';
					const sentinel2 = ctx.fillStyle;
					ctx.fillStyle = str;
					if (ctx.fillStyle === sentinel2) return null;
				}
				ctx.clearRect(0, 0, 1, 1);
				ctx.fillRect(0, 0, 1, 1);
				const px = ctx.getImageData(0, 0, 1, 1).data;
				return {
					r: px[0],
					g: px[1],
					b: px[2],
					a: Number((px[3] / 255).toFixed(4)),
				};
			} catch {
				return null;
			}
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

		const formatRgba = (c) =>
			c.a < 1
				? 'rgba(' + Math.round(c.r) + ', ' + Math.round(c.g) + ', ' + Math.round(c.b) + ', ' + c.a + ')'
				: 'rgb(' + Math.round(c.r) + ', ' + Math.round(c.g) + ', ' + Math.round(c.b) + ')';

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
			const fgResolved = resolveCssColorToRgba(cs.color);
			const layers = [];
			let unparsedBg = null;
			let cur = el;
			while (cur) {
				const bgStr = getComputedStyle(cur).backgroundColor;
				const parsed = resolveCssColorToRgba(bgStr);
				if (!parsed && bgStr) {
					unparsedBg = bgStr;
					break;
				}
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
			const effBg = unparsedBg || ('rgb(' + Math.round(bg.r) + ', ' + Math.round(bg.g) + ', ' + Math.round(bg.b) + ')');
			results.push({
				selector,
				fg: fgResolved ? formatRgba(fgResolved) : cs.color,
				bg: effBg,
				text: (el.textContent || el.getAttribute('placeholder') || '').trim().slice(0, 40),
			});
		}
		return results;
	})()`);

	const checked = [];
	const failures = [];
	const unparsed = [];
	for (const item of samples || []) {
		const fg = parseCssColor(item.fg);
		const bg = parseCssColor(item.bg);
		if (!fg || !bg) {
			const unparsedEntry = {
				selector: item.selector,
				ratio: 0,
				fg: item.fg,
				bg: item.bg,
				text: item.text || '',
				reason: 'unparseable-color',
			};
			unparsed.push(unparsedEntry);
			failures.push(unparsedEntry);
			continue;
		}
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

	return { checked, failures, unparsed };
}
