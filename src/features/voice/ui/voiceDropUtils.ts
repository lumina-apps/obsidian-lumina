/**
 * voiceDropUtils.ts
 *
 * 보이스 스튜디오 드롭존에서 OS 외부 파일, Obsidian 내부 볼트 탐색기 드래그(`app.dragManager.draggable`),
 * `obsidian://` 링크, `![[임베드]]`/`[[위키링크]]`, 마크다운 링크 및 볼트 경로를 해석해
 * 지원 오디오 파일로 변환하는 순수 유틸리티.
 */

import { Notice, TFile, normalizePath, type App } from 'obsidian';
import { t } from '../../../shared/locales/helpers';
import type { VoiceNoteManager } from '../voiceManager';
import { VOICE_AUDIO_EXTENSIONS } from './VaultAudioSuggestModal';

/** 보이스 스튜디오 드롭 페이로드 해석 결과 */
export type VoiceDropResolution =
	| { kind: 'external-file'; file: File }
	| { kind: 'vault-file'; file: TFile }
	| { kind: 'unsupported'; ext: string }
	| { kind: 'none' };

/** 파일명에서 소문자 확장자를 추출합니다(없으면 빈 문자열). */
function extractLowerExtension(filename: string): string {
	const dotIdx = filename.lastIndexOf('.');
	if (dotIdx < 0 || dotIdx === filename.length - 1) return '';
	return filename.slice(dotIdx + 1).toLowerCase();
}

/** OS 외부 `File`이 보이스 스튜디오 지원 오디오인지 판별합니다. */
export function isSupportedExternalAudioFile(file: File): boolean {
	const ext = extractLowerExtension(file.name);
	if (ext && VOICE_AUDIO_EXTENSIONS.has(ext)) {
		return true;
	}
	const mime = (file.type || '').toLowerCase();
	if (mime.startsWith('audio/')) {
		return true;
	}
	return false;
}

/** 볼트 `TFile`이 보이스 스튜디오 지원 오디오인지 판별합니다. */
export function isSupportedVaultAudioFile(file: TFile): boolean {
	return VOICE_AUDIO_EXTENSIONS.has(file.extension.toLowerCase());
}

/**
 * Obsidian 내부 파일 탐색기 드래그 상태(`app.dragManager.draggable`)에서 단일/다중 `TFile`을 추출합니다.
 */
export function extractDraggedVaultFiles(app: App): TFile[] {
	const appWithDrag = app as unknown as {
		dragManager?: { draggable?: unknown };
	};
	const draggable = appWithDrag?.dragManager?.draggable;
	if (!draggable || typeof draggable !== 'object') return [];

	const record = draggable as { type?: unknown; file?: unknown; files?: unknown };
	if (record.type === 'file' && record.file instanceof TFile) {
		return [record.file];
	}
	if (record.type === 'files' && Array.isArray(record.files)) {
		return record.files.filter((item): item is TFile => item instanceof TFile);
	}
	return [];
}

/**
 * 현재 진행 중인 드래그가 OS 파일 또는 Obsidian 내부 볼트 파일 드래그인지 빠르게 판별합니다.
 * (`dragover` 단계에서는 브라우저 보안 정책상 `getData`가 비어 있으므로 `types`와 `dragManager`를 확인합니다.)
 */
export function isFileOrVaultDrag(
	app: App,
	dataTransfer: DataTransfer | null | undefined,
): boolean {
	if (extractDraggedVaultFiles(app).length > 0) {
		return true;
	}
	const types = dataTransfer?.types;
	if (types) {
		for (let i = 0; i < types.length; i++) {
			if (types[i] === 'Files') {
				return true;
			}
		}
	}
	return Boolean(dataTransfer?.files && dataTransfer.files.length > 0);
}

