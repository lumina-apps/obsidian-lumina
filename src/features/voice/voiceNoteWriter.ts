/**
 * voiceNoteWriter.ts
 *
 * Voice-to-Note 볼트 I/O 및 마크다운 블록 작성·교체·되돌리기 헬퍼 모음.
 * - 오디오 바이너리 볼트 저장 (대소문자 무관 파일명 충돌 회피)
 * - 실시간 삽입 구간 교체 / 커서 삽입 / 파일 끝 추가 / 새 노트 생성
 * - 검토 바 재정리 교체 및 되돌리기 (Windows CRLF 줄바꿈 보존)
 */

import { Editor, Notice, TFile, normalizePath, type App } from 'obsidian';
import { insertIntoDailyNote } from '../../core/vault/dailyNoteService';
import { t } from '../../shared/locales/helpers';
import type {
	VoiceEditorPosition,
	VoiceOutputTarget,
	VoiceReviewResult,
	VoiceStudioDraft,
	VoiceStudioSaveMode,
} from '../../shared/types/voice.types';
import {
	ensureFolderExists,
	hasVaultPathCollision,
	sanitizeFilePath,
	sanitizeFilename,
} from '../../shared/utils/fileUtils';
import { revealLeafOnMobile } from '../../shared/utils/workspaceNavUtils';
import { assembleVoiceNoteMarkdown } from './llm/voicePrompts';

/**
 * 노트의 기존 줄바꿈 형식(CRLF/LF)을 보존하면서 마크다운 블록을 안전하게 치환·제거합니다.
 * Windows 환경에서 CRLF(`\r\n`)로 저장된 노트의 되돌리기 및 템플릿 재정리가 누락되지 않도록 보정합니다.
 */
export function replaceMarkdownBlockPreservingEol(
	content: string,
	targetBlock: string,
	replacement: string,
): { updated: string; replaced: boolean } {
	if (!targetBlock) {
		return { updated: content, replaced: false };
	}
	if (content.includes(targetBlock)) {
		return { updated: content.replace(targetBlock, replacement), replaced: true };
	}
	const eol = content.includes('\r\n') ? '\r\n' : '\n';
	const targetInFileEol = targetBlock.replace(/\r?\n/g, eol);
	if (!content.includes(targetInFileEol)) {
		return { updated: content, replaced: false };
	}
	const replacementInFileEol = replacement.replace(/\r?\n/g, eol);
	return {
		updated: content.replace(targetInFileEol, replacementInFileEol),
		replaced: true,
	};
}

/**
 * 파일명에 사용할 날짜-시간 타임스탬프 문자열(`YYYY-MM-DD_HHmmss`)을 생성합니다.
 */
export function formatDateStampForFile(date: Date): string {
	const yyyy = date.getFullYear();
	const mm = String(date.getMonth() + 1).padStart(2, '0');
	const dd = String(date.getDate()).padStart(2, '0');
	const hh = String(date.getHours()).padStart(2, '0');
	const min = String(date.getMinutes()).padStart(2, '0');
	const ss = String(date.getSeconds()).padStart(2, '0');
	return `${yyyy}-${mm}-${dd}_${hh}${min}${ss}`;
}

/**
 * 오디오 확장자에 대응하는 MIME 타입 문자열을 반환합니다.
 */
export function mimeFromAudioExtension(ext: string): string {
	switch (ext.toLowerCase()) {
		case 'm4a':
		case 'mp4':
			return 'audio/mp4';
		case 'mp3':
			return 'audio/mpeg';
		case 'wav':
			return 'audio/wav';
		case 'ogg':
			return 'audio/ogg';
		case 'webm':
		default:
			return 'audio/webm';
	}
}

/**
 * 시작 에디터 좌표와 삽입된 텍스트로부터 끝 에디터 좌표를 계산합니다.
 */
export function computeEndPosition(
	from: VoiceEditorPosition,
	text: string,
): VoiceEditorPosition {
	const lines = text.split('\n');
	if (lines.length === 1) {
		return { line: from.line, ch: from.ch + lines[0].length };
	}
	return {
		line: from.line + lines.length - 1,
		ch: lines[lines.length - 1].length,
	};
}

