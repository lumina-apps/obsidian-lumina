import { t } from '../../../shared/locales/helpers';
import type { ToolArguments, ToolHandlerContext, ToolResult, ToolName } from './toolTypes';
import type { PathGuard } from './pathGuard';
import { readActiveNoteHandler, readNoteHandler, readDailyNoteHandler, readDailyNotesRangeHandler, getBacklinksHandler, getNoteMetadataHandler, listAttachmentsHandler, listFoldersHandler, getOutgoingLinksHandler } from './handlers/readHandlers';
import { createNoteHandler, appendToNoteHandler, appendToDailyNoteHandler, replaceNoteHandler, patchNoteHandler, deleteNoteHandler, moveNoteHandler, updateFrontmatterHandler, saveAttachmentHandler, insertUnderHeadingHandler, toggleTaskHandler } from './handlers/writeHandlers';
import { searchNotesHandler, listNotesHandler, listTagsHandler, grepSearchHandler, globFilesHandler, listTasksHandler } from './handlers/searchHandlers';
import { ragSearchHandler } from './handlers/ragHandlers';
import { runShellCommandHandler } from './handlers/executeHandlers';
import { createCanvasHandler } from './handlers/canvasHandlers';
import { generateMocHandler } from './handlers/mocHandlers';
import { autoLinkNoteHandler } from './handlers/autoLinkHandlers';
import { queryMetadataHandler } from './handlers/metadataHandlers';
import { showNoticeHandler, openNoteHandler, getEditorContextHandler } from './handlers/uiHandlers';
import { checkProToolAccess } from './proToolGuard';

export type ToolHandlerImpl = (
	args: ToolArguments,
	ctx: ToolHandlerContext,
	pathGuard: PathGuard,
) => Promise<ToolResult>;

const handlerMap: Partial<Record<ToolName, ToolHandlerImpl>> = {
	read_active_note: readActiveNoteHandler,
	read_note: readNoteHandler,
	create_note: createNoteHandler,
	search_notes: searchNotesHandler,
	append_to_note: appendToNoteHandler,
	read_daily_note: readDailyNoteHandler,
	read_daily_notes_range: readDailyNotesRangeHandler,
	append_to_daily_note: appendToDailyNoteHandler,
	list_notes: listNotesHandler,
	rag_search: ragSearchHandler,
	replace_note: replaceNoteHandler,
	patch_note: patchNoteHandler,
	delete_note: deleteNoteHandler,
	move_note: moveNoteHandler,
	get_backlinks: getBacklinksHandler,
	update_frontmatter: updateFrontmatterHandler,
	get_note_metadata: getNoteMetadataHandler,
	list_attachments: listAttachmentsHandler,
	save_attachment: saveAttachmentHandler,
	list_tags: listTagsHandler,
	create_canvas: createCanvasHandler,
	generate_moc: generateMocHandler,
	auto_link_note: autoLinkNoteHandler,
	run_shell_command: runShellCommandHandler,
	query_metadata: queryMetadataHandler,
	show_notice: showNoticeHandler,
	open_note: openNoteHandler,
	grep_search: grepSearchHandler,
	glob_files: globFilesHandler,
	list_folders: listFoldersHandler,
	get_outgoing_links: getOutgoingLinksHandler,
	list_tasks: listTasksHandler,
	insert_under_heading: insertUnderHeadingHandler,
	toggle_task: toggleTaskHandler,
	get_editor_context: getEditorContextHandler,
	// core 계층에 속한 Batch Pro 툴은 권한 검증 통과 후 지연 로드
	queue_batch_job: async (args, ctx, pathGuard) => {
		const { queueBatchJobHandler } = await import('./handlers/proBatchHandlers');
		return queueBatchJobHandler(args, ctx, pathGuard);
	},
	list_batch_history: async (args, ctx, pathGuard) => {
		const { listBatchHistoryHandler } = await import('./handlers/proBatchHandlers');
		return listBatchHistoryHandler(args, ctx, pathGuard);
	},
	rollback_batch_run: async (args, ctx, pathGuard) => {
		const { rollbackBatchRunHandler } = await import('./handlers/proBatchHandlers');
		return rollbackBatchRunHandler(args, ctx, pathGuard);
	},
};

/** features 레이어에서 의존성 역전(DI)으로 등록하는 Pro 툴 핸들러 레지스트리 */
const registeredProHandlers: Partial<Record<ToolName, ToolHandlerImpl>> = {};

/** 플러그인 언로드·테스트 초기화 시 실행할 Pro 툴 정리 콜백 목록 */
const proToolCleanups = new Set<() => void>();

/**
 * 상위 계층(main.ts/features)에서 구현한 Pro MCP 툴 핸들러를 지연 로더 형태로 등록합니다.
 */
export function registerProToolHandlers(handlers: Partial<Record<ToolName, ToolHandlerImpl>>): void {
	Object.assign(registeredProHandlers, handlers);
}

/**
 * 플러그인 언로드 또는 레지스트리 초기화 시 실행할 Pro 툴 정리 훅을 등록합니다.
 */
export function registerProToolCleanup(fn: () => void): void {
	proToolCleanups.add(fn);
}

/**
 * 등록된 외부 Pro MCP 툴 핸들러 레지스트리를 초기화하고 정리 훅을 실행합니다 (언로드 및 테스트 격리용).
 */
export function resetRegisteredProToolHandlers(): void {
	for (const fn of proToolCleanups) {
		try {
			fn();
		} catch {
			// 언로드 중 개별 정리 실패가 전체 종료를 막지 않도록 무시
		}
	}
	proToolCleanups.clear();
	for (const key of Object.keys(registeredProHandlers) as ToolName[]) {
		delete registeredProHandlers[key];
	}
}

/**
 * 툴 이름과 인자를 받아 적절한 핸들러로 분배합니다.
 * pathGuard를 생성자에서 주입받아 접근 제어가 필요한 핸들러에 전달합니다.
 */
export function dispatchToolHandler(
	name: string,
	args: ToolArguments,
	ctx: ToolHandlerContext,
	pathGuard: PathGuard,
): Promise<ToolResult> {
	// 2차 방어선: 핸들러 모듈 로드·실행 전 Pro 라이선스 강제 검증
	const proBlocked = checkProToolAccess(name);
	if (proBlocked) {
		return Promise.resolve(proBlocked);
	}

	const handler = registeredProHandlers[name as ToolName] ?? handlerMap[name as ToolName];
	if (handler) {
		return handler(args, ctx, pathGuard);
	}
	return Promise.resolve({
		isError: true,
		content: [{ type: 'text', text: t('mcpServerTools.common.unknownTool') }],
	});
}