import { App, Modal, Notice, Platform, setIcon } from 'obsidian';
import { t } from '../locales/helpers';
import type { ProFeatureId, ProLicenseUiHandlers } from '../types/entitlement.types';
import {
	getVisibleViewportMetrics,
	subscribeMobileViewportEvents,
} from './mobileViewportUtils';

/** 업그레이드 모달 닫기 후 재오픈을 토스트로 완화하는 쿨다운 기간 (5분) */
export const PRO_MODAL_COOLDOWN_MS = 5 * 60 * 1000;

/** ProUpgradeModal 오픈 옵션 */
export interface ProUpgradeModalOptions {
	/** 강조할 핵심 Pro 기능 ID */
	focusFeature?: ProFeatureId;
	/** 모달 상단 컨텍스트 배너에 표시할 1줄 사유 메시지 */
	reasonMessage?: string;
	/** true이면 쿨다운과 무관하게 항상 모달을 즉시 오픈 */
	forceModal?: boolean;
}

/** notifyProFeatureLocked 토스트 표시 옵션 */
export interface ProLockedNoticeOptions {
	/** 토스트 유지 시간 (ms, 기본 5000ms) */
	durationMs?: number;
	/** 액션 버튼 강조 여부 (비동기 인터럽트용) */
	emphasized?: boolean;
	/** 토스트 버튼 클릭 시 모달 상단에 전달할 컨텍스트 메시지 */
	reasonMessage?: string;
}

let registeredHandlers: ProLicenseUiHandlers | null = null;
let lastDismissedAt: number | null = null;

/**
 * 코어 라이선스 매니저 핸들러를 등록합니다.
 * 레이어 역방향 의존성(shared -> core)을 피하기 위해 플러그인 초기화 시 주입받습니다.
 */
export function registerProLicenseUiHandlers(handlers: ProLicenseUiHandlers | null): void {
	registeredHandlers = handlers;
}

/**
 * 업그레이드 모달 쿨다운 타임스탬프를 초기화합니다.
 */
export function resetProUpgradeModalCooldown(): void {
	lastDismissedAt = null;
}

function normalizeModalOptions(
	focusFeatureOrOptions?: ProFeatureId | ProUpgradeModalOptions,
): ProUpgradeModalOptions {
	if (!focusFeatureOrOptions) return {};
	if (typeof focusFeatureOrOptions === 'string') {
		return { focusFeature: focusFeatureOrOptions };
	}
	return focusFeatureOrOptions;
}

/**
 * Lumina Pro 업그레이드 안내 및 라이선스 키 등록을 한 화면에서 제공하는 통합 모달.
 */
export class ProUpgradeModal extends Modal {
	private focusFeature?: ProFeatureId;
	private reasonMessage?: string;
	private activatedInModal = false;
	private wasAlreadyActive = false;
	private unsubscribeMobileViewport: (() => void) | null = null;
	private mobileKeyInputEl: HTMLInputElement | null = null;

	constructor(app: App, focusFeatureOrOptions?: ProFeatureId | ProUpgradeModalOptions) {
		super(app);
		const opts = normalizeModalOptions(focusFeatureOrOptions);
		this.focusFeature = opts.focusFeature;
		this.reasonMessage = opts.reasonMessage?.trim() || undefined;
	}

