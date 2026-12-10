import { describe, it, expect, beforeEach } from 'vitest';
import { get } from 'svelte/store';
import {
	entitlementStore,
	isProActive,
	hasProFeature,
	canUseProFeature,
	hasFeatureAccess,
	canUseFeature,
	setReleasedFeatures,
	setEntitlementState,
	resetEntitlementState,
	initEntitlementStore,
	FREE_MAX_SPLIT_SLOTS,
	PRO_MAX_SPLIT_SLOTS,
	FREE_MAX_BATCH_FILES,
	FREE_MAX_VOICE_DURATION_SEC,
	FREE_MAX_CAPTURE_SOURCES,
	FREE_MAX_CAPTURE_YOUTUBE_SEC,
	FREE_MAX_CAPTURE_PDF_PAGES,
} from './entitlementStore';

describe('entitlementStore', () => {
	beforeEach(() => {
		resetEntitlementState();
	});

	it('기본 상태는 무료(free/inactive)이며 Freemium 진입점은 열리고 Pro 등급은 잠겨 있어야 한다', () => {
		const state = get(entitlementStore);
		expect(state.tier).toBe('free');
		expect(state.status).toBe('inactive');
		expect(state.enabledFeatures.size).toBe(0);
		expect(get(isProActive)).toBe(false);
		expect(canUseFeature('split-chat')).toBe(true);
		expect(canUseFeature('batch-studio')).toBe(true);
		expect(canUseFeature('voice-note')).toBe(true);
		expect(canUseFeature('vault-health')).toBe(true);
		expect(canUseFeature('source-capture')).toBe(true);
		expect(canUseProFeature('split-chat')).toBe(false);
		expect(canUseProFeature('source-capture')).toBe(false);
		expect(get(hasProFeature('split-chat'))).toBe(false);
	});

	it('initEntitlementStore는 테스트/프로덕션 환경에서 기본 무료 상태로 초기화한다', () => {
		setEntitlementState({
			tier: 'pro',
			status: 'active',
			enabledFeatures: new Set(['split-chat']),
		});
		expect(canUseProFeature('split-chat')).toBe(true);

		initEntitlementStore();
		expect(canUseProFeature('split-chat')).toBe(false);
		expect(get(isProActive)).toBe(false);
		expect(canUseFeature('split-chat')).toBe(true);
	});

	it('setEntitlementState로 Pro 활성 상태를 주입하면 반응형 및 동기 판별이 모두 true가 된다', () => {
		const featureReadable = hasProFeature('split-chat');
		const observed: boolean[] = [];
		const unsub = featureReadable.subscribe((val) => observed.push(val));

		setEntitlementState({
			tier: 'pro',
			status: 'active',
			enabledFeatures: new Set(['split-chat']),
			expiresAt: 9999999999999,
			verifiedAt: 1700000000000,
		});

		expect(canUseProFeature('split-chat')).toBe(true);
		expect(get(isProActive)).toBe(true);
		expect(get(featureReadable)).toBe(true);
		expect(observed).toEqual([false, true]);

		resetEntitlementState();
		expect(canUseProFeature('split-chat')).toBe(false);
		expect(get(featureReadable)).toBe(false);
		expect(observed).toEqual([false, true, false]);

		unsub();
	});

	it('tier가 pro여도 status가 expired/invalid면 기능이 잠겨 있어야 한다', () => {
		setEntitlementState({
			tier: 'pro',
			status: 'expired',
			enabledFeatures: new Set(['split-chat']),
			releasedFeatures: new Set(),
		});
		expect(canUseFeature('split-chat')).toBe(false);
		expect(canUseProFeature('split-chat')).toBe(false);
		expect(get(isProActive)).toBe(false);

		setEntitlementState({
			tier: 'pro',
			status: 'invalid',
			enabledFeatures: new Set(['split-chat']),
			releasedFeatures: new Set(),
		});
		expect(canUseFeature('split-chat')).toBe(false);
		expect(canUseProFeature('split-chat')).toBe(false);
	});

	it('status가 active여도 enabledFeatures에 없는 기능은 false를 반환한다', () => {
		setEntitlementState({
			tier: 'pro',
			status: 'active',
			enabledFeatures: new Set(),
			releasedFeatures: new Set(),
		});
		expect(get(isProActive)).toBe(true);
		expect(canUseFeature('split-chat')).toBe(false);
		expect(canUseFeature('batch-studio')).toBe(false);
		expect(canUseFeature('voice-note')).toBe(false);
		expect(canUseFeature('vault-health')).toBe(false);
	});

	it('batch-studio Pro 권한 역시 기본 잠금 상태이며 활성 시에만 true를 반환한다', () => {
		expect(canUseProFeature('batch-studio')).toBe(false);
		setEntitlementState({
			tier: 'pro',
			status: 'active',
			enabledFeatures: new Set(['batch-studio']),
		});
		expect(canUseProFeature('batch-studio')).toBe(true);
		expect(canUseProFeature('split-chat')).toBe(false);
	});

	it('voice-note Pro 권한 역시 기본 잠금 상태이며 활성 시에만 true를 반환한다', () => {
		expect(canUseProFeature('voice-note')).toBe(false);
		expect(get(hasProFeature('voice-note'))).toBe(false);
		setEntitlementState({
			tier: 'pro',
			status: 'active',
			enabledFeatures: new Set(['voice-note']),
		});
		expect(canUseProFeature('voice-note')).toBe(true);
		expect(get(hasProFeature('voice-note'))).toBe(true);
		expect(canUseProFeature('split-chat')).toBe(false);

		resetEntitlementState();
		expect(canUseProFeature('voice-note')).toBe(false);
	});

	it('Freemium releasedFeatures 제어 시 진입점 접근(canUseFeature)만 열리거나 닫히며 Pro 등급(canUseProFeature/hasProFeature)은 false를 유지한다', () => {
		expect(FREE_MAX_SPLIT_SLOTS).toBe(2);
		expect(PRO_MAX_SPLIT_SLOTS).toBe(4);
		expect(FREE_MAX_BATCH_FILES).toBe(5);
		expect(FREE_MAX_VOICE_DURATION_SEC).toBe(300);
		expect(FREE_MAX_CAPTURE_SOURCES).toBe(1);
		expect(FREE_MAX_CAPTURE_YOUTUBE_SEC).toBe(1800);
		expect(FREE_MAX_CAPTURE_PDF_PAGES).toBe(20);

		setReleasedFeatures([]);
		const splitAccess = hasFeatureAccess('split-chat');
		const splitPro = hasProFeature('split-chat');

		expect(get(splitAccess)).toBe(false);
		expect(get(splitPro)).toBe(false);
		expect(canUseProFeature('split-chat')).toBe(false);

		setReleasedFeatures(['split-chat', 'batch-studio', 'voice-note', 'vault-health', 'source-capture']);

		expect(canUseFeature('split-chat')).toBe(true);
		expect(canUseFeature('batch-studio')).toBe(true);
		expect(canUseFeature('voice-note')).toBe(true);
		expect(canUseFeature('vault-health')).toBe(true);
		expect(canUseFeature('source-capture')).toBe(true);
		expect(get(splitAccess)).toBe(true);

		expect(canUseProFeature('split-chat')).toBe(false);
		expect(canUseProFeature('batch-studio')).toBe(false);
		expect(canUseProFeature('voice-note')).toBe(false);
		expect(canUseProFeature('vault-health')).toBe(false);
		expect(canUseProFeature('source-capture')).toBe(false);
		expect(get(splitPro)).toBe(false);
		expect(get(isProActive)).toBe(false);

		setReleasedFeatures([]);
		expect(canUseFeature('split-chat')).toBe(false);
		expect(get(splitAccess)).toBe(false);
	});
});
