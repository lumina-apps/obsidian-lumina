/**
 * 고아노트 스캔 실행·인스펙터 상세 로딩·볼트 이벤트 디바운스 재스캔 코디네이터.
 */

import { TFile, type EventRef } from 'obsidian';
import type LuminaPlugin from '../../../main';
import { debugLogger } from '../../../shared/debugLogger';
import type {
	OrphanFilterConfig,
	OrphanLinkSuggestion,
	OrphanNoteItem,
} from '../../../shared/types/orphan.types';
import { normalizeError } from '../../../shared/utils/errorUtils';
import { recommendLinksForOrphan } from './orphanRecommender';
import { clearCanvasRefCache, scanOrphanNotes } from './orphanScanner';

/** 고아노트 스캔 코디네이터에 주입하는 상태 접근 컨텍스트 */
export interface OrphanScanCoordinatorContext {
	getPlugin: () => LuminaPlugin;
	getScanOptions: () => OrphanFilterConfig;
	getExcludedPaths: () => string[];
	getCheckedPaths: () => string[];
	setCheckedPaths: (paths: string[]) => void;
	getSelectedPath: () => string | null;
	setSelectedPath: (path: string | null) => void;
	setItems: (items: OrphanNoteItem[]) => void;
	setTotalMarkdown: (count: number) => void;
	setIgnoredCount: (count: number) => void;
	setIsScanning: (val: boolean) => void;
	setPreviewText: (text: string) => void;
	setSuggestions: (recs: OrphanLinkSuggestion[]) => void;
	setIsLoadingDetail: (val: boolean) => void;
	clearAiProposal: () => void;
	onScanCompleted?: (result: { items: OrphanNoteItem[]; totalMarkdown: number }) => void;
}

/** 고아노트 스캔 및 인스펙터 로딩 제어 인터페이스 */
export interface OrphanScanCoordinator {
	runScan: () => Promise<void>;
	loadInspectorForPath: (path: string | null) => Promise<void>;
	subscribeVaultEvents: () => void;
	destroy: () => void;
}

const RESCAN_DEBOUNCE_MS = 250;

/**
 * 스캔 시퀀스 경합 방어, 인스펙터 비동기 로딩 취소, 볼트 변경 디바운스 구독을 관리하는 코디네이터를 생성합니다.
 */
export function createOrphanScanCoordinator(
	ctx: OrphanScanCoordinatorContext,
): OrphanScanCoordinator {
	let scanSeq = 0;
	let detailSeq = 0;
	let rescanTimer: number | null = null;
	let detailAbortController: AbortController | null = null;
	let vaultRefs: EventRef[] = [];
	let metaRef: EventRef | null = null;

	/** 현재 등록된 볼트·메타데이터 이벤트 리스너를 모두 해제합니다. */
	function unsubscribeEvents(): void {
		const app = ctx.getPlugin().app;
		for (const ref of vaultRefs) {
			app.vault?.offref?.(ref);
		}
		vaultRefs = [];
		if (metaRef) {
			app.metadataCache?.offref?.(metaRef);
			metaRef = null;
		}
	}

	/** 볼트 전체 고아노트 스캔을 실행하고 선택·체크 상태를 정합성에 맞게 보정합니다. */
	async function runScan(): Promise<void> {
		const seq = ++scanSeq;
		ctx.setIsScanning(true);
		try {
			const res = await scanOrphanNotes(ctx.getPlugin().app, ctx.getScanOptions());
			if (seq !== scanSeq) return;

			ctx.setItems(res.items);
			ctx.setTotalMarkdown(res.totalMarkdown);
			ctx.setIgnoredCount(res.ignoredCount);
			ctx.onScanCompleted?.({ items: res.items, totalMarkdown: res.totalMarkdown });

			const visiblePathSet = new Set(res.items.map((i) => i.path));
			ctx.setCheckedPaths(ctx.getCheckedPaths().filter((p) => visiblePathSet.has(p)));

			const currentSelected = ctx.getSelectedPath();
			if (currentSelected && !visiblePathSet.has(currentSelected)) {
				ctx.setSelectedPath(res.items[0]?.path ?? null);
			} else if (!currentSelected && res.items.length > 0) {
				ctx.setSelectedPath(res.items[0].path);
			}
		} catch (err) {
			debugLogger.logError('batch', normalizeError(err, 'Orphan scan failed'));
		} finally {
			if (seq === scanSeq) {
				ctx.setIsScanning(false);
			}
		}
	}

	/** 선택된 고아노트의 본문 미리보기와 추천 연결 노트를 비동기로 불러옵니다. */
	async function loadInspectorForPath(path: string | null): Promise<void> {
		detailAbortController?.abort();
		ctx.clearAiProposal();

		if (!path) {
			ctx.setPreviewText('');
			ctx.setSuggestions([]);
			ctx.setIsLoadingDetail(false);
			return;
		}

		const app = ctx.getPlugin().app;
		const abstractFile = app.vault?.getAbstractFileByPath?.(path);
		if (!(abstractFile instanceof TFile)) {
			ctx.setPreviewText('');
			ctx.setSuggestions([]);
			ctx.setIsLoadingDetail(false);
			return;
		}

		const seq = ++detailSeq;
		const ac = new AbortController();
		detailAbortController = ac;
		ctx.setIsLoadingDetail(true);

		try {
			const excludedPaths = ctx.getExcludedPaths();
			const [raw, recs] = await Promise.all([
				app.vault.read(abstractFile),
				recommendLinksForOrphan(app, ctx.getPlugin(), abstractFile, {
					topK: 5,
					excludedPaths,
				}),
			]);
			if (seq !== detailSeq || ac.signal.aborted) return;
			ctx.setPreviewText(raw.slice(0, 1500));
			ctx.setSuggestions(recs);
		} catch (err) {
			if (seq === detailSeq && !ac.signal.aborted) {
				debugLogger.logError('batch', normalizeError(err, 'Orphan detail load failed'));
				ctx.setPreviewText('');
				ctx.setSuggestions([]);
			}
		} finally {
			if (seq === detailSeq) {
				ctx.setIsLoadingDetail(false);
			}
		}
	}

	/** 볼트 파일 변경 및 메타데이터 갱신 이벤트를 구독해 디바운스 재스캔을 예약합니다. */
	function subscribeVaultEvents(): void {
		unsubscribeEvents();

		const app = ctx.getPlugin().app;
		const scheduleRescan = (): void => {
			if (rescanTimer !== null) {
				window.clearTimeout(rescanTimer);
			}
			rescanTimer = window.setTimeout(() => {
				rescanTimer = null;
				void runScan();
			}, RESCAN_DEBOUNCE_MS);
		};

		vaultRefs = [
			app.vault?.on?.('create', scheduleRescan),
			app.vault?.on?.('delete', scheduleRescan),
			app.vault?.on?.('rename', scheduleRescan),
		].filter((r): r is EventRef => Boolean(r));
		metaRef = app.metadataCache?.on?.('changed', scheduleRescan) ?? null;
	}

	/** 타이머·이벤트 리스너·진행 중 요청 및 Canvas 캐시를 모두 정리합니다. */
	function destroy(): void {
		if (rescanTimer !== null) {
			window.clearTimeout(rescanTimer);
			rescanTimer = null;
		}
		unsubscribeEvents();
		detailAbortController?.abort();
		detailAbortController = null;
		clearCanvasRefCache();
	}

	return {
		runScan,
		loadInspectorForPath,
		subscribeVaultEvents,
		destroy,
	};
}
