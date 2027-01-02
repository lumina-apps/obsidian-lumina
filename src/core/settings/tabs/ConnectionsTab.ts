/** ConnectionsTab — connections 탭 진입점. 하위 섹션 모듈에 렌더링 위임 */

import { Platform, Setting, sanitizeHTMLToDom } from 'obsidian';
import type { LuminaSettingTab } from '../settingTab';
import { wrapAsync } from '../../../shared/utils/settingHelpers';
import { t } from '../../../shared/locales/helpers';
import type { LLMProviderConfig } from '../../../shared/types/settings.types';
import { renderProviderCard } from './connections/ProviderCard';
import { renderRagEngineSection } from './connections/RagEngineSection';
import { renderQuickActionModelSection } from './connections/QuickActionModelSection';
import { renderTaskModelSection } from './connections/TaskModelSection';
import { renderRerankerModelSection } from './connections/RerankerModelSection';
import { renderDefaultChatModelSection } from './connections/DefaultChatModelSection';
import { renderAdvancedDetails } from './accordionHelper';
import { getActiveProject } from '../../store/projectStore';

/**
 * sanitizeHTMLToDom에 삽입되는 사용자 문자열이 HTML 태그로 해석되지 않도록 이스케이프합니다.
 */
import { generateUUID } from '../../../shared/utils/uuid';
export function escapeHtml(value: string): string {
	return value
		.replace(/&/g, '&amp;')
		.replace(/</g, '&lt;')
		.replace(/>/g, '&gt;')
		.replace(/"/g, '&quot;')
		.replace(/'/g, '&#39;');
}

export function renderConnectionsTab(tab: LuminaSettingTab, el: HTMLElement): void {
	const s = tab.plugin.settings.connections;

	// ── LLM 프로바이더 ────────────────────────────────────────────────────
	tab.sectionHeading(el, t('settings.connections.apiKey.name'));

	if (Platform.isMobile) {
		tab.infoBox(el, t('settings.connections.apiKey.mobileLocalWarning'), 'warning');
	}

	// 등록된 프로바이더 카드 렌더링
	for (const provider of s.providers) {
		renderProviderCard(tab, el, provider);
	}

	// + 새 LLM 연결 추가 버튼
	const addConnSetting = new Setting(el);
	addConnSetting.settingEl.addClass('lumina-setting-cta');
	addConnSetting
		.addButton(btn => {
			btn
				.setButtonText(t('settings.connections.apiKey.addConnection'))
				.setCta()
				.onClick(wrapAsync(async () => {
					const newProvider: LLMProviderConfig = {
						id: generateUUID(),
						type: 'openai',
						credential: '',
						availableModels: [],
						isVerified: false,
					};
					s.providers.push(newProvider);
					await tab.saveAndSync();
					tab.refreshDisplay();
				}));
		});

	// ── RAG 엔진 (임베딩) ─────────────────────────────────────────────────
	renderRagEngineSection(tab, el);

	// ── 퀵 액션 전용 모델 ──────────────────────────────────────────────────
	renderQuickActionModelSection(tab, el);

	const activeProject = getActiveProject();
	const displayName = (activeProject.id === 'default' && activeProject.name === 'Default') ? (t('projects.settings.defaultProjectName') || 'Default Project') : activeProject.name;

	tab.sectionHeading(el, t('projects.settings.modalTitleActive', { projectName: displayName }));
	const projectInfo = el.createDiv({ cls: 'setting-item-description lumina-project-info-desc' });
	projectInfo.appendChild(sanitizeHTMLToDom(t('projects.settings.activeProjectModelDesc', { projectName: escapeHtml(displayName) })));

	renderDefaultChatModelSection(tab, el);

	// ── Task / Reranker 전용 모델 (인라인 고급 접기) ──────────────────────
	renderAdvancedDetails(
		tab,
		el,
		'connections-advanced-models',
		(body) => {
			renderTaskModelSection(tab, body);
			renderRerankerModelSection(tab, body);
		},
		{ searchKeywords: 'task model reranker background' },
	);
}