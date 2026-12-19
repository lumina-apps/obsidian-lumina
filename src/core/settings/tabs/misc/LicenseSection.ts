import { ButtonComponent, Notice, Setting, TextComponent } from 'obsidian';
import { get } from 'svelte/store';
import type { LuminaSettingTab } from '../../settingTab';
import { entitlementStore } from '../../../store/entitlementStore';
import { t } from '../../../../shared/locales/helpers';
import { wrapAsync } from '../../../../shared/utils/settingHelpers';
import { ConfirmModal } from '../../../../shared/utils/modal';

/**
 * Misc 설정 탭 최상단의 Lumina Pro 라이선스 관리 섹션을 렌더링합니다.
 * 주의: Factory Reset 테스트의 버튼 탐색 로직('Reset'/'초기화' 텍스트 매칭)과 충돌하지 않도록
 * 이 섹션 내부 버튼 라벨에는 해당 단어를 사용하지 않습니다.
 */
export function renderLicenseSection(tab: LuminaSettingTab, el: HTMLElement): void {
	tab.sectionHeading(el, t('settings.misc.license.heading'));

	const sectionEl = el.createDiv({ cls: 'lumina-license-section lumina-feature-card' });
	const state = get(entitlementStore);
	const licenseManager = tab.plugin.licenseManager;
	const isActive = state.tier === 'pro' && state.status === 'active';
	const isSandbox = Boolean(licenseManager?.isSandboxMode());

	/** 상태 새로고침 버튼 핸들러를 설정합니다. */
	const bindRefreshButton = (btn: ButtonComponent): void => {
		btn
			.setButtonText(t('settings.misc.license.refreshBtn'))
			.onClick(wrapAsync(async () => {
				if (!licenseManager) return;
				btn.setDisabled(true);
				btn.setButtonText(t('settings.misc.license.refreshingBtn'));
				try {
					const res = await licenseManager.revalidate();
					if (res.ok) {
						new Notice(t('settings.misc.license.refreshSuccessNotice'), 3500);
					} else {
						new Notice(res.message || t('proUpgrade.errorUnknown'), 4500);
					}
					tab.refreshDisplay(true);
				} finally {
					if (btn.buttonEl.isConnected) {
						btn.setDisabled(false);
						btn.setButtonText(t('settings.misc.license.refreshBtn'));
					}
				}
			}));
	};

	/** 2단계 확인 모달 기반 기기 인증 해제 버튼 핸들러를 설정합니다. */
	const bindDeactivateButton = (btn: ButtonComponent): void => {
		btn.setButtonText(t('settings.misc.license.deactivateBtn'));
		const compatBtn = btn as unknown as { setWarning?: () => void };
		if (typeof compatBtn.setWarning === 'function') {
			compatBtn.setWarning();
		}
		btn.onClick(() => {
			if (!licenseManager) return;
			new ConfirmModal(
				tab.app,
				t('settings.misc.license.deactivateConfirmTitle'),
				t('settings.misc.license.deactivateConfirmMsg'),
				wrapAsync(async () => {
					const res = await licenseManager.deactivate();
					if (res.ok) {
						new Notice(t('settings.misc.license.deactivateSuccessNotice'), 3500);
						tab.refreshDisplay(true);
						return;
					}

					new ConfirmModal(
						tab.app,
						t('settings.misc.license.deactivateForceTitle'),
						t('settings.misc.license.deactivateForceMsg'),
						wrapAsync(async () => {
							await licenseManager.deactivate({ forceLocalOnError: true });
							new Notice(t('settings.misc.license.deactivateSuccessNotice'), 3500);
							tab.refreshDisplay(true);
						}),
					).open();
				}),
			).open();
		});
	};

	if (isActive) {
		const statusCard = sectionEl.createDiv({ cls: 'lumina-license-status-card' });
		const badgeRow = statusCard.createDiv({ cls: 'lumina-license-badge-row' });

		badgeRow.createSpan({
			text: state.isOfflineGrace
				? t('settings.misc.license.statusOfflineGrace')
				: t('settings.misc.license.statusActive'),
			cls: `lumina-license-badge ${state.isOfflineGrace ? 'is-grace' : 'is-active'}`,
		});

		if (isSandbox) {
			badgeRow.createSpan({
				text: t('settings.misc.license.statusSandboxBadge'),
				cls: 'lumina-license-badge is-sandbox',
			});
		}

		const metaEl = statusCard.createDiv({ cls: 'lumina-license-meta' });
		if (state.maskedKey) {
			metaEl.createDiv({
				text: `${t('settings.misc.license.maskedKeyLabel')}: ${state.maskedKey}`,
			});
		}
		if (state.isOfflineGrace && typeof state.graceDaysRemaining === 'number') {
			metaEl.createDiv({
				text: t('settings.misc.license.graceDaysRemaining', { days: state.graceDaysRemaining }),
			});
		}
		if (
			typeof state.activationsCount === 'number' &&
			typeof state.limitActivations === 'number'
		) {
			metaEl.createDiv({
				text: `${t('settings.misc.license.devicesLabel')}: ${state.activationsCount} / ${state.limitActivations}`,
			});
		} else if (typeof state.limitActivations === 'number') {
			metaEl.createDiv({
				text: `${t('settings.misc.license.devicesLabel')}: ${t('settings.misc.license.devicesLimitOnly', { limit: state.limitActivations })}`,
			});
		}
		if (typeof state.verifiedAt === 'number') {
			metaEl.createDiv({
				text: `${t('settings.misc.license.lastVerifiedLabel')}: ${new Date(state.verifiedAt).toLocaleString()}`,
			});
		}

		new Setting(sectionEl)
			.setClass('lumina-license-manage-setting')
			.setName(t('settings.misc.license.manageName'))
			.setDesc(t('settings.misc.license.manageDesc'))
			.addButton(bindRefreshButton)
			.addButton(bindDeactivateButton)
			.addButton((btn: ButtonComponent) => {
				btn
					.setButtonText(t('settings.misc.license.managePortalBtn'))
					.onClick(() => {
						const portalUrl = licenseManager?.getPortalUrl() || 'https://polar.sh';
						window.open(portalUrl, '_blank', 'noopener,noreferrer');
					});
			});
		return;
	}

	// 미인증 / 만료 / 무효 상태
	if (state.status === 'expired') {
		const expiredMsg =
			state.lastErrorCode === 'revoked_or_expired'
				? t('proUpgrade.errorRevokedOrExpired')
				: t('settings.misc.license.statusExpired');
		tab.infoBox(sectionEl, expiredMsg, 'warning');
	} else if (state.status === 'invalid') {
		tab.infoBox(sectionEl, t('settings.misc.license.statusInvalid'), 'warning');
	}

	/** 활성화 실패 시 인라인 오류 문구와 기기 한도 초과 포털 링크를 표시합니다. */
	const showActivationError = (
		targetErrorEl: HTMLElement,
		res: { code?: string; message?: string },
	): void => {
		targetErrorEl.empty();
		targetErrorEl.removeClass('is-hidden');
		targetErrorEl.createSpan({ text: res.message || t('proUpgrade.errorUnknown') });
		if (res.code === 'activation_limit') {
			const portalBtn = targetErrorEl.createEl('button', {
				text: t('proUpgrade.openPortalLink'),
				cls: 'lumina-license-portal-inline',
				attr: { type: 'button' },
			});
			portalBtn.addEventListener('click', () => {
				const portalUrl = licenseManager?.getPortalUrl() || 'https://polar.sh';
				window.open(portalUrl, '_blank', 'noopener,noreferrer');
			});
		}
	};

	// 만료·무효 또는 미검증 키가 로컬에 남아 있는 경우 수동 재검증 및 키 해제 수단 제공
	const hasStoredKey =
		typeof licenseManager?.hasStoredKey === 'function'
			? licenseManager.hasStoredKey()
			: Boolean(state.maskedKey || state.status === 'expired' || state.status === 'invalid');
	const needsActivation =
		hasStoredKey &&
		typeof licenseManager?.needsDeviceActivation === 'function' &&
		licenseManager.needsDeviceActivation();

	if (needsActivation && state.status === 'inactive') {
		tab.infoBox(sectionEl, t('settings.misc.license.deviceActivationNeededHint'), 'info');
	}

	if (hasStoredKey) {
		const storedDesc = state.maskedKey
			? `${t('settings.misc.license.maskedKeyLabel')}: ${state.maskedKey}`
			: t('settings.misc.license.manageDesc');
		const storedManageSetting = new Setting(sectionEl)
			.setClass('lumina-license-manage-setting')
			.setName(t('settings.misc.license.manageName'))
			.setDesc(storedDesc);

		if (needsActivation) {
			const deviceErrorEl = sectionEl.createDiv({ cls: 'lumina-license-error is-hidden' });
			storedManageSetting.settingEl.after(deviceErrorEl);
			storedManageSetting.addButton((btn) => {
				btn
					.setButtonText(t('settings.misc.license.activateThisDeviceBtn'))
					.setCta()
					.onClick(wrapAsync(async () => {
						if (!licenseManager || typeof licenseManager.activateStoredKey !== 'function') return;
						btn.setDisabled(true);
						btn.setButtonText(t('settings.misc.license.activatingBtn'));
						deviceErrorEl.empty();
						deviceErrorEl.addClass('is-hidden');
						try {
							const res = await licenseManager.activateStoredKey();
							if (res.ok) {
								new Notice(t('proUpgrade.activateSuccessNotice'), 4000);
								tab.refreshDisplay(true);
								return;
							}
							showActivationError(deviceErrorEl, res);
						} finally {
							if (btn.buttonEl.isConnected) {
								btn.setDisabled(false);
								btn.setButtonText(t('settings.misc.license.activateThisDeviceBtn'));
							}
						}
					}));
			});
		} else {
			storedManageSetting.addButton(bindRefreshButton);
		}
		storedManageSetting.addButton(bindDeactivateButton);
	}

	let keyTextComp: TextComponent | null = null;
	let activateBtnComp: ButtonComponent | null = null;
	const errorEl = sectionEl.createDiv({ cls: 'lumina-license-error is-hidden' });

	const runActivate = async () => {
		if (!licenseManager || !keyTextComp || !activateBtnComp) return;
		const trimmed = keyTextComp.getValue().trim();
		if (!trimmed) {
			new Notice(t('proUpgrade.licenseEmptyNotice'));
			keyTextComp.inputEl.focus();
			return;
		}

		activateBtnComp.setDisabled(true);
		activateBtnComp.setButtonText(t('settings.misc.license.activatingBtn'));
		errorEl.empty();
		errorEl.addClass('is-hidden');

		try {
			const res = await licenseManager.activate(trimmed);
			if (res.ok) {
				new Notice(t('proUpgrade.activateSuccessNotice'), 4000);
				tab.refreshDisplay(true);
				return;
			}

			showActivationError(errorEl, res);
		} finally {
			if (activateBtnComp.buttonEl.isConnected) {
				activateBtnComp.setDisabled(false);
				activateBtnComp.setButtonText(t('settings.misc.license.activateBtn'));
			}
		}
	};

	const keySetting = new Setting(sectionEl)
		.setName(t('settings.misc.license.keyInputName'))
		.setDesc(t('settings.misc.license.keyInputDesc'))
		.addText((text) => {
			keyTextComp = text;
			text.setPlaceholder(t('proUpgrade.licensePlaceholder'));
			text.inputEl.spellcheck = false;
			text.inputEl.autocomplete = 'off';
			text.inputEl.addEventListener('keydown', (ev: KeyboardEvent) => {
				if (ev.key === 'Enter') {
					ev.preventDefault();
					void runActivate();
				}
			});
		})
		.addButton((btn) => {
			activateBtnComp = btn;
			btn
				.setButtonText(t('settings.misc.license.activateBtn'))
				.setCta()
				.onClick(() => {
					void runActivate();
				});
		});

	// 오류 메시지가 입력 줄 바로 아래에 보이도록 배치 보정
	keySetting.settingEl.after(errorEl);

	new Setting(sectionEl)
		.setClass('lumina-inline-buttons-setting')
		.setName(t('settings.misc.license.purchaseName'))
		.setDesc(t('settings.misc.license.desc'))
		.addButton((btn) => {
			btn
				.setButtonText(t('settings.misc.license.buyBtn'))
				.onClick(() => {
					const checkoutUrl = licenseManager?.getCheckoutUrl() || 'https://polar.sh';
					window.open(checkoutUrl, '_blank', 'noopener,noreferrer');
				});
		})
		.addButton((btn) => {
			btn
				.setButtonText(t('settings.misc.license.managePortalBtn'))
				.onClick(() => {
					const portalUrl = licenseManager?.getPortalUrl() || 'https://polar.sh';
					window.open(portalUrl, '_blank', 'noopener,noreferrer');
				});
		});
}
