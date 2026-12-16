/**
 * LazyLuminaSettingTab — 설정 탭 지연 로더 래퍼
 *
 * 플러그인 초기 로딩 속도를 위해 실제 LuminaSettingTab 모듈을 최초 표시 시점까지
 * 동적 import로 지연 로드하고, 로드 이전의 navigateTo() 예약을 보존합니다.
 */

import { App, Notice, PluginSettingTab, type SettingDefinition } from 'obsidian';
import type LuminaPlugin from '../../main';
import { t } from '../../shared/locales/helpers';
import { debugLogger } from '../../shared/debugLogger';
import { normalizeError } from '../../shared/utils/errorUtils';
import type { LuminaSettingTab, NavigableTabId } from './settingTab';

/**
 * 실제 설정 탭을 최초 open 시점에 지연 로드하는 프록시 SettingTab
 */
export class LazyLuminaSettingTab extends PluginSettingTab {
	private plugin: LuminaPlugin;
	/** E2E 테스트 및 내부 제어에서 참조되는 실제 설정 탭 인스턴스 */
	private realTab: LuminaSettingTab | null = null;
	private loadingPromise: Promise<void> | null = null;
	private isDisplayed = false;
	private pendingNavigation: {
		tabId: NavigableTabId;
		sectionSelector?: string;
		options?: { requireAdvanced?: boolean };
	} | null = null;

	constructor(app: App, plugin: LuminaPlugin) {
		super(app, plugin);
		this.plugin = plugin;
	}

	/** 특정 서브 탭 및 섹션으로 이동 예약 (최초 로드 전에도 안전하게 지연 적용) */
	navigateTo(
		tabId: NavigableTabId,
		sectionSelector?: string,
		options?: { requireAdvanced?: boolean },
	): void {
		this.pendingNavigation = { tabId, sectionSelector, options };
		if (this.realTab) {
			this.realTab.navigateTo(tabId, sectionSelector, options);
			this.pendingNavigation = null;
		}
	}

	/** 설정 탭이 열릴 때 실제 탭을 로드하거나 즉시 렌더링합니다. */
	display(): void {
		this.isDisplayed = true;
		if (this.realTab) {
			if (this.pendingNavigation) {
				this.realTab.navigateTo(
					this.pendingNavigation.tabId,
					this.pendingNavigation.sectionSelector,
					this.pendingNavigation.options,
				);
				this.pendingNavigation = null;
				this.realTab.renderDisplay(false);
				return;
			}
			this.realTab.renderDisplay();
			return;
		}

		this.containerEl.empty();
		this.containerEl.createDiv({
			text: t('common.loading') || 'Loading settings...',
			cls: 'setting-item-description',
		});

		if (!this.loadingPromise) {
			this.loadingPromise = (async () => {
				const { LuminaSettingTab: RealTab } = await import('./settingTab');
				this.realTab = new RealTab(this.app, this.plugin);
				// 실제 탭이 동일한 컨테이너를 조작할 수 있도록 containerEl을 전달
				this.realTab.containerEl = this.containerEl;
			})().then(() => {
				if (this.realTab && this.isDisplayed) {
					if (this.pendingNavigation) {
						this.realTab.navigateTo(
							this.pendingNavigation.tabId,
							this.pendingNavigation.sectionSelector,
							this.pendingNavigation.options,
						);
						this.pendingNavigation = null;
						this.realTab.renderDisplay(false);
					} else {
						this.realTab.renderDisplay();
					}
				}
			}).catch((err: unknown) => {
				this.loadingPromise = null;
				new Notice(t('uiMessages.errorLoadingSettings') || 'Failed to load settings tab.');
				debugLogger.logError('ui', normalizeError(err, `Setting tab load error: ${err}`));
			});
		}
	}

	/** 설정 탭이 닫힐 때 실제 탭의 hide()를 호출합니다. */
	hide(): void {
		this.isDisplayed = false;
		if (this.realTab) {
			this.realTab.hide();
		} else {
			super.hide();
		}
	}

	/** 로드된 실제 설정 탭의 화면을 새로고침합니다. */
	refreshDisplay(): void {
		if (this.realTab) {
			this.realTab.refreshDisplay();
		}
	}

	/** Obsidian 설정 검색용 정의 목록을 반환합니다. */
	getSettingDefinitions(): SettingDefinition[] {
		return [];
	}
}