	onOpen(): void {
		const { contentEl, modalEl } = this;
		contentEl.empty();
		modalEl.addClass('lumina-pro-upgrade-modal');

		this.activatedInModal = false;
		this.wasAlreadyActive = Boolean(registeredHandlers?.isProActive());

		// 1. 헤더 (PRO 배지 + 제목 + 설명)
		const headerEl = contentEl.createDiv({ cls: 'lumina-pro-upgrade-modal__header' });
		const titleRow = headerEl.createDiv({ cls: 'lumina-pro-upgrade-modal__title-row' });
		titleRow.createSpan({ text: 'PRO', cls: 'lumina-pro-upgrade-modal__badge' });
		titleRow.createEl('h2', {
			text: t('proUpgrade.modalTitle'),
			cls: 'lumina-pro-upgrade-modal__title',
		});
		headerEl.createEl('p', {
			text: t('proUpgrade.modalSubtitle'),
			cls: 'lumina-pro-upgrade-modal__subtitle',
		});

		// 1-1. 스크롤 가능한 본문 영역 (컨텍스트 배너 + 스포트라이트 + 2열 기능 타일 + 보너스)
		const bodyEl = contentEl.createDiv({ cls: 'lumina-pro-upgrade-modal__body' });

		if (this.reasonMessage) {
			const contextEl = bodyEl.createDiv({ cls: 'lumina-pro-upgrade-modal__context' });
			contextEl.createSpan({
				text: '✦',
				cls: 'lumina-pro-upgrade-modal__context-mark',
				attr: { 'aria-hidden': 'true' },
			});
			contextEl.createSpan({
				text: this.reasonMessage,
				cls: 'lumina-pro-upgrade-modal__context-text',
			});
		}

		// 2. Pro 기능 목록 (focusFeature가 있으면 맨 앞으로 배치하고 기본 스포트라이트로 선택)
		const allItems: Array<{
			id: ProFeatureId;
			icon: string;
			title: string;
			desc: string;
		}> = [
			{
				id: 'split-chat',
				icon: 'lumina-split-chat',
				title: t('proUpgrade.splitTitle'),
				desc: t('proUpgrade.splitDesc'),
			},
			{
				id: 'batch-studio',
				icon: 'lumina-batch-studio',
				title: t('proUpgrade.batchTitle'),
				desc: t('proUpgrade.batchDesc'),
			},
			{
				id: 'voice-note',
				icon: 'lumina-voice-note',
				title: t('proUpgrade.voiceTitle'),
				desc: t('proUpgrade.voiceDesc'),
			},
			{
				id: 'vault-health',
				icon: 'lumina-vault-health',
				title: t('proUpgrade.healthTitle'),
				desc: t('proUpgrade.healthDesc'),
			},
			{
				id: 'source-capture',
				icon: 'lumina-source-capture',
				title: t('proUpgrade.captureTitle'),
				desc: t('proUpgrade.captureDesc'),
			},
			{
				id: 'deep-research',
				icon: 'lumina-deep-research',
				title: t('proUpgrade.researchTitle'),
				desc: t('proUpgrade.researchDesc'),
			},
			{
				id: 'daily-note',
				icon: 'lumina-daily-note',
				title: t('proUpgrade.dailyTitle'),
				desc: t('proUpgrade.dailyDesc'),
			},
		];

		const orderedItems = [...allItems];
		if (this.focusFeature) {
			const focusIdx = orderedItems.findIndex((item) => item.id === this.focusFeature);
			if (focusIdx > 0) {
				const [focused] = orderedItems.splice(focusIdx, 1);
				orderedItems.unshift(focused);
			}
		}

		const spotlightPanelId = 'lumina-pro-spotlight-panel';
		const featuresWrap = bodyEl.createDiv({ cls: 'lumina-pro-upgrade-modal__features' });
		const spotlightCard = featuresWrap.createDiv({
			cls: 'lumina-pro-upgrade-modal__card is-highlighted',
			attr: {
				role: 'tabpanel',
				id: spotlightPanelId,
			},
		});
		const spotlightIconEl = spotlightCard.createSpan({
			cls: 'lumina-pro-upgrade-modal__card-icon',
			attr: { 'aria-hidden': 'true' },
		});
		const spotlightBodyEl = spotlightCard.createDiv({
			cls: 'lumina-pro-upgrade-modal__card-body',
		});
		const spotlightTitleEl = spotlightBodyEl.createDiv({
			cls: 'lumina-pro-upgrade-modal__card-title',
		});
		const spotlightDescEl = spotlightBodyEl.createDiv({
			cls: 'lumina-pro-upgrade-modal__card-desc',
		});

		// 2-1. 전체 Pro 기능 2열 컴팩트 타일 선택 영역
		const selectorWrap = bodyEl.createDiv({ cls: 'lumina-pro-upgrade-modal__others' });
		const headingText = t('proUpgrade.includedFeaturesHeading', {
			count: String(orderedItems.length),
		});
		const headingRow = selectorWrap.createDiv({ cls: 'lumina-pro-upgrade-modal__other-header' });
		headingRow.createDiv({
			text: headingText,
			cls: 'lumina-pro-upgrade-modal__other-heading',
		});
		headingRow.createSpan({
			text: t('proUpgrade.featurePreviewHint'),
			cls: 'lumina-pro-upgrade-modal__other-hint',
		});

		const tileGrid = selectorWrap.createDiv({
			cls: 'lumina-pro-upgrade-modal__tile-grid',
			attr: {
				role: 'tablist',
				'aria-label': headingText,
			},
		});

		const tileButtons = new Map<ProFeatureId, HTMLButtonElement>();
		let selectedFeatureId: ProFeatureId = orderedItems[0].id;

		const renderSpotlight = (featureId: ProFeatureId, shouldFocusTile = false): void => {
			const target = orderedItems.find((item) => item.id === featureId) ?? orderedItems[0];
			selectedFeatureId = target.id;
			const activeTileId = `lumina-pro-tile-${target.id}`;

			spotlightCard.setAttribute('data-feature-id', target.id);
			spotlightCard.setAttribute('aria-labelledby', activeTileId);
			spotlightIconEl.empty();
			setIcon(spotlightIconEl, target.icon);
			spotlightTitleEl.textContent = target.title;
			spotlightDescEl.textContent = target.desc;

			for (const [id, btn] of tileButtons.entries()) {
				const isSelected = id === target.id;
				if (isSelected) {
					btn.addClass('is-selected');
				} else {
					btn.removeClass('is-selected');
				}
				btn.setAttribute('aria-selected', isSelected ? 'true' : 'false');
				btn.setAttribute('tabindex', isSelected ? '0' : '-1');
				if (isSelected && shouldFocusTile) {
					btn.focus();
				}
			}
		};

		for (let idx = 0; idx < orderedItems.length; idx++) {
			const item = orderedItems[idx];
			const tileBtn = tileGrid.createEl('button', {
				cls: 'lumina-pro-upgrade-modal__tile',
				attr: {
					type: 'button',
					role: 'tab',
					id: `lumina-pro-tile-${item.id}`,
					'aria-controls': spotlightPanelId,
					'aria-selected': 'false',
					tabindex: '-1',
					'data-feature-id': item.id,
				},
			});
			const tileIconEl = tileBtn.createSpan({
				cls: 'lumina-pro-upgrade-modal__tile-icon',
				attr: { 'aria-hidden': 'true' },
			});
			setIcon(tileIconEl, item.icon);
			tileBtn.createSpan({
				text: item.title,
				cls: 'lumina-pro-upgrade-modal__tile-title',
			});

			tileBtn.addEventListener('click', () => {
				if (selectedFeatureId !== item.id) {
					renderSpotlight(item.id, false);
				}
			});

			tileBtn.addEventListener('keydown', (ev: KeyboardEvent) => {
				let nextIdx: number | null = null;
				if (ev.key === 'ArrowRight') {
					nextIdx = (idx + 1) % orderedItems.length;
				} else if (ev.key === 'ArrowLeft') {
					nextIdx = (idx - 1 + orderedItems.length) % orderedItems.length;
				} else if (ev.key === 'ArrowDown') {
					nextIdx = Math.min(idx + 2, orderedItems.length - 1);
				} else if (ev.key === 'ArrowUp') {
					nextIdx = Math.max(idx - 2, 0);
				} else if (ev.key === 'Home') {
					nextIdx = 0;
				} else if (ev.key === 'End') {
					nextIdx = orderedItems.length - 1;
				}
				if (nextIdx !== null) {
					ev.preventDefault();
					renderSpotlight(orderedItems[nextIdx].id, true);
				}
			});

			tileButtons.set(item.id, tileBtn);
		}

		renderSpotlight(selectedFeatureId, false);

		// 2-2. 채팅 에이전트·외부 MCP Pro 도구 포함 1줄 보너스 안내
		const bonusEl = bodyEl.createDiv({ cls: 'lumina-pro-upgrade-modal__bonus' });
		bonusEl.createSpan({
			text: '✦',
			cls: 'lumina-pro-upgrade-modal__bonus-mark',
			attr: { 'aria-hidden': 'true' },
		});
		bonusEl.createSpan({
			text: t('proUpgrade.trustAgentMcp'),
			cls: 'lumina-pro-upgrade-modal__bonus-text',
		});

		// 3. 하단 고정 푸터 (구매 CTA / 라이선스 입력 / 닫기 버튼)
		const footerEl = contentEl.createDiv({ cls: 'lumina-pro-upgrade-modal__footer' });

		// 이미 Pro 활성화된 경우 관리 화면 안내로 분기
		if (this.wasAlreadyActive) {
			const activeBox = footerEl.createDiv({ cls: 'lumina-pro-upgrade-modal__active-box' });
			activeBox.createDiv({
				text: t('proUpgrade.alreadyActiveTitle'),
				cls: 'lumina-pro-upgrade-modal__active-title',
			});
			activeBox.createDiv({
				text: t('proUpgrade.alreadyActiveDesc'),
				cls: 'lumina-pro-upgrade-modal__active-desc',
			});
			if (registeredHandlers?.openLicenseSettings) {
				const openSettings = registeredHandlers.openLicenseSettings;
				const manageBtn = activeBox.createEl('button', {
					text: t('proUpgrade.manageLicenseBtn'),
					cls: 'mod-cta lumina-pro-upgrade-modal__manage-btn',
					attr: { type: 'button' },
				});
				manageBtn.addEventListener('click', () => {
					this.close();
					openSettings();
				});
			}
		} else {
			// 3-A. 단일 1차 구매 CTA 영역 (Polar Checkout 링크 + 가격 표기)
			const checkoutUrl = registeredHandlers?.getCheckoutUrl() ?? '';
			const displayPrice = registeredHandlers?.getDisplayPrice?.()?.trim() ?? '';
			const regularPrice = registeredHandlers?.getRegularPrice?.()?.trim() ?? '';
			const buyLabel =
				displayPrice && regularPrice && regularPrice !== displayPrice
					? t('proUpgrade.buyBtnWithEarlyBirdPrice', {
							price: displayPrice,
							regularPrice,
						})
					: displayPrice
						? t('proUpgrade.buyBtnWithPrice', { price: displayPrice })
						: t('proUpgrade.buyBtn');

			// 3-B. 라이선스 키 입력 영역 펼침/접힘 제어용 참조
			let expandLicenseSection: (shouldFocus?: boolean) => void = () => {};

			if (checkoutUrl) {
				const purchaseRow = footerEl.createDiv({ cls: 'lumina-pro-upgrade-modal__purchase' });
				const buyBtn = purchaseRow.createEl('button', {
					text: buyLabel,
					cls: 'mod-cta lumina-pro-upgrade-modal__buy-btn',
					attr: { type: 'button' },
				});
				buyBtn.addEventListener('click', () => {
					window.open(checkoutUrl, '_blank', 'noopener,noreferrer');
					// 결제 창을 연 뒤 복귀 시 바로 키를 붙여넣을 수 있도록 입력창을 미리 펼쳐둡니다.
					expandLicenseSection(false);
				});
			}

			// 3-C. 구매 신뢰 배지 블록 (Trust Strip)
			const trustStrip = footerEl.createDiv({ cls: 'lumina-pro-upgrade-modal__trust-strip' });
			const trustTexts = [
				t('proUpgrade.trustOneTime'),
				t('proUpgrade.trustByok'),
				t('proUpgrade.trustOffline'),
			];
			for (const trustText of trustTexts) {
				trustStrip.createSpan({
					text: `✓ ${trustText}`,
					cls: 'lumina-pro-upgrade-modal__trust-item',
				});
			}

			// 3-D. 라이선스 키 등록 섹션 (기본 접힘 토글)
			const licenseBox = footerEl.createDiv({ cls: 'lumina-pro-upgrade-modal__license' });
			const toggleBtn = licenseBox.createEl('button', {
				cls: 'lumina-pro-upgrade-modal__license-toggle',
				attr: { type: 'button', 'aria-expanded': 'false' },
			});
			toggleBtn.createSpan({
				text: t('proUpgrade.licenseHeading'),
				cls: 'lumina-pro-upgrade-modal__license-heading',
			});
			const chevronEl = toggleBtn.createSpan({
				cls: 'lumina-pro-upgrade-modal__license-chevron',
				attr: { 'aria-hidden': 'true' },
			});
			setIcon(chevronEl, 'chevron-down');

			const licenseBody = licenseBox.createDiv({
				cls: 'lumina-pro-upgrade-modal__license-body is-collapsed',
			});

			const inputRow = licenseBody.createDiv({ cls: 'lumina-pro-upgrade-modal__license-row' });
			const keyInput = inputRow.createEl('input', {
				cls: 'lumina-pro-upgrade-modal__license-input',
				attr: {
					type: 'text',
					placeholder: t('proUpgrade.licensePlaceholder'),
					spellcheck: 'false',
					autocomplete: 'off',
				},
			});
			this.mobileKeyInputEl = keyInput;
			if (Platform.isMobile) {
				keyInput.addEventListener('focus', () => {
					this.scrollKeyInputIntoView();
				});
			}
			const activateBtn = inputRow.createEl('button', {
				text: t('proUpgrade.activateBtn'),
				cls: 'lumina-pro-upgrade-modal__activate-btn',
				attr: { type: 'button' },
			});
			const errorEl = licenseBody.createDiv({
				cls: 'lumina-pro-upgrade-modal__error is-hidden',
			});

			expandLicenseSection = (shouldFocus = false) => {
				licenseBody.removeClass('is-collapsed');
				toggleBtn.setAttribute('aria-expanded', 'true');
				toggleBtn.addClass('is-expanded');
				if (shouldFocus) {
					keyInput.focus();
				}
			};

			toggleBtn.addEventListener('click', () => {
				const isCollapsed = licenseBody.hasClass('is-collapsed');
				if (isCollapsed) {
					expandLicenseSection(true);
				} else {
					licenseBody.addClass('is-collapsed');
					toggleBtn.setAttribute('aria-expanded', 'false');
					toggleBtn.removeClass('is-expanded');
				}
			});

			let isSubmitting = false;
			const submitKey = async () => {
				if (isSubmitting) return;
				const trimmed = keyInput.value.trim();
				if (!trimmed) {
					new Notice(t('proUpgrade.licenseEmptyNotice'));
					keyInput.focus();
					return;
				}

				if (!registeredHandlers) {
					new Notice(t('proUpgrade.errorUnknown'), 4500);
					return;
				}

				isSubmitting = true;
				activateBtn.disabled = true;
				keyInput.disabled = true;
				activateBtn.textContent = t('proUpgrade.activatingBtn');
				errorEl.empty();
				errorEl.addClass('is-hidden');

				try {
					const result = await registeredHandlers.activateKey(trimmed);
					if (result.ok) {
						this.activatedInModal = true;
						resetProUpgradeModalCooldown();
						new Notice(t('proUpgrade.activateSuccessNotice'), 4000);
						this.close();
						return;
					}

					errorEl.removeClass('is-hidden');
					errorEl.createSpan({
						text: result.message || t('proUpgrade.errorUnknown'),
					});

					const portalUrl = registeredHandlers.getPortalUrl();
					if (result.code === 'activation_limit' && portalUrl) {
						const portalBtn = errorEl.createEl('button', {
							text: t('proUpgrade.openPortalLink'),
							cls: 'lumina-pro-upgrade-modal__portal-link',
							attr: { type: 'button' },
						});
						portalBtn.addEventListener('click', () => {
							window.open(portalUrl, '_blank', 'noopener,noreferrer');
						});
					}
				} finally {
					isSubmitting = false;
					if (activateBtn.isConnected) {
						activateBtn.disabled = false;
						keyInput.disabled = false;
						activateBtn.textContent = t('proUpgrade.activateBtn');
					}
				}
			};

			activateBtn.addEventListener('click', () => {
				void submitKey();
			});
			keyInput.addEventListener('keydown', (ev: KeyboardEvent) => {
				if (ev.key === 'Enter') {
					ev.preventDefault();
					void submitKey();
				}
			});
		}

		// 4. 닫기 푸터
		const actionsEl = footerEl.createDiv({ cls: 'lumina-pro-upgrade-modal__actions' });
		const closeBtn = actionsEl.createEl('button', {
			text: t('common.close'),
			cls: 'lumina-pro-upgrade-modal__close-btn',
			attr: { type: 'button' },
		});
		closeBtn.addEventListener('click', () => {
			this.close();
		});

		// 모바일에서 가상 키보드가 올라올 때 모달 높이를 가시 영역에 맞추고 입력칸을 화면 안으로 스크롤합니다.
		if (Platform.isMobile) {
			this.syncMobileModalMaxHeight();
			this.unsubscribeMobileViewport = subscribeMobileViewportEvents(
				() => {
					this.syncMobileModalMaxHeight();
					if (
						this.mobileKeyInputEl &&
						typeof document !== 'undefined' &&
						document.activeElement === this.mobileKeyInputEl
					) {
						this.scrollKeyInputIntoView();
					}
				},
				{ observeRootStyle: true },
			);
		}
	}

