/**
 * LicenseSection.test.ts
 *
 * Misc 설정 탭의 Lumina Pro 라이선스 관리 섹션(renderLicenseSection)의
 * 미인증/만료/무효/활성/샌드박스 UI 렌더링, 키 활성화(클릭·Enter·오류·한도 초과 포털 링크),
 * 상태 재검증 및 2단계 기기 해제(ConfirmModal + forceLocalOnError) 인터랙션을 검증합니다.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import * as obsidian from 'obsidian';
import { App, Modal, Setting } from 'obsidian';
import type { LicenseActionResult } from '../../../../shared/types/entitlement.types';
import { t } from '../../../../shared/locales/helpers';
import { resetEntitlementState, setEntitlementState } from '../../../store/entitlementStore';
import type { LuminaSettingTab } from '../../settingTab';
import { renderLicenseSection } from './LicenseSection';

interface MockLicenseManager {
	activate: ReturnType<typeof vi.fn<(key: string) => Promise<LicenseActionResult>>>;
	activateStoredKey: ReturnType<typeof vi.fn<() => Promise<LicenseActionResult>>>;
	revalidate: ReturnType<typeof vi.fn<() => Promise<LicenseActionResult>>>;
	deactivate: ReturnType<typeof vi.fn<(opts?: { forceLocalOnError?: boolean }) => Promise<LicenseActionResult>>>;
	hasStoredKey: ReturnType<typeof vi.fn<() => boolean>>;
	needsDeviceActivation: ReturnType<typeof vi.fn<() => boolean>>;
	getCheckoutUrl: ReturnType<typeof vi.fn<() => string>>;
	getPortalUrl: ReturnType<typeof vi.fn<() => string>>;
	isSandboxMode: ReturnType<typeof vi.fn<() => boolean>>;
}

function createLicenseSectionHarness() {
	const mockApp = new App();
	const licenseManager: MockLicenseManager = {
		activate: vi.fn<(key: string) => Promise<LicenseActionResult>>().mockResolvedValue({ ok: true }),
		activateStoredKey: vi.fn<() => Promise<LicenseActionResult>>().mockResolvedValue({ ok: true }),
		revalidate: vi.fn<() => Promise<LicenseActionResult>>().mockResolvedValue({ ok: true }),
		deactivate: vi
			.fn<(opts?: { forceLocalOnError?: boolean }) => Promise<LicenseActionResult>>()
			.mockResolvedValue({ ok: true }),
		hasStoredKey: vi.fn<() => boolean>().mockReturnValue(false),
		needsDeviceActivation: vi.fn<() => boolean>().mockReturnValue(false),
		getCheckoutUrl: vi.fn<() => string>().mockReturnValue('https://buy.polar.sh/test-checkout'),
		getPortalUrl: vi.fn<() => string>().mockReturnValue('https://polar.sh/test-portal'),
		isSandboxMode: vi.fn<() => boolean>().mockReturnValue(false),
	};

	const refreshDisplay = vi.fn();
	const infoBox = vi.fn((parent: HTMLElement, message: string, tone: string) => {
		const box = parent.createDiv({ cls: `lumina-info-box is-${tone}` });
		box.setText(message);
		return box;
	});
	const sectionHeading = vi.fn((parent: HTMLElement, title: string) => {
		return parent.createEl('h3', { text: title });
	});

	const tab = {
		app: mockApp,
		plugin: { licenseManager },
		refreshDisplay,
		infoBox,
		sectionHeading,
	} as unknown as LuminaSettingTab;

	return { tab, licenseManager, refreshDisplay, infoBox };
}

async function flushAsync(): Promise<void> {
	await new Promise((resolve) => setTimeout(resolve, 0));
}

describe('renderLicenseSection', () => {
	let container: HTMLDivElement;

	beforeEach(() => {
		resetEntitlementState();
		container = document.createElement('div');
		document.body.appendChild(container);

		// vitest.setup.ts의 Setting.addText 스텁에 getValue()를 보강해 실제 입력값 조회를 지원
		vi.spyOn(Setting.prototype, 'addText').mockImplementation(function (
			this: InstanceType<typeof Setting>,
			cb: (text: obsidian.TextComponent) => void,
		) {
			const inputEl = document.createElement('input');
			const textComp = {
				inputEl,
				getValue: () => inputEl.value,
				setValue: vi.fn((val: string) => {
					inputEl.value = val;
					return textComp;
				}),
				onChange: vi.fn(() => textComp),
				setPlaceholder: vi.fn((placeholder: string) => {
					inputEl.placeholder = placeholder;
					return textComp;
				}),
				setDisabled: vi.fn((disabled: boolean) => {
					inputEl.disabled = disabled;
					return textComp;
				}),
			} as unknown as obsidian.TextComponent;
			this.controlEl.appendChild(inputEl);
			cb(textComp);
			return this;
		});
	});

	afterEach(() => {
		resetEntitlementState();
		container.remove();
		vi.restoreAllMocks();
	});

	it('미인증 상태에서 빈 키 입력 시 포커스를 주고 활성화 API를 호출하지 않는다', () => {
		const { tab, licenseManager } = createLicenseSectionHarness();
		renderLicenseSection(tab, container);

		const input = container.querySelector<HTMLInputElement>('.lumina-license-section input')!;
		const activateBtn = Array.from(container.querySelectorAll<HTMLButtonElement>('.lumina-license-section button'))
			.find((btn) => btn.textContent === t('settings.misc.license.activateBtn'))!;
		expect(input).not.toBeNull();
		expect(activateBtn).not.toBeNull();

		const focusSpy = vi.spyOn(input, 'focus');
		activateBtn.click();
		input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));

		expect(focusSpy).toHaveBeenCalledTimes(2);
		expect(licenseManager.activate).not.toHaveBeenCalled();
	});

	it('activation_limit 오류 시 인라인 오류와 고객 포털 링크를 노출하고 클릭 시 포털을 연다', async () => {
		const { tab, licenseManager, refreshDisplay } = createLicenseSectionHarness();
		const openSpy = vi.spyOn(window, 'open').mockImplementation(() => null);
		licenseManager.activate.mockResolvedValueOnce({
			ok: false,
			code: 'activation_limit',
			message: 'Device limit reached',
		});

		renderLicenseSection(tab, container);

		const input = container.querySelector<HTMLInputElement>('.lumina-license-section input')!;
		const activateBtn = Array.from(container.querySelectorAll<HTMLButtonElement>('.lumina-license-section button'))
			.find((btn) => btn.textContent === t('settings.misc.license.activateBtn'))!;

		input.value = '  LUMI-LIMIT-1234  ';
		activateBtn.click();
		await flushAsync();

		expect(licenseManager.activate).toHaveBeenCalledWith('LUMI-LIMIT-1234');
		expect(refreshDisplay).not.toHaveBeenCalled();

		const errorEl = container.querySelector<HTMLElement>('.lumina-license-error');
		expect(errorEl?.classList.contains('is-hidden')).toBe(false);
		expect(errorEl?.textContent).toContain('Device limit reached');

		const portalLink = errorEl?.querySelector<HTMLButtonElement>('.lumina-license-portal-inline');
		expect(portalLink).not.toBeNull();
		portalLink!.click();
		expect(openSpy).toHaveBeenCalledWith(
			'https://polar.sh/test-portal',
			'_blank',
			'noopener,noreferrer',
		);
	});

	it('미인증 상태에서 Enter 키로 활성화 성공 시 화면을 갱신한다', async () => {
		const { tab, licenseManager, refreshDisplay } = createLicenseSectionHarness();
		renderLicenseSection(tab, container);

		const input = container.querySelector<HTMLInputElement>('.lumina-license-section input')!;
		input.value = 'LUMI-ENTER-9999';
		input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
		await flushAsync();

		expect(licenseManager.activate).toHaveBeenCalledWith('LUMI-ENTER-9999');
		expect(refreshDisplay).toHaveBeenCalledWith(true);
	});

	it('미인증 상태에서 구매/포털 링크 버튼과 expired/invalid 경고 박스를 올바르게 처리한다', () => {
		const openSpy = vi.spyOn(window, 'open').mockImplementation(() => null);

		// 1) expired 경고 박스 + 구매/포털 버튼
		setEntitlementState({
			tier: 'free',
			status: 'expired',
			enabledFeatures: new Set(),
		});
		const h1 = createLicenseSectionHarness();
		renderLicenseSection(h1.tab, container);
		expect(h1.infoBox).toHaveBeenCalledWith(
			expect.any(HTMLElement),
			t('settings.misc.license.statusExpired'),
			'warning',
		);

		const buyBtn = Array.from(container.querySelectorAll<HTMLButtonElement>('.lumina-license-section button'))
			.find((btn) => btn.textContent === t('settings.misc.license.buyBtn'))!;
		const portalBtn = Array.from(container.querySelectorAll<HTMLButtonElement>('.lumina-license-section button'))
			.find((btn) => btn.textContent === t('settings.misc.license.managePortalBtn'))!;
		buyBtn.click();
		portalBtn.click();
		expect(openSpy).toHaveBeenNthCalledWith(
			1,
			'https://buy.polar.sh/test-checkout',
			'_blank',
			'noopener,noreferrer',
		);
		expect(openSpy).toHaveBeenNthCalledWith(
			2,
			'https://polar.sh/test-portal',
			'_blank',
			'noopener,noreferrer',
		);

		// 2) invalid 경고 박스
		container.innerHTML = '';
		setEntitlementState({
			tier: 'free',
			status: 'invalid',
			enabledFeatures: new Set(),
		});
		const h2 = createLicenseSectionHarness();
		renderLicenseSection(h2.tab, container);
		expect(h2.infoBox).toHaveBeenCalledWith(
			expect.any(HTMLElement),
			t('settings.misc.license.statusInvalid'),
			'warning',
		);

		// 3) revoked_or_expired는 오프라인 유예 만료 안내 대신 취소/만료 안내를 표시
		container.innerHTML = '';
		setEntitlementState({
			tier: 'free',
			status: 'expired',
			enabledFeatures: new Set(),
			lastErrorCode: 'revoked_or_expired',
		});
		const h3 = createLicenseSectionHarness();
		renderLicenseSection(h3.tab, container);
		expect(h3.infoBox).toHaveBeenCalledWith(
			expect.any(HTMLElement),
			t('proUpgrade.errorRevokedOrExpired'),
			'warning',
		);

		// 4) network_error 기반 expired는 오프라인 재검증 안내를 표시
		container.innerHTML = '';
		setEntitlementState({
			tier: 'free',
			status: 'expired',
			enabledFeatures: new Set(),
			lastErrorCode: 'network_error',
		});
		const h4 = createLicenseSectionHarness();
		renderLicenseSection(h4.tab, container);
		expect(h4.infoBox).toHaveBeenCalledWith(
			expect.any(HTMLElement),
			t('settings.misc.license.statusExpired'),
			'warning',
		);
	});

	it('activationsCount가 null이고 limitActivations만 있는 경우 최대 허용 기기 수만 표시한다', () => {
		setEntitlementState({
			tier: 'pro',
			status: 'active',
			enabledFeatures: new Set(['split-chat', 'batch-studio', 'voice-note']),
			maskedKey: 'LUMI••••ONLY',
			activationsCount: null,
			limitActivations: 3,
			verifiedAt: 1_700_000_000_000,
		});

		const { tab } = createLicenseSectionHarness();
		renderLicenseSection(tab, container);

		expect(container.textContent).toContain(
			`${t('settings.misc.license.devicesLabel')}: ${t('settings.misc.license.devicesLimitOnly', { limit: 3 })}`,
		);
	});

	it('활성 상태에서 Sandbox 배지와 Refresh Status 버튼 클릭 동작을 처리한다', async () => {
		setEntitlementState({
			tier: 'pro',
			status: 'active',
			enabledFeatures: new Set(['split-chat', 'batch-studio', 'voice-note']),
			maskedKey: 'LUMI••••1234',
			activationsCount: 1,
			limitActivations: 3,
			verifiedAt: 1_700_000_000_000,
		});

		const { tab, licenseManager, refreshDisplay } = createLicenseSectionHarness();
		licenseManager.isSandboxMode.mockReturnValue(true);
		licenseManager.revalidate
			.mockResolvedValueOnce({ ok: true })
			.mockResolvedValueOnce({ ok: false, code: 'network_error', message: 'Offline' });

		renderLicenseSection(tab, container);

		expect(container.querySelector('.lumina-license-badge.is-active')).not.toBeNull();
		expect(container.querySelector('.lumina-license-badge.is-sandbox')).not.toBeNull();
		expect(container.querySelector('.setting-item.lumina-license-manage-setting')).not.toBeNull();

		const refreshBtn = Array.from(container.querySelectorAll<HTMLButtonElement>('.lumina-license-section button'))
			.find((btn) => btn.textContent === t('settings.misc.license.refreshBtn'))!;

		// 1) 성공 시 갱신
		refreshBtn.click();
		await flushAsync();
		expect(licenseManager.revalidate).toHaveBeenCalledTimes(1);
		expect(refreshDisplay).toHaveBeenNthCalledWith(1, true);

		// 2) 실패 시에도 화면 갱신 및 버튼 복구
		refreshBtn.click();
		await flushAsync();
		expect(licenseManager.revalidate).toHaveBeenCalledTimes(2);
		expect(refreshDisplay).toHaveBeenNthCalledWith(2, true);
		expect(refreshBtn.textContent).toBe(t('settings.misc.license.refreshBtn'));
	});

	it('Deactivate Device는 1차 ConfirmModal 확인 후 해제하며, 실패 시 2차 강제 해제 모달을 통해 forceLocalOnError를 실행한다', async () => {
		setEntitlementState({
			tier: 'pro',
			status: 'active',
			enabledFeatures: new Set(['split-chat', 'batch-studio', 'voice-note']),
			maskedKey: 'LUMI••••5678',
		});

		const openedModals: Modal[] = [];
		vi.spyOn(Modal.prototype, 'open').mockImplementation(function (this: Modal) {
			openedModals.push(this);
			this.onOpen();
		});

		const { tab, licenseManager, refreshDisplay } = createLicenseSectionHarness();
		renderLicenseSection(tab, container);

		const deactivateBtn = Array.from(container.querySelectorAll<HTMLButtonElement>('.lumina-license-section button'))
			.find((btn) => btn.textContent === t('settings.misc.license.deactivateBtn'))!;

		const clickConfirmProceed = (modal: Modal) => {
			const proceedBtn = Array.from(modal.contentEl.querySelectorAll<HTMLButtonElement>('button'))
				.find((btn) => btn.textContent === t('uiMessages.modalProceed'));
			expect(proceedBtn).not.toBeUndefined();
			proceedBtn!.click();
		};

		// 1) 정상 서버 해제 성공
		deactivateBtn.click();
		expect(openedModals).toHaveLength(1);
		clickConfirmProceed(openedModals[0]);
		await flushAsync();

		expect(licenseManager.deactivate).toHaveBeenCalledTimes(1);
		expect(licenseManager.deactivate).toHaveBeenLastCalledWith();
		expect(refreshDisplay).toHaveBeenCalledTimes(1);

		// 2) 서버 해제 실패 -> 2차 강제 해제 ConfirmModal 오픈 -> forceLocalOnError: true 호출
		licenseManager.deactivate
			.mockResolvedValueOnce({ ok: false, code: 'network_error', message: 'Offline' })
			.mockResolvedValueOnce({ ok: true });

		deactivateBtn.click();
		expect(openedModals).toHaveLength(2);
		clickConfirmProceed(openedModals[1]);
		await flushAsync();

		expect(openedModals).toHaveLength(3);
		clickConfirmProceed(openedModals[2]);
		await flushAsync();

		expect(licenseManager.deactivate).toHaveBeenCalledTimes(3);
		expect(licenseManager.deactivate).toHaveBeenLastCalledWith({ forceLocalOnError: true });
		expect(refreshDisplay).toHaveBeenCalledTimes(2);
	});

	it('만료·무효 상태에서 저장된 키가 있으면 수동 재검증 및 키 해제 버튼을 렌더링하고 오프라인 유예 시 남은 일수를 표시한다', async () => {
		// 1) 오프라인 유예 활성 상태: 남은 일수 표시
		setEntitlementState({
			tier: 'pro',
			status: 'active',
			enabledFeatures: new Set(['split-chat', 'batch-studio', 'voice-note']),
			maskedKey: 'LUMI••••GRAC',
			isOfflineGrace: true,
			graceDaysRemaining: 12,
			verifiedAt: 1_700_000_000_000,
		});
		const hGrace = createLicenseSectionHarness();
		hGrace.licenseManager.hasStoredKey.mockReturnValue(true);
		renderLicenseSection(hGrace.tab, container);
		expect(container.textContent).toContain(
			t('settings.misc.license.graceDaysRemaining', { days: 12 }),
		);

		// 2) expired 상태에서 refreshBtn과 deactivateBtn 노출 및 동작 확인
		container.innerHTML = '';
		setEntitlementState({
			tier: 'free',
			status: 'expired',
			enabledFeatures: new Set(),
			maskedKey: 'LUMI••••EXPD',
			lastErrorCode: 'network_error',
		});
		const openedModals: Modal[] = [];
		vi.spyOn(Modal.prototype, 'open').mockImplementation(function (this: Modal) {
			openedModals.push(this);
			this.onOpen();
		});

		const hExp = createLicenseSectionHarness();
		hExp.licenseManager.hasStoredKey.mockReturnValue(true);
		renderLicenseSection(hExp.tab, container);

		const refreshBtn = Array.from(container.querySelectorAll<HTMLButtonElement>('.lumina-license-section button'))
			.find((btn) => btn.textContent === t('settings.misc.license.refreshBtn'))!;
		const deactivateBtn = Array.from(container.querySelectorAll<HTMLButtonElement>('.lumina-license-section button'))
			.find((btn) => btn.textContent === t('settings.misc.license.deactivateBtn'))!;
		expect(refreshBtn).toBeDefined();
		expect(deactivateBtn).toBeDefined();

		refreshBtn.click();
		await flushAsync();
		expect(hExp.licenseManager.revalidate).toHaveBeenCalledTimes(1);
		expect(hExp.refreshDisplay).toHaveBeenCalledWith(true);

		deactivateBtn.click();
		expect(openedModals).toHaveLength(1);
		const proceedBtn = Array.from(openedModals[0].contentEl.querySelectorAll<HTMLButtonElement>('button'))
			.find((btn) => btn.textContent === t('uiMessages.modalProceed'))!;
		proceedBtn.click();
		await flushAsync();
		expect(hExp.licenseManager.deactivate).toHaveBeenCalledTimes(1);
	});

	it('동기화된 키가 있으나 미활성화된 2번째 기기에서는 이 기기 활성화 안내·버튼을 노출하고 activateStoredKey를 실행한다', async () => {
		setEntitlementState({
			tier: 'free',
			status: 'inactive',
			enabledFeatures: new Set(),
			maskedKey: 'LUMI••••SYNC',
		});
		const openSpy = vi.spyOn(window, 'open').mockImplementation(() => null);
		const { tab, licenseManager, refreshDisplay, infoBox } = createLicenseSectionHarness();
		licenseManager.hasStoredKey.mockReturnValue(true);
		licenseManager.needsDeviceActivation.mockReturnValue(true);

		// 1) 한도 초과 오류 시 인라인 오류와 포털 링크 노출
		licenseManager.activateStoredKey.mockResolvedValueOnce({
			ok: false,
			code: 'activation_limit',
			message: 'Device limit reached',
		});

		renderLicenseSection(tab, container);

		expect(infoBox).toHaveBeenCalledWith(
			expect.any(HTMLElement),
			t('settings.misc.license.deviceActivationNeededHint'),
			'info',
		);
		const refreshBtn = Array.from(container.querySelectorAll<HTMLButtonElement>('.lumina-license-section button'))
			.find((btn) => btn.textContent === t('settings.misc.license.refreshBtn'));
		expect(refreshBtn).toBeUndefined();

		const activateDeviceBtn = Array.from(container.querySelectorAll<HTMLButtonElement>('.lumina-license-section button'))
			.find((btn) => btn.textContent === t('settings.misc.license.activateThisDeviceBtn'))!;
		expect(activateDeviceBtn).toBeDefined();

		activateDeviceBtn.click();
		await flushAsync();
		expect(licenseManager.activateStoredKey).toHaveBeenCalledTimes(1);
		expect(refreshDisplay).not.toHaveBeenCalled();

		const portalLink = container.querySelector<HTMLButtonElement>('.lumina-license-portal-inline');
		expect(portalLink).not.toBeNull();
		portalLink!.click();
		expect(openSpy).toHaveBeenCalledWith(
			'https://polar.sh/test-portal',
			'_blank',
			'noopener,noreferrer',
		);

		// 2) 재클릭 성공 시 화면 갱신
		licenseManager.activateStoredKey.mockResolvedValueOnce({ ok: true });
		activateDeviceBtn.click();
		await flushAsync();
		expect(licenseManager.activateStoredKey).toHaveBeenCalledTimes(2);
		expect(refreshDisplay).toHaveBeenCalledWith(true);
	});
});
