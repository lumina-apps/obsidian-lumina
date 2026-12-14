import {
	Editor,
	EditorSuggest,
	MarkdownView,
	Notice,
	TFile,
} from 'obsidian';
import type {
	EditorPosition,
	EditorSuggestContext,
	EditorSuggestTriggerInfo,
} from 'obsidian';
import type LuminaPlugin from '../../main';
import { canUseFeature } from '../../core/store/entitlementStore';
import type { QuickAction } from '../../shared/types/settings.types';
import { t } from '../../shared/locales/helpers';
import { extractFirstHttpUrl } from '../../shared/utils/captureUriUtils';
import { isProviderSupportedOnCurrentPlatform } from '../../shared/utils/modelUtils';
import { openPromptBar } from './promptBarExtension';

const PROMPT_BAR_ACTION_ID = '__prompt_bar__';
const VOICE_NOTE_ACTION_ID = '__voice_note__';
const SOURCE_CAPTURE_ACTION_ID = '__source_capture__';
const SOURCE_CAPTURE_KEYWORDS = ['capture', 'source', 'url', 'youtube', 'pdf'];

export class InlineAISuggest extends EditorSuggest<QuickAction> {
	private plugin: LuminaPlugin;

	constructor(plugin: LuminaPlugin) {
		super(plugin.app);
		this.plugin = plugin;
	}

	onTrigger(
		cursor: EditorPosition,
		editor: Editor,
		_file: TFile
	): EditorSuggestTriggerInfo | null {
		const trigger = this.plugin.settings.chat.inlineTrigger || '/ai';
		const line = editor.getLine(cursor.line);
		const sub = line.substring(0, cursor.ch);

		// 트리거로 끝나면 제안 시작
		if (sub.endsWith(trigger)) {
			return {
				start: { line: cursor.line, ch: cursor.ch - trigger.length },
				end: cursor,
				query: '',
			};
		}

		// 트리거 뒤에 텍스트가 있으면 필터 쿼리로 인식
		const escapedTrigger = trigger.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
		const match = sub.match(new RegExp(`${escapedTrigger}(.*)$`));
		if (match) {
			return {
				start: { line: cursor.line, ch: match.index! },
				end: cursor,
				query: match[1],
			};
		}

		return null;
	}

	getSuggestions(context: EditorSuggestContext): QuickAction[] {
		const trimmedQuery = context.query.trim();
		const lowerQuery = trimmedQuery.toLowerCase();
		const voiceAction: QuickAction | null = canUseFeature('voice-note')
			? {
					id: VOICE_NOTE_ACTION_ID,
					name: t('voiceNote.cmdToggleRecord'),
					prompt: '',
					actionType: 'append',
				}
			: null;
		const matchingVoice =
			voiceAction && (!lowerQuery || voiceAction.name.toLowerCase().includes(lowerQuery))
				? [voiceAction]
				: [];

		const captureAction: QuickAction | null = canUseFeature('source-capture')
			? {
					id: SOURCE_CAPTURE_ACTION_ID,
					name: t('sourceCapture.inlineSuggestName'),
					prompt: '',
					actionType: 'append',
				}
			: null;
		const matchingCapture =
			captureAction &&
			(!lowerQuery ||
				captureAction.name.toLowerCase().includes(lowerQuery) ||
				SOURCE_CAPTURE_KEYWORDS.some((kw) => kw.includes(lowerQuery)))
				? [captureAction]
				: [];

		const { quickActionProviderId, quickActionModelId, providers } = this.plugin.settings.connections;
		const matchedProvider = quickActionProviderId
			? (providers ?? []).find((p) => p.id === quickActionProviderId)
			: undefined;
		const isUnsupportedOnCurrentPlatform = Boolean(
			matchedProvider && !isProviderSupportedOnCurrentPlatform(matchedProvider.type),
		);
		if (!quickActionProviderId || !quickActionModelId || isUnsupportedOnCurrentPlatform) {
			return [
				...matchingVoice,
				...matchingCapture,
				{
					id: '__unconfigured__',
					name: t('uiMessages.qaNotConfigured'),
					prompt: '',
					actionType: 'replace',
				},
			];
		}

		const actions = this.plugin.settings.chat.quickActions || [];
		const promptBarAction: QuickAction = {
			id: PROMPT_BAR_ACTION_ID,
			name: t('uiMessages.promptBar.inlineSuggestName'),
			prompt: trimmedQuery,
			actionType: 'replace',
		};

		if (!lowerQuery) {
			return [promptBarAction, ...matchingVoice, ...matchingCapture, ...actions];
		}

		const filtered = actions.filter((a) => a.name.toLowerCase().includes(lowerQuery));
		return [...filtered, ...matchingVoice, ...matchingCapture, promptBarAction];
	}

