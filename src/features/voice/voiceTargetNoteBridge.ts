/**
 * voiceTargetNoteBridge.ts
 *
 * Voice-to-Note의 대상 마크다운 노트/에디터 스냅샷 관리, 안전 에디터 해석,
 * 현재 본문 읽기 및 스튜디오/빠른삽입 노트 쓰기를 캡슐화하는 브릿지.
 */

import { Editor, MarkdownView, Notice, TFile } from 'obsidian';
import type LuminaPlugin from '../../main';
import { getVoiceState, patchVoiceState } from '../../core/store/voiceStore';
import { t } from '../../shared/locales/helpers';
import type {
	VoiceEditorPosition,
	VoiceOutputTarget,
	VoiceReviewResult,
	VoiceSessionMode,
} from '../../shared/types/voice.types';
import {
	extractMarkdownFileFromLeaf,
	openLinkTextSafely,
	revealLeafOnMobile,
} from '../../shared/utils/workspaceNavUtils';
import { writeVoiceResultToNote } from './voiceNoteWriter';
import { getVoicePreferences } from './voicePreferences';

/** 녹음·변환 대상 마크다운 노트 및 실시간 삽입 위치 브릿지 */
export class VoiceTargetNoteBridge {
	private readonly plugin: LuminaPlugin;
	private targetFile: TFile | null = null;
	private targetView: MarkdownView | null = null;
	private targetEditor: Editor | null = null;
	private initialNoteContent = '';
	private liveInsertStart: VoiceEditorPosition | null = null;
	private liveInsertEnd: VoiceEditorPosition | null = null;
	private liveInsertedText = '';

	constructor(plugin: LuminaPlugin) {
		this.plugin = plugin;
	}

	getTargetFile(): TFile | null {
		return this.targetFile;
	}

	getTargetEditor(): Editor | null {
		return this.targetEditor;
	}

	getInitialNoteContent(): string {
		return this.initialNoteContent;
	}

	getLiveInsertStart(): VoiceEditorPosition | null {
		return this.liveInsertStart;
	}

	getLiveInsertEnd(): VoiceEditorPosition | null {
		return this.liveInsertEnd;
	}

	setLiveInsertEnd(pos: VoiceEditorPosition | null): void {
		this.liveInsertEnd = pos;
	}

	appendLiveInsertedText(text: string): void {
		this.liveInsertedText += text;
	}

	/**
	 * 현재 활성 마크다운 뷰의 파일과 에디터를 타깃 컨텍스트로 캡처합니다.
	 */
	captureActiveMarkdownTarget(): void {
		const view = this.plugin.app.workspace.getActiveViewOfType(MarkdownView);
		this.targetFile = view?.file && view.file.extension === 'md' ? view.file : null;
		this.targetView = this.targetFile ? (view ?? null) : null;
		this.targetEditor = this.targetView?.editor ?? null;
		this.liveInsertStart = null;
		this.liveInsertEnd = null;
		this.liveInsertedText = '';
	}

	/**
	 * 실시간 녹음 시작 시 세션 모드/출력 대상에 따라 대상 노트와 초기 본문을 캡처합니다.
	 */
	async captureRecordingTarget(
		sessionMode: VoiceSessionMode,
		outputTarget: VoiceOutputTarget,
		targetViewOverride?: MarkdownView,
	): Promise<void> {
		if (sessionMode === 'studio-draft' || outputTarget === 'daily-note') {
			this.clearTargetSnapshot(true);
			return;
		}
		const view = targetViewOverride ?? this.plugin.app.workspace.getActiveViewOfType(MarkdownView);
		const candidateFile = view?.file ?? this.plugin.app.workspace.getActiveFile() ?? null;
		this.targetFile =
			candidateFile &&
			(candidateFile.extension === 'md' || candidateFile.path.toLowerCase().endsWith('.md'))
				? candidateFile
				: null;
		this.targetView = this.targetFile && view?.file?.path === this.targetFile.path ? view : null;
		this.targetEditor = this.targetView?.editor ?? null;
		this.initialNoteContent = this.targetEditor
			? this.targetEditor.getValue()
			: this.targetFile
				? await this.plugin.app.vault.read(this.targetFile)
				: '';
	}

	/**
	 * 현재 커서를 실시간 삽입 시작·종료 위치로 초기화합니다.
	 */
	initLiveInsertRangeFromCursor(): void {
		this.liveInsertStart = this.targetEditor ? this.targetEditor.getCursor() : null;
		this.liveInsertEnd = this.liveInsertStart ? { ...this.liveInsertStart } : null;
		this.liveInsertedText = '';
	}

