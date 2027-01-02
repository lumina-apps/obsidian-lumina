import { Notice, Platform, Setting, ButtonComponent } from 'obsidian';
import { get } from 'svelte/store';
import { ProjectSettingsModal } from '../../../features/projects/ui/ProjectSettingsModal';
import type { LuminaSettingTab } from '../settingTab';
import { wrapAsync, addSliderWithInput, type SliderWithInputHandle } from '../../../shared/utils/settingHelpers';
import { t } from '../../../shared/locales/helpers';
import { indexingState, setIndexingStatus } from '../../store/ragStore';
import { ConfirmModal } from '../../../shared/utils/modal';
import { syncProjectStore } from '../../../core/store/projectStore';
import { resolveHistoryBasePath, sanitizeHistorySubfolder } from '../../../shared/utils/historyPathUtils';
import {
	findSupportedProvider,
	isRagEffectiveOnCurrentPlatform,
	resolveActiveEmbeddingModelName,
} from '../../../shared/utils/modelUtils';
import { getDuplicateThreshold } from '../../../shared/utils/vectorUtils';
import { resetQueryOptimizerCircuitBreaker } from '../../../features/rag/queryOptimizer';
import { renderAccordionCard } from './accordionHelper';

/** LLM 프롬프트에 전달되는 RAG 컨텍스트 최대 문자 수 (promptBuilder.ts와 동일) */
const RAG_PROMPT_MAX_CHARS = 20000;

/**
 * 하위 청크 크기의 50% 이하(10단위 내림, 최대 100자)로 하위 청크 겹침 상한을 계산합니다.
 */
function getMaxChildOverlap(childChunkSize: number): number {
	return Math.min(100, Math.floor((childChunkSize * 0.5) / 10) * 10);
}

/**
 * 청킹 설정 변경 후 현재 상태가 ready이면 재인덱싱 안내 배너 상태를 즉시 갱신합니다.
 * (자동 재인덱싱으로 API 비용/CPU 부하가 발생하지 않도록 사용자 안내만 표시)
 */
function syncChunkConfigNotice(tab: LuminaSettingTab): void {
	const indexer = tab.plugin.indexer;
	if (!indexer || typeof indexer.getNeedsReindexReason !== 'function') return;
	const current = get(indexingState);
	if (current.status !== 'ready') return;
	setIndexingStatus('ready', {
		needsReindexReason: indexer.getNeedsReindexReason(),
	});
}

/** 경로 설정 변경 후 자동 재인덱싱 디바운스 타이머 */
let pathChangeDebounceTimer: number | null = null;
let pendingContentFilterInvalidation = false;
const PATH_CHANGE_DEBOUNCE_MS = 1500;

/**
 * 경로 설정(includedPaths / excludedPaths) 또는 콘텐츠 필터 변경 시 호출.
 * 1.5초 디바운스 후 updateIndex()를 실행하여 변경 사항을 즉시 반영합니다.
 */
function triggerReindexAfterPathChange(tab: LuminaSettingTab, invalidateContentFilter: boolean = false): void {
	if (invalidateContentFilter) {
		pendingContentFilterInvalidation = true;
	}
	if (pathChangeDebounceTimer !== null) {
		window.clearTimeout(pathChangeDebounceTimer);
	}
	pathChangeDebounceTimer = window.setTimeout(() => {
		pathChangeDebounceTimer = null;
		const shouldInvalidateContent = pendingContentFilterInvalidation;
		pendingContentFilterInvalidation = false;
		if (!tab.plugin.indexer) return;
		if (shouldInvalidateContent) {
			tab.plugin.indexer.invalidateMtimesForContentFilter();
		}
		new Notice(t('settings.rag.reindex.started'), 2000);
		tab.plugin.indexer.updateIndex()
			.then(() => {
				new Notice(t('settings.rag.reindex.success'), 3000);
			})
			.catch((err: Error) => {
				new Notice(`${t('settings.rag.reindex.fail')}${err.message}`, 5000);
			});
	}, PATH_CHANGE_DEBOUNCE_MS);
}

