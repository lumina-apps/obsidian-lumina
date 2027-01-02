import type LuminaPlugin from '../../main';
import { t } from '../../shared/locales/helpers';
import { activateMainView, activateView } from '../views/viewHelper';
import { BATCH_STUDIO_VIEW_TYPE, CHAT_VIEW_TYPE } from '../../shared/constants/viewTypes';
import { addPendingAttachment, activeSidebarTab } from '../store/chatStore';
import { setBatchTargetFolder } from '../store/batchStore';
import { canUseFeature } from '../store/entitlementStore';
import { get } from 'svelte/store';
import { discoveryState, updateDiscoveryState } from '../store/discoveryStore';
import { Notice, Menu, MenuItem, Platform, TFile, TFolder, type Editor } from 'obsidian';
import { debugLogger } from '../../shared/debugLogger';
import { extractFirstHttpUrl, extractUrlFromLineAtCursor } from '../../shared/utils/captureUriUtils';
import { extractMarkdownFileFromLeaf, resolveActiveMarkdownFile } from '../../shared/utils/workspaceNavUtils';

/** 우클릭 음성 변환 메뉴를 표시할 오디오 확장자 목록 */
const VOICE_AUDIO_EXTENSIONS = new Set(['m4a', 'mp3', 'wav', 'webm', 'ogg']);

/** 우클릭 멀티소스 노트화 메뉴를 표시할 문서 확장자 목록 */
const CAPTURE_DOCUMENT_EXTENSIONS = new Set(['pdf', 'docx', 'epub', 'pptx']);

/** 에디터 선택 영역 또는 커서 라인에서 HTTP(S) URL 추출 */
function extractUrlFromEditorContext(editor: Editor, selection: string): string | null {
	const selUrl = extractFirstHttpUrl(selection);
	if (selUrl) {
		return selUrl;
	}
	if (typeof editor.getCursor !== 'function' || typeof editor.getLine !== 'function') {
		return null;
	}
	const cursor = editor.getCursor();
	const line = editor.getLine(cursor.line);
	return extractUrlFromLineAtCursor(line, cursor.ch);
}

/** PDF 뷰 헤더 액션 주입을 위한 최소 뷰 인터페이스 */
interface PdfActionableView {
	file?: TFile | null;
	addAction?: (icon: string, title: string, callback: (evt: MouseEvent) => void) => HTMLElement;
}

/** DOM 요소를 부모에서 안전하게 분리합니다 (jsdom 환경 폴백 포함). */
function detachActionButton(btn: HTMLElement): void {
	if (typeof btn.detach === 'function') {
		btn.detach();
	} else {
		btn.remove();
	}
}

export class EventManager {
	private plugin: LuminaPlugin;
	private decoratedPdfViews = new WeakSet<object>();
	private injectedPdfActionBtns = new Set<HTMLElement>();

	constructor(plugin: LuminaPlugin) {
		this.plugin = plugin;
	}