/**
 * 녹음 또는 업로드된 오디오 Blob을 볼트 지정 폴더에 안전하게 저장하고 최종 경로를 반환합니다.
 */
export async function saveAudioToVault(
	app: App,
	blob: Blob,
	filename: string,
	folderSetting: string,
): Promise<string> {
	const safeFolder = sanitizeFilePath(folderSetting || 'Attachments/Voice', false);
	const safeName = sanitizeFilename(filename) || `recording_${Date.now()}.webm`;
	let targetPath = normalizePath(safeFolder ? `${safeFolder}/${safeName}` : safeName);

	// 동일 파일명 충돌 방지 (대소문자 미구분 OS 포함)
	if (hasVaultPathCollision(app, targetPath)) {
		const dotIdx = safeName.lastIndexOf('.');
		const base = dotIdx > 0 ? safeName.slice(0, dotIdx) : safeName;
		const ext = dotIdx > 0 ? safeName.slice(dotIdx) : '';
		targetPath = normalizePath(
			safeFolder ? `${safeFolder}/${base}_${Date.now()}${ext}` : `${base}_${Date.now()}${ext}`,
		);
	}

	await ensureFolderExists(app, targetPath);
	const buffer = await blob.arrayBuffer();
	await app.vault.createBinary(targetPath, buffer);
	new Notice(t('voiceNote.notices.audioSaved', { path: targetPath }));
	return targetPath;
}

/**
 * 스튜디오 새 노트 저장 경로(폴더 + 제목 + 충돌 회피)를 계산합니다.
 */
export function resolveVoiceNewNotePath(
	app: App,
	noteFolder?: string,
	noteTitle?: string,
	now: Date = new Date(),
): string {
	const safeFolder = noteFolder?.trim() ? sanitizeFilePath(noteFolder.trim(), false) : '';
	const rawTitle = noteTitle?.trim();
	const baseTitle = rawTitle
		? sanitizeFilename(rawTitle).replace(/\.md$/i, '').trim()
		: '';
	const effectiveBase = baseTitle || `Voice Note ${formatDateStampForFile(now)}`;
	const initialPath = normalizePath(
		safeFolder ? `${safeFolder}/${effectiveBase}.md` : `${effectiveBase}.md`,
	);

	if (!hasVaultPathCollision(app, initialPath)) {
		return initialPath;
	}

	for (let i = 2; i <= 999; i++) {
		const candidate = normalizePath(
			safeFolder ? `${safeFolder}/${effectiveBase} ${i}.md` : `${effectiveBase} ${i}.md`,
		);
		if (!hasVaultPathCollision(app, candidate)) {
			return candidate;
		}
	}

	return normalizePath(
		safeFolder
			? `${safeFolder}/${effectiveBase}_${Date.now()}.md`
			: `${effectiveBase}_${Date.now()}.md`,
	);
}

/**
 * 스튜디오 초안을 현재 저장 방식에 맞게 마크다운으로 조립합니다.
 * 새 노트 저장일 때만 YAML 프론트매터를 결합합니다.
 */
export function buildVoiceDraftPreviewMarkdown(
	draft: VoiceStudioDraft,
	saveMode: VoiceStudioSaveMode,
	includeRawTranscript: boolean,
	audioVaultPathOverride?: string | null,
): string {
	const effectiveAudioPath =
		audioVaultPathOverride !== undefined
			? audioVaultPathOverride
			: draft.existingAudioVaultPath;
	return assembleVoiceNoteMarkdown({
		formattedBody: draft.formattedBody,
		segments: draft.segments,
		rawTranscript: draft.rawTranscript,
		audioVaultPath: effectiveAudioPath,
		includeRawTranscript,
		frontmatter: saveMode === 'new-note' ? draft.frontmatter : null,
		suppressAudioEmbed: draft.suppressAudioEmbed,
		suppressRawTranscript: draft.suppressRawTranscript,
		fallbackAudioEmbedIfMissing: Boolean(draft.suppressAudioEmbed && effectiveAudioPath),
	});
}

