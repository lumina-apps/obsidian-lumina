import { Notice, Editor, MarkdownView, App } from 'obsidian';
import type { MarkdownFileInfo } from 'obsidian';
import type LuminaPlugin from '../../main';
import { t } from '../../shared/locales/helpers';
import { activateView, activateMainView } from '../views/viewHelper';
import { CHAT_VIEW_TYPE, DEBUG_VIEW_TYPE, GRAPH_VIEW_TYPE, SPLIT_CHAT_VIEW_TYPE, BATCH_STUDIO_VIEW_TYPE, VAULT_HEALTH_VIEW_TYPE } from '../../shared/constants/viewTypes';
import { debugLogger } from '../../shared/debugLogger';
import { normalizeError } from '../../shared/utils/errorUtils';
import { activeSidebarTab } from '../store/chatStore';
import { canUseFeature } from '../store/entitlementStore';
import { setHealthActiveTab } from '../store/healthStore';
import { getVoiceState } from '../store/voiceStore';
import { openSettingsTab } from '../../shared/utils/openSettingsTab';

interface ObsidianAppWithCommands extends App {
	commands?: {
		removeCommand(id: string): void;
	};
}

export class CommandManager {
	private plugin: LuminaPlugin;
	private hasRegisteredCommands = false;
	private registeredCoreCommandIds: string[] = [];
	private registeredQuickActionIds: string[] = [];
	private isSplitCommandRegistered = false;
	private isBatchCommandRegistered = false;
	private isHealthCommandRegistered = false;
	private isVoiceCommandRegistered = false;
	private isCaptureCommandRegistered = false;
	private isResearchCommandRegistered = false;
	private isDailyCommandRegistered = false;

	constructor(plugin: LuminaPlugin) {
		this.plugin = plugin;
	}

	private addCoreCommand(command: Parameters<LuminaPlugin['addCommand']>[0]): void {
		this.plugin.addCommand(command);
		if (!this.registeredCoreCommandIds.includes(command.id)) {
			this.registeredCoreCommandIds.push(command.id);
		}
	}

