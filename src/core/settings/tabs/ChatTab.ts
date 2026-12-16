import type { LuminaSettingTab } from '../settingTab';
import { renderSystemPromptSection } from './chat/SystemPromptSection';
import { renderChatHistorySection } from './chat/ChatHistorySection';
import { renderLongTermMemorySection } from './chat/LongTermMemorySection';
import { renderSendModeSection } from './chat/SendModeSection';
import { renderQuickActionSection } from './chat/QuickActionSection';
import { renderAdvancedSection, renderResponseLanguageSetting } from './chat/AdvancedSection';
import { renderAdvancedDetails } from './accordionHelper';

import { renderDefaultSystemPromptSection } from './chat/DefaultSystemPromptSection';

export function renderChatTab(tab: LuminaSettingTab, el: HTMLElement): void {
	renderSystemPromptSection(tab, el);

	// 프로젝트별 기본 프롬프트 설정 (Active Project 기준)
	renderDefaultSystemPromptSection(tab, el);
	renderResponseLanguageSetting(tab, el);

	renderChatHistorySection(tab, el);
	renderLongTermMemorySection(tab, el);
	renderSendModeSection(tab, el);
	renderQuickActionSection(tab, el);

	renderAdvancedDetails(
		tab,
		el,
		'chat-advanced-params',
		(body) => renderAdvancedSection(tab, body),
		{ searchKeywords: 'temperature max tokens streaming prompt caching reasoning effort budget timeout memory limit' },
	);
}