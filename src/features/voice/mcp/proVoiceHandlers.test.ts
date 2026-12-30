import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { TFile } from 'obsidian';
import {
	ALL_PRO_FEATURES,
	PRODUCTION_RELEASED_FEATURES,
	resetEntitlementState,
	setEntitlementState,
} from '../../../core/store/entitlementStore';
import { initProjectStore } from '../../../core/store/projectStore';
import { getVoiceState, resetVoiceStore } from '../../../core/store/voiceStore';
import { DEFAULT_PROJECT_ID } from '../../../shared/types/project.types';
import { PathGuard } from '../../../core/mcp/server/pathGuard';
import type { ToolHandlerContext } from '../../../core/mcp/server/toolTypes';

const mockTranscribeAndFormatAudio = vi.fn();
const mockResolveSttEngine = vi.fn();

vi.mock('../voicePipelineService', () => ({
	transcribeAndFormatAudio: (...args: unknown[]) => mockTranscribeAndFormatAudio(...args),
}));

vi.mock('../stt/sttResolver', () => ({
	resolveSttEngine: (...args: unknown[]) => mockResolveSttEngine(...args),
}));

import {
	listPendingVoiceNotesHandler,
	transcribeAudioToNoteHandler,
} from './proVoiceHandlers';

function getJson(res: { content: Array<{ type: string; text?: string }> }): Record<string, unknown> {
	const first = res.content[0];
	const text = first && 'text' in first && typeof first.text === 'string' ? first.text : '{}';
	return JSON.parse(text) as Record<string, unknown>;
}

