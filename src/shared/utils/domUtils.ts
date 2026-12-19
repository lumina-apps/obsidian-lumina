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

/** 문서별로 현재 열려 있는 clickOutside 팝업의 닫기 콜백을 추적 (상호 배타 보장) */
const activeClickOutsideClosersByDoc = new WeakMap<Document, Set<() => void>>();

/** Svelte use: 액션 — 요소 외부 클릭 감지 및 다른 팝업과의 상호 배타 처리 */
export function clickOutside(node: HTMLElement, callback: () => void) {
	const doc = node.ownerDocument ?? activeDocument;
	let activeClosers = activeClickOutsideClosersByDoc.get(doc);
	if (!activeClosers) {
		activeClosers = new Set();
		activeClickOutsideClosersByDoc.set(doc, activeClosers);
	}

	// 새 팝업이 열릴 때 이미 열려 있던 다른 팝업을 먼저 닫아 동시 표시를 방지
	for (const closeOther of Array.from(activeClosers)) {
		closeOther();
	}

	let currentCallback = callback;
	const closeSelf = () => {
		activeClosers.delete(closeSelf);
		currentCallback();
	};
	activeClosers.add(closeSelf);

	let pointerStartedInside = false;

	function isInside(e: Event): boolean {
		const path = e.composedPath ? e.composedPath() : [];
		return path.includes(node) || node.contains(e.target as Node);
	}

	function handlePointerDown(e: Event) {
		pointerStartedInside = isInside(e);
	}

	function handlePointerCancel() {
		pointerStartedInside = false;
	}

	function handleClick(e: MouseEvent) {
		const startedInside = pointerStartedInside;
		pointerStartedInside = false;
		if (startedInside || isInside(e)) {
			return;
		}
		closeSelf();
	}

	const timer = window.setTimeout(() => {
		doc.addEventListener('pointerdown', handlePointerDown, true);
		doc.addEventListener('pointercancel', handlePointerCancel, true);
		doc.addEventListener('click', handleClick);
	}, 0);

	return {
		update(nextCallback: () => void) {
			currentCallback = nextCallback;
		},
		destroy() {
			window.clearTimeout(timer);
			activeClosers.delete(closeSelf);
			doc.removeEventListener('pointerdown', handlePointerDown, true);
			doc.removeEventListener('pointercancel', handlePointerCancel, true);
			doc.removeEventListener('click', handleClick);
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