/**
 * 에디터 줄/컬럼 좌표를 파일 전체 문자열 오프셋으로 변환합니다.
 * 좌표가 범위를 벗어나면 null을 반환합니다.
 */
function editorPosToOffset(content: string, pos: VoiceEditorPosition): number | null {
	const lines = content.split('\n');
	if (pos.line < 0 || pos.line >= lines.length) return null;
	let offset = 0;
	for (let i = 0; i < pos.line; i++) {
		offset += lines[i].length + 1;
	}
	const lineLen = lines[pos.line].endsWith('\r')
		? lines[pos.line].length - 1
		: lines[pos.line].length;
	if (pos.ch < 0 || pos.ch > lineLen) return null;
	return offset + pos.ch;
}

/**
 * 생성된 마크다운 결과를 현재 컨텍스트(실시간 구간 / 활성 에디터 / 대상 파일 / 새 노트)에 기록합니다.
 */
export async function writeVoiceResultToNote(params: {
	app: App;
	markdown: string;
	targetEditor: Editor | null;
	targetFile: TFile | null;
	liveInsertStart: VoiceEditorPosition | null;
	liveInsertEnd: VoiceEditorPosition | null;
	/** 에디터가 다른 노트로 전환되어 파일 기반 폴백 시, 기존 live-insert 원문 구간을 안전 치환하기 위한 메타데이터 */
	fallbackReplaceRange?: {
		from: VoiceEditorPosition;
		to: VoiceEditorPosition;
		expectedText: string;
	};
	outputTarget?: VoiceOutputTarget;
	dailyNoteHeading?: string;
	noteFolder?: string;
	noteTitle?: string;
	openInNewTab?: boolean;
}): Promise<{
	targetFilePath: string | null;
	insertedRange?: VoiceReviewResult['insertedRange'];
	createdNewFile: boolean;
	nextLiveInsertEnd?: VoiceEditorPosition;
}> {
	const {
		app,
		markdown,
		targetEditor,
		targetFile,
		liveInsertStart,
		liveInsertEnd,
		outputTarget,
		dailyNoteHeading,
		noteFolder,
		noteTitle,
		openInNewTab,
	} = params;

	// 0. 오늘 데일리노트 출력 대상이 명시된 경우 안전 삽입 (Undo 시 파일 삭제 방지 위해 createdNewFile=false 고정)
	if (outputTarget === 'daily-note') {
		const res = await insertIntoDailyNote(app, {
			content: markdown,
			heading: dailyNoteHeading,
			position: 'end',
			createIfMissing: true,
		});
		return {
			targetFilePath: res.path,
			createdNewFile: false,
		};
	}

	// 1. live-insert 모드에서 이미 에디터에 삽입된 구간이 있으면 해당 범위를 정리된 마크다운으로 교체
	if (targetEditor && liveInsertStart && liveInsertEnd) {
		const from = { ...liveInsertStart };
		targetEditor.replaceRange(markdown, from, liveInsertEnd);
		const to = computeEndPosition(from, markdown);
		return {
			targetFilePath: targetFile?.path ?? null,
			insertedRange: { from, to },
			createdNewFile: false,
			nextLiveInsertEnd: to,
		};
	}

	// 2. 활성 에디터가 있으면 현재 커서 위치에 삽입
	if (targetEditor) {
		const from = targetEditor.getCursor();
		const prefix = from.ch > 0 ? '\n\n' : '';
		const textToInsert = `${prefix}${markdown}\n`;
		targetEditor.replaceRange(textToInsert, from);
		const to = computeEndPosition(from, textToInsert);
		return {
			targetFilePath: targetFile?.path ?? null,
			insertedRange: { from, to },
			createdNewFile: false,
		};
	}

	// 3. 대상 파일은 있지만 에디터 참조가 없으면 파일에 직접 반영
	if (targetFile) {
		const existing = await app.vault.read(targetFile);
		if (params.fallbackReplaceRange) {
			const { from, to, expectedText } = params.fallbackReplaceRange;
			const startOff = editorPosToOffset(existing, from);
			const endOff = editorPosToOffset(existing, to);
			if (startOff !== null && endOff !== null && endOff >= startOff) {
				const actualSlice = existing.slice(startOff, endOff).replace(/\r\n/g, '\n');
				if (actualSlice === expectedText.replace(/\r\n/g, '\n')) {
					const eol = existing.includes('\r\n') ? '\r\n' : '\n';
					const formattedForFile = markdown.replace(/\r?\n/g, eol);
					const nextContent =
						existing.slice(0, startOff) + formattedForFile + existing.slice(endOff);
					await app.vault.modify(targetFile, nextContent);
					return {
						targetFilePath: targetFile.path,
						createdNewFile: false,
					};
				}
			}
		}
		const separator = existing.trim() ? '\n\n' : '';
		await app.vault.modify(targetFile, `${existing}${separator}${markdown}\n`);
		return {
			targetFilePath: targetFile.path,
			createdNewFile: false,
		};
	}

	// 4. 열린 노트가 없으면 새 음성 노트 생성 후 열기
	const notePath = resolveVoiceNewNotePath(app, noteFolder, noteTitle);
	await ensureFolderExists(app, notePath);
	const created = await app.vault.create(notePath, `${markdown}\n`);
	const leaf = openInNewTab ? app.workspace.getLeaf('tab') : app.workspace.getLeaf(false);
	await leaf?.openFile?.(created);
	if (openInNewTab) {
		await revealLeafOnMobile(app.workspace, leaf);
	}
	new Notice(t('voiceNote.notices.createdNote', { path: created.path }));

	return {
		targetFilePath: created.path,
		createdNewFile: true,
	};
}