	registerCommands(): void {
		this.hasRegisteredCommands = true;

		this.addCoreCommand({
			id: 'open-chat',
			name: t('uiMessages.cmdChatTitle'),
			callback: () => {
				debugLogger.logSystem('commands', 'Command executed: open-chat');
				activeSidebarTab.set('chat');
				void activateView(this.plugin.app.workspace, CHAT_VIEW_TYPE);
			},
		});

		this.addCoreCommand({
			id: 'open-devlog',
			name: t('uiMessages.cmdLogTitle'),
			callback: () => {
				debugLogger.logSystem('commands', 'Command executed: open-devlog');
				void activateView(this.plugin.app.workspace, DEBUG_VIEW_TYPE);
			},
		});

		this.addCoreCommand({
			id: 'open-graph-view',
			name: t('graph.title'),
			callback: () => {
				debugLogger.logSystem('commands', 'Command executed: open-graph-view');
				void activateMainView(this.plugin.app.workspace, GRAPH_VIEW_TYPE);
			},
		});

		// RAG 전체 재인덱싱 커맨드
		this.addCoreCommand({
			id: 'reindex-vault',
			name: t('uiMessages.cmdReindex'),
			callback: async () => {
				debugLogger.logSystem('commands', 'Command executed: reindex-vault');
				if (!this.plugin.indexer) {
					debugLogger.logSystem('commands', 'reindex-vault: indexer not activated.');
					new Notice(t('settings.rag.reindex.notActivated'));
					return;
				}
				new Notice(t('settings.rag.reindex.started'), 2000);
				try {
					await this.plugin.indexer.resetIndex();
					await this.plugin.indexer.indexVault();
					debugLogger.logSystem('commands', 'reindex-vault: completed successfully');
					new Notice(t('settings.rag.reindex.success'), 3000);
				} catch (err) {
					debugLogger.logError('commands', normalizeError(err, `reindex-vault failed: ${err}`));
					new Notice(`${t('settings.rag.reindex.fail')}${normalizeError(err).message}`, 5000);
				}
			},
		});

		// RAG 인덱스 초기화 커맨드
		this.addCoreCommand({
			id: 'clear-index',
			name: t('uiMessages.cmdClearIdx'),
			callback: async () => {
				debugLogger.logSystem('commands', 'Command executed: clear-index');
				if (!this.plugin.indexer) {
					debugLogger.logSystem('commands', 'clear-index: indexer not activated.');
					new Notice(t('settings.rag.reindex.notActivated'));
					return;
				}
				await this.plugin.indexer.resetIndex();
				debugLogger.logSystem('commands', 'clear-index: completed successfully');
				new Notice(t('settings.rag.reset.resetSuccess'), 3000);
			},
		});

		// lumina 메타데이터 정리 커맨드 (autoFrontmatter로 생성된 잔재 제거)
		this.addCoreCommand({
			id: 'strip-frontmatter-metadata',
			name: t('uiMessages.cmdStripMetadata'),
			callback: async () => {
				debugLogger.logSystem('commands', 'Command executed: strip-frontmatter-metadata');
				const fm = this.plugin.frontmatterManager;
				const count = fm.countLuminaStampedFiles();
				if (count === 0) {
					new Notice(t('uiMessages.stripMetadataNone'));
					return;
				}

				fm.openStripMetadataModal(count, async () => {
					const progressNotice = new Notice(`${t('uiMessages.stripMetadataProgress')} 0/0`, 0);
					const stripped = await fm.stripLuminaMetadata(
						(done, total) => progressNotice.messageEl.setText(
							`${t('uiMessages.stripMetadataProgress')} ${done}/${total}`
						),
					);
					progressNotice.hide();
					debugLogger.logSystem('commands', `strip-frontmatter-metadata completed (stripped=${stripped})`);
					new Notice(t('uiMessages.stripMetadataDone', { count: stripped }), 4000);
				});
			},
		});

		this.addCoreCommand({
			id: 'auto-link-current-note',
			name: t('uiMessages.cmdAutoLinkNote'),
			editorCallback: async (editor: Editor, view: MarkdownView | MarkdownFileInfo) => {
				debugLogger.logSystem('commands', 'Command executed: auto-link-current-note');
				const activeFile = (view as MarkdownView)?.file ?? this.plugin.app.workspace.getActiveFile();
				if (!activeFile) {
					debugLogger.logSystem('commands', 'auto-link-current-note: no active file.');
					new Notice('No active file to auto-link.');
					return;
				}
				const { processAutoLink } = await import('../mcp/server/handlers/utils/autoLinker');
				const res = await processAutoLink(this.plugin.app, activeFile, editor);
				debugLogger.logSystem('commands', `auto-link-current-note completed (file=${activeFile.path})`);
				new Notice(res.message);
			},
		});

		this.addCoreCommand({
			id: 'visualize-canvas-current-note',
			name: t('canvas.menuItem'),
			checkCallback: (checking: boolean) => {
				const activeFile = this.plugin.app.workspace.getActiveFile();
				if (activeFile && activeFile.extension === 'md') {
					if (!checking) {
						debugLogger.logSystem('commands', `Command executed: visualize-canvas-current-note (file=${activeFile.path})`);
						void this.plugin.canvasManager?.generateForFile(activeFile);
					}
					return true;
				}
				return false;
			},
		});

		this.addCoreCommand({
			id: 'restore-note-backup',
			name: t('uiMessages.cmdRestoreBackup'),
			checkCallback: (checking: boolean) => {
				const activeFile = this.plugin.app.workspace.getActiveFile();
				if (activeFile && activeFile.extension === 'md') {
					if (!checking) {
						debugLogger.logSystem('commands', `Command executed: restore-note-backup (file=${activeFile.path})`);
						void import('../../features/backup/backupManager').then(({ openRestoreBackupModal }) => {
							openRestoreBackupModal(this.plugin.app, activeFile);
						});
					}
					return true;
				}
				return false;
			},
		});

		this.addCoreCommand({
			id: 'open-inline-prompt-bar',
			name: t('uiMessages.promptBar.commandTitle'),
			editorCallback: (editor: Editor, view: MarkdownView | MarkdownFileInfo) => {
				debugLogger.logSystem('commands', 'Command executed: open-inline-prompt-bar');
				void import('../../features/editor/promptBarExtension').then(({ openPromptBar }) => {
					openPromptBar(this.plugin, editor, view);
				});
			},
		});

		this.addCoreCommand({
			id: 'manage-pro-license',
			name: t('proUpgrade.commandTitle'),
			callback: () => {
				debugLogger.logSystem('commands', 'Command executed: manage-pro-license');
				this.plugin.settingTab?.navigateTo('misc', '.lumina-license-section');
				openSettingsTab(this.plugin.app, this.plugin.manifest.id);
			},
		});

		this.registerQuickActions();
		this.syncProCommands();
	}

