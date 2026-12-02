import { App, Modal, Notice, setIcon } from 'obsidian';
import { t } from '../locales/helpers';
import type { ProFeatureId, ProLicenseUiHandlers } from '../types/entitlement.types';

let registeredHandlers: ProLicenseUiHandlers | null = null;

/**
 * 코어 라이선스 매니저 핸들러를 등록합니다.
 * 레이어 역방향 의존성(shared -> core)을 피하기 위해 플러그인 초기화 시 주입받습니다.
 */
export function registerProLicenseUiHandlers(handlers: ProLicenseUiHandlers | null): void {
	registeredHandlers = handlers;
}

/**
 * Lumina Pro 업그레이드 안내 및 라이선스 키 등록을 한 화면에서 제공하는 통합 모달.
 * 잠긴 버튼 클릭 시 바로 모달을 띄우지 않고, 토스트의 안내 링크를 클릭했을 때만 열립니다.
 */
export class ProUpgradeModal extends Modal {
	private focusFeature?: ProFeatureId;

	constructor(app: App, focusFeature?: ProFeatureId) {
		super(app);
		this.focusFeature = focusFeature;
	}

	onOpen(): void {
		const { contentEl } = this;
		contentEl.empty();
		contentEl.addClass('lumina-pro-upgrade-modal');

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

		// 2. Pro 기능별 혜택 카드 목록
		const listEl = contentEl.createDiv({ cls: 'lumina-pro-upgrade-modal__features' });
		const items: Array<{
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
		];

		for (const item of items) {
			const card = listEl.createDiv({
				cls: `lumina-pro-upgrade-modal__card${this.focusFeature === item.id ? ' is-highlighted' : ''}`,
			});
			const iconEl = card.createSpan({ cls: 'lumina-pro-upgrade-modal__card-icon' });
			setIcon(iconEl, item.icon);
			const bodyEl = card.createDiv({ cls: 'lumina-pro-upgrade-modal__card-body' });
			bodyEl.createDiv({ text: item.title, cls: 'lumina-pro-upgrade-modal__card-title' });
			bodyEl.createDiv({ text: item.desc, cls: 'lumina-pro-upgrade-modal__card-desc' });
		}

		// 3. 이미 Pro 활성화된 경우 관리 화면 안내로 분기
		if (registeredHandlers?.isProActive()) {
			const activeBox = contentEl.createDiv({ cls: 'lumina-pro-upgrade-modal__active-box' });
			activeBox.createDiv({
				text: t('proUpgrade.alreadyActiveTitle'),
				cls: 'lumina-pro-upgrade-modal__active-title',
			});
			activeBox.createDiv({
				text: t('proUpgrade.alreadyActiveDesc'),
				cls: 'lumina-pro-upgrade-modal__active-desc',
			});
			if (registeredHandlers.openLicenseSettings) {
				const manageBtn = activeBox.createEl('button', {
					text: t('proUpgrade.manageLicenseBtn'),
					cls: 'mod-cta lumina-pro-upgrade-modal__manage-btn',
					attr: { type: 'button' },
				});
				manageBtn.addEventListener('click', () => {
					this.close();
					registeredHandlers?.openLicenseSettings?.();
				});
			}
		} else {
			// 3-A. 구매 CTA 영역 (Polar Checkout 링크)
			const checkoutUrl = registeredHandlers?.getCheckoutUrl() ?? '';
			if (checkoutUrl) {
				const purchaseRow = contentEl.createDiv({ cls: 'lumina-pro-upgrade-modal__purchase' });
				const buyBtn = purchaseRow.createEl('button', {
					text: t('proUpgrade.buyBtn'),
					cls: 'mod-cta lumina-pro-upgrade-modal__buy-btn',
					attr: { type: 'button' },
				});
				buyBtn.addEventListener('click', () => {
					window.open(checkoutUrl, '_blank', 'noopener,noreferrer');
				});
			}

			// 3-B. 라이선스 키 등록 섹션
			const licenseBox = contentEl.createDiv({ cls: 'lumina-pro-upgrade-modal__license' });
			licenseBox.createDiv({
				text: t('proUpgrade.licenseHeading'),
				cls: 'lumina-pro-upgrade-modal__license-heading',
			});
			const inputRow = licenseBox.createDiv({ cls: 'lumina-pro-upgrade-modal__license-row' });
			const keyInput = inputRow.createEl('input', {
				cls: 'lumina-pro-upgrade-modal__license-input',
				attr: {
					type: 'text',
					placeholder: t('proUpgrade.licensePlaceholder'),
					spellcheck: 'false',
					autocomplete: 'off',
				},
			});
			const activateBtn = inputRow.createEl('button', {
				text: t('proUpgrade.activateBtn'),
				cls: 'mod-cta lumina-pro-upgrade-modal__activate-btn',
				attr: { type: 'button' },
			});
			const errorEl = licenseBox.createDiv({
				cls: 'lumina-pro-upgrade-modal__error is-hidden',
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
		const actionsEl = contentEl.createDiv({ cls: 'lumina-pro-upgrade-modal__actions' });
		const closeBtn = actionsEl.createEl('button', {
			text: t('proUpgrade.closeBtn'),
			cls: 'lumina-pro-upgrade-modal__close-btn',
			attr: { type: 'button' },
		});
		closeBtn.addEventListener('click', () => {
			this.close();
		});
	}

	onClose(): void {
		this.contentEl.empty();
	}
}

/**
 * Lumina Pro 안내 및 라이선스 등록 통합 모달을 엽니다.
 */
export function openProUpgradeModal(app: App, focusFeature?: ProFeatureId): void {
	new ProUpgradeModal(app, focusFeature).open();
}

/**
 * 잠긴 Pro 기능을 클릭했을 때 모달로 작업을 방해하지 않고,
 * 토스트(Notice)와 클릭 가능한 상세 안내 링크를 표시합니다.
 */
export function notifyProFeatureLocked(
	app: App | undefined,
	feature: ProFeatureId,
	message: string,
): void {
	if (typeof document === 'undefined' || typeof createFragment !== 'function') {
		new Notice(message, 4500);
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
			cls: 'lumina-pro-notice-link',
			attr: { type: 'button' },
		});
	}

	const notice = new Notice(frag, 5000);
	if (actionBtn && app) {
		actionBtn.addEventListener('click', (ev) => {
			ev.preventDefault();
			ev.stopPropagation();
			notice.hide();
			openProUpgradeModal(app, feature);
		});
	}
}