	/**
	 * 오디오 파일 기반 변환·지연 저장 시 세션 모드에 따라 타깃 컨텍스트를 준비합니다.
	 */
	prepareAudioSourceTarget(sessionMode: VoiceSessionMode, outputTarget: VoiceOutputTarget): void {
		if (sessionMode === 'studio-draft' || outputTarget === 'daily-note') {
			this.clearTargetSnapshot(false);
		} else {
			this.captureActiveMarkdownTarget();
		}
	}

	/**
	 * 미완료 백업 복구 경로에서 대상 파일과 에디터를 직접 설정합니다.
	 */
	setTargetContext(file: TFile | null, editor: Editor | null): void {
		this.targetFile = file;
		const activeView = this.plugin.app.workspace.getActiveViewOfType?.(MarkdownView) ?? null;
		this.targetView = editor && activeView?.editor === editor ? activeView : null;
		this.targetEditor = editor;
		this.liveInsertStart = null;
		this.liveInsertEnd = null;
		this.liveInsertedText = '';
	}

	/**
	 * 대기 음성 항목 처리 후 검토 대상 파일만 기록합니다.
	 */
	setReviewTarget(file: TFile | null): void {
		this.targetFile = file;
		this.targetView = null;
		this.targetEditor = null;
		this.liveInsertStart = null;
		this.liveInsertEnd = null;
		this.liveInsertedText = '';
	}

	/**
	 * 타깃 노트/에디터 스냅샷 및 실시간 삽입 범위를 초기화합니다.
	 */
	clearTargetSnapshot(clearInitialContent: boolean): void {
		this.targetFile = null;
		this.targetView = null;
		this.targetEditor = null;
		if (clearInitialContent) {
			this.initialNoteContent = '';
		}
		this.liveInsertStart = null;
		this.liveInsertEnd = null;
		this.liveInsertedText = '';
	}

	/**
	 * 기대 대상 파일 경로(`expectedPath`)를 여전히 표시 중인 에디터 인스턴스만 안전하게 반환합니다.
	 * Obsidian은 같은 탭에서 다른 노트를 열 때 동일한 MarkdownView/Editor 인스턴스를 재사용하므로,
	 * 파일이 바뀌었거나 탭이 닫힌 경우 null을 반환해 다른 노트 오염을 원천 차단합니다.
	 */
	resolveSafeTargetEditor(expectedPath?: string | null): Editor | null {
		if (!this.targetEditor) return null;
		const targetPath = expectedPath ?? this.targetFile?.path ?? null;

		if (this.targetView) {
			if (targetPath && this.targetView.file?.path !== targetPath) {
				return null;
			}
			const viewEl = (this.targetView as unknown as { containerEl?: HTMLElement }).containerEl;
			if (viewEl && viewEl.isConnected === false) {
				return null;
			}
		}

		if (!targetPath) return this.targetEditor;

		const getLeavesOfType = this.plugin.app.workspace.getLeavesOfType;
		if (typeof getLeavesOfType === 'function') {
			const leaves = getLeavesOfType.call(this.plugin.app.workspace, 'markdown') ?? [];
			for (const leaf of leaves) {
				const view = leaf?.view as { editor?: Editor; file?: TFile | null } | null | undefined;
				if (view?.editor === this.targetEditor) {
					return view.file?.path === targetPath ? this.targetEditor : null;
				}
			}
			const activeView = this.plugin.app.workspace.getActiveViewOfType?.(MarkdownView);
			if (activeView && activeView.editor === this.targetEditor) {
				return activeView.file?.path === targetPath ? this.targetEditor : null;
			}
			return null;
		}

		const activeView = this.plugin.app.workspace.getActiveViewOfType?.(MarkdownView);
		if (
			activeView &&
			activeView.editor === this.targetEditor &&
			activeView.file?.path !== targetPath
		) {
			return null;
		}

		return this.targetEditor;
	}

	/**
	 * 녹음 대상 노트(`this.targetFile`)의 최신 본문을 다른 노트 오염 없이 안전하게 읽습니다.
	 */
	async readCurrentTargetNoteContent(): Promise<string> {
		const safeEditor = this.resolveSafeTargetEditor(this.targetFile?.path ?? null);
		if (safeEditor) {
			return safeEditor.getValue();
		}
		if (!this.targetFile) {
			return '';
		}
		const leaves = this.plugin.app.workspace.getLeavesOfType?.('markdown') ?? [];
		for (const leaf of leaves) {
			const view = leaf?.view as { editor?: Editor; file?: TFile | null } | null | undefined;
			if (view?.file?.path === this.targetFile.path && view.editor) {
				return view.editor.getValue();
			}
		}
		return this.plugin.app.vault.read(this.targetFile).catch(() => '');
	}