	/**
	 * Pro 권한 상태에 따라 Split / Batch Studio 커맨드를 동적으로 등록하거나 제거합니다.
	 * 미인증 상태에서는 Obsidian 단축키 목록에도 노출되지 않도록 완전히 제거합니다.
	 */
	syncProCommands(): void {
		const appWithCommands = this.plugin.app as unknown as ObsidianAppWithCommands;

		// 1. Split Chat Pro 커맨드
		const isSplitEntitled = canUseFeature('split-chat');
		const splitCmdId = 'open-split-chat';

		if (isSplitEntitled && !this.isSplitCommandRegistered) {
			this.plugin.addCommand({
				id: splitCmdId,
				name: t('splitChat.commandTitle'),
				callback: () => {
					if (!canUseFeature('split-chat')) return;
					debugLogger.logSystem('commands', 'Command executed: open-split-chat');
					void activateMainView(this.plugin.app.workspace, SPLIT_CHAT_VIEW_TYPE);
				},
			});
			this.isSplitCommandRegistered = true;
		} else if (!isSplitEntitled && this.isSplitCommandRegistered) {
			appWithCommands.commands?.removeCommand(`${this.plugin.manifest.id}:${splitCmdId}`);
			this.isSplitCommandRegistered = false;
		}

		// 2. Batch Studio Pro 커맨드 (일괄 작업)
		const isBatchEntitled = canUseFeature('batch-studio');
		const batchCmdId = 'open-batch-studio';

		if (isBatchEntitled && !this.isBatchCommandRegistered) {
			this.plugin.addCommand({
				id: batchCmdId,
				name: t('batchStudio.commandTitle'),
				callback: () => {
					if (!canUseFeature('batch-studio')) return;
					debugLogger.logSystem('commands', 'Command executed: open-batch-studio');
					void activateMainView(this.plugin.app.workspace, BATCH_STUDIO_VIEW_TYPE);
				},
			});
			this.isBatchCommandRegistered = true;
		} else if (!isBatchEntitled && this.isBatchCommandRegistered) {
			appWithCommands.commands?.removeCommand(`${this.plugin.manifest.id}:${batchCmdId}`);
			this.isBatchCommandRegistered = false;
		}

		// 2-1. Vault Health 커맨드 (볼트 건강검진 + 고아노트)
		const isHealthEntitled = canUseFeature('vault-health');
		const healthCmdId = 'open-vault-health';
		const orphanCmdId = 'open-orphan-notes';

		if (isHealthEntitled && !this.isHealthCommandRegistered) {
			this.plugin.addCommand({
				id: healthCmdId,
				name: t('vaultHealth.commandTitle'),
				callback: () => {
					if (!canUseFeature('vault-health')) return;
					debugLogger.logSystem('commands', 'Command executed: open-vault-health');
					void activateMainView(this.plugin.app.workspace, VAULT_HEALTH_VIEW_TYPE);
				},
			});
			this.plugin.addCommand({
				id: orphanCmdId,
				name: t('batchStudio.openOrphansCommandTitle'),
				callback: () => {
					if (!canUseFeature('vault-health')) return;
					debugLogger.logSystem('commands', 'Command executed: open-orphan-notes');
					setHealthActiveTab('orphans');
					void activateMainView(this.plugin.app.workspace, VAULT_HEALTH_VIEW_TYPE);
				},
			});
			this.isHealthCommandRegistered = true;
		} else if (!isHealthEntitled && this.isHealthCommandRegistered) {
			appWithCommands.commands?.removeCommand(`${this.plugin.manifest.id}:${healthCmdId}`);
			appWithCommands.commands?.removeCommand(`${this.plugin.manifest.id}:${orphanCmdId}`);
			this.isHealthCommandRegistered = false;
		}

		// 3. Voice-to-Note Pro 커맨드
		const isVoiceEntitled = canUseFeature('voice-note');
		const voiceStudioCmdId = 'open-voice-studio';
		const voiceToggleCmdId = 'toggle-voice-note-recording';
		const voiceDailyJournalCmdId = 'voice-record-daily-journal';
		const voiceUploadCmdId = 'transcribe-audio-file';
		const voiceProcessPendingCmdId = 'process-pending-voice-notes';

		if (isVoiceEntitled && !this.isVoiceCommandRegistered) {
			this.plugin.addCommand({
				id: voiceStudioCmdId,
				name: t('voiceNote.cmdOpenStudio'),
				callback: () => {
					if (!canUseFeature('voice-note')) return;
					debugLogger.logSystem('commands', 'Command executed: open-voice-studio');
					void this.plugin.ensureVoiceNoteManager().then((manager) => {
						void manager?.openStudioView();
					});
				},
			});
			this.plugin.addCommand({
				id: voiceToggleCmdId,
				name: t('voiceNote.cmdToggleRecord'),
				callback: () => {
					if (!canUseFeature('voice-note')) return;
					debugLogger.logSystem('commands', 'Command executed: toggle-voice-note-recording');
					const sessionMode =
						getVoiceState().isStudioVisible &&
						!this.plugin.app.workspace.getActiveViewOfType?.(MarkdownView)
							? 'studio-draft'
							: 'quick-insert';
					void this.plugin.ensureVoiceNoteManager().then((manager) => {
						void manager?.toggleRecording({ sessionMode });
					});
				},
			});
			this.plugin.addCommand({
				id: voiceDailyJournalCmdId,
				name: t('voiceNote.cmdDailyJournal'),
				callback: () => {
					if (!canUseFeature('voice-note')) return;
					debugLogger.logSystem('commands', 'Command executed: voice-record-daily-journal');
					void this.plugin.ensureVoiceNoteManager().then((manager) => {
						void manager?.startDailyJournalRecording();
					});
				},
			});
			this.plugin.addCommand({
				id: voiceUploadCmdId,
				name: t('voiceNote.cmdUploadAudio'),
				callback: () => {
					if (!canUseFeature('voice-note')) return;
					debugLogger.logSystem('commands', 'Command executed: transcribe-audio-file');
					const sessionMode = getVoiceState().isStudioVisible ? 'studio-draft' : 'quick-insert';
					void this.plugin.ensureVoiceNoteManager().then((manager) => {
						manager?.openAudioFilePicker({ sessionMode });
					});
				},
			});
			this.plugin.addCommand({
				id: voiceProcessPendingCmdId,
				name: t('voiceNote.cmdProcessPending'),
				callback: () => {
					if (!canUseFeature('voice-note')) return;
					debugLogger.logSystem('commands', 'Command executed: process-pending-voice-notes');
					void this.plugin.ensureVoiceNoteManager().then((manager) => {
						void manager?.processAllPendingItems();
					});
				},
			});
			this.isVoiceCommandRegistered = true;
		} else if (!isVoiceEntitled && this.isVoiceCommandRegistered) {
			appWithCommands.commands?.removeCommand(`${this.plugin.manifest.id}:${voiceStudioCmdId}`);
			appWithCommands.commands?.removeCommand(`${this.plugin.manifest.id}:${voiceToggleCmdId}`);
			appWithCommands.commands?.removeCommand(`${this.plugin.manifest.id}:${voiceDailyJournalCmdId}`);
			appWithCommands.commands?.removeCommand(`${this.plugin.manifest.id}:${voiceUploadCmdId}`);
			appWithCommands.commands?.removeCommand(`${this.plugin.manifest.id}:${voiceProcessPendingCmdId}`);
			this.isVoiceCommandRegistered = false;
		}

		// 4. Source-to-Note 커맨드
		const isCaptureEntitled = canUseFeature('source-capture');
		const captureCmdId = 'open-source-capture';

		if (isCaptureEntitled && !this.isCaptureCommandRegistered) {
			this.plugin.addCommand({
				id: captureCmdId,
				name: t('sourceCapture.cmdOpenStudio'),
				callback: () => {
					if (!canUseFeature('source-capture')) return;
					debugLogger.logSystem('commands', 'Command executed: open-source-capture');
					void this.plugin.ensureSourceCaptureManager().then((manager) => {
						void manager?.openStudioView();
					});
				},
			});
			this.isCaptureCommandRegistered = true;
		} else if (!isCaptureEntitled && this.isCaptureCommandRegistered) {
			appWithCommands.commands?.removeCommand(`${this.plugin.manifest.id}:${captureCmdId}`);
			this.isCaptureCommandRegistered = false;
		}

		// 5. Deep Research 커맨드
		const isResearchEntitled = canUseFeature('deep-research');
		const researchCmdId = 'open-deep-research';
		if (isResearchEntitled && !this.isResearchCommandRegistered) {
			this.plugin.addCommand({
				id: researchCmdId,
				name: t('deepResearch.cmdOpenStudio'),
				callback: () => {
					if (!canUseFeature('deep-research')) return;
					debugLogger.logSystem('commands', 'Command executed: open-deep-research');
					void this.plugin.ensureDeepResearchManager().then((manager) => {
						void manager?.openStudio();
					});
				},
			});
			this.isResearchCommandRegistered = true;
		} else if (!isResearchEntitled && this.isResearchCommandRegistered) {
			appWithCommands.commands?.removeCommand(`${this.plugin.manifest.id}:${researchCmdId}`);
			this.isResearchCommandRegistered = false;
		}

		// 6. Daily Note AI 루틴 커맨드 (허브 / 모닝 브리핑 / 이브닝 랩업 / 주간·월간 회고)
		const isDailyEntitled = canUseFeature('daily-note');
		const dailyHubCmdId = 'open-daily-hub';
		const dailyMorningCmdId = 'daily-morning-briefing';
		const dailyEveningCmdId = 'daily-evening-wrapup';
		const dailyRollupCmdId = 'daily-periodic-rollup';

		if (isDailyEntitled && !this.isDailyCommandRegistered) {
			this.plugin.addCommand({
				id: dailyHubCmdId,
				name: t('dailyNote.cmdOpenHub'),
				callback: () => {
					if (!canUseFeature('daily-note')) return;
					debugLogger.logSystem('commands', 'Command executed: open-daily-hub');
					void this.plugin.ensureDailyNoteManager().then((manager) => {
						void manager?.openHub('briefing');
					});
				},
			});
			this.plugin.addCommand({
				id: dailyMorningCmdId,
				name: t('dailyNote.cmdMorningBriefing'),
				callback: () => {
					if (!canUseFeature('daily-note')) return;
					debugLogger.logSystem('commands', 'Command executed: daily-morning-briefing');
					void this.plugin.ensureDailyNoteManager().then((manager) => {
						void manager?.runBriefingCommand('morning');
					});
				},
			});
			this.plugin.addCommand({
				id: dailyEveningCmdId,
				name: t('dailyNote.cmdEveningWrapup'),
				callback: () => {
					if (!canUseFeature('daily-note')) return;
					debugLogger.logSystem('commands', 'Command executed: daily-evening-wrapup');
					void this.plugin.ensureDailyNoteManager().then((manager) => {
						void manager?.runBriefingCommand('evening');
					});
				},
			});
			this.plugin.addCommand({
				id: dailyRollupCmdId,
				name: t('dailyNote.cmdPeriodicRollup'),
				callback: () => {
					if (!canUseFeature('daily-note')) return;
					debugLogger.logSystem('commands', 'Command executed: daily-periodic-rollup');
					void this.plugin.ensureDailyNoteManager().then((manager) => {
						void manager?.openHub('rollup');
					});
				},
			});
			this.isDailyCommandRegistered = true;
		} else if (!isDailyEntitled && this.isDailyCommandRegistered) {
			appWithCommands.commands?.removeCommand(`${this.plugin.manifest.id}:${dailyHubCmdId}`);
			appWithCommands.commands?.removeCommand(`${this.plugin.manifest.id}:${dailyMorningCmdId}`);
			appWithCommands.commands?.removeCommand(`${this.plugin.manifest.id}:${dailyEveningCmdId}`);
			appWithCommands.commands?.removeCommand(`${this.plugin.manifest.id}:${dailyRollupCmdId}`);
			this.isDailyCommandRegistered = false;
		}
	}