describe('proVoiceHandlers', () => {
	let ctx: ToolHandlerContext;
	let pathGuard: PathGuard;
	let vaultFiles: Map<string, { file: TFile; content?: string; binary?: ArrayBuffer }>;
	let createdFiles: Array<{ path: string; content: string }>;

	beforeEach(() => {
		vi.clearAllMocks();
		resetEntitlementState();
		resetVoiceStore();
		createdFiles = [];

		initProjectStore(
			[
				{
					id: DEFAULT_PROJECT_ID,
					name: 'Default',
					ragIncludedPaths: [],
					ragExcludedPaths: ['Private/**'],
					historySubfolder: '',
					defaultProviderId: '',
					defaultModelId: '',
					systemPromptId: '',
					createdAt: 0,
				},
			],
			DEFAULT_PROJECT_ID,
		);

		vaultFiles = new Map();
		const addBinary = (p: string, ext: string, size = 16) => {
			const f = new TFile();
			f.path = p;
			f.name = p.split('/').pop() ?? p;
			f.basename = f.name.replace(/\.[^.]+$/, '');
			f.extension = ext;
			vaultFiles.set(p, { file: f, binary: new ArrayBuffer(size) });
		};
		const addMd = (p: string, content: string) => {
			const f = new TFile();
			f.path = p;
			f.name = p.split('/').pop() ?? p;
			f.basename = f.name.replace(/\.md$/, '');
			f.extension = 'md';
			vaultFiles.set(p, { file: f, content });
		};

		addBinary('Audio/meeting.m4a', 'm4a', 1024);
		addBinary('Private/secret.m4a', 'm4a', 1024);
		addMd('Notes/Plain.md', '# Plain Note');
		addMd(
			'Inbox/Pending1.md',
			'<!-- lumina-voice:pending id="v1" audio="Audio/meeting.m4a" template="meeting" -->\npending\n<!-- /lumina-voice:pending -->',
		);
		addMd(
			'Inbox/PendingMissing.md',
			'<!-- lumina-voice:pending id="v2" audio="Audio/not-synced-yet.m4a" template="clean" -->\npending\n<!-- /lumina-voice:pending -->',
		);
		addMd(
			'Inbox/PendingSecretAudio.md',
			'<!-- lumina-voice:pending id="v3" audio="Private/secret.m4a" template="clean" -->\npending\n<!-- /lumina-voice:pending -->',
		);
		addMd(
			'Private/SecretNote.md',
			'<!-- lumina-voice:pending id="v4" audio="Audio/meeting.m4a" template="clean" -->\npending\n<!-- /lumina-voice:pending -->',
		);

		ctx = {
			plugin: {
				isUnloaded: false,
				app: {
					vault: {
						configDir: '.obsidian',
						getAbstractFileByPath: vi.fn((p: string) => vaultFiles.get(p)?.file ?? null),
						getMarkdownFiles: vi.fn(() =>
							Array.from(vaultFiles.values())
								.filter((v) => v.file.extension === 'md')
								.map((v) => v.file),
						),
						read: vi.fn(async (file: TFile) => vaultFiles.get(file.path)?.content ?? ''),
						cachedRead: vi.fn(async (file: TFile) => vaultFiles.get(file.path)?.content ?? ''),
						readBinary: vi.fn(async (file: TFile) => vaultFiles.get(file.path)?.binary ?? new ArrayBuffer(0)),
						create: vi.fn(async (p: string, content: string) => {
							createdFiles.push({ path: p, content });
							addMd(p, content);
							return vaultFiles.get(p)?.file;
						}),
						createFolder: vi.fn().mockResolvedValue(undefined),
					},
				},
				settings: {
					mcp: {
						agentRespectRagExclusions: true,
					},
					connections: {
						providers: [],
					},
				},
			} as unknown as ToolHandlerContext['plugin'],
			limitRead: 20000,
			limitAppend: 10000,
			snippetLen: 300,
			maxResults: 10,
		};

		pathGuard = new PathGuard();
		setEntitlementState({
			tier: 'pro',
			status: 'active',
			enabledFeatures: new Set(ALL_PRO_FEATURES),
			releasedFeatures: new Set(PRODUCTION_RELEASED_FEATURES),
		});
	});

	afterEach(() => {
		resetEntitlementState();
		resetVoiceStore();
	});

	it('blocks direct handler calls when user is Free (3rd-line defense)', async () => {
		resetEntitlementState();
		expect((await transcribeAudioToNoteHandler({ audioPath: 'Audio/meeting.m4a' }, ctx, pathGuard)).isError).toBe(true);
		expect((await listPendingVoiceNotesHandler({}, ctx, pathGuard)).isError).toBe(true);
	});

	it('transcribeAudioToNoteHandler supports raw_transcript mode without creating files or mutating voiceStore', async () => {
		mockTranscribeAndFormatAudio.mockResolvedValueOnce({
			rawTranscript: 'Hello team, let us review the roadmap.',
			segments: [{ startSec: 0, endSec: 4, text: 'Hello team, let us review the roadmap.' }],
			finalMarkdown: 'Hello team, let us review the roadmap.',
			effectiveTemplateId: 'verbatim',
			audioVaultPath: 'Audio/meeting.m4a',
		});

		const res = await transcribeAudioToNoteHandler(
			{ audioPath: 'Audio/meeting.m4a', outputMode: 'raw_transcript' },
			ctx,
			pathGuard,
		);
		expect(res.isError).toBeUndefined();
		const data = getJson(res);
		expect(data.outputMode).toBe('raw_transcript');
		expect(data.rawTranscript).toContain('roadmap');
		expect(createdFiles).toHaveLength(0);
		expect(mockTranscribeAndFormatAudio.mock.calls[0][0]).toMatchObject({
			silent: true,
			rawTranscriptOnly: true,
		});
		expect(getVoiceState().status).toBe('idle');
	});

	it('transcribeAudioToNoteHandler supports formatted_note dryRun and vault note creation', async () => {
		mockTranscribeAndFormatAudio.mockResolvedValue({
			rawTranscript: 'Meeting transcript',
			segments: [{ startSec: 0, endSec: 3, text: 'Meeting transcript' }],
			finalMarkdown: '---\ntags:\n  - voice-note\n---\n\n## Meeting Notes\n- Discussed [[Roadmap]]',
			effectiveTemplateId: 'meeting',
			audioVaultPath: 'Audio/meeting.m4a',
		});

		const dryRes = await transcribeAudioToNoteHandler(
			{ audioPath: 'Audio/meeting.m4a', templateId: 'meeting', targetFolder: 'Meetings', dryRun: true },
			ctx,
			pathGuard,
		);
		expect(dryRes.isError).toBeUndefined();
		expect(getJson(dryRes).dryRun).toBe(true);
		expect(createdFiles).toHaveLength(0);

		const saveRes = await transcribeAudioToNoteHandler(
			{
				audioPath: 'Audio/meeting.m4a',
				templateId: 'meeting',
				targetFolder: 'Meetings',
				title: 'Weekly Sync',
			},
			ctx,
			pathGuard,
		);
		expect(saveRes.isError).toBeUndefined();
		const savedData = getJson(saveRes);
		expect(savedData.dryRun).toBe(false);
		expect(savedData.createdPath).toBe('Meetings/Weekly_Sync.md');
		expect(createdFiles).toHaveLength(1);
		expect(createdFiles[0].content).toContain('[[Roadmap]]');
	});

	it('transcribeAudioToNoteHandler supports daily-journal template and rejects unknown templateId', async () => {
		mockTranscribeAndFormatAudio.mockResolvedValueOnce({
			rawTranscript: 'Finished drafting the spec, need to review PR tomorrow.',
			segments: [{ startSec: 0, endSec: 5, text: 'Finished drafting the spec, need to review PR tomorrow.' }],
			finalMarkdown: '### Daily Journal\n- [ ] Review PR tomorrow',
			effectiveTemplateId: 'daily-journal',
			audioVaultPath: 'Audio/meeting.m4a',
		});

		const res = await transcribeAudioToNoteHandler(
			{ audioPath: 'Audio/meeting.m4a', templateId: 'daily-journal', dryRun: true },
			ctx,
			pathGuard,
		);
		expect(res.isError).toBeUndefined();
		expect(getJson(res).templateId).toBe('daily-journal');
		expect(mockTranscribeAndFormatAudio.mock.calls[0][0]).toMatchObject({
			templateId: 'daily-journal',
		});

		const invalidRes = await transcribeAudioToNoteHandler(
			{ audioPath: 'Audio/meeting.m4a', templateId: 'unknown-tpl' },
			ctx,
			pathGuard,
		);
		expect(invalidRes.isError).toBe(true);
	});

	it('transcribeAudioToNoteHandler blocks excluded/protected/unsupported files', async () => {
		expect((await transcribeAudioToNoteHandler({ audioPath: 'Private/secret.m4a' }, ctx, pathGuard)).isError).toBe(true);
		expect((await transcribeAudioToNoteHandler({ audioPath: '.obsidian/test.m4a' }, ctx, pathGuard)).isError).toBe(true);
		expect((await transcribeAudioToNoteHandler({ audioPath: 'Notes/Plain.md' }, ctx, pathGuard)).isError).toBe(true);
		expect(
			(
				await transcribeAudioToNoteHandler(
					{ audioPath: 'Audio/meeting.m4a', targetFolder: 'Private' },
					ctx,
					pathGuard,
				)
			).isError,
		).toBe(true);
	});

	it('listPendingVoiceNotesHandler filters by status/folder and excludes restricted notes or audio paths', async () => {
		const allRes = await listPendingVoiceNotesHandler({}, ctx, pathGuard);
		expect(allRes.isError).toBeUndefined();
		const allData = getJson(allRes);
		expect(allData.total).toBe(2);
		const items = allData.items as Array<{ id: string; status: string }>;
		expect(items.map((i) => i.id)).toEqual(['v1', 'v2']);

		const readyRes = await listPendingVoiceNotesHandler({ status: 'ready', folder: 'Inbox' }, ctx, pathGuard);
		const readyData = getJson(readyRes);
		expect(readyData.total).toBe(1);
		expect((readyData.items as Array<{ id: string }>)[0].id).toBe('v1');
	});
});
