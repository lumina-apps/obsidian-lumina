/**
 * 고아노트 단건·일괄 구출/정리/연결/MOC 액션 실행기.
 * Pro 권한 가드, 중복 실행 방지 락, 에러 처리·로깅 및 재스캔 후처리를 일원화합니다.
 */

import { Notice, TFile } from 'obsidian';
import type LuminaPlugin from '../../../main';
import type { MocGroupBy } from '../../../core/mcp/server/handlers/utils/mocUtils';
import { sendOrphansToWorkspace } from '../../../core/store/batchStore';
import { activateMainView } from '../../../core/views/viewHelper';
import { BATCH_STUDIO_VIEW_TYPE } from '../../../shared/constants/viewTypes';
import { debugLogger } from '../../../shared/debugLogger';
import { t } from '../../../shared/locales/helpers';
import type {
	OrphanAiLinkProposal,
	OrphanLinkDirection,
	OrphanLinkSuggestion,
	OrphanNoteItem,
	OrphanNotesPreferences,
} from '../../../shared/types/orphan.types';
import { normalizeError } from '../../../shared/utils/errorUtils';
import { formatLlmError } from '../../../shared/utils/llmErrorFormatter';
import { requestProUpgrade } from '../../../shared/utils/proUpgradeModal';
import {
	applyAiContextualLinkProposal,
	archiveOrphanFiles,
	createOrAppendOrphanMoc,
	HealthPreviewStaleError,
	insertOrphanWikiLink,
	proposeAiContextualLink,
	recordOrphanHistory,
	trashOrphanFiles,
} from './orphanActionService';
import { computeToggledIgnoredPath } from './orphanPreferencesHelper';
import { recommendLinksForOrphan } from './orphanRecommender';

/** 고아노트 액션 실행기에 주입하는 상태·콜백 컨텍스트 */
export interface OrphanActionRunnerContext {
	getPlugin: () => LuminaPlugin;
	getPrefs: () => OrphanNotesPreferences;
	updatePrefs: (next: OrphanNotesPreferences) => Promise<void>;
	getExcludedPaths: () => string[];
	getIsProBatch: () => boolean;
	getIsCompactMobile: () => boolean;
	setMobilePane: (pane: 'list' | 'detail') => void;
	getShowIgnored: () => boolean;
	getSelectedItem: () => OrphanNoteItem | null;
	getSelectedPath: () => string | null;
	getCheckedPaths: () => string[];
	setCheckedPaths: (paths: string[]) => void;
	getLinkDirection: () => OrphanLinkDirection;
	getIsProcessingAction: () => boolean;
	setIsProcessingAction: (val: boolean) => void;
	getAiProposal: () => OrphanAiLinkProposal | null;
	setAiProposal: (val: OrphanAiLinkProposal | null) => void;
	getAiLoadingTargetPath: () => string | null;
	setAiLoadingTargetPath: (val: string | null) => void;
	setConfirmBulkTrash: (val: boolean) => void;
	getMocFormOpen: () => boolean;
	setMocFormOpen: (val: boolean) => void;
	getMocInputs: () => { path: string; title: string; groupBy: MocGroupBy };
	runScan: () => Promise<void>;
	loadInspectorForPath: (path: string | null) => Promise<void>;
	onRescan?: () => void;
}

/** 고아노트 액션 실행기 반환 인터페이스 */
export interface OrphanActionRunner {
	toggleIgnore: (item: OrphanNoteItem) => Promise<void>;
	insertSingleLink: (suggestion: OrphanLinkSuggestion) => Promise<void>;
	proposeAiLink: (suggestion: OrphanLinkSuggestion) => Promise<void>;
	cancelAiProposal: () => void;
	applyAiProposal: () => Promise<void>;
	archiveSingle: (item: OrphanNoteItem) => Promise<void>;
	trashSingle: (item: OrphanNoteItem) => Promise<void>;
	bulkLink: () => Promise<void>;
	bulkArchive: () => Promise<void>;
	requestBulkTrashConfirm: () => void;
	bulkTrash: () => Promise<void>;
	openMocForm: () => void;
	createMoc: () => Promise<void>;
	sendToWorkspace: () => void;
}

