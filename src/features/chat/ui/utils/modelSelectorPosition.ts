/**
 * 모델 선택 드롭다운의 위치 계산에 필요한 사각형 정보
 */
export interface DropdownRectLike {
	left: number;
	right: number;
	width: number;
}

/**
 * 데스크탑 모델 선택 드롭다운 위치 계산 파라미터
 */
export interface DesktopDropdownPositionParams {
	triggerRect: DropdownRectLike;
	hostRect: DropdownRectLike | null;
	dropdownAlign: "left" | "right";
	preferredWidth?: number;
	edgePadding?: number;
}

/**
 * 모바일 모델 선택 드롭다운의 뷰포트 기준 사각형 정보
 */
export interface MobileDropdownRectLike {
	top: number;
	bottom: number;
	left: number;
	right: number;
	width: number;
}

/**
 * 모바일 모델 선택 드롭다운 위치 계산 파라미터
 */
export interface MobileDropdownPositionParams {
	triggerRect: MobileDropdownRectLike;
	hostRect: DropdownRectLike | null;
	dropdownAlign: "left" | "right";
	viewportWidth: number;
	viewportHeight: number;
	visualViewportTop?: number;
	visualViewportBottom?: number;
	keyboardHeight?: number;
	preferredWidth?: number;
	edgePadding?: number;
}

/**
 * 데스크탑 환경에서 모델 선택 드롭다운이 호스트 컨테이너(.lumina-chat, .lumina-split-root)
 * 좌우 경계를 벗어나 잘리지 않도록 트리거 기준 인라인 스타일을 계산합니다.
 */
export function computeDesktopModelDropdownStyle({
	triggerRect,
	hostRect,
	dropdownAlign,
	preferredWidth = 360,
	edgePadding = 8,
}: DesktopDropdownPositionParams): string | undefined {
	if (!hostRect || hostRect.width <= 0) {
		return undefined;
	}

	const availableWidth = Math.floor(hostRect.width - edgePadding * 2);
	if (availableWidth <= 0) {
		return undefined;
	}

	const dropdownWidth = Math.min(preferredWidth, availableWidth);
	const relLeft = triggerRect.left - hostRect.left;
	const relRight = triggerRect.right - hostRect.left;
	const rawLeft = dropdownAlign === "left" ? relLeft : relRight - dropdownWidth;
	const minLeft = edgePadding;
	const maxLeft = Math.max(edgePadding, hostRect.width - edgePadding - dropdownWidth);
	const clampedLeft = Math.max(minLeft, Math.min(rawLeft, maxLeft));
	const offsetLeft = Math.round(clampedLeft - relLeft);

	return `left: ${offsetLeft}px; right: auto; width: ${dropdownWidth}px; max-width: ${availableWidth}px;`;
}

/**
 * 모바일 환경(document.body 포털 + position: fixed)에서 뷰포트 좌표 및
 * visualViewport / 가상 키보드 높이를 반영해 드롭다운 인라인 스타일을 계산합니다.
 */
export function computeMobileModelDropdownStyle({
	triggerRect,
	hostRect,
	dropdownAlign,
	viewportWidth,
	viewportHeight,
	visualViewportTop,
	visualViewportBottom,
	keyboardHeight = 0,
	preferredWidth = 360,
	edgePadding = 12,
}: MobileDropdownPositionParams): string {
	const safeViewportW = viewportWidth > 0 ? viewportWidth : 390;
	const safeViewportH = viewportHeight > 0 ? viewportHeight : 844;
	const visibleTop = Math.max(0, visualViewportTop ?? 0);
	const vvBottom = visualViewportBottom ?? safeViewportH;
	const obsidianBottom =
		keyboardHeight > 0
			? Math.max(visibleTop + 120, safeViewportH - keyboardHeight)
			: safeViewportH;
	const visibleBottom = Math.min(safeViewportH, vvBottom, obsidianBottom);

	// 수평 좌표는 항상 뷰포트 기준으로 계산
	let dropdownWidth: number;
	let clampedLeft: number;
	if (safeViewportW > 600) {
		let boundLeft = edgePadding;
		let boundRight = safeViewportW - edgePadding;
		if (hostRect && hostRect.width > 0) {
			const nextLeft = Math.max(edgePadding, hostRect.left + edgePadding);
			const nextRight = Math.min(safeViewportW - edgePadding, hostRect.right - edgePadding);
			if (nextRight - nextLeft >= 160) {
				boundLeft = nextLeft;
				boundRight = nextRight;
			}
		}
		const availableWidth = Math.max(160, Math.floor(boundRight - boundLeft));
		dropdownWidth = Math.min(preferredWidth, availableWidth);
		const rawLeft =
			dropdownAlign === "left"
				? triggerRect.left
				: triggerRect.right - dropdownWidth;
		clampedLeft = Math.max(boundLeft, Math.min(rawLeft, boundRight - dropdownWidth));
	} else {
		dropdownWidth = Math.max(160, Math.floor(safeViewportW - edgePadding * 2));
		clampedLeft = edgePadding;
	}

	// 수직 좌표는 가시 영역과 가상 키보드를 고려해 필요 시 위쪽으로 반전
	const spaceBelow = visibleBottom - triggerRect.bottom - 8;
	const spaceAbove = triggerRect.top - visibleTop - 8;
	const openUpward = spaceBelow < 180 && spaceAbove > spaceBelow;
	const widthStyle = `left: ${Math.round(clampedLeft)}px; right: auto; width: ${Math.round(dropdownWidth)}px; max-width: calc(100vw - ${edgePadding * 2}px);`;

	if (openUpward && spaceAbove >= 140) {
		const bottom = Math.max(8, Math.round(safeViewportH - triggerRect.top + 4));
		const maxHeight = Math.min(360, Math.max(140, Math.floor(spaceAbove)));
		return `top: auto; bottom: ${bottom}px; ${widthStyle} max-height: ${maxHeight}px;`;
	}

	const top =
		triggerRect.bottom > 0
			? Math.round(Math.max(visibleTop + 4, triggerRect.bottom + 4))
			: 56;
	const maxHeight = Math.min(360, Math.max(140, Math.floor(visibleBottom - top - 8)));
	return `top: ${top}px; bottom: auto; ${widthStyle} max-height: ${maxHeight}px;`;
}