export function renderRagTab(tab: LuminaSettingTab, el: HTMLElement): void {
	const s = tab.plugin.settings.rag;
	const connections = tab.plugin.settings.connections;
	const rawRagEnabled = connections.ragEnabled;
	const effectiveRagEnabled = isRagEffectiveOnCurrentPlatform(connections);

	// 임베딩 모델 위치 안내
	tab.infoBox(
		el,
		t('settings.rag.embeddingWarning'),
		'info'
	);

	if (Platform.isMobile && rawRagEnabled && !effectiveRagEnabled) {
		tab.infoBox(el, t('settings.connections.ragEngine.mobileWarning'), 'warning');
	} else if (!rawRagEnabled) {
		tab.infoBox(el, t('settings.rag.disabledWarning'), 'warning');
	}

	// ── 프로젝트 관리 ──────────────────────────────────────────────────────
	tab.sectionHeading(el, t('projects.settings.title') || '프로젝트');

	const projects = tab.plugin.settings.projects;

	// 프로젝트 목록 렌더링
	let markedProjectsAnchor = false;
	for (const project of [...projects.list]) {
		const isDefault = project.id === 'default';
		const isActive = projects.activeProjectId === project.id;

		const card = el.createDiv({ cls: `lumina-feature-card${isActive ? ' is-active' : ''}` });
		if (!markedProjectsAnchor) {
			card.addClass('lumina-projects-settings-anchor');
			markedProjectsAnchor = true;
		}
		
		const displayName = (project.id === 'default' && project.name === 'Default') ? (t('projects.settings.defaultProjectName') || 'Default Project') : project.name;

		const sanitizedSubfolder = sanitizeHistorySubfolder(project.historySubfolder);
		const setting = new Setting(card)
			.setName(displayName + (isActive ? ' ✓' : ''))
			.setDesc(
				isDefault
					? (t('projects.settings.defaultDesc') || '기본 프로젝트')
					: (sanitizedSubfolder
						? `${t('common.history') || '히스토리'}: ${resolveHistoryBasePath(tab.plugin.settings.chat.historyPath, sanitizedSubfolder)}`
						: (t('projects.settings.noSubfolder') || '히스토리: 전역 경로 사용'))
			);
		setting.settingEl.addClass('lumina-inline-buttons-setting');

		// 활성 전환 버튼
		if (!isActive) {
			setting.addButton(btn => {
				btn.setButtonText(t('projects.settings.activate') || '전환')
					.onClick(async () => {
						projects.activeProjectId = project.id;
						await tab.saveAndSync();
						syncProjectStore(projects.list, projects.activeProjectId);
						tab.plugin.refreshSettingTab();
						// RAG 인덱서 hot-swap (모바일 auto/미지원 로컬 임베딩 시에는 생략)
						if (isRagEffectiveOnCurrentPlatform(tab.plugin.settings.connections)) {
							const { switchProjectIndex } = await import('../../../features/rag/ragInitializer');
							void switchProjectIndex(tab.plugin, project.id);
						}
					});
			});
		}

		// 설정 버튼
		setting.addButton(btn => {
			btn.setIcon('settings')
				.setTooltip(t('projects.settings.modalTitle'))
				.onClick(() => {
					new ProjectSettingsModal(tab.plugin, project).open();
				});
		});

		// 삭제 버튼
		if (!isDefault) {
			setting.addButton(btn => {
				const btnCompat = btn as unknown as { setWarning?: () => void };
				if (typeof btnCompat.setWarning === 'function') {
					btnCompat.setWarning();
				} else {
					btn.buttonEl.classList.add('mod-warning');
				}
				btn.setIcon('trash')
					.setTooltip(t('common.delete') || '삭제')
					.onClick(() => {
						new ConfirmModal(
							tab.plugin.app,
							t('projects.settings.deleteConfirmTitle') || '프로젝트 삭제',
							(t('projects.settings.deleteConfirmDesc') || '"{name}" 프로젝트를 삭제하시겠습니까? 히스토리 파일은 삭제되지 않습니다.').replace('{name}', project.name),
							wrapAsync(async () => {
								const wasActive = projects.activeProjectId === project.id;
								projects.list = projects.list.filter(p => p.id !== project.id);
								if (wasActive) {
									projects.activeProjectId = 'default';
									tab.plugin.watchManager?.clearWatchEvents?.();
									tab.plugin.indexer = null;
								}
								const { projectIndexCache } = await import('../../../features/rag/projectIndexCache');
								projectIndexCache.delete(project.id);
								await tab.saveAndSync();
								syncProjectStore(projects.list, projects.activeProjectId);
								tab.plugin.refreshSettingTab();
								if (wasActive) {
									if (isRagEffectiveOnCurrentPlatform(tab.plugin.settings.connections)) {
										const { switchProjectIndex } = await import('../../../features/rag/ragInitializer');
										void switchProjectIndex(tab.plugin, 'default');
									} else {
										setIndexingStatus('idle');
									}
								}
							}),
						).open();
					});
			});
		}
	}

	// 새 프로젝트 추가
	new Setting(el)
		.setName(t('projects.settings.newProjectTitle') || '새 프로젝트 추가')
		.setDesc(t('projects.settings.addProjectDesc') || '새로운 프로젝트를 생성하고 RAG 및 채팅 설정을 구성합니다.')
		.addButton(btn => {
			btn.setButtonText(t('projects.settings.addProjectBtn') || '+ 새 프로젝트 만들기')
				.setCta()
				.onClick(() => {
					new ProjectSettingsModal(tab.plugin).open();
				});
		});

	// ── 인덱싱 상태 표시 및 제어 (기본 노출) ─────────────────────────────
	tab.sectionHeading(el, t('settings.rag.status.name'));
	const statusEl = el.createDiv({ cls: 'lumina-rag-status' });

	if (tab.unsubscribeRagState) {
		tab.unsubscribeRagState();
	}

	tab.unsubscribeRagState = indexingState.subscribe(ragState => {
		statusEl.empty();
		const indexedCount = tab.plugin.indexer?.indexedFileCount ?? 0;
		statusEl.createEl('p', {
			text: ragState.status === 'ready'
				? t('settings.rag.status.files', { count: String(indexedCount) })
				: `📄 ${t('settings.rag.status.statusLabel')}: ${ragState.status === 'indexing' ? t('settings.rag.status.indexing', { processed: String(ragState.processedFiles), total: String(ragState.totalFiles) }) : ragState.status}`,
		});

		if (ragState.status !== 'ready') return;

		const failedCount = ragState.failedFilesCount ?? 0;
		if (failedCount > 0) {
			const warnBox = statusEl.createDiv({ cls: 'lumina-rag-notice-banner lumina-rag-notice-banner--warning' });
			warnBox.createSpan({ text: t('settings.rag.status.partialFail', { count: String(failedCount) }) });
			const retryBtn = warnBox.createEl('button', {
				text: t('settings.rag.status.retryFailedButton'),
				cls: 'mod-cta',
				attr: { type: 'button' },
			});
			retryBtn.addEventListener('click', wrapAsync(async () => {
				if (!tab.plugin.indexer) return;
				new Notice(t('settings.rag.reindex.started'), 2000);
				try {
					await tab.plugin.indexer.updateIndex();
					if ((tab.plugin.indexer.failedFilesCount ?? 0) === 0) {
						new Notice(t('settings.rag.reindex.success'), 3000);
					}
					tab.refreshDisplay();
				} catch (err) {
					new Notice(`${t('settings.rag.reindex.fail')}${err instanceof Error ? err.message : String(err)}`, 5000);
				}
			}));
		}

		const isChunkOutdated =
			Boolean(tab.plugin.indexer?.isChunkConfigOutdated?.()) ||
			ragState.needsReindexReason === 'chunk-config-changed';
		if (isChunkOutdated) {
			const chunkBox = statusEl.createDiv({ cls: 'lumina-rag-notice-banner lumina-rag-notice-banner--info' });
			chunkBox.createSpan({ text: t('settings.rag.status.chunkConfigChangedNotice') });
			const reindexBtn = chunkBox.createEl('button', {
				text: t('settings.rag.status.fullReindexButton'),
				attr: { type: 'button' },
			});
			reindexBtn.addEventListener('click', wrapAsync(async () => {
				if (!tab.plugin.indexer) return;
				new Notice(t('settings.rag.reindex.started'), 2000);
				try {
					await tab.plugin.indexer.resetIndex();
					await tab.plugin.indexer.indexVault();
					if ((tab.plugin.indexer.failedFilesCount ?? 0) === 0) {
						new Notice(t('settings.rag.reindex.success'), 3000);
					}
					tab.refreshDisplay();
				} catch (err) {
					new Notice(`${t('settings.rag.reindex.fail')}${err instanceof Error ? err.message : String(err)}`, 5000);
				}
			}));
		}

		if (s.syncMode === 'manual' && ragState.needsReindexReason === 'paths-changed') {
			const pathBox = statusEl.createDiv({ cls: 'lumina-rag-notice-banner lumina-rag-notice-banner--info' });
			pathBox.createSpan({ text: t('settings.rag.status.pathsChangedNotice') });
			const updateBtn = pathBox.createEl('button', {
				text: t('settings.rag.status.updateIndexButton'),
				attr: { type: 'button' },
			});
			updateBtn.addEventListener('click', wrapAsync(async () => {
				if (!tab.plugin.indexer) return;
				new Notice(t('settings.rag.reindex.started'), 2000);
				try {
					await tab.plugin.indexer.updateIndex();
					if ((tab.plugin.indexer.failedFilesCount ?? 0) === 0) {
						new Notice(t('settings.rag.reindex.success'), 3000);
					}
					tab.refreshDisplay();
				} catch (err) {
					new Notice(`${t('settings.rag.reindex.fail')}${err instanceof Error ? err.message : String(err)}`, 5000);
				}
			}));
		}
	});

	// 수동 재인덱싱 및 초기화 버튼
	const actionSetting = new Setting(el);
	actionSetting.settingEl.addClass('lumina-setting-cta');
	actionSetting.settingEl.addClass('lumina-inline-buttons-setting');
	actionSetting
		.addButton(btn => {
			btn.setButtonText(t('settings.rag.reindex.button')).setCta().onClick(wrapAsync(async () => {
				if (!tab.plugin.indexer) {
					new Notice(t('settings.rag.reindex.notActivated'));
					return;
				}
				new Notice(t('settings.rag.reindex.started'), 2000);
				try {
					await tab.plugin.indexer.resetIndex();
					await tab.plugin.indexer.indexVault();
					new Notice(t('settings.rag.reindex.success'), 3000);
					tab.refreshDisplay();
				} catch (err) {
					new Notice(`${t('settings.rag.reindex.fail')}${(err as Error).message}`, 5000);
				}
			}));
		})
		.addButton((btn: ButtonComponent) => {
			btn.setButtonText(t('settings.rag.reset.button'));
			const btnCompat = btn as unknown as { setDestructive?: () => void; setWarning?: () => void };
			if (typeof btnCompat.setDestructive === 'function') {
				btnCompat.setDestructive();
			} else if (typeof btnCompat.setWarning === 'function') {
				btnCompat.setWarning();
			}
			btn.onClick(() => {
				if (!tab.plugin.indexer) {
					new Notice(t('settings.rag.reindex.notActivated'));
					return;
				}
				new ConfirmModal(
					tab.app,
					t('settings.rag.reset.button'),
					t('settings.rag.reset.resetConfirm'),
					wrapAsync(async () => {
						if (tab.plugin.indexer) {
							await tab.plugin.indexer.resetIndex();
							new Notice(t('settings.rag.reset.resetSuccess'), 3000);
							tab.refreshDisplay();
						}
					})
				).open();
			});
		});

	actionSetting.settingEl.setCssStyles({ borderTop: 'none', padding: '0', marginTop: '-10px' });

	// 인덱싱 동기화 모드 (성능·배터리 제어를 위해 기본 노출)
	new Setting(el)
		.setName(t('settings.rag.syncMode.name'))
		.setDesc(t('settings.rag.syncMode.desc'))
		.addDropdown(drop => {
			drop
				.addOption('watch', t('settings.rag.syncMode.watch'))
				.addOption('on-start', t('settings.rag.syncMode.startup'))
				.addOption('manual', t('settings.rag.syncMode.manual'))
				.setValue(s.syncMode)
				.onChange(wrapAsync(async (val) => {
					s.syncMode = val as typeof s.syncMode;
					await tab.saveAndSync();
					if (tab.plugin.settings.connections.ragEnabled && tab.plugin.indexer) {
						if (s.syncMode === 'watch') {
							tab.plugin.watchManager.registerWatchEvents();
						} else {
							tab.plugin.watchManager.clearWatchEvents();
						}
					}
				}));
		});

	// ── 아코디언 1: 청킹 및 검색 튜닝 ──────────────────────────────────────
	const buildChunkSummary = (): string => {
		const alpha = typeof s.hybridAlpha === 'number' ? s.hybridAlpha : 0.5;
		return `Top-K ${s.topK} · Hybrid ${alpha} · ${s.parentChunkSize}/${s.childChunkSize}`;
	};
	const { body: chunkBody, updateSummary: updateChunkSummary } = renderAccordionCard(tab, el, {
		id: 'rag-chunking',
		cls: 'lumina-rag-chunking-accordion',
		title: t('settings.rag.chunking.heading'),
		summary: buildChunkSummary(),
		searchKeywords: 'chunk parent child overlap topk similarity duplicate hybrid wikilink query optimization crag max file size',
	});

	// 소그룹 1: 청킹 및 파일 크기 제한
	chunkBody.createDiv({
		text: t('settings.rag.chunking.groupChunking'),
		cls: 'lumina-accordion-card__group-title',
	});

	let childOverlapHandle: SliderWithInputHandle | null = null;
	let updateTopKLimitNotice: (() => void) | null = null;

	addSliderWithInput(
		new Setting(chunkBody)
			.setName(t('settings.rag.chunking.parentSizeName'))
			.setDesc(t('settings.rag.chunking.parentSizeDesc')),
		{ min: 1000, max: 3000, step: 100, value: s.parentChunkSize },
		wrapAsync(async (val) => {
			s.parentChunkSize = val;
			updateChunkSummary(buildChunkSummary());
			updateTopKLimitNotice?.();
			await tab.saveAndSync();
			syncChunkConfigNotice(tab);
		}),
	);

	addSliderWithInput(
		new Setting(chunkBody)
			.setName(t('settings.rag.chunking.parentOverlapName'))
			.setDesc(t('settings.rag.chunking.parentOverlapDesc')),
		{ min: 0, max: 500, step: 50, value: s.parentChunkOverlap },
		wrapAsync(async (val) => {
			s.parentChunkOverlap = val;
			await tab.saveAndSync();
			syncChunkConfigNotice(tab);
		}),
	);

	addSliderWithInput(
		new Setting(chunkBody)
			.setName(t('settings.rag.chunking.childSizeName'))
			.setDesc(t('settings.rag.chunking.childSizeDesc')),
		{ min: 100, max: 500, step: 10, value: s.childChunkSize },
		wrapAsync(async (val) => {
			s.childChunkSize = val;
			const nextMaxOverlap = getMaxChildOverlap(val);
			childOverlapHandle?.setLimits(0, nextMaxOverlap, 10);
			if (s.childChunkOverlap > nextMaxOverlap) {
				s.childChunkOverlap = nextMaxOverlap;
				childOverlapHandle?.setValue(nextMaxOverlap);
			}
			updateChunkSummary(buildChunkSummary());
			await tab.saveAndSync();
			syncChunkConfigNotice(tab);
		}),
	);

	const initialMaxChildOverlap = getMaxChildOverlap(s.childChunkSize);
	childOverlapHandle = addSliderWithInput(
		new Setting(chunkBody)
			.setName(t('settings.rag.chunking.childOverlapName'))
			.setDesc(t('settings.rag.chunking.childOverlapDesc')),
		{ min: 0, max: initialMaxChildOverlap, step: 10, value: Math.min(s.childChunkOverlap, initialMaxChildOverlap) },
		wrapAsync(async (val) => {
			s.childChunkOverlap = val;
			await tab.saveAndSync();
			syncChunkConfigNotice(tab);
		}),
	);

	addSliderWithInput(
		new Setting(chunkBody)
			.setName(t('settings.rag.maxFileSize.name'))
			.setDesc(t('settings.rag.maxFileSize.desc')),
		{ min: 0, max: 500, step: 5, value: s.maxFileSizeMB },
		wrapAsync(async (val) => {
			s.maxFileSizeMB = val;
			await tab.saveAndSync();
			if (tab.plugin.indexer) triggerReindexAfterPathChange(tab);
		}),
	);

	// 소그룹 2: 검색 및 관련도 튜닝
	chunkBody.createDiv({
		text: t('settings.rag.chunking.groupRetrieval'),
		cls: 'lumina-accordion-card__group-title',
	});

	addSliderWithInput(
		new Setting(chunkBody)
			.setName(t('settings.rag.topK.name'))
			.setDesc(t('settings.rag.topK.desc')),
		{ min: 1, max: 20, step: 1, value: s.topK },
		wrapAsync(async (val) => {
			s.topK = val;
			updateChunkSummary(buildChunkSummary());
			updateTopKLimitNotice?.();
			await tab.saveAndSync();
		}),
	);

	// Top-K × 상위 청크 크기가 프롬프트 RAG 상한(20,000자)을 초과할 때만 안내 배너 노출
	const topKLimitNoticeEl = chunkBody.createDiv({
		cls: 'lumina-rag-notice-banner lumina-rag-notice-banner--warning lumina-rag-topk-limit-warning',
	});
	updateTopKLimitNotice = (): void => {
		const estimatedChars = s.topK * s.parentChunkSize;
		if (estimatedChars > RAG_PROMPT_MAX_CHARS) {
			topKLimitNoticeEl.setText(
				t('settings.rag.topK.contextLimitWarning', {
					estimated: String(estimatedChars),
					max: String(RAG_PROMPT_MAX_CHARS),
				}),
			);
			topKLimitNoticeEl.setCssStyles({ display: '' });
		} else {
			topKLimitNoticeEl.setCssStyles({ display: 'none' });
		}
	};
	updateTopKLimitNotice();

	addSliderWithInput(
		new Setting(chunkBody)
			.setName(t('settings.rag.minSimilarity.name'))
			.setDesc(t('settings.rag.minSimilarity.desc')),
		{ min: 0, max: 1, step: 0.05, value: s.minSimilarity },
		wrapAsync(async (val) => { s.minSimilarity = val; await tab.saveAndSync(); }),
	);

	addSliderWithInput(
		new Setting(chunkBody)
			.setName(t('settings.rag.relatedNotesMinSimilarity.name'))
			.setDesc(t('settings.rag.relatedNotesMinSimilarity.desc')),
		{ min: 0, max: 1, step: 0.05, value: s.relatedNotesMinSimilarity },
		wrapAsync(async (val) => { s.relatedNotesMinSimilarity = val; await tab.saveAndSync(); }),
	);

	// 데이터 스키마(0 = 자동, >0 = 수동)는 유지하고 UI만 자동 토글 + 수동 미세 조정 슬라이더로 분리
	const autoDuplicateDefault = getDuplicateThreshold(resolveActiveEmbeddingModelName(connections.embedding));
	let lastManualDuplicateThreshold = s.duplicateThreshold > 0
		? Math.min(0.99, Math.max(0.5, s.duplicateThreshold))
		: autoDuplicateDefault;
	let isAutoDuplicate = s.duplicateThreshold <= 0;

	let manualDuplicateHandle: SliderWithInputHandle | null = null;
	let manualDuplicateWrap: HTMLDivElement | null = null;

	new Setting(chunkBody)
		.setName(t('settings.rag.duplicateThreshold.name'))
		.setDesc(t('settings.rag.duplicateThreshold.desc'))
		.addToggle(toggle => {
			toggle
				.setValue(isAutoDuplicate)
				.onChange(wrapAsync(async (val) => {
					isAutoDuplicate = val;
					if (val) {
						s.duplicateThreshold = 0;
					} else {
						const nextVal = Number(lastManualDuplicateThreshold.toFixed(2));
						s.duplicateThreshold = nextVal;
						manualDuplicateHandle?.setValue(nextVal);
					}
					manualDuplicateWrap?.setCssStyles({ display: isAutoDuplicate ? 'none' : '' });
					await tab.saveAndSync();
				}));
		});

	manualDuplicateWrap = chunkBody.createDiv({ cls: 'lumina-rag-duplicate-manual-wrap' });
	manualDuplicateWrap.setCssStyles({ display: isAutoDuplicate ? 'none' : '' });
	manualDuplicateHandle = addSliderWithInput(
		new Setting(manualDuplicateWrap)
			.setName(t('settings.rag.duplicateThreshold.manualName'))
			.setDesc(t('settings.rag.duplicateThreshold.manualDesc')),
		{ min: 0.5, max: 0.99, step: 0.01, value: lastManualDuplicateThreshold },
		wrapAsync(async (val) => {
			const rounded = Number(val.toFixed(2));
			lastManualDuplicateThreshold = rounded;
			s.duplicateThreshold = rounded;
			await tab.saveAndSync();
		}),
	);

	addSliderWithInput(
		new Setting(chunkBody)
			.setName(t('settings.rag.hybridAlpha.name'))
			.setDesc(t('settings.rag.hybridAlpha.desc')),
		{ min: 0, max: 1, step: 0.05, value: typeof s.hybridAlpha === 'number' ? s.hybridAlpha : 0.5 },
		wrapAsync(async (val) => {
			s.hybridAlpha = val;
			updateChunkSummary(buildChunkSummary());
			await tab.saveAndSync();
		}),
	);

	new Setting(chunkBody)
		.setName(t('settings.rag.linkExpansion.name'))
		.setDesc(t('settings.rag.linkExpansion.desc'))
		.addToggle(toggle => {
			toggle
				.setValue(s.enableLinkExpansion !== false)
				.onChange(wrapAsync(async (val) => {
					s.enableLinkExpansion = val;
					await tab.saveAndSync();
				}));
		});

	const hasTaskModel = Boolean(
		connections.taskModelId &&
		findSupportedProvider(connections.providers, connections.taskProviderId),
	);
	const noTaskModelNotice = hasTaskModel ? '' : ` (${t('settings.rag.taskModelRequiredHint')})`;

	new Setting(chunkBody)
		.setName(t('settings.rag.queryOptimization.name'))
		.setDesc(`${t('settings.rag.queryOptimization.desc')}${noTaskModelNotice}`)
		.addToggle(toggle => {
			toggle
				.setValue(Boolean(s.enableQueryOptimization))
				.setDisabled(!hasTaskModel)
				.onChange(wrapAsync(async (val) => {
					s.enableQueryOptimization = val;
					resetQueryOptimizerCircuitBreaker();
					await tab.saveAndSync();
				}));
		});

	new Setting(chunkBody)
		.setName(t('settings.rag.cragFallback.name'))
		.setDesc(`${t('settings.rag.cragFallback.desc')}${noTaskModelNotice}`)
		.addToggle(toggle => {
			toggle
				.setValue(Boolean(s.enableCragFallback))
				.setDisabled(!hasTaskModel)
				.onChange(wrapAsync(async (val) => {
					s.enableCragFallback = val;
					resetQueryOptimizerCircuitBreaker();
					await tab.saveAndSync();
				}));
		});

	// ── 아코디언 2: 콘텐츠 필터 ──────────────────────────────────────────
	const buildFilterSummary = (): string => {
		const enabledFlags = [s.excludeCodeBlocks, s.excludeImages, s.excludeComments].filter(Boolean).length;
		const patternCount = (s.excludeContentPatterns ?? []).length;
		return `${enabledFlags}/3 · ${patternCount} regex`;
	};
	const { body: filterBody, updateSummary: updateFilterSummary } = renderAccordionCard(tab, el, {
		id: 'rag-content-filter',
		cls: 'lumina-rag-filter-accordion',
		title: t('settings.rag.contentFilter.heading'),
		summary: buildFilterSummary(),
		searchKeywords: 'content filter code blocks images comments regex exclude patterns',
	});

	new Setting(filterBody)
		.setName(t('settings.rag.contentFilter.excludeCodeBlocksName'))
		.setDesc(t('settings.rag.contentFilter.excludeCodeBlocksDesc'))
		.addToggle(toggle => {
			toggle
				.setValue(Boolean(s.excludeCodeBlocks))
				.onChange(wrapAsync(async (val) => {
					s.excludeCodeBlocks = val;
					updateFilterSummary(buildFilterSummary());
					await tab.saveAndSync();
					if (tab.plugin.indexer) triggerReindexAfterPathChange(tab, true);
				}));
		});

	new Setting(filterBody)
		.setName(t('settings.rag.contentFilter.excludeImagesName'))
		.setDesc(t('settings.rag.contentFilter.excludeImagesDesc'))
		.addToggle(toggle => {
			toggle
				.setValue(Boolean(s.excludeImages))
				.onChange(wrapAsync(async (val) => {
					s.excludeImages = val;
					updateFilterSummary(buildFilterSummary());
					await tab.saveAndSync();
					if (tab.plugin.indexer) triggerReindexAfterPathChange(tab, true);
				}));
		});

	new Setting(filterBody)
		.setName(t('settings.rag.contentFilter.excludeCommentsName'))
		.setDesc(t('settings.rag.contentFilter.excludeCommentsDesc'))
		.addToggle(toggle => {
			toggle
				.setValue(Boolean(s.excludeComments))
				.onChange(wrapAsync(async (val) => {
					s.excludeComments = val;
					updateFilterSummary(buildFilterSummary());
					await tab.saveAndSync();
					if (tab.plugin.indexer) triggerReindexAfterPathChange(tab, true);
				}));
		});

	new Setting(filterBody)
		.setName(t('settings.rag.contentFilter.excludePatternsName'))
		.setDesc(t('settings.rag.contentFilter.excludePatternsDesc'))
		.addTextArea(text => {
			text
				.setPlaceholder(t('settings.rag.contentFilter.excludePatternsPlaceholder'))
				.setValue((s.excludeContentPatterns ?? []).join('\n'))
				.onChange(wrapAsync(async (val) => {
					s.excludeContentPatterns = val
						.split(/\r?\n/)
						.map(line => line.trim())
						.filter(line => line.length > 0);
					updateFilterSummary(buildFilterSummary());
					await tab.saveAndSync();
					if (tab.plugin.indexer) triggerReindexAfterPathChange(tab, true);
				}));
			text.inputEl.rows = 4;
			text.inputEl.setCssStyles({ width: '100%', fontFamily: 'var(--font-monospace)' });
		});
}