	registerEvents(): void {
		// ── 컨텍스트 메뉴 ──────────────────────────────────────────────
		interface MenuItemWithSubmenu extends MenuItem {
			setSubmenu?: () => Menu;
		}

		this.plugin.registerEvent(
			this.plugin.app.workspace.on('editor-menu', (menu, editor, view) => {
				if (!this.plugin.settings.misc.contextMenuEnabled) return;
				const selection = editor.getSelection();
				const detectedUrl = extractUrlFromEditorContext(editor, selection);
				const activeFile = view?.file ?? this.plugin.app.workspace.getActiveFile();
				const isPhoneMenu = typeof Platform !== 'undefined' && Boolean(Platform?.isMobile) && !Platform?.isTablet;

				const populateItems = (target: Menu, titlePrefix: string) => {
					target.addItem((subItem) => {
						subItem
							.setTitle(`${titlePrefix}${t('uiMessages.promptBar.menuTitle')}`)
							.setIcon('sparkles')
							.onClick(() => {
								debugLogger.logSystem('events', 'context-menu: inline prompt bar triggered');
								void import('../../features/editor/promptBarExtension').then(({ openPromptBar }) => {
									openPromptBar(this.plugin, editor, view);
								});
							});
					});

					if (canUseFeature('voice-note')) {
						target.addItem((subItem) => {
							subItem
								.setTitle(`${titlePrefix}${t('voiceNote.cmdToggleRecord')}`)
								.setIcon('lumina-voice-note')
								.onClick(() => {
									debugLogger.logSystem('events', 'context-menu: voice-note recording triggered');
									void this.plugin.ensureVoiceNoteManager().then((manager) => {
										void manager?.toggleRecording();
									});
								});
						});
					}

					if (selection.trim()) {
						target.addItem((subItem) => {
							subItem
								.setTitle(`${titlePrefix}${t('uiMessages.cmdCtxMenu')}`)
								.setIcon('message-circle')
								.onClick(async () => {
									debugLogger.logSystem('events', 'context-menu: "Ask with selection" triggered');
									activeSidebarTab.set('chat');
									await activateView(this.plugin.app.workspace, CHAT_VIEW_TYPE);
									addPendingAttachment({
										type: 'selection',
										path: `selection-${Date.now()}`,
										name: t('uiMessages.qaSelectedText'),
										content: selection,
									});
								});
						});
					}

					const showCaptureItem = canUseFeature('source-capture') && (!isPhoneMenu || Boolean(detectedUrl));
					if (showCaptureItem) {
						target.addItem((subItem) => {
							subItem
								.setTitle(
									`${titlePrefix}${detectedUrl ? t('sourceCapture.editorMenuUrlTitle') : t('sourceCapture.editorMenuTitle')}`,
								)
								.setIcon('lumina-source-capture')
								.onClick(() => {
									debugLogger.logSystem(
										'events',
										`context-menu: source-capture triggered (url=${detectedUrl ?? 'none'})`,
									);
									void this.plugin.ensureSourceCaptureManager().then((manager) => {
										void manager?.openStudioView(
											detectedUrl ? { initialUrl: detectedUrl } : undefined,
										);
									});
								});
						});
					}

					if (activeFile) {
						target.addItem((subItem) => {
							subItem
								.setTitle(`${titlePrefix}${t('uiMessages.cmdAutoLinkNote')}`)
								.setIcon('link')
								.onClick(async () => {
									debugLogger.logSystem('events', `context-menu: auto-link triggered (file=${activeFile?.path ?? 'null'})`);
									const { processAutoLink } = await import('../mcp/server/handlers/utils/autoLinker');
									const res = await processAutoLink(this.plugin.app, activeFile, editor);
									new Notice(res.message);
								});
						});
					}

					if (activeFile && activeFile.extension === 'md') {
						target.addItem((subItem) => {
							subItem
								.setTitle(`${titlePrefix}🗺️ ${t('canvas.menuItem')}`)
								.setIcon('map')
								.onClick(async () => {
									debugLogger.logSystem('events', `context-menu: canvas generate triggered (file=${activeFile.path})`);
									await this.plugin.canvasManager?.generateForFile(activeFile);
								});
						});

						target.addItem((subItem) => {
							subItem
								.setTitle(`${titlePrefix}${t('uiMessages.cmdRestoreBackup')}`)
								.setIcon('history')
								.onClick(async () => {
									debugLogger.logSystem('events', `context-menu: restore backup triggered (file=${activeFile.path})`);
									const { openRestoreBackupModal } = await import('../../features/backup/backupManager');
									openRestoreBackupModal(this.plugin.app, activeFile);
								});
						});
					}

					if (selection.trim() && (this.plugin.settings.chat.quickActions?.length ?? 0) > 0) {
						target.addSeparator();
						for (const qa of (this.plugin.settings.chat.quickActions ?? [])) {
							target.addItem((subItem) => {
								subItem
									.setTitle(`${titlePrefix}${qa.name}`)
									.setIcon('zap')
									.onClick(() => {
										void this.plugin.quickActionHandler.executeAction(qa, editor, view);
									});
							});
						}
					}
				};

				// 스마트폰 바텀시트 메뉴는 중첩 서브메뉴를 지원하지 않으므로 최상위에 평면 등록
				if (isPhoneMenu) {
					populateItems(menu, '✨ Lumina: ');
					return;
				}

				menu.addItem((item) => {
					item.setTitle('✨ Lumina').setIcon('bot');
					const itemWithSubmenu = item as MenuItemWithSubmenu;
					const submenu = itemWithSubmenu.setSubmenu ? itemWithSubmenu.setSubmenu() : null;
					populateItems(submenu || menu, submenu ? '' : '✨ Lumina: ');
				});
			}),
		);

		// ── 파일 탐색기 컨텍스트 메뉴 (Pro Batch Studio / Pro Voice-to-Note) ──
		this.plugin.registerEvent(
			this.plugin.app.workspace.on('file-menu', (menu, abstractFile) => {
				if (!this.plugin.settings.misc.contextMenuEnabled) return;

				if (abstractFile instanceof TFolder) {
					if (!canUseFeature('batch-studio')) return;

					menu.addItem((item) => {
						item
							.setTitle(`✨ Lumina: ${t('batchStudio.folderMenuTitle')}`)
							.setIcon('lumina-batch-studio')
							.setSection('action')
							.onClick(() => {
								debugLogger.logSystem(
									'events',
									`file-menu: batch studio triggered (folder=${abstractFile.path})`,
								);
								const applied = setBatchTargetFolder(abstractFile.path);
								if (!applied) {
									new Notice(t('batchStudio.execution.alreadyRunningNotice'));
								}
								void activateMainView(this.plugin.app.workspace, BATCH_STUDIO_VIEW_TYPE);
							});
					});
					return;
				}

				if (
					abstractFile instanceof TFile &&
					canUseFeature('source-capture') &&
					CAPTURE_DOCUMENT_EXTENSIONS.has(abstractFile.extension.toLowerCase())
				) {
					menu.addItem((item) => {
						item
							.setTitle(`✨ Lumina: ${t('sourceCapture.fileMenuTitle')}`)
							.setIcon('lumina-source-capture')
							.setSection('action')
							.onClick(() => {
								debugLogger.logSystem(
									'events',
									`file-menu: source-capture triggered (file=${abstractFile.path})`,
								);
								void this.plugin.ensureSourceCaptureManager().then((manager) => {
									void manager?.openStudioView({ vaultFile: abstractFile });
								});
							});
					});
				}

				if (
					abstractFile instanceof TFile &&
					canUseFeature('voice-note') &&
					VOICE_AUDIO_EXTENSIONS.has(abstractFile.extension.toLowerCase())
				) {
					menu.addItem((item) => {
						item
							.setTitle(`✨ Lumina: ${t('voiceNote.fileMenuTitle')}`)
							.setIcon('lumina-voice-note')
							.setSection('action')
							.onClick(() => {
								debugLogger.logSystem(
									'events',
									`file-menu: voice-note triggered (file=${abstractFile.path})`,
								);
								void this.plugin.ensureVoiceNoteManager().then((manager) => {
									void manager?.openStudioView({ vaultAudioFile: abstractFile });
								});
							});
					});
				}
			}),
		);

		// ── 활성 문서 감지 (스마트 탐색용) ──────────────────────────────
		// onLayoutReady 이후 등록 시점에 이미 열린 마크다운 노트를 1회 동기화
		const initialActiveFile = resolveActiveMarkdownFile(this.plugin.app?.workspace, this.plugin.app?.vault);
		if (initialActiveFile && get(discoveryState).activeFile?.path !== initialActiveFile.path) {
			updateDiscoveryState({ activeFile: initialActiveFile });
		}

		this.plugin.registerEvent(
			this.plugin.app.workspace.on('file-open', (file) => {
				if (file && file.extension === 'md') {
					updateDiscoveryState({ activeFile: file });
				} else {
					updateDiscoveryState({ activeFile: null });
				}
			}),
		);

		// 지연 복원된 탭이나 포커스 이동을 보조 감지 (사이드바·비마크다운 리프 클릭 시 기존 상태 유지)
		this.plugin.registerEvent(
			this.plugin.app.workspace.on('active-leaf-change', (leaf) => {
				const mdFile = extractMarkdownFileFromLeaf(leaf, this.plugin.app?.vault);
				if (mdFile && get(discoveryState).activeFile?.path !== mdFile.path) {
					updateDiscoveryState({ activeFile: mdFile });
				}
			}),
		);

		// 새 노트(Untitled) 생성 직후 제목 변경 시 스마트 탐색 제목 기반 추천이 즉시 갱신되도록 감지
		if (typeof this.plugin.app?.vault?.on === 'function') {
			this.plugin.registerEvent(
				this.plugin.app.vault.on('rename', (file, oldPath) => {
					if ('extension' in file && (file as TFile).extension === 'md') {
						const mdFile = file as TFile;
						const current = get(discoveryState).activeFile;
						if (current && (current.path === oldPath || current.path === mdFile.path)) {
							updateDiscoveryState({ activeFile: mdFile });
						}
					}
				}),
			);
		}

		// ── PDF 뷰어 상단 헤더 액션 버튼 주입 ─────────────────────────
		this.syncPdfViewActions();
		this.plugin.registerEvent(
			this.plugin.app.workspace.on('layout-change', () => {
				this.syncPdfViewActions();
			}),
		);
	}