/**
 * 검토 바에서 템플릿 재정리·원문 교체를 수행할 때 기존에 삽입된 마크다운 블록을 새 결과로 교체합니다.
 */
export async function replaceInsertedVoiceOutput(
	app: App,
	targetEditor: Editor | null,
	review: VoiceReviewResult,
	nextMarkdown: string,
): Promise<VoiceReviewResult['insertedRange'] | undefined> {
	if (review.insertedRange && targetEditor) {
		const from = review.insertedRange.from;
		targetEditor.replaceRange(nextMarkdown, from, review.insertedRange.to);
		return {
			from,
			to: computeEndPosition(from, nextMarkdown),
		};
	}

	if (review.targetFilePath) {
		const file = app.vault.getAbstractFileByPath(review.targetFilePath);
		if (file instanceof TFile) {
			const content = await app.vault.read(file);
			const res = replaceMarkdownBlockPreservingEol(
				content,
				review.formattedMarkdown,
				nextMarkdown,
			);
			if (res.replaced) {
				await app.vault.modify(file, res.updated);
			} else if (review.createdNewFile) {
				const eol = content.includes('\r\n') ? '\r\n' : '\n';
				await app.vault.modify(
					file,
					`${nextMarkdown.replace(/\r?\n/g, eol)}${eol}`,
				);
			}
		}
	}
	return undefined;
}

/**
 * 방금 삽입·생성한 음성 노트 결과를 파일 또는 에디터에서 완전히 되돌립니다.
 */
export async function undoVoiceReviewOutput(
	app: App,
	targetEditor: Editor | null,
	review: VoiceReviewResult,
): Promise<void> {
	if (review.createdNewFile && review.targetFilePath) {
		const file = app.vault.getAbstractFileByPath(review.targetFilePath);
		if (file instanceof TFile) {
			await app.fileManager.trashFile(file);
		}
	} else if (review.insertedRange && targetEditor) {
		targetEditor.replaceRange('', review.insertedRange.from, review.insertedRange.to);
	} else if (review.targetFilePath) {
		const file = app.vault.getAbstractFileByPath(review.targetFilePath);
		if (file instanceof TFile) {
			const content = await app.vault.read(file);
			const res = replaceMarkdownBlockPreservingEol(content, review.formattedMarkdown, '');
			if (res.replaced) {
				await app.vault.modify(file, res.updated.trimEnd());
			}
		}
	}
}
