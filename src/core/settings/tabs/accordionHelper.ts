/**
 * accordionHelper.ts — 설정 화면 아코디언 카드 및 인라인 고급 설정 접기 헬퍼
 */

import { setIcon } from 'obsidian';
import type { LuminaSettingTab } from '../settingTab';
import { t } from '../../../shared/locales/helpers';

/** 기능별 아코디언 카드 옵션 */
export interface AccordionCardOptions {
	/** 세션 접힘 상태 저장용 고유 식별자 */
	id: string;
	/** 카드 헤더 제목 */
	title: string;
	/** 헤더 제목 아래에 표시할 현재 설정 요약 */
	summary?: string;
	/** 헤더 우측 배지 텍스트 (예: ON / OFF) */
	badge?: string;
	/** 배지 활성 강조 여부 */
	badgeActive?: boolean;
	/** 추가 CSS 클래스 */
	cls?: string;
	/** 초기 기본 열림 여부 (기본값: false) */
	defaultOpen?: boolean;
	/** 설정 검색 매칭을 보조할 추가 키워드 */
	searchKeywords?: string;
}

/** 아코디언 카드 렌더 결과 및 헤더 요약 경량 업데이터 */
export interface AccordionCardHandle {
	/** 아코디언 본문 컨테이너 */
	body: HTMLElement;
	/** 전체 리렌더 없이 헤더 요약 텍스트만 갱신 (빈 문자열/undefined 전달 시 숨김) */
	updateSummary: (nextSummary?: string) => void;
	/** 전체 리렌더 없이 헤더 우측 배지 텍스트 및 활성 상태를 갱신 */
	updateBadge: (nextBadge: string, active: boolean) => void;
}

/**
 * 기능별 기본 접힘 `<details>` 아코디언 카드를 생성하고 본문 컨테이너와 요약 업데이터를 반환합니다.
 * 열림/닫힘 상태는 `tab.openSections`에 세션 단위로 보존됩니다.
 */
export function renderAccordionCard(
	tab: LuminaSettingTab,
	el: HTMLElement,
	options: AccordionCardOptions,
): AccordionCardHandle {
	const details = el.createEl('details', {
		cls: `lumina-accordion-card${options.cls ? ` ${options.cls}` : ''}`,
	});
	details.dataset.accordionId = options.id;
	if (options.searchKeywords) {
		details.dataset.searchKeywords = options.searchKeywords;
	}

	const summary = details.createEl('summary', { cls: 'lumina-accordion-card__header' });
	const chevron = summary.createSpan({ cls: 'lumina-accordion-card__chevron' });
	setIcon(chevron, 'chevron-right');

	const titles = summary.createDiv({ cls: 'lumina-accordion-card__titles' });
	titles.createSpan({ text: options.title, cls: 'lumina-accordion-card__title' });
	let summaryEl: HTMLSpanElement | null = options.summary
		? titles.createSpan({ text: options.summary, cls: 'lumina-accordion-card__summary' })
		: null;

	const updateSummary = (nextSummary?: string): void => {
		const normalized = nextSummary?.trim() ?? '';
		if (normalized) {
			if (!summaryEl) {
				summaryEl = titles.createSpan({ cls: 'lumina-accordion-card__summary' });
			}
			summaryEl.setText(normalized);
			summaryEl.setCssStyles({ display: '' });
		} else if (summaryEl) {
			summaryEl.setText('');
			summaryEl.setCssStyles({ display: 'none' });
		}
	};

	let badgeEl: HTMLSpanElement | null = options.badge
		? summary.createSpan({
				text: options.badge,
				cls: `lumina-accordion-card__badge${options.badgeActive ? ' is-active' : ''}`,
			})
		: null;

	const updateBadge = (nextBadge: string, active: boolean): void => {
		const trimmed = nextBadge.trim();
		if (!trimmed) {
			if (badgeEl) {
				badgeEl.setText('');
				badgeEl.setCssStyles({ display: 'none' });
			}
			return;
		}
		if (!badgeEl) {
			badgeEl = summary.createSpan({ cls: 'lumina-accordion-card__badge' });
		}
		badgeEl.setText(trimmed);
		badgeEl.setCssStyles({ display: '' });
		badgeEl.classList.toggle('is-active', active);
	};

	const body = details.createDiv({ cls: 'lumina-accordion-card__body' });

	const savedOpen = tab.openSections?.get(options.id);
	details.open = savedOpen ?? Boolean(options.defaultOpen);

	details.addEventListener('toggle', () => {
		// 검색 중 자동 펼침으로 인해 사용자의 세션 접힘 상태가 오염되지 않도록 보호
		if (!tab.searchQuery) {
			tab.openSections?.set(options.id, details.open);
		}
	});

	return { body, updateSummary, updateBadge };
}

/** 인라인 고급 설정 접기 옵션 */
export interface AdvancedDetailsOptions {
	/** 초기 기본 열림 여부 */
	defaultOpen?: boolean;
	/** 사용자 정의 요약 라벨 */
	label?: string;
	/** 설정 검색 매칭을 보조할 추가 키워드 */
	searchKeywords?: string;
}

/**
 * 섹션 하단에 인라인 `<details>` 형태의 고급 설정 접기 영역을 렌더링합니다.
 * 내부 항목이 하나도 생성되지 않으면 DOM에서 제거하고 `null`을 반환합니다.
 */
export function renderAdvancedDetails(
	tab: LuminaSettingTab,
	el: HTMLElement,
	id: string,
	renderBody: (bodyEl: HTMLElement) => void,
	options?: AdvancedDetailsOptions,
): HTMLDetailsElement | null {
	const details = el.createEl('details', { cls: 'lumina-advanced-details' });
	details.dataset.accordionId = id;
	if (options?.searchKeywords) {
		details.dataset.searchKeywords = options.searchKeywords;
	}

	const summary = details.createEl('summary', { cls: 'lumina-advanced-details__summary' });
	const chevron = summary.createSpan({ cls: 'lumina-advanced-details__chevron' });
	setIcon(chevron, 'chevron-right');
	const labelSpan = summary.createSpan({ cls: 'lumina-advanced-details__label' });

	const body = details.createDiv({ cls: 'lumina-advanced-details__body' });
	renderBody(body);

	const itemCount = body.querySelectorAll('.setting-item').length;
	if (itemCount === 0 && body.childElementCount === 0) {
		details.remove();
		return null;
	}

	labelSpan.setText(
		options?.label ??
		(itemCount > 0
			? t('settings.advancedSectionCount', { count: String(itemCount) })
			: t('settings.showAdvanced')),
	);

	const savedOpen = tab.openSections?.get(id);
	details.open = savedOpen ?? Boolean(options?.defaultOpen);

	details.addEventListener('toggle', () => {
		// 검색 중 자동 펼침으로 인해 사용자의 세션 접힘 상태가 오염되지 않도록 보호
		if (!tab.searchQuery) {
			tab.openSections?.set(id, details.open);
		}
	});

	return details;
}