	renderSuggestion(action: QuickAction, el: HTMLElement): void {
		if (action.id === PROMPT_BAR_ACTION_ID) {
			const label = action.prompt
				? t('uiMessages.promptBar.inlineSuggestCustom', { query: action.prompt })
				: t('uiMessages.promptBar.inlineSuggestName');
			el.createSpan({ text: `✍️ ${label}`, cls: 'lumina-inline-suggest-name' });
			return;
		}

		if (action.id === VOICE_NOTE_ACTION_ID) {
			el.createSpan({ text: `🎙️ ${action.name}`, cls: 'lumina-inline-suggest-name' });
			return;
		}

		if (action.id === SOURCE_CAPTURE_ACTION_ID) {
			el.createSpan({ text: `📥 ${action.name}`, cls: 'lumina-inline-suggest-name' });
			return;
		}

		if (action.id === '__unconfigured__') {
			el.createSpan({ text: `⚠️ ${action.name}`, cls: 'lumina-inline-suggest-name' });
			el.createEl('small', {
				text: t('common.settings'),
				cls: 'lumina-inline-suggest-type',
				attr: { style: 'color: var(--text-error); margin-left: 8px;' }
			});
			return;
		}

		el.createSpan({ text: `✨ ${action.name}`, cls: 'lumina-inline-suggest-name' });
		el.createEl('small', {
			text: action.actionType === 'replace' ? t('uiMessages.inlineReplace') : action.actionType === 'append' ? t('uiMessages.inlineAppend') : t('uiMessages.inlineSend'),
			cls: 'lumina-inline-suggest-type',
			attr: { style: 'color: var(--text-muted); margin-left: 8px;' }
		});
	}

	selectSuggestion(action: QuickAction, _evt: MouseEvent | KeyboardEvent): void {
		if (!this.context) return;
		const { editor, start, end } = this.context;

		// 마우스 클릭 시 에디터 포커스가 해제되어 선택 영역을 가져오지 못하는 현상 방지
		editor.focus();

		// 트리거 문자열 제거
		editor.replaceRange('', start, end);

		if (action.id === VOICE_NOTE_ACTION_ID) {
			if (!canUseFeature('voice-note')) return;
			void this.plugin.ensureVoiceNoteManager().then((manager) => {
				void manager?.toggleRecording();
			});
			return;
		}

		if (action.id === SOURCE_CAPTURE_ACTION_ID) {
			if (!canUseFeature('source-capture')) return;
			const lineContent = editor.getLine(start.line);
			const detectedUrl = extractFirstHttpUrl(lineContent);
			void this.plugin.ensureSourceCaptureManager().then((manager) => {
				manager?.openCaptureModal({
					initialUrl: detectedUrl ?? undefined,
					defaultOutputMode: 'cursor-insert',
				});
			});
			return;
		}

		if (action.id === '__unconfigured__') {
			const appWithSetting = this.plugin.app as unknown as {
				setting: {
					open(): void;
					openTabById(id: string): void;
				};
			};
			appWithSetting.setting.open();
			appWithSetting.setting.openTabById(this.plugin.manifest.id);
			return;
		}

		const lineContent = editor.getLine(start.line);
		const selection = editor.getSelection();

		// 선택된 텍스트가 없을 때 컨텍스트 추론
		if (!selection) {
			if (lineContent.trim() === '') {
				// 빈 줄일 경우: 알림 띄우고 중단
				new Notice(t('uiMessages.inlineEmpty'));
				return;
			} else {
				// 같은 줄에 텍스트가 있을 경우: 해당 줄을 컨텍스트로 사용
				editor.setSelection({ line: start.line, ch: 0 }, { line: start.line, ch: lineContent.length });
			}
		}

		const view = this.plugin.app.workspace.getActiveViewOfType(MarkdownView);
		if (!view) return;

		if (action.id === PROMPT_BAR_ACTION_ID) {
			openPromptBar(this.plugin, editor, view, action.prompt || undefined);
			return;
		}

		void this.plugin.quickActionHandler.executeAction(action, editor, view);
		// QuickActionHandler가 비동기로 선택 영역을 결과로 대체하므로 커서는 자연스럽게 이동됨
	}
}
