/**
 * RagEngineSection.ts
 *
 * RAG 엔진(임베딩) 섹션 렌더링.
 * ConnectionsTab에서 분리.
 */

import { Notice, Platform, Setting } from 'obsidian';

import { createMultilineDesc } from '../../../../shared/utils/domUtils';
import type { LuminaSettingTab } from '../../settingTab';
import { t } from '../../../../shared/locales/helpers';
import { setIndexingStatus } from '../../../store/ragStore';
import { initEmbeddingWorker } from '../../../../features/rag/ragInitializer';
import { debugLogger } from '../../../../shared/debugLogger';
import {
	buildEmbeddingModelOptions,
	parseProviderModelValue,
	toProviderModelValue,
	normalizeError,
} from '../../../../shared/utils/settingHelpers';
import { isProviderSupportedOnCurrentPlatform } from '../../../../shared/utils/modelUtils';
import { PROVIDER_CATEGORIES } from '../../../../shared/types/settings.types';
import { probeWebGpuCapability } from '../../../../shared/utils/webgpuUtils';

export function renderRagEngineSection(tab: LuminaSettingTab, el: HTMLElement): void {
	const s = tab.plugin.settings.connections;

	tab.sectionHeading(el, t('settings.connections.ragEngine.name'));

	const descEl = createMultilineDesc(`${t('settings.connections.ragEngine.desc')}\n${t('settings.connections.ragEngine.privacyNotice')}`);

	const customEmbeddingProvider = s.embedding.mode === 'custom'
		? s.providers.find(p => p.id === s.embedding.providerId)
		: undefined;
	const isMobileUnsupportedCustom = Platform.isMobile
		&& s.embedding.mode === 'custom'
		&& Boolean(customEmbeddingProvider)
		&& !isProviderSupportedOnCurrentPlatform(customEmbeddingProvider!.type);
	const isMobileLocked = (Platform.isMobile && s.embedding.mode === 'auto') || isMobileUnsupportedCustom;
	if (Platform.isMobile) {
		tab.infoBox(
			el,
			t('settings.connections.ragEngine.mobileWarning'),
			'warning',
		);
	}

	const ragCard = el.createDiv({ cls: `lumina-feature-card${s.ragEnabled && !isMobileLocked ? ' is-active' : ''}` });

	new Setting(ragCard)
		.setName(t('settings.connections.ragEngine.name'))
		.setDesc(descEl)
		.addToggle(toggle => {
			toggle.setValue(isMobileLocked ? false : s.ragEnabled).onChange(async (val) => {
				s.ragEnabled = val;
				await tab.saveAndSync();
				if (val && !(Platform.isMobile && s.embedding.mode === 'auto')) {
					// 워커 초기화는 백그라운드에서 실행 (설정 시 UI 반복 방지)
					initEmbeddingWorker(tab.plugin).catch((err: unknown) =>
						debugLogger.logError('rag', normalizeError(err, `RAG 초기화 실패: ${String(err)}`))
					);
				} else if (!val) {
					// 비활성화: 워커 및 인덱서 정리
					if (tab.plugin.indexer) {
						tab.plugin.indexer.destroy();
						tab.plugin.indexer = null;
					}
					if (tab.plugin.embeddingWorker) {
						tab.plugin.embeddingWorker.terminate();
						tab.plugin.embeddingWorker = null;
					}
					setIndexingStatus('idle');
				}
				tab.refreshDisplay();
			});
			if (isMobileLocked) {
				// UI에서만 비활성 표시하며, 동기화된 데스크탑 ragEnabled 설정 원본은 덮어쓰지 않음
				toggle.setDisabled(true);
			}
		});

	if (!tab.showAdvanced) {
		el.createDiv({
			text: t('settings.connections.ragEngine.customGuide'),
			attr: { style: 'color: var(--text-muted); font-size: 0.85em; margin-top: 4px; margin-bottom: 12px; padding-left: 2px;' }
		});
	}

	// 고급 설정 활성화 + (RAG 켜짐 또는 모바일 환경) → 임베딩 모델 선택 UI 표시
	// 모바일에서는 기본 auto 모드일 때 RAG 토글이 잠기므로, 클라우드 임베딩을 선택할 수 있도록 고급 설정에서 항상 노출
	if (tab.showAdvanced && (s.ragEnabled || Platform.isMobile)) {
		renderEmbeddingModelSelector(tab, el);
	} else if (tab.showAdvanced && !s.ragEnabled) {
		// RAG가 꺼진 상태에서 고급 설정 활성화 시 안내 메시지 표시
		tab.infoBox(el, t('settings.connections.ragEngine.ragDisabledForEmbedding'), 'warning');
	}
}

