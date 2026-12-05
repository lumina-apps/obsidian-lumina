/**
 * healthStore.ts
 *
 * Lumina 볼트 건강검진(Vault Health) 독립 뷰의 전역 런타임 상태 스토어.
 * - 현재 활성 탭 및 최근 무료 진단 리포트 캐시 관리
 * - Smart Discovery 요약 바 · 중복 경고 딥링크 · 커맨드 팔레트 연동 지원
 */

import { get, writable } from 'svelte/store';
import type { HealthScanReport, VaultHealthTab } from '../../shared/types/health.types';

export type { VaultHealthTab };

/** 스캔 진행률 표시 정보 */
export interface HealthScanProgress {
	phase: string;
	percent: number;
}

/** 볼트 건강검진 뷰 런타임 상태 */
export interface VaultHealthState {
	activeTab: VaultHealthTab;
	report: HealthScanReport | null;
	isScanning: boolean;
	scanProgress: HealthScanProgress | null;
	lastError: string | null;
	focusedDuplicatePath: string | null;
}

function createInitialHealthState(): VaultHealthState {
	return {
		activeTab: 'overview',
		report: null,
		isScanning: false,
		scanProgress: null,
		lastError: null,
		focusedDuplicatePath: null,
	};
}

/** 전역 볼트 건강검진 상태 스토어 */
export const healthStore = writable<VaultHealthState>(createInitialHealthState());

/** 현재 볼트 건강검진 상태 스냅샷을 반환합니다. */
export function getHealthState(): VaultHealthState {
	return get(healthStore);
}

/** 볼트 건강검진 상태 일부를 부분 업데이트합니다. */
export function patchHealthState(patch: Partial<VaultHealthState>): void {
	healthStore.update((state) => ({
		...state,
		...patch,
	}));
}

/** 볼트 건강검진 활성 탭을 전환합니다. */
export function setHealthActiveTab(tab: VaultHealthTab): void {
	healthStore.update((state) => ({
		...state,
		activeTab: tab,
	}));
}

/** 무료 건강검진 스캔 리포트를 저장합니다. */
export function setHealthReport(report: HealthScanReport | null): void {
	healthStore.update((state) => ({
		...state,
		report,
		lastError: null,
	}));
}

/** 스캔 진행 여부 및 진행률을 갱신합니다. */
export function setHealthScanning(
	isScanning: boolean,
	scanProgress: HealthScanProgress | null = null,
): void {
	healthStore.update((state) => ({
		...state,
		isScanning,
		scanProgress,
	}));
}

/** 스캔 중 발생한 오류 메시지를 기록합니다. */
export function setHealthError(lastError: string | null): void {
	healthStore.update((state) => ({
		...state,
		lastError,
		isScanning: false,
		scanProgress: null,
	}));
}

/** 특정 탭(및 선택적 중복 대상 파일 경로)으로 건강검진 상태를 전환합니다. */
export function openVaultHealthAt(
	tab: VaultHealthTab,
	focusedDuplicatePath: string | null = null,
): void {
	healthStore.update((state) => ({
		...state,
		activeTab: tab,
		focusedDuplicatePath,
	}));
}

/** 볼트 건강검진 상태를 초기 상태로 재설정합니다. */
export function resetHealthStore(): void {
	healthStore.set(createInitialHealthState());
}