	/** 모바일 가시 뷰포트 높이를 반영해 모달 최대 높이 CSS 변수를 갱신합니다. */
	private syncMobileModalMaxHeight(): void {
		const metrics = getVisibleViewportMetrics();
		const visibleHeight = Math.max(0, metrics.visibleBottom - metrics.viewportOffsetTop);
		const fallbackHeight = typeof window !== 'undefined' ? window.innerHeight || 0 : 0;
		const effectiveHeight = visibleHeight > 0 ? visibleHeight : fallbackHeight;
		if (effectiveHeight > 0) {
			const maxHeight = Math.max(240, Math.floor(effectiveHeight - 24));
			this.modalEl.style.setProperty('--lumina-pro-modal-max-height', `${maxHeight}px`);
		}
	}

	/** 모바일 라이선스 입력창이 키보드 뒤에 가려지지 않도록 스크롤 위치를 보정합니다. */
	private scrollKeyInputIntoView(): void {
		const input = this.mobileKeyInputEl;
		if (input && typeof input.scrollIntoView === 'function') {
			input.scrollIntoView({ block: 'nearest' });
		}
	}

	onClose(): void {
		this.unsubscribeMobileViewport?.();
		this.unsubscribeMobileViewport = null;
		this.mobileKeyInputEl = null;
		this.modalEl.style.removeProperty('--lumina-pro-modal-max-height');
		// 활성화 성공이나 이미 활성 상태가 아닌 단순 닫기인 경우 쿨다운 시작
		if (!this.activatedInModal && !this.wasAlreadyActive) {
			lastDismissedAt = Date.now();
		}
		this.modalEl.removeClass('lumina-pro-upgrade-modal');
		this.contentEl.empty();
	}
}