	/**
	 * 열린 모든 PDF 탭 우측 상단 헤더 액션 바에 Source-to-Note 버튼을 중복 없이 주입합니다.
	 * 클릭 시에만 SourceCaptureManager를 지연 로드합니다.
	 */
	public syncPdfViewActions(): void {
		if (!canUseFeature('source-capture')) {
			this.clearPdfViewActions();
			return;
		}

		for (const btn of this.injectedPdfActionBtns) {
			if (!btn.isConnected) {
				this.injectedPdfActionBtns.delete(btn);
			}
		}

		const leaves = this.plugin.app.workspace.getLeavesOfType?.('pdf') ?? [];
		for (const leaf of leaves) {
			const view = leaf?.view as unknown as PdfActionableView | null;
			if (!view || typeof view.addAction !== 'function' || this.decoratedPdfViews.has(view)) {
				continue;
			}
			this.decoratedPdfViews.add(view);
			const btn = view.addAction('lumina-source-capture', t('sourceCapture.fileMenuTitle'), () => {
				const file = view.file;
				debugLogger.logSystem(
					'events',
					`pdf-header-action: source-capture triggered (file=${file instanceof TFile ? file.path : 'none'})`,
				);
				void this.plugin.ensureSourceCaptureManager().then((manager) => {
					void manager?.openStudioView(file instanceof TFile ? { vaultFile: file } : undefined);
				});
			});
			if (btn) {
				btn.classList.add('lumina-capture-pdf-action');
				this.injectedPdfActionBtns.add(btn);
			}
		}
	}

	/**
	 * 주입된 모든 PDF 뷰 헤더 액션 버튼을 DOM에서 제거하고 추적 상태를 초기화합니다.
	 */
	public clearPdfViewActions(): void {
		for (const btn of this.injectedPdfActionBtns) {
			detachActionButton(btn);
		}
		this.injectedPdfActionBtns.clear();
		this.decoratedPdfViews = new WeakSet<object>();
	}

	/**
	 * 플러그인 언로드 시 동적 주입된 뷰 액션 버튼을 정리합니다.
	 */
	public destroy(): void {
		this.clearPdfViewActions();
	}
}
