/** 개행 포함 텍스트 → DocumentFragment (Setting.setDesc() 용) */
export function createMultilineDesc(text: string): DocumentFragment {
	return createFragment((frag) => {
		text.split('\n').forEach((line, i) => {
			if (i > 0) {
				frag.createEl('br');
			}
			frag.append(line);
		});
	});
}

/** feature-card 생성 (MCP 탭용) */
export function createFeatureCard(el: HTMLElement, active: boolean): HTMLDivElement {
	const cls = 'lumina-feature-card' + (active ? ' is-active' : '');
	return el.createDiv({ cls });
}

/** 중앙 정렬된 버튼 컨테이너 생성 */
export function createButtonContainer(el: HTMLElement, cls: string): HTMLDivElement {
	const container = el.createDiv({ cls });
	container.setCssStyles({ display: 'flex', justifyContent: 'center', margin: '10px 0' });
	return container;
}

import { icon } from './iconAction';

/** Svelte use: 액션 — setIcon(node, iconId) 호출 및 반응형 업데이트 지원 */
export const iconAction = icon;

/** Svelte use: 액션 — 요소 외부 클릭 감지 */
export function clickOutside(node: HTMLElement, callback: () => void) {
	function handler(e: MouseEvent) {
		const path = e.composedPath ? e.composedPath() : [];
		if (path.includes(node) || node.contains(e.target as Node)) {
			return;
		}
		callback();
	}
	const timer = window.setTimeout(() => {
		activeDocument.addEventListener('click', handler);
	}, 0);
	return {
		destroy() {
			window.clearTimeout(timer);
			activeDocument.removeEventListener('click', handler);
		},
	};
}

/**
 * Obsidian 모바일(Capacitor)이 `:root` 또는 `body`에 주입하는 `--keyboard-height` CSS 변수 값을 px 정수로 읽어옵니다.
 */
export function readObsidianKeyboardHeight(): number {
	if (typeof window === 'undefined' || typeof document === 'undefined') return 0;
	const docEl = document.documentElement;
	if (!docEl) return 0;
	const inlineVal =
		docEl.style?.getPropertyValue('--keyboard-height') ||
		document.body?.style?.getPropertyValue('--keyboard-height') ||
		'';
	const raw =
		inlineVal.trim() ||
		window.getComputedStyle(docEl).getPropertyValue('--keyboard-height').trim();
	const parsed = Number.parseFloat(raw);
	return Number.isFinite(parsed) && parsed > 0 ? Math.round(parsed) : 0;
}