/**
 * Lumina Pro 안내 및 라이선스 등록 통합 모달을 즉시 엽니다.
 * 쿨다운을 무시하며, 기존 `openProUpgradeModal(app, focusFeature)` 시그니처와 하위 호환됩니다.
 */
export function openProUpgradeModal(
	app: App,
	focusFeatureOrOptions?: ProFeatureId | ProUpgradeModalOptions,
): void {
	new ProUpgradeModal(app, focusFeatureOrOptions).open();
}

/**
 * 확실한 실행 의도(Track A)로 잠긴 Pro 기능을 만났을 때 업그레이드 모달을 요청합니다.
 * 사용자가 모달을 닫은 지 쿨다운 시간 이내라면 반복 팝업 피로를 막기 위해 토스트로 완화합니다.
 */
export function requestProUpgrade(
	app: App | undefined,
	options: ProUpgradeModalOptions & { focusFeature: ProFeatureId },
): void {
	const fallbackMessage = options.reasonMessage?.trim() || t('proUpgrade.modalSubtitle');
	if (!app) {
		notifyProFeatureLocked(app, options.focusFeature, fallbackMessage, {
			reasonMessage: options.reasonMessage,
		});
		return;
	}

	const inCooldown =
		!options.forceModal &&
		lastDismissedAt !== null &&
		Date.now() - lastDismissedAt < PRO_MODAL_COOLDOWN_MS &&
		!registeredHandlers?.isProActive();

	if (inCooldown) {
		notifyProFeatureLocked(app, options.focusFeature, fallbackMessage, {
			reasonMessage: options.reasonMessage,
		});
		return;
	}

	openProUpgradeModal(app, options);
}