/**
 * 고아노트 UI에서 호출하는 단건·일괄 액션 핸들러 묶음을 생성합니다.
 */
export function createOrphanActionRunner(
	ctx: OrphanActionRunnerContext,
): OrphanActionRunner {
	/** Pro 기능 권한을 확인하고 미보유 시 업그레이드 안내 모달을 띄웁니다. */
	function ensureProAccess(reasonMessage: string): boolean {
		if (ctx.getIsProBatch()) return true;
		requestProUpgrade(ctx.getPlugin().app, {
			focusFeature: 'vault-health',
			reasonMessage,
		});
		return false;
	}

	/** 일괄 작업용 Pro 업그레이드 안내 문구를 선택 개수에 맞춰 반환합니다. */
	function getBulkProReason(): string {
		const checkedCount = ctx.getCheckedPaths().length;
		return checkedCount > 0
			? t('proUpgrade.contextOrphanBulk', { count: checkedCount })
			: t('batchStudio.orphans.proBulkNotice');
	}

	/** 중복 실행 방지 락과 일관된 오류 로깅·Notice 알림을 감싸 비동기 액션을 실행합니다. */
	async function runGuardedAction(
		errorLabel: string,
		task: () => Promise<void>,
	): Promise<void> {
		if (ctx.getIsProcessingAction()) return;
		ctx.setIsProcessingAction(true);
		try {
			await task();
		} catch (err) {
			const msg = formatLlmError(err);
			debugLogger.logError('batch', normalizeError(err, `${errorLabel}: ${msg}`));
			new Notice(msg);
		} finally {
			ctx.setIsProcessingAction(false);
		}
	}

	/** 현재 체크된 경로 목록을 유효한 볼트 TFile 배열로 변환합니다. */
	function resolveCheckedFiles(): TFile[] {
		const app = ctx.getPlugin().app;
		const files: TFile[] = [];
		for (const p of ctx.getCheckedPaths()) {
			const f = app.vault.getAbstractFileByPath(p);
			if (f instanceof TFile) files.push(f);
		}
		return files;
	}

	/** 고아노트 무시(제외) 상태를 토글하고 재스캔합니다. */
	async function toggleIgnore(item: OrphanNoteItem): Promise<void> {
		const { next, existed } = computeToggledIgnoredPath(ctx.getPrefs(), item.path);
		await ctx.updatePrefs(next);
		new Notice(
			existed
				? t('batchStudio.orphans.unignoredNotice', { name: item.basename })
				: t('batchStudio.orphans.ignoredNotice', { name: item.basename }),
		);
		if (ctx.getIsCompactMobile() && !existed && !ctx.getShowIgnored()) {
			ctx.setMobilePane('list');
		}
		await ctx.runScan();
		ctx.onRescan?.();
	}

	/** 선택된 고아노트와 추천 노트 사이에 단일 위키링크를 삽입합니다. */
	async function insertSingleLink(suggestion: OrphanLinkSuggestion): Promise<void> {
		const selectedItem = ctx.getSelectedItem();
		if (!selectedItem || ctx.getIsProcessingAction()) return;

		const app = ctx.getPlugin().app;
		const orphanFile = app.vault.getAbstractFileByPath(selectedItem.path);
		const targetFile = app.vault.getAbstractFileByPath(suggestion.path);
		if (!(orphanFile instanceof TFile) || !(targetFile instanceof TFile)) return;

		await runGuardedAction('Insert orphan link failed', async () => {
			const res = await insertOrphanWikiLink(
				app,
				orphanFile,
				targetFile,
				ctx.getLinkDirection(),
			);
			if (res.skipped) {
				new Notice(t('batchStudio.orphans.linkAlreadyExists'));
			} else if (res.snapshot) {
				recordOrphanHistory(
					[res.snapshot],
					t('batchStudio.orphans.historyLinkAction', { count: 1 }),
				);
				new Notice(
					t('batchStudio.orphans.linkInsertedNotice', { name: suggestion.basename }),
				);
				await ctx.runScan();
				await ctx.loadInspectorForPath(ctx.getSelectedPath());
				ctx.onRescan?.();
			}
		});
	}

	let aiAbortController: AbortController | null = null;
	let aiRequestSeq = 0;

	/** 진행 중인 AI 문맥 링크 생성 요청을 취소하고 제안·로딩 상태를 초기화합니다. */
	function cancelAiProposal(): void {
		aiRequestSeq++;
		aiAbortController?.abort();
		aiAbortController = null;
		ctx.setAiLoadingTargetPath(null);
		ctx.setAiProposal(null);
	}

	/** Pro AI 문맥 링크 삽입 제안을 생성합니다. */
	async function proposeAiLink(suggestion: OrphanLinkSuggestion): Promise<void> {
		if (!ensureProAccess(t('batchStudio.orphans.proAiLinkNotice'))) return;

		const selectedItem = ctx.getSelectedItem();
		if (!selectedItem || ctx.getAiLoadingTargetPath() || ctx.getIsProcessingAction()) return;

		const plugin = ctx.getPlugin();
		const orphanFile = plugin.app.vault.getAbstractFileByPath(selectedItem.path);
		const targetFile = plugin.app.vault.getAbstractFileByPath(suggestion.path);
		if (!(orphanFile instanceof TFile) || !(targetFile instanceof TFile)) return;

		aiAbortController?.abort();
		const controller = new AbortController();
		aiAbortController = controller;
		const seq = ++aiRequestSeq;
		const requestedOrphanPath = orphanFile.path;

		ctx.setAiLoadingTargetPath(suggestion.path);
		ctx.setAiProposal(null);
		try {
			const proposal = await proposeAiContextualLink(
				plugin.app,
				plugin,
				orphanFile,
				targetFile,
				ctx.getLinkDirection(),
				{ signal: controller.signal },
			);
			if (
				controller.signal.aborted ||
				seq !== aiRequestSeq ||
				ctx.getSelectedPath() !== requestedOrphanPath
			) {
				return;
			}
			ctx.setAiProposal(proposal);
		} catch (err) {
			const isAbort =
				controller.signal.aborted ||
				((err instanceof DOMException || err instanceof Error) && err.name === 'AbortError');
			if (isAbort) {
				return;
			}
			const msg = formatLlmError(err);
			debugLogger.logError('batch', normalizeError(err, `AI contextual link failed: ${msg}`));
			new Notice(msg);
		} finally {
			if (seq === aiRequestSeq) {
				ctx.setAiLoadingTargetPath(null);
				if (aiAbortController === controller) {
					aiAbortController = null;
				}
			}
		}
	}

	/** 생성된 Pro AI 문맥 링크 제안을 실제 노트에 적용합니다. */
	async function applyAiProposal(): Promise<void> {
		if (!ensureProAccess(t('batchStudio.orphans.proAiLinkNotice'))) return;
		const proposal = ctx.getAiProposal();
		if (!proposal || ctx.getIsProcessingAction()) return;
		if (proposal.orphanPath !== ctx.getSelectedPath()) {
			ctx.setAiProposal(null);
			return;
		}

		await runGuardedAction('Apply AI link failed', async () => {
			let snapshot: Awaited<ReturnType<typeof applyAiContextualLinkProposal>>;
			try {
				snapshot = await applyAiContextualLinkProposal(ctx.getPlugin().app, proposal);
			} catch (err) {
				if (err instanceof HealthPreviewStaleError) {
					ctx.setAiProposal(null);
					new Notice(err.message);
					return;
				}
				throw err;
			}
			if (snapshot) {
				recordOrphanHistory(
					[snapshot],
					t('batchStudio.orphans.historyAiLinkAction', { count: 1 }),
				);
				new Notice(
					t('batchStudio.orphans.linkInsertedNotice', {
						name: proposal.modifiedFilePath,
					}),
				);
				ctx.setAiProposal(null);
				await ctx.runScan();
				await ctx.loadInspectorForPath(ctx.getSelectedPath());
				ctx.onRescan?.();
			} else {
				new Notice(t('batchStudio.orphans.linkAlreadyExists'));
				ctx.setAiProposal(null);
			}
		});
	}

	/** 단일 고아노트를 보관 폴더로 이동합니다. */
	async function archiveSingle(item: OrphanNoteItem): Promise<void> {
		if (ctx.getIsProcessingAction()) return;
		const app = ctx.getPlugin().app;
		const file = app.vault.getAbstractFileByPath(item.path);
		if (!(file instanceof TFile)) return;

		await runGuardedAction('Archive single failed', async () => {
			const archiveFolder = ctx.getPrefs().archiveFolder;
			const res = await archiveOrphanFiles(
				app,
				[file],
				archiveFolder,
				ctx.getExcludedPaths(),
			);
			if (res.snapshots.length > 0) {
				recordOrphanHistory(
					res.snapshots,
					t('batchStudio.orphans.historyArchiveAction', { count: res.movedCount }),
				);
				new Notice(
					t('batchStudio.orphans.archivedNotice', {
						count: res.movedCount,
						folder: archiveFolder,
					}),
				);
				if (ctx.getIsCompactMobile()) {
					ctx.setMobilePane('list');
				}
				await ctx.runScan();
				ctx.onRescan?.();
			}
		});
	}

	/** 단일 고아노트를 휴지통으로 이동합니다. */
	async function trashSingle(item: OrphanNoteItem): Promise<void> {
		if (ctx.getIsProcessingAction()) return;
		const app = ctx.getPlugin().app;
		const file = app.vault.getAbstractFileByPath(item.path);
		if (!(file instanceof TFile)) return;

		await runGuardedAction('Trash single failed', async () => {
			const res = await trashOrphanFiles(app, [file]);
			if (res.snapshots.length > 0) {
				recordOrphanHistory(
					res.snapshots,
					t('batchStudio.orphans.historyTrashAction', { count: res.trashedCount }),
				);
				new Notice(
					t('batchStudio.orphans.trashedNotice', { count: res.trashedCount }),
				);
				if (ctx.getIsCompactMobile()) {
					ctx.setMobilePane('list');
				}
				await ctx.runScan();
				ctx.onRescan?.();
			}
		});
	}

	/** 체크된 고아노트들에 대해 최상위 추천 노트와 일괄 위키링크를 연결합니다. (Pro) */
	async function bulkLink(): Promise<void> {
		if (!ensureProAccess(getBulkProReason())) return;
		const targetFiles = resolveCheckedFiles();
		if (targetFiles.length === 0 || ctx.getIsProcessingAction()) return;

		await runGuardedAction('Bulk link failed', async () => {
			const plugin = ctx.getPlugin();
			const excludedPaths = ctx.getExcludedPaths();
			const direction = ctx.getLinkDirection();
			const snapshots = [];

			for (const orphanFile of targetFiles) {
				const recs = await recommendLinksForOrphan(plugin.app, plugin, orphanFile, {
					topK: 1,
					excludedPaths,
				});
				if (recs.length === 0) continue;
				const topFile = plugin.app.vault.getAbstractFileByPath(recs[0].path);
				if (!(topFile instanceof TFile)) continue;
				const res = await insertOrphanWikiLink(
					plugin.app,
					orphanFile,
					topFile,
					direction,
				);
				if (!res.skipped && res.snapshot) {
					snapshots.push(res.snapshot);
				}
			}

			if (snapshots.length > 0) {
				recordOrphanHistory(
					snapshots,
					t('batchStudio.orphans.historyLinkAction', { count: snapshots.length }),
				);
				new Notice(
					t('batchStudio.orphans.bulkLinkDone', { count: snapshots.length }),
				);
				ctx.setCheckedPaths([]);
				await ctx.runScan();
				ctx.onRescan?.();
			} else {
				new Notice(t('batchStudio.orphans.bulkLinkNone'));
			}
		});
	}

	/** 체크된 고아노트들을 보관 폴더로 일괄 이동합니다. (Pro) */
	async function bulkArchive(): Promise<void> {
		if (!ensureProAccess(getBulkProReason())) return;
		const targetFiles = resolveCheckedFiles();
		if (targetFiles.length === 0 || ctx.getIsProcessingAction()) return;

		await runGuardedAction('Bulk archive failed', async () => {
			const archiveFolder = ctx.getPrefs().archiveFolder;
			const res = await archiveOrphanFiles(
				ctx.getPlugin().app,
				targetFiles,
				archiveFolder,
				ctx.getExcludedPaths(),
			);
			if (res.snapshots.length > 0) {
				recordOrphanHistory(
					res.snapshots,
					t('batchStudio.orphans.historyArchiveAction', { count: res.movedCount }),
				);
				new Notice(
					t('batchStudio.orphans.archivedNotice', {
						count: res.movedCount,
						folder: archiveFolder,
					}),
				);
				ctx.setCheckedPaths([]);
				await ctx.runScan();
				ctx.onRescan?.();
			}
		});
	}

	/** 일괄 휴지통 이동 전 HITL 확인 바 노출을 요청합니다. (Pro) */
	function requestBulkTrashConfirm(): void {
		if (!ensureProAccess(getBulkProReason())) return;
		ctx.setConfirmBulkTrash(true);
	}

	/** HITL 확인 후 체크된 고아노트들을 일괄 휴지통으로 이동합니다. (Pro) */
	async function bulkTrash(): Promise<void> {
		if (!ensureProAccess(getBulkProReason())) return;
		const targetFiles = resolveCheckedFiles();
		if (targetFiles.length === 0 || ctx.getIsProcessingAction()) return;

		ctx.setConfirmBulkTrash(false);
		await runGuardedAction('Bulk trash failed', async () => {
			const res = await trashOrphanFiles(ctx.getPlugin().app, targetFiles);
			if (res.snapshots.length > 0) {
				recordOrphanHistory(
					res.snapshots,
					t('batchStudio.orphans.historyTrashAction', { count: res.trashedCount }),
				);
				new Notice(
					t('batchStudio.orphans.trashedNotice', { count: res.trashedCount }),
				);
				ctx.setCheckedPaths([]);
				await ctx.runScan();
				ctx.onRescan?.();
			}
		});
	}

	/** MOC 생성 폼을 토글합니다. (Pro) */
	function openMocForm(): void {
		if (!ensureProAccess(t('batchStudio.orphans.proMocNotice'))) return;
		ctx.setMocFormOpen(!ctx.getMocFormOpen());
	}

	/** 체크된 고아노트들로 MOC 노트를 생성하거나 기존 MOC에 추가합니다. (Pro) */
	async function createMoc(): Promise<void> {
		if (!ctx.getIsProBatch()) return;
		const targetFiles = resolveCheckedFiles();
		if (targetFiles.length === 0 || ctx.getIsProcessingAction()) return;

		await runGuardedAction('Create MOC failed', async () => {
			const { path, title, groupBy } = ctx.getMocInputs();
			const res = await createOrAppendOrphanMoc(
				ctx.getPlugin().app,
				targetFiles,
				path,
				title,
				groupBy,
				ctx.getExcludedPaths(),
			);
			if (res.snapshot) {
				recordOrphanHistory(
					[res.snapshot],
					t('batchStudio.orphans.historyMocAction', { count: res.addedCount }),
				);
			}
			new Notice(
				t('batchStudio.orphans.mocSavedNotice', {
					path: res.mocPath,
					count: res.addedCount,
				}),
			);
			ctx.setMocFormOpen(false);
			ctx.setCheckedPaths([]);
			await ctx.runScan();
			ctx.onRescan?.();
		});
	}

	/** 현재 감지 모드 필터를 Batch Studio 일괄 작업실로 전달하고 뷰를 활성화합니다. */
	function sendToWorkspace(): void {
		const ok = sendOrphansToWorkspace(ctx.getPrefs().mode);
		if (!ok) {
			new Notice(t('batchStudio.execution.alreadyRunningNotice'));
			return;
		}
		void activateMainView(ctx.getPlugin().app.workspace, BATCH_STUDIO_VIEW_TYPE);
	}

	return {
		toggleIgnore,
		insertSingleLink,
		proposeAiLink,
		cancelAiProposal,
		applyAiProposal,
		archiveSingle,
		trashSingle,
		bulkLink,
		bulkArchive,
		requestBulkTrashConfirm,
		bulkTrash,
		openMocForm,
		createMoc,
		sendToWorkspace,
	};
}
