import { TFile, normalizePath } from 'obsidian';
import { debugLogger } from '../../../shared/debugLogger';
import type { VoiceTemplateId } from '../../../shared/types/voice.types';
import { normalizeError } from '../../../shared/utils/errorUtils';
import { isSensitiveConfigPath } from '../../../shared/utils/exclusions';
import {
	ensureFolderExists,
	hasVaultPathCollision,
	sanitizeFilePath,
	sanitizeFilename,
} from '../../../shared/utils/fileUtils';
import {
	PENDING_VOICE_MARKER_PREFIX,
	parsePendingVoiceMarkers,
} from '../deferred/pendingVoiceMarker';
import { resolveSttEngine } from '../stt/sttResolver';
import type { ISttEngine } from '../stt/sttTypes';
import {
	formatDateStampForFile,
	mimeFromAudioExtension,
} from '../voiceNoteWriter';
import { transcribeAndFormatAudio } from '../voicePipelineService';
import { getVoicePreferences } from '../voicePreferences';
import { blockIfPathNotAllowed, getNumberArg, getStringOptArg } from '../../../core/mcp/server/handlerHelpers';
import type { PathGuard } from '../../../core/mcp/server/pathGuard';
import { assertProToolAccess } from '../../../core/mcp/server/proToolGuard';
import type { ToolArguments, ToolHandlerContext, ToolResult } from '../../../core/mcp/server/toolTypes';
import { isProtectedWritePath } from '../../../core/mcp/server/handlers/utils/writeHandlerUtils';

const SUPPORTED_AUDIO_EXTENSIONS = new Set([
	'm4a',
	'mp3',
	'wav',
	'ogg',
	'webm',
	'mp4',
	'flac',
	'aac',
	'mpeg',
	'mpga',
]);

const VALID_VOICE_TEMPLATES: ReadonlySet<VoiceTemplateId> = new Set([
	'clean',
	'daily-journal',
	'meeting',
	'verbatim',
	'custom',
]);

const MAX_AUDIO_BYTES = 100 * 1024 * 1024;
const MAX_RETURNED_CHARS = 80000;

function truncateTranscriptText(text: string): { text: string; truncated: boolean; originalLength: number } {
	const originalLength = text.length;
	if (originalLength <= MAX_RETURNED_CHARS) {
		return { text, truncated: false, originalLength };
	}
	return {
		text: text.slice(0, MAX_RETURNED_CHARS),
		truncated: true,
		originalLength,
	};
}

/**
 * 볼트 내 오디오 파일(.m4a, .mp3, .wav 등)을 Whisper/클라우드 STT와 고유명사 사전으로 전사하고
 * 원본 전사문 반환 또는 자동 위키링크가 적용된 노트를 생성합니다. (`voiceStore` UI 상태 미변경)
 */