	registerQuickActions(): void {
		const appWithCommands = this.plugin.app as unknown as ObsidianAppWithCommands;
		
		if (appWithCommands.commands?.removeCommand) {
			for (const cmdId of this.registeredQuickActionIds) {
				appWithCommands.commands.removeCommand(`${this.plugin.manifest.id}:${cmdId}`);
			}
		}
		this.registeredQuickActionIds = [];

		const actions = this.plugin.settings.chat.quickActions || [];
		for (const action of actions) {
			const cmdId = action.id;
			this.plugin.addCommand({
				id: cmdId,
				name: action.name,
				editorCallback: (editor: Editor, view: MarkdownView | MarkdownFileInfo) => {
					void this.plugin.quickActionHandler.executeAction(action, editor, view);
				},
			});
			this.registeredQuickActionIds.push(cmdId);
		}
	}

	/**
	 * 언어 변경 시 이미 등록된 커맨드(코어·Pro·퀵 액션)를 제거 후 현재 로케일로 재등록합니다.
	 * 초기 커맨드 등록 전(initLocale 단계 등)에는 호출을 무시합니다.
	 */
	refreshCommandLocales(): void {
		if (!this.hasRegisteredCommands) return;

		const appWithCommands = this.plugin.app as unknown as ObsidianAppWithCommands;
		if (appWithCommands.commands?.removeCommand) {
			for (const cmdId of this.registeredCoreCommandIds) {
				appWithCommands.commands.removeCommand(`${this.plugin.manifest.id}:${cmdId}`);
			}
		}
		this.registeredCoreCommandIds = [];
		this.unregisterProCommands();
		this.registerCommands();
	}

