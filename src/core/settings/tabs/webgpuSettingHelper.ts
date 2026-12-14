/**
 * webgpuSettingHelper.ts
 *
 * 로컬 추론(임베딩 / Whisper) 설정의 WebGPU 실행 백엔드 드롭다운,
 * 실시간 하드웨어/가드 상태 표시 및 크래시 복구('다시 시도') 버튼을 렌더링합니다.
 */

import { Setting } from 'obsidian';
import type {
	LocalInferenceDevicePreference,
	LocalInferenceWorkload,
} from '../../../shared/types/settings.types';
import { t } from '../../../shared/locales/helpers';
import { normalizeLocalInferencePreference } from '../../../shared/utils/webgpuUtils';
import {
	resetWebGpuGuard,
	resolveLocalInferenceDevice,
	type ResolvedLocalInferenceDevice,
} from '../../inference/webgpuGuard';
import type { LuminaSettingTab } from '../settingTab';

export interface LocalInferenceBackendSettingOptions {
	tab: LuminaSettingTab;
	containerEl: HTMLElement;
	workload: LocalInferenceWorkload;
	name: string;
	baseDesc: string;
	currentValue: LocalInferenceDevicePreference | undefined;
	onPreferenceChange: (value: LocalInferenceDevicePreference) => Promise<void>;
	onRetryAfterCrash?: () => Promise<void>;
}

/**
 * resolveLocalInferenceDevice 결과를 사용자 친화적인 상태 문자열로 변환합니다.
 */
function formatResolvedStatusText(resolved: ResolvedLocalInferenceDevice): string {
	switch (resolved.source) {
		case 'auto-whitelisted':
			return t('settings.connections.localEmbeddingWebgpu.statusAutoActive', {
				device: resolved.capability?.adapterLabel ?? 'GPU',
			});
		case 'auto-skipped':
			if (resolved.capability?.available) {
				return t('settings.connections.localEmbeddingWebgpu.statusAutoCpuFallback', {
					device: resolved.capability.adapterLabel ?? 'GPU',
				});
			}
			return t('settings.connections.localEmbeddingWebgpu.statusUnavailable');
		case 'crash-guard':
			return t('settings.connections.localEmbeddingWebgpu.statusCrashDisabled');
		case 'forced-webgpu':
			return resolved.capability?.available
				? t('settings.connections.localEmbeddingWebgpu.statusAvailable', {
						device: resolved.capability.adapterLabel ?? 'GPU',
					})
				: t('settings.connections.localEmbeddingWebgpu.statusUnavailable');
		case 'forced-wasm':
			return t('settings.connections.localEmbeddingWebgpu.statusForcedCpu');
		case 'mobile':
		default:
			return t('settings.connections.localEmbeddingWebgpu.statusUnavailable');
	}
}

/**
 * 데스크톱 로컬 추론 백엔드('auto' | 'webgpu' | 'wasm') 설정 UI를 공통 렌더링합니다.
 */
export function renderLocalInferenceBackendSetting(
	options: LocalInferenceBackendSettingOptions,
): void {
	const {
		tab,
		containerEl,
		workload,
		name,
		baseDesc,
		currentValue,
		onPreferenceChange,
		onRetryAfterCrash,
	} = options;

	const normalized = normalizeLocalInferencePreference(currentValue);
	const setting = new Setting(containerEl)
		.setName(name)
		.setDesc(baseDesc)
		.addDropdown((dd) => {
			dd.addOption('auto', t('settings.connections.localEmbeddingWebgpu.optionAuto'));
			dd.addOption('webgpu', t('settings.connections.localEmbeddingWebgpu.optionWebgpu'));
			dd.addOption('wasm', t('settings.connections.localEmbeddingWebgpu.optionWasm'));
			dd.setValue(normalized);
			dd.onChange(async (val) => {
				const pref = normalizeLocalInferencePreference(val);
				if (pref === 'webgpu') {
					resetWebGpuGuard(tab.plugin.app, workload);
				}
				await onPreferenceChange(pref);
			});
		});

	const descEl = setting.descEl;
	void resolveLocalInferenceDevice(tab.plugin.app, normalized, workload, { dryRun: true }).then(
		(resolved) => {
			if (!descEl || !descEl.isConnected) return;
			const statusText = formatResolvedStatusText(resolved);
			descEl.setText(`${baseDesc} (${statusText})`);

			if (resolved.source === 'crash-guard') {
				setting.addExtraButton((btn) => {
					btn.setIcon('rotate-ccw')
						.setTooltip(t('settings.connections.localEmbeddingWebgpu.retryButton'))
						.onClick(async () => {
							resetWebGpuGuard(tab.plugin.app, workload);
							await onRetryAfterCrash?.();
							tab.refreshDisplay();
						});
				});
			}
		},
	);
}