export const transcribeAudioToNoteHandler = async (
	args: ToolArguments,
	ctx: ToolHandlerContext,
	pathGuard: PathGuard,
): Promise<ToolResult> => {
	const blocked = assertProToolAccess('voice-note', 'transcribe_audio_to_note');
	if (blocked) return blocked;

	const rawAudioPath = (getStringOptArg(args, 'audioPath') ?? '').trim();
	if (!rawAudioPath) {
		return {
			isError: true,
			content: [{ type: 'text', text: '"audioPath" parameter is required.' }],
		};
	}

	const audioPath = sanitizeFilePath(rawAudioPath, false, ctx.plugin.app);
	if (!audioPath) {
		return {
			isError: true,
			content: [{ type: 'text', text: `Invalid audio path: ${rawAudioPath}` }],
		};
	}
	if (isSensitiveConfigPath(audioPath, ctx.plugin.app?.vault?.configDir)) {
		return {
			isError: true,
			content: [{ type: 'text', text: `Access to hidden or configuration paths is not allowed: ${audioPath}` }],
		};
	}
	const audioExcluded = blockIfPathNotAllowed(audioPath, ctx, pathGuard);
	if (audioExcluded) return audioExcluded;

	const audioFile = ctx.plugin.app.vault.getAbstractFileByPath(audioPath);
	if (!(audioFile instanceof TFile)) {
		return {
			isError: true,
			content: [{ type: 'text', text: `Audio file not found in vault: ${audioPath}` }],
		};
	}

	const ext = audioFile.extension.toLowerCase();
	if (!SUPPORTED_AUDIO_EXTENSIONS.has(ext)) {
		return {
			isError: true,
			content: [
				{
					type: 'text',
					text: `Unsupported audio extension ".${ext}". Supported: ${Array.from(SUPPORTED_AUDIO_EXTENSIONS).join(', ')}.`,
				},
			],
		};
	}

	const outputMode = (getStringOptArg(args, 'outputMode') ?? 'formatted_note').trim();
	if (outputMode !== 'formatted_note' && outputMode !== 'raw_transcript') {
		return {
			isError: true,
			content: [{ type: 'text', text: 'Invalid "outputMode". Expected "formatted_note" or "raw_transcript".' }],
		};
	}

	const prefs = getVoicePreferences(ctx.plugin.settings);
	const rawTemplateId = (getStringOptArg(args, 'templateId') ?? prefs.defaultTemplate ?? 'clean').trim();
	if (!VALID_VOICE_TEMPLATES.has(rawTemplateId as VoiceTemplateId)) {
		return {
			isError: true,
			content: [{ type: 'text', text: 'Invalid "templateId". Expected one of: clean, daily-journal, meeting, verbatim, custom.' }],
		};
	}
	const templateId = rawTemplateId as VoiceTemplateId;
	const dryRun = args.dryRun === true;
	const titleOverride = getStringOptArg(args, 'title')?.trim();
	const rawTargetFolder = getStringOptArg(args, 'targetFolder');
	const targetFolder = rawTargetFolder?.trim()
		? sanitizeFilePath(rawTargetFolder, false, ctx.plugin.app)
		: '';

	// 저장 대상 경로를 전사 시작 전에 먼저 검증해 불필요한 STT 비용 낭비 방지
	let plannedCreatePath = '';
	if (outputMode === 'formatted_note') {
		const safeTitle = sanitizeFilename(titleOverride || audioFile.basename || 'Voice Note') || 'Voice Note';
		const initialCandidate = normalizePath(targetFolder ? `${targetFolder}/${safeTitle}.md` : `${safeTitle}.md`);
		if (
			isProtectedWritePath(initialCandidate, ctx.plugin.app) ||
			(!dryRun && !pathGuard.isAgentPathAllowed(initialCandidate, ctx.plugin))
		) {
			return {
				isError: true,
				content: [{ type: 'text', text: `Target note path is protected or excluded: ${initialCandidate}` }],
			};
		}
		if (hasVaultPathCollision(ctx.plugin.app, initialCandidate)) {
			const stampedName = `${safeTitle}_${formatDateStampForFile(new Date())}.md`;
			plannedCreatePath = normalizePath(targetFolder ? `${targetFolder}/${stampedName}` : stampedName);
		} else {
			plannedCreatePath = initialCandidate;
		}
	}

	const buffer = await ctx.plugin.app.vault.readBinary(audioFile);
	if (buffer.byteLength === 0) {
		return {
			isError: true,
			content: [{ type: 'text', text: `Audio file is empty: ${audioPath}` }],
		};
	}
	if (buffer.byteLength > MAX_AUDIO_BYTES) {
		return {
			isError: true,
			content: [{ type: 'text', text: `Audio file exceeds maximum supported size (100 MB): ${audioPath}` }],
		};
	}

	const blob = new Blob([buffer], { type: mimeFromAudioExtension(ext) });
	let sttEngineError: string | null = null;
	const getOrCreateSttEngine = (p: ReturnType<typeof getVoicePreferences>): ISttEngine => {
		try {
			return resolveSttEngine(ctx.plugin.app, ctx.plugin.settings?.connections?.providers ?? [], p);
		} catch (err: unknown) {
			const normalized = normalizeError(err, 'No STT engine available');
			sttEngineError = normalized.message;
			throw normalized;
		}
	};

	let pipelineResult;
	try {
		pipelineResult = await transcribeAndFormatAudio({
			plugin: ctx.plugin,
			blob,
			filename: audioFile.name,
			templateId,
			targetFile: null,
			userMemoDiff: '',
			precomputedSegments: [],
			existingAudioVaultPath: audioFile.path,
			keepAudioInVault: false,
			prefs,
			signal: ctx.signal,
			isDestroyed: () => Boolean(ctx.plugin.isUnloaded),
			getOrCreateSttEngine,
			silent: true,
			rawTranscriptOnly: outputMode === 'raw_transcript',
		});
	} catch (err: unknown) {
		const msg = sttEngineError ?? normalizeError(err, 'Audio transcription failed').message;
		debugLogger.logError('voice', normalizeError(err, msg));
		return {
			isError: true,
			content: [{ type: 'text', text: `Audio transcription failed: ${msg}` }],
		};
	}

	if (!pipelineResult) {
		return {
			isError: true,
			content: [{ type: 'text', text: 'Audio transcription returned empty output or was aborted.' }],
		};
	}

	if (outputMode === 'raw_transcript') {
		const sliced = truncateTranscriptText(pipelineResult.rawTranscript);
		return {
			content: [
				{
					type: 'text',
					text: JSON.stringify(
						{
							dryRun: true,
							outputMode,
							audioPath: audioFile.path,
							segmentCount: pipelineResult.segments.length,
							truncated: sliced.truncated,
							originalLength: sliced.originalLength,
							rawTranscript: sliced.text,
							segments: pipelineResult.segments.slice(0, 500),
						},
						null,
						2,
					),
				},
			],
		};
	}

	if (dryRun) {
		const sliced = truncateTranscriptText(pipelineResult.finalMarkdown);
		return {
			content: [
				{
					type: 'text',
					text: JSON.stringify(
						{
							dryRun: true,
							outputMode,
							plannedPath: plannedCreatePath,
							audioPath: audioFile.path,
							templateId: pipelineResult.effectiveTemplateId,
							segmentCount: pipelineResult.segments.length,
							truncated: sliced.truncated,
							originalLength: sliced.originalLength,
							markdown: sliced.text,
						},
						null,
						2,
					),
				},
			],
		};
	}

	const finalPath = hasVaultPathCollision(ctx.plugin.app, plannedCreatePath)
		? normalizePath(
				targetFolder
					? `${targetFolder}/${sanitizeFilename(titleOverride || audioFile.basename || 'Voice Note') || 'Voice Note'}_${Date.now()}.md`
					: `${sanitizeFilename(titleOverride || audioFile.basename || 'Voice Note') || 'Voice Note'}_${Date.now()}.md`,
			)
		: plannedCreatePath;

	await pathGuard.lock(finalPath, async () => {
		await ensureFolderExists(ctx.plugin.app, finalPath);
		await ctx.plugin.app.vault.create(finalPath, pipelineResult.finalMarkdown);
	});

	return {
		content: [
			{
				type: 'text',
				text: JSON.stringify(
					{
						dryRun: false,
						outputMode,
						createdPath: finalPath,
						audioPath: audioFile.path,
						templateId: pipelineResult.effectiveTemplateId,
						segmentCount: pipelineResult.segments.length,
						rawTranscriptLength: pipelineResult.rawTranscript.length,
					},
					null,
					2,
				),
			},
		],
	};
};