function renderEmbeddingModelSelector(tab: LuminaSettingTab, el: HTMLElement): void {
	const s = tab.plugin.settings.connections;

	tab.advancedLabel(el);
	const customDesc = createMultilineDesc(`${t('settings.connections.customEmbedding.desc')}\n${t('settings.connections.customEmbedding.guide')}`);

	// 임베딩 모델 옵션 생성
	const autoOption = { value: 'auto', label: t('settings.connections.customEmbedding.auto') };
	const providerOptions = buildEmbeddingModelOptions(s.providers);
	const embeddingOptions = [autoOption, ...providerOptions];

	const embeddingSetting = new Setting(el)
		.setName(t('settings.connections.customEmbedding.name'))
		.setDesc(customDesc);

	const currentEmbeddingValue = s.embedding.mode === 'auto'
		? 'auto'
		: (s.embedding.providerId && s.embedding.modelId ? toProviderModelValue(s.embedding.providerId, s.embedding.modelId) : '');
	const currentEmbeddingLabel = s.embedding.mode === 'auto'
		? t('settings.connections.customEmbedding.auto')
		: (embeddingOptions.find(opt => opt.value === currentEmbeddingValue)?.label || currentEmbeddingValue || t('settings.connections.apiKey.selectModel'));

	const adjustedEmbeddingOptions = s.embedding.mode !== 'auto' && currentEmbeddingValue === ''
		? [{ value: '', label: t('settings.connections.apiKey.selectModel') }, ...embeddingOptions]
		: embeddingOptions;

	const onEmbeddingChange = async (val: string) => {
		const prevMode = s.embedding.mode;
		if (val === 'auto') {
			s.embedding = { mode: 'auto', providerId: '', modelId: '' };
		} else if (val === '') {
			s.embedding = { mode: 'custom', providerId: '', modelId: '' };
		} else {
			const parsed = parseProviderModelValue(val);
			if (parsed) {
				const provider = s.providers.find(p => p.id === parsed.providerId);
				if (provider && PROVIDER_CATEGORIES[provider.type] === 'local') {
					new Notice(t('settings.connections.customEmbedding.localWarn'));
				}
				s.embedding = { mode: 'custom', providerId: parsed.providerId, modelId: parsed.modelId };
			}
		}
		await tab.saveAndSync();

		const selectedCustomProvider = s.embedding.mode === 'custom'
			? s.providers.find(p => p.id === s.embedding.providerId)
			: undefined;
		const isMobileBlockedSelection = Platform.isMobile && (
			s.embedding.mode === 'auto'
			|| (Boolean(selectedCustomProvider) && !isProviderSupportedOnCurrentPlatform(selectedCustomProvider!.type))
		);

		if (isMobileBlockedSelection) {
			// 모바일에서 auto 또는 미지원 로컬 임베딩으로 전환 시 실행 중이던 인덱서/감시기를 즉시 정리 (ragEnabled 원본은 유지)
			tab.plugin.watchManager?.clearWatchEvents?.();
			if (tab.plugin.indexer) {
				tab.plugin.indexer.destroy();
				tab.plugin.indexer = null;
			}
			if (tab.plugin.embeddingWorker) {
				tab.plugin.embeddingWorker.terminate();
				tab.plugin.embeddingWorker = null;
			}
			setIndexingStatus('idle');
		} else if (s.ragEnabled) {
			initEmbeddingWorker(tab.plugin).catch((err: unknown) =>
				debugLogger.logError('rag', normalizeError(err, `임베딩 모델 변경 후 초기화 실패: ${err}`))
			);
		}
		if (Platform.isMobile || prevMode !== s.embedding.mode) {
			// 모바일 RAG 잠금 상태 및 데스크톱 auto ↔ custom 전환 시 WebGPU 토글 노출 여부를 즉시 갱신
			tab.refreshDisplay();
		}
	};

	tab.addModelSelector(
		embeddingSetting,
		adjustedEmbeddingOptions,
		currentEmbeddingValue,
		currentEmbeddingLabel,
		async (val) => {
			await onEmbeddingChange(val);
		},
		() => s.embedding.mode === 'auto' ? 'auto' : (s.embedding.providerId && s.embedding.modelId ? toProviderModelValue(s.embedding.providerId, s.embedding.modelId) : ''),
	);

	if (Platform.isMobile) {
		tab.infoBox(el, t('settings.connections.customEmbedding.mobileWarn'), 'warning');
	}

	// Phase 1: 데스크톱 내장 로컬 임베딩(auto) 모드에서만 WebGPU 가속 옵션 노출
	if (!Platform.isMobile && s.embedding.mode === 'auto') {
		renderLocalEmbeddingWebgpuToggle(tab, el);
	}
}

/**
 * 데스크톱 내장 임베딩의 WebGPU 가속 토글과 실시간 하드웨어 지원 상태를 렌더링합니다.
 */
function renderLocalEmbeddingWebgpuToggle(tab: LuminaSettingTab, el: HTMLElement): void {
	const s = tab.plugin.settings.connections;
	const baseDesc = t('settings.connections.localEmbeddingWebgpu.desc');
	const webgpuSetting = new Setting(el)
		.setName(t('settings.connections.localEmbeddingWebgpu.name'))
		.setDesc(baseDesc)
		.addToggle((toggle) => {
			toggle.setValue((s.localEmbeddingDevice ?? 'wasm') === 'webgpu').onChange(async (val) => {
				s.localEmbeddingDevice = val ? 'webgpu' : 'wasm';
				await tab.saveAndSync();
				if (s.ragEnabled) {
					initEmbeddingWorker(tab.plugin).catch((err: unknown) =>
						debugLogger.logError('rag', normalizeError(err, `임베딩 백엔드 변경 후 초기화 실패: ${err}`)),
					);
				}
			});
		});

	const descEl = webgpuSetting.descEl;
	void probeWebGpuCapability().then((cap) => {
		if (!descEl.isConnected) return;
		const statusText = cap.available
			? t('settings.connections.localEmbeddingWebgpu.statusAvailable', {
					device: cap.adapterLabel ?? 'GPU',
				})
			: t('settings.connections.localEmbeddingWebgpu.statusUnavailable');
		descEl.setText(`${baseDesc} (${statusText})`);
	});
}