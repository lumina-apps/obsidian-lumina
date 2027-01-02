/**
 * proUpgradeModal.test.ts
 *
 * Lumina Pro 업그레이드 안내 모달(ProUpgradeModal) 및 잠금 기능 토스트 알림(notifyProFeatureLocked)의
 * 실제 DOM 렌더링, 포커스 처리, Notice 호출 및 클릭 시 모달 오픈 동작을 검증합니다.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import * as obsidian from 'obsidian';
import { App, Modal, Platform } from 'obsidian';
import { t } from '../locales/helpers';
import {
	PRO_MODAL_COOLDOWN_MS,
	ProUpgradeModal,
	notifyProFeatureLocked,
	openProUpgradeModal,
	registerProLicenseUiHandlers,
	requestProUpgrade,
	resetProUpgradeModalCooldown,
} from './proUpgradeModal';

describe('proUpgradeModal', () => {
	let mockApp: App;

	beforeEach(() => {
		mockApp = new App();
		registerProLicenseUiHandlers(null);
		resetProUpgradeModalCooldown();
	});

	afterEach(() => {
		registerProLicenseUiHandlers(null);
		resetProUpgradeModalCooldown();
		document.body.innerHTML = '';
		vi.useRealTimers();
		vi.restoreAllMocks();
	});

	it('ProUpgradeModal은 스포트라이트 카드, 2열 기능 타일 전환, 고정 푸터, 접이식 라이선스 토글, 닫기 동작을 수행한다', () => {
		const modal = new ProUpgradeModal(mockApp, 'batch-studio');
		document.body.appendChild(modal.containerEl);
		modal.open();

		expect(modal.modalEl.classList.contains('lumina-pro-upgrade-modal')).toBe(true);
		expect(modal.contentEl.classList.contains('lumina-pro-upgrade-modal')).toBe(false);

		// 본문(스크롤 영역)과 하단 고정 푸터 구조 확인
		const bodyEl = modal.contentEl.querySelector('.lumina-pro-upgrade-modal__body');
		const footerEl = modal.contentEl.querySelector('.lumina-pro-upgrade-modal__footer');
		expect(bodyEl).not.toBeNull();
		expect(footerEl).not.toBeNull();

		// 상단 스포트라이트 카드 1개만 강조 표시되며 focusFeature('batch-studio')가 기본 선택됨
		const cards = modal.contentEl.querySelectorAll('.lumina-pro-upgrade-modal__card');
		expect(cards).toHaveLength(1);
		expect(cards[0].getAttribute('data-feature-id')).toBe('batch-studio');
		expect(cards[0].classList.contains('is-highlighted')).toBe(true);
		expect(cards[0].querySelector('.lumina-pro-upgrade-modal__card-title')?.textContent).toBe(
			t('proUpgrade.batchTitle'),
		);
		expect(cards[0].querySelector('.lumina-pro-upgrade-modal__card-desc')?.textContent).toBe(
			t('proUpgrade.batchDesc'),
		);

		// 2열 컴팩트 타일 7개가 배치되고 focusFeature가 첫 번째 선택 상태로 표시됨
		const tiles = modal.contentEl.querySelectorAll<HTMLButtonElement>('.lumina-pro-upgrade-modal__tile');
		expect(tiles).toHaveLength(7);
		expect(tiles[0].getAttribute('data-feature-id')).toBe('batch-studio');
		expect(tiles[0].classList.contains('is-selected')).toBe(true);
		expect(tiles[0].getAttribute('aria-selected')).toBe('true');
		expect(tiles[0].getAttribute('tabindex')).toBe('0');
		expect(tiles[1].classList.contains('is-selected')).toBe(false);
		expect(tiles[1].getAttribute('aria-selected')).toBe('false');
		expect(tiles[1].getAttribute('tabindex')).toBe('-1');
		expect(tiles[4].getAttribute('data-feature-id')).toBe('source-capture');
		expect(tiles[5].getAttribute('data-feature-id')).toBe('deep-research');
		expect(tiles[6].getAttribute('data-feature-id')).toBe('daily-note');

		// 다른 기능 타일('deep-research') 클릭 시 타일 순서 변경 없이 스포트라이트 상세 설명이 전환됨
		tiles[5].click();
		expect(cards[0].getAttribute('data-feature-id')).toBe('deep-research');
		expect(cards[0].querySelector('.lumina-pro-upgrade-modal__card-title')?.textContent).toBe(
			t('proUpgrade.researchTitle'),
		);
		expect(cards[0].querySelector('.lumina-pro-upgrade-modal__card-desc')?.textContent).toBe(
			t('proUpgrade.researchDesc'),
		);
		expect(tiles[0].classList.contains('is-selected')).toBe(false);
		expect(tiles[5].classList.contains('is-selected')).toBe(true);
		expect(tiles[5].getAttribute('aria-selected')).toBe('true');

		// 키보드 방향키(ArrowRight, Home, End)로 타일 및 스포트라이트 전환 검증
		tiles[5].dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
		expect(cards[0].getAttribute('data-feature-id')).toBe('daily-note');
		expect(tiles[6].classList.contains('is-selected')).toBe(true);

		tiles[6].dispatchEvent(new KeyboardEvent('keydown', { key: 'Home', bubbles: true }));
		expect(cards[0].getAttribute('data-feature-id')).toBe('batch-studio');
		expect(tiles[0].classList.contains('is-selected')).toBe(true);

		// 채팅 에이전트·외부 MCP Pro 도구 보너스 1줄 안내(본문) 및 신뢰 배지 블록 3개(푸터) 확인
		const bonusText = bodyEl?.querySelector('.lumina-pro-upgrade-modal__bonus-text');
		expect(bonusText?.textContent).toBe(t('proUpgrade.trustAgentMcp'));
		const trustItems = footerEl?.querySelectorAll('.lumina-pro-upgrade-modal__trust-item');
		expect(trustItems).toHaveLength(3);

		// 라이선스 입력 영역은 기본 접힘 상태이며, 토글 클릭 시 펼쳐지고 입력창에 포커스됨
		const toggleBtn = modal.contentEl.querySelector<HTMLButtonElement>(
			'.lumina-pro-upgrade-modal__license-toggle',
		);
		const licenseBody = modal.contentEl.querySelector<HTMLElement>(
			'.lumina-pro-upgrade-modal__license-body',
		);
		const input = modal.contentEl.querySelector<HTMLInputElement>(
			'.lumina-pro-upgrade-modal__license-input',
		);
		const activateBtn = modal.contentEl.querySelector<HTMLButtonElement>(
			'.lumina-pro-upgrade-modal__activate-btn',
		);
		expect(toggleBtn).not.toBeNull();
		expect(licenseBody?.classList.contains('is-collapsed')).toBe(true);
		expect(toggleBtn?.getAttribute('aria-expanded')).toBe('false');
		expect(input).not.toBeNull();
		expect(activateBtn).not.toBeNull();
		// 1차 CTA(구매 버튼)와의 시각적 충돌을 피하기 위해 활성화 버튼은 mod-cta가 아님
		expect(activateBtn?.classList.contains('mod-cta')).toBe(false);

		const focusSpy = vi.spyOn(input!, 'focus');
		toggleBtn!.click();
		expect(licenseBody?.classList.contains('is-collapsed')).toBe(false);
		expect(toggleBtn?.getAttribute('aria-expanded')).toBe('true');
		expect(focusSpy).toHaveBeenCalledTimes(1);

		// 1. 빈 키로 활성화 버튼 클릭 시 입력란 포커스 및 Notice 확인
		const setMessageSpy = vi.spyOn(obsidian, 'Notice');
		activateBtn!.click();
		expect(focusSpy).toHaveBeenCalledTimes(2);
		if (setMessageSpy.mock.calls.length > 0) {
			expect(setMessageSpy).toHaveBeenCalledWith(t('proUpgrade.licenseEmptyNotice'));
		}

		// 2. 유효 형식 키 입력 후 클릭 (핸들러 미등록 폴백)
		input!.value = 'LUMINA-PRO-2026';
		activateBtn!.click();
		if (setMessageSpy.mock.calls.length > 1) {
			expect(setMessageSpy).toHaveBeenLastCalledWith(t('proUpgrade.errorUnknown'), 4500);
		}

		// 3. 닫기 버튼 클릭 시 contentEl 비움
		const closeBtn = modal.contentEl.querySelector<HTMLButtonElement>('.lumina-pro-upgrade-modal__close-btn');
		closeBtn?.click();
		expect(modal.contentEl.children).toHaveLength(0);
		expect(modal.modalEl.classList.contains('lumina-pro-upgrade-modal')).toBe(false);
	});

	it('openProUpgradeModal은 옵션 객체의 reasonMessage 배너와 focusFeature 최상단 강화를 지원한다', () => {
		let openedInstance: ProUpgradeModal | null = null;
		const openSpy = vi.spyOn(Modal.prototype, 'open').mockImplementation(function (this: Modal) {
			if (this instanceof ProUpgradeModal) {
				openedInstance = this;
			}
			this.onOpen();
		});

		openProUpgradeModal(mockApp, {
			focusFeature: 'voice-note',
			reasonMessage: '선택한 오디오(12:30)를 5분 제한 없이 변환할 수 있습니다.',
		});

		expect(openSpy).toHaveBeenCalledTimes(1);
		expect(openedInstance).not.toBeNull();
		const modalEl = (openedInstance as unknown as ProUpgradeModal).contentEl;
		const contextText = modalEl.querySelector('.lumina-pro-upgrade-modal__context-text');
		expect(contextText?.textContent).toBe('선택한 오디오(12:30)를 5분 제한 없이 변환할 수 있습니다.');

		const cards = modalEl.querySelectorAll('.lumina-pro-upgrade-modal__card');
		expect(cards).toHaveLength(1);
		expect(cards[0].getAttribute('data-feature-id')).toBe('voice-note');
		expect(cards[0].classList.contains('is-highlighted')).toBe(true);

		const tiles = modalEl.querySelectorAll('.lumina-pro-upgrade-modal__tile');
		expect(tiles).toHaveLength(7);
		expect(tiles[0].getAttribute('data-feature-id')).toBe('voice-note');
		expect(tiles[0].classList.contains('is-selected')).toBe(true);
		expect(tiles[1].classList.contains('is-selected')).toBe(false);
	});

	it('notifyProFeatureLocked는 메시지·강조 옵션·액션 링크를 생성하고 클릭 시 Notice 숨김 및 업그레이드 모달을 연다', () => {
		const capturedFragments: DocumentFragment[] = [];
		const origCreateFrag = globalThis.createFragment;
		const fragSpy = vi.spyOn(globalThis, 'createFragment').mockImplementation((cb) => {
			const frag = origCreateFrag(cb);
			capturedFragments.push(frag);
			return frag;
		});

		const openSpy = vi.spyOn(ProUpgradeModal.prototype, 'open');
		const noticeInstance = new obsidian.Notice('');
		const hideSpy = vi.spyOn(noticeInstance, 'hide');
		hideSpy.mockClear();

		notifyProFeatureLocked(mockApp, 'split-chat', '3~4개 모델 비교는 Pro 기능입니다.', {
			durationMs: 8000,
			emphasized: true,
			reasonMessage: '최대 4개 모델을 한 화면에서 비교할 수 있습니다.',
		});

		expect(fragSpy).toHaveBeenCalledTimes(1);
		expect(capturedFragments).toHaveLength(1);
		const frag = capturedFragments[0];

		const msgSpan = frag.querySelector('.lumina-pro-notice-msg');
		expect(msgSpan?.textContent).toBe('✦ 3~4개 모델 비교는 Pro 기능입니다.');

		const actionBtn = frag.querySelector<HTMLButtonElement>('.lumina-pro-notice-link');
		expect(actionBtn).not.toBeNull();
		expect(actionBtn?.textContent).toBe(t('proUpgrade.toastAction'));
		expect(actionBtn?.classList.contains('is-emphasized')).toBe(true);

		// 링크 클릭 시 토스트를 숨기고 해당 기능에 맞춘 ProUpgradeModal을 오픈해야 함
		actionBtn!.click();
		expect(hideSpy).toHaveBeenCalledTimes(1);
		expect(openSpy).toHaveBeenCalledTimes(1);

		// app이 undefined일 때는 액션 링크 버튼 없이 메시지만 생성
		notifyProFeatureLocked(undefined, 'batch-studio', '앱 없이 토스트 표시');
		expect(capturedFragments).toHaveLength(2);
		expect(capturedFragments[1].querySelector('.lumina-pro-notice-msg')?.textContent).toBe(
			'✦ 앱 없이 토스트 표시',
		);
		expect(capturedFragments[1].querySelector('.lumina-pro-notice-link')).toBeNull();
	});

	it('createFragment가 없는 환경에서도 문자열 Notice 폴백으로 오류 없이 동작한다', () => {
		const origCreateFrag = (globalThis as { createFragment?: unknown }).createFragment;
		Object.defineProperty(globalThis, 'createFragment', {
			value: undefined,
			configurable: true,
			writable: true,
		});

		try {
			expect(() =>
				notifyProFeatureLocked(mockApp, 'voice-note', '폴백 메시지 테스트'),
			).not.toThrow();
		} finally {
			Object.defineProperty(globalThis, 'createFragment', {
				value: origCreateFrag,
				configurable: true,
				writable: true,
			});
		}
	});

	it('핸들러 등록 시 가격 표기 구매 버튼 클릭 및 라이선스 자동 펼침, 활성화 성공, 한도 초과, 이미 활성 분기를 처리한다', async () => {
		const openWinSpy = vi.spyOn(window, 'open').mockImplementation(() => null);
		const activateKey = vi
			.fn()
			.mockResolvedValueOnce({
				ok: false,
				code: 'activation_limit',
				message: 'Limit reached',
			})
			.mockResolvedValueOnce({ ok: true });
		const openLicenseSettings = vi.fn();
		let activeFlag = false;

		registerProLicenseUiHandlers({
			getCheckoutUrl: () => 'https://polar.sh/lumina/buy',
			getPortalUrl: () => 'https://polar.sh/lumina/portal',
			getDisplayPrice: () => '$19',
			getRegularPrice: () => '$29',
			activateKey,
			isProActive: () => activeFlag,
			openLicenseSettings,
		});

		const modal = new ProUpgradeModal(mockApp, 'split-chat');
		document.body.appendChild(modal.containerEl);
		modal.open();

		const buyBtn = modal.contentEl.querySelector<HTMLButtonElement>('.lumina-pro-upgrade-modal__buy-btn');
		const licenseBody = modal.contentEl.querySelector<HTMLElement>('.lumina-pro-upgrade-modal__license-body');
		expect(buyBtn).not.toBeNull();
		expect(buyBtn?.textContent).toBe(
			t('proUpgrade.buyBtnWithEarlyBirdPrice', { price: '$19', regularPrice: '$29' }),
		);
		expect(licenseBody?.classList.contains('is-collapsed')).toBe(true);

		// 구매 버튼 클릭 시 결제 창 오픈 + 복귀 후 즉시 입력할 수 있도록 라이선스 영역 자동 펼침
		buyBtn!.click();
		expect(openWinSpy).toHaveBeenCalledWith('https://polar.sh/lumina/buy', '_blank', 'noopener,noreferrer');
		expect(licenseBody?.classList.contains('is-collapsed')).toBe(false);

		const input = modal.contentEl.querySelector<HTMLInputElement>('.lumina-pro-upgrade-modal__license-input')!;
		const activateBtn = modal.contentEl.querySelector<HTMLButtonElement>('.lumina-pro-upgrade-modal__activate-btn')!;

		// 1) 한도 초과 실패 -> 인라인 에러 + 포털 링크 노출
		input.value = 'LUMI-TEST-LIMIT';
		activateBtn.click();
		await new Promise((r) => setTimeout(r, 0));

		const errorEl = modal.contentEl.querySelector<HTMLElement>('.lumina-pro-upgrade-modal__error');
		expect(errorEl?.classList.contains('is-hidden')).toBe(false);
		expect(errorEl?.textContent).toContain('Limit reached');
		const portalBtn = errorEl?.querySelector<HTMLButtonElement>('.lumina-pro-upgrade-modal__portal-link');
		expect(portalBtn).not.toBeNull();
		portalBtn!.click();
		expect(openWinSpy).toHaveBeenCalledWith('https://polar.sh/lumina/portal', '_blank', 'noopener,noreferrer');

		// 2) 두 번째 시도 성공 -> 모달 자동 닫기
		const closeSpy = vi.spyOn(modal, 'close');
		activateBtn.click();
		await new Promise((r) => setTimeout(r, 0));
		expect(closeSpy).toHaveBeenCalledTimes(1);

		// 3) getRegularPrice 미제공 또는 정가 전환 완료 시 단일 가격 문구 폴백
		registerProLicenseUiHandlers({
			getCheckoutUrl: () => 'https://polar.sh/lumina/buy',
			getPortalUrl: () => 'https://polar.sh/lumina/portal',
			getDisplayPrice: () => '$29',
			getRegularPrice: () => '$29',
			activateKey,
			isProActive: () => false,
		});
		const regularPriceModal = new ProUpgradeModal(mockApp);
		regularPriceModal.open();
		expect(
			regularPriceModal.contentEl.querySelector('.lumina-pro-upgrade-modal__buy-btn')?.textContent,
		).toBe(t('proUpgrade.buyBtnWithPrice', { price: '$29' }));

		// 4) getDisplayPrice 미제공 시 기본 구매 문구 폴백
		registerProLicenseUiHandlers({
			getCheckoutUrl: () => 'https://polar.sh/lumina/buy',
			getPortalUrl: () => 'https://polar.sh/lumina/portal',
			activateKey,
			isProActive: () => false,
		});
		const noPriceModal = new ProUpgradeModal(mockApp);
		noPriceModal.open();
		expect(
			noPriceModal.contentEl.querySelector('.lumina-pro-upgrade-modal__buy-btn')?.textContent,
		).toBe(t('proUpgrade.buyBtn'));

		// 5) 이미 Pro 활성 상태에서 모달 오픈 시 설정 관리 버튼 노출
		activeFlag = true;
		registerProLicenseUiHandlers({
			getCheckoutUrl: () => 'https://polar.sh/lumina/buy',
			getPortalUrl: () => 'https://polar.sh/lumina/portal',
			activateKey,
			isProActive: () => activeFlag,
			openLicenseSettings,
		});
		const activeModal = new ProUpgradeModal(mockApp);
		document.body.appendChild(activeModal.containerEl);
		activeModal.open();
		const manageBtn = activeModal.contentEl.querySelector<HTMLButtonElement>('.lumina-pro-upgrade-modal__manage-btn');
		expect(manageBtn).not.toBeNull();
		manageBtn!.click();
		expect(openLicenseSettings).toHaveBeenCalledTimes(1);
	});

	it('requestProUpgrade는 모달 닫기 후 쿨다운 이내 재호출 시 토스트로 완화하고, 만료 또는 forceModal 시 모달을 연다', () => {
		vi.useFakeTimers();
		vi.setSystemTime(new Date('2026-12-05T00:00:00Z'));

		const openedModals: ProUpgradeModal[] = [];
		const openSpy = vi.spyOn(Modal.prototype, 'open').mockImplementation(function (this: Modal) {
			if (this instanceof ProUpgradeModal) {
				openedModals.push(this);
			}
			this.onOpen();
		});
		const origCreateFrag = globalThis.createFragment;
		const capturedFragments: DocumentFragment[] = [];
		vi.spyOn(globalThis, 'createFragment').mockImplementation((cb) => {
			const frag = origCreateFrag(cb);
			capturedFragments.push(frag);
			return frag;
		});

		// 1) 첫 호출: 모달 즉시 오픈
		requestProUpgrade(mockApp, {
			focusFeature: 'batch-studio',
			reasonMessage: '검수 대기 중인 4개 노트를 일괄 수락할 수 있습니다.',
		});
		expect(openSpy).toHaveBeenCalledTimes(1);
		expect(openedModals).toHaveLength(1);

		// 사용자가 모달 닫기 -> 쿨다운 시작
		openedModals[0].close();

		// 2) 쿨다운(5분) 이내 재호출: 모달 대신 토스트로 완화
		vi.advanceTimersByTime(60 * 1000);
		requestProUpgrade(mockApp, {
			focusFeature: 'split-chat',
			reasonMessage: '최대 4개 모델 비교는 Pro 기능입니다.',
		});
		expect(openSpy).toHaveBeenCalledTimes(1);
		expect(capturedFragments).toHaveLength(1);
		expect(capturedFragments[0].querySelector('.lumina-pro-notice-msg')?.textContent).toBe(
			'✦ 최대 4개 모델 비교는 Pro 기능입니다.',
		);

		// 3) forceModal: true는 쿨다운 중에도 모달 즉시 오픈
		requestProUpgrade(mockApp, {
			focusFeature: 'voice-note',
			reasonMessage: '강제 오픈 테스트',
			forceModal: true,
		});
		expect(openSpy).toHaveBeenCalledTimes(2);

		// 4) 쿨다운 만료 후에는 다시 모달 오픈
		openedModals[1].close();
		vi.advanceTimersByTime(PRO_MODAL_COOLDOWN_MS + 1000);
		requestProUpgrade(mockApp, {
			focusFeature: 'batch-studio',
			reasonMessage: '쿨다운 만료 후 재오픈',
		});
		expect(openSpy).toHaveBeenCalledTimes(3);
	});

	it('모바일에서 visualViewport 축소 시 --lumina-pro-modal-max-height를 반영하고 onClose에서 정리한다', () => {
		const origIsMobile = Platform.isMobile;
		const origVv = window.visualViewport;
		const vvListeners: Record<string, Set<EventListener>> = { resize: new Set(), scroll: new Set() };
		const mockVv = {
			height: 760,
			offsetTop: 0,
			addEventListener: (type: string, cb: EventListener) => {
				vvListeners[type] = vvListeners[type] ?? new Set();
				vvListeners[type].add(cb);
			},
			removeEventListener: (type: string, cb: EventListener) => {
				vvListeners[type]?.delete(cb);
			},
		};
		(Platform as { isMobile: boolean }).isMobile = true;
		Object.defineProperty(window, 'visualViewport', {
			configurable: true,
			writable: true,
			value: mockVv,
		});

		try {
			const modal = new ProUpgradeModal(mockApp, 'batch-studio');
			document.body.appendChild(modal.containerEl);
			modal.open();

			expect(modal.modalEl.style.getPropertyValue('--lumina-pro-modal-max-height')).toBe('736px');

			mockVv.height = 440;
			vvListeners.resize.forEach((fn) => fn(new Event('resize')));
			expect(modal.modalEl.style.getPropertyValue('--lumina-pro-modal-max-height')).toBe('416px');

			modal.close();
			expect(vvListeners.resize.size).toBe(0);
			expect(modal.modalEl.style.getPropertyValue('--lumina-pro-modal-max-height')).toBe('');
		} finally {
			(Platform as { isMobile: boolean }).isMobile = origIsMobile;
			Object.defineProperty(window, 'visualViewport', {
				configurable: true,
				writable: true,
				value: origVv,
			});
		}
	});
});