	/**
	 * 검토 대상 파일과 여전히 일치하는 에디터 인스턴스만 반환합니다.
	 */
	resolveSafeReviewTargetEditor(): Editor | null {
		return this.resolveSafeTargetEditor(getVoiceState().reviewResult?.targetFilePath ?? null);
	}

	/**
	 * 스튜디오에서 지연 저장 또는 무료 5분 초과 폴백 블록을 기록할 때 현재 선택된 스튜디오 저장 대상을 존중합니다.
	 */
	async writeResultToStudioTarget(
		markdown: string,
		resolveExistingTargetPath: () => string | null,
	): Promise<void> {
		const state = getVoiceState();
		const prefs = getVoicePreferences(this.plugin.settings);
		let targetFile: TFile | null = null;
		if (state.studioSaveMode === 'existing-note') {
			const candidatePath = resolveExistingTargetPath();
			const abs = candidatePath
				? this.plugin.app.vault.getAbstractFileByPath(candidatePath)
				: null;
			targetFile = abs instanceof TFile ? abs : null;
		}
		await writeVoiceResultToNote({
			app: this.plugin.app,
			markdown,
			targetEditor: null,
			targetFile: state.studioSaveMode === 'existing-note' ? targetFile : null,
			liveInsertStart: null,
			liveInsertEnd: null,
			outputTarget: state.studioSaveMode === 'daily-note' ? 'daily-note' : 'auto',
			dailyNoteHeading: prefs.dailyNoteHeading,
			noteFolder: state.studioSaveMode === 'new-note' || !targetFile ? prefs.noteFolder : undefined,
			noteTitle: state.studioSaveMode === 'new-note' ? state.studioNoteTitle : undefined,
			openInNewTab: true,
		});
		patchVoiceState({ studioNoteTitle: '' });
	}

	/**
	 * 변환 결과를 빠른삽입 대상 노트/에디터에 안전하게 기록합니다.
	 */
	async writeResultToNote(
		markdown: string,
		outputTarget: VoiceOutputTarget,
	): Promise<{
		targetFilePath: string | null;
		insertedRange?: VoiceReviewResult['insertedRange'];
		createdNewFile: boolean;
	}> {
		const prefs = getVoicePreferences(this.plugin.settings);
		const safeEditor = this.resolveSafeTargetEditor(this.targetFile?.path ?? null);
		const res = await writeVoiceResultToNote({
			app: this.plugin.app,
			markdown,
			targetEditor: safeEditor,
			targetFile: this.targetFile,
			liveInsertStart: safeEditor ? this.liveInsertStart : null,
			liveInsertEnd: safeEditor ? this.liveInsertEnd : null,
			fallbackReplaceRange:
				!safeEditor && this.liveInsertedText && this.liveInsertStart && this.liveInsertEnd
					? {
							from: this.liveInsertStart,
							to: this.liveInsertEnd,
							expectedText: this.liveInsertedText,
						}
					: undefined,
			outputTarget,
			dailyNoteHeading: prefs.dailyNoteHeading,
		});
		if (res.nextLiveInsertEnd) {
			this.liveInsertEnd = res.nextLiveInsertEnd;
		}
		this.liveInsertedText = '';
		return {
			targetFilePath: res.targetFilePath,
			insertedRange: res.insertedRange,
			createdNewFile: res.createdNewFile,
		};
	}

	/**
	 * 현재 검토 중인 음성 노트의 대상 마크다운 파일을 열거나 해당 탭으로 포커스를 이동합니다.
	 */
	async openReviewTargetNote(isDestroyed: () => boolean, onOpened: () => void): Promise<void> {
		if (isDestroyed()) return;
		const targetPath = getVoiceState().reviewResult?.targetFilePath;
		if (!targetPath) return;

		const abstractFile = this.plugin.app.vault.getAbstractFileByPath(targetPath);
		if (!(abstractFile instanceof TFile)) {
			new Notice(t('voiceNote.review.targetNoteNotFound'));
			return;
		}

		const leaves = this.plugin.app.workspace.getLeavesOfType?.('markdown') ?? [];
		const existingLeaf = leaves.find(
			(leaf) => extractMarkdownFileFromLeaf(leaf, this.plugin.app.vault)?.path === abstractFile.path,
		);
		if (existingLeaf) {
			this.plugin.app.workspace.setActiveLeaf(existingLeaf, { focus: true });
			await revealLeafOnMobile(this.plugin.app.workspace, existingLeaf);
		} else {
			await openLinkTextSafely(this.plugin.app, abstractFile.path, '', false);
		}
		onOpened();
	}
}