/** `obsidian://open?...` URI에서 `file` 파라미터를 우선 `+` 보존 방식으로 디코딩합니다. */
function extractObsidianUriFileParam(rawUri: string): string[] {
	const candidates: string[] = [];
	const match = rawUri.match(/[?&]file=([^&#]+)/);
	if (match) {
		try {
			candidates.push(decodeURIComponent(match[1]));
		} catch {
			candidates.push(match[1]);
		}
	}
	try {
		const parsed = new URL(rawUri);
		const fileParam = parsed.searchParams.get('file');
		if (fileParam && !candidates.includes(fileParam)) {
			candidates.push(fileParam);
		}
	} catch {
		// 잘못된 URI 형식은 위 정규식 결과만 사용
	}
	return candidates;
}

/**
 * 드롭된 텍스트 한 줄(`obsidian://open?...`, `![[임베드]]`, `[[위키링크]]`, `[텍스트](경로)`, 볼트 경로)에서
 * 볼트 `TFile`을 탐색합니다.
 */
export function resolveVaultFileFromDroppedLine(app: App, rawLine: string): TFile | null {
	const trimmed = rawLine.trim();
	if (!trimmed) return null;

	const rawCandidates: string[] = [];
	if (/^obsidian:\/\//i.test(trimmed)) {
		rawCandidates.push(...extractObsidianUriFileParam(trimmed));
	} else {
		// 마크다운 링크 형식: ![alt](path) 또는 [label](path)
		const mdLinkMatch = trimmed.match(/^!?\[[^\]]*\]\(([^)]+)\)$/);
		if (mdLinkMatch) {
			const inner = mdLinkMatch[1].trim().replace(/^<|>$/g, '');
			try {
				rawCandidates.push(decodeURIComponent(inner));
			} catch {
				// 무시
			}
			if (!rawCandidates.includes(inner)) {
				rawCandidates.push(inner);
			}
		} else {
			rawCandidates.push(trimmed);
		}
	}

	for (const rawCandidate of rawCandidates) {
		const linkpath = rawCandidate
			.replace(/^!?\[\[/, '')
			.replace(/\]\]$/, '')
			.split('|')[0]
			.split('#')[0]
			.trim();
		if (!linkpath) continue;

		const normalized = normalizePath(linkpath);
		const byPath =
			app.vault?.getAbstractFileByPath?.(normalized) ??
			app.vault?.getAbstractFileByPath?.(linkpath);
		if (byPath instanceof TFile) {
			return byPath;
		}
		const byLink = app.metadataCache?.getFirstLinkpathDest?.(linkpath, '') ?? null;
		if (byLink instanceof TFile) {
			return byLink;
		}
	}

	return null;
}

/**
 * 드롭 이벤트의 `dataTransfer`와 Obsidian 드래그 상태를 우선순위대로 해석해
 * 보이스 스튜디오에서 처리할 단일 오디오 파일(또는 미지원 확장자 결과)을 반환합니다.
 */
export function resolveVoiceDropPayload(
	app: App,
	dataTransfer: DataTransfer | null | undefined,
): VoiceDropResolution {
	// 1) OS 파일 탐색기(Finder/Explorer)에서 드롭한 외부 파일
	const externalFiles = dataTransfer?.files;
	if (externalFiles && externalFiles.length > 0) {
		const list = Array.from(externalFiles);
		const matched = list.find((f) => isSupportedExternalAudioFile(f));
		if (matched) {
			return { kind: 'external-file', file: matched };
		}
		const first = list[0];
		const ext = extractLowerExtension(first.name) || first.type || first.name || 'unknown';
		return { kind: 'unsupported', ext };
	}

	// 2) Obsidian 내부 파일 탐색기 드래그 (단일/다중 선택)
	const draggedVaultFiles = extractDraggedVaultFiles(app);
	if (draggedVaultFiles.length > 0) {
		const matched = draggedVaultFiles.find((f) => isSupportedVaultAudioFile(f));
		if (matched) {
			return { kind: 'vault-file', file: matched };
		}
		const first = draggedVaultFiles[0];
		return { kind: 'unsupported', ext: first.extension || first.name || 'unknown' };
	}

	// 3) 텍스트 드롭: obsidian:// URI, ![[임베드]]/[[위키링크]], 마크다운 링크, 볼트 경로
	const plainText = dataTransfer?.getData?.('text/plain')?.trim() ?? '';
	const uriList = dataTransfer?.getData?.('text/uri-list')?.trim() ?? '';
	const combinedText = [plainText, uriList].filter(Boolean).join('\n');
	if (!combinedText) {
		return { kind: 'none' };
	}

	const seenPaths = new Set<string>();
	const resolvedVaultFiles: TFile[] = [];
	for (const line of combinedText.split(/\r?\n/)) {
		const trimmed = line.trim();
		if (!trimmed || trimmed.startsWith('#')) continue;
		const vaultFile = resolveVaultFileFromDroppedLine(app, trimmed);
		if (vaultFile && !seenPaths.has(vaultFile.path)) {
			seenPaths.add(vaultFile.path);
			resolvedVaultFiles.push(vaultFile);
		}
	}

	if (resolvedVaultFiles.length === 0) {
		return { kind: 'none' };
	}

	const matched = resolvedVaultFiles.find((f) => isSupportedVaultAudioFile(f));
	if (matched) {
		return { kind: 'vault-file', file: matched };
	}
	const first = resolvedVaultFiles[0];
	return { kind: 'unsupported', ext: first.extension || first.name || 'unknown' };
}

/**
 * 해석된 보이스 스튜디오 드롭 결과를 실행합니다(외부 파일 업로드, 볼트 파일 변환, 또는 미지원 알림).
 * 처리된 드롭(성공 또는 미지원 파일 알림)이면 `true`를 반환합니다.
 */
export function dispatchVoiceDropPayload(
	app: App,
	manager: VoiceNoteManager,
	dataTransfer: DataTransfer | null | undefined,
): boolean {
	const result = resolveVoiceDropPayload(app, dataTransfer);
	if (result.kind === 'external-file') {
		void manager.transcribeUploadedFile(result.file, { sessionMode: 'studio-draft' });
		return true;
	}
	if (result.kind === 'vault-file') {
		void manager.transcribeVaultFile(result.file, { sessionMode: 'studio-draft' });
		return true;
	}
	if (result.kind === 'unsupported') {
		new Notice(t('uiMessages.unsupportedFileType', { ext: result.ext }));
		return true;
	}
	return false;
}