/**
 * 볼트 내 마크다운 노트에서 모바일 지연 음성 변환 마커(`lumina-voice:pending`)를 스캔해 반환합니다.
 */
export const listPendingVoiceNotesHandler = async (
	args: ToolArguments,
	ctx: ToolHandlerContext,
	pathGuard: PathGuard,
): Promise<ToolResult> => {
	const blocked = assertProToolAccess('voice-note', 'list_pending_voice_notes');
	if (blocked) return blocked;

	const rawStatus = (getStringOptArg(args, 'status') ?? 'all').trim();
	if (rawStatus !== 'all' && rawStatus !== 'ready' && rawStatus !== 'waiting-audio') {
		return {
			isError: true,
			content: [{ type: 'text', text: 'Invalid "status". Expected one of: all, ready, waiting-audio.' }],
		};
	}

	const rawFolder = (getStringOptArg(args, 'folder') ?? '').trim();
	const folderPrefix = rawFolder ? normalizePath(rawFolder).replace(/\/+$/, '').toLowerCase() : '';
	const rawLimit = getNumberArg(args, 'limit');
	const limit = rawLimit !== undefined ? Math.max(1, Math.min(100, Math.floor(rawLimit))) : 50;

	const markdownFiles = ctx.plugin.app.vault.getMarkdownFiles?.() ?? [];
	const items: Array<{
		id: string;
		notePath: string;
		audioPath: string;
		templateId: VoiceTemplateId;
		status: 'ready' | 'waiting-audio';
	}> = [];

	for (const file of markdownFiles) {
		if (ctx.signal?.aborted) break;
		const normNotePath = normalizePath(file.path);
		if (!pathGuard.isAgentPathAllowed(normNotePath, ctx.plugin)) continue;
		if (folderPrefix) {
			const lowerPath = normNotePath.toLowerCase();
			if (lowerPath !== folderPrefix && !lowerPath.startsWith(`${folderPrefix}/`)) {
				continue;
			}
		}

		const content =
			typeof ctx.plugin.app.vault.cachedRead === 'function'
				? await ctx.plugin.app.vault.cachedRead(file)
				: await ctx.plugin.app.vault.read(file);

		if (!content.includes(PENDING_VOICE_MARKER_PREFIX)) continue;

		const markers = parsePendingVoiceMarkers(normNotePath, content);
		for (const marker of markers) {
			const normAudioPath = normalizePath(marker.audioPath);
			if (!pathGuard.isAgentPathAllowed(normAudioPath, ctx.plugin)) continue;
			const audioExists = ctx.plugin.app.vault.getAbstractFileByPath(normAudioPath) instanceof TFile;
			const itemStatus: 'ready' | 'waiting-audio' = audioExists ? 'ready' : 'waiting-audio';

			if (rawStatus !== 'all' && itemStatus !== rawStatus) continue;

			items.push({
				id: marker.id,
				notePath: normNotePath,
				audioPath: normAudioPath,
				templateId: marker.templateId,
				status: itemStatus,
			});
		}
	}

	const sliced = items.slice(0, limit);
	return {
		content: [
			{
				type: 'text',
				text: JSON.stringify(
					{
						total: items.length,
						returned: sliced.length,
						items: sliced,
					},
					null,
					2,
				),
			},
		],
	};
};