/**
 * 잠긴 Pro 기능을 클릭했을 때 모달로 작업을 방해하지 않고,
 * 토스트(Notice)와 클릭 가능한 상세 안내 링크를 표시합니다.
 */
export function notifyProFeatureLocked(
	app: App | undefined,
	feature: ProFeatureId,
	message: string,
	options?: ProLockedNoticeOptions,
): void {
	const durationMs = options?.durationMs ?? 5000;
	if (typeof document === 'undefined' || typeof createFragment !== 'function') {
		new Notice(message, options?.durationMs ?? 4500);
		return;
	}

	const frag = createFragment();
	frag.createSpan({
		text: `✦ ${message}`,
		cls: 'lumina-pro-notice-msg',
	});

	let actionBtn: HTMLButtonElement | null = null;
	if (app) {
		actionBtn = frag.createEl('button', {
			text: t('proUpgrade.toastAction'),
			cls: `lumina-pro-notice-link${options?.emphasized ? ' is-emphasized' : ''}`,
			attr: { type: 'button' },
		});
	}

	const notice = new Notice(frag, durationMs);
	if (actionBtn && app) {
		actionBtn.addEventListener('click', (ev) => {
			ev.preventDefault();
			ev.stopPropagation();
			notice.hide();
			openProUpgradeModal(app, {
				focusFeature: feature,
				reasonMessage: options?.reasonMessage ?? message,
				forceModal: true,
			});
		});
	}
}