	private unregisterProCommands(): void {
		const appWithCommands = this.plugin.app as unknown as ObsidianAppWithCommands;
		const remove = (cmdId: string) => {
			appWithCommands.commands?.removeCommand(`${this.plugin.manifest.id}:${cmdId}`);
		};

		if (this.isSplitCommandRegistered) {
			remove('open-split-chat');
			this.isSplitCommandRegistered = false;
		}
		if (this.isBatchCommandRegistered) {
			remove('open-batch-studio');
			this.isBatchCommandRegistered = false;
		}
		if (this.isHealthCommandRegistered) {
			remove('open-vault-health');
			remove('open-orphan-notes');
			this.isHealthCommandRegistered = false;
		}
		if (this.isVoiceCommandRegistered) {
			remove('open-voice-studio');
			remove('toggle-voice-note-recording');
			remove('voice-record-daily-journal');
			remove('transcribe-audio-file');
			remove('process-pending-voice-notes');
			this.isVoiceCommandRegistered = false;
		}
		if (this.isCaptureCommandRegistered) {
			remove('open-source-capture');
			this.isCaptureCommandRegistered = false;
		}
		if (this.isResearchCommandRegistered) {
			remove('open-deep-research');
			this.isResearchCommandRegistered = false;
		}
		if (this.isDailyCommandRegistered) {
			remove('open-daily-hub');
			remove('daily-morning-briefing');
			remove('daily-evening-wrapup');
			remove('daily-periodic-rollup');
			this.isDailyCommandRegistered = false;
		}
	}
}
